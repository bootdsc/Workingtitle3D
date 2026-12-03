// Text wrapped onto a part: pick, drag to move, emboss or deboss, done or cancel.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import { Vector3 } from 'three';
import { shapeKey, IDENT, matrix } from '../doc.js';
import { describe, volume as meshVolume, report } from '../meshcheck.js';
import { Surface, chart, deform, subdivide, gridSolid } from '../wrap.js';
import { textRings } from '../text.js';
import { doc, setSel } from './docsync.js';
import { localBounds } from './geom.js';
import { renderInspector } from './inspector.js';
import { drawing, stopPath } from './path.js';
import { pool, shortErr } from './pool.js';
import { status } from './shell.js';
import { meshes, ready } from './state.js';
import { viewer } from './viewtools.js';
const { h, button } = ui;


// ---- text onto a part -------------------------------------------------------------------------
// The text is made flat (and edge shaped) first. Wrap bends that onto another part's surface
// where it is clicked; a press and drag on that part moves it and it re-forms as it goes. Done
// keeps it as a mesh part; a deboss is grouped with the part so it cuts. The flat text and the
// wrap settings stay on the part (flat, wrap), so Flat again brings the text back.
export let wrapPick = null;   // the text part waiting for the click that says where it goes
export let wrap = null;       // { id, target, surf, flat, ext, g, h, anchor, n, up, rot, spiral, mode, tris }
export let wrapFrame = 0;
export function startWrapPick(id) {
  if (drawing) stopPath();
  cancelWrap();
  wrapPick = id;
  viewer.pickingFace = true;
  status('Click the part the text goes on, where its middle goes.');
}
export function startWrap(id, hit) {
  const p = doc.top(id), m = meshes.get(id);
  if (!hit?.id || hit.id === id) { status('Click another part: the text goes on its surface.'); return; }
  const tp = doc.top(hit.id), tm = meshes.get(hit.id);
  if (!p || !m || !tp || !tm) { status('Still building: try again when the stripes go.'); return; }
  // the part's surface in the world (a mirrored part's triangles turned back outward)
  const M = matrix(tp.view || tp.xform), t = tm.tris, wt = new Float32Array(t.length), v = new Vector3();
  const flip = M.determinant() < 0;
  for (let i = 0; i < t.length; i += 9) for (let k = 0; k < 3; k++) {
    const src = i + (flip && k ? (3 - k) * 3 : k * 3);
    v.set(t[src], t[src + 1], t[src + 2]).applyMatrix4(M);
    wt[i + k * 3] = v.x; wt[i + k * 3 + 1] = v.y; wt[i + k * 3 + 2] = v.z;
  }
  wrap = { id, target: hit.id, surf: new Surface(wt), slant: false, job: 0, ...flatForWrap(p, p.params, m),
    anchor: hit.point.clone(), n: hit.normal.clone(), up: null, rot: 0, spiral: 0, smooth: 0.5, mode: p.hole ? 'deboss' : 'emboss', tris: null };
  wrap.up = wrapUp(wrap.n, null);
  viewer.peek(id, false);
  viewer.drawTool = wrapTool;
  reform();
  renderInspector();
  status(`Text on ${tp.name}: press and drag on it to move the text. Done keeps it.`);
}
/** The flat text at its real size, round its middle, its foot at 0: {base, flat, ext, h, g, scale}.
 *  Plain text is made here from params (so a slider re-forms it at once) with its faces on a
 *  square grid (they shade evenly once bent); edge-shaped text is the part's mesh, split. */
