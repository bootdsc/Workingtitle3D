// Parts: adding and placing shapes, the parts list, picking and dragging, edit commands, clipboard.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import { Vector3, Quaternion, Euler, Matrix3, Matrix4 } from 'three';
import { shapeKey, IDENT, matrix, xformOf } from '../doc.js';
import { plate } from './commands.js';
import { smoothRegion } from '../meshcheck.js';
import { doc, sel, setSel, showMeshes } from './docsync.js';
import { home } from './files.js';
import { cornerFix, faceRegion, localBounds, mirrored, onLattice, rotated, snapped, worldBox } from './geom.js';
import { drawing, stopPath } from './path.js';
import { pool } from './pool.js';
import { curTab, inspector, moveStep, openPartList, partFly, partFlyOpen, partList, partOpts, partPanelList, partsHead, placeFlyout, shapeOpts, status } from './shell.js';
import { COLORS, DEFAULT_COLOR, OLD_GRAY, SHAPES, lastDup, meshes, ready, set_lastDup } from './state.js';
import { cancelStep, pickSceneFace, pickStepFace, pickWall, sceneStep, step } from './steps.js';
import { measureClick, measureOn, setMeasure, snapBar, viewer } from './viewtools.js';
import { set_wrapPick, startWrap, wrapPick } from './wrap.js';
const { h, button, seg, mm } = ui;

export let clipboard = null;

// ---- shapes and parts list -------------------------------------------------------------------
// Adding a shape: a see-through copy follows the pointer. On a part's face it turns to sit flat
// on that face; on the plate it stands upright with its corner on the lattice. Click places it,
// Enter places it at the default spot, Esc cancels. A part placed on a face keeps that face's
// plane: until it is deselected, the arrows slide it along the plane.
export let placing = null;     // {kind, params, lb, xform, face}
export let facePlane = null;   // {id, n, u, v} while a part just placed on a face stays selected
/** A part name not yet used: name, then name 2, name 3 ... */
export function uniqueName(base) {
  const taken = new Set(doc.parts.map(p => p.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}
export function defaultSpot() {
  const n = doc.parts.length;
  // a loose spiral so new shapes do not land inside each other
  const a = n * 2.4, r = n ? 12 + 6 * Math.sqrt(n) : 0;
  return { pos: [Math.round(r * Math.cos(a)), Math.round(r * Math.sin(a)), 0], rot: [0, 0, 0], scale: [1, 1, 1] };
}
export async function addShape(kind) {
  cancelPlace();
  if (drawing) stopPath();   // a shape picked while drawing: Path closes (the 3D frame is kept)
  const params = { ...SHAPES[kind] };
  const my = placing = { kind, params, xform: null, face: null };
  try {
    // the reader worker builds the ghost, so a busy modeller (a big group, a hollow) never holds it up
    const r = await pool.call('io', { type: 'mesh', part: { id: 'ghost', kind, params, xform: IDENT() } });
    if (placing !== my) return;
    my.lb = localBounds(r.tris);
    my.mesh = { tris: r.tris.slice(), volume: r.volume };
    viewer.startPlace(r.tris);
    status(`Place the ${kind}: click a face or the plate. Enter: default spot. Esc: cancel.`);
  } catch (err) { placing = null; status(err.message, true); }
}
export function cancelPlace() { if (placing) { placing = null; viewer.endPlace(); } }
export function placeAt(hit) {
  if (!placing?.lb) return;
  if (hit?.normal) {
    // bottom (local -Z side, at z = 0) flat on the face: local +Z along the face's normal
    const n = hit.normal.clone().normalize();
    // two steps: turn about the vertical (in the grid plane) until a face points down
    // the slope, then tilt about that edge by the slope angle; never corner-first
    const q = n.z > 0.99996 ? new Quaternion() : new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.atan2(n.y, n.x))
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.acos(Math.max(-1, Math.min(1, n.z)))));
    const e = new Euler().setFromQuaternion(q, 'XYZ');
    placing.xform = { pos: [hit.point.x, hit.point.y, hit.point.z].map(v => +v.toFixed(6)), rot: [e.x, e.y, e.z].map(v => +(v * 180 / Math.PI).toFixed(6)), scale: [1, 1, 1] };
    placing.face = hit.normal.clone();
  } else if (hit) {
    const lb = placing.lb, cx = (lb.lo[0] + lb.hi[0]) / 2, cy = (lb.lo[1] + lb.hi[1]) / 2;
    // corner on the lattice
    const x = onLattice(hit.point.x - cx + lb.lo[0]) - lb.lo[0], y = onLattice(hit.point.y - cy + lb.lo[1]) - lb.lo[1];
    placing.xform = { pos: [+x.toFixed(6), +y.toFixed(6), +(-lb.lo[2]).toFixed(6)], rot: [0, 0, 0], scale: [1, 1, 1] };
    placing.face = null;
  } else return;
  viewer.setGhost(placing.xform);
}
export function commitPlace(useDefault = false) {
  if (!placing) return;
  const p = placing;
  if (!useDefault && !p.xform) return;
  cancelPlace();
  // the ghost already is the part's mesh: hand it over, so the part shows at once
  if (p.mesh) ready.set(shapeKey({ kind: p.kind, params: p.params, ops: [] }), p.mesh);
  const id = doc.add({ kind: p.kind, params: p.params, xform: useDefault || !p.xform ? defaultSpot() : p.xform });
  setSel([id]);
  if (!useDefault && p.face) {
    const { u, v } = viewer.planeAxes(p.face);
    facePlane = { id, n: p.face, u, v };
  }
  status(`Added ${doc.top(id).name}${facePlane?.id === id ? ': arrows slide it along that face until you click off it' : ''}.`);
}
// Shift+F: click any face, and the selected part slides along that face's plane with the arrows
// until you click off it.
export function startSlidePick() {
  if (sel.length !== 1) { status('Select one part, then Shift+F and click a face.'); return; }
  viewer.pickingFace = true;
  status('Click a face to slide along. Esc cancels.');
}

