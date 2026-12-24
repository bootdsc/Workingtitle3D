// The 3D view and what sits over it: view buttons, cut view, faults, measure, turn rings, stereo.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import { Viewer } from '../viewer.js';
import * as ui from '../ui.js';
import { shapeKey } from '../doc.js';
import * as folders from '../folders.js';
import { volume as meshVolume } from '../meshcheck.js';
import { Stereo, STEREO_SCALES } from '../stereo.js';
import { gridPop, plate, showGridPop } from './commands.js';
import { doc, sel, setSel } from './docsync.js';
import { localBounds, snapped, worldBox } from './geom.js';
import { pool, sendBlobs, shortErr } from './pool.js';
import { app, fatal, moveStep, showFatal, status } from './shell.js';
import { project, ready } from './state.js';
const { h, button, seg, mm } = ui;

export let view;
export let selCount;
export let dropHint;
// the cut: a position in mm along X, Y or Z, in move steps like a part's moves; Cut here splits
export let cutAxis = null, cutAt = 0;
export let cutBox;
export let cutBtn;
export const snapCut = v => +(Math.round(v / moveStep) * moveStep).toFixed(4);
export function setCut(axis) {
  cutAxis = axis;
  cutBtn.style.display = axis ? '' : 'none';
  if (!axis) { cutBox.replaceChildren(); viewer.setClip(null, 0); return; }
  const r = viewer.cutRange(axis) || [-50, 50];
  const lo = Math.floor(r[0] / moveStep) * moveStep, hi = Math.ceil(r[1] / moveStep) * moveStep;
  cutAt = snapCut((r[0] + r[1]) / 2);
  const sl = ui.slider('at', cutAt, 'mm', { min: +lo.toFixed(4), max: +hi.toFixed(4), step: moveStep, digits: 2 }, v => { cutAt = snapCut(v); sl.set(cutAt); viewer.setClip(cutAxis, cutAt); });
  cutBox.replaceChildren(sl);
  viewer.setClip(axis, cutAt);
}
export let cutSeg;

/** Cut here: each selected part (or the only part) split at the cut into two closed parts, one step. */
export async function cutParts() {
  const ids = (sel.length ? sel : doc.parts.length === 1 ? [doc.parts[0].id] : []).filter(id => !doc.top(id)?.locked);
  if (!ids.length) { status('Select the parts to cut.'); return; }
  const axis = { x: 0, y: 1, z: 2 }[cutAxis];
  status('Cutting...');
  const made = [];
  try {
    await sendBlobs();
    for (const id of ids) {
      const p = doc.top(id);
      const r = await pool.call('kern', { type: 'split', part: p, axis, at: cutAt });
      if (r.a && r.b) made.push({ p, halves: [r.a, r.b] });
    }
  } catch (err) { status(shortErr(err.message), true); return; }
  if (!made.length) { status('The cut does not pass through the selected parts.'); return; }
  const newIds = [];
  doc.commit(`Cut ${made.length > 1 ? made.length + ' parts' : made[0].p.name} at ${'XYZ'[axis]} ${mm(cutAt)} mm`, parts => {
    for (const { p, halves } of made) {
      const i = parts.findIndex(q => q.id === p.id);
      const halfParts = halves.map((t, k) => {
        // each half in its own frame: middle in X and Y, bottom at 0, placed back where it was
        const b = localBounds(t), c = [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, b.lo[2]];
        for (let q = 0; q < t.length; q += 3) { t[q] -= c[0]; t[q + 1] -= c[1]; t[q + 2] -= c[2]; }
        const id = doc.newId();
        newIds.push(id);
        const half = { id, name: `${p.name} ${k ? 'B' : 'A'}`, kind: 'mesh', blob: doc.addBlob(t), xform: { pos: c.map(v => +v.toFixed(6)), rot: [0, 0, 0], scale: [1, 1, 1] }, hole: !!p.hole, ops: [], ...(p.color ? { color: p.color } : {}) };
        ready.set(shapeKey(half), { tris: t, volume: Math.abs(meshVolume(t)) });   // built already: shows at once
        return half;
      });
      parts.splice(i, 1, ...halfParts);
    }
  });
  setSel(newIds);
  status(`Cut at ${'XYZ'[axis]} ${mm(cutAt)} mm: ${made.map(m => m.p.name).join(', ')} split in two, each closed.`);
}
export let faultsOn = false, gridOn = true;

