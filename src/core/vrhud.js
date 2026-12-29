// Floating workspace HUD and 3D laser pointer interaction for WebXR immersive-vr.
// Rasterizes the live Workingtitle3D DOM (menus, dropdowns, view icons, mm steps, cut bar,
// right-hand panel, flyouts, dialogs, tooltips, and in-VR keypad) onto a HiDPI CanvasTexture
// aligned in front of the viewer so every control stays visible and usable in VR headsets.
import * as THREE from 'three';

const PAD_W = 228;
const PAD_H = 260;
const INTERACTIVE_SEL = 'select, input, textarea, button, .mitem, .mtitle, .prow, .citem, label.check, a';
const HOVER_SEL = 'button, .mitem, .mtitle, .prow, .citem, .check, input, select, textarea, a';
const VR_POINTER_ID = 91;

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _platePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _dragPlane = new THREE.Plane();
const _ray = new THREE.Ray();

function isTransparent(col) {
  if (!col || col === 'transparent') return true;
  const m = col.match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\s*\)/);
  return m ? parseFloat(m[1]) <= 0.001 : false;
}

function unquoteContent(raw) {
  if (!raw || raw === 'none' || raw === 'normal') return '';
  let s = raw.trim();
  if ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'")) {
    s = s.slice(1, -1);
  }
  return s.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'");
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (rad <= 0.1) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function svgAttr(el, name, parentVal) {
  const v = el.getAttribute(name);
  return v != null ? v : parentVal;
}