export function flatForWrap(p, params, m = meshes.get(p.id)) {
  const scale = (p.view || p.xform).scale.map(Math.abs), g = Math.max(0.25, Math.min(1, (params?.size || 10) / 12));   // grid, mm
  let f, s = scale, split = true;
  if (p.kind === 'text' && !p.ops?.length) {
    const { rings } = textRings(params);
    f = gridSolid(rings.map(r => r.map(([x, y]) => [x * s[0], y * s[1]])), params.h * s[2], g);
    s = [1, 1, 1]; split = false;
  } else f = m.tris;
  const lb = localBounds(f), cx = (lb.lo[0] + lb.hi[0]) / 2, cy = (lb.lo[1] + lb.hi[1]) / 2, flat = new Float32Array(f.length);
  for (let i = 0; i < f.length; i += 3) { flat[i] = (f[i] - cx) * s[0]; flat[i + 1] = (f[i + 1] - cy) * s[1]; flat[i + 2] = (f[i + 2] - lb.lo[2]) * s[2]; }
  const base = split ? subdivide(flat, g) : flat;
  return { base, flat: base, scale, g, h: (lb.hi[2] - lb.lo[2]) * s[2],
    ext: { x0: (lb.lo[0] - cx) * s[0], x1: (lb.hi[0] - cx) * s[0], y0: (lb.lo[1] - cy) * s[1], y1: (lb.hi[1] - cy) * s[1] } };
}
/** The wrapped text again from these letter settings (a slider being dragged, or a change kept). */
export function rewrap(params) {
  const p = wrap && doc.top(wrap.id);
  if (!p || p.kind !== 'text') return;
  try { if (!textRings(params).rings.length) return; } catch { return; }
  Object.assign(wrap, flatForWrap(p, params));
  if (wrap.slant) refreshFlat(true);
  reformSoon();
}
/** The text's up: on a side, up the surface; on a top or bottom, as it was, else up on screen. */
export function wrapUp(n, prev) {
  if (Math.abs(n.z) < 0.9) return new Vector3(0, 0, 1).addScaledVector(n, -n.z).normalize();
  const u = (prev || viewer.planeAxes(n).v).clone();
  u.addScaledVector(n, -u.dot(n));
  return u.lengthSq() > 1e-9 ? u.normalize() : viewer.planeAxes(n).v;
}
export function reform() {
  if (!wrap) return;
  // tops round an inside corner at about 1.5 letter heights (they would cross themselves)
  const c = chart(wrap.surf, wrap.anchor, wrap.n, wrap.up, wrap.ext, wrap.g, wrap.rot, wrap.spiral, wrap.smooth, 1.5 * wrap.h);
  wrap.tris = deform(wrap.flat, c, wrap.h, wrap.mode);
  viewer.setPreview(wrap.tris, wrap.mode === 'deboss');
}
export const reformSoon = () => { if (!wrapFrame) wrapFrame = requestAnimationFrame(() => { wrapFrame = 0; reform(); }); };
/** Which way is down across the letters at the anchor: [along the line, up the letters]. */
export function wrapDown() {
  const n = wrap.n.clone().normalize(), u0 = wrap.up.clone().addScaledVector(n, -wrap.up.dot(n)).normalize();
  const a = (wrap.rot * Math.PI) / 180, up = u0.clone().multiplyScalar(Math.cos(a)).add(n.clone().cross(u0).multiplyScalar(Math.sin(a)));
  const right = up.clone().cross(n).normalize();
  return [-right.z, -up.z];
}
/** The flat letters again, with their undersides slanted for the way down here when asked
 *  (made by the reader worker; the last ask wins). */
