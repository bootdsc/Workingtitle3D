// Size handles and turn rings in the view, for one part or several.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import { Vector3, Box3, Quaternion, Euler } from 'three';
import { matrix } from '../doc.js';
import { doc, sel, showMeshes } from './docsync.js';
import { localBounds, rotated, worldBox } from './geom.js';
import { past, renderInspector } from './inspector.js';
import { moveStep, status } from './shell.js';
import { holdView, meshes } from './state.js';
import { sceneStep, step } from './steps.js';
import { ringsHeld, rotateOn, setRingsWhy, view, viewer } from './viewtools.js';
const { h, mm } = ui;

/** Handles on the one selected part, or on the box around several (none locked, no step or
 *  history view under way). */
export function showHandles() {
  const why = handlesWhy();
  if (!why && sel.length === 1) viewer.setHandles(sel[0]);
  else if (!why) viewer.setHandleBox([...sel]);
  else viewer.setHandles(null);
  setRingsWhy(sel.length ? why : '');   // with nothing selected the switch still sets the mode for the next part
}
/** Why the handles and rings cannot show now, in words; '' when they can. */
export function handlesWhy() {
  if (!sel.length) return 'Select a part first.';
  if (step || sceneStep) return `Rotation is off while the ${(step || sceneStep).tool?.title || 'step'} card is open: Apply or Cancel it first.`;
  if (past) return 'Rotation is off while History shows an earlier form: let go of the slider or press Esc.';
  if (sel.some(id => !doc.top(id))) return 'Still building.';
  if (sel.some(id => doc.top(id).locked)) return 'Rotation is off on a locked part: Ctrl+L unlocks it.';
  return '';
}

// ---- handles: size, lift, turn -----------------------------------------------------------------
// Size: the opposite side stays where it is and the new size snaps to the move step; Shift
// sizes every axis together. A side handle pulls that side only, round shapes too (a circle
// pulled one way goes oval, by its scale); a shape's own sizes change where they can (a box
// keeps scale 1, a cylinder pulled up keeps its height), otherwise its scale. Lift: Z in move
// steps. Turn: about the part's middle, 15 degree steps (Shift: 1). The panel follows live; one
// undo step on release.
export const ROUND = { cylinder: 1, tube: 1, cone: 1, torus: 1, sphere: 1 };
export let hdrag = null;