export let rotateOn = false, ringsHeld = false;   // turn rings: the Rotate box, or R held down
export function setFaults(on) {
  faultsOn = on;
  viewer.setFaults(on);
  if (!on) { status('Faults hidden.'); return; }
  const found = [];
  for (const [id, o] of viewer.objs) {
    const f = o.faultCount;
    if (!f || !f.segs.length) continue;
    const bits = [f.open && `${f.open} open`, f.over && `${f.over} over-shared`, f.flipped && `${f.flipped} turned`].filter(Boolean);
    found.push(`${doc.top(id)?.name || 'a part'}: ${bits.join(', ')} edges`);
  }
  status(found.length ? `Faults in yellow. ${found.join('; ')}.` : 'No faults: every part is closed.');
}
// view icons: a cube with the face you will look at filled; Fit is four corners
export const cube = (face, mirror) => `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"${mirror ? ' style="transform:scaleX(-1)"' : ''}>`
  + `<path d="M12 3 21 7.5 12 12 3 7.5Z" ${face === 'top' ? 'fill="currentColor"' : ''}/>`
  + `<path d="M3 7.5 12 12V21L3 16.5Z" ${face === 'front' ? 'fill="currentColor"' : ''}/>`
  + `<path d="M21 7.5 12 12V21L21 16.5Z" ${face === 'right' ? 'fill="currentColor"' : ''}/></svg>`;
export let VIEW_ICONS;
// beside Fit: the plate back in the middle of the view; beside Top: parts lying wholly off the
// plate brought back onto it
export const PLATE_ICON = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M12 6 21 10.5 12 15 3 10.5Z"/><path d="M12 9V12M10.5 10.5H13.5" stroke-width="1.6"/><path d="M12 15V19M9 17.5 12 19 15 17.5" /></svg>';
export const BRING_ICON = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><rect x="8" y="8" width="8" height="8" rx="1"/><path d="M2 12H6M4.5 10.5 6 12 4.5 13.5M22 12H18M19.5 10.5 18 12 19.5 13.5M12 2V6M10.5 4.5 12 6 13.5 4.5M12 22V18M10.5 19.5 12 18 13.5 19.5"/></svg>';
// beside Front: the turn rings on or off, the same switch as the panel's Turn rings button
export const RINGS_ICON = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><ellipse cx="12" cy="12" rx="9" ry="3.6"/><ellipse cx="12" cy="12" rx="3.6" ry="9"/><path d="M19 9.9 21.4 12 19 14.1" stroke-width="1.6"/></svg>';
export const ZOOM_LOCK_ICON = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="6.5"/><path d="M12 2.5V7.5M12 16.5V21.5M2.5 12H7.5M16.5 12H21.5"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/></svg>';
export let ringsIcon;
export let zoomLock = false;
export let zoomLockIcon;
const ZOOM_LOCK_TIP = 'Page center zoom lock: when on, zooming in or out always recenters on the build plate';
function paintZoomLock() {
  if (!zoomLockIcon) return;
  zoomLockIcon.classList.toggle('on', zoomLock);
  zoomLockIcon.setAttribute('aria-pressed', String(zoomLock));
}
export function setZoomLock(on = !zoomLock, quiet = false) {
  zoomLock = !!on;
  if (viewer) {
    viewer.zoomLock = zoomLock;
    if (zoomLock && !quiet) viewer.recenterOnPlate();
  }
  paintZoomLock();
  if (quiet) return;
  folders.remember('zoomlock', zoomLock).catch(() => {});
  status(zoomLock ? 'Page center zoom lock on: zooming in or out always recenters on the build plate.'
    : 'Page center zoom lock off: zooming aims at the pointer.');
}
export let views;