// The parts list (in its flyout) and where the options sit. The options element is never
// taken out while it is open, so typing in it is not interrupted by a redraw.
export let lastSelShown = '';
export function renderParts() {
  const home = curTab === 'shapes' ? shapeOpts : partOpts;
  if (inspector.parentNode !== home) home.append(inspector);
  const n = doc.parts.length, ns = sel.length;
  const key = sel.join();
  lastSelShown = key;
  // the list in the Parts tab (always) and the large one beside the panel (while open): the same rows
  const fill = list => {
    const focusedId = list.contains(document.activeElement) ? document.activeElement?.closest?.('.prow')?.dataset.id : null;
    const top = list.scrollTop;   // emptying the list clamps it to 0: put it back after
    list.replaceChildren(...doc.parts.map(p => partRow(p)));
    list.scrollTop = top;
    if (!n) list.append(h('p', {}, 'No parts yet.'));
    if (focusedId) list.querySelector(`[data-id="${focusedId}"]`)?.focus({ preventScroll: true });
    // a new selection (from the view too) scrolls its first row into sight
    // (per list: a pick made while this list was not drawn is still new to it)
    if (list.dataset.shown !== key) { list.dataset.shown = key; list.querySelector('.prow.on')?.scrollIntoView({ block: 'nearest' }); }
  };
  partsHead.textContent = `Parts (${ns ? ns + ' of ' : ''}${n})`;
  if (curTab === 'parts') fill(partPanelList);
  if (!partFlyOpen) return;
  fill(partList);
  const all = button('All', () => setSel(doc.parts.filter(p => !p.hidden).map(p => p.id)), { small: true, title: 'Select every shown part (Ctrl+A)' });
  const noneB = button('None', () => setSel([]), { small: true, title: 'Select nothing (Esc)' });
  all.disabled = !n; noneB.disabled = !ns;
  partFly.replaceChildren(h('h3', {}, `Parts (${ns ? ns + ' of ' : ''}${n})`, h('span', { class: 'grow' }), button('Close', () => openPartList(false), { small: true })),
    h('div', { class: 'row' }, all, noneB), partList);
  placeFlyout(partFly, null);
}
function partRow(p) {
  const on = sel.includes(p.id);
  const chipColor = (p.color || '').toLowerCase() === OLD_GRAY ? DEFAULT_COLOR : (p.color || DEFAULT_COLOR);
  const tags = [p.hole ? 'hole' : 'solid', p.mode || '', p.hidden ? 'hidden' : '', p.locked ? 'locked' : '', p.kind === 'group' ? `${p.children.length} parts` : ''].filter(Boolean).join(' · ');
  const chip = h('span', { class: 'pchip' + (p.hole ? ' hole' : ''), style: p.hole ? '' : `background:${chipColor}`, 'aria-hidden': 'true' });
  const row = h('button', { type: 'button', class: 'prow' + (on ? ' on' : '') + (p.hidden ? ' dim' : ''), role: 'option', 'aria-selected': String(on),
    title: 'Click selects, Shift or Ctrl + click adds, double-click renames (or F2)', onclick: e => {
      if (e.detail === 2 && !e.shiftKey && !e.ctrlKey) return renamePart(p, row);   // the first click may have redrawn the row
      if (e.shiftKey || e.ctrlKey) setSel(on ? sel.filter(x => x !== p.id) : [...sel, p.id]);
      else setSel([p.id]);
    } }, h('span', { class: 'pn' }, h('span', { class: 'ptick' }, on ? '▸' : ''), chip, p.name), h('span', { class: 'pt' }, tags));
  row.dataset.id = p.id;
  row.addEventListener('keydown', e => { if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); renamePart(p, row); } });
  return row;
}
export function renamePart(p, row) {
  const input = h('input', { type: 'text', class: 'name-in', value: p.name, spellcheck: 'false' });
  const done = ok => { const v = input.value.trim(); input.replaceWith(row); if (ok && v && v !== p.name) doc.update([p.id], `Rename to ${v}`, q => { q.name = v; }); };
  input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = p.name; input.blur(); } });
  input.addEventListener('blur', () => done(true), { once: true });
  row.replaceWith(input);
  input.select();
  input.focus();
}

export let drag = null;

export const editable = () => sel.filter(id => !doc.top(id)?.locked);
export function nudge(dx, dy, dz) {
  const ids = editable();
  if (!ids.length) return;
  doc.update(ids, `Nudge ${ids.length > 1 ? ids.length + ' parts' : doc.top(ids[0]).name}`, p => {
    const f = cornerFix(p);
    p.xform.pos = p.xform.pos.map((v, i) => +(v + f[i] + [dx, dy, dz][i]).toFixed(6));
  });
}
export function dropToPlate() {
  // every selected part down to the plate as one step (one Ctrl+Z puts them all back)
  const drops = new Map();
  for (const id of editable()) { const b = worldBox(doc.top(id)); if (b && Math.abs(b.min.z) > 1e-9) drops.set(id, b.min.z); }
  if (!drops.size) { status('Already on the plate.'); return; }
  doc.update([...drops.keys()], drops.size > 1 ? `Drop ${drops.size} parts to the plate` : `Drop ${doc.top([...drops.keys()][0]).name} to the plate`,
    p => { p.xform.pos[2] = +(p.xform.pos[2] - drops.get(p.id)).toFixed(9); });
}
export function setHole(on) {
  const ids = editable();
  if (ids.length) doc.update(ids, on ? 'To hole' : 'To solid', p => { p.hole = on; });
}
export function toggleLock() {
  if (!sel.length) return;
  const on = !doc.top(sel[0]).locked;
  doc.update(sel, on ? 'Lock' : 'Unlock', p => { p.locked = on; });
  status(on ? 'Locked.' : 'Unlocked.');
}
export function hideSel() {
  if (!sel.length) return;
  doc.update(sel, 'Hide', p => { p.hidden = true; });
  setSel([]);
}
export function showAll() {
  const ids = doc.parts.filter(p => p.hidden).map(p => p.id);
  if (ids.length) doc.update(ids, 'Show hidden', p => { p.hidden = false; });
}
export function deleteSel() {
  const ids = editable();
  if (!ids.length) return;
  doc.remove(ids);
  setSel([]);
}
export function groupSel(mode = '') {
  if (sel.length < 2) { status('Select two or more parts to group (Shift+click or drag a box).'); return; }
  const id = doc.group(editable(), mode);
  if (id) setSel([id]);
}
// the pieces the last Ungroup gave, and whether the "several are groups" hint was shown for them
let lastOut = [], warned = false;
const isGroup = id => { const k = doc.top(id)?.kind; return k === 'group' || k === 'array'; };

/** Ungroup, again and again: each press takes the selected groups one level apart and selects the
 *  pieces. When one piece is still a group the next press takes it apart. When several are, they
 *  get white dashed edges and the next press only says so: click one (Shift+click for more) and
 *  press Ungroup; pressing again on the whole set takes all of them apart. */