// Several parts selected: the handles sit on the box around them all and work on them as if
// grouped, without grouping. Size: the box stretches from its far side (Shift: all ways), each
// part sized along its own axis nearest the pulled one and moved so it keeps its place in the
// box. Lift: all up together. Turn: all about the box's middle. One undo step on release.
/** The world box of a part's own box corners, as placed by xform (as the view's box is). */
export function cornerBox(lb, xform) {
  const M = matrix(xform), b = new Box3();
  for (const x of [lb.lo[0], lb.hi[0]]) for (const y of [lb.lo[1], lb.hi[1]]) for (const z of [lb.lo[2], lb.hi[2]]) b.expandByPoint(new Vector3(x, y, z).applyMatrix4(M));
  return b;
}
export function multiHandle(phase, h, e) {
  if (phase === 'start') {
    const ps = sel.map(id => doc.top(id));
    if (step || past || ps.some(p => !p || p.locked || !meshes.get(p.id))) { hdrag = null; return; }
    const lbs = new Map(ps.map(p => [p.id, localBounds(meshes.get(p.id).tris)]));
    const box = new Box3();
    for (const p of ps) { const wb = worldBox(p, p.xform); if (wb) box.union(wb); }
    hdrag = { multi: true, ps: ps.map(p => structuredClone(p)), lbs, box, next: null };
    return;
  }
  if (!hdrag?.multi) return;
  if (phase === 'move') {
    const r = multiResult(hdrag, h, e);
    hdrag.next = r;
    for (const [id, x] of r.out) viewer.setXform(id, x.view);
    status(r.text);
    return;
  }
  const d = hdrag; hdrag = null;
  if (!ringsHeld) viewer.setRings(rotateOn);
  multiCommit(d.next);
}
export function multiCommit(r) {
  if (!r || r.same) { showMeshes(); renderInspector(); return; }
  for (const [id, x] of r.out) holdView.set(id, x.view);
  doc.update([...r.out.keys()], r.label, q => { const x = r.out.get(q.id); q.params = x.part.params; q.xform = x.part.xform; });
}
/** A typed size for several parts: the same stretch as a handle, from the middle and the bottom. */
export function multiSize(axis, size, keep = false) {
  multiHandle('start');
  const d = hdrag;
  hdrag = null;
  if (d) multiCommit(multiResult(d, { kind: "size", axis, side: 0, exact: true, size }, { shiftKey: keep }));
}
export function multiResult(d, h, e) {
  const { box: B, ps, lbs } = d, out = new Map(), n = ps.length;
  const lo = B.min.toArray(), hi = B.max.toArray(), mid = B.getCenter(new Vector3());
  const move = (x, dv) => { for (const xf of [x.part.xform, x.view]) xf.pos = xf.pos.map((v, j) => +(v + dv[j]).toFixed(6)); };
  if (h.kind === 'lift') {
    const dz = +(Math.round(h.delta / moveStep) * moveStep).toFixed(6);
    for (const p of ps) { const part = structuredClone(p); part.xform.pos[2] = +(part.xform.pos[2] + dz).toFixed(6); out.set(p.id, { part, view: part.xform }); }
    return { out, same: !dz, label: `Lift ${n} parts ${mm(dz)} mm`, text: `Lift ${mm(dz)} mm (${n} parts)` };
  }
  if (h.kind === 'rot') {
    const st = e.shiftKey ? 1 : 15, deg = Math.round(h.deg / st) * st;   // (as handleResult rounds it)
    const onPlate = Math.abs(lo[2]) < 0.01;
    let newMinZ = Infinity;
    for (const p of ps) {
      const lb = lbs.get(p.id);
      const q0 = new Quaternion().setFromEuler(new Euler(...p.xform.rot.map(v => (v * Math.PI) / 180), 'XYZ'));
      const qa = new Quaternion().setFromAxisAngle(new Vector3().setComponent(h.axis, 1), (deg * Math.PI) / 180);
      const eu = new Euler().setFromQuaternion(qa.clone().multiply(q0), 'XYZ');
      const rot = [eu.x, eu.y, eu.z].map(v => { const g = +((v * 180) / Math.PI).toFixed(4); return Object.is(g, -0) ? 0 : g; });
      const part = structuredClone(p);
      part.xform = rotated(p, rot, { keepZ: true });
      // each part turns about its own true world center, then swings about the box's center
      const wb0 = worldBox(p, p.xform);
      const c = wb0 ? wb0.getCenter(new Vector3()) : new Vector3((lb.lo[0] + lb.hi[0]) / 2, (lb.lo[1] + lb.hi[1]) / 2, (lb.lo[2] + lb.hi[2]) / 2).applyMatrix4(matrix(p.xform));
      const to = c.clone().sub(mid).applyQuaternion(qa).add(mid);
      const x = { part, view: structuredClone(part.xform) };
      move(x, to.sub(c).toArray());
      const wb1 = worldBox(p, x.view);
      if (wb1) newMinZ = Math.min(newMinZ, wb1.min.z);
      out.set(p.id, x);
    }
    const shiftZ = (onPlate || (lo[2] >= -0.01 && newMinZ < 0)) && Number.isFinite(newMinZ) ? -newMinZ : 0;
    if (shiftZ) for (const x of out.values()) move(x, [0, 0, shiftZ]);
    return { out, same: !deg, label: `Turn ${n} parts ${deg} deg about ${'XYZ'[h.axis]}`, text: `Turn ${deg} deg about ${'XYZ'[h.axis]} (${n} parts)${e.shiftKey ? '' : '  (Shift: 1 deg steps)'}` };
  }
  // size: the box's new size on the pulled axis, in move steps; the point that stays: the far side
  // on that axis, the middle across, the bottom in Z (as for one part)
  const i = h.axis, size0 = hi[i] - lo[i];
  // pulled back through past the side that stays: they all mirror on that axis (as one part does)
  const raw = h.exact ? h.size : size0 + h.delta, flip = !h.exact && h.side && raw < 0;
  const size = h.exact ? h.size : Math.max(moveStep, Math.round(Math.abs(raw) / moveStep) * moveStep);
  const k = size / size0, f = e.shiftKey ? [k, k, k] : [0, 1, 2].map(j => (j === i ? k : 1));
  if (flip) f[i] = -f[i];
  const a = [0, 1, 2].map(j => (j === i && h.side ? (h.side > 0 ? lo[j] : hi[j]) : j < 2 ? mid.getComponent(j) : lo[2]));
  for (const p of ps) {
    const lb = lbs.get(p.id), s = p.xform.scale;
    // the part's own axis that lies nearest the pulled one
    const R = matrix({ pos: [0, 0, 0], rot: p.xform.rot, scale: [1, 1, 1] }).elements;
    const jl = [0, 1, 2].reduce((best, j) => (Math.abs(R[j * 4 + i]) > Math.abs(R[best * 4 + i]) ? j : best), 0);
    const own = (lb.hi[jl] - lb.lo[jl]) * Math.abs(s[jl]);
    const x = handleResult({ p, lb }, { kind: 'size', axis: jl, side: 0, exact: true, size: own * k }, e);
    if (flip) for (const xf of [x.part.xform, x.view]) xf.scale = xf.scale.map((v, j) => (j === jl ? -v : v));   // mirrored, as M does
    // keep its place in the box: its middle across and its bottom in Z scaled from the point that
    // stays (mirrored in Z, its old top becomes its bottom)
    const b0 = cornerBox(lb, p.xform), b1 = cornerBox(lb, x.view);
    const at0 = [(b0.min.x + b0.max.x) / 2, (b0.min.y + b0.max.y) / 2, f[2] < 0 ? b0.max.z : b0.min.z], at1 = [(b1.min.x + b1.max.x) / 2, (b1.min.y + b1.max.y) / 2, b1.min.z];
    move(x, [0, 1, 2].map(j => a[j] + (at0[j] - a[j]) * f[j] - at1[j]));
    out.set(p.id, x);
  }
  const names = ['Width', 'Depth', 'Height'];
  return { out, same: !flip && Math.abs(k - 1) < 1e-9, label: `Size ${n} parts: ${e.shiftKey ? 'all' : names[i].toLowerCase()} ${mm(size)} mm${flip ? ', mirrored' : ''}`,
    text: `${names[i]} ${mm(size)} mm (${n} parts)${flip ? ' (mirrored)' : ''}${e.shiftKey ? ' (all sides together)' : '  (Shift: all sides together)'}` };
}

