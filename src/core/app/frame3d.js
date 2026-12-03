// The 3D frame (View > 3D path): points in space, faces, Make solid.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import { Vector3, Plane } from 'three';
import { matrix } from '../doc.js';
import { describe, repair, report } from '../meshcheck.js';
import { triangulate } from '../tri2d.js';
import { path3dOn, plate } from './commands.js';
import { doc, sel, setSel } from './docsync.js';
import { onLattice } from './geom.js';
import { drawing, gridAngle, onScreen, renderPathFly, setPathTool, startPath } from './path.js';
import { moveStep, status } from './shell.js';
import { viewer } from './viewtools.js';


// ---- 3D frame (Path, key 3): a wireframe drawn in space, its faces chosen after, made solid ------
// Draw (D): click points. A point moves on the level of the last one; with Shift it moves on the
// upright plane through the last one, facing you, so the line climbs or drops. Points land in move
// steps, and a click within 8 px of a frame point joins to it and carries on from there; Enter ends
// a strand (the next click starts a new one). The status line gives the point's X Y Z.
// Faces (F): click the corners of a loop in order; the first corner again fills it.
// Make solid (B): every edge of the faces must be shared by exactly two faces, or it says how many
// are open and marks them; closed, the faces become a part. The frame is kept while Path is closed,
// and Backspace takes back the last step of any kind.
// Locks (they stay until switched off): Draw on the plate (G) puts every point on the build plate,
// for a flat outline; Lock plane (Space) freezes the upright grid as it is drawn,
// so turn the view until the grid faces the way wanted, press Space, and points stay on that grid.
export const frame = { verts: [], edges: [], cur: null, mode: 'draw', faces: [], faceCur: [], hist: [], open: [], plate: false, lock: null };
export const FRAME_HINT = {
  draw: 'Click points. Click a point again to join it, or drag it to move it; N ends a strand.',
  faces: 'Click the corners of a loop in order; the first corner again fills it.',
};
export function frameSave() {
  frame.hist.push(JSON.stringify({ verts: frame.verts, edges: frame.edges, cur: frame.cur, faces: frame.faces, faceCur: frame.faceCur, partId: frame.partId ?? null }));
  if (frame.hist.length > 500) frame.hist.shift();
}
export function frameBack() {
  const s = frame.hist.pop();
  if (!s) return;
  Object.assign(frame, JSON.parse(s), { open: [] });
  showFrame(null); renderPathFly();
}
/** The frame point within px pixels of the pointer, or -1. */
export function frameNear(e, px = 8, skip = -1) {
  let best = -1, bd = px;
  frame.verts.forEach((v, i) => { if (i === skip) return; const [x, y] = onScreen(new Vector3(...v)); const d = Math.hypot(x - e.clientX, y - e.clientY); if (d <= bd) { bd = d; best = i; } });
  return best;
}
/** Where a click would put a new point: on the plate or a part to start; then on the level of the
 *  last point, in move steps from it; with Shift held, lifted or lowered by the mouse. */
export function framePoint(e) {
  // every point inside the plate's area and never under the plate (a ray grazing the level met it
  // far off and drew lines out of sight)
  const q = framePointRaw(e);
  return q && [Math.max(-plate.w / 2, Math.min(plate.w / 2, q[0])), Math.max(-plate.d / 2, Math.min(plate.d / 2, q[1])), Math.max(0, q[2])].map(v => +v.toFixed(6));
}
/** A step (x, y) from the last point: as a line (length in move steps, direction in whole degrees)
 *  or on the move-step grid, whichever is nearer the mouse. The line gives fine angles; the grid
 *  keeps exact corners (a 20 x 20 diagonal is 28.28 mm, which no whole-step length reaches). */