/** Parts wholly off the plate (beside it, or wholly under it) come back: each just inside the
 *  nearest edge, 5 mm in, or centred on an axis where it is wider than the plate; one undo step.
 *  Parts partly on the plate stay where they are. */
export function bringIn() {
  const hw = plate.w / 2, hd = plate.d / 2, M = 5;
  const moves = new Map();
  for (const p of doc.parts) {
    if (p.hidden || p.locked) continue;
    const b = worldBox(p);
    if (!b) continue;
    const offXY = b.max.x < -hw || b.min.x > hw || b.max.y < -hd || b.min.y > hd, under = b.max.z < 0;
    if (!offXY && !under) continue;
    const d = [0, 0, under ? -b.min.z : 0];
    if (offXY) [[0, 'x', hw], [1, 'y', hd]].forEach(([i, a, half]) => {
      const lo = b.min[a], hi = b.max[a], w = hi - lo;
      if (w > 2 * (half - M)) d[i] = -(lo + hi) / 2;
      else if (lo < -half + M) d[i] = -half + M - lo;
      else if (hi > half - M) d[i] = half - M - hi;
    });
    moves.set(p.id, d);
  }
  if (!moves.size) { status('Every shown part is at least partly on the plate: nothing to bring in.'); return; }
  const names = [...moves.keys()].map(id => doc.top(id).name);
  doc.update([...moves.keys()], `Bring ${moves.size > 1 ? moves.size + ' parts' : names[0]} onto the plate`, p => {
    const d = moves.get(p.id);
    p.xform.pos = p.xform.pos.map((v, i) => +(v + d[i]).toFixed(6));
    p.xform = snapped(p, p.xform);
  });
  status(`Brought onto the plate: ${names.join(', ')}.`);
}
export let cut;
export let pastBanner;

// ---- measure (T, View > Measure): there from the start, nothing to place first ----------------
// Clicks pick points on a part (a corner of the face when one is within 8 px) or on the plate;
// two points give the distance, in a readout under the menus and the status line, never by the
// part. A third click starts again. Esc clears the points, then ends it.
export let measureOn = false, mPts = [];
export let measureBox;
export let snapBar;
export function setMeasure(on) {
  measureOn = on; mPts = [];
  viewer.setMeasure([]);
  measureBox.style.display = on ? '' : 'none';
  if (on) { measureText(); status('Measure: click two points, on a part or the plate. Esc or T ends it.'); }
  else status('Measure off.');
}
export function measureText() {
  if (mPts.length < 2) { measureBox.replaceChildren(mPts.length ? 'Click the second point' : 'Click the first point'); return; }
  const d = mPts[1].clone().sub(mPts[0]), f = v => Math.abs(v).toFixed(2);
  measureBox.replaceChildren(h('b', {}, `${d.length().toFixed(2)} mm`), h('span', {}, `X ${f(d.x)}`), h('span', {}, `Y ${f(d.y)}`), h('span', {}, `Z ${f(d.z)}`));
  status(`Distance ${d.length().toFixed(2)} mm (X ${f(d.x)}, Y ${f(d.y)}, Z ${f(d.z)}).`);
}

export function measureClick(e) {
  const s = viewer.snapPoint(e);
  if (!s) return;
  if (mPts.length >= 2) mPts = [];
  mPts.push(s.point);
  viewer.setMeasure(mPts);
  measureText();
}