export function ungroupSel() {
  const ids = editable().filter(isGroup);
  if (!ids.length) { status(sel.length ? 'Nothing to ungroup: select a group or an array.' : 'Select a group or an array to ungroup.'); return; }
  const same = sel.length === lastOut.length && sel.every(id => lastOut.includes(id));
  if (same && ids.length > 1 && !warned) {
    warned = true;
    viewer.setNested(ids, lastOut);
    status(`${ids.length} of these pieces are groups (white dashed edges): click the one to take apart, Shift+click for more, then Ungroup. Ungroup again now takes all ${ids.length} apart.`);
    return;
  }
  // groups still waiting from the step before keep their dashes while one of them is taken apart
  const waiting = [...(viewer.nested || [])].filter(id => !ids.includes(id) && doc.top(id) && isGroup(id));
  const droppedOps = ids.some(id => (doc.top(id)?.ops?.length || 0) > 0);
  // capture expected world bounding boxes (from parent * child matrices) for groups with shear
  // so every ungrouped child preserves its exact world (Center X, Center Y, Bottom Z)
  const expectedBoxes = new Map();
  for (const gid of ids) {
    const g = doc.top(gid);
    if (g?.kind !== 'group') continue;
    const gm = matrix(g.xform);
    for (const c of g.children || []) {
      const cm = gm.clone().multiply(matrix(c.xform));
      const e = cm.elements;
      const c0 = new Vector3(e[0], e[1], e[2]), c1 = new Vector3(e[4], e[5], e[6]), c2 = new Vector3(e[8], e[9], e[10]);
      const sheared = Math.abs(c0.dot(c1)) > 1e-4 * (c0.length() * c1.length() || 1)
        || Math.abs(c0.dot(c2)) > 1e-4 * (c0.length() * c2.length() || 1)
        || Math.abs(c1.dot(c2)) > 1e-4 * (c1.length() * c2.length() || 1);
      if (sheared) expectedBoxes.set(c.id, cm);
    }
  }
  const out = [];
  // apply any shear position correction atomically inside the single Ungroup undo step
  out.push(...doc.ungroup(ids, expectedBoxes.size ? p => {
    const M = expectedBoxes.get(p.id);
    if (!M) return;
    const pm = meshes.get(p.id);
    if (!pm) return;
    const lb = localBounds(pm.tris);
    let ex0 = Infinity, ex1 = -Infinity, ey0 = Infinity, ey1 = -Infinity, ez0 = Infinity;
    for (const x of [lb.lo[0], lb.hi[0]]) for (const y of [lb.lo[1], lb.hi[1]]) for (const z of [lb.lo[2], lb.hi[2]]) {
      const w = new Vector3(x, y, z).applyMatrix4(M);
      ex0 = Math.min(ex0, w.x); ex1 = Math.max(ex1, w.x); ey0 = Math.min(ey0, w.y); ey1 = Math.max(ey1, w.y); ez0 = Math.min(ez0, w.z);
    }
    const wb = worldBox(p, p.xform);
    if (!wb) return;
    const wc = wb.getCenter(new Vector3());
    p.xform.pos = [
      +(p.xform.pos[0] + (ex0 + ex1) / 2 - wc.x).toFixed(6),
      +(p.xform.pos[1] + (ey0 + ey1) / 2 - wc.y).toFixed(6),
      +(p.xform.pos[2] + ez0 - wb.min.z).toFixed(6),
    ];
  } : null));
  // pieces not ungrouped stay selected with the new ones (a mixed selection keeps its loose parts)
  const kept = sel.filter(id => !ids.includes(id) && doc.top(id));
  lastOut = [...kept, ...out]; warned = false;
  const left = out.filter(isGroup);
  setSel(lastOut);
  const marked = left.length > 1 || waiting.length ? [...left, ...waiting] : [];
  viewer.setNested(marked, [...lastOut, ...waiting]);
  status(`Ungrouped: ${out.length} pieces.` + (droppedOps ? ' (Group steps removed; Ctrl+Z restores the group with its steps.)' : '')
    + (left.length === 1 ? ' One is still a group: Ungroup again takes it apart.'
    : left.length > 1 ? ` ${left.length} are still groups (white dashed edges): click one, Shift+click for more, then Ungroup.` : ''));
}

// ---- lay flat: the face clicked goes down onto the plate ---------------------------------------
// Click a face of the selected part: it turns that face straight down about its middle and sits
// on the plate, one step. N (or Next face) steps through the faces it can rest on, largest first,
// for a keyboard. Esc or Done ends it.
export let flatPick = null;   // { id, faces: [{n: local normal, area}] | null, k }
export function startLayFlat() {
  const ids = editable();
  if (ids.length !== 1) { status(ids.length ? 'Lay flat works on one part at a time.' : 'Select a part to lay flat (an unlocked one).'); return; }
  cancelStep(); cancelPlace();
  if (measureOn) setMeasure(false);
  if (drawing) stopPath();
  if (fsnap) endFaceSnap();
  flatPick = { id: ids[0], faces: null, k: -1 };
  snapBar.replaceChildren(h('span', {}, 'Click the face to put down'),
    button('Next face', () => layFlatNext(), { small: true, title: 'The next face it can rest on, largest first (N)' }),
    button('Done', () => endLayFlat(), { small: true, title: 'Finish (Esc)' }));
  snapBar.style.display = '';
  status(`Lay flat: click the face of ${doc.top(ids[0]).name} that goes on the plate, or N for its largest flat faces in turn. Esc ends it.`);
}
export function endLayFlat() { if (!flatPick) return; flatPick = null; snapBar.style.display = 'none'; }
export function layFlatPick(id, face) {
  if (id !== flatPick.id) { status(`Click a face on ${doc.top(flatPick.id)?.name || 'the part'}: that is the part being laid flat.`); return; }
  const F = worldFace(id, face);
  if (F) layFlatOn(id, F.n);
}
/** Turn a part so the world direction n points straight down, about its middle, then set it on
 *  the plate. Worked example: n = +X (a face looking right) turns -90 deg about Y; the face then
 *  looks down (-Z) and the part's lowest point is moved to z = 0. */
function layFlatOn(id, n) {
  const p = doc.top(id);
  if (!p) return;
  if (p.locked) { status(`${p.name} is locked (Ctrl+L).`); return; }
  const R = new Quaternion().setFromUnitVectors(n.clone().normalize(), new Vector3(0, 0, -1));
  const q0 = new Quaternion().setFromEuler(new Euler(...p.xform.rot.map(r => r * Math.PI / 180), 'XYZ'));
  const e = new Euler().setFromQuaternion(R.multiply(q0), 'XYZ');
  const rot = [e.x, e.y, e.z].map(r => { const g = +(r * 180 / Math.PI).toFixed(4); return Object.is(g, -0) ? 0 : g; });
  doc.update([id], `Lay ${p.name} flat`, q => {
    q.xform = rotated(q, rot);
    const b = worldBox(q, q.xform);
    if (b) q.xform.pos[2] = +(q.xform.pos[2] - b.min.z).toFixed(6);
  });
  status(`${p.name} laid flat on that face. Click another face, N for the next one, or Done.`);
}
/** The flat faces a part can rest on (nothing of the part below their plane), largest first, as
 *  normals in its own frame, so they stay right however it has been turned since. */