export function polar(x, y) {
  const st = v => Math.round(v / moveStep) * moveStep;
  const len = st(Math.hypot(x, y));
  const a = (Math.round((Math.atan2(y, x) * 180) / Math.PI) * Math.PI) / 180;
  const p = [len * Math.cos(a), len * Math.sin(a)], g = [st(x), st(y)];
  return Math.hypot(p[0] - x, p[1] - y) < Math.hypot(g[0] - x, g[1] - y) ? p : g;
}
export function framePointRaw(e) {
  const st = v => Math.round(v / moveStep) * moveStep;
  if (frame.plate) {
    // on the plate: X and Y on the move-step lattice, Z 0
    const p = new Vector3();
    if (!viewer.ray(e).ray.intersectPlane(new Plane(new Vector3(0, 0, 1), 0), p)) return null;
    return [onLattice(p.x), onLattice(p.y), 0].map(v => +v.toFixed(6));
  }
  if (frame.lock) {
    // on the locked plane: from the last point, the length in move steps and the direction in whole
    // degrees (snapping across and up separately gave blocky angles on short lines)
    const L = frame.lock, p = new Vector3();
    if (!viewer.ray(e).ray.intersectPlane(new Plane().setFromNormalAndCoplanarPoint(L.n, L.o), p)) return null;
    const b = frame.cur != null ? new Vector3(...frame.verts[frame.cur]) : L.o;
    const d = p.sub(b), [du, dv] = polar(d.dot(L.u), d.dot(L.v));
    const q = b.clone().addScaledVector(L.u, du).addScaledVector(L.v, dv);
    return [q.x, q.y, q.z].map(v => +v.toFixed(6));
  }
  // where the point would be on the level (the plate or a part for the first one)
  let flat;
  if (frame.lift) flat = frame.lift.base;
  else if (frame.cur == null) {
    const hit = viewer.placeHit(e);
    if (!hit) return null;
    flat = [onLattice(hit.point.x), onLattice(hit.point.y), hit.normal ? hit.point.z : 0].map(v => +v.toFixed(6));
  } else {
    const b = new Vector3(...frame.verts[frame.cur]), p = new Vector3();
    if (!viewer.ray(e).ray.intersectPlane(new Plane().setFromNormalAndCoplanarPoint(new Vector3(0, 0, 1), b), p)) return null;
    const [dx, dy] = polar(p.x - b.x, p.y - b.y);
    flat = [b.x + dx, b.y + dy, b.z].map(v => +v.toFixed(6));
  }
  if (!e.shiftKey) { frame.lift = null; return flat; }
  // Shift: the point stays where it is across the plate, and the mouse going up or down lifts or
  // lowers it, at the view's scale there, in move steps; from any angle, straight down included.
  // (An upright plane facing the viewer read heights only from the side, and ran away seen from above.)
  // Shift going down over a frame point (12 px) lifts from that point itself: a line straight up from it
  if (!frame.lift) {
    const i = frameNear(e, 12), base = i >= 0 ? [...frame.verts[i]] : flat;
    frame.lift = { base, y0: e.clientY, mmPx: viewer.pxAt(new Vector3(...base)) };
  }
  const L = frame.lift;
  return [L.base[0], L.base[1], +(L.base[2] + st((L.y0 - e.clientY) * L.mmPx)).toFixed(6)];
}
export function frameClick(e) {
  // lifting: no joins (let go of Shift to join); drawing: the last point never catches the mouse,
  // so a 1 mm step is a 1 mm step at any zoom
  const i = e.shiftKey && frame.mode === 'draw' ? -1 : frameNear(e, 8, frame.mode === 'draw' ? frame.cur ?? -1 : -1);
  if (frame.mode === 'faces') {
    if (i < 0) return;
    frameSave();
    if (frame.faceCur.length >= 3 && i === frame.faceCur[0]) {
      frame.faces.push(frame.faceCur); frame.faceCur = [];
      status(`${frame.faces.length} face${frame.faces.length > 1 ? 's' : ''}. Fill more loops, or Make solid (B).`);
    } else if (!frame.faceCur.includes(i)) frame.faceCur.push(i);
  } else {
    let j = i;
    const q = j < 0 ? framePoint(e) : null;
    if (j < 0 && !q) return;
    frameSave();
    if (j < 0) { frame.verts.push(q); j = frame.verts.length - 1; }
    frame.lift = null;   // a held Shift lifts again from the new point
    const c = frame.cur;
    if (c != null && j !== c && !frame.edges.some(([a, b]) => (a === c && b === j) || (a === j && b === c))) frame.edges.push([c, j]);
    frame.cur = j;
  }
  frame.open = [];
  showFrame(null); renderPathFly();
}
// Moving frame points: a press on one (Pointer, or Draw) and a drag moves it on its own level in move
// steps; Shift during the drag lifts or lowers it (from where it is when Shift goes down, so it never
// jumps). Never off the plate's area or under it. One undo step a move. A press that does not move
// is a click: in Draw it joins the point, as before.
export let fgrab = null;   // { i, x0, y0, from, shift, ly, moved, ev }
export function frameGrab(e) {
  const t = drawing?.tool;
  if (!path3dOn || !(t === 'pointer' || (t === 'frame' && frame.mode === 'draw')) || !frame.verts.length) return false;
  const i = frameNear(e);
  if (i < 0) return false;
  fgrab = { i, x0: e.clientX, y0: e.clientY, from: [...frame.verts[i]], shift: e.shiftKey, ly: e.clientY, moved: false,
    ev: { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey } };
  viewer.renderer.domElement.style.cursor = 'grabbing';
  return true;
}
export function frameDrag(e) {
  const g = fgrab;
  if (!g) return;
  if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return;
  if (!g.moved) { g.moved = true; frameSave(); }
  if (e.shiftKey !== g.shift) { g.shift = e.shiftKey; g.from = [...frame.verts[g.i]]; g.ly = e.clientY; }
  const st = v => Math.round(v / moveStep) * moveStep, b = new Vector3(...g.from);
  let q;
  if (e.shiftKey) q = [b.x, b.y, b.z + st((g.ly - e.clientY) * viewer.pxAt(b))];
  else {
    const p = new Vector3();
    if (!viewer.ray(e).ray.intersectPlane(new Plane(new Vector3(0, 0, 1), -b.z), p)) return;
    q = [b.x + st(p.x - b.x), b.y + st(p.y - b.y), b.z];
  }
  q = [Math.max(-plate.w / 2, Math.min(plate.w / 2, q[0])), Math.max(-plate.d / 2, Math.min(plate.d / 2, q[1])), Math.max(0, q[2])].map(v => +v.toFixed(6));
  frame.verts[g.i] = q; frame.open = [];
  showFrame(null);
  status(`X ${q[0].toFixed(2)}   Y ${q[1].toFixed(2)}   Z ${q[2].toFixed(2)}   (moving a point; Shift: up and down)`);
}
export function frameDrop() {
  const g = fgrab;
  fgrab = null;
  viewer.renderer.domElement.style.cursor = '';
  if (!g) return;
  if (!g.moved) { if (drawing?.tool === 'frame') frameClick(g.ev); return; }
  renderPathFly();
  const part = frame.partId && doc.top(frame.partId);
  status(`Point moved.${part ? ` Make solid (B) updates ${part.name}.` : ''} U takes it back.`);
}
export function setFramePlate(on) {
  frame.plate = on;
  if (on) frame.lock = null;
  renderPathFly(); showFrame(null);
  status(on ? 'Drawing on the plate: every point at Z 0. G again lets go.' : 'Drawing in space again.');
}
/** Lock the plane through the last point (or the middle of the view), square to the view; again: unlock. */
export function toggleFrameLock() {
  if (frame.lock) { frame.lock = null; status('Plane unlocked: points follow the last point\'s level again (Shift: up and down).'); }
  else {
    // the upright grid as it stands: vertical, through the last point, at the gauge's whole-degree
    // heading. (Square to the view, camera tilt and all, it leaned back into the depth: points meant
    // to go up went up and away.)
    // Nothing recomputed: the lock is a copy of the grid last drawn, so locking cannot move it.
    frame.plate = false;   // (on the plate no grid is drawn: let go first, so the copy is the current one)
    frameGrid(null);
    const { o, u, deg } = shownGrid;
    frame.lock = { o: o.clone(), u: u.clone(), v: new Vector3(0, 0, 1), n: new Vector3(-u.y, u.x, 0), deg };
    status(`Plane locked: the upright grid at ${deg}° from X, through the last point. Points move on it, up and across. Space unlocks.`);
  }
  renderPathFly(); showFrame(null);
}
export function frameEnter() {
  if (frame.mode === 'draw') { frame.cur = null; status('Strand ended. ' + FRAME_HINT.draw); }
  else if (frame.faceCur.length >= 3) { frameSave(); frame.faces.push(frame.faceCur); frame.faceCur = []; }
  showFrame(null); renderPathFly();
}
/** Triangles (9 numbers each) filling the faces: each loop flattened on its own best plane. */
export function frameTris(faces) {
  const out = [];
  for (const f of faces) {
    const P = f.map(i => new Vector3(...frame.verts[i]));
    const n = new Vector3();   // Newell's normal: right for bent loops too
    for (let k = 0; k < P.length; k++) { const a = P[k], b = P[(k + 1) % P.length]; n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y); }
    if (n.lengthSq() < 1e-18) continue;
    n.normalize();
    const u = (Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0)).cross(n).normalize(), v = n.clone().cross(u);
    const { tris, extra } = triangulate([P.map(p => [p.dot(u), p.dot(v)])]);
    const pts = [...P];
    const o = n.clone().multiplyScalar(P[0].dot(n));
    for (const [x, y] of extra) pts.push(o.clone().addScaledVector(u, x).addScaledVector(v, y));
    for (const k of tris) out.push(pts[k].x, pts[k].y, pts[k].z);
  }
  return out;
}
export let shownGrid = null;   // the upright grid last drawn {o, u, deg}: what Lock plane copies
/** The upright grid's heading through b: square to the view across the plate, in whole degrees, 0 along X. */
export function gridHeading(b) {
  const n = viewer.camera.position.clone().sub(b);
  n.z = 0;
  if (n.lengthSq() < 1e-9) n.set(0, -1, 0);
  return ((Math.round((Math.atan2(n.x, -n.y) * 180) / Math.PI) % 360) + 360) % 360;
}
export function frameGrid(q) {
  if (!drawing || drawing.tool !== 'frame' || frame.plate) { viewer.setRefGrid(null); return; }
  const drop = q && Math.abs(q[2]) > 1e-6 ? new Vector3(...q) : null;
  // every raised point's stem to the plate, with a foot, so up reads as up and across as across
  const stems = frame.verts.filter(v => v[2] > 1e-6);
  // locked: the grid stays where the lock put it, so the plane points land on is the one on screen.
  // Free: it turns with the view in whole degrees, 0 square to the plate (running along X).
  const L = frame.lock;
  const b = L ? L.o : frame.cur != null ? new Vector3(...frame.verts[frame.cur]) : viewer.controls.target.clone();
  const deg = L ? L.deg : gridHeading(b);
  const a = (deg * Math.PI) / 180, u = new Vector3(Math.cos(a), Math.sin(a), 0);
  const o = new Vector3(b.x, b.y, 0);
  shownGrid = { o, u, deg };
  viewer.setRefGrid({ o, u, v: new Vector3(0, 0, 1), half: 100, v0: 0, v1: 150, step: 10, vPlate: 0, gauge: { r: 30, deg }, drop, stems });
  if (gridAngle) gridAngle.textContent = `${deg}°`;
}
/** The frame on screen, with the stretch a click would add, or the loop being picked. With gone
 *  (from frameGone), what a Delete click would take is left out, so it vanishes under the pointer. */
