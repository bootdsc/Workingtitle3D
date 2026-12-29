// The page itself: view and panel layout, flyouts, the color list, the status line, the busy bar.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import * as folders from '../folders.js';
import { gridPop, keyStrip, keyStripOn, keysCard, menubar, path3dOn, set_keyStripOn, set_path3dOn } from './commands.js';
import { pickProjectFolder } from './files.js';
import { doc, setSel } from './docsync.js';
import { renderInspector } from './inspector.js';
import { addShape, renderParts } from './parts.js';
import { drawing, pathFly, placePathFly, renderPathFly, startPath, stopPath } from './path.js';
import { pool } from './pool.js';
import { COLORS, DEFAULT_COLOR, MOVE_STEPS, OLD_GRAY, SHAPES, building, colorName } from './state.js';
import { cut, dropHint, measureBox, pastBanner, selCount, setDisplayMode, snapBar, view, views, vrMenu } from './viewtools.js';
const { h, button, seg, card } = ui;

export let moveStep = 1;   // mm per arrow press, drag snap and size handle; picked bottom left of the view

// ---- flyouts: lists that open to the left of the panel, over the view ---------------------------
// The panel never grows or jumps when one opens. Each lines up with what opened it and stays
// inside the window; a long one scrolls inside itself.
export function flyout(cls) {
  const el = h('div', { class: 'card flyout ' + cls, style: 'display:none', role: 'dialog' });
  document.body.append(el);
  return el;
}
export function placeFlyout(el, anchor) {
  const side = aside.getBoundingClientRect();
  el.style.display = '';
  // side by side from the panel leftward: the parts list, the Path list, the color list; never one under another
  const order = [partFly, pathFly, colorFly].filter(f => f === el || f.style.display !== 'none');
  const prev = order[order.indexOf(el) - 1];
  const edge = prev ? prev.getBoundingClientRect().left : side.left;
  el.style.right = Math.max(4, innerWidth - edge + 6) + 'px';
  // every list starts at the same height: under the floating header, so its buttons stay
  // reachable (lining up with what opened it put each at a different height)
  const want = Math.max(side.top + 4, header.getBoundingClientRect().bottom + 6);
  const floor = want;
  el.style.maxHeight = (innerHeight - floor - 6) + 'px';
  const hgt = el.offsetHeight;
  el.style.top = Math.max(floor, Math.min(want, innerHeight - hgt - 6)) + 'px';
}
export let colorFly;
export let colorFor = null;   // {anchor, current, onpick} while open
export function openColors(anchor, current, onpick) {
  colorFor = { anchor, current, onpick };
  const cur = (current || '').toLowerCase() === OLD_GRAY ? DEFAULT_COLOR : (current || DEFAULT_COLOR).toLowerCase();
  const pick = hex => { closeColors(); onpick(hex === DEFAULT_COLOR ? '' : hex); };
  const list = h('div', { class: 'clist', role: 'listbox', 'aria-label': 'Colors' }, ...COLORS.map(([name, hex]) => {
    const on = hex === cur;
    return h('button', { type: 'button', class: 'citem' + (on ? ' on' : ''), role: 'option', 'aria-selected': String(on), onclick: () => pick(hex) },
      h('span', { class: 'ctick' }, on ? '✓' : ''), h('span', { class: 'chip', style: `background:${hex}` }), name + (hex === DEFAULT_COLOR ? ' (default)' : ''));
  }));
  const hexIn = h('input', { type: 'text', class: 'hex-in', value: COLORS.some(c => c[1] === cur) ? '' : cur, placeholder: '#rrggbb', spellcheck: 'false', 'aria-label': 'Hex color' });
  hexIn.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') hexIn.blur(); if (e.key === 'Escape') closeColors(true); });
  hexIn.addEventListener('change', () => { const v = hexIn.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(v)) pick((v[0] === '#' ? v : '#' + v).toLowerCase()); else hexIn.classList.add('bad'); });
  colorFly.replaceChildren(h('h3', {}, 'Color', h('span', { class: 'grow' }), button('Close', () => closeColors(true), { small: true })), list, h('div', { class: 'hexrow' }, 'Hex', hexIn));
  placeFlyout(colorFly, anchor);
  (list.querySelector('.on') || list.firstChild).focus({ preventScroll: true });
  list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}
export function closeColors(refocus = false) {
  if (!colorFor) return;
  const a = colorFor.anchor;
  colorFor = null;
  colorFly.style.display = 'none';
  if (refocus && a.isConnected) a.focus();
}