function restingFaces(id) {
  const m = meshes.get(id);
  if (!m) return [];
  const t = m.tris, groups = new Map();
  for (let i = 0; i < t.length; i += 9) {
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2], vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx, l = Math.hypot(cx, cy, cz);
    if (!(l > 1e-12)) continue;
    const nx = cx / l, ny = cy / l, nz = cz / l, d = nx * t[i] + ny * t[i + 1] + nz * t[i + 2];
    const key = `${Math.round(nx * 1e3)},${Math.round(ny * 1e3)},${Math.round(nz * 1e3)},${Math.round(d * 1e2)}`;
    const g = groups.get(key) || groups.set(key, { n: [0, 0, 0], d, area: 0 }).get(key);
    g.n[0] += cx / 2; g.n[1] += cy / 2; g.n[2] += cz / 2; g.area += l / 2;
  }
  const lb = localBounds(t), size = Math.max(...lb.hi.map((v, i) => v - lb.lo[i])), tol = Math.max(1e-3, size * 1e-4);
  const cand = [...groups.values()].sort((a, b) => b.area - a.area).slice(0, 24);
  const out = [];
  for (const g of cand) {
    const l = Math.hypot(...g.n), n = g.n.map(v => v / l);
    let beyond = -Infinity;
    for (let i = 0; i < t.length; i += 3) { const s = n[0] * t[i] + n[1] * t[i + 1] + n[2] * t[i + 2] - g.d; if (s > beyond) beyond = s; }
    if (beyond <= tol && !out.some(o => o.n[0] * n[0] + o.n[1] * n[1] + o.n[2] * n[2] > 0.9999)) out.push({ n, area: g.area });
  }
  return out;
}
export function layFlatNext() {
  if (!flatPick) startLayFlat();
  if (!flatPick) return;
  flatPick.faces ||= restingFaces(flatPick.id);
  const f = flatPick.faces;
  if (!f.length) { status('No flat face found that the part could rest on: click a face instead.'); return; }
  flatPick.k = (flatPick.k + 1) % f.length;
  const p = doc.top(flatPick.id), N = new Matrix3().getNormalMatrix(matrix(p.xform));
  layFlatOn(p.id, new Vector3(...f[flatPick.k].n).applyMatrix3(N).normalize());
  status(`${p.name}: flat face ${flatPick.k + 1} of ${f.length} (${f[flatPick.k].area.toFixed(1)} mm2) on the plate. N for the next, Esc to finish.`);
}

// ---- array, hull, mirror copy, arrange --------------------------------------------------------
/** The selected part repeated, kept as one array part: 3 in a line to start, spaced by its own
 *  width plus 5 mm; the panel then sets Line, Grid or Ring and the counts. */
export function arraySel() {
  const ids = editable();
  if (ids.length !== 1) { status(ids.length ? 'Select one part to repeat (group several into one first).' : 'Select a part to repeat in an array.'); return; }
  const p = doc.top(ids[0]), b = worldBox(p);
  const w = b ? b.max.x - b.min.x : 20, d = b ? b.max.y - b.min.y : 20;
  const step = +(Math.ceil((w + 5) / moveStep) * moveStep).toFixed(4), stepY = +(Math.ceil((d + 5) / moveStep) * moveStep).toFixed(4);
  const r = +(Math.max(w, d) * 1.5 + 5).toFixed(2);
  const id = doc.array(p.id, { mode: 'line', n: 3, dx: step, dy: 0, dz: 0, nx: 3, ny: 2, angle: 360, cx: +(p.xform.pos[0] - r).toFixed(6), cy: p.xform.pos[1] });
  if (id) { setSel([id]); status(`Array of ${p.name}: 3 in a line. Line, Grid or Ring and the counts are in the panel; Ungroup turns it back into parts.`); }
}
/** A mirrored copy of the selection beside it: across the right side of the box round it all
 *  (axis 0), its back (1) or its top (2), so the copy touches it. One step. */
export function mirrorCopySel(axis) {
  const ids = editable();
  if (!ids.length) { status('Select the parts to copy in mirror image.'); return; }
  let edge = -Infinity;
  for (const id of ids) { const b = worldBox(doc.top(id)); if (b) edge = Math.max(edge, b.max.getComponent(axis)); }
  if (!Number.isFinite(edge)) return;
  // the mirror: through the plane at the far side, x' = 2 edge - x on that axis
  const k = [1, 1, 1]; k[axis] = -1;
  const t = [0, 0, 0]; t[axis] = 2 * edge;
  const F = new Matrix4().makeTranslation(...t).multiply(new Matrix4().makeScale(...k));
  const src = ids.map(id => doc.top(id)), copies = [];
  const re = q => ({ ...q, id: doc.newId(), children: q.children?.map(re) });
  doc.commit(`Mirror copy of ${ids.length > 1 ? ids.length + ' parts' : src[0].name}`, parts => {
    for (const p of src) {
      const c = re(structuredClone(p));
      c.name = p.name.replace(/( copy( \d+)?| mirror)?$/, ' mirror');
      // unturned: the same as Mirror on that axis plus a move, so the panel shows no turn
      if (p.xform.rot.every(r => r === 0)) {
        const pos = [...p.xform.pos], scale = [...p.xform.scale];
        pos[axis] = +(2 * edge - pos[axis]).toFixed(6); scale[axis] *= -1;
        c.xform = { pos, rot: [0, 0, 0], scale };
      } else c.xform = xformOf(F.clone().multiply(matrix(p.xform)));
      parts.push(c);
      copies.push(c.id);
    }
  });
  setSel(copies);
  status(`Mirror copy made ${['on the right', 'at the back', 'on top'][axis]}, touching the original. Ctrl+Z takes it away.`);
}
/** Every shown, unlocked part (or the selected ones, when two or more are) set out on the plate in
 *  rows, gap mm apart, each standing on the plate, the lot centred. One step. Parts that do not
 *  fit go past the back edge and the status line says how many. */