export function showFrame(e, gone = null) {
  if (!path3dOn) { viewer.setFrame({}); viewer.setRefGrid(null); return; }   // 3D path off: the frame out of sight
  const V = frame.verts;
  const segs = frame.edges.filter((_, k) => !gone?.edges.has(k)).flatMap(([a, b]) => [...V[a], ...V[b]]);
  let q = null;
  if (e && frame.mode === 'draw') {
    const i = e.shiftKey ? -1 : frameNear(e, 8, frame.cur ?? -1);
    q = i >= 0 ? V[i] : framePoint(e);
    if (q && frame.cur != null) segs.push(...V[frame.cur], ...q);
    if (q) status(`X ${q[0].toFixed(2)}   Y ${q[1].toFixed(2)}   Z ${q[2].toFixed(2)}${i >= 0 ? '   (joins this point)' : ''}`);
  }
  frameGrid(q);
  for (let k = 1; k < frame.faceCur.length; k++) segs.push(...V[frame.faceCur[k - 1]], ...V[frame.faceCur[k]]);
  // stems: every raised point, and the one a click would make, down to the plate
  const keep = V.filter((_, i) => !gone?.verts.has(i));
  const stems = [...keep, ...(q ? [q] : [])].filter(v => v[2] > 1e-6);
  viewer.setFrame({ segs, pts: keep.flat(), faces: frameTris(frame.faces.filter((_, k) => !gone?.faces.has(k))), open: frame.open.flatMap(([a, b]) => [...V[a], ...V[b]]), stems });
}
export function buildFrame() {
  if (!frame.faces.length) { status('Make solid: fill some faces first (Faces, F: click a loop\'s corners).'); return; }
  // a closed body: every edge of the faces shared by exactly two of them
  const use = new Map();
  for (const f of frame.faces) for (let k = 0; k < f.length; k++) {
    const a = f[k], b = f[(k + 1) % f.length], key = a < b ? `${a},${b}` : `${b},${a}`;
    use.set(key, (use.get(key) || 0) + 1);
  }
  const open = [...use].filter(([, c]) => c !== 2).map(([key]) => key.split(',').map(Number));
  if (open.length) {
    frame.open = open; showFrame(null);
    status(`Not closed: ${open.length} edge${open.length > 1 ? 's are' : ' is'} on ${open.length > 1 ? 'one face each' : 'one face'} (marked in yellow). Fill the faces that close ${open.length > 1 ? 'them' : 'it'}.`, true);
    return;
  }
  const r = repair(Float32Array.from(frameTris(frame.faces)));
  const rep = report(r.tris);
  if (!rep.watertight) { status(`The faces do not make a closed solid: ${describe(rep)}.`, true); return; }
  // the part's middle in X and Y, its floor at its lowest point
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity;
  const t = r.tris;
  for (let i = 0; i < t.length; i += 3) { x0 = Math.min(x0, t[i]); x1 = Math.max(x1, t[i]); y0 = Math.min(y0, t[i + 1]); y1 = Math.max(y1, t[i + 1]); z0 = Math.min(z0, t[i + 2]); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, local = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 3) { local[i] = t[i] - cx; local[i + 1] = t[i + 1] - cy; local[i + 2] = t[i + 2] - z0; }
  // the part keeps its frame (in its own frame, from its placement), so it can be edited and grown
  // later; the frame stays here too, and Make solid again updates the same part
  const xform = { pos: [cx, cy, z0].map(v => +v.toFixed(6)), rot: [0, 0, 0], scale: [1, 1, 1] };
  const kept = { verts: frame.verts.map(([x, y, z]) => [+(x - xform.pos[0]).toFixed(6), +(y - xform.pos[1]).toFixed(6), +(z - xform.pos[2]).toFixed(6)]), edges: frame.edges, faces: frame.faces };
  const blob = doc.addBlob(local), nf = frame.faces.length, again = frame.partId && doc.top(frame.partId);
  let id = frame.partId;
  if (again) doc.update([id], `Make solid again: ${again.name}`, q => { q.blob = blob; q.xform = xform; q.frame = kept; });   // its steps run on the new shape
  else id = doc.add({ kind: 'mesh', blob, name: doc.nameFor('frame'), xform, frame: kept }, 'Make solid from the 3D frame');
  frame.partId = id; frame.open = [];
  showFrame(null); renderPathFly();
  setSel([id]);
  status(`${again ? 'Updated' : 'Made'} ${doc.top(id).name} from ${nf} faces: ${(rep.volume / 1000).toFixed(2)} cm3. Keep adding; Make solid again updates it, Clear frame starts a new one.`);
}
/** The one selected part, if it was made from a 3D frame and is not the frame being edited now. */
export function frameToEdit() {
  const p = path3dOn && sel.length === 1 ? doc.top(sel[0]) : null;
  return p?.frame && frame.partId !== p.id ? p : null;
}
/** A part made from a 3D frame: its frame back in Path, where the part is now, to carry on. */
export function editFrame(p) {
  if (!p?.frame || !path3dOn) return;
  const M = matrix(p.xform);
  if (!drawing) startPath();
  frameSave();   // U brings back the frame that was in hand
  Object.assign(frame, {
    verts: p.frame.verts.map(v => { const w = new Vector3(...v).applyMatrix4(M); return [w.x, w.y, w.z].map(t => +t.toFixed(6)); }),
    edges: p.frame.edges.map(e => [...e]), faces: p.frame.faces.map(f => [...f]),
    cur: null, faceCur: [], open: [], mode: 'draw', partId: p.id,
  });
  if (drawing.tool !== 'frame') setPathTool('frame');   // (3 again would switch it off)
  else { showFrame(null); renderPathFly(); }
  status(`Editing ${p.name}'s frame: add to it, then Make solid (B) updates ${p.name}.`);
}
export function setFrameMode(m) {
  frame.mode = m; frame.faceCur = []; frame.cur = null;
  renderPathFly(); showFrame(null);
  status('3D frame: ' + FRAME_HINT[m]);
}
