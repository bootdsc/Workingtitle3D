// The 3D view: a scene of parts. Z is up (printer convention). Renders only when
// something changed; frames run only while the camera settles.
//
// Mouse: right drag orbits, middle drag pans, wheel zooms, Ctrl + left drag orbits,
// Shift + right drag pans. Left click picks, left drag on a part moves it on the plate,
// left drag on empty space draws a selection box.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshBVH } from 'three-mesh-bvh';
import { faultEdges, featureEdges } from './meshcheck.js';

const C = { bg: 0x0a0a0a, body: 0x9c9c9c, bodySel: 0xc8c8c8, inside: 0x2d5a2d, edge: 0x000000, edgeSel: 0x7dcf7d,
  hole: 0x8a8a8a, grid: 0x333333, gridMajor: 0x555555, plate: 0x111411, pick: 0x7dcf7d, pickDim: 0x2d5a2d, box: 0x7dcf7d };
// the widest work plane drawn, mm a side, centred on the origin; the camera still goes anywhere
const PLANE = 2800;

export class Viewer {
  constructor(el) {
    this.el = el;
    // alpha: a background picture can sit behind the view; the clear stays opaque until one does
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.bgColor = C.bg;
    this.renderer.setClearColor(C.bg, 1);
    this.renderer.localClippingEnabled = true;
    el.appendChild(this.renderer.domElement);
    const dom = this.renderer.domElement;
    dom.tabIndex = 0;
    // Guard pointer capture so synthetic VR laser pointer events (OrbitControls calls it unguarded) never throw.
    const origSetCap = dom.setPointerCapture?.bind(dom);
    const origRelCap = dom.releasePointerCapture?.bind(dom);
    if (origSetCap) dom.setPointerCapture = id => { try { origSetCap(id); } catch { /* synthetic pointer */ } };
    if (origRelCap) dom.releasePointerCapture = id => { try { origRelCap(id); } catch { /* synthetic pointer */ } };
    // A driver reset (often on resume from sleep) loses the GL context. three.js keeps it
    // restorable and rebuilds its GPU state on restore; nothing redraws unless asked.
    this.lost = false;
    dom.addEventListener('webglcontextlost', () => { this.lost = true; this.onContext?.(false); });
    dom.addEventListener('webglcontextrestored', () => { this.lost = false; this.onContext?.(true); this.request(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.request(); });
    window.addEventListener('pageshow', () => this.request());

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.5, 20000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(160, -220, 170);
    this.controls = new OrbitControls(this.camera, dom);
    this.controls.enableDamping = true;
    // the wheel is ours: towards the point under the pointer, a share of the way per notch but
    // never under a few mm, so close up keeps a steady pace instead of crawling towards it for ever; at a
    // surface it carries on through, so the inside of a part can be seen
    this.controls.enableZoom = false;
    // zoomSpeed 1 to 10 (View > Accessibility), 5 the usual: per notch it zooms 3% x speed of
    // the way, never under 0.6 mm x speed
    this.zoomSpeed = 5;
    // steady zoom point (View > Accessibility): inside one roll of the wheel every notch aims at
    // the point the first notch found, so a surface coming closer cannot walk the aim sideways.
    // Off, each notch aims where the pointer is now, which is how it worked before.
    this.zoomHold = true;
    this.zoomLock = false;
    this.renderer.xr.cameraAutoUpdate = false;
    this.renderer.xr.setReferenceSpaceType('viewer');
    this.xrSupported = false;
    this.xrActive = false;
    this.xrSession = null;
    this.vrLocked = true;
    this.vrFocusMeters = 0.55;
    this.onXRChange = null;
    this.onXRSupport = null;
    this.onXRFit = null;
    this.onXRCancel = null;
    this.vrHud = null;
    this.vrMoveStep = null;
    this._xrLastT = 0;
    this._xrPrevBtns = new Map();
    this._xrGrab = null;
    this._xrBaseHeadQuat = null;
    this._preXrBg = null;
    this._xrLocalSpace = null;
    this._xrViewerSpace = null;
    this._xrSelectSet = new Set();
    this._xrSqueezeSet = new Set();
    this._xrListeners = null;
    this._xrCamCenter = null;
    this._xrBaseQuat = null;
    this._xrDVr = 100;
    this._xrMmPerMeter = 100;
    let heldPoint = null, heldAt = 0, heldXY = null;
    dom.addEventListener('wheel', e => {
      e.preventDefault();
      // one notch is 100 in pixels; some browsers count lines (3 a notch) or pages, so the same
      // wheel zoomed a different amount in each: all of them to pixels first
      const px = e.deltaY * (e.deltaMode === 1 ? 100 / 3 : e.deltaMode === 2 ? 800 : 1);
      const notches = Math.max(-5, Math.min(5, px / 100));
      if (!notches) return;
      if (this.zoomLock) {
        heldPoint = null;
        this.controls._panOffset?.set?.(0, 0, 0);
        this.controls._sphericalDelta?.set?.(0, 0, 0);
        const v = this.camera.position.clone().sub(this.controls.target);
        let d = v.length();
        if (d < 1e-3) { v.set(160, -220, 170); d = v.length(); }
        const zs = Math.min(10, Math.max(1, this.zoomSpeed || 5));
        const step = Math.max(d * 0.03 * zs, 0.6 * zs) * Math.abs(notches);
        let d1 = notches < 0
          ? Math.max(0.5, d > step + 0.5 ? d - step : d * Math.pow(Math.max(0.2, 1 - 0.03 * zs), Math.abs(notches)))
          : d + step;
        const FLOOR = 1;
        if (this.floor && notches < 0 && v.z > FLOOR) d1 = Math.max(d1, (FLOOR * d) / v.z);
        this.controls.target.set(0, 0, 0);
        this.camera.position.copy(v.multiplyScalar(d1 / d));
        this.controls.update();
        this.request();
        return;
      }
      const ray = this.ray(e).ray;
      // the held point lapses after a pause (ROLL ms) or as soon as the pointer leaves it (MOVED px)
      const ROLL = 150, MOVED = 24, now = performance.now();
      let p = null;
      if (this.zoomHold && heldPoint && now - heldAt < ROLL
        && Math.abs(e.clientX - heldXY[0]) <= MOVED && Math.abs(e.clientY - heldXY[1]) <= MOVED) p = heldPoint;
      if (!p) {
        const h = this.hit(e);
        p = h ? h.point.clone() : null;
        if (!p) { p = new THREE.Vector3(); if (!ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), p) || p.distanceTo(this.camera.position) > 1e5) p = ray.at(this.camera.position.distanceTo(this.controls.target), new THREE.Vector3()); }
        heldXY = [e.clientX, e.clientY];
      }
      heldPoint = p; heldAt = now;
      const d = this.camera.position.distanceTo(p);
      const zs = Math.min(10, Math.max(1, this.zoomSpeed || 5));
      const step = Math.max(d * 0.03 * zs, 0.6 * zs) * Math.abs(notches);   // speed 5: 15% / 3 mm, as before
      // floor (set while drawing a path): zooming in stops 1 mm above the build plate, never through it
      const FLOOR = 1, cz = this.camera.position.z;
      if (this.floor && notches < 0 && cz > FLOOR && p.z < cz) {
        const most = d * (cz - FLOOR) / (cz - p.z) - 1e-6;   // how far along the way to p before the floor
        if (most <= 0) return;
        const t = Math.min(step, most, d - 0.5) / d;
        if (t <= 0) return;
        this.camera.position.lerp(p, t);
        this.controls.target.lerp(p, t);
        this.controls.update();
        this.request();
        return;
      }
      if (notches < 0 && step > d - 0.5) {
        // at the surface: go on through it, along the pointer's ray, camera and orbit point
        // together; inside a part it turns see-through (updateInside)
        const v = ray.direction.clone().multiplyScalar(step);
        this.camera.position.add(v);
        this.controls.target.add(v);
        this.controls.update();
        this.request();
        return;
      }
      // camera and orbit point both scale towards (or away from) the point: the view direction
      // never changes, so nothing turns
      const k = notches < 0 ? 1 - step / d : 1 + step / d;
      this.camera.position.sub(p).multiplyScalar(k).add(p);
      this.controls.target.sub(p).multiplyScalar(k).add(p);
      this.controls.update();
      this.request();
    }, { passive: false });
    this.controls.dampingFactor = 0.18;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.addEventListener('change', () => this.request());