export function arrangeParts(gap = 5) {
  const pick = sel.length > 1 ? editable() : doc.parts.filter(p => !p.hidden && !p.locked).map(p => p.id);
  const items = pick.map(id => ({ id, b: worldBox(doc.top(id)) })).filter(x => x.b);
  if (items.length < 1) { status('Nothing to arrange.'); return; }
  items.sort((a, b) => (b.b.max.y - b.b.min.y) - (a.b.max.y - a.b.min.y) || (b.b.max.x - b.b.min.x) - (a.b.max.x - a.b.min.x));
  const W = plate.w - 2 * gap;
  let x = 0, y = 0, rowD = 0, width = 0;
  const at = new Map();
  for (const it of items) {
    const w = it.b.max.x - it.b.min.x, d = it.b.max.y - it.b.min.y;
    if (x > 0 && x + w > W) { y += rowD + gap; x = 0; rowD = 0; }
    at.set(it.id, [x, y]);
    x += w + gap; rowD = Math.max(rowD, d); width = Math.max(width, x - gap);
  }
  const depth = y + rowD;
  const ox = -width / 2, oy = -depth / 2;
  const lattice = v => +(Math.round(v / 0.05) * 0.05).toFixed(4);
  let past = 0;
  doc.update([...at.keys()], `Arrange ${at.size} part${at.size > 1 ? 's' : ''} on the plate`, p => {
    const b = items.find(i => i.id === p.id).b, [ax, ay] = at.get(p.id);
    const nx = lattice(ox + ax), ny = lattice(oy + ay);
    p.xform.pos = [p.xform.pos[0] + nx - b.min.x, p.xform.pos[1] + ny - b.min.y, p.xform.pos[2] - b.min.z].map(v => +v.toFixed(6));
    if (nx < -plate.w / 2 || ny < -plate.d / 2 || nx + (b.max.x - b.min.x) > plate.w / 2 || ny + (b.max.y - b.min.y) > plate.d / 2) past++;
  });
  status(past ? `Arranged; ${past} part${past > 1 ? 's do' : ' does'} not fit on the ${plate.w} x ${plate.d} mm plate.` : `Arranged ${at.size} part${at.size > 1 ? 's' : ''} on the plate, ${gap} mm apart.`);
}
/** Line the selected parts up on one axis: their low sides (0), middles (0.5) or high sides (1)
 *  to the same side of the box round them all. */
// ---- snap faces: the second face clicked turns and moves onto the first --------------------------
// Click a face (its part stays put), then a face on another part: that part turns so the two
// faces lie against each other, and moves onto the first, centered. A bar under the menus then
// sets where on the first face it sits: Center, or flush with its Left, Right, Top or Bottom edge
// as seen on screen. Each placing is one undo step; Esc or Done ends it.
export let fsnap = null;   // { a: face } after the first click; { a, b, moved } once snapped (snapBar is made with measureBox)
export function startFaceSnap() {
  if (doc.parts.filter(p => !p.hidden).length < 2) { status('Snap faces needs two parts.'); return; }
  cancelStep(); cancelPlace();
  if (measureOn) setMeasure(false);
  if (drawing) stopPath();
  fsnap = {};
  snapBar.replaceChildren(h('span', {}, 'Click the face to snap to'));
  snapBar.style.display = '';
  status('Snap faces: click the face to snap to (that part stays), then a face on the part to move. Esc ends it.');
}
export function endFaceSnap() { fsnap = null; snapBar.style.display = 'none'; viewer.setFacePick(null); }
/** A face of a part, in the world: its outward normal, its points and its middle (by area).
 *  smooth takes the whole curved wall the click landed on, not just the flat facet. */