/** One button, "Color" with a chip of the current color, that opens the list. */
export function colorPicker(current, onpick) {
  const chip = (current || '').toLowerCase() === OLD_GRAY ? DEFAULT_COLOR : (current || DEFAULT_COLOR);
  const b = h('button', { type: 'button', class: 'btn colorbtn', 'aria-haspopup': 'listbox', title: `Color: ${colorName(current)}. Click to pick another` },
    h('span', { class: 'chip', style: `background:${chip}` }), 'Color');
  b.addEventListener('click', () => { if (colorFor?.anchor === b) closeColors(); else openColors(b, current, onpick); });
  // the panel redraws after a pick: an open list moves to the new button
  if (colorFor) requestAnimationFrame(() => { if (colorFor && b.isConnected) { colorFor.anchor = b; placeFlyout(colorFly, b); } });
  return b;
}
export let app;
export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
export let importInput;
export let projInput;
export let projBtn;
export let header;
export let exitVrBtn;
export let pathBtn;
export let shapeGrid;
export let stepCard;
export let inspector;
export let shapeOpts;
export let partOpts;
export let partsHint;
export let shapesCard;
export let panes;
export let curTab = 'shapes';
export let tabs;
export let keysTabBtn;
export let keysTab = false;   // View > Key bindings shows the third tab
export function setKeysTab(on) {
  keysTab = on;
  keysTabBtn.style.display = on ? '' : 'none';
  folders.remember('keystab', on).catch(() => {});
  if (on) showTab('keys'); else if (curTab === 'keys') showTab('shapes');
}
export let panelScaleOn = false;   // View > Scale (%) in panel: hidden by default to declutter Transform, never removed
export function setPanelScale(on) {
  panelScaleOn = !!on;
  folders.remember('panelscale', panelScaleOn).catch(() => {});
  renderInspector();
  status(panelScaleOn ? 'Scale (%) shown in the right-hand panel.' : 'Scale (%) hidden (redisplay under View > Scale (%) in panel).');
}
export let tabJustSet = false;
export function showTab(v) {
  if (v === curTab) return;
  curTab = v;
  tabJustSet = true;
  tabs.set(v);
  for (const [k, el] of Object.entries(panes)) el.style.display = k === v ? '' : 'none';
  renderParts();
  renderInspector();
}
export let partFly;
export let partList;
export let partPanelList;   // the same list inside the Parts tab, in the slot the shapes take on Shape tools
export let partsHead;
export let partFlyBtn;
export let partFlyOpen = false;
export function openPartList(on) {
  partFlyOpen = on;
  partFly.style.display = on ? '' : 'none';
  if (partFlyBtn) { partFlyBtn.setAttribute('aria-pressed', String(on)); partFlyBtn.classList.toggle('go', on); }
  if (on) { renderParts(); placeFlyout(partFly, null); }
  placePathFly();   // the Path and color lists move beside the parts list, and back when it shuts
}
/** Up and down walk a parts list's rows. */
function walkRows(e, list) {
  const rows = [...list.querySelectorAll('.prow')], i = rows.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault(); e.stopPropagation();
  rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
}
export let fold;
export let aside;
export let moveBtns;
export let moveCol;
export function setMoveStep(v) {
  moveStep = v;
  moveBtns.forEach((b, i) => b.classList.toggle('on', MOVE_STEPS[i] === v));
  status(`Moves go in ${v} mm steps. Shift + arrow: ${+(v * 10).toFixed(2)} mm.`);
  renderInspector();
}
export let statusMsg;
export let autosaveNote;
export let footer;
export let busyTimer = 0;
export function busyCheck() {
  let on = /\.\.\.$/.test(statusMsg.textContent);
  try { on ||= [...pool.jobs.values()].some(j => !j.chore) || building.size > 0; } catch { /* still starting up */ }
  clearTimeout(busyTimer);
  if (on) busyTimer = setTimeout(() => footer.classList.add('busy'), 150);   // not for blinks of work
  else footer.classList.remove('busy');
}
export let fatal;
export function showFatal(text) {
  fatal.replaceChildren(h('p', { class: 'err' }, text), button('Reload', () => location.reload()));
  fatal.style.display = '';
}

export function status(text, error = false) {
  statusMsg.textContent = text;
  busyCheck();
  statusMsg.className = 'msg' + (error ? ' err' : '');
}

export function start1() {

// the color list: opened by the color's name in the panel, closed by a pick, Esc, a click elsewhere
colorFly = flyout('colorfly');
document.addEventListener('pointerdown', e => { if (colorFor && !colorFly.contains(e.target) && !colorFor.anchor.contains(e.target)) closeColors(); });
// up and down walk the list
for (const fly of [colorFly]) fly.addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.stopPropagation(); closeColors(true); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...fly.querySelectorAll('.citem')], i = items.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault(); e.stopPropagation();
  items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
});