export let slantWait = 0;
export function refreshFlat(soon = false) {
  if (!wrap) return;
  clearTimeout(slantWait);
  if (soon) { slantWait = setTimeout(() => refreshFlat(), 250); return; }
  const w = wrap, p = doc.top(w.id), u = wrapDown();
  if (!w.slant || !p?.params || Math.hypot(u[0], u[1]) < 0.3) {   // on a top or a bottom nothing overhangs
    if (w.flat !== w.base) { w.flat = w.base; reformSoon(); }
    if (w.slant) status('Nothing overhangs here: the letters face up or down.');
    return;
  }
  const job = ++w.job;
  status('Slanting the overhangs...');
  pool.call('io', { type: 'mesh', part: { id: 'slant', kind: p.kind, params: { ...p.params, slant: { u, deboss: w.mode === 'deboss' } }, xform: IDENT(), ops: p.ops || [], hole: false } }).then(r => {
    if (wrap !== w || w.job !== job) return;
    const t = r.tris, lb = localBounds(t), s = w.scale, cx = (lb.lo[0] + lb.hi[0]) / 2, cy = (lb.lo[1] + lb.hi[1]) / 2, f = new Float32Array(t.length);
    for (let i = 0; i < t.length; i += 3) { f[i] = (t[i] - cx) * s[0]; f[i + 1] = (t[i + 1] - cy) * s[1]; f[i + 2] = (t[i + 2] - lb.lo[2]) * s[2]; }
    w.flat = subdivide(f, w.g);
    reformSoon();
    status('Overhangs slanted to 45 deg.');
  }).catch(err => { if (wrap === w) status(shortErr(err.message), true); });
}
export function moveWrap(hit) {
  wrap.anchor = hit.point.clone();
  wrap.n = hit.normal.clone();
  wrap.up = wrapUp(wrap.n, wrap.up);
  reformSoon();
}
export const wrapTool = {
  // a press off the part does nothing (it would drop the selection and the panel with it)
  grab: e => { if (!wrap) return false; const hit = viewer.placeHit(e); if (hit?.id === wrap.target) moveWrap(hit); return true; },
  drag: e => { const hit = viewer.placeHit(e); if (wrap && hit?.id === wrap.target) moveWrap(hit); },
  drop: () => { if (wrap?.slant) refreshFlat(); },
};
export function cancelWrap() {
  if (wrapPick) { wrapPick = null; viewer.pickingFace = false; }
  if (!wrap) return;
  cancelAnimationFrame(wrapFrame); wrapFrame = 0;
  viewer.setPreview(null);
  viewer.peek(wrap.id, true);
  if (viewer.drawTool === wrapTool) viewer.drawTool = null;
  wrap = null;
  renderInspector();
}
export function finishWrap() {
  if (!wrap?.tris) return;
  const w = wrap, p = doc.top(w.id), tp = doc.top(w.target);
  if (!p || !tp) { cancelWrap(); return; }
  // its own frame: middle in X and Y, floor at its lowest point, placed back where it is
  const t = w.tris, b = localBounds(t), c = [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, b.lo[2]], local = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 3) { local[i] = t[i] - c[0]; local[i + 1] = t[i + 1] - c[1]; local[i + 2] = t[i + 2] - c[2]; }
  const rep = report(local);
  const blob = doc.addBlob(local);
  const flat = { kind: p.kind, params: p.params, ops: p.ops, xform: p.xform, hole: !!p.hole };
  const how = { target: w.target, anchor: w.anchor.toArray(), n: w.n.toArray(), up: w.up.toArray(), rot: w.rot, spiral: w.spiral, smooth: w.smooth, slant: w.slant, mode: w.mode };
  const xform = { pos: c.map(v => +v.toFixed(6)), rot: [0, 0, 0], scale: [1, 1, 1] };
  cancelWrap();
  doc.update([w.id], `Wrap ${p.name} onto ${tp.name}`, q => {
    q.kind = 'mesh'; q.blob = blob; delete q.params; q.ops = []; q.xform = xform; q.hole = w.mode === 'deboss'; q.flat = flat; q.wrap = how;
  });
  ready.set(shapeKey(doc.top(w.id)), { tris: local, volume: Math.abs(meshVolume(local)) });
  // locked to the part: the two grouped, so they move as one and a cut cuts; the lock in the
  // group's options lets the text go again
  const gid = doc.group([w.target, w.id]);
  if (gid) setSel([gid]);
  status(`${p.name} ${w.mode === 'deboss' ? 'cut into' : 'locked onto'} ${tp.name}.${rep.watertight ? '' : ` Not closed: ${describe(rep)}.`}`, !rep.watertight);
}
export const LOCK_SVG = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="5.5" width="8" height="5.5" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 5.5V3.8a2 2 0 0 1 4 0v1.7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
/** A group holding wrapped text: a lock row; Unlock takes the group apart, the text free to move. */
export function textLockRow(p) {
  const t = p.children?.find(c => c.wrap);
  if (!t) return null;
  const other = p.children.find(c => c !== t);
  const b = button('Unlock', () => { if (p.locked) { status(`${p.name} is locked (Ctrl+L).`); return; } doc.ungroup(p.id); setSel([t.id]); status(`${t.name} unlocked: it moves on its own; Done on a new wrap locks it again.`); },
    { small: true, title: 'Take the text off the part, free to move' });
  const icon = h('span', { class: 'lockicon' });
  icon.innerHTML = LOCK_SVG;
  return h('div', { class: 'row lockrow' }, icon, h('span', { class: 'grow' }, `${t.name} locked to ${other?.name || 'the part'}`), b);
}
/** A wrapped text part back to its flat text, where it was before the wrap. */
export function flatAgain(id) {
  const p = doc.top(id);
  if (!p?.flat) return;
  doc.update([id], `${p.name}: flat text again`, q => {
    const f = q.flat;
    q.kind = f.kind; q.params = f.params; q.ops = f.ops; q.xform = f.xform; q.hole = f.hole;
    delete q.blob; delete q.flat; delete q.wrap;
  });
}
export function set_wrapPick(v) { wrapPick = v; }