// The view needs WebGL. A browser that refuses it (often after a driver reset on resume
// from sleep) would otherwise leave a page that looks ready and does nothing.
export let viewer;
export let stereo;
export function setStereo(on) {
  stereo.enable(on);
  status(on ? `Stereo on: windows at ${STEREO_SCALES.find(s => s[0] === stereo.set.scale)[0]} scale. View > Stereo settings to change it.` : 'Stereo off.');
}
export function showStereoPop() {
  const save = () => { folders.remember('stereo', stereo.set).catch(() => {}); if (stereo.on) stereo.layout(); };
  gridPop.style.display = '';
  gridPop.replaceChildren(h('h3', {}, 'Stereo'),
    ui.tip(h('div', { class: 'sub' }, 'Scale windows'), 'Whole fractions of half the screen, in device pixels: the picture is drawn at exactly that size'),
    seg(STEREO_SCALES.map(([k]) => [k, k]), stereo.set.scale, v => { stereo.set.scale = v; save(); }),
    h('div', { class: 'row' }, button(stereo.on ? 'Stereo off' : 'Stereo on', () => { setStereo(!stereo.on); showStereoPop(); }, { small: true }), button('Done', () => showGridPop(false), { small: true })));
}
export let lostTimer = 0;
/** The Rotation heading is the rings' switch: lit while they show, until pressed again. */
// the same switch in two places: the panel button and the icon under the view buttons. The
// panel button is rebuilt on every render, so the latest one is remembered and lit from here.
export let ringsBtnEl = null;
// why the rings cannot show right now ('' when they can): both switches go grey and say so,
// instead of lighting while nothing appears in the view
export let ringsWhy = '';
const RINGS_TIP = 'Rotation rings on or off: drag a ring to turn the part. Holding R shows them too';
export function setRingsWhy(why) {
  ringsWhy = why;
  paintRings();
}
function paintRings() {
  for (const b of [ringsBtnEl, ringsIcon]) {
    if (!b) continue;
    const lit = rotateOn && !ringsWhy;
    b.classList.toggle(b === ringsIcon ? 'on' : 'go', lit);
    b.classList.toggle('off', !!ringsWhy);
    b.setAttribute('aria-pressed', String(lit));
    b.setAttribute('aria-disabled', String(!!ringsWhy));
    b.title = ringsWhy || (b === ringsIcon ? RINGS_TIP : 'Shows the rotation rings in the view until pressed again (holding R shows them too). Drag a ring to turn the part; the boxes above turn it by typed degrees.');
  }
}
export function toggleRings(on = !rotateOn) {
  if (ringsWhy) { status(ringsWhy); return; }
  rotateOn = on;
  viewer.setRings(rotateOn);
  paintRings();
}
/** The panel's rotation rings switch: a full button with the rings' icon, pressed while they show
 *  (a check mark and the pressed fill, never color alone); grey with its reason while they cannot. */
export function ringsButton() {
  const b = h('button', { type: 'button', class: 'btn small ringsbtn', onclick: () => toggleRings() });
  const icon = h('span', { class: 'ico' });
  icon.innerHTML = RINGS_ICON;
  b.append(icon, 'Rotation');
  ringsBtnEl = b;
  paintRings();
  return b;
}
export function set_gridOn(v) { gridOn = v; }
export function set_mPts(v) { mPts = v; }
export function set_ringsHeld(v) { ringsHeld = v; }