    // sky light from straight above (this view is Z up; the light's default up is Y, which lit
    // faces by which way they pointed across the plate, so a curve read from some sides only).
    // A slope is darker than a top from every side, so fillets and coves show their shape.
    const sky = new THREE.HemisphereLight(0xffffff, 0x202020, 1.1);
    sky.position.set(0, 0, 1);
    this.scene.add(sky);
    // the key light: mostly from above, leaning towards the viewer and to their left, turning with
    // the view (aimLight). Riding on the camera instead lit any slope facing the viewer as bright
    // as a top, and a fillet seen from that side vanished into the face above it.
    this.key = new THREE.DirectionalLight(0xffffff, 2);
    this.scene.add(this.key, this.key.target);
    this.scene.add(this.camera);

    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    this.clipOn = false;
    this.mats = {
      body: new THREE.MeshLambertMaterial({ color: C.body, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      bodySel: new THREE.MeshLambertMaterial({ color: C.bodySel, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      inside: new THREE.MeshBasicMaterial({ color: C.inside, side: THREE.BackSide, transparent: true, opacity: 0.18, depthWrite: false }),
      hole: new THREE.MeshLambertMaterial({ color: C.hole, flatShading: true, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }),
      edge: new THREE.LineBasicMaterial({ color: C.edge, transparent: true, opacity: 0.5 }),
      edgeSel: new THREE.LineBasicMaterial({ color: C.edgeSel }),
      holeEdge: new THREE.LineDashedMaterial({ color: 0xb0b0b0, dashSize: 2, gapSize: 1.5 }),
      // a piece that is still a group after Ungroup: white dashes (lightness and shape, not hue)
      edgeNest: new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 3, gapSize: 2, depthTest: false, transparent: true }),
      pick: new THREE.MeshBasicMaterial({ color: C.pick, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }),
      pickDim: new THREE.MeshBasicMaterial({ color: C.pickDim, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }),
    };

    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.objs = new Map();     // part id -> {group, mesh, edges, key, tris, part}
    this.selected = new Set();
    this.setPlate({ w: 600, d: 600, every: 1 });

    // events the app listens to
    this.onPick = null;        // (id|null, faceIndex, event)
    this.onBox = null;         // (ids[], event) after a selection box
    this.onDragStart = null;   // (id, event) -> bool (start a move)
    this.onDrag = null;        // (dx, dy, event) plate millimetres since the start
    this.onDragEnd = null;
    this.onHandle = null;      // (phase 'start'|'move'|'end', info, event) -> start returns bool
    this.initHandles();
    this.initOutline();

    this.boxEl = document.createElement('div');
    this.boxEl.className = 'selbox';
    el.appendChild(this.boxEl);
    this.pointer(dom);
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
  }

  // ---- input -------------------------------------------------------------------------------
  pointer(dom) {
    let down = null;
    const plateAt = (e, z) => {
      const ray = this.ray(e);
      const p = new THREE.Vector3();
      return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), p) ? p : null;
    };
    dom.addEventListener('contextmenu', e => e.preventDefault());
    // a turn about to start (right button, or Ctrl + left): turn about what is in the middle of the
    // screen (after panning and zooming the turning point drifted off into space)
    dom.addEventListener('pointerdown', e => { if (e.button === 2 || (e.button === 0 && e.ctrlKey)) this.recentrePivot(); }, { capture: true });
    dom.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      if (this.ghost) { e.stopPropagation(); this.onPlace?.('click', this.placeHit(e)); return; }
      // a drawing tool (the path) takes left clicks; the view still turns and pans
      // a tool that can grab (a frame point under the pointer) takes the press and its drag; a
      // drawing tool takes clicks; otherwise the press goes on as usual (Pointer)
      if (this.drawTool && !e.ctrlKey && this.drawTool.grab?.(e)) {
        e.stopPropagation();
        this.toolDrag = true;
        try { dom.setPointerCapture(e.pointerId); } catch { /* the pointer is already up */ }
        return;
      }
      if (this.drawTool?.click && !e.ctrlKey) { e.stopPropagation(); this.drawTool.click(e); return; }
      if (this.pickingFace) { e.stopPropagation(); this.pickingFace = false; this.onPickFace?.(this.placeHit(e)); return; }
      if (e.ctrlKey) {   // Ctrl + left: orbit
        this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
        return;
      }
      this.controls.mouseButtons.LEFT = null;
      const hh = this.hitHandle(e);
      if (hh) {
        const g = this.grab(hh, e);
        if (g && this.onHandle?.('start', g.info, e) !== false) { down = { handle: g }; try { dom.setPointerCapture(e.pointerId); } catch { /* the pointer is already up */ } }
        return;
      }
      const hit = this.hit(e);
      down = { x: e.clientX, y: e.clientY, hit, moving: false, boxing: false };
      if (hit) down.plane = plateAt(e, hit.point.z);
      try { dom.setPointerCapture(e.pointerId); } catch { /* the pointer is already up */ }
    });
    this.plateAt = plateAt;
    dom.addEventListener('pointerleave', () => { if (this.pointerAt) this.pointerAt.inView = false; });
    dom.addEventListener('pointermove', e => {
      this.pointerAt = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, inView: true };
      if (this.ghost) { this.onPlace?.('move', this.placeHit(e)); return; }
      if (this.toolDrag) { this.drawTool?.drag?.(e); return; }
      if (!down) this.drawTool?.hover?.(e);   // e.g. a grab cursor over a frame point
      if (this.drawTool?.move && !down) { this.drawTool.move(e); return; }
      if (!down) { this.hover(e); return; }
      if (down.handle) { this.onHandle?.('move', this.follow(down.handle, e), e); return; }
      const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      if (!down.moving && !down.boxing && dist > 4) {
        if (down.hit && this.onDragStart?.(down.hit.id, e)) down.moving = true;
        else if (!down.hit) down.boxing = true;
      }
      if (down.moving && down.plane) {
        const p = plateAt(e, down.plane.z);
        if (p) this.onDrag?.(p.x - down.plane.x, p.y - down.plane.y, e);
      }
      if (down.boxing) {
        const r = dom.getBoundingClientRect();
        const x0 = Math.min(down.x, e.clientX) - r.left, y0 = Math.min(down.y, e.clientY) - r.top;
        Object.assign(this.boxEl.style, { display: 'block', left: x0 + 'px', top: y0 + 'px',
          width: Math.abs(e.clientX - down.x) + 'px', height: Math.abs(e.clientY - down.y) + 'px' });
      }
    });
    // the release can be missed (the page busy when it came, or it landed outside the view): a
    // move with the left button already up, or the pointer leaving the window, ends it just the same,
    // so a part never stays stuck to the mouse
    const lost = e => { if (down && !(e.buttons & 1)) finish(e); };
    dom.addEventListener('pointermove', lost, { capture: true });
    // the end of a tool's grab, wherever the pointer is let go
    window.addEventListener('pointerup', e => { if (e.button === 0 && this.toolDrag) { this.toolDrag = false; this.drawTool?.drop?.(e); } }, true);
    window.addEventListener('pointerup', e => { if (e.button === 0 && down && e.target !== dom) finish(e); });
    window.addEventListener('blur', () => { if (down) finish({ clientX: down.x || 0, clientY: down.y || 0, button: 0, shiftKey: false }); });
    dom.addEventListener('pointerup', e => {
      if (e.button !== 0 || !down) return;
      finish(e);
    });
    const finish = e => {
      const d = down;
      down = null;
      if (d.handle) { this.onHandle?.('end', this.follow(d.handle, e), e); return; }
      if (d.moving) { this.onDragEnd?.(e); return; }
      if (d.boxing) {
        this.boxEl.style.display = 'none';
        this.onBox?.(this.inBox(d.x, d.y, e.clientX, e.clientY), e);
        return;
      }
      this.onPick?.(d.hit ? d.hit.id : null, d.hit ? d.hit.face : -1, e);
    };
  }

  /** Snap the orbit target to the dead center of the build plate (0, 0, 0), keeping the
   *  current viewing direction and distance and clearing any damping drift. */
  recenterOnPlate() {
    this.controls._panOffset?.set?.(0, 0, 0);
    this.controls._sphericalDelta?.set?.(0, 0, 0);
    const v = this.camera.position.clone().sub(this.controls.target);
    if (v.lengthSq() < 1e-6) v.set(160, -220, 170);
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(v);
    this.controls.update();
    this.request();
  }

  /** Put the turning point on what the middle of the screen shows: the nearest part, else the
   *  plate (z = 0). It lies on the line of sight, so the picture does not move; only the point
   *  turns are made about. Nothing in the middle and the plate behind the camera: unchanged. */
  recentrePivot() {
    const r = this.renderer.domElement.getBoundingClientRect();
    const mid = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const hit = this.hit(mid);
    let p = hit?.point || null;
    if (!p) {
      const ray = this.ray(mid).ray, q = new THREE.Vector3();
      if (ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), q) && q.distanceTo(this.camera.position) < this.camera.far) p = q;
    }
    if (!p || p.distanceTo(this.camera.position) < 1e-3) return;
    this.controls.target.copy(p);
    this.controls.update();
  }

  ray(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    return ray;
  }

  /** Nearest part under a raycaster: {id, face (local triangle), point}. */
  hitWithRay(ray) {
    const vis = [...this.objs.values()].filter(o => o.group.visible);
    // the cut away side of a part being cut cannot be picked; parts not being cut are whole
    const keep = (id, p) => !(this.cutHere(id) && this.clipPlane.distanceToPoint(p) < 0);
    const h = ray.intersectObjects(vis.filter(o => !o.pickBvh).map(o => o.mesh), false).find(x => keep(x.object.userData.id, x.point));
    let best = h ? { id: h.object.userData.id, face: h.faceIndex, point: h.point, d: h.distance } : null;
    // big parts: their search tree (built in the worker), so a press on them answers at once
    for (const o of vis) {
      if (!o.pickBvh) continue;
      o.mesh.updateMatrixWorld();
      const lr = ray.ray.clone().applyMatrix4(o.mesh.matrixWorld.clone().invert());
      for (const x of o.pickBvh.raycast(lr, THREE.DoubleSide)) {
        const p = x.point.clone().applyMatrix4(o.mesh.matrixWorld), d = p.distanceTo(ray.ray.origin);
        if ((best && d >= best.d) || !keep(o.part.id, p)) continue;
        best = { id: o.part.id, face: (o.pickIndex[x.faceIndex * 3] / 3) | 0, point: p, d };   // the tree's triangle back to the part's own
      }
    }
    return best ? { id: best.id, face: best.face, point: best.point } : null;
  }

  /** Nearest part under a 3D origin/direction ray (used by VR laser pointers). */
  hitPartRay(origin, dir) {
    return this.hitWithRay(new THREE.Raycaster(origin, dir));
  }

  /** Nearest part under the pointer: {id, face (local triangle), point}. */
  hit(e) {
    return this.hitWithRay(this.ray(e));
  }

  /** Parts the selection box touches: any of the part's points (sampled), any of its
   *  triangle middles, or the box's own centre lying on it. */
  inBox(x0, y0, x1, y1) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const lo = [Math.min(x0, x1) - r.left, Math.min(y0, y1) - r.top], hi = [Math.max(x0, x1) - r.left, Math.max(y0, y1) - r.top];
    const out = [];
    const v = new THREE.Vector3();
    const inside = () => {
      if (v.z > 1) return false;   // behind the camera
      const sx = ((v.x + 1) / 2) * r.width, sy = ((1 - v.y) / 2) * r.height;
      return sx >= lo[0] && sx <= hi[0] && sy >= lo[1] && sy <= hi[1];
    };
    for (const [id, o] of this.objs) {
      if (!o.group.visible) continue;
      o.group.updateMatrixWorld();
      const m = o.group.matrixWorld, t = o.tris;
      const n = t.length / 9;
      const stride = Math.max(1, Math.floor(n / 4000));
      let hit = false;
      for (let f = 0; f < n && !hit; f += stride) {
        const i = f * 9;
        for (let k = 0; k < 9 && !hit; k += 3) { v.set(t[i + k], t[i + k + 1], t[i + k + 2]).applyMatrix4(m).project(this.camera); hit = inside(); }
        if (!hit) { v.set((t[i] + t[i + 3] + t[i + 6]) / 3, (t[i + 1] + t[i + 4] + t[i + 7]) / 3, (t[i + 2] + t[i + 5] + t[i + 8]) / 3).applyMatrix4(m).project(this.camera); hit = inside(); }
      }
      if (hit) out.push(id);
    }
    // a box drawn wholly inside one big part touches no point of it: take what is under its centre
    if (!out.length) {
      const e = { clientX: (x0 + x1) / 2, clientY: (y0 + y1) / 2 };
      const h = this.hit(e);
      if (h) out.push(h.id);
    }
    return out;
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    if (this.stereo) {
      // stereo: the backing store exactly the view's size in device pixels, shown at that size
      const dpr = window.devicePixelRatio || 1, r = this.el.getBoundingClientRect();
      const dw = Math.round(r.width * dpr), dh = Math.round(r.height * dpr);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(dw, dh, false);
      Object.assign(this.renderer.domElement.style, { width: dw / dpr + 'px', height: dh / dpr + 'px' });
      this.camera.aspect = dw / dh;
      this.camera.updateProjectionMatrix();
      this.request();
      return;
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    Object.assign(this.renderer.domElement.style, { width: '', height: '' });
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.request();
  }

  request() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.lost) return;
      this.controls.update();
      if (this.clipOn) this.updateClip();
      this.updateHandles();
      // from under the plate only the 10 mm lines show; the fine patch only when 1 mm spans 40 px or more
      const below = this.camera.position.z < 0;
      // 1 mm lines only when 1 mm spans about 2.7 px or more: further out they shimmer, and the 10 mm grid is enough
      // and faded in from there to full at 8 px, so lines too close to land evenly on pixels never band
      if (this.minorLines) {
        const px = 1 / this.pxAt(this.controls.target);
        this.minorLines.visible = !below && px >= 8 / 3;
        this.minorLines.material.opacity = Math.min(1, Math.max(0.15, (px - 8 / 3) / (8 - 8 / 3)));
      }
      if (this.fine) this.fine.visible = !below && this.pxAt(this.controls.target) <= 1 / 40;
      // panning moves at the orbit point's depth; close up that would crawl, so never slower than at 20 mm
      this.controls.panSpeed = Math.max(1, 20 / Math.max(0.01, this.camera.position.distanceTo(this.controls.target)));
      this.updateGuides();
      this.updateDepthRange();
      this.updateInside();
      this.aimLight();
      this.drawFrame();
    });
  }
  /** One frame: the view and the selection outline; in stereo, the right eye first (copied out to the
   *  right half straight after it is drawn), then the left eye, which stays in this canvas.
   *  Goggles: each half sits under its own lens, the halves already the eyes' width apart, so the
   *  eyes look straight ahead, side by side, each picture centred on its own half. The left eye is
   *  the view's own camera (clicks on the left half land exactly); the right eye is the same camera
   *  moved to its right, same lens, no frustum shift (a shift toward a meeting point is for one shared
   *  screen, and under lenses it pitched both pictures in like a mirror). The move puts the turning
   *  point 2 % of the half's width apart in the two pictures (nearer things more, farther less), from
   *  the distance to it and the view's width and lens, so it holds at any zoom and window size. Not
   *  the eyes' 63 mm: the view is often a few cm from a part, and 63 mm there saw it from 30 degrees
   *  either side, too far apart to fuse. */
  drawFrame() {
    if (this.xrActive) return;
    if (!this.stereo) { this.renderer.render(this.scene, this.camera); this.drawOutline(); return; }
    const main = this.camera, R = (this.eyeR ||= new THREE.PerspectiveCamera());
    R.copy(main, false);   // (place and lens only, never children)
    const tanH = (Math.tan(THREE.MathUtils.degToRad(main.fov / 2)) * main.aspect) / (main.zoom || 1);   // half the view's width at 1 mm off
    R.translateX(0.02 * 2 * main.position.distanceTo(this.controls.target) * tanH);
    R.updateMatrixWorld();
    R.projectionMatrix.copy(main.projectionMatrix); R.projectionMatrixInverse.copy(main.projectionMatrixInverse);
    try {
      for (const [eye, out] of [[R, true], [main, false]]) {
        this.camera = eye;
        this.renderer.render(this.scene, eye);
        this.drawOutline();
        if (out) this.stereo.copy(this.renderer.domElement);
      }
    } finally { this.camera = main; }
  }

  /** Probe whether this browser supports WebXR immersive-vr sessions. */
  async probeXR() {
    let ok = false;
    try { ok = !!(navigator.xr?.isSessionSupported && await navigator.xr.isSessionSupported('immersive-vr')); } catch { ok = false; }
    this.xrSupported = ok;
    this.onXRSupport?.(ok);
    return ok;
  }

  /** Enter locked WebXR stereoscopic 3D with full floating HUD and crash-proof controller/hand support. */
  enterVR() {
    if (this.xrActive) return Promise.resolve({ ok: true });
    if (!navigator.xr?.requestSession) {
      const why = !window.isSecureContext
        ? 'WebXR VR mode needs HTTPS or localhost (not a local file:// page). Open the hosted HTTPS site in your VR browser to use VR 3D.'
        : 'This browser does not offer WebXR VR headsets. Use View > Stereo (Side-by-side) for phone goggles or SBS monitors.';
      return Promise.resolve({ ok: false, why });
    }
    let req;
    try {
      req = navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local', 'local-floor', 'hand-tracking'] });
    } catch {
      try { req = navigator.xr.requestSession('immersive-vr'); }
      catch (e) { return Promise.resolve({ ok: false, why: e?.message || 'Could not start VR 3D session.' }); }
    }
    return req.then(async session => {
      this._preXrBg = this.scene.background;
      this.scene.background = new THREE.Color(this.bgColor);
      this.xrSession = session;
      this.xrActive = true;
      this._xrLastT = 0;
      this._xrPrevBtns.clear();
      this._xrSelectSet.clear();
      this._xrSqueezeSet.clear();
      this._xrGrab = null;
      this._xrBaseHeadQuat = null;
      this._xrLocalSpace = null;
      this._xrViewerSpace = null;
      this.renderer.xr.enabled = true;
      this.renderer.xr.cameraAutoUpdate = false;

      const onSelectStart = ev => { if (ev?.inputSource) this._xrSelectSet.add(ev.inputSource); };
      const onSelectEnd = ev => { if (ev?.inputSource) this._xrSelectSet.delete(ev.inputSource); };
      const onSqueezeStart = ev => { if (ev?.inputSource) this._xrSqueezeSet.add(ev.inputSource); };
      const onSqueezeEnd = ev => { if (ev?.inputSource) this._xrSqueezeSet.delete(ev.inputSource); };
      const onInputsChange = ev => {
        for (const s of (ev?.removed || [])) { this._xrSelectSet.delete(s); this._xrSqueezeSet.delete(s); }
      };
      this._xrListeners = { onSelectStart, onSelectEnd, onSqueezeStart, onSqueezeEnd, onInputsChange };
      session.addEventListener('selectstart', onSelectStart);
      session.addEventListener('selectend', onSelectEnd);
      session.addEventListener('squeezestart', onSqueezeStart);
      session.addEventListener('squeezeend', onSqueezeEnd);
      session.addEventListener('inputsourceschange', onInputsChange);

      const onEnd = () => {
        session.removeEventListener('end', onEnd);
        if (this._xrListeners) {
          session.removeEventListener('selectstart', this._xrListeners.onSelectStart);
          session.removeEventListener('selectend', this._xrListeners.onSelectEnd);
          session.removeEventListener('squeezestart', this._xrListeners.onSqueezeStart);
          session.removeEventListener('squeezeend', this._xrListeners.onSqueezeEnd);
          session.removeEventListener('inputsourceschange', this._xrListeners.onInputsChange);
          this._xrListeners = null;
        }
        if (this.xrSession !== session) return;
        this.renderer.xr.setAnimationLoop(null);
        this.renderer.xr.enabled = false;
        this.xrSession = null;
        this.xrActive = false;
        this._xrGrab = null;
        this._xrBaseHeadQuat = null;
        this._xrLocalSpace = null;
        this._xrViewerSpace = null;
        this._xrSelectSet.clear();
        this._xrSqueezeSet.clear();
        this.vrHud?.enable(false);
        this.scene.background = this._preXrBg;
        this._preXrBg = null;
        this.resize();
        this.request();
        this.onXRChange?.(false);
      };
      session.addEventListener('end', onEnd);

      try { this._xrLocalSpace = await session.requestReferenceSpace('local'); } catch { this._xrLocalSpace = null; }
      try { this._xrViewerSpace = await session.requestReferenceSpace('viewer'); } catch { this._xrViewerSpace = null; }
      this.renderer.xr.setReferenceSpaceType(this._xrLocalSpace ? 'local' : 'viewer');

      this.vrHud?.enable(true);
      this.renderer.xr.setAnimationLoop((t, frame) => this.drawXRFrame(t, frame));
      try {
        await this.renderer.xr.setSession(session);
        try { this.renderer.xr.setFoveation?.(0.2); } catch { /* unsupported */ }
      } catch (e) {
        onEnd();
        try { await session.end(); } catch { /* already ended */ }
        return { ok: false, why: e?.message || 'Failed to attach WebXR session.' };
      }
      this.xrSupported = true;
      this.onXRChange?.(true);
      return { ok: true };
    }).catch(e => {
      const msg = e?.message || '';
      if (/not supported|unavailable/i.test(msg)) {
        return { ok: false, why: !window.isSecureContext
          ? 'WebXR VR mode needs HTTPS or localhost (not a local file:// page). Open the hosted HTTPS site in your VR browser to use VR 3D.'
          : 'This browser does not offer WebXR VR headsets. Use View > Stereo (Side-by-side) for phone goggles or SBS monitors.' };
      }
      return { ok: false, why: msg || 'VR 3D session was declined or unavailable.' };
    });
  }

  async exitVR() {
    if (!this.xrSession) return;
    try { await this.xrSession.end(); } catch { /* already ended */ }
  }

  /** Safely get a WebXR input space pose in viewer coordinates; never throws. */
  _poseInViewer(frame, space, hand = null) {
    if (!frame) return null;
    const toPose = p => {
      if (!p?.transform) return null;
      const t = p.transform.position, o = p.transform.orientation;
      return {
        pos: new THREE.Vector3(t.x, t.y, t.z),
        quat: new THREE.Quaternion(o.x, o.y, o.z, o.w),
      };
    };
    if (space) {
      if (this._xrViewerSpace) {
        try {
          const p = frame.getPose(space, this._xrViewerSpace);
          if (p) return toPose(p);
        } catch { /* fall through */ }
      }
      if (this._xrLocalSpace && this._xrViewerSpace) {
        try {
          const pv = frame.getPose(this._xrViewerSpace, this._xrLocalSpace);
          const ps = frame.getPose(space, this._xrLocalSpace);
          if (pv?.transform?.matrix && ps?.transform?.matrix) {
            const mv = new THREE.Matrix4().fromArray(pv.transform.matrix).invert();
            const ms = new THREE.Matrix4().fromArray(ps.transform.matrix);
            const rel = mv.multiply(ms);
            const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
            rel.decompose(pos, quat, scale);
            return { pos, quat };
          }
        } catch { /* fall through */ }
      }
      const ref = this.renderer.xr.getReferenceSpace?.();
      if (ref) {
        try {
          const p = frame.getPose(space, ref);
          if (p) return toPose(p);
        } catch { /* fall through */ }
      }
    }
    if (hand && frame.getJointPose) {
      const targetSpace = this._xrViewerSpace || this.renderer.xr.getReferenceSpace?.();
      if (targetSpace) {
        for (const name of ['index-finger-tip', 'wrist']) {
          try {
            const j = hand.get?.(name);
            if (!j) continue;
            const jp = frame.getJointPose(j, targetSpace);
            if (jp) return toPose(jp);
          } catch { /* ignore joint error */ }
        }
      }
    }
    return null;
  }

  /** Apply VR controller & hand input: laser point/click/drag on HUD & 3D scene,
   *  thumbstick scroll/orbit/pan/zoom, grip air-grab. No button ever exits VR. */
  stepXRInput(frame, dt) {
    const sources = this.xrSession?.inputSources;
    if (!sources || !sources.length) {
      this._xrGrab = null;
      this.vrHud?.stepInput([]);
      return false;
    }
    const dead = v => Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85;
    let moved = false;
    let activeGrab = null;
    const rays = [];

    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      if (!src) continue;
      const gp = src.gamepad;
      const key = `${src.handedness || 'n'}:${i}`;
      const prev = this._xrPrevBtns.get(key) || [];
      const down = gp?.buttons ? gp.buttons.map(b => !!b?.pressed) : [];
      const edge = idx => !!(down[idx] && !prev[idx]);

      const triggerDown = !!down[0] || this._xrSelectSet.has(src);
      const prevTrigger = !!prev._trig;
      const gripDown = !!down[1] || this._xrSqueezeSet.has(src);

      // Compute viewer-space pose safely for laser pointing and air-grabbing.
      const rayPose = this._poseInViewer(frame, src.targetRaySpace || src.gripSpace, src.hand);
      if (rayPose && this._xrCamCenter && this._xrBaseQuat) {
        const origin = this._xrCamCenter.clone().add(
          rayPose.pos.clone().applyQuaternion(this._xrBaseQuat).multiplyScalar(this._xrMmPerMeter)
        );
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(rayPose.quat).applyQuaternion(this._xrBaseQuat).normalize();
        rays.push({
          hand: src.handedness || `h${i}`,
          origin,
          dir,
          pressed: triggerDown,
          justPressed: triggerDown && !prevTrigger,
          justReleased: !triggerDown && prevTrigger,
        });
      }

      if (gp) {
        // Button 4 (A/X): Fit view. Button 5 (B/Y): safe cancel (NEVER exits VR). Button 3 (stick): plate middle.
        if (edge(4)) { if (this.onXRFit) this.onXRFit(); else this.view(null, [...this.selected]); moved = true; }
        if (edge(5)) { this.onXRCancel?.(); }
        if (edge(3)) { this.viewPlate(); moved = true; }

        const ax = gp.axes || [];
        const sx = dead(ax.length >= 4 ? ax[2] : (ax[0] || 0));
        const sy = dead(ax.length >= 4 ? ax[3] : (ax[1] || 0));
        const panZoom = src.handedness === 'left' || gripDown;
        if (sx || sy) {
          const scrolled = !!(sy && this.vrHud?.scrollAtPointer(sx, sy, dt));
          if (!scrolled) {
            if (panZoom) {
              if (sy) {
                if (this.zoomLock) this.recenterOnPlate();
                const v = this.camera.position.clone().sub(this.controls.target);
                let d = v.length();
                if (d < 1e-3) { v.set(160, -220, 170); d = v.length(); }
                let d1 = Math.max(0.5, d * Math.exp(sy * 1.6 * dt));
                if (this.floor && sy < 0 && v.z > 1) d1 = Math.max(d1, d / v.z);
                this.camera.position.copy(this.controls.target).addScaledVector(v, d1 / d);
                moved = true;
              }
              if (sx) {
                this.camera.updateMatrixWorld();
                const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
                const d = Math.max(10, this.camera.position.distanceTo(this.controls.target));
                const shift = right.multiplyScalar(sx * d * 1.1 * dt);
                this.camera.position.add(shift);
                this.controls.target.add(shift);
                moved = true;
              }
            } else {
              const v = this.camera.position.clone().sub(this.controls.target);
              const d = Math.max(0.5, v.length());
              const sph = new THREE.Spherical().setFromVector3(new THREE.Vector3(v.x, v.z, -v.y));
              sph.theta -= sx * 1.8 * dt;
              sph.phi = Math.max(0.04, Math.min(Math.PI - 0.04, sph.phi + sy * 1.4 * dt));
              const out = new THREE.Vector3().setFromSpherical(sph);
              this.camera.position.copy(this.controls.target).add(new THREE.Vector3(out.x, -out.z, out.y).setLength(d));
              moved = true;
            }
          }
        }
      }

      // Grip air-grab orbits (right hand) or pans (left hand) using crash-proof pose lookup.
      if (gripDown) {
        const gpPose = this._poseInViewer(frame, src.gripSpace || src.targetRaySpace, src.hand);
        if (gpPose) {
          const cur = gpPose.pos;
          if (this._xrGrab && this._xrGrab.key === key) {
            const delta = cur.clone().sub(this._xrGrab.pos);
            if (src.handedness === 'left') {
              this.camera.updateMatrixWorld();
              const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
              const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
              const d = Math.max(10, this.camera.position.distanceTo(this.controls.target));
              const shift = right.multiplyScalar(-delta.x * d * 2).addScaledVector(up, -delta.y * d * 2);
              this.camera.position.add(shift);
              this.controls.target.add(shift);
              moved = true;
            } else if (delta.lengthSq() > 1e-8) {
              const v = this.camera.position.clone().sub(this.controls.target);
              const d = Math.max(0.5, v.length());
              const sph = new THREE.Spherical().setFromVector3(new THREE.Vector3(v.x, v.z, -v.y));
              sph.theta += delta.x * 4.5;
              sph.phi = Math.max(0.04, Math.min(Math.PI - 0.04, sph.phi + delta.y * 4.5));
              const out = new THREE.Vector3().setFromSpherical(sph);
              this.camera.position.copy(this.controls.target).add(new THREE.Vector3(out.x, -out.z, out.y).setLength(d));
              moved = true;
            }
          }
          activeGrab = { key, pos: cur };
        }
      }

      down._trig = triggerDown;
      this._xrPrevBtns.set(key, down);
    }

    this._xrGrab = activeGrab;
    this.vrHud?.stepInput(rays);
    if (moved) this.controls.update();
    return moved;
  }

  /** Sync Three.js WebXR left/right eye cameras to the locked CAD camera, framing the floating
   *  HUD comfortably inside Quest's wide lens FOV with #view aligned directly onto the 3D scene. */
  syncXRCameras(frame) {
    this.camera.updateMatrixWorld(true);
    const xrCam = this.renderer.xr.getCamera();
    const subCams = xrCam.cameras;
    if (!subCams?.length) return;
    let ipdMeters = 0.063;
    if (subCams.length >= 2) {
      const m = subCams[0].position.distanceTo(subCams[1].position);
      if (m >= 0.01 && m <= 0.12) ipdMeters = m;
    }

    let basePos = this.camera.position.clone();
    let baseQuat = this.camera.quaternion.clone();
    if (this.vrLocked === false && frame) {
      const refSpace = this.renderer.xr.getReferenceSpace();
      let pose = null;
      try { pose = refSpace && frame.getViewerPose(refSpace); } catch { pose = null; }
      if (pose) {
        const o = pose.transform.orientation;
        const q = new THREE.Quaternion(o.x, o.y, o.z, o.w);
        if (!this._xrBaseHeadQuat) this._xrBaseHeadQuat = q.clone();
        const deltaQ = this._xrBaseHeadQuat.clone().invert().multiply(q);
        const offset = this.camera.position.clone().sub(this.controls.target).applyQuaternion(deltaQ);
        basePos = this.controls.target.clone().add(offset);
        baseQuat = baseQuat.multiply(deltaQ);
      }
    }

    const p0m = subCams[0].projectionMatrix.elements;
    const px = Math.abs(p0m[0]) || 1;
    const py = Math.abs(p0m[5]) || 1;
    const appRect = this.vrHud?.appRect || { left: 0, top: 0, width: 1256, height: 844 };
    const viewRect = this.renderer.domElement.getBoundingClientRect();
    const aspectApp = Math.max(0.5, appRect.width / Math.max(1, appRect.height));
    const hTan = Math.min(1.52 / py, (1.48 / px) / aspectApp);
    const wTan = hTan * aspectApp;
    const deskTan = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const viewHFrac = Math.max(0.4, viewRect.height / Math.max(1, appRect.height));
    const dDesk = Math.max(0.5, basePos.distanceTo(this.controls.target));
    const dVr = Math.max(0.5, dDesk * (deskTan / (hTan * viewHFrac)));
    const focusM = Math.max(0.15, this.vrFocusMeters || 0.55);
    const baseline = dVr * (ipdMeters / focusM);

    const du = ((viewRect.left - appRect.left) + viewRect.width * 0.5) / Math.max(1, appRect.width) - 0.5;
    const dv = 0.5 - ((viewRect.top - appRect.top) + viewRect.height * 0.5) / Math.max(1, appRect.height);

    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(baseQuat).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(baseQuat).normalize();
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(baseQuat).normalize();
    const camCenter = this.controls.target.clone()
      .addScaledVector(fwd, -dVr)
      .addScaledVector(right, -(du * wTan * dVr))
      .addScaledVector(up, -(dv * hTan * dVr));

    this._xrCamCenter = camCenter.clone();
    this._xrBaseQuat = baseQuat.clone();
    this._xrDVr = dVr;
    this._xrMmPerMeter = dVr / 1.1;

    const avgX = subCams.reduce((s, c) => s + c.position.x, 0) / subCams.length;
    const near = this.camera.near, far = this.camera.far;
    for (let i = 0; i < subCams.length; i++) {
      const sc = subCams[i];
      let sign = 0;
      if (subCams.length >= 2) {
        const dx = sc.position.x - avgX;
        sign = Math.abs(dx) > 1e-5 ? dx / ipdMeters : (i === 0 ? -0.5 : 0.5);
      }
      sc.position.copy(camCenter).addScaledVector(right, sign * baseline);
      sc.quaternion.copy(baseQuat);
      sc.scale.set(1, 1, 1);
      sc.matrix.compose(sc.position, sc.quaternion, sc.scale);
      sc.matrixWorld.copy(sc.matrix);
      sc.matrixWorldInverse.copy(sc.matrixWorld).invert();

      const pe = sc.projectionMatrix.elements;
      pe[10] = -(far + near) / (far - near);
      pe[11] = -1;
      pe[14] = -(2 * far * near) / (far - near);
      pe[15] = 0;
      sc.projectionMatrixInverse.copy(sc.projectionMatrix).invert();
      sc.near = near;
      sc.far = far;
      sc.layers.mask = this.camera.layers.mask;
    }

    xrCam.position.copy(camCenter);
    xrCam.quaternion.copy(baseQuat);
    xrCam.scale.set(1, 1, 1);
    xrCam.matrix.compose(xrCam.position, xrCam.quaternion, xrCam.scale);
    xrCam.matrixWorld.copy(xrCam.matrix);
    xrCam.matrixWorldInverse.copy(xrCam.matrixWorld).invert();
    xrCam.layers.mask = this.camera.layers.mask;
    xrCam.projectionMatrix.copy(subCams[0].projectionMatrix);
    if (subCams.length >= 2) {
      const ue = xrCam.projectionMatrix.elements;
      const p0 = subCams[0].projectionMatrix.elements, p1 = subCams[1].projectionMatrix.elements;
      const halfB = 0.5 * baseline;
      const l0 = near * (p0[8] - 1) / p0[0] - halfB, r0 = near * (p0[8] + 1) / p0[0] - halfB;
      const l1 = near * (p1[8] - 1) / p1[0] + halfB, r1 = near * (p1[8] + 1) / p1[0] + halfB;
      const b0 = near * (p0[9] - 1) / p0[5], t0 = near * (p0[9] + 1) / p0[5];
      const L = Math.min(l0, l1), R = Math.max(r0, r1);
      xrCam.projectionMatrix.makePerspective(L, R, t0, b0, near, far);
      ue[10] = -(far + near) / (far - near);
      ue[14] = -(2 * far * near) / (far - near);
    }
    xrCam.projectionMatrixInverse.copy(xrCam.projectionMatrix).invert();

    this.vrHud?.place(camCenter, baseQuat, dVr, wTan * dVr, hTan * dVr);
  }

  /** Render per-eye silhouette outlines onto the active XR render target without disturbing XR camera state. */
  drawXROutlines() {
    if (!this.root.visible) return;
    const shown = [...this.selected].map(id => this.objs.get(id)).filter(o => o && o.group.visible && o.mesh.visible);
    if (!shown.length) return;
    const r = this.renderer, prevRT = r.getRenderTarget();
    if (!prevRT) return;
    const subCams = r.xr.getCamera().cameras;
    if (!subCams?.length) return;
    const clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    const auto = r.autoClear, prevXR = r.xr.enabled;
    const prevVp = prevRT.viewport.clone(), prevSc = prevRT.scissor.clone(), prevScTest = prevRT.scissorTest;
    this.maskMat.clippingPlanes = this.clipOn ? [this.clipPlane] : null;
    try {
      r.xr.enabled = false;
      for (const sc of subCams) {
        const vp = sc.viewport;
        const w = Math.max(1, Math.round(vp.z)), h = Math.max(1, Math.round(vp.w));
        if (this.maskRT.width !== w || this.maskRT.height !== h) this.maskRT.setSize(w, h);
        this.maskRT.scissorTest = false;
        this.outlineMat.uniforms.texel.value.set(1 / w, 1 / h);
        this.outlineMat.uniforms.width.value = 2;
        const prevMask = sc.layers.mask;
        r.setRenderTarget(this.maskRT);
        r.setClearColor(0x000000, 1);
        r.clear();
        sc.layers.set(2);
        this.scene.overrideMaterial = this.maskMat;
        r.render(this.scene, sc);
        this.scene.overrideMaterial = null;
        sc.layers.mask = prevMask;

        r.setRenderTarget(prevRT);
        r.setClearColor(clear, alpha);
        r.autoClear = false;
        r.setViewport(vp.x, vp.y, vp.z, vp.w);
        r.setScissor(vp.x, vp.y, vp.z, vp.w);
        r.setScissorTest(true);
        r.render(this.outlineScene, this.outlineCam);
      }
    } finally {
      this.scene.overrideMaterial = null;
      r.xr.enabled = prevXR;
      r.autoClear = auto;
      r.setClearColor(clear, alpha);
      prevRT.viewport.copy(prevVp);
      prevRT.scissor.copy(prevSc);
      prevRT.scissorTest = prevScTest;
      r.setRenderTarget(prevRT);
      r.setScissorTest(false);
    }
  }

  /** One WebXR animation frame: sync eye cameras & HUD plane, apply safe controller/hand input,
   *  draw stereo 3D scene + outlines + floating workspace HUD overlay. */
  drawXRFrame(time, frame) {
    if (this.lost || !this.xrActive) return;
    const dt = this._xrLastT ? Math.min(0.1, (time - this._xrLastT) / 1000) : 0.016;
    this._xrLastT = time;
    this.controls.update();
    if (this.clipOn) this.updateClip();
    this.updateHandles();
    this.updateDepthRange();
    this.syncXRCameras(frame);
    let moved = false;
    try { moved = this.stepXRInput(frame, dt); } catch { /* never break XR loop */ }
    if (moved) {
      this.controls.update();
      if (this.clipOn) this.updateClip();
      this.updateHandles();
      this.updateDepthRange();
      this.syncXRCameras(frame);
    }
    const below = this.camera.position.z < 0;
    if (this.minorLines) {
      const px = 1 / this.pxAt(this.controls.target);
      this.minorLines.visible = !below && px >= 8 / 3;
      this.minorLines.material.opacity = Math.min(1, Math.max(0.15, (px - 8 / 3) / (8 - 8 / 3)));
    }
    if (this.fine) this.fine.visible = !below && this.pxAt(this.controls.target) <= 1 / 40;
    this.updateGuides();
    this.updateInside();
    this.aimLight();
    this.renderer.render(this.scene, this.camera);
    try { this.drawXROutlines(); } catch { /* non-fatal */ }
    try { this.vrHud?.render(this.renderer, this.camera); } catch { /* non-fatal */ }
  }

  /** Near and far follow the camera, so zooming out never cuts the model off at the back and
   *  coming close never cuts a surface open in front. Set before each frame. */
  updateDepthRange() {
    const cam = this.camera, d = cam.position.distanceTo(this.controls.target);
    if (!this.sceneBox || this.sceneBoxDirty) {
      const b = new THREE.Box3();
      for (const o of this.objs.values()) if (o.group.visible) b.union(new THREE.Box3().setFromObject(o.mesh));
      const [hw, hd] = this.plateHalf || [300, 300];
      b.expandByPoint(new THREE.Vector3(-hw, -hd, 0)).expandByPoint(new THREE.Vector3(hw, hd, 0));
      this.sceneBox = b; this.sceneBoxDirty = false;
      this.sceneSphere = b.getBoundingSphere(new THREE.Sphere());
    }
    const s = this.sceneSphere;
    const far = Math.max(cam.position.distanceTo(s.center) + s.radius, d * 4) * 1.5;
    const near = Math.min(Math.max(0.01, d / 1000), far / 1000);
    if (Math.abs(near - cam.near) > cam.near * 0.05 || Math.abs(far - cam.far) > cam.far * 0.05) {
      cam.near = near; cam.far = far; cam.updateProjectionMatrix();
    }
  }

  // ---- selection outline --------------------------------------------------------------------
  // The selected parts are drawn white into a mask, then a ring of pixels just outside the mask
  // is painted in the selection color. It follows the true silhouette of any shape (a cone's
  // sloped sides as well as a box's edges); the feature lines still light up as before.
  // Costs one extra draw of the selected parts only, and nothing when none is selected. All three
  // passes (clearing the mask, drawing it, the ring) keep to the selection's box on screen plus
  // the ring's reach, so a small part selected in a big window costs a small patch, not the
  // whole screen three times. The mask is one channel with no depth: it only says covered or not.
  initOutline() {
    this.maskRT = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RedFormat, depthBuffer: false });
    this.maskMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.outlineMat = new THREE.ShaderMaterial({
      uniforms: { mask: { value: this.maskRT.texture }, texel: { value: new THREE.Vector2(1, 1) }, color: { value: new THREE.Color(C.edgeSel) }, width: { value: 2 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `uniform sampler2D mask; uniform vec2 texel; uniform vec3 color; uniform float width; varying vec2 vUv;
        void main() {
          if (texture2D(mask, vUv).r > 0.5) discard;
          float m = 0.0;
          for (int i = 0; i < 16; i++) {
            float a = float(i) * 0.3926991;
            vec2 d = vec2(cos(a), sin(a)) * texel;
            m = max(m, texture2D(mask, vUv + d * width).r);
            m = max(m, texture2D(mask, vUv + d * width * 0.5).r);
          }
          if (m < 0.5) discard;
          gl_FragColor = vec4(color, 1.0);
          #include <colorspace_fragment>
        }`,
      depthTest: false, depthWrite: false, transparent: true,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.outlineMat);
    quad.frustumCulled = false;
    this.outlineScene = new THREE.Scene();
    this.outlineScene.add(quad);
    this.outlineCam = new THREE.Camera();
  }
  drawOutline() {
    if (!this.root.visible) return;
    const shown = [...this.selected].map(id => this.objs.get(id)).filter(o => o && o.group.visible && o.mesh.visible);
    if (!shown.length) return;
    const r = this.renderer, size = r.getDrawingBufferSize(new THREE.Vector2());
    if (this.maskRT.width !== size.x || this.maskRT.height !== size.y) this.maskRT.setSize(size.x, size.y);
    const width = 2 * r.getPixelRatio();
    this.outlineMat.uniforms.texel.value.set(1 / size.x, 1 / size.y);
    this.outlineMat.uniforms.width.value = width;
    // the selection's box on screen, in drawing-buffer pixels (GL's, from the bottom left): the
    // corners of each part's own box, projected. A corner behind the camera: the whole screen.
    const cam = this.camera, v = new THREE.Vector3(), bb = new THREE.Box3();
    cam.updateMatrixWorld();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, all = false;
    for (const o of shown) {
      const gb = o.mesh.geometry.boundingBox;
      if (!gb) { all = true; break; }
      if (gb.isEmpty()) continue;   // (an empty mesh draws nothing)
      o.mesh.updateMatrixWorld();
      bb.copy(gb).applyMatrix4(o.mesh.matrixWorld);
      for (let k = 0; k < 8 && !all; k++) {
        v.set(k & 1 ? bb.max.x : bb.min.x, k & 2 ? bb.max.y : bb.min.y, k & 4 ? bb.max.z : bb.min.z).applyMatrix4(cam.matrixWorldInverse);
        if (v.z > -1e-6) { all = true; break; }
        v.applyMatrix4(cam.projectionMatrix);
        const px = (v.x + 1) / 2 * size.x, py = (v.y + 1) / 2 * size.y;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      if (all) break;
    }
    if (!all && !(x1 >= x0 && y1 >= y0)) return;
    // the ring reaches `width` pixels out (plus one for the blend between pixels); the mask is
    // cleared three times that far out, so every pixel the ring pass reads (its box rounded out to
    // whole CSS pixels, then `width` and a blend further) was cleared this frame
    const pad = Math.ceil(width) + 2;
    const rect = p => {
      if (all) return [0, 0, size.x, size.y];
      const a = Math.max(0, Math.floor(x0 - p)), b = Math.max(0, Math.floor(y0 - p));
      return [a, b, Math.min(size.x, Math.ceil(x1 + p)) - a, Math.min(size.y, Math.ceil(y1 + p)) - b];
    };
    const ring = rect(pad), clearBox = rect(3 * pad);
    if (ring[2] <= 0 || ring[3] <= 0) return;   // wholly off screen
    this.maskMat.clippingPlanes = this.clipOn ? [this.clipPlane] : null;
    const clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha(), layers = this.camera.layers.mask;
    this.maskRT.scissor.set(...clearBox);
    this.maskRT.scissorTest = true;
    r.setRenderTarget(this.maskRT);
    r.setClearColor(0x000000, 1);
    r.clear();
    this.camera.layers.set(2);
    this.scene.overrideMaterial = this.maskMat;
    r.render(this.scene, this.camera);
    this.scene.overrideMaterial = null;
    this.camera.layers.mask = layers;
    r.setRenderTarget(null);
    r.setClearColor(clear, alpha);
    const auto = r.autoClear, pr = r.getPixelRatio();
    r.autoClear = false;
    // the view's scissor is in CSS pixels (the renderer multiplies by its pixel ratio): one more
    // pixel each way covers its rounding
    r.setScissor(ring[0] / pr - 1, ring[1] / pr - 1, ring[2] / pr + 2, ring[3] / pr + 2);
    r.setScissorTest(true);
    try { r.render(this.outlineScene, this.outlineCam); } finally { r.setScissorTest(false); r.autoClear = auto; }
  }

  // ---- parts -------------------------------------------------------------------------------
  /** Show these parts. meshes: Map(id -> {key, tris}) in each part's own frame. */
  sync(parts, meshes, keep = false) {
    const seen = new Set();
    for (const p of parts) {
      seen.add(p.id);
      const m = meshes.get(p.id);
      let o = this.objs.get(p.id);
      if (!m) continue;
      if (!o || o.key !== m.key || o.hole !== !!p.hole) {
        if (o) this.drop(o);
        o = this.build(p, m);
        this.objs.set(p.id, o);
      }
      o.part = p;
      if (o.body) o.body.color.set(p.color || C.body);   // color never needs a rebuild
      this.place(o.group, p.xform);
      o.group.visible = !p.hidden && (!this.soloId || this.soloId.has(p.id)) && !this.peekOff.has(p.id);
    }
    // keep: parts just gone (joined into a group still being built) stay on screen until it is
    // ready, so nothing blinks out; the app marks them busy meanwhile
    this.kept = new Set();
    for (const [id, o] of this.objs) if (!seen.has(id)) {
      if (keep) { this.kept.add(id); continue; }
      this.drop(o); this.objs.delete(id);
    }
    this.sceneBoxDirty = true;
    this.paintSelection();
    this.request();
  }

  build(p, m) {
    // no normals: every part material is flat shaded, which takes each face's normal from its
    // points on the GPU; the normals were a second copy of the mesh that nothing read
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.tris, 3));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    const group = new THREE.Group();
    const hole = !!p.hole;
    // each solid gets its own material so it can carry its own color
    const cut = this.cutHere(p.id) ? [this.clipPlane] : null;
    const body = hole ? null : new THREE.MeshLambertMaterial({ color: p.color || C.body, flatShading: true, polygonOffset: true,
      polygonOffsetFactor: 1, polygonOffsetUnits: 1, clippingPlanes: cut });
    const mesh = new THREE.Mesh(g, hole ? this.mats.hole : body);
    mesh.userData = { id: p.id, hole };
    group.add(mesh);
    // the inside of the walls, seen through a cut: the theme's inside color, barely there, so the
    // part reads as hollow and what is inside it shows (its own, so only parts being cut are cut).
    // Drawn only while it can be seen (showBack); a mesh not known to be closed counts as open.
    const insideMat = hole ? null : this.mats.inside.clone();
    const open = m.open !== false;
    let back = null;
    if (insideMat) { insideMat.clippingPlanes = cut; back = new THREE.Mesh(g, insideMat); back.visible = open || !!cut; group.add(back); }
    // overhangs: stripes over the faces that hang out past the set angle (a pattern, not a hue)
    const overMat = hole ? null : this.overhangMat(cut);
    let over = null;
    if (overMat) { over = new THREE.Mesh(g, overMat); over.visible = this.overhangDeg != null; over.raycast = () => {}; over.renderOrder = 1; group.add(over); }
    // feature lines: small parts here and now (the worker's typed-array method, same 40 degree
    // rule); big ones from the worker, filled in when ready (on the page 4 s at 1.2 million)
    const small = m.tris.length / 9 <= 30000;
    const lines = new THREE.BufferGeometry();
    if (small) lines.setAttribute('position', new THREE.BufferAttribute(featureEdges(m.tris, 40), 3));
    const edges = new THREE.LineSegments(lines, hole ? this.mats.holeEdge : this.mats.edge);
    if (hole && small) edges.computeLineDistances();
    group.add(edges);
    this.root.add(group);
    const o = { group, mesh, back, over, overMat, edges, body, insideMat, key: m.key, tris: m.tris, hole, open, part: p };
    // big parts' feature lines, their search tree (for picking and for the inside test, which
    // otherwise scans every triangle each frame while the camera is in the part's box: 15 fps at
    // 237k) and their faults, all worked out in the worker from one copy (extrasWanted says which)
    const big = this.extrasWanted(o);
    if (big) queueMicrotask(() => this.onNeedExtras?.(p.id, m.key, m.tris));
    if (this.faultsOn && !big?.faults) this.addFaults(o);
    return o;
  }

  /** What a part still needs from the worker, or null: feature lines (over 30000 triangles), a
   *  search tree (over 20000), faults (over 30000, while shown). Asked again when its turn comes,
   *  so a part rebuilt or gone meanwhile is skipped (pass the key the request was made for). */
  extrasWanted(o, key) {
    if (typeof o === 'string') { o = this.objs.get(o); if (!o || o.key !== key) return null; }
    const n = o.tris.length / 9;
    const w = { edges: n > 30000 && !o.edgesIn, bvh: n > 20000 && !o.pickBvh, faults: n > 30000 && !!this.faultsOn && !o.faults };
    return w.edges || w.bvh || w.faults ? w : null;
  }
  /** The worker's answer for the part's mesh with this key (a newer mesh wins). */
  setExtras(id, key, r) {
    const o = this.objs.get(id);
    if (!o || o.key !== key) return;
    if (r.bvh) this.setBvh(id, key, r.bvh);
    if (r.segs) this.setEdges(id, key, r.segs);
    if (r.faults && !o.faults) { this.addFaults(o, r.faults); o.faults.visible = !!this.faultsOn && !o.hiddenFor; }
    this.request();
  }

  /** Fault highlight: where each part is not closed, as yellow lines with a dot at each end,
   *  drawn through the model so a fault on the far side is still found. Off by default. */
  setFaults(on) {
    this.faultsOn = on;
    for (const o of this.objs.values()) {
      if (on && !o.faults) this.addFaults(o);
      if (o.faults) o.faults.visible = on && !o.hiddenFor;   // (a part showing a preview keeps them hidden)
    }
    this.request();
  }
  addFaults(o, found = null) {
    const f = found || faultEdges(o.tris);
    o.faultCount = f;
    if (!f.segs.length) { o.faults = new THREE.Group(); o.group.add(o.faults); return; }
    if (!this.mats.fault) {
      this.mats.fault = new THREE.LineBasicMaterial({ color: 0xffe066, depthTest: false, transparent: true });
      this.mats.faultDot = new THREE.PointsMaterial({ color: 0xffe066, size: 6, sizeAttenuation: false, depthTest: false, transparent: true });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(f.segs, 3));
    const grp = new THREE.Group();
    const lines = new THREE.LineSegments(g, this.mats.fault), dots = new THREE.Points(g, this.mats.faultDot);
    lines.renderOrder = dots.renderOrder = 10;
    grp.add(lines, dots);
    o.faults = grp;
    o.group.add(grp);
  }

  drop(o) {
    o.group.traverse(c => { if (c.geometry) c.geometry.dispose(); });
    o.body?.dispose(); o.insideMat?.dispose(); o.overMat?.dispose();
    o.seeThrough?.dispose();
    for (const [id, x] of this.objs) if (x === o) this.insideIds?.delete(id);
    this.root.remove(o.group);
  }

  place(obj, x) {
    obj.position.set(...(x?.pos || [0, 0, 0]));
    const r = (x?.rot || [0, 0, 0]).map(d => (d * Math.PI) / 180);
    obj.rotation.set(r[0], r[1], r[2], 'XYZ');
    obj.scale.set(...(x?.scale || [1, 1, 1]));
  }

  /** History view: show these parts in place of the part ids given (the rest stay as they are,
   *  unless others is false: then only these show), or null to go back.
   *  items: [{tris, xform, color, hole}] in each part's own frame. */
  showPast(items, replace = [], others = true) {
    if (this.past) { this.past.traverse(c => { c.geometry?.dispose(); if (c.material && c.material !== this.mats.hole && c.material !== this.mats.inside) c.material.dispose(); }); this.scene.remove(this.past); this.past = null; }
    for (const id of this.pastHidden || []) { const o = this.objs.get(id); if (o) o.group.visible = !o.part?.hidden && (!this.soloId || this.soloId.has(id)) && !this.peekOff.has(id); }
    this.pastHidden = null;
    this.root.visible = !items || others;
    if (items) {
      this.pastHidden = [...replace];
      for (const id of replace) { const o = this.objs.get(id); if (o) o.group.visible = false; }
      this.past = new THREE.Group();
      for (const it of items) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(it.tris, 3));   // (flat shaded: no normals needed)
        const grp = new THREE.Group();
        grp.add(new THREE.Mesh(g, it.hole ? this.mats.hole : new THREE.MeshLambertMaterial({ color: it.color || C.body, flatShading: true })));
        if (!it.hole) grp.add(new THREE.Mesh(g, this.mats.inside));
        this.place(grp, it.xform);
        this.past.add(grp);
      }
      this.scene.add(this.past);
    }
    this.request();
  }

  /** A picking search tree made in the worker for the part's mesh with this key. It sits on its
   *  own geometry (sharing the points) so the part's drawn geometry is untouched. */
  setBvh(id, key, data) {
    const o = this.objs.get(id);
    if (!o || o.key !== key) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', o.mesh.geometry.attributes.position);
    o.pickBvh = MeshBVH.deserialize(data, g, { setIndex: true });
    o.pickIndex = data.index;
  }

  /** Feature lines worked out elsewhere, for the part's mesh with this key (a newer mesh wins). */
  setEdges(id, key, segs) {
    const o = this.objs.get(id);
    if (!o || o.key !== key) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(segs, 3));
    o.edges.geometry.dispose();
    o.edges.geometry = g;
    o.edgesIn = true;
    if (o.hole) o.edges.computeLineDistances();
    this.request();
  }

  /** Show only this part (the others hidden in the view only), or null for all. */
  solo(id) {
    // one part, or several (an array): only they show
    this.soloId = id?.length && typeof id !== 'string' ? new Set(id) : id ? new Set([id]) : null;
    for (const [oid, o] of this.objs) o.group.visible = !o.part?.hidden && (!this.soloId || this.soloId.has(oid)) && !this.peekOff.has(oid);
    this.sceneBoxDirty = true;
    this.request();
  }

  /** Move a part's display without a rebuild (live drag). */
  setXform(id, x) { const o = this.objs.get(id); if (o) { this.place(o.group, x); this.sceneBoxDirty = true; this.request(); } }

  /** Placing a new shape: a see-through copy follows the pointer until a click.
   *  onPlace('move' | 'click', hit) with hit = {point, normal} on a part, or {point} on the plate. */
  startPlace(tris) {
    this.endPlace();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(tris, 3));
    this.ghost = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: C.body, transparent: true, opacity: 0.55, flatShading: true, depthWrite: false }));
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    this.request();
  }
  /** A mesh shown as it is, in world coordinates, not a part (text being wrapped). null takes it away. */
  setPreview(tris, cut = false) {
    // a cut (deboss) shows as dark letters seen through the surface, the color of cut walls
    if (tris && this.wrapMesh && this.wrapMesh.userData.cut !== cut) this.setPreview(null);
    const o = this.wrapMesh;
    if (!tris) {
      if (o) { this.scene.remove(o); o.geometry.dispose(); o.material.dispose(); this.wrapMesh = null; this.request(); }
      return;
    }
    if (!o) {
      // a cut: only its inside faces (floor and walls as seen into a hole), drawn last over a
      // cleared depth so the part's surface does not hide them: it reads as letters cut in
      this.wrapMesh = new THREE.Mesh(new THREE.BufferGeometry(), cut
        ? new THREE.MeshLambertMaterial({ color: C.inside, flatShading: true, transparent: true, opacity: 1, side: THREE.BackSide })
        : new THREE.MeshLambertMaterial({ color: C.bodySel, flatShading: true }));
      this.wrapMesh.userData.cut = cut;
      if (cut) { this.wrapMesh.renderOrder = 10; this.wrapMesh.onBeforeRender = r => r.clearDepth(); }
      this.scene.add(this.wrapMesh);
    }
    const g = this.wrapMesh.geometry;
    g.setAttribute('position', new THREE.BufferAttribute(tris, 3));
    g.computeBoundingSphere();
    this.request();
  }
  /** Show or hide one part's mesh for a while, without changing the part (kept through redraws). */
  peekOff = new Set();
  peek(id, on) {
    if (on) this.peekOff.delete(id); else this.peekOff.add(id);
    const o = this.objs.get(id);
    if (o) { o.group.visible = on && !o.part?.hidden && (!this.soloId || this.soloId.has(id)); this.request(); }
  }
  setGhost(x) { if (!this.ghost) return; this.place(this.ghost, x); this.ghost.visible = true; this.request(); }
  endPlace() {
    if (!this.ghost) return;
    this.scene.remove(this.ghost); this.ghost.geometry.dispose(); this.ghost.material.dispose(); this.ghost = null;
    this.request();
  }
  placeHit(e) {
    const h = this.hit(e);
    if (h) {
      const o = this.objs.get(h.id), pos = o.mesh.geometry.attributes.position, f = h.face;
      const a = new THREE.Vector3().fromBufferAttribute(pos, f * 3), b = new THREE.Vector3().fromBufferAttribute(pos, f * 3 + 1), c = new THREE.Vector3().fromBufferAttribute(pos, f * 3 + 2);
      o.mesh.updateMatrixWorld();
      [a, b, c].forEach(v => v.applyMatrix4(o.mesh.matrixWorld));
      const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      return { point: h.point, normal: n, id: h.id };
    }
    const ray = this.ray(e), p = new THREE.Vector3();
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), p) ? { point: p } : null;
  }
  /** Unit vectors in a plane that run most nearly right and up on screen. */
  planeAxes(n) {
    const cam = this.camera;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const flat = v => v.clone().sub(n.clone().multiplyScalar(v.dot(n))).normalize();
    let u = flat(right);
    if (!(u.lengthSq() > 0.5)) u = flat(up).cross(n).normalize();
    let w = n.clone().cross(u).normalize();
    if (w.dot(up) < 0) w.negate();
    return { u, v: w };
  }

  /** Preview a different mesh for one part (tool steps), or null to go back. */
  preview(id, tris) {
    const o = this.objs.get(id);
    if (!o) return;
    if (o.previewMesh) { o.group.remove(o.previewMesh); o.previewMesh.geometry.dispose(); o.previewMesh = null; }
    // the part's own meshes hide while a preview shows, and each comes back as it was (setting them
    // all visible again showed fault lines that Show faults had turned off)
    if (tris) {
      o.hiddenFor ||= new Map();
      for (const c of o.group.children) if (!o.hiddenFor.has(c)) { o.hiddenFor.set(c, c.visible); c.visible = false; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(tris, 3));
      o.previewMesh = new THREE.Mesh(g, this.mats.bodySel);
      o.group.add(o.previewMesh);
    } else if (o.hiddenFor) {
      for (const c of o.group.children) if (o.hiddenFor.has(c)) c.visible = o.hiddenFor.get(c);
      o.hiddenFor = null;
      if (o.faults) o.faults.visible = !!this.faultsOn;   // turned on or off during the preview
      if (o.over) o.over.visible = this.overhangDeg != null;
      this.showBack(id, o);
    }
    this.request();
  }

  /** Pieces of the last Ungroup that are groups themselves: drawn with white dashed edges over
   *  everything until they are taken apart or the selection leaves that set of pieces. */
  setNested(ids, scope = ids) {
    this.nested = new Set(ids);
    this.nestScope = new Set(scope);
    this.paintSelection();
    this.request();
  }

  select(ids) {
    this.selected = new Set(ids);
    if (this.nested?.size && !ids.some(id => this.nestScope.has(id))) this.nested.clear();
    this.paintSelection();
    this.request();
  }
  paintSelection() {
    for (const [id, o] of this.objs) {
      const on = this.selected.has(id);
      // selected: lit up (lightness, works on any color) and green outline (shape cue)
      if (o.body) o.body.emissive.setHex(on ? 0x3a3a3a : 0x000000);
      const nest = this.nested?.has(id) && o.edges && !o.hole;
      if (nest && !o.edges.userData.dist && o.edges.geometry.attributes.position) { o.edges.computeLineDistances(); o.edges.userData.dist = true; }
      if (o.edges && !o.hole) o.edges.material = nest ? this.mats.edgeNest : on ? this.mats.edgeSel : this.mats.edge;
      if (o.edges) o.edges.renderOrder = nest ? 3 : 0;
      if (on) o.mesh.layers.enable(2); else o.mesh.layers.disable(2);   // layer 2: drawn into the outline mask
    }
    if (this.clipOn) this.applyClip();   // the cut follows the selection
  }

  /** Highlight picked triangles on one part (tool face picks). dim: a second kind of pick,
   *  drawn darker (lightness, not hue, tells the two apart). */
  setFacePick(id, list, dim) {
    for (const m of this.pickMeshes || []) { m.parent?.remove(m); m.geometry.dispose(); }
    this.pickMeshes = [];
    const o = id && this.objs.get(id);
    for (const [l, mat] of [[list, this.mats.pick], [dim, this.mats.pickDim]]) {
      if (!o || !l?.length) continue;
      const a = new Float32Array(l.length * 9);
      l.forEach((f, i) => a.set(o.tris.subarray(f * 9, f * 9 + 9), i * 9));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(a, 3));
      const m = new THREE.Mesh(g, mat);
      o.group.add(m);
      this.pickMeshes.push(m);
    }
    this.request();
  }

  /** Picked triangles on several parts at once (Connect): [{ id, tris }]. */
  setFacePicks(list) {
    for (const m of this.pickMeshes || []) { m.parent?.remove(m); m.geometry.dispose(); }
    this.pickMeshes = [];
    for (const { id, tris } of list) {
      const o = this.objs.get(id);
      if (!o || !tris.length) continue;
      const a = new Float32Array(tris.length * 9);
      tris.forEach((f, i) => a.set(o.tris.subarray(f * 9, f * 9 + 9), i * 9));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(a, 3));
      const m = new THREE.Mesh(g, this.mats.pick);
      o.group.add(m);
      this.pickMeshes.push(m);
    }
    this.request();
  }

  /** A mesh shown in world space that is no part yet (Connect's preview); null takes it away. */
  showTemp(tris) {
    if (this.temp) { this.root.remove(this.temp); this.temp.geometry.dispose(); this.temp = null; }
    if (tris) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(tris, 3));
      this.temp = new THREE.Mesh(g, this.mats.bodySel);
      this.root.add(this.temp);
    }
    this.request();
  }

  /** Which plate axes the arrow keys mean from this view: the one of +X, -X, +Y, -Y that
   *  moves on screen most nearly right, and the one most nearly up. Works from any angle,
   *  below the plate included. Returns {right: [x, y], up: [x, y]}. */
  screenAxes(at) {
    const c = at || this.controls.target;
    const r = this.renderer.domElement.getBoundingClientRect();
    const p0 = new THREE.Vector3(c.x, c.y, c.z).project(this.camera);
    const L = Math.max(1, this.camera.position.distanceTo(this.controls.target) / 20);
    const cands = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(a => {
      const p = new THREE.Vector3(c.x + a[0] * L, c.y + a[1] * L, c.z).project(this.camera);
      const sx = (p.x - p0.x) * r.width, sy = -(p.y - p0.y) * r.height;   // screen y grows down
      const l = Math.hypot(sx, sy) || 1;
      return { a, sx: sx / l, sy: sy / l };
    });
    const right = cands.reduce((b, k) => (k.sx > b.sx ? k : b));
    const up = cands.filter(k => k.a[0] !== right.a[0] || k.a[1] !== right.a[1]).filter(k => !(k.a[0] === -right.a[0] && k.a[1] === -right.a[1]))
      .reduce((b, k) => (-k.sy > -b.sy ? k : b));
    return { right: right.a, up: up.a };
  }

  /** World bounding box of some parts (all when ids is empty). */
  bounds(ids) {
    const b = new THREE.Box3();
    for (const [id, o] of this.objs) if ((!ids?.length || ids.includes(id)) && o.group.visible) b.expandByObject(o.group);
    return b.isEmpty() ? null : b;
  }

  // ---- handles ------------------------------------------------------------------------------
  // On the one selected part: a cube on each side and on top (size), a cone above (lift) and
  // a ring per axis (turn). Shapes only, no numbers: sizes are read in the side panel. They
  // keep the same size on screen and draw over the part. Hover lights one up.
  initHandles() {
    const mk = () => new THREE.MeshBasicMaterial({ color: 0xb0b0b0, depthTest: false, depthWrite: false, transparent: true, opacity: 0.95 });
    this.hot = new THREE.MeshBasicMaterial({ color: C.pick, depthTest: false, depthWrite: false, transparent: true });
    this.handles = new THREE.Group();
    this.handles.visible = false;
    this.handleFor = null;
    this.hparts = [];
    const add = (geo, info, mat = mk()) => {
      const m = new THREE.Mesh(geo, mat);
      m.renderOrder = 20;
      m.userData = { info, mat };
      this.handles.add(m);
      this.hparts.push(m);
      return m;
    };
    const cube = new THREE.BoxGeometry(1, 1, 1);
    const outline = new THREE.EdgesGeometry(cube);
    for (const [axis, side] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1]]) {
      const m = add(cube, { kind: 'size', axis, side });
      const l = new THREE.LineSegments(outline, new THREE.LineBasicMaterial({ color: 0x000000, depthTest: false }));
      l.renderOrder = 21;
      m.add(l);
    }
    const cone = new THREE.ConeGeometry(0.45, 1.1, 20).rotateX(Math.PI / 2);
    add(cone, { kind: 'lift' });
    // a second Z cube and lift cone under the part, shown as well (not instead) when seen from below
    {
      const m = add(cube, { kind: 'size', axis: 2, side: -1 });
      const l = new THREE.LineSegments(outline, new THREE.LineBasicMaterial({ color: 0x000000, depthTest: false }));
      l.renderOrder = 21;
      m.add(l);
      add(cone, { kind: 'lift' }).rotation.x = Math.PI;
    }
    // rings: a thin visible band, picked through a thicker invisible one
    for (const axis of [0, 1, 2]) {
      const ring = new THREE.Group();
      const band = new THREE.Mesh(new THREE.TorusGeometry(1, 0.008, 6, 128), mk());
      band.material.opacity = 0.45;
      band.renderOrder = 19;
      const pick = add(new THREE.TorusGeometry(1, 0.05, 6, 64), { kind: 'rot', axis },
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
      pick.userData.show = band;
      this.handles.remove(pick);
      ring.add(band, pick);
      if (axis === 0) ring.rotation.y = Math.PI / 2;
      if (axis === 1) ring.rotation.x = Math.PI / 2;
      ring.userData.axis = axis;
      this.handles.add(ring);
    }
    this.scene.add(this.handles);
  }

  /** Show handles on this part (or none). */
  setHandles(id) { this.handleFor = id; this.handleBox = null; this.request(); }
  /** Handles on the box around several parts (all selected): square to the axes, and following
   *  them while a drag shows them changing. */
  setHandleBox(ids) { this.handleFor = null; this.handleBox = ids?.length ? ids : null; this.request(); }
  setRings(on) { this.ringsOn = on; this.request(); }
  setGrid(on) { this.gridOn = on; if (this.plate) this.plate.visible = on; this.request(); }
  /** Selection guides: the selected parts' outline on the plate, and its four sides run out
   *  to the plate's edges, so lining parts up can be judged from afar. */
  updateGuides() {
    const ids = [...(this.selected || [])].filter(id => this.objs.get(id)?.group.visible);
    if (!this.guides) {
      this.mats.guide = new THREE.LineBasicMaterial({ color: this.guideColor || 0x3d7a3d });
      this.guides = new THREE.LineSegments(new THREE.BufferGeometry(), this.mats.guide);
      this.guides.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(48), 3));
      this.guides.position.z = 0.02;
      this.scene.add(this.guides);
    }
    if (!ids.length || this.ghost) { this.guides.visible = false; return; }
    const b = new THREE.Box3();
    for (const id of ids) b.union(new THREE.Box3().setFromObject(this.objs.get(id).group));
    const [hw, hd] = this.planeHalf || [300, 300], x0 = b.min.x, x1 = b.max.x, y0 = b.min.y, y1 = b.max.y;
    const a = this.guides.geometry.attributes.position.array;
    a.set([x0, y0, 0, x1, y0, 0, x1, y0, 0, x1, y1, 0, x1, y1, 0, x0, y1, 0, x0, y1, 0, x0, y0, 0,
      x0, -hd, 0, x0, hd, 0, x1, -hd, 0, x1, hd, 0, -hw, y0, 0, hw, y0, 0, -hw, y1, 0, hw, y1, 0]);
    this.guides.geometry.attributes.position.needsUpdate = true;
    this.guides.geometry.computeBoundingSphere();
    this.guides.visible = true;
  }
  /** Measure marks: a small dot at each point and a thin line between two, in the selection
   *  color, drawn over everything (no numbers in the view: they go in the readout). pts: Vector3s. */
  setMeasure(pts) { this.marks('measure', pts); }
  /** A path being drawn: its points, a line through them, and a last stretch to the pointer. */
  setDraft(pts) { this.marks('draft', pts); }
  /** The 3D frame: its edges (segments, 6 numbers each) and points in the selection color, drawn
   *  over everything; its chosen faces filled faintly (triangles, 9 numbers each); edges left open
   *  by a failed Make solid in the error yellow. Any of them empty hides it. */
  setFrame({ segs = [], pts = [], faces = [], open = [], stems = [] } = {}) {
    if (!this.frameMarks) {
      const lineMat = new THREE.LineBasicMaterial({ depthTest: false, transparent: true });
      const openMat = new THREE.LineBasicMaterial({ color: 0xffe066, depthTest: false, transparent: true });
      const g = new THREE.Group();
      const edges = new THREE.LineSegments(new THREE.BufferGeometry(), lineMat);
      const dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
      const fill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false }));
      const bad = new THREE.LineSegments(new THREE.BufferGeometry(), openMat);
      // each raised point's stem to the plate and its foot: half see-through, so they read as height, not frame
      const stem = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ depthTest: false, transparent: true, opacity: 0.5 }));
      for (const x of [edges, dots, fill, bad, stem]) { x.frustumCulled = false; x.renderOrder = 10; g.add(x); }
      this.frameMarks = g;
      this.scene.add(g);
    }
    const [edges, dots, fill, bad, stem] = this.frameMarks.children;
    const set = (o, a) => { o.geometry.dispose(); o.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(Float32Array.from(a), 3)); o.visible = a.length > 0; };
    const sl = [];
    for (const [x, y, z] of stems) sl.push(x, y, z, x, y, 0, x - 1.5, y, 0, x + 1.5, y, 0, x, y - 1.5, 0, x, y + 1.5, 0);
    set(edges, segs); set(dots, pts); set(fill, faces); set(bad, open); set(stem, sl);
    for (const o of [edges, dots, fill, stem]) o.material.color.copy(this.mats.edgeSel.color);
    this.frameMarks.visible = segs.length + pts.length + faces.length + open.length + sl.length > 0;
    this.request();
  }
  /** A reference grid on a plane, for drawing in space: lines every `step` mm along u and v from o,
   *  u from -half to +half, v from v0 to v1; every fifth line and the v = vPlate line stronger.
   *  Drawn behind parts (depth tested), see-through. null hides it. */
  setRefGrid(g) {
    if (!this.refGrid) {
      const minor = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x8a8a8a, transparent: true, opacity: 0.22, depthWrite: false }));
      const major = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xb0b0b0, transparent: true, opacity: 0.45, depthWrite: false }));
      // the ring gauge: stronger than the grid, drawn over the plate's own lines
      const dial = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xb0b0b0, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false }));
      dial.renderOrder = 9;
      this.refGrid = new THREE.Group();
      this.refGrid.add(minor, major, dial);
      for (const x of [minor, major, dial]) x.frustumCulled = false;
      this.scene.add(this.refGrid);
    }
    this.refGrid.visible = !!g;
    if (!g) { this.request(); return; }
    const { o, u, v, half, v0, v1, step, vPlate, gauge } = g, mi = [], ma = [], di = [];
    const at = (a, b) => o.clone().addScaledVector(u, a).addScaledVector(v, b);
    const push = (list, p, q) => list.push(p.x, p.y, p.z, q.x, q.y, q.z);
    if (gauge) {
      // a ring gauge on the plate round the grid's foot: a tick every degree, longer every 5 and 10,
      // longest at 0 / 90 / 180 / 270 (0 along X); the needle along the grid's own direction
      const R = gauge.r, P = (r, d) => new THREE.Vector3(o.x + r * Math.cos((d * Math.PI) / 180), o.y + r * Math.sin((d * Math.PI) / 180), 0);
      for (let d = 0; d < 360; d++) {
        push(di, P(R, d), P(R, d + 1));
        const len = d % 90 === 0 ? 8 : d % 10 === 0 ? 5 : d % 5 === 0 ? 3 : 1.5;
        push(di, P(R, d), P(R - len, d));
      }
      push(di, P(0, gauge.deg), P(R + 6, gauge.deg));
      push(di, P(R + 6, gauge.deg), P(R + 2, gauge.deg + 2)); push(di, P(R + 6, gauge.deg), P(R + 2, gauge.deg - 2));
    }
    for (let k = -Math.floor(half / step); k <= Math.floor(half / step); k++) push(k % 5 ? mi : ma, at(k * step, v0), at(k * step, v1));
    for (let b = Math.ceil(v0 / step) * step; b <= v1 + 1e-9; b += step) {
      const strong = Math.abs(b - (vPlate ?? Infinity)) < 1e-6 || Math.round(b / step) % 5 === 0;
      push(strong ? ma : mi, at(-half, b), at(half, b));
    }
    const [minor, major, dial] = this.refGrid.children;
    for (const [o2, a] of [[minor, mi], [major, ma], [dial, di]]) { o2.geometry.dispose(); o2.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(a), 3)); }
    this.request();
  }
  /** Marks drawn over everything in the selection color: dots at pts, a line through them. */
  marks(key, pts) {
    this.markSets ||= {};
    let g = this.markSets[key];
    if (!g) {
      const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ depthTest: false, transparent: true }));
      const dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
      line.renderOrder = dots.renderOrder = 10;
      line.frustumCulled = dots.frustumCulled = false;
      g = this.markSets[key] = new THREE.Group();
      g.add(line, dots);
      this.scene.add(g);
    }
    const [line, dots] = g.children;
    const a = new Float32Array(pts.flatMap(p => [p.x, p.y, p.z]));
    line.geometry.dispose(); dots.geometry.dispose();
    line.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(a, 3));
    dots.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(a.slice(), 3));
    line.visible = pts.length > 1;
    line.material.color.copy(this.mats.edgeSel.color); dots.material.color.copy(this.mats.edgeSel.color);
    g.visible = pts.length > 0;
    this.request();
  }
  /** The point under the pointer for measuring: on a part (a corner of the face under it when one
   *  is within px pixels) or on the plate. { point, corner } or null. */
  snapPoint(e, px = 8) {
    const h = this.hit(e);
    if (!h) { const p = this.placeHit(e); return p ? { point: p.point.clone(), corner: false } : null; }
    const o = this.objs.get(h.id), pos = o.mesh.geometry.attributes.position, r = this.renderer.domElement.getBoundingClientRect();
    o.mesh.updateMatrixWorld();
    let best = null, bd = px * px;
    for (let k = 0; k < 3; k++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, h.face * 3 + k).applyMatrix4(o.mesh.matrixWorld);
      const s = v.clone().project(this.camera);
      const dx = (s.x + 1) / 2 * r.width + r.left - e.clientX, dy = (1 - s.y) / 2 * r.height + r.top - e.clientY;
      if (dx * dx + dy * dy <= bd) { bd = dx * dx + dy * dy; best = v; }
    }
    return { point: best || h.point.clone(), corner: !!best };
  }
  /** Key light direction: up, plus a little towards the camera (flat on the plate, so its height
   *  does not matter) and to its left. From below the plate, the same from underneath. */
  aimLight() {
    const toCam = this.camera.position.clone().sub(this.controls.target);
    toCam.z = 0;
    if (toCam.lengthSq() < 1e-9) toCam.set(0, -1, 0);
    toCam.normalize();
    const left = new THREE.Vector3(-toCam.y, toCam.x, 0).negate();
    const up = this.camera.position.z < 0 ? -1 : 1;
    const dir = new THREE.Vector3(0, 0, up).multiplyScalar(1).addScaledVector(toCam, 0.2).addScaledVector(left, 0.35);
    this.key.target.position.copy(this.controls.target);
    this.key.position.copy(this.controls.target).addScaledVector(dir.normalize(), 100);
    this.key.target.updateMatrixWorld();
  }
  /** Inside a part, that part turns see-through until the camera leaves it; the rest stay solid.
   *  Inside means: the camera is within the part's box and the first surface straight ahead is
   *  the back of one of its faces. That holds for open imported meshes too, and it is exactly
   *  when the view would otherwise fill with the part's dark inside color. Its walls then show
   *  in its own color, see-through, so the other parts and where they cross can be seen.
   *  Heavy parts are tested at most every 120 ms while the camera moves, and once it stops.
   *  Returns whether anything shown changed, so the catch-up test draws a frame only then (drawing
   *  one every time re-armed the test from that frame: a full frame 7 times a second, for ever,
   *  while the camera sat in a big part's box). */
  updateInside(force = false) {
    const cam = this.camera.position;
    const now = performance.now();
    if (!force && this.insideAt && now - this.insideAt < 120 && this.insideHeavy) {
      clearTimeout(this.insideTimer);
      this.insideTimer = setTimeout(() => { if (this.updateInside(true)) this.request(); }, 130);
      return false;
    }
    this.insideAt = now;
    const near = [];
    let heavy = false, changed = false;
    for (const [id, o] of this.objs) {
      o.camIn = false;
      if (!o.hole && o.group.visible && o.body && o.back) {
        const b = new THREE.Box3().setFromObject(o.mesh);
        o.camIn = b.expandByScalar(Math.max(0.01, this.camera.near)).containsPoint(cam);
      }
      if (this.showBack(id, o)) changed = true;
      if (!o.camIn) continue;
      near.push([id, o]);
      if (o.tris.length > 9 * 200000) heavy = true;
    }
    this.insideHeavy = heavy;
    // each part on its own: the camera may be inside several that overlap, and each turns see-through
    const inside = new Set();
    if (near.length) {
      const dir = this.controls.target.clone().sub(cam);
      if (dir.lengthSq() < 1e-12) this.camera.getWorldDirection(dir);
      const rc = new THREE.Raycaster(cam.clone(), dir.normalize());
      const cut = p => this.clipOn && this.clipPlane.distanceToPoint(p) < 0;
      for (const [id, o] of near) {
        if (o.pickBvh) {
          // the part's search tree: the first surface ahead, either side; its back facing us is inside
          o.mesh.updateMatrixWorld();
          const mw = o.mesh.matrixWorld, lr = rc.ray.clone().applyMatrix4(mw.clone().invert());
          let first = null, fd = Infinity;
          for (const x of o.pickBvh.raycast(lr, THREE.DoubleSide)) {
            const p = x.point.clone().applyMatrix4(mw), d = p.distanceToSquared(cam);
            if (d < fd && !cut(p)) { fd = d; first = x; }
          }
          // the face's normal and the ray are both in the part's own frame, so a mirrored part
          // needs no turning round (a flip here called a mirrored part's outside its inside)
          if (first && first.face.normal.dot(lr.direction) > 0) inside.add(id);
          continue;
        }
        // (the inside mesh is hit even while hidden: a raycast does not look at visibility)
        const hits = rc.intersectObjects([o.mesh, o.back], false).filter(x => !cut(x.point));
        if (hits.length && hits[0].object === o.back) inside.add(id);
      }
    }
    const was = this.insideIds || new Set();
    if (inside.size === was.size && [...inside].every(id => was.has(id))) return changed;
    const set = (id, on) => {
      const o = this.objs.get(id);
      if (!o?.body) return;
      const back = o.back;
      if (on) {
        o.seeThrough ||= new THREE.MeshLambertMaterial({ side: THREE.BackSide, transparent: true, opacity: 0.35, depthWrite: false, flatShading: true });
        o.seeThrough.color.copy(o.body.color);
        o.seeThrough.clippingPlanes = this.cutHere(id) ? [this.clipPlane] : null;
        back.material = o.seeThrough;
      } else back.material = o.insideMat;
    };
    for (const id of was) if (!inside.has(id)) set(id, false);
    for (const id of inside) if (!was.has(id)) set(id, true);
    this.insideIds = inside;
    return true;
  }
  /** The inside of a part's walls (its back faces) is drawn only where it can be seen: the part is
   *  being cut, it is open, or the camera is in its box. A closed part's back faces always lie
   *  behind its front ones, and drawing them anyway was a second draw of every part every frame.
   *  While a part shows a preview, its own meshes stay hidden. Returns whether it changed. */
  showBack(id, o) {
    if (!o.back || o.hiddenFor) return false;
    const on = !!(o.open || o.camIn || this.cutHere(id));
    if (o.back.visible === on) return false;
    o.back.visible = on;
    return true;
  }

  // ---- cut view: only the selected parts (all of them when none is selected) ------------------
  cutHere(id) { return this.clipOn && (!this.selected.size || this.selected.has(id)); }
  /** Clipping on exactly the parts being cut; a material changing over needs its shader rebuilt. */
  applyClip() {
    const plane = [this.clipPlane];
    const set = (m, on) => { if (!m) return; if (!!m.clippingPlanes !== on) { m.clippingPlanes = on ? plane : null; m.needsUpdate = true; } };
    const all = this.clipOn && !this.selected.size;
    for (const [id, o] of this.objs) { const c = this.cutHere(id); set(o.body, c); set(o.insideMat, c); set(o.overMat, c); set(o.seeThrough, c); this.showBack(id, o); }
    set(this.mats.edgeSel, this.clipOn);
    set(this.mats.edge, all);
    set(this.mats.hole, all);
    set(this.mats.holeEdge, all);
    set(this.mats.pick, this.clipOn);
    set(this.mats.bodySel, this.clipOn);
  }

  // ---- busy: parts being rebuilt are striped and cannot be picked ------------------------------
  setBusy(ids) {
    this.busy = new Set(ids);
    if (!this.busyMat) {
      this.busyMat = new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(0xb0b0b0) } },
        vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform vec3 color; void main() { if (mod(gl_FragCoord.x + gl_FragCoord.y, 12.0) > 4.0) discard; gl_FragColor = vec4(color, 1.0);\n#include <colorspace_fragment>\n}',
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
      });
    }
    for (const [id, o] of this.objs) {
      const on = this.busy.has(id);
      if (on && !o.busyMesh) { o.busyMesh = new THREE.Mesh(o.mesh.geometry, this.busyMat); o.group.add(o.busyMesh); }
      else if (!on && o.busyMesh) { o.group.remove(o.busyMesh); o.busyMesh = null; }
    }
    this.request();
  }

  /** Accent and full view colors for a color-blindness preset. */
  setScheme(id) {
    const TABLE = {
      mono:   { bg: '#0a0a0a', plate: '#141414', grid: '#454545', gridMajor: '#7a7a7a', select: '#ffffff', inside: '#484848', guide: '#8a8a8a', fault: '#ffe066' },
      yellow: { bg: '#080a10', plate: '#141924', grid: '#4a5775', gridMajor: '#8599c2', select: '#b8f8ff', inside: '#185466', guide: '#d49bff', fault: '#ff85c0' },
      protan: { bg: '#090c10', plate: '#141a22', grid: '#435063', gridMajor: '#7c92b0', select: '#b3e2ff', inside: '#1c4d73', guide: '#56b4e9', fault: '#ffd166' },
      deutan: { bg: '#090b10', plate: '#141924', grid: '#445066', gridMajor: '#7d91b5', select: '#c4dcff', inside: '#1f4478', guide: '#4d8eff', fault: '#ffe066' },
      tritan: { bg: '#0b0a0e', plate: '#17151c', grid: '#4d4859', gridMajor: '#8a829c', select: '#aef7ee', inside: '#175452', guide: '#2dd4bf', fault: '#ff7a93' },
      green:  { bg: '#0a0a0a', plate: '#131713', grid: '#3c4a3c', gridMajor: '#698069', select: '#7dcf7d', inside: '#2d5a2d', guide: '#4f964f', fault: '#ffe066' },
    };
    const p = TABLE[id === 'blue' ? 'deutan' : id] || TABLE.mono;
    this.bgColor = new THREE.Color(p.bg).getHex();
    if (!this.bgImage) this.renderer.setClearColor(this.bgColor, 1);
    if (this.xrActive) this.scene.background = new THREE.Color(this.bgColor);
    this.plateColors = { plate: p.plate, grid: p.grid, gridMajor: p.gridMajor };
    if (this.plateSpec) this.setPlate(this.plateSpec);
    this.guideColor = new THREE.Color(p.guide).getHex();
    for (const [k, m] of Object.entries(this.mats)) {
      if (!m?.color) continue;
      if (k === 'guide') m.color.set(p.guide);
      else if (k === 'inside') { m.color.set(p.inside); for (const o of this.objs.values()) o.insideMat?.color.set(p.inside); }
      else if (k === 'pickDim') m.color.set(p.inside);
      else if (k === 'fault' || k === 'faultDot') m.color.set(p.fault);
      else if (/sel|pick|box|handle/i.test(k)) m.color.set(p.select);
    }
    this.outlineMat.uniforms.color.value.set(p.select);
    this.hot.color.set(p.select);
    this.overColor = new THREE.Color(p.select).getHex();
    for (const o of this.objs.values()) o.overMat?.color.set(p.select);
    this.bedLines?.material.color.set(p.guide);
    this.request();
  }

  /** Theme colors for the view (hex strings), from the theme builder. Any left out keep theirs. */
  setViewColors(c) {
    if (c.bg) { this.bgColor = new THREE.Color(c.bg).getHex(); if (!this.bgImage) this.renderer.setClearColor(this.bgColor, 1); if (this.xrActive) this.scene.background = new THREE.Color(this.bgColor); }
    if (c.select) { this.mats.edgeSel.color.set(c.select); this.mats.pick.color.set(c.select); this.outlineMat.uniforms.color.value.set(c.select); this.hot.color.set(c.select); }
    if (c.inside) { this.mats.inside.color.set(c.inside); this.mats.pickDim.color.set(c.inside); for (const o of this.objs.values()) o.insideMat?.color.set(c.inside); }
    if (c.guide) { this.guideColor = new THREE.Color(c.guide).getHex(); this.mats.guide?.color.set(c.guide); }
    if (c.plate || c.grid || c.gridMajor) {
      this.plateColors = { ...this.plateColors, ...Object.fromEntries(['plate', 'grid', 'gridMajor'].filter(k => c[k]).map(k => [k, c[k]])) };
      if (this.plateSpec) this.setPlate(this.plateSpec);
    }
    this.request();
  }

  /** A picture behind the view (the page shows it; the view clears to see-through), or off. */
  setBackdrop(on) {
    this.bgImage = !!on;
    this.renderer.setClearColor(this.bgColor, on ? 0 : 1);
    // the plate's dark fill would hide the picture: only its lines stay
    if (this.plate) this.plate.children[0].visible = !on;
    this.request();
  }

  /** A picture lying on the plate under the grid, to model over: {image (a canvas: an
   *  ImageBitmap would ignore flipY and land upside down), w, d, x, y, rot, opacity, mirrorX, mirrorY}, or null. */
  setPlateImage(img) {
    if (this.plateImg) { this.scene.remove(this.plateImg); this.plateImg.geometry.dispose(); this.plateImg.material.dispose(); this.plateImg = null; }
    if (this.plateTex && this.plateTex.image !== img?.image) { this.plateTex.dispose(); this.plateTex = null; }
    if (img) {
      if (!this.plateTex) {
        this.plateTex = new THREE.Texture(img.image);
        this.plateTex.colorSpace = THREE.SRGBColorSpace;
        this.plateTex.flipY = true;
        this.plateTex.needsUpdate = true;
      }
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: this.plateTex, transparent: true, opacity: img.opacity ?? 1, depthWrite: false, side: THREE.DoubleSide }));
      // the picture reads as it does on screen when seen from above; the mirror switches flip it
      m.scale.set(img.w * (img.mirrorX ? -1 : 1), img.d * (img.mirrorY ? -1 : 1), 1);
      m.position.set(img.x || 0, img.y || 0, -0.005);
      m.rotation.z = ((img.rot || 0) * Math.PI) / 180;
      m.renderOrder = -1;
      this.plateImg = m;
      this.scene.add(m);
    }
    this.request();
  }

  /** World millimetres per screen pixel at a point. */
  pxAt(p) {
    const h = this.renderer.domElement.clientHeight || 1;
    return (2 * this.camera.position.distanceTo(p) * Math.tan((this.camera.fov * Math.PI) / 360)) / h;
  }

  /** Cached true world bounding box of a single viewer object (exact vertex scan, re-used while
   *  mesh key and matrixWorld match). */
  worldBoxOf(o) {
    o.group.updateMatrixWorld();
    const e = o.mesh.matrixWorld.elements;
    const mk = o.key + '|' + Array.from(e, v => v.toFixed(6)).join(',');
    if (o._wbKey === mk && o._wb) return o._wb;
    const t = o.tris, b = new THREE.Box3(), v = new THREE.Vector3();
    const n = t.length / 3, stride = n > 600000 ? Math.ceil(n / 600000) : 1;
    for (let i = 0; i < n; i += stride) {
      const x = t[i * 3], y = t[i * 3 + 1], z = t[i * 3 + 2];
      v.set(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
      b.expandByPoint(v);
    }
    o._wbKey = mk; o._wb = b;
    return b;
  }

  updateHandles() {
    const o = this.handleFor && this.objs.get(this.handleFor), B = this.handleBox && this.bounds(this.handleBox);
    const on = !!(((o && o.group.visible) || B) && this.root.visible);
    this.handles.visible = on;
    if (!on) return;
    let M, lo, hi, wb;
    const q = new THREE.Quaternion();
    if (B) { M = new THREE.Matrix4(); lo = B.min; hi = B.max; wb = B.clone(); }
    else {
      o.group.updateMatrixWorld();
      M = o.group.matrixWorld;
      o.group.getWorldQuaternion(q);
      ({ min: lo, max: hi } = o.mesh.geometry.boundingBox);
      wb = this.worldBoxOf(o);
    }
    const cx = (lo.x + hi.x) / 2, cy = (lo.y + hi.y) / 2, cz = (lo.z + hi.z) / 2;
    const w = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(M);
    const wbMid = wb.getCenter(new THREE.Vector3());
    // seen from under the part's bottom (below the plate too), a second Z handle and lift cone show
    // under it as well: that handle pulls the bottom down (the top stays), that cone points down
    const below = this.camera.position.z < wb.min.z;
    const upVec = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const upright = B || Math.abs(upVec.z - 1) < 0.02;
    // when upright, keep the 4 side resize cubes at lo.z; when tilted or inverted, center them on faces
    const sideZ = upright ? lo.z : cz;
    const spots = [w(hi.x, cy, sideZ), w(lo.x, cy, sideZ), w(cx, hi.y, sideZ), w(cx, lo.y, sideZ), w(cx, cy, hi.z)];
    const [size, lift, under, liftUnder] = [this.hparts.slice(0, 5), this.hparts[5], this.hparts[6], this.hparts[7]];
    size.forEach((m, i) => { m.position.copy(spots[i]); m.quaternion.copy(q); m.scale.setScalar(this.pxAt(spots[i]) * 10); });
    // lift cones always sit above/below the true world top/bottom, never buried sideways when rotated
    const top = new THREE.Vector3(wbMid.x, wbMid.y, wb.max.z), px = this.pxAt(top);
    lift.position.copy(top).add(new THREE.Vector3(0, 0, px * 34));
    lift.scale.setScalar(px * 16);
    const bot = w(cx, cy, lo.z), botW = new THREE.Vector3(wbMid.x, wbMid.y, wb.min.z), pb = this.pxAt(botW);
    under.position.copy(bot); under.quaternion.copy(q); under.scale.setScalar(this.pxAt(bot) * 10);
    liftUnder.position.copy(botW).add(new THREE.Vector3(0, 0, -pb * 34)); liftUnder.scale.setScalar(pb * 16);
    under.visible = liftUnder.visible = below;
    under.userData.off = liftUnder.userData.off = !below;
    // rings around the true world center (matching rotated()), sized from the true world box
    const mid = wbMid;
    const half = wb.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const rpx = this.pxAt(mid);
    const look = this.camera.position.clone().sub(mid).normalize();
    for (const ring of this.handles.children.filter(c => c.userData.axis !== undefined)) {
      const a = ring.userData.axis;
      // shown only when asked for (the Rotation button, or R held); a ring seen edge-on is a line, so hidden
      ring.visible = !!this.ringsOn && Math.abs(look.getComponent(a)) > 0.25;
      const r = (a === 0 ? Math.hypot(half.y, half.z) : a === 1 ? Math.hypot(half.x, half.z) : Math.hypot(half.x, half.y)) + rpx * 22;
      ring.position.copy(mid);
      ring.scale.setScalar(r);
      ring.userData.radius = r;
    }
    this.handleState = { mid, q };
  }

  hitHandleWithRay(ray) {
    if (!this.handles.visible) return null;
    this.updateHandles();
    this.handles.updateMatrixWorld(true);
    // cubes and the cone win over a ring passing behind them
    const hits = ray.intersectObjects(this.hparts.filter(m => m.parent.visible && !m.userData.off), false);
    const h = hits.find(x => x.object.userData.info.kind !== 'rot') || hits[0];
    return h || null;
  }

  hitHandleRay(origin, dir) {
    const h = this.hitHandleWithRay(new THREE.Raycaster(origin, dir));
    return h ? { object: h.object, point: h.point } : null;
  }

  hitHandle(e) {
    const h = this.hitHandleWithRay(this.ray(e));
    return h ? h.object : null;
  }

  hover(e) {
    const h = this.handles.visible ? this.hitHandle(e) : null;
    if (h === this.hovered) return;
    const paint = (m, on) => { const t = m.userData.show || m; t.material = on ? this.hot : (t.userData.mat || t.userData.base || t.material); };
    if (this.hovered) paint(this.hovered, false);
    if (h) { const t = h.userData.show || h; if (!t.userData.base && !t.userData.mat) t.userData.base = t.material; paint(h, true); }
    this.hovered = h;
    this.renderer.domElement.style.cursor = h ? (h.userData.info.kind === 'rot' ? 'grab' : 'pointer') : '';
    this.request();
  }

  /** Start dragging a handle: remember the line or plane its value is read along. */
  grab(m, e) {
    const info = m.userData.info;
    const at = m.getWorldPosition(new THREE.Vector3());
    if (info.kind === 'size') {
      const u = new THREE.Vector3().setComponent(info.axis, info.side).applyQuaternion(this.handleState.q).normalize();
      return { info, line: { p: at, u }, t0: this.alongLine(e, at, u) };
    }
    if (info.kind === 'lift') {
      const u = new THREE.Vector3(0, 0, 1);
      return { info, line: { p: at, u }, t0: this.alongLine(e, at, u) };
    }
    const n = new THREE.Vector3().setComponent(info.axis, 1);
    const c = this.handleState.mid.clone();
    const v0 = this.onPlane(e, c, n);
    return v0 ? { info, plane: { c, n }, v0 } : null;
  }

  /** The handle's value now: mm along its line (size, lift) or degrees about its axis (rot). */
  follow(g, e) {
    if (g.line) return { ...g.info, delta: this.alongLine(e, g.line.p, g.line.u) - g.t0 };
    const v = this.onPlane(e, g.plane.c, g.plane.n);
    if (!v) return { ...g.info, deg: 0 };
    const deg = (Math.atan2(new THREE.Vector3().crossVectors(g.v0, v).dot(g.plane.n), g.v0.dot(v)) * 180) / Math.PI;
    return { ...g.info, deg };
  }

  /** Distance along a line (p, unit u) to the point nearest the pointer's ray. */
  alongLine(e, p, u) {
    const r = this.ray(e).ray, d = r.direction, w = r.origin.clone().sub(p);
    const b = d.dot(u), dd = d.dot(w), uw = u.dot(w), den = 1 - b * b;
    return den < 1e-9 ? 0 : (uw - b * dd) / den;
  }

  /** Where the pointer's ray meets a plane, as a direction from its centre. */
  onPlane(e, c, n) {
    const p = new THREE.Vector3();
    if (!this.ray(e).ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, c), p)) return null;
    const v = p.sub(c);
    return v.lengthSq() > 1e-12 ? v.normalize() : null;
  }

  // ---- plate, cut, camera -------------------------------------------------------------------
  /** Plate w x d mm centred on 0, a line every `every` mm from the centre, a darker line
   *  every 5 or 10 of them, and the edges. */
  /** The printer's build volume {w, d, h} in mm, centred on the plate's middle, or null: a dashed
   *  outline on the plate and up to its height, apart from the grid by its dashes. */
  setBed(bed) {
    if (this.bedLines) { this.scene.remove(this.bedLines); this.bedLines.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); this.bedLines = null; }
    this.bed = bed && bed.w > 0 && bed.d > 0 ? bed : null;
    if (this.bed) {
      const x = this.bed.w / 2, y = this.bed.d / 2, z = this.bed.h > 0 ? this.bed.h : 0, p = [];
      const c = [[-x, -y], [x, -y], [x, y], [-x, y]];
      for (let i = 0; i < 4; i++) {
        const [a, b] = [c[i], c[(i + 1) % 4]];
        p.push(a[0], a[1], 0.02, b[0], b[1], 0.02);
        if (z) p.push(a[0], a[1], z, b[0], b[1], z, a[0], a[1], 0.02, a[0], a[1], z);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      const lines = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ color: this.guideColor ?? 0x6a6a6a, dashSize: 4, gapSize: 3 }));
      lines.computeLineDistances();
      lines.raycast = () => {};
      // the bed's area a shade lighter than the plate round it (the outline alone was lost in the grid)
      const fill = new THREE.Mesh(new THREE.PlaneGeometry(this.bed.w, this.bed.d), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.045, depthWrite: false }));
      fill.position.z = -0.004;
      fill.raycast = () => {};
      lines.add(fill);
      this.bedLines = lines;
      this.scene.add(lines);
    }
    this.placeAxes();
    this.request();
  }

  /** Stripe the faces that hang out more than deg from upright, or deg null for none. A face
   *  overhangs when its outward normal n has n.z < -sin(deg): at 45 deg, a face tilted 60 deg from
   *  upright (n.z = -sin 60 = -0.87) is striped, one tilted 30 deg (n.z = -0.5) is not, and a
   *  flat ceiling (n.z = -1) is. Faces within 0.05 mm of the plate rest on it and stay plain.
   *  They face down, so they show from below (the Bottom view). */
  setOverhangs(deg) {
    this.overhangDeg = deg;
    if (deg != null) this.overSin.value = Math.sin((deg * Math.PI) / 180);
    for (const o of this.objs.values()) if (o.over && !o.hiddenFor) o.over.visible = deg != null;   // (a preview sets it as it ends)
    this.request();
  }
  /** One part's stripe material: its own, so only parts being cut are cut. The face's normal
   *  comes from the screen-space change of its world position (outward on a front face). */
  overhangMat(cut) {
    this.overSin ||= { value: Math.sin(Math.PI / 4) };
    const m = new THREE.MeshBasicMaterial({ color: this.overColor ?? 0xffffff, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      depthWrite: false, clippingPlanes: cut });
    m.onBeforeCompile = sh => {
      sh.uniforms.overSin = this.overSin;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
varying vec3 vOverPos;`)
        .replace('#include <project_vertex>', `#include <project_vertex>
  vOverPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vOverPos;
uniform float overSin;`)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
  vec3 overN = normalize(cross(dFdx(vOverPos), dFdy(vOverPos)));
  if (overN.z > -overSin || vOverPos.z < 0.05) discard;
  if (mod(gl_FragCoord.x + gl_FragCoord.y, 10.0) > 3.0) discard;`);
    };
    m.customProgramCacheKey = () => 'overhang';
    return m;
  }

  setPlate({ w, d, every }) {
    if (this.plate) {
      this.scene.remove(this.plate);
      this.plate.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    }
    const p = [], c = [], pM = [], cM = [];
    this.plateHalf = [w / 2, d / 2];
    this.plateSpec = { w, d, every };
    this.sceneBoxDirty = true;
    // what is drawn stops at PLANE x PLANE mm round the middle, however wide the grid is set
    const hw = Math.min(w / 2, PLANE / 2), hd = Math.min(d / 2, PLANE / 2);
    this.planeHalf = [hw, hd];
    const pc = { plate: C.plate, grid: C.grid, gridMajor: C.gridMajor, ...this.plateColors };
    const minor = new THREE.Color(pc.grid), major = new THREE.Color(pc.gridMajor);
    const big = every < 10 ? 10 : every * 5;   // heavy lines every 10 mm whenever the spacing allows
    const onBig = v => Math.abs(v / big - Math.round(v / big)) < 1e-6;
    const line = (k, ...xyz) => { const [pp, cc] = k === major ? [pM, cM] : [p, c]; pp.push(...xyz); cc.push(k.r, k.g, k.b, k.r, k.g, k.b); };
    for (let i = -Math.floor(hw / every + 1e-9); i * every <= hw + 1e-9; i++) { const v = i * every; line(onBig(v) ? major : minor, v, -hd, 0, v, hd, 0); }
    for (let i = -Math.floor(hd / every + 1e-9); i * every <= hd + 1e-9; i++) { const v = i * every; line(onBig(v) ? major : minor, -hw, v, 0, hw, v, 0); }
    line(major, -hw, -hd, 0, hw, -hd, 0); line(major, -hw, hd, 0, hw, hd, 0);
    line(major, -hw, -hd, 0, -hw, hd, 0); line(major, hw, -hd, 0, hw, hd, 0);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true }));
    const gM = new THREE.BufferGeometry();
    gM.setAttribute('position', new THREE.Float32BufferAttribute(pM, 3));
    gM.setAttribute('color', new THREE.Float32BufferAttribute(cM, 3));
    const majorLines = new THREE.LineSegments(gM, new THREE.LineBasicMaterial({ vertexColors: true }));
    this.minorLines = lines;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(2 * hw, 2 * hd), new THREE.MeshBasicMaterial({ color: pc.plate, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    plate.position.z = -0.01;
    // fine lines: 0.1 mm over a 200 x 200 mm patch in the middle, whatever the plate size, shown
    // only when zoomed in close (fixed size, so a wide screen costs no more)
    const fw = Math.min(100, hw), fd = Math.min(100, hd), fp = [];
    for (let i = Math.round(-fw * 10); i <= fw * 10; i++) if (i % 10) fp.push(i / 10, -fd, 0, i / 10, fd, 0);
    for (let i = Math.round(-fd * 10); i <= fd * 10; i++) if (i % 10) fp.push(-fw, i / 10, 0, fw, i / 10, 0);
    fp.push(-fw, -fd, 0, fw, -fd, 0, -fw, fd, 0, fw, fd, 0, -fw, -fd, 0, -fw, fd, 0, fw, -fd, 0, fw, fd, 0);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
    this.fine = new THREE.LineSegments(fg, new THREE.LineBasicMaterial({ color: 0x2a2a2a }));
    this.fine.position.z = 0.001;
    // which way X and Y run: a thin arrow each, the letter at its tip, a step brighter than the
    // heavy lines and see-through; in line strokes so they stay crisp at any zoom. Unit size here,
    // placed and sized by placeAxes.
    const ap = [0, 0, 1, 0, 1, 0, 0.9, 0.04, 1, 0, 0.9, -0.04,       // +X arrow
      0, 0, 0, 1, 0, 1, 0.04, 0.9, 0, 1, -0.04, 0.9,                    // +Y arrow
      1.07, -0.08, 1.23, 0.08, 1.07, 0.08, 1.23, -0.08,                 // X, past the tip
      -0.08, 1.23, 0, 1.15, 0.08, 1.23, 0, 1.15, 0, 1.15, 0, 1.07];     // Y, past the tip
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.Float32BufferAttribute(ap.flatMap((v, i) => i % 2 ? [v, 0] : [v]), 3));
    this.plateAxes = new THREE.LineSegments(ag, new THREE.LineBasicMaterial({ color: major.clone().lerp(new THREE.Color(0xffffff), 0.3), transparent: true, opacity: 0.9, depthWrite: false }));
    this.plateAxes.raycast = () => {};
    this.plate = new THREE.Group();
    this.plate.add(plate, this.fine, lines, majorLines, this.plateAxes);
    this.plate.visible = this.gridOn !== false;
    plate.visible = !this.bgImage;
    this.placeAxes();
    this.scene.add(this.plate);
    this.request();
  }
  /** The X / Y marker on the -X -Y corner of the printer bed when one is set, else of the drawn
   *  plate, a little in from it: 40 mm arrows on a 220 mm bed, scaled with it, 20 to 60 mm. */
  placeAxes() {
    if (!this.plateAxes) return;
    const [hw, hd] = this.bed ? [this.bed.w / 2, this.bed.d / 2] : this.planeHalf;
    const s = Math.min(60, Math.max(20, Math.min(hw, hd) * 40 / 110)), m = s * 0.3;
    this.plateAxes.scale.set(s, s, 1);
    // 0.2 mm up: lower, the plate's own lines broke it into dots from a few hundred mm off
    this.plateAxes.position.set(-hw + m, -hd + m, 0.2);
  }

  /** Cut along an axis at a position in mm (world), or axis null for no cut. */
  setClip(axis, at) { this.clipAxis = axis; this.clipAt = at; this.updateClip(); this.request(); }
  /** The extent of what the cut works on, along an axis: [lo, hi] mm, or null. */
  cutRange(axis) {
    const b = this.bounds(this.selected.size ? [...this.selected] : null);
    if (!b) return null;
    const i = { x: 0, y: 1, z: 2 }[axis];
    return [b.min.getComponent(i), b.max.getComponent(i)];
  }
  updateClip() {
    const on = !!this.clipAxis && this.objs.size > 0;
    if (on !== this.clipOn) {
      this.clipOn = on;
      this.applyClip();
    }
    if (!on) return;
    const i = { x: 0, y: 1, z: 2 }[this.clipAxis];
    // the half nearer the camera goes, so the cut face looks at you
    const s = this.camera.position.getComponent(i) >= this.controls.target.getComponent(i) ? 1 : -1;
    const n = new THREE.Vector3(); n.setComponent(i, -s);
    this.clipPlane.set(n, s * this.clipAt);
  }

  /** The plate in the middle of the view, all of it in sight, looking the way the view looks now. */
  viewPlate() {
    const [hw, hd] = this.plateHalf || [300, 300];
    const v = this.camera.position.clone().sub(this.controls.target).normalize();
    const r = Math.hypot(hw, hd);
    const d = (r / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.05;
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(v.multiplyScalar(d));
    this.controls.update();
    this.request();
  }

  /** kind: iso | top | front | right; ids: fit these (default all, or the plate). */
  view(kind, ids) {
    const b = this.bounds(ids) || new THREE.Box3(new THREE.Vector3(-60, -60, 0), new THREE.Vector3(60, 60, 20));
    const c = b.getCenter(new THREE.Vector3());
    const r = Math.max(5, b.getSize(new THREE.Vector3()).length() / 2);
    const d = (r / Math.sin((this.camera.fov * Math.PI) / 360)) * 1.1;
    const dir = { iso: [0.55, -0.75, 0.55], top: [0, -0.0001, 1], bottom: [0, -0.0001, -1], front: [0, -1, 0.0001], left: [-1, 0, 0.0001], right: [1, 0, 0.0001] }[kind] || null;
    const v = dir ? new THREE.Vector3(...dir).normalize() : this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(c);
    this.camera.position.copy(c).addScaledVector(v, d);
    this.controls.update();
    this.request();
  }
}