// no browser right-click menu over the app (a right drag to orbit that starts over a button or a
// list opened it); text and number boxes keep it, for copy and paste
document.addEventListener('contextmenu', e => { if (!e.target.closest?.('input, textarea, [contenteditable=true]')) e.preventDefault(); });

// a hex box selects all on focus, so typing replaces the old value (as the number boxes do)
document.addEventListener('focusin', e => { if (e.target.matches?.('.hex-in')) setTimeout(() => e.target.select(), 0); });
}

export function start2() {

// ---- layout -------------------------------------------------------------------------------
app = document.getElementById('app');
importInput = h('input', { type: 'file', accept: ['.stl', '.obj', '.3mf', '.step', '.stp', '.wt3d', ...IMAGE_EXT].join(','), multiple: true, style: 'display:none' });
projInput = h('input', { type: 'file', accept: '.wt3d', style: 'display:none' });
// the project's name and whether it is saved: words only, nothing to click (File holds the actions)
// (the project's name lives in the window title; there is no name box in the view)
projBtn = button('Save as project', () => pickProjectFolder(), { small: true });
}

export function start3() {
exitVrBtn = button('Exit VR', () => setDisplayMode('2d'), { small: true, go: true, title: 'Return to Standard 2D browser view' });
exitVrBtn.classList.add('exitvr');
exitVrBtn.style.display = 'none';
header = h('header', {},
  menubar,
  exitVrBtn,
  h('span', { class: 'popwrap' }, gridPop),
  h('span', { class: 'spacer' }), projBtn, importInput, projInput);

// Path: lit while it is in use (a second press closes it)
pathBtn = button('Path', () => { if (drawing) { stopPath(); status('Path closed.'); } else startPath(); }, { title: 'Draw lines, arcs, circles and rectangles by clicking, on the plate or a face (P)' });
// every shape in the shared table (src/core/shapes.js), then Path
const SHAPE_TIPS = { thread: 'Add a threaded rod (metric, with print clearance); tick For a hole to cut a thread into a part',
  bolt: 'Add a hex bolt, head down on the plate (metric, with print clearance)', nut: 'Add a hex nut (metric, with print clearance)' };
// logical 3-column shape grid: basic solids, angled/hollow, curves/paths, hardware, text
const SHAPE_ORDER = ['box', 'cylinder', 'sphere', 'cone', 'wedge', 'tube', 'torus', 'fillet', 'path', 'bolt', 'nut', 'thread', 'text'];
const orderedShapes = [...SHAPE_ORDER.filter(k => k === 'path' || k in SHAPES), ...Object.keys(SHAPES).filter(k => !SHAPE_ORDER.includes(k))];
shapeGrid = h('div', { class: 'shapes' }, ...orderedShapes.map(k => {
  if (k === 'path') return pathBtn;
  return button(k[0].toUpperCase() + k.slice(1), () => addShape(k), { title: SHAPE_TIPS[k] || `Add a ${k} on the plate` });
}));
stepCard = h('div');
inspector = h('div', { class: 'inspector', style: 'display:none' });
}