export function worldFace(id, face, smooth = false) {
  const p = doc.top(id), m = meshes.get(id);
  if (!p || !m || face < 0) return null;
  const r = faceRegion(m.tris, face), M = matrix(p.xform), N = new Matrix3().getNormalMatrix(M);
  if (smooth) { r.tris = smoothRegion(m.tris, face); r.smooth = true; }
  const pts = [], c = new Vector3();
  let area = 0;
  for (const f of r.tris) {
    const v = [0, 1, 2].map(k => new Vector3(m.tris[f * 9 + k * 3], m.tris[f * 9 + k * 3 + 1], m.tris[f * 9 + k * 3 + 2]).applyMatrix4(M));
    const a = v[1].clone().sub(v[0]).cross(v[2].clone().sub(v[0])).length() / 2;
    c.addScaledVector(v[0].clone().add(v[1]).add(v[2]).divideScalar(3), a); area += a;
    pts.push(...v);
  }
  return { id, n: new Vector3(...r.normal).applyMatrix3(N).normalize(), pts, c: c.divideScalar(area || 1), local: r };
}
export function faceSnapPick(id, face) {
  if (!id) return;
  const F = worldFace(id, face);
  if (!F) return;
  if (!fsnap.a) {
    fsnap.a = F;
    viewer.setFacePick(id, F.local.tris);
    snapBar.replaceChildren(h('span', {}, 'Now a face on the part to move'));
    status('Now click a face on the part to move onto it.');
    return;
  }
  if (id === fsnap.a.id) { status('Pick a face on another part: the first face\'s part stays put.'); return; }
  if (doc.top(id).locked) { status(`${doc.top(id).name} is locked (Ctrl+L).`); return; }
  fsnap.b = F;
  fsnap.base = structuredClone(doc.top(id).xform);
  placeSnap('center');
}
/** Turn the second part so its face lies on the first, then put it at `where` on that face. */
export function placeSnap(where) {
  const { a, b } = fsnap, p = doc.top(b.id);
  if (!p) { endFaceSnap(); return; }
  // turn: the moving face's normal onto the opposite of the first face's, about the face's middle
  const R = new Quaternion().setFromUnitVectors(b.n, a.n.clone().negate());
  const turn = q => q.clone().sub(b.c).applyQuaternion(R).add(b.c);
  const pts = b.pts.map(turn), c = turn(b.c);
  // in the first face's plane, along the face itself: a world axis lying in it (the face's longest
  // edge on a slanted face), the one nearest to running across the screen; the screen only says
  // which way is right and which is up, so Left, Right, Top and Bottom are as seen
  const scr = viewer.planeAxes(a.n);
  const inPlane = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].filter(x => Math.abs(x.dot(a.n)) < 1e-6);
  if (!inPlane.length) {
    let best = null, bl = 0;
    for (let i = 0; i < a.pts.length; i += 3) for (let k = 0; k < 3; k++) {
      const e = a.pts[i + (k + 1) % 3].clone().sub(a.pts[i + k]), l = e.length();
      if (l > bl) { bl = l; best = e; }
    }
    inPlane.push(best.normalize());
  }
  const u = inPlane.reduce((m, x) => (Math.abs(x.dot(scr.u)) > Math.abs(m.dot(scr.u)) ? x : m)).clone();
  if (u.dot(scr.u) < 0) u.negate();
  const v = a.n.clone().cross(u).normalize();
  if (v.dot(scr.v) < 0) v.negate();
  const span = (list, ax) => { let lo = Infinity, hi = -Infinity; for (const q of list) { const s = q.dot(ax); lo = Math.min(lo, s); hi = Math.max(hi, s); } return [lo, hi]; };
  const [au0, au1] = span(a.pts, u), [av0, av1] = span(a.pts, v), [bu0, bu1] = span(pts, u), [bv0, bv1] = span(pts, v);
  // across the face: centered, or one edge flush with the same edge of the first face
  let du = a.c.dot(u) - c.dot(u), dv = a.c.dot(v) - c.dot(v);
  if (where === 'left') du = au0 - bu0;
  if (where === 'right') du = au1 - bu1;
  if (where === 'bottom') dv = av0 - bv0;
  if (where === 'top') dv = av1 - bv1;
  // onto the plane: the moved face's plane meets the first face's
  const dn = a.c.dot(a.n) - c.dot(a.n);
  const T = u.clone().multiplyScalar(du).addScaledVector(v, dv).addScaledVector(a.n, dn);
  const x0 = fsnap.base;
  const q0 = new Quaternion().setFromEuler(new Euler(...x0.rot.map(r => r * Math.PI / 180), 'XYZ'));
  const e = new Euler().setFromQuaternion(R.clone().multiply(q0), 'XYZ');
  const pos = turn(new Vector3(...x0.pos)).add(T);
  doc.update([p.id], `Snap ${p.name} to ${doc.top(a.id)?.name || 'a face'}${where === 'center' ? '' : ', ' + where + ' edge'}`, q => {
    q.xform = { ...q.xform, pos: [pos.x, pos.y, pos.z].map(t => +t.toFixed(6)), rot: [e.x, e.y, e.z].map(r => { const g = +(r * 180 / Math.PI).toFixed(4); return Object.is(g, -0) ? 0 : g; }) };
  });
  fsnap.where = where;
  snapBar.replaceChildren(h('span', {}, 'On the face:'),
    seg([['center', 'Center'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']], where, w => placeSnap(w)),
    button('Done', () => { endFaceSnap(); status('Snapped.'); }, { small: true }));
  status(`${p.name} snapped onto the face${where === 'center' ? ', centered' : `, flush with its ${where} edge`}. Pick where on the face above, or Done.`);
}

// what each align button does, by axis, in words (low end, middle, high end)
export const ALIGN_WORDS = [['Left', 'Middle', 'Right'], ['Front', 'Middle', 'Back'], ['Bottom', 'Middle', 'Top']];
export function alignSel(axis, f) {
  const ids = editable();
  if (ids.length < 2) return;
  const boxes = new Map(ids.map(id => [id, worldBox(doc.top(id))]).filter(([, b]) => b));
  let lo = Infinity, hi = -Infinity;
  for (const b of boxes.values()) { lo = Math.min(lo, b.min.getComponent(axis)); hi = Math.max(hi, b.max.getComponent(axis)); }
  const target = lo + (hi - lo) * f;
  doc.update([...boxes.keys()], `Align ${ALIGN_WORDS[axis][f * 2].toLowerCase()}${f === 0.5 ? ' in ' + 'XYZ'[axis] : ''}`, p => {
    const b = boxes.get(p.id), at = b.min.getComponent(axis) + (b.max.getComponent(axis) - b.min.getComponent(axis)) * f;
    p.xform.pos[axis] = +(p.xform.pos[axis] + target - at).toFixed(6);
    p.xform = snapped(p, p.xform);
  });
}
export function mirrorSel(axis) {
  const ids = editable();
  if (ids.length) doc.update(ids, `Mirror ${'XYZ'[axis]}`, p => { p.xform = mirrored(p, axis); });
}

/** Move selected unlocked parts together along one world axis so their shared box lands at val
 *  (Center X, Center Y, or Bottom Z). One undo step. */
export function moveSelTo(axis, val) {
  const ids = editable();
  if (!ids.length || !Number.isFinite(val)) return;
  const b = viewer.bounds(ids);
  if (!b) return;
  const cur = axis < 2 ? (b.min.getComponent(axis) + b.max.getComponent(axis)) / 2 : b.min.z;
  const d = val - cur;
  if (Math.abs(d) < 1e-7) return;
  doc.update(ids, `Move ${ids.length > 1 ? ids.length + ' parts' : doc.top(ids[0]).name}`, p => {
    p.xform.pos[axis] = +(p.xform.pos[axis] + d).toFixed(6);
    p.xform = snapped(p, p.xform);
  });
}

/** Rotate selected unlocked parts together by `deg` degrees about world axis (0 X, 1 Y, 2 Z)
 *  through the shared world bounding-box center; rebases Bottom Z onto 0 if on/dipping under plate. */
export function rotateSelBy(axis, deg) {
  const ids = editable();
  if (!ids.length || !Number.isFinite(deg) || Math.abs(deg) < 1e-9) return;
  const boxes = new Map();
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const id of ids) {
    const p = doc.top(id), wb = p && worldBox(p);
    if (!wb) continue;
    boxes.set(id, wb);
    minX = Math.min(minX, wb.min.x); minY = Math.min(minY, wb.min.y); minZ = Math.min(minZ, wb.min.z);
    maxX = Math.max(maxX, wb.max.x); maxY = Math.max(maxY, wb.max.y); maxZ = Math.max(maxZ, wb.max.z);
  }
  if (!boxes.size) return;
  const mid = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const qa = new Quaternion().setFromAxisAngle(new Vector3().setComponent(axis, 1), (deg * Math.PI) / 180);
  const onPlate = Math.abs(minZ) < 0.01;
  const nextXform = new Map();
  let newMinZ = Infinity;
  for (const id of boxes.keys()) {
    const p = doc.top(id), wb = boxes.get(id);
    const q0 = new Quaternion().setFromEuler(new Euler(...(p.xform.rot || [0, 0, 0]).map(v => v * Math.PI / 180), 'XYZ'));
    const eu = new Euler().setFromQuaternion(qa.clone().multiply(q0), 'XYZ');
    const rot = [eu.x, eu.y, eu.z].map(v => { const g = +(v * 180 / Math.PI).toFixed(4); return Object.is(g, -0) ? 0 : g; });
    const nx = rotated(p, rot, { keepZ: true });
    const c = wb.getCenter(new Vector3());
    const to = c.clone().sub(mid).applyQuaternion(qa).add(mid);
    nx.pos = nx.pos.map((v, j) => +(v + to.getComponent(j) - c.getComponent(j)).toFixed(6));
    const wbNew = worldBox(p, nx);
    if (wbNew) newMinZ = Math.min(newMinZ, wbNew.min.z);
    nextXform.set(id, nx);
  }
  const shiftZ = (onPlate || (minZ >= -0.01 && newMinZ < 0)) && Number.isFinite(newMinZ) ? -newMinZ : 0;
  doc.update([...nextXform.keys()], `Turn ${nextXform.size > 1 ? nextXform.size + ' parts' : doc.top([...nextXform.keys()][0]).name} ${+deg.toFixed(2)} deg about ${'XYZ'[axis]}`, p => {
    const nx = nextXform.get(p.id);
    if (shiftZ) nx.pos[2] = +(nx.pos[2] + shiftZ).toFixed(6);
    p.xform = snapped(p, nx);
  });
}

/** Rebase zero point: bakes each selected part's current rotation and scale into its local frame
 *  so Rotation becomes [0, 0, 0] and Scale becomes [100%, 100%, 100%] with local origin at
 *  (center X, center Y, bottom Z = 0). Exact 90-degree rotated parametric boxes keep their box kind.
 *  Parts already at zero rotation and 100% scale are grounded onto Z = 0. One undo step. */
export function rebaseZeroSel() {
  const ids = editable();
  if (!ids.length) { status('Select a part to rebase its zero point.'); return; }
  const plan = [];
  for (const id of ids) {
    const p = doc.top(id), m = p && meshes.get(id);
    if (!p || !m) continue;
    const rot = p.xform.rot || [0, 0, 0], sc = p.xform.scale || [1, 1, 1];
    const isZero = rot.every(v => Math.abs(v) < 1e-6) && sc.every(v => Math.abs(v - 1) < 1e-6);
    const wb = worldBox(p, p.xform);
    if (!wb) continue;
    const wc = wb.getCenter(new Vector3());
    const wz = wb.min.z < 0.01 ? 0 : wb.min.z;
    if (isZero) {
      plan.push({ id, type: 'ground', pos: [p.xform.pos[0], p.xform.pos[1], +(p.xform.pos[2] - wb.min.z + wz).toFixed(6)] });
      continue;
    }
    const is90 = rot.every(v => Math.abs(v / 90 - Math.round(v / 90)) < 1e-4);
    if (p.kind === 'box' && !(p.ops?.length) && is90 && sc.every(v => v > 0)) {
      const M = matrix({ pos: [0, 0, 0], rot, scale: sc }).elements;
      const sx = p.params.x, sy = p.params.y, sz = p.params.z;
      const ext = [0, 1, 2].map(row => Math.abs(M[row]) * sx + Math.abs(M[4 + row]) * sy + Math.abs(M[8 + row]) * sz);
      const next = { ...p.params, x: +ext[0].toFixed(6), y: +ext[1].toFixed(6), z: +ext[2].toFixed(6) };
      plan.push({ id, type: 'box', params: next, xform: { pos: [+wc.x.toFixed(6), +wc.y.toFixed(6), +wz.toFixed(6)], rot: [0, 0, 0], scale: [1, 1, 1] } });
      continue;
    }
    const RS = matrix({ pos: [0, 0, 0], rot, scale: sc });
    const e = RS.elements, src = m.tris, out = new Float32Array(src.length);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity;
    for (let i = 0; i < src.length; i += 3) {
      const x = src[i], y = src[i + 1], z = src[i + 2];
      const tx = e[0] * x + e[4] * y + e[8] * z;
      const ty = e[1] * x + e[5] * y + e[9] * z;
      const tz = e[2] * x + e[6] * y + e[10] * z;
      out[i] = tx; out[i + 1] = ty; out[i + 2] = tz;
      if (tx < x0) x0 = tx; if (tx > x1) x1 = tx;
      if (ty < y0) y0 = ty; if (ty > y1) y1 = ty;
      if (tz < z0) z0 = tz;
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    for (let i = 0; i < out.length; i += 3) { out[i] -= cx; out[i + 1] -= cy; out[i + 2] -= z0; }
    if (RS.determinant() < 0) {
      for (let i = 0; i < out.length; i += 9) {
        for (let k = 0; k < 3; k++) { const tmp = out[i + 3 + k]; out[i + 3 + k] = out[i + 6 + k]; out[i + 6 + k] = tmp; }
      }
    }
    const blob = doc.addBlob(out);
    plan.push({ id, type: 'bake', blob, tris: out, volume: Math.abs(m.volume * sc[0] * sc[1] * sc[2]), open: m.open,
      xform: { pos: [+wc.x.toFixed(6), +wc.y.toFixed(6), +wz.toFixed(6)], rot: [0, 0, 0], scale: [1, 1, 1] } });
  }
  if (!plan.length) return;
  for (const item of plan) if (item.type === 'bake') {
    const p = doc.top(item.id);
    const next = { ...p, kind: 'mesh', blob: item.blob, ops: [], xform: item.xform };
    delete next.params; delete next.children; delete next.mode;
    ready.set(shapeKey(next), { tris: item.tris, volume: item.volume, open: item.open });
  }
  const byId = new Map(plan.map(x => [x.id, x]));
  doc.update(plan.map(x => x.id), plan.length > 1 ? `Rebase zero point (${plan.length} parts)` : `Rebase zero point: ${doc.top(plan[0].id).name}`, p => {
    const it = byId.get(p.id);
    if (it.type === 'ground') {
      p.xform = snapped(p, { ...p.xform, pos: it.pos });
    } else if (it.type === 'box') {
      p.params = it.params;
      p.xform = snapped(p, it.xform);
    } else {
      p.kind = 'mesh'; p.blob = it.blob; p.ops = [];
      delete p.params; delete p.children; delete p.mode;
      p.xform = it.xform;
    }
  });
  status(plan.every(x => x.type === 'ground')
    ? 'Grounded on Z = 0.'
    : `Zero point rebased to Rotation 0, 0, 0 and Scale 100%${plan.length > 1 ? ` (${plan.length} parts)` : ''}. Ctrl+Z restores the original.`);
}
export function duplicateSel() {
  if (!sel.length) return;
  // repeat duplicate: if the last copy was moved, the next copy moves by the same amount
  let offset = [0, 0, 0];
  if (lastDup && lastDup.copies.join() === sel.join()) {
    const a = doc.top(lastDup.src[0]), b = doc.top(lastDup.copies[0]);
    if (a && b) offset = b.xform.pos.map((v, i) => v - a.xform.pos[i]);
  }
  const src = [...sel];
  const copies = doc.duplicate(src, offset);
  set_lastDup({ src, copies });
  setSel(copies);
}
// the copy carries the stored meshes its parts are made from, so a paste after New or Open
// still has them
export function copySel() {
  if (!sel.length) return;
  const parts = sel.map(id => JSON.parse(JSON.stringify(doc.top(id)))), blobs = new Map();
  const walk = p => { if (p.blob && doc.blobs.has(p.blob)) blobs.set(p.blob, doc.blobs.get(p.blob)); for (const c of p.children || []) walk(c); };
  parts.forEach(walk);
  clipboard = { parts, blobs };
  status(`Copied ${sel.length}.`);
}
// Ctrl+C / X / V: the key handler takes them and stops the browser's own copy. Where the browser
// takes the key first, its copy, cut and paste events still come here (not inside a text box).
export const clipTarget = e => !e.target.closest?.('input, textarea, [contenteditable]') && !document.querySelector('dialog[open]');
export function paste() {
  if (!clipboard) return;
  // in place, like Duplicate: the copy keeps its alignment and the arrow keys slide it off
  const parts = clipboard.parts.map(c => JSON.parse(JSON.stringify(c)));
  setSel(doc.importParts(parts, clipboard.blobs, `Paste ${parts.length}`));
}
export function set_facePlane(v) { facePlane = v; }

export function start1() {
viewer.onPickFace = hit => {
  if (wrapPick) { const id = wrapPick; set_wrapPick(null); startWrap(id, hit); return; }
  if (!hit?.normal) { status('No face there: slide not set.'); return; }
  const { u, v } = viewer.planeAxes(hit.normal);
  facePlane = { id: sel[0], n: hit.normal, u, v };
  status(`${doc.top(sel[0]).name} slides along that face: arrows, Ctrl+Up/Down off and into it. Click empty space to end.`);
};
viewer.onPlace = (what, hit) => { if (what === 'move') placeAt(hit); else { placeAt(hit); commitPlace(); } };
}

export function start2() {

// ---- selection and editing ----------------------------------------------------------------------
// a big part's feature lines, picking tree and faults come from the reader worker, off the page:
// one part at a time and one copy for all three (the view keeps its own), so a project of big
// parts never holds a copy of each at once; a part rebuilt or gone before its turn is skipped
const extras = [];
let extrasBusy = false;
const nextExtras = async () => {
  if (extrasBusy) return;
  extrasBusy = true;
  try {
    while (extras.length) {
      const { id, key, tris } = extras.shift();
      const want = viewer.extrasWanted(id, key);
      if (!want) continue;
      const copy = tris.slice();
      try {
        const r = await pool.call('io', { type: 'extras', tris: copy, angle: 40, ...want }, [copy.buffer]);
        viewer.setExtras(id, key, r);
      } catch { /* the view goes on without them (picks then search every triangle) */ }
    }
  } finally { extrasBusy = false; }
};
viewer.onNeedExtras = (id, key, tris) => { extras.push({ id, key, tris }); nextExtras(); };
viewer.onPick = (id, face, e) => {
  if (measureOn) { measureClick(e); return; }
  if (fsnap && !fsnap.b) { faceSnapPick(id, face); return; }
  if (flatPick) { if (id) layFlatPick(id, face); return; }
  if (sceneStep) { if (id) pickSceneFace(id, face); return; }   // a scene tool: a click picks, never selects
  if (id && viewer.busy?.has(id)) { status('Still building: wait until the stripes go.'); return; }
  // while a step works, its picks stay as they were sent: a click must not add or drop a face
  // under a running job (dragging the part still moves it)
  const picking = step && id === step.partId && (step.tool.needsFace || step.tool.pickWalls?.(step.params));
  if (picking && step.running) { status(`${step.tool.title} is working: the picked faces are locked until it finishes.`); return; }
  if (step && id === step.partId && step.tool.needsFace) { pickStepFace(face); return; }
  if (step && id === step.partId && step.tool.pickWalls?.(step.params)) { pickWall(face); return; }
  if (!id) { if (!e.shiftKey) setSel([]); return; }
  if (e.shiftKey) setSel(sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]);
  else setSel([id]);
};
viewer.onBox = (ids, e) => setSel(e.shiftKey ? [...new Set([...sel, ...ids])] : ids);
viewer.onDragStart = (id, e) => {
  if (viewer.busy?.has(id)) { status('Still building: wait until the stripes go.'); return false; }
  // a tool step may stay open: moving a part never changes its shape, so it does not get in the way
  const p = doc.top(id);
  if (!p || p.locked) { if (p?.locked) status(`${p.name} is locked (Ctrl+L).`); return false; }
  if (!sel.includes(id)) setSel([id]);
  let ids = sel.filter(x => !doc.top(x)?.locked);
  if (e.altKey) { ids = doc.duplicate(ids); setSel(ids); }    // Alt: drag a copy
  drag = { ids, start: new Map(ids.map(x => { const p = doc.top(x), f = cornerFix(p); return [x, p.xform.pos.map((v, i) => v + f[i])]; })), d: [0, 0] };
  return true;
};
viewer.onDrag = (dx, dy, e) => {
  if (!drag) return;
  const snap = moveStep;
  drag.d = [+(Math.round(dx / snap) * snap).toFixed(6), +(Math.round(dy / snap) * snap).toFixed(6)];
  for (const id of drag.ids) {
    const p = doc.top(id), s = drag.start.get(id);
    viewer.setXform(id, { ...p.xform, pos: [s[0] + drag.d[0], s[1] + drag.d[1], s[2]] });
  }
  status(`Move ${mm(drag.d[0])}, ${mm(drag.d[1])} mm`);
};
viewer.onDragEnd = () => {
  if (!drag) return;
  const d = drag; drag = null;
  if (!d.d[0] && !d.d[1]) { showMeshes(); return; }
  doc.update(d.ids, d.ids.length > 1 ? `Move ${d.ids.length} parts` : `Move ${doc.top(d.ids[0]).name}`, p => {
    const s = d.start.get(p.id);
    p.xform.pos = [+(s[0] + d.d[0]).toFixed(6), +(s[1] + d.d[1]).toFixed(6), s[2]];
  });
};
}

export function start3() {
document.addEventListener('copy', e => { if (clipTarget(e) && sel.length) { e.preventDefault(); copySel(); } });
document.addEventListener('cut', e => { if (clipTarget(e) && sel.length) { e.preventDefault(); copySel(); deleteSel(); } });
document.addEventListener('paste', e => { if (clipTarget(e) && clipboard) { e.preventDefault(); paste(); } });
}