function drawSvgShape(ctx, node, curColor, pFill, pStroke, pSW, pCap, pJoin) {
  if (node.nodeType !== 1) return;
  const tag = node.tagName.toLowerCase();
  const resolveCol = c => (!c || c === 'none' ? '' : c === 'currentColor' ? curColor : c);
  const fillRaw = svgAttr(node, 'fill', pFill);
  const strokeRaw = svgAttr(node, 'stroke', pStroke);
  const sw = parseFloat(svgAttr(node, 'stroke-width', pSW)) || 1;
  const cap = svgAttr(node, 'stroke-linecap', pCap) || 'butt';
  const join = svgAttr(node, 'stroke-linejoin', pJoin) || 'miter';

  if (tag === 'g') {
    const tr = node.getAttribute('transform') || '';
    ctx.save();
    if (tr.includes('scale(')) {
      const m = tr.match(/scale\(\s*([-\d.]+)(?:\s*,\s*([-\d.]+))?\s*\)/);
      if (m) ctx.scale(parseFloat(m[1]), m[2] != null ? parseFloat(m[2]) : parseFloat(m[1]));
    }
    for (const c of node.children) drawSvgShape(ctx, c, curColor, fillRaw, strokeRaw, String(sw), cap, join);
    ctx.restore();
    return;
  }

  let p2d = null;
  if (tag === 'path') {
    const d = node.getAttribute('d');
    if (d && typeof Path2D !== 'undefined') p2d = new Path2D(d);
  } else {
    ctx.beginPath();
    if (tag === 'rect') {
      const x = parseFloat(node.getAttribute('x')) || 0;
      const y = parseFloat(node.getAttribute('y')) || 0;
      const w = parseFloat(node.getAttribute('width')) || 0;
      const h = parseFloat(node.getAttribute('height')) || 0;
      const rx = parseFloat(node.getAttribute('rx')) || 0;
      roundRectPath(ctx, x, y, w, h, rx);
    } else if (tag === 'circle') {
      const cx = parseFloat(node.getAttribute('cx')) || 0;
      const cy = parseFloat(node.getAttribute('cy')) || 0;
      const r = parseFloat(node.getAttribute('r')) || 0;
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    } else if (tag === 'ellipse') {
      const cx = parseFloat(node.getAttribute('cx')) || 0;
      const cy = parseFloat(node.getAttribute('cy')) || 0;
      const rx = parseFloat(node.getAttribute('rx')) || 0;
      const ry = parseFloat(node.getAttribute('ry')) || 0;
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    } else if (tag === 'line') {
      ctx.moveTo(parseFloat(node.getAttribute('x1')) || 0, parseFloat(node.getAttribute('y1')) || 0);
      ctx.lineTo(parseFloat(node.getAttribute('x2')) || 0, parseFloat(node.getAttribute('y2')) || 0);
    } else if (tag === 'polyline' || tag === 'polygon') {
      const pts = (node.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
      for (let i = 0; i + 1 < pts.length; i += 2) {
        if (i === 0) ctx.moveTo(pts[i], pts[i + 1]);
        else ctx.lineTo(pts[i], pts[i + 1]);
      }
      if (tag === 'polygon') ctx.closePath();
    } else {
      return;
    }
  }

  const fill = resolveCol(fillRaw);
  const stroke = resolveCol(strokeRaw);
  if (fill) {
    ctx.fillStyle = fill;
    if (p2d) ctx.fill(p2d);
    else ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = sw;
    ctx.lineCap = cap;
    ctx.lineJoin = join;
    if (p2d) ctx.stroke(p2d);
    else ctx.stroke();
  }
}

function drawSvg(ctx, el, ox, oy) {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const vb = (el.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const vw = vb.length === 4 && vb[2] > 0 ? vb[2] : r.width;
  const vh = vb.length === 4 && vb[3] > 0 ? vb[3] : r.height;
  const vx = vb.length === 4 ? vb[0] : 0;
  const vy = vb.length === 4 ? vb[1] : 0;
  const cs = getComputedStyle(el);
  const curColor = cs.color || '#d0d0d0';

  ctx.save();
  ctx.translate(r.left - ox + r.width / 2, r.top - oy + r.height / 2);
  const st = el.style?.transform || '';
  const sx = /scaleX\(\s*-1\s*\)/.test(st) ? -1 : 1;
  const sy = /scaleY\(\s*-1\s*\)/.test(st) ? -1 : 1;
  if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
  ctx.scale(r.width / vw, r.height / vh);
  ctx.translate(-(vx + vw / 2), -(vy + vh / 2));

  const pFill = el.getAttribute('fill') || 'none';
  const pStroke = el.getAttribute('stroke') || 'none';
  const pSW = el.getAttribute('stroke-width') || '1';
  const pCap = el.getAttribute('stroke-linecap') || 'butt';
  const pJoin = el.getAttribute('stroke-linejoin') || 'miter';
  for (const child of el.children) drawSvgShape(ctx, child, curColor, pFill, pStroke, pSW, pCap, pJoin);
  ctx.restore();
}

export class VRHud {
  constructor(app, viewer) {
    this.app = app;
    this.viewer = viewer;
    this.enabled = false;
    this.dirty = true;
    this.cursorDirty = false;
    this._lastPaintAt = 0;
    this._savedAppStyle = null;
    this._pinned = false;

    this.appRect = { left: 0, top: 0, width: 1256, height: 844 };
    this.planeOrigin = new THREE.Vector3();
    this.planeNormal = new THREE.Vector3(0, 0, 1);
    this.rightAxis = new THREE.Vector3(1, 0, 0);
    this.upAxis = new THREE.Vector3(0, 1, 0);
    this.hudW = 1;
    this.hudH = 1;
    this.dVr = 100;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 2;
    this.canvas.height = 2;
    this.ctx = this.canvas.getContext('2d');
    this.range = document.createRange();

    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;

    this.scene = new THREE.Scene();
    this.scene.background = null;

    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false })
    );
    this.quad.renderOrder = 100;
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    // Pooled laser ray + hit dot meshes for up to 2 controllers / hands.
    this.rayPool = [0, 1].map(() => {
      const pos = new Float32Array(6);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false });
      const line = new THREE.Line(geom, lineMat);
      line.renderOrder = 110;
      line.frustumCulled = false;
      line.visible = false;

      const dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, toneMapped: false });
      const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 10), dotMat);
      dot.renderOrder = 111;
      dot.frustumCulled = false;
      dot.visible = false;

      this.scene.add(line, dot);
      return { pos, geom, line, lineMat, dot, dotMat };
    });

    this.cursor = null;      // { x, y, pointer } in viewport CSS px
    this.activeHudPt = null; // { x, y }
    this.activeHand = 'right';
    this.hoverEl = null;
    this.drag = null;
    this.padEl = null;
    this.padTarget = null;
    this.padEditEl = null;
    this.padShift = false;
    this._lastViewPt = null;

    this.mo = new MutationObserver(list => {
      if (!this.enabled) return;
      for (const m of list) {
        if (m.target && this.padEl && m.target === this.padEl) { this.markDirty(); return; }
        if (m.type === 'childList' || m.type === 'characterData' || m.type === 'attributes') {
          this.markDirty();
          return;
        }
      }
    });
    this._onMutate = () => this.markDirty();
    this._onResize = () => {
      if (!this.enabled) return;
      this._refreshRect();
      this.markDirty();
    };
  }

  _refreshRect() {
    const r = this.app.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      this.appRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  }

  enable(on) {
    if (on === this.enabled) return;
    this.enabled = !!on;
    if (this.enabled) {
      if (window.innerWidth < 860 || window.innerHeight < 540) {
        const st = this.app.style;
        this._savedAppStyle = { position: st.position, left: st.left, top: st.top, width: st.width, height: st.height };
        this._pinned = true;
        st.position = 'fixed';
        st.left = '0px';
        st.top = '0px';
        st.width = '1180px';
        st.height = '760px';
        this.viewer.resize();
      }
      this._refreshRect();
      this.mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      document.addEventListener('input', this._onMutate, true);
      document.addEventListener('change', this._onMutate, true);
      document.addEventListener('scroll', this._onMutate, true);
      window.addEventListener('resize', this._onResize);
      this.quad.visible = true;
      this.markDirty();
      this.paint();
    } else {
      this.mo.disconnect();
      document.removeEventListener('input', this._onMutate, true);
      document.removeEventListener('change', this._onMutate, true);
      document.removeEventListener('scroll', this._onMutate, true);
      window.removeEventListener('resize', this._onResize);
      this._releaseActiveDrag();
      this.closePad();
      this.setHover(null);
      this.cursor = null;
      this.activeHudPt = null;
      for (const r of this.rayPool) { r.line.visible = false; r.dot.visible = false; }
      if (this._pinned && this._savedAppStyle) {
        Object.assign(this.app.style, this._savedAppStyle);
        this._savedAppStyle = null;
        this._pinned = false;
        this.viewer.resize();
      }
    }
  }

  _releaseActiveDrag() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.mode === 'view' && this._lastViewPt) {
      const dom = this.viewer.renderer.domElement;
      dom.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
        isPrimary: true, clientX: this._lastViewPt.x, clientY: this._lastViewPt.y, button: 0, buttons: 0,
      }));
      this._lastViewPt = null;
    } else if (d.mode === 'ui' && d.kind === 'dom' && d.rawDown) {
      d.rawDown.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
        isPrimary: true, clientX: this.activeHudPt?.x || 0, clientY: this.activeHudPt?.y || 0, button: 0, buttons: 0,
      }));
    }
  }

  markDirty() {
    this.dirty = true;
  }

  setHover(el) {
    if (el === this.hoverEl) return;
    if (this.hoverEl) this.hoverEl.classList.remove('vr-hover');
    this.hoverEl = el || null;
    if (this.hoverEl) this.hoverEl.classList.add('vr-hover');
    this.markDirty();
  }

  place(camCenter, baseQuat, dVr, hudW, hudH) {
    this._refreshRect();
    this.dVr = dVr;
    this.hudW = hudW;
    this.hudH = hudH;
    this.rightAxis.set(1, 0, 0).applyQuaternion(baseQuat).normalize();
    this.upAxis.set(0, 1, 0).applyQuaternion(baseQuat).normalize();
    _fwd.set(0, 0, -1).applyQuaternion(baseQuat).normalize();
    this.planeNormal.copy(_fwd).negate();
    this.planeOrigin.copy(camCenter).addScaledVector(_fwd, dVr);

    this.quad.position.copy(this.planeOrigin);
    this.quad.quaternion.copy(baseQuat);
    this.quad.scale.set(hudW, hudH, 1);
    this.quad.updateMatrixWorld(true);
  }

  /** Intersect a scene-space ray with the floating HUD plane. */
  intersectHud(origin, dir) {
    const denom = dir.dot(this.planeNormal);
    if (Math.abs(denom) < 1e-5) return null;
    _v0.copy(this.planeOrigin).sub(origin);
    const t = _v0.dot(this.planeNormal) / denom;
    if (t <= 0) return null;
    _v1.copy(origin).addScaledVector(dir, t);
    _v2.copy(_v1).sub(this.planeOrigin);
    const lx = _v2.dot(this.rightAxis);
    const ly = _v2.dot(this.upAxis);
    const u = lx / this.hudW + 0.5;
    const v = 0.5 - ly / this.hudH;
    const inHud = u >= 0 && u <= 1 && v >= 0 && v <= 1;
    return {
      t,
      point: _v1.clone(),
      u,
      v,
      inHud,
      hudX: this.appRect.left + u * this.appRect.width,
      hudY: this.appRect.top + v * this.appRect.height,
    };
  }

  hasPadOpen() {
    return !!this.padEl;
  }

  closePad() {
    if (this.padEditEl) {
      this.padEditEl.classList.remove('vr-edit');
      this.padEditEl = null;
    }
    if (this.padEl) {
      this.padEl.remove();
      this.padEl = null;
    }
    this.padTarget = null;
    this.markDirty();
  }

  /** Open an in-VR keypad or option list so Quest Browser never pops Android's 2D IME/picker. */
  openPadFor(el, hudX, hudY) {
    this.closePad();
    const r = el.getBoundingClientRect();
    const ar = this.appRect;
    const maxL = Math.max(8, ar.left + ar.width - PAD_W - 8);
    const maxT = Math.max(8, ar.top + ar.height - PAD_H - 8);
    let left = r.left - PAD_W - 8;
    if (left < ar.left + 8) left = r.right + 8;
    left = Math.max(ar.left + 8, Math.min(maxL, left));
    const top = Math.max(ar.top + 8, Math.min(maxT, r.top - 10));

    const pad = document.createElement('div');
    pad.className = 'vrpad';
    pad.style.left = Math.round(left) + 'px';
    pad.style.top = Math.round(top) + 'px';

    const editBox = el.closest?.('.box') || el;
    editBox.classList.add('vr-edit');
    this.padEl = pad;
    this.padTarget = el;
    this.padEditEl = editBox;

    const mkBtn = (label, onClick, cls = 'btn small') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', e => { e.stopPropagation(); onClick(); });
      return b;
    };

    const head = document.createElement('h3');
    const titleSpan = document.createElement('span');
    const lbl = el.getAttribute('aria-label')
      || el.closest?.('.field')?.querySelector('label')?.textContent?.trim()
      || (el.tagName === 'SELECT' ? 'Select' : 'Edit');
    titleSpan.textContent = lbl.slice(0, 18);
    const grow = document.createElement('span');
    grow.className = 'grow';
    head.append(titleSpan, grow, mkBtn('Close', () => this.closePad()));
    pad.append(head);

    const commitVal = (val, closeAfter = true) => {
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (closeAfter) this.closePad();
      else this.markDirty();
    };

    if (el instanceof HTMLSelectElement) {
      const opts = document.createElement('div');
      opts.className = 'vrpad-opts';
      for (const opt of el.options) {
        const active = opt.value === el.value;
        const b = mkBtn((active ? '\u2713 ' : '') + opt.text, () => commitVal(opt.value, true), active ? 'btn small go' : 'btn small');
        opts.append(b);
      }
      pad.append(opts);
    } else if (el.inputMode === 'decimal' || el.type === 'number') {
      let buf = el.value ?? '';
      const disp = document.createElement('div');
      disp.className = 'vrpad-disp';
      disp.textContent = buf || '0';
      const setBuf = s => { buf = s; disp.textContent = buf || '0'; this.markDirty(); };
      const grid = document.createElement('div');
      grid.className = 'vrpad-grid';
      const nudgeStep = dir => {
        const step = this.viewer.vrMoveStep?.() || 1;
        const cur = parseFloat(String(buf).replace(',', '.'));
        const base = Number.isFinite(cur) ? cur : 0;
        const next = String(+(base + dir * step).toFixed(4));
        buf = next;
        disp.textContent = next;
        commitVal(next, false);
      };
      const keys = [
        ['7', () => setBuf(buf + '7')], ['8', () => setBuf(buf + '8')], ['9', () => setBuf(buf + '9')], ['\u232b', () => setBuf(buf.slice(0, -1))],
        ['4', () => setBuf(buf + '4')], ['5', () => setBuf(buf + '5')], ['6', () => setBuf(buf + '6')], ['Clear', () => setBuf('')],
        ['1', () => setBuf(buf + '1')], ['2', () => setBuf(buf + '2')], ['3', () => setBuf(buf + '3')], ['\u00b1', () => setBuf(buf.startsWith('-') ? buf.slice(1) : '-' + buf)],
        ['0', () => setBuf(buf + '0')], ['.', () => { if (!buf.includes('.')) setBuf((buf || '0') + '.'); }], ['-step', () => nudgeStep(-1)], ['+step', () => nudgeStep(1)],
      ];
      for (const [k, fn] of keys) grid.append(mkBtn(k, fn));
      const row = document.createElement('div');
      row.className = 'vrpad-row';
      row.append(mkBtn('Cancel', () => this.closePad()), mkBtn('OK', () => commitVal(buf, true), 'btn small go'));
      pad.append(disp, grid, row);
    } else if (el.classList.contains('hex-in')) {
      let buf = el.value ?? '#';
      const disp = document.createElement('div');
      disp.className = 'vrpad-disp text';
      disp.textContent = buf;
      const setBuf = s => { buf = s; disp.textContent = buf; this.markDirty(); };
      const grid = document.createElement('div');
      grid.className = 'vrpad-grid';
      for (const ch of ['#', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f']) {
        grid.append(mkBtn(ch, () => { if (buf.length < 7) setBuf(buf + ch); }));
      }
      grid.append(mkBtn('\u232b', () => setBuf(buf.slice(0, -1))), mkBtn('Clear', () => setBuf('#')));
      const row = document.createElement('div');
      row.className = 'vrpad-row';
      row.append(mkBtn('Cancel', () => this.closePad()), mkBtn('OK', () => commitVal(buf, true), 'btn small go'));
      pad.append(disp, grid, row);
    } else {
      let buf = el.value ?? '';
      const disp = document.createElement('div');
      disp.className = 'vrpad-disp text';
      disp.textContent = buf;
      const setBuf = s => { buf = s; disp.textContent = buf; this.markDirty(); };
      const grid = document.createElement('div');
      grid.className = 'vrpad-grid alpha';
      const chars = '1234567890abcdefghijklmnopqrstuvwxyz-_'.split('');
      const charBtns = [];
      for (const ch of chars) {
        const b = mkBtn(ch, () => setBuf(buf + (this.padShift ? ch.toUpperCase() : ch)));
        charBtns.push([b, ch]);
        grid.append(b);
      }
      const shiftBtn = mkBtn('Shf', () => {
        this.padShift = !this.padShift;
        shiftBtn.classList.toggle('go', this.padShift);
        for (const [b, ch] of charBtns) b.textContent = this.padShift ? ch.toUpperCase() : ch;
        this.markDirty();
      });
      const spaceBtn = mkBtn('Space', () => setBuf(buf + ' '), 'btn small span2');
      const bkBtn = mkBtn('\u232b', () => setBuf(buf.slice(0, -1)));
      const clrBtn = mkBtn('Clr', () => setBuf(''));
      grid.append(shiftBtn, spaceBtn, bkBtn, clrBtn);
      const row = document.createElement('div');
      row.className = 'vrpad-row';
      row.append(mkBtn('Cancel', () => this.closePad()), mkBtn('OK', () => commitVal(buf, true), 'btn small go'));
      pad.append(disp, grid, row);
    }

    document.body.append(pad);
    this.markDirty();
    void hudX; void hudY;
  }

  /** Scroll the UI container under the laser pointer when pushing a thumbstick vertically. */
  scrollAtPointer(sx, sy, dt) {
    if (!this.enabled || !this.activeHudPt || Math.abs(sy) < 0.01) return false;
    const rawEl = document.elementFromPoint(this.activeHudPt.x, this.activeHudPt.y);
    const dom = this.viewer.renderer.domElement;
    if (!rawEl || rawEl === dom || dom.contains(rawEl)) return false;
    let cur = rawEl;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      if (/(auto|scroll)/.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 1) {
        cur.scrollTop = Math.max(0, Math.min(cur.scrollHeight - cur.clientHeight, cur.scrollTop + sy * 420 * dt));
        this.markDirty();
        return true;
      }
      cur = cur.parentElement;
    }
    void sx;
    return false;
  }

  _setRayVisual(slot, origin, endPoint, isPrimary) {
    const r = this.rayPool[slot];
    if (!r) return;
    const p = r.pos;
    p[0] = origin.x; p[1] = origin.y; p[2] = origin.z;
    p[3] = endPoint.x; p[4] = endPoint.y; p[5] = endPoint.z;
    r.geom.attributes.position.needsUpdate = true;

    const accent = this.viewer.mats?.edgeSel?.color;
    if (accent) {
      r.lineMat.color.copy(accent);
      r.dotMat.color.copy(accent);
    }
    r.lineMat.opacity = isPrimary ? 0.9 : 0.35;
    r.dotMat.transparent = !isPrimary;
    r.dotMat.opacity = isPrimary ? 1 : 0.45;
    r.dot.position.copy(endPoint);
    const dist = Math.max(1, endPoint.distanceTo(this.planeOrigin) + this.dVr);
    const rad = Math.max(0.15, (this.dVr * 0.0045) * Math.min(2, Math.max(0.35, dist / Math.max(1, this.dVr))));
    r.dot.scale.setScalar(rad);
    r.line.visible = true;
    r.dot.visible = true;
  }

  _projectToView(pScene) {
    const vr = this.viewer.renderer.domElement.getBoundingClientRect();
    _v0.copy(pScene).project(this.viewer.camera);
    return {
      x: vr.left + ((_v0.x + 1) * 0.5) * vr.width,
      y: vr.top + ((1 - _v0.y) * 0.5) * vr.height,
    };
  }

  _targetInView(origin, dir, drag) {
    if (drag?.mode === 'view' && drag.plane) {
      _ray.set(origin, dir);
      const hit = new THREE.Vector3();
      if (_ray.intersectPlane(drag.plane, hit) && hit.distanceTo(origin) < this.viewer.camera.far) {
        return { point: hit, kind: drag.kind || 'plate' };
      }
      return { point: origin.clone().addScaledVector(dir, this.dVr), kind: 'air' };
    }
    const hh = this.viewer.hitHandleRay?.(origin, dir);
    if (hh) return { point: hh.point, kind: 'handle', hit: hh };
    const hp = this.viewer.hitPartRay?.(origin, dir);
    if (hp) return { point: hp.point, kind: 'part', hit: hp };
    _ray.set(origin, dir);
    const plate = new THREE.Vector3();
    if (_ray.intersectPlane(_platePlane, plate) && plate.distanceTo(origin) < this.viewer.camera.far) {
      return { point: plate, kind: 'plate' };
    }
    return { point: origin.clone().addScaledVector(dir, this.dVr), kind: 'air' };
  }

  _dispatchUiClick(downEl, rawEl, x, y) {
    const upCtrl = rawEl?.closest?.(INTERACTIVE_SEL) || rawEl;
    if (!upCtrl) return;
    if (!(upCtrl === downEl || downEl?.contains?.(upCtrl) || upCtrl.contains?.(downEl))) return;
    // Toggle checkboxes via native .click() on the input element once (avoids double-toggle on <label>).
    const checkInput = (upCtrl.tagName === 'INPUT' && upCtrl.type === 'checkbox')
      ? upCtrl
      : (upCtrl.tagName === 'LABEL' ? upCtrl.querySelector('input[type="checkbox"]') : null);
    if (checkInput) {
      if (!checkInput.disabled) checkInput.click();
      return;
    }
    upCtrl.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window,
    }));
  }

  _updateRange(el, hudX) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const min = parseFloat(el.min); const lo = Number.isFinite(min) ? min : 0;
    const max = parseFloat(el.max); const hi = Number.isFinite(max) ? max : 100;
    const step = parseFloat(el.step) || 0;
    const t = Math.max(0, Math.min(1, (hudX - rect.left) / rect.width));
    let val = lo + t * (hi - lo);
    if (step > 0) val = lo + Math.round((val - lo) / step) * step;
    val = Math.max(lo, Math.min(hi, val));
    el.value = String(val);
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    this.markDirty();
  }

  /** Process tracked controller/hand rays and drive both the floating UI and 3D viewport. */
  stepInput(rays) {
    for (const r of this.rayPool) { r.line.visible = false; r.dot.visible = false; }
    if (!this.enabled || !rays.length) {
      if (this.drag) this._releaseActiveDrag();
      this.setHover(null);
      if (this.cursor) { this.cursor = null; this.markDirty(); }
      this.activeHudPt = null;
      return;
    }

    // Choose active ray: locked during drag, else any hand that just pressed, else keep activeHand.
    let active = null;
    if (this.drag) active = rays.find(r => r.hand === this.drag.hand) || null;
    if (!active) active = rays.find(r => r.justPressed) || null;
    if (!active) active = rays.find(r => r.hand === this.activeHand) || null;
    if (!active) active = rays.find(r => r.hand === 'right') || rays[0];
    this.activeHand = active.hand;

    // Render secondary hand rays dimly onto HUD or dVr.
    let poolIdx = 0;
    for (const r of rays) {
      if (r === active || poolIdx >= this.rayPool.length - 1) continue;
      const ih = this.intersectHud(r.origin, r.dir);
      const end = ih?.point || r.origin.clone().addScaledVector(r.dir, this.dVr);
      this._setRayVisual(poolIdx++, r.origin, end, false);
    }

    const dom = this.viewer.renderer.domElement;
    const hudHit = this.intersectHud(active.origin, active.dir);
    const hudX = hudHit?.hudX ?? -1;
    const hudY = hudHit?.hudY ?? -1;
    const inHud = !!hudHit?.inHud;
    const rawEl = inHud ? document.elementFromPoint(hudX, hudY) : null;
    const overUI = !!(rawEl && rawEl !== dom && !dom.contains(rawEl));
    this.activeHudPt = inHud ? { x: hudX, y: hudY } : null;

    const mode = this.drag ? this.drag.mode : (overUI ? 'ui' : 'view');

    if (mode === 'ui') {
      const endPt = hudHit?.point || active.origin.clone().addScaledVector(active.dir, this.dVr);
      this._setRayVisual(poolIdx, active.origin, endPt, true);

      const hoverTarget = rawEl?.closest?.(HOVER_SEL) || null;
      this.setHover(hoverTarget);
      const prevCur = this.cursor;
      const isPtr = !!(hoverTarget && !hoverTarget.disabled && hoverTarget.tagName !== 'INPUT');
      this.cursor = inHud ? { x: hudX, y: hudY, pointer: isPtr } : null;
      if (!prevCur !== !this.cursor || (prevCur && this.cursor && Math.hypot(prevCur.x - this.cursor.x, prevCur.y - this.cursor.y) > 1.5)) {
        this.cursorDirty = true;
      }

      if (active.justPressed && rawEl) {
        if (this.padEl && !this.padEl.contains(rawEl)) this.closePad();
        const ctrl = rawEl.closest?.(INTERACTIVE_SEL) || rawEl;
        if (ctrl instanceof HTMLSelectElement
          || (ctrl instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'file'].includes(ctrl.type))
          || ctrl instanceof HTMLTextAreaElement) {
          if (!ctrl.disabled) this.openPadFor(ctrl, hudX, hudY);
          this.drag = { hand: active.hand, mode: 'ui', kind: 'pad' };
          this.markDirty();
        } else if (ctrl instanceof HTMLInputElement && ctrl.type === 'range') {
          if (!ctrl.disabled) this._updateRange(ctrl, hudX);
          this.drag = { hand: active.hand, mode: 'ui', kind: 'range', el: ctrl };
        } else {
          rawEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
            isPrimary: true, clientX: hudX, clientY: hudY, button: 0, buttons: 1,
          }));
          rawEl.dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true, cancelable: true, clientX: hudX, clientY: hudY, button: 0, buttons: 1, view: window,
          }));
          this.drag = { hand: active.hand, mode: 'ui', kind: 'dom', downEl: ctrl, rawDown: rawEl };
          this.markDirty();
        }
      } else if (active.pressed && this.drag?.mode === 'ui') {
        if (this.drag.kind === 'range' && !this.drag.el.disabled) {
          this._updateRange(this.drag.el, hudX);
        } else if (this.drag.kind === 'dom') {
          const tgt = rawEl || this.drag.rawDown;
          tgt.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
            isPrimary: true, clientX: hudX, clientY: hudY, button: 0, buttons: 1,
          }));
          tgt.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true, cancelable: true, clientX: hudX, clientY: hudY, button: 0, buttons: 1, view: window,
          }));
          this.markDirty();
        }
      }

      if (active.justReleased && this.drag?.mode === 'ui') {
        const d = this.drag;
        this.drag = null;
        if (d.kind === 'range') {
          d.el.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (d.kind === 'dom') {
          const tgt = rawEl || d.rawDown;
          tgt.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
            isPrimary: true, clientX: hudX, clientY: hudY, button: 0, buttons: 0,
          }));
          tgt.dispatchEvent(new MouseEvent('mouseup', {
            bubbles: true, cancelable: true, clientX: hudX, clientY: hudY, button: 0, buttons: 0, view: window,
          }));
          this._dispatchUiClick(d.downEl, rawEl, hudX, hudY);
        }
        this.markDirty();
      }
      return;
    }

    // ---- 3D Viewport mode ----
    this.setHover(null);
    if (this.cursor) { this.cursor = null; this.markDirty(); }

    const tHit = this._targetInView(active.origin, active.dir, this.drag);
    this._setRayVisual(poolIdx, active.origin, tHit.point, true);
    const pt = this._projectToView(tHit.point);
    this._lastViewPt = pt;

    if (active.justPressed) {
      if (this.padEl) this.closePad();
      if (tHit.kind === 'part') {
        _dragPlane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1), tHit.point);
      } else {
        const camFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.viewer.camera.quaternion).normalize();
        _dragPlane.setFromNormalAndCoplanarPoint(camFwd, tHit.point);
      }
      this.drag = { hand: active.hand, mode: 'view', kind: tHit.kind, plane: _dragPlane.clone() };
      dom.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
        isPrimary: true, clientX: pt.x, clientY: pt.y, button: 0, buttons: 1,
      }));
      this.markDirty();
    } else if (active.pressed && this.drag?.mode === 'view') {
      dom.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
        isPrimary: true, clientX: pt.x, clientY: pt.y, button: 0, buttons: 1,
      }));
      if (this.viewer.boxEl && this.viewer.boxEl.style.display !== 'none') this.markDirty();
    } else if (active.justReleased && this.drag?.mode === 'view') {
      this.drag = null;
      dom.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
        isPrimary: true, clientX: pt.x, clientY: pt.y, button: 0, buttons: 0,
      }));
      this.markDirty();
    } else {
      dom.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, cancelable: true, pointerId: VR_POINTER_ID, pointerType: 'mouse',
        isPrimary: true, clientX: pt.x, clientY: pt.y, button: 0, buttons: 0,
      }));
    }
  }

  _drawBorderSides(ctx, x, y, w, h, cs, rad) {
    const btW = parseFloat(cs.borderTopWidth) || 0;
    const brW = parseFloat(cs.borderRightWidth) || 0;
    const bbW = parseFloat(cs.borderBottomWidth) || 0;
    const blW = parseFloat(cs.borderLeftWidth) || 0;
    const sameW = btW === brW && brW === bbW && bbW === blW;
    const sameC = cs.borderTopColor === cs.borderRightColor && cs.borderRightColor === cs.borderBottomColor && cs.borderBottomColor === cs.borderLeftColor;
    const sameS = cs.borderTopStyle === cs.borderRightStyle && cs.borderRightStyle === cs.borderBottomStyle && cs.borderBottomStyle === cs.borderLeftStyle;

    if (sameW && sameC && sameS) {
      if (btW > 0 && cs.borderTopStyle !== 'none' && !isTransparent(cs.borderTopColor)) {
        ctx.save();
        roundRectPath(ctx, x + btW / 2, y + btW / 2, Math.max(0, w - btW), Math.max(0, h - btW), Math.max(0, rad - btW / 2));
        ctx.strokeStyle = cs.borderTopColor;
        ctx.lineWidth = btW;
        if (cs.borderTopStyle === 'dashed') ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    const side = (bw, style, color, x1, y1, x2, y2) => {
      if (bw <= 0 || style === 'none' || isTransparent(color)) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = bw;
      if (style === 'dashed') ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    };
    side(btW, cs.borderTopStyle, cs.borderTopColor, x, y + btW / 2, x + w, y + btW / 2);
    side(bbW, cs.borderBottomStyle, cs.borderBottomColor, x, y + h - bbW / 2, x + w, y + h - bbW / 2);
    side(blW, cs.borderLeftStyle, cs.borderLeftColor, x + blW / 2, y, x + blW / 2, y + h);
    side(brW, cs.borderRightStyle, cs.borderRightColor, x + w - brW / 2, y, x + w - brW / 2, y + h);
  }

  _drawBefore(ctx, el, x, y, w, h, cs, ox, oy) {
    const bef = getComputedStyle(el, '::before');
    const text = unquoteContent(bef?.content);
    if (!text) return;
    const fSize = parseFloat(bef.fontSize) || parseFloat(cs.fontSize) || 12;
    const fWeight = bef.fontWeight || cs.fontWeight || '400';
    const fFam = bef.fontFamily || cs.fontFamily || 'sans-serif';
    ctx.save();
    ctx.font = `${fWeight} ${fSize}px ${fFam}`;
    ctx.fillStyle = bef.color || cs.color || '#d0d0d0';
    ctx.textBaseline = 'top';
    let tx = x + (parseFloat(cs.paddingLeft) || 0);
    let ty = y + (parseFloat(cs.paddingTop) || 0);
    // Align inline ::before right next to the first text node when inside a centered button/label.
    let firstText = null;
    for (const ch of el.childNodes) {
      if (ch.nodeType === 3 && ch.nodeValue.trim()) { firstText = ch; break; }
    }
    if (firstText) {
      this.range.selectNodeContents(firstText);
      const rects = this.range.getClientRects();
      if (rects.length > 0 && rects[0].width > 0) {
        const tw = ctx.measureText(text).width;
        tx = rects[0].left - ox - tw;
        ty = rects[0].top - oy;
      }
    } else if (parseFloat(cs.fontSize) < 1) {
      ty = y + (h - fSize) / 2;
    }
    ctx.fillText(text, tx, ty);
    ctx.restore();
  }

  _drawInput(ctx, el, x, y, w, h, cs) {
    const type = (el.type || 'text').toLowerCase();
    if (type === 'checkbox') {
      const bw = Math.min(w, h);
      const bx = x + (w - bw) / 2;
      const by = y + (h - bw) / 2;
      ctx.save();
      roundRectPath(ctx, bx + 0.5, by + 0.5, bw - 1, bw - 1, 2.5);
      ctx.fillStyle = el.checked ? (cs.backgroundColor || '#2d5a2d') : (cs.backgroundColor || '#000');
      ctx.fill();
      ctx.strokeStyle = el.checked ? (cs.borderTopColor || '#7dcf7d') : (cs.borderTopColor || '#8a8a8a');
      ctx.lineWidth = 1.2;
      if (el.disabled) ctx.setLineDash([2, 2]);
      ctx.stroke();
      if (el.checked) {
        ctx.setLineDash([]);
        ctx.strokeStyle = getComputedStyle(el, '::after').borderBottomColor || '#7dcf7d';
        ctx.lineWidth = 1.8;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(bx + bw * 0.22, by + bw * 0.52);
        ctx.lineTo(bx + bw * 0.43, by + bw * 0.74);
        ctx.lineTo(bx + bw * 0.78, by + bw * 0.28);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (type === 'range') {
      const lo = parseFloat(el.min); const min = Number.isFinite(lo) ? lo : 0;
      const hi = parseFloat(el.max); const max = Number.isFinite(hi) ? hi : 100;
      const val = parseFloat(el.value); const v = Number.isFinite(val) ? val : min;
      const t = max > min ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0;
      const ty = y + h / 2 - 2;
      const thumbW = 12; const thumbH = 14;
      const tx = x + t * Math.max(0, w - thumbW);
      ctx.save();
      roundRectPath(ctx, x, ty, w, 4, 2);
      ctx.fillStyle = el.disabled ? '#2a2a2a' : '#3a3a3a';
      ctx.fill();
      if (!el.disabled && t > 0) {
        roundRectPath(ctx, x, ty, tx + thumbW / 2 - x, 4, 2);
        ctx.fillStyle = '#5cb85c';
        const rootGlow = getComputedStyle(document.documentElement).getPropertyValue('--green-dim').trim();
        if (rootGlow) ctx.fillStyle = rootGlow;
        ctx.fill();
      }
      roundRectPath(ctx, tx, y + (h - thumbH) / 2, thumbW, thumbH, 3);
      ctx.fillStyle = el.disabled ? '#555' : (el.classList.contains('vr-hover')
        ? (getComputedStyle(document.documentElement).getPropertyValue('--glow').trim() || '#fff')
        : (getComputedStyle(document.documentElement).getPropertyValue('--gray-lt').trim() || '#b0b0b0'));
      ctx.fill();
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (type === 'hidden' || type === 'file') return;

    const val = el.value || '';
    const text = val || el.placeholder || '';
    if (!text) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2));
    ctx.clip();
    const fSize = parseFloat(cs.fontSize) || 13;
    ctx.font = `${cs.fontWeight} ${fSize}px ${cs.fontFamily}`;
    ctx.fillStyle = val ? cs.color : (getComputedStyle(document.documentElement).getPropertyValue('--gray').trim() || '#8a8a8a');
    ctx.textBaseline = 'middle';
    const pl = parseFloat(cs.paddingLeft) || 4;
    const pr = parseFloat(cs.paddingRight) || 4;
    if (cs.textAlign === 'right') {
      ctx.textAlign = 'right';
      ctx.fillText(text, x + w - pr, y + h / 2);
    } else if (cs.textAlign === 'center') {
      ctx.textAlign = 'center';
      ctx.fillText(text, x + w / 2, y + h / 2);
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(text, x + pl, y + h / 2);
    }
    ctx.restore();
  }

  _drawNode(ctx, node, ox, oy) {
    if (!node) return;
    if (node.nodeType === 8) return; // comment
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      if (!parent) return;
      const pcs = getComputedStyle(parent);
      const fs = parseFloat(pcs.fontSize) || 0;
      if (fs < 1) return;
      let raw = node.nodeValue || '';
      if (!raw.trim()) return;
      if (pcs.textTransform === 'uppercase') raw = raw.toUpperCase();
      this.range.selectNodeContents(node);
      const rects = this.range.getClientRects();
      if (!rects.length) return;
      ctx.save();
      ctx.font = `${pcs.fontWeight} ${fs}px ${pcs.fontFamily}`;
      ctx.fillStyle = pcs.color || '#d0d0d0';
      ctx.textBaseline = 'top';
      // When a text node wraps across multiple client rects, slice proportionally by width.
      const trimmed = raw.replace(/\s+/g, ' ').trim();
      if (rects.length === 1) {
        const rr = rects[0];
        ctx.fillText(trimmed, rr.left - ox, rr.top - oy + (rr.height - fs) * 0.35);
      } else {
        const words = trimmed.split(' ');
        let wi = 0;
        for (let ri = 0; ri < rects.length && wi < words.length; ri++) {
          const rr = rects[ri];
          if (rr.width < 1) continue;
          let line = words[wi++];
          while (wi < words.length && ri < rects.length - 1) {
            const next = line + ' ' + words[wi];
            if (ctx.measureText(next).width <= rr.width + 4) { line = next; wi++; }
            else break;
          }
          if (ri === rects.length - 1) {
            while (wi < words.length) line += ' ' + words[wi++];
          }
          ctx.fillText(line, rr.left - ox, rr.top - oy + (rr.height - fs) * 0.35);
        }
      }
      ctx.restore();
      return;
    }

    if (node.nodeType !== 1) return;
    const el = node;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || el === this.viewer.renderer.domElement) return;
    if (el instanceof SVGElement) { drawSvg(ctx, el, ox, oy); return; }

    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const alpha = parseFloat(cs.opacity);
    if (!Number.isFinite(alpha) || alpha <= 0) return;

    const r = el.getBoundingClientRect();
    const x = r.left - ox;
    const y = r.top - oy;
    const w = r.width;
    const h = r.height;
    const hasBox = w > 0.5 && h > 0.5;
    const isDropEmpty = el.classList.contains('drop');

    ctx.save();
    if (alpha < 0.999) ctx.globalAlpha *= alpha;

    if (hasBox && el.id !== 'view' && !isDropEmpty) {
      const rad = parseFloat(cs.borderRadius) || 0;
      if (!isTransparent(cs.backgroundColor)) {
        roundRectPath(ctx, x, y, w, h, rad);
        ctx.fillStyle = cs.backgroundColor;
        ctx.fill();
      }
      this._drawBorderSides(ctx, x, y, w, h, cs, rad);
      if ((el.classList.contains('on') || el.classList.contains('vr-edit')) && cs.boxShadow?.includes('inset')) {
        ctx.save();
        roundRectPath(ctx, x + 1.5, y + 1.5, Math.max(0, w - 3), Math.max(0, h - 3), Math.max(0, rad - 1));
        ctx.strokeStyle = cs.color || '#7dcf7d';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }
    }

    if (hasBox) this._drawBefore(ctx, el, x, y, w, h, cs, ox, oy);

    if (el instanceof HTMLInputElement) {
      if (hasBox) this._drawInput(ctx, el, x, y, w, h, cs);
      ctx.restore();
      return;
    }
    if (el instanceof HTMLTextAreaElement) {
      if (hasBox) {
        const val = el.value || '';
        const text = val || el.placeholder || '';
        const lines = text.split('\n');
        const fs = parseFloat(cs.fontSize) || 13;
        const lh = parseFloat(cs.lineHeight) || fs * 1.3;
        ctx.save();
        ctx.beginPath(); ctx.rect(x + 2, y + 2, Math.max(0, w - 4), Math.max(0, h - 4)); ctx.clip();
        ctx.font = `${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
        ctx.fillStyle = val ? cs.color : '#8a8a8a';
        ctx.textBaseline = 'top';
        const pl = parseFloat(cs.paddingLeft) || 5;
        const pt = parseFloat(cs.paddingTop) || 4;
        lines.forEach((ln, i) => ctx.fillText(ln, x + pl, y + pt + i * lh));
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (el instanceof HTMLSelectElement) {
      if (hasBox) {
        const txt = el.options[el.selectedIndex]?.text || el.value || '';
        const fs = parseFloat(cs.fontSize) || 13;
        ctx.save();
        ctx.beginPath(); ctx.rect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2)); ctx.clip();
        ctx.font = `${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
        ctx.fillStyle = cs.color || '#d0d0d0';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, x + (parseFloat(cs.paddingLeft) || 5), y + h / 2);
        ctx.textAlign = 'right';
        ctx.fillText('\u25be', x + w - 5, y + h / 2);
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (el instanceof HTMLCanvasElement) {
      if (hasBox) { try { ctx.drawImage(el, x, y, w, h); } catch { /* empty */ } }
      ctx.restore();
      return;
    }

    const clip = hasBox && el.id !== 'view' && /(hidden|auto|scroll)/.test(cs.overflow + cs.overflowX + cs.overflowY);
    if (clip) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
    }

    for (const child of el.childNodes) {
      // Skip header/vrMenu/canvas/backdrop during the #view pass; they render in later layers.
      if (el.id === 'view' && child.nodeType === 1) {
        if (child === this.viewer.renderer.domElement || child.tagName === 'HEADER'
          || child.classList.contains('vrmenu') || child.classList.contains('backdrop')) continue;
        if (child.classList.contains('drop') && this.viewer.objs.size > 0) continue;
      }
      this._drawNode(ctx, child, ox, oy);
    }

    if (clip) {
      ctx.restore();
      if (el.scrollHeight > el.clientHeight + 2 && h > 10) {
        const barH = Math.max(18, (el.clientHeight / el.scrollHeight) * (h - 4));
        const maxScroll = el.scrollHeight - el.clientHeight;
        const barY = y + 2 + (el.scrollTop / Math.max(1, maxScroll)) * Math.max(0, h - 4 - barH);
        ctx.fillStyle = 'rgba(200,200,200,0.45)';
        roundRectPath(ctx, x + w - 5, barY, 4, barH, 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  _drawCursor(ctx, ox, oy) {
    if (!this.cursor) return;
    const x = this.cursor.x - ox;
    const y = this.cursor.y - oy;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 16);
    ctx.lineTo(4.2, 12.2);
    ctx.lineTo(7.4, 18.8);
    ctx.lineTo(9.8, 17.6);
    ctx.lineTo(6.6, 11.2);
    ctx.lineTo(12, 11.2);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  paint() {
    this._refreshRect();
    const { left: ox, top: oy, width: W, height: H } = this.appRect;
    if (W <= 0 || H <= 0) return;

    const scale = Math.min(2, Math.max(1.25, Math.min(2200 / W, 1440 / H)));
    const cw = Math.max(2, Math.round(W * scale));
    const ch = Math.max(2, Math.round(H * scale));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
      this.tex.dispose();
      this.tex = new THREE.CanvasTexture(this.canvas);
      this.tex.colorSpace = THREE.SRGBColorSpace;
      this.tex.minFilter = THREE.LinearFilter;
      this.tex.magFilter = THREE.LinearFilter;
      this.tex.generateMipmaps = false;
      this.quad.material.map = this.tex;
      this.quad.material.needsUpdate = true;
    }

    const ctx = this.ctx;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Exact stacking order:
    // 1. #view overlays (excluding canvas, backdrop, header, vrMenu)
    const viewEl = document.getElementById('view');
    if (viewEl) this._drawNode(ctx, viewEl, ox, oy);
    // 2. header (menus, dropdowns, gridPop, Exit VR) and vrMenu above view overlays & floatpanels
    const header = viewEl?.querySelector('header');
    if (header) this._drawNode(ctx, header, ox, oy);
    const vrMenu = viewEl?.querySelector('.vrmenu');
    if (vrMenu) this._drawNode(ctx, vrMenu, ox, oy);
    // 3. right-hand panel (aside)
    const aside = this.app.querySelector('aside');
    if (aside) this._drawNode(ctx, aside, ox, oy);
    // 4. flyouts
    for (const f of document.querySelectorAll('body > .flyout')) {
      if (getComputedStyle(f).display !== 'none') this._drawNode(ctx, f, ox, oy);
    }
    // 5. modal dialogs
    const dlgs = document.querySelectorAll('dialog[open]');
    if (dlgs.length) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, 0, W, H);
      for (const d of dlgs) this._drawNode(ctx, d, ox, oy);
    }
    // 6. in-VR keypad / select list
    if (this.padEl) this._drawNode(ctx, this.padEl, ox, oy);
    // 7. tooltip
    const tip = document.querySelector('.tipbox');
    if (tip && getComputedStyle(tip).display !== 'none') this._drawNode(ctx, tip, ox, oy);
    // 8. crisp laser cursor when pointing at UI
    this._drawCursor(ctx, ox, oy);

    this.tex.needsUpdate = true;
    this.dirty = false;
    this.cursorDirty = false;
    this._lastPaintAt = performance.now();
  }

  render(renderer, camera) {
    if (!this.enabled) return;
    const now = performance.now();
    if (this.dirty || (this.cursorDirty && now - this._lastPaintAt >= 30)) {
      this.paint();
    }
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.render(this.scene, camera);
    } finally {
      renderer.autoClear = prevAuto;
    }
  }
}