export function start4() {

// one panel on the right, full height, tabs at the very top, each tab scrolls:
// Shape tools (the shapes to add, then the selected part's options, so a new part is edited
// without changing tab) and Parts (the selected part's options and the tool step; the parts
// list opens beside the panel, to its left, over the view). The one options element moves to
// whichever tab is showing.
shapeOpts = h('div', { class: 'card shapeopts', style: 'display:none' });
partOpts = h('div', { class: 'card shapeopts', style: 'display:none' });
// the top slot of each tab is one height: Shape tools holds the shapes, Parts the parts list, so
// the part's options below start at the same place on both tabs and never move between them.
// The large list beside the panel opens only from its button (or Parts pressed again).
partPanelList = h('div', { class: 'parts', role: 'listbox', 'aria-label': 'Parts', 'aria-multiselectable': 'true' });
const partAllBtn = button('All', () => setSel(doc.parts.filter(p => !p.hidden).map(p => p.id)), { small: true, title: 'Select every shown part (Ctrl+A)' });
const partNoneBtn = button('None', () => setSel([]), { small: true, title: 'Select nothing (Esc)' });
partFlyBtn = button('Large list', () => openPartList(!partFlyOpen), { small: true, title: 'Open the parts list beside the panel, over the view' });
partFlyBtn.setAttribute('aria-pressed', 'false');
partsHead = h('span', {}, 'Parts');
partsHint = h('div', { class: 'card topslot partslot' }, h('h3', {}, partsHead, h('span', { class: 'grow' }), partAllBtn, partNoneBtn, partFlyBtn), partPanelList);
shapesCard = card('Shapes', shapeGrid);
shapesCard.classList.add('topslot');
// the parts slot takes the shapes card's height (measured while Shape tools shows)
new ResizeObserver(() => { const hgt = shapesCard.offsetHeight; if (hgt > 0) partsHint.style.height = hgt + 'px'; }).observe(shapesCard);
panes = { shapes: h('div', { class: 'pane' }, shapesCard, shapeOpts),
  parts: h('div', { class: 'pane', style: 'display:none' }, partsHint, partOpts),
  keys: h('div', { class: 'pane', style: 'display:none' }, keysCard()) };
tabs = seg([['shapes', 'Shape tools'], ['parts', 'Parts'], ['keys', 'Keys']], 'shapes', v => showTab(v));
keysTabBtn = tabs.querySelector('[data-v="keys"]');
keysTabBtn.style.display = 'none';
folders.recall('keystab').then(v => { if (v) { keysTab = true; keysTabBtn.style.display = ''; } });
folders.recall('path3d').then(v => { if (v) { set_path3dOn(true); if (drawing) renderPathFly(); renderInspector(); panes.keys.replaceChildren(keysCard()); } }).catch(() => {});
folders.recall('keystrip').then(v => { if (v) { set_keyStripOn(true); keyStrip.style.display = ''; } }).catch(() => {});
folders.recall('panelscale').then(v => { if (v) { panelScaleOn = true; renderInspector(); } }).catch(() => {});
tabs.classList.add('tabs');
tabs.addEventListener('click', e => {
  if (app.classList.contains('folded')) fold.click();
  // the large parts list opens only from its own button in the Parts card, never from the tab
  tabJustSet = false;
});

// the parts list: beside the panel, open while the Parts tab is (its Close shuts it; the tab
// or the Parts list button opens it again). Picking in the view marks the row and scrolls to it.
partFly = flyout('partfly');
partList = h('div', { class: 'parts', role: 'listbox', 'aria-label': 'Parts', 'aria-multiselectable': 'true' });
partFly.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.target.closest('input')) { e.stopPropagation(); openPartList(false); tabs.querySelector('[data-v="parts"]')?.focus(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  walkRows(e, partList);
});
partPanelList.addEventListener('keydown', e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') walkRows(e, partPanelList); });
window.addEventListener('resize', () => { if (partFlyOpen) placeFlyout(partFly, null); placePathFly(); });
// the arrow rolls the panel up to its tab row, and the view takes the width
fold = h('button', { class: 'fold', title: 'Roll the panel up' }, '▴');
fold.onclick = () => {
  const up = app.classList.toggle('folded');
  fold.textContent = up ? '▾' : '▴';
  fold.title = up ? 'Roll the panel down' : 'Roll the panel up';
};
aside = h('aside', {}, h('div', { class: 'tabrow' }, tabs, fold), panes.parts, panes.shapes, panes.keys);
}

export function start5() {
// move step: one column of buttons, bottom left
moveBtns = MOVE_STEPS.map(v => h('button', { type: 'button', class: 'movestep' + (v === moveStep ? ' on' : ''),
  title: `Move in ${v} mm steps (arrows, drag)`, onclick: () => setMoveStep(v) }, v < 0.1 ? v.toFixed(2) : v.toFixed(1)));
moveCol = h('div', { class: 'overlay bl' }, h('span', { class: 'lbl' }, 'mm'), ...moveBtns);
// status: one thin line along the bottom of the view, no bar
statusMsg = h('span', { class: 'msg' }, 'Ready.');
// busy: a barber pole beside the status that keeps moving while any work runs. It is a CSS
// animation, drawn by the browser's compositor, so it keeps moving even when the page itself is
// held up by a long job (the moment something stops it is the moment to worry).
// a line of text, not a button: quiet, at the bottom right of the view, while there is work and
// nothing keeps it; a click starts saving (the same as Save as project)
autosaveNote = h('a', { class: 'autosave-note', href: '#', style: 'display:none', title: 'Name the project; every step is then kept as you work' }, 'Auto save is turned off, click here to enable');
autosaveNote.addEventListener('click', e => { e.preventDefault(); pickProjectFolder(); });
footer = h('footer', {}, statusMsg, h('span', { class: 'busybar', role: 'progressbar', 'aria-label': 'Working' }, h('i')), autosaveNote);
fatal = h('div', { class: 'fatal', style: 'display:none' });
view.append(header, dropHint, views, vrMenu, cut, moveCol, pastBanner, measureBox, snapBar, fatal, keyStrip, footer, selCount);
app.append(view, aside);
}