export function handleResult(d, h, e) {
  const p = d.p, { lo, hi } = d.lb, x0 = p.xform, s = x0.scale;
  const part = structuredClone(p);
  const R = matrix({ pos: [0, 0, 0], rot: x0.rot, scale: [1, 1, 1] });
  if (h.kind === 'lift') {
    const dz = +(Math.round(h.delta / moveStep) * moveStep).toFixed(6);
    part.xform.pos = [x0.pos[0], x0.pos[1], +(x0.pos[2] + dz).toFixed(6)];
    return { part, view: part.xform, same: !dz, label: `Lift ${p.name} ${mm(dz)} mm`, text: `Lift ${mm(dz)} mm` };
  }
  if (h.kind === 'rot') {
    const st = e.shiftKey ? 1 : 15, deg = Math.round(h.deg / st) * st;
    const q0 = new Quaternion().setFromEuler(new Euler(...x0.rot.map(v => (v * Math.PI) / 180), 'XYZ'));
    const qa = new Quaternion().setFromAxisAngle(new Vector3().setComponent(h.axis, 1), (deg * Math.PI) / 180);
    const eu = new Euler().setFromQuaternion(qa.multiply(q0), 'XYZ');
    const rot = [eu.x, eu.y, eu.z].map(v => { const g = +((v * 180) / Math.PI).toFixed(4); return Object.is(g, -0) ? 0 : g; });
    part.xform = rotated(p, rot);
    return { part, view: part.xform, same: !deg, label: `Turn ${p.name} ${deg} deg about ${'XYZ'[h.axis]}`,
      text: `Turn ${deg} deg about ${'XYZ'[h.axis]}${e.shiftKey ? '' : '  (Shift: 1 deg steps)'}` };
  }
  // size
  // a typed size (exact) is kept as typed; a drag snaps to the move step
  const i = h.axis, size0 = (hi[i] - lo[i]) * Math.abs(s[i]);
  // a handle pulled back through the part past the side that stays: the part mirrors on that axis
  // (as M does) and keeps stretching out the other way
  const raw = h.exact ? h.size : size0 + h.delta, flip = !h.exact && h.side && raw < 0;
  const size = h.exact ? h.size : Math.max(moveStep, Math.round(Math.abs(raw) / moveStep) * moveStep);
  const k = size / size0, f = [1, 1, 1];
  if (e.shiftKey) f.fill(k);
  else {
    f[i] = k;
    if (p.kind === 'fillet' && i !== 1) f[0] = f[2] = k;   // its corner stays square
  }
  if (flip) f[i] = -f[i];
  // the point that must not move: the far side on this axis, the middle across, the bottom in Z
  // (a typed size, side 0, keeps the middle and the bottom, as the Position fields read)
  const a = [0, 1, 2].map(j => j === i && h.side ? (h.side > 0 ? lo[j] : hi[j]) : j < 2 ? (lo[j] + hi[j]) / 2 : lo[2]);
  const shift = new Vector3(...a.map((v, j) => s[j] * (f[j] - 1) * v)).applyMatrix4(R);
  const view = { ...x0, pos: [x0.pos[0] - shift.x, x0.pos[1] - shift.y, x0.pos[2] - shift.z].map(v => +v.toFixed(6)), scale: s.map((v, j) => v * f[j]) };
  part.xform = { ...view, scale: [...s] };
  // a shape's own sizes take the size; a mirror (pulled through) stays in its scale, as M does
  const P = part.params, mul = (key, j) => { if (P[key] != null) P[key] = +(P[key] * Math.abs(f[j])).toFixed(6); };
  const kind = p.kind;
  // a round shape pulled out of round (across one way, or a sphere any one way) takes it in its scale
  const af = f.map(Math.abs);
  const oval = ROUND[kind] && (af[0] !== af[1] || ((kind === 'sphere' || kind === 'torus') && af[0] !== af[2]));
  if (flip) part.xform.scale[i] = -part.xform.scale[i];
  if (oval) part.xform.scale = view.scale.map(v => +v.toFixed(6));
  else if (kind === 'box' || kind === 'wedge') { mul('x', 0); mul('y', 1); mul('z', 2); }
  else if (kind === 'path') {
    // the line keeps its width: the points spread so the outside comes to the size asked
    const w = P.width, fp = [0, 1].map(j => { const ext = (hi[j] - lo[j]) * Math.abs(s[j]); return af[j] === 1 || ext - w < 1e-9 ? af[j] : (af[j] * ext - w) / (ext - w); });
    P.pts = P.pts.map(([x, y]) => [+(x * fp[0]).toFixed(6), +(y * fp[1]).toFixed(6)]);
    mul('h', 2);
  }
  else if (kind === 'text') {
    // the letters keep their line width: the centre lines stretch so the outside comes to the size asked
    const w = P.width, fp = [0, 1].map(j => { const ext = (hi[j] - lo[j]) * Math.abs(s[j]); return af[j] === 1 || ext - w < 1e-9 ? af[j] : (af[j] * ext - w) / (ext - w); });
    P.sx = +(P.sx * fp[0]).toFixed(4); P.sy = +(P.sy * fp[1]).toFixed(4);
    mul('h', 2);
  }
  else if (kind === 'cylinder' || kind === 'tube') { mul('d', 0); mul('h', 2); if (e.shiftKey) mul('wall', 0); }
  else if (kind === 'cone') { mul('d1', 0); mul('d2', 0); mul('h', 2); }
  else if (kind === 'sphere') mul('d', 0);
  else if (kind === 'fillet') { mul('r', 0); mul('length', 1); }
  else if (kind === 'torus' && e.shiftKey) { mul('d', 0); mul('tube', 0); }
  else part.xform.scale = view.scale.map(v => +v.toFixed(6));   // meshes, groups, a torus pulled out of round
  const names = ['Width', 'Depth', 'Height'];
  return { part, view, same: !flip && Math.abs(k - 1) < 1e-9, label: `Size ${p.name}: ${e.shiftKey ? 'all' : names[i].toLowerCase()} ${mm(size)} mm${flip ? ', mirrored' : ''}`,
    text: `${names[i]} ${mm(size)} mm${flip ? ' (mirrored)' : ''}${e.shiftKey ? ' (all sides together)' : '  (Shift: all sides together)'}` };
}

export function start1() {
viewer.onHandle = (phase, h, e) => {
  if (sel.length > 1) { multiHandle(phase, h, e); return phase === 'start' ? !!hdrag : undefined; }
  if (phase === 'start') {
    const p = doc.top(sel[0]), m = p && meshes.get(p.id);
    if (!p || !m || p.locked || step || past) return false;
    hdrag = { p: structuredClone(p), lb: localBounds(m.tris), next: null };
    return true;
  }
  if (!hdrag) return;
  if (phase === 'move') {
    const r = handleResult(hdrag, h, e);
    hdrag.next = r;
    viewer.setXform(r.part.id, r.view);
    renderInspector({ ...r.part, view: r.view });
    status(r.text);
    return;
  }
  const d = hdrag; hdrag = null;
  if (!ringsHeld) viewer.setRings(rotateOn);   // R let go during the turn
  const r = d.next;
  if (!r || r.same) { showMeshes(); renderInspector(); return; }
  holdView.set(d.p.id, r.view);
  doc.update([d.p.id], r.label, q => { q.params = r.part.params; q.xform = r.part.xform; });
};
}