export function start1() {

view = h('div', { id: 'view' });
// how many parts are selected, faint at the top right of the view (only when more than one)
selCount = h('div', { class: 'selcount', style: 'display:none', 'aria-live': 'polite' });
dropHint = h('div', { class: 'drop' }, h('b', {}, 'Add a shape, or drop an STL, 3MF, OBJ, STEP or a picture here'), 'Right drag orbits, middle drag pans, wheel zooms. Nothing leaves this computer.');
cutBox = h('span', { class: 'cut' });
cutBtn = button('Cut here', () => cutParts(), { small: true, title: 'Split the selected parts at this cut: two closed parts each' });
cutBtn.style.display = 'none';
cutSeg = seg([['off', 'Off'], ['x', 'X'], ['y', 'Y'], ['z', 'Z']], 'off', v => setCut(v === 'off' ? null : v));
VIEW_ICONS = {
  iso: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  top: cube('top'),
  // front: seen face on, the top just showing above it
  front: '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M4 9 7 5H17L20 9Z"/><path d="M4 9H20V20H4Z" fill="currentColor"/></svg>',
  left: cube('front'), right: cube('right'),
  // bottom: the top icon turned over
  bottom: cube('top').replace('<svg ', '<svg style="transform:scaleY(-1)" '),
};
ringsIcon = (() => {
  const b = h('button', { type: 'button', class: 'viewbtn side r3', 'aria-label': 'Rotation',
    title: RINGS_TIP, onclick: () => toggleRings() });
  b.innerHTML = RINGS_ICON;
  return b;
})();
zoomLockIcon = (() => {
  const b = h('button', { type: 'button', class: 'viewbtn side r4', 'aria-label': 'Page center zoom lock',
    'aria-pressed': 'false', title: ZOOM_LOCK_TIP, onclick: () => setZoomLock() });
  b.innerHTML = ZOOM_LOCK_ICON;
  return b;
})();
views = h('div', { class: 'overlay tl' },
  ...[['iso', 'Fit (F)'], ['top', 'Top'], ['front', 'Front'], ['left', 'Left'], ['right', 'Right'], ['bottom', 'Bottom']].map(([k, l]) => {
    const b = h('button', { type: 'button', class: 'viewbtn', title: l, 'aria-label': l, onclick: () => viewer.view(k, k === 'iso' ? sel : []) });
    b.innerHTML = VIEW_ICONS[k];
    return b;
  }),
  (() => { const b = h('button', { type: 'button', class: 'viewbtn side r1', title: 'Plate to the middle: the whole plate in the middle of the view', 'aria-label': 'Plate to the middle', onclick: () => { viewer.viewPlate(); status('The plate is back in the middle of the view.'); } }); b.innerHTML = PLATE_ICON; return b; })(),
  (() => { const b = h('button', { type: 'button', class: 'viewbtn side r2', title: 'Bring in: parts lying wholly off the plate are moved back onto it', 'aria-label': 'Bring parts onto the plate', onclick: () => bringIn() }); b.innerHTML = BRING_ICON; return b; })(),
  ringsIcon, zoomLockIcon);
cutSeg.title = 'Cut the view open along X, Y or Z';
cut = h('div', { class: 'overlay cutbar' }, cutSeg, cutBox, cutBtn);
pastBanner = h('div', { class: 'banner', style: 'display:none' });
measureBox = h('div', { class: 'measurebox', style: 'display:none', role: 'status' });
snapBar = h('div', { class: 'snapbar', style: 'display:none' });
}

export function start2() {
try { viewer = new Viewer(view); }
catch (e) {
  showFatal('The browser will not give this page 3D graphics. That usually follows a graphics driver reset, often on resume from sleep. Close every window of the browser, open it again, then reload.');
  throw e;
}
view.viewer = viewer;   // for the browser test
viewer.zoomLock = zoomLock;
folders.recall('zoomlock').then(v => { if (typeof v === 'boolean') setZoomLock(v, true); }).catch(() => {});

// ---- stereo (View > Stereo): for phone goggles and headsets; see stereo.js -------------------------
stereo = new Stereo(app, viewer);
folders.recall('stereo').then(v => { if (v && typeof v === 'object') stereo.set = { ...stereo.set, ...v }; }).catch(() => {});
viewer.onContext = ok => {
  clearTimeout(lostTimer);
  if (ok) { fatal.style.display = 'none'; status('The 3D view is back.'); return; }
  status('The graphics driver reset. Waiting for the 3D view to come back.');
  lostTimer = setTimeout(() => showFatal('The 3D view did not come back after a graphics driver reset. '
    + (project ? 'Every step is already in the project folder. ' : 'Save as a project first, or the parts go with the reload. ')
    + 'If reloading does not bring it back, close every window of the browser and open it again.'), 4000);
};
}
