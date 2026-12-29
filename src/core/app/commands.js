// Menus, the grid and accessibility panels, the keys list and every key and drop handler.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import tools from 'virtual:tools-ui';
import * as ui from '../ui.js';
import * as folders from '../folders.js';
import { SCHEMES, closeFloat, customTheme, floatEl, scheme, setScheme, setTips, showBackdropPanel, showPlatePicPanel, showThemeBuilder, tipsOn } from './appearance.js';
import { alignLit, doc, redo, rewound, sel, setSel, set_alignLit, undo } from './docsync.js';
import { exportDialog, exportModel, importFiles, lastProject, newProject, openProject, pickProjectFolder, renameProject, reopenLast, saveProjectFile } from './files.js';
import { buildFrame, editFrame, frame, frameBack, frameEnter, frameToEdit, setFrameMode, setFramePlate, showFrame, toggleFrameLock } from './frame3d.js';
import { hdrag } from './handles.js';
import { endPast, past, renderInspector } from './inspector.js';
import { arrangeParts, arraySel, endLayFlat, flatPick, layFlatNext, mirrorCopySel, rebaseZeroSel, startLayFlat } from './parts.js';
import { cancelPlace, clipboard, commitPlace, copySel, deleteSel, dropToPlate, duplicateSel, endFaceSnap, facePlane, fsnap, groupSel, hideSel, mirrorSel, nudge, paste, placing, setHole, showAll, startFaceSnap, startSlidePick, toggleLock, ungroupSel } from './parts.js';
import { clearPiece, drawing, eraseLog, eraseUndo, finishPiece, pointBack, renderPathFly, setPathTool, startPath, stopPath } from './path.js';
import { closeColors, colorFor, importInput, keysTab, moveStep, panelScaleOn, panes, setKeysTab, setPanelScale, status } from './shell.js';
import { project } from './state.js';
import { cancelStep, endScene, sceneStep, startScene, step } from './steps.js';
import { faultsOn, gridOn, mPts, measureOn, measureText, openVRMenu, ringsHeld, rotateOn, setFaults, setMeasure, setStereo, setZoomLock, set_gridOn, set_mPts, set_ringsHeld, showStereoPop, stereo, toggleVR, view, viewer, vrMenuOpen, zoomLock } from './viewtools.js';
import { cancelWrap, wrap, wrapPick } from './wrap.js';
const { h, button, card } = ui;

export const APP_VERSION = typeof __WT3D_VERSION__ !== 'undefined' ? __WT3D_VERSION__ : '0.4.3';

export function showAboutDialog() {
  document.querySelectorAll('dialog.aboutdlg').forEach(x => x.remove());
  showGridPop(false);
  const licBox = h('pre', { class: 'licbox', style: 'display:none' });
  const d = h('dialog', { class: 'aboutdlg' },
    h('h3', {}, 'About Workingtitle3D'),
    ui.kv([
      ['Version', APP_VERSION],
      ['Community', h('a', { href: 'https://cyberdeck.cafe', target: '_blank', rel: 'noopener noreferrer' }, 'cyberdeck.cafe')],
      ['Source', h('a', { href: 'https://github.com/bootdsc/Workingtitle3D', target: '_blank', rel: 'noopener noreferrer' }, 'github.com/bootdsc/Workingtitle3D')],
      ['Licence', 'AGPL-3.0-or-later'],
    ]),
    licBox,
    h('div', { class: 'row' },
      button('Licences', () => {
        const show = licBox.style.display === 'none';
        if (show && !licBox.textContent) licBox.textContent = document.getElementById('licences')?.textContent?.trim() || '';
        licBox.style.display = show ? '' : 'none';
      }),
      button('OK', () => { d.close(); d.remove(); }, { go: true })));
  d.addEventListener('cancel', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) { d.close(); d.remove(); } });
  document.body.append(d);
  d.showModal();
  status(`Workingtitle3D v${APP_VERSION} — cyberdeck.cafe`);
}

export let plate = { w: 600, d: 600, every: 1 };   // the grid, for this session
// the printer: its build volume {w, d, h} (null: none set) and the overhang angle, both kept on
// this computer. Bed sizes only, no printer names: most beds are one of these.
export let bed = null, overhangsOn = false, overhangDeg = 45;
export const BEDS = [[180, 180, 180], [220, 220, 250], [256, 256, 256], [300, 300, 300], [350, 350, 350]];
const bedText = b => `${+b.w.toFixed(1)} x ${+b.d.toFixed(1)}${b.h > 0 ? ` x ${+b.h.toFixed(1)}` : ''} mm`;
export function setBed(b, quiet = false) {
  bed = b && b.w > 0 && b.d > 0 ? { w: b.w, d: b.d, h: b.h > 0 ? b.h : 0 } : null;
  viewer.setBed(bed);
  renderInspector();
  if (quiet) return;
  folders.remember('bed', bed).catch(() => {});
  status(bed ? `Printer bed ${bedText(bed)}: dashed on the plate; the panel says when a part reaches past it.` : 'No printer bed set.');
}
export function setOverhangs(on, deg = overhangDeg, quiet = false) {
  overhangsOn = !!on; overhangDeg = Math.min(89, Math.max(1, deg));
  viewer.setOverhangs(overhangsOn ? overhangDeg : null);
  if (quiet) return;
  folders.remember('overhang', { on: overhangsOn, deg: overhangDeg }).catch(() => {});
  status(overhangsOn ? `Overhangs past ${overhangDeg} deg from upright are striped. They face down: the Bottom view shows them.` : 'Overhangs off.');
}
export let gridPop;
export function showGridPop(on) {
  gridPop.style.display = on ? '' : 'none';
  if (!on) return;
  const set = (k, v) => { plate = { ...plate, [k]: v }; viewer.setPlate(plate); status(`Grid ${+plate.w.toFixed(2)} x ${+plate.d.toFixed(2)} mm, a line every ${+plate.every.toFixed(2)} mm.`); };
  gridPop.replaceChildren(h('h3', {}, 'Grid'),
    ui.numfield('Width', plate.w, 'mm', v => set('w', v), { min: 0.1, step: 10, lazy: true, digits: 1 }),
    ui.numfield('Depth', plate.d, 'mm', v => set('d', v), { min: 0.1, step: 10, lazy: true, digits: 1 }),
    ui.numfield('Line every', plate.every, 'mm', v => set('every', v), { min: 0.01, step: 1, lazy: true, digits: 2 }),
    h('div', { class: 'note' }, 'Kept for this session.'),
    h('h3', {}, 'Printer'),
    ui.tip(h('div', { class: 'row wrap' }, ...BEDS.map(([w, d, z]) => {
      const on = bed && bed.w === w && bed.d === d && bed.h === z;
      const b = button(`${w}`, () => { setBed({ w, d, h: z }); showGridPop(true); }, { small: true, title: `${w} x ${d} mm, ${z} mm high` });
      b.setAttribute('aria-pressed', String(!!on));   // pressed shows a check mark (theme.css)
      return b;
    }), (() => { const b = button('None', () => { setBed(null); showGridPop(true); }, { small: true, title: 'No bed: nothing is checked' }); b.setAttribute('aria-pressed', String(!bed)); return b; })()),
    'Common bed sizes, width x depth in mm; type your own below'),
    ...['w', 'd', 'h'].map((k, i) => ui.numfield(['Bed width', 'Bed depth', 'Bed height'][i], bed ? bed[k] || null : null, 'mm',
      v => { setBed({ w: 220, d: 220, h: 250, ...bed, [k]: v }); showGridPop(true); }, { min: 1, step: 10, lazy: true, digits: 1 })),
    ui.tip(ui.numfield('Overhang past', overhangDeg, 'deg', v => { setOverhangs(overhangsOn, v); showGridPop(true); }, { min: 1, max: 89, step: 5, lazy: true, digits: 0 }),
      'From upright: a wall is 0, a flat ceiling 90. 45 is where most prints start to need supports.'),
    ui.check('Show overhangs', overhangsOn, v => setOverhangs(v)),
    h('div', { class: 'note' }, 'The bed and the angle are kept on this computer.'),
    h('div', { class: 'row' }, button('Done', () => showGridPop(false), { small: true })));
}
// View > Accessibility...: settings for how the app is worked, remembered on this computer. It
// shares the Grid panel's place under the menus (one of them shows at a time).
export let zoomSpeed = 5, zoomHold = true;
export function showAccessPop() {
  gridPop.style.display = '';
  gridPop.replaceChildren(h('h3', {}, 'Accessibility'),
    ui.tip(ui.slider('Scroll to zoom speed', zoomSpeed, '', { min: 1, max: 10, step: 1 },
      v => { zoomSpeed = viewer.zoomSpeed = v; },
      v => { folders.remember('zoomspeed', v).catch(() => {}); status(`Scroll to zoom speed ${v} (5 is the usual).`); }),
    'How far one notch of the wheel zooms: 1 is a fine creep, 10 twice the usual'),
    h('div', { class: 'note' }, '5 is the usual speed.'),
    ui.tip(ui.check('Steady zoom point', zoomHold, v => {
      zoomHold = viewer.zoomHold = v;
      folders.remember('zoomhold', v).catch(() => {});
      status(v ? 'Steady zoom point on: one roll of the wheel keeps aiming at the point it started on.'
        : 'Steady zoom point off: each notch aims where the pointer is now.');
    }), 'One roll of the wheel keeps aiming at the point the first notch found, so a surface coming closer cannot walk the aim sideways'),
    ui.tip(ui.check('Page center zoom lock', zoomLock, v => setZoomLock(v)),
      'Whenever you zoom in or zoom out, instantly recenter on the dead center of the build plate'),
    h('div', { class: 'row' }, button('Done', () => showGridPop(false), { small: true })));
}

// ---- menu bar: File, Edit, View ---------------------------------------------------------------
// items: [label, action, {key, tip, on: () => checked, off: () => disabled}] or '-' for a rule.
// A ticked item shows a tick mark, so the state never rests on color.
export let openMenu = null;
export function closeMenus() { if (openMenu) { openMenu.classList.remove('open'); openMenu = null; } }
export function menu(title, items) {
  const list = h('div', { class: 'mlist', role: 'menu' });
  const head = h('button', { type: 'button', class: 'mtitle', 'aria-haspopup': 'true' }, title);
  const el = h('div', { class: 'menu' }, head, list);
  const fill = () => list.replaceChildren(...items.map(it => {
    if (it === '-') return h('div', { class: 'mrule' });
    const [lab, act, o = {}] = it;
    const label = typeof lab === 'function' ? lab() : lab;
    const b = h('button', { type: 'button', class: 'mitem', role: o.on ? 'menuitemcheckbox' : 'menuitem', title: o.tip || '' },
      h('span', { class: 'mtick' }, o.on ? (o.on() ? '\u2713' : '') : ''), h('span', { class: 'mlabel' }, label), h('span', { class: 'mkey' }, o.key || ''));
    if (o.on) b.setAttribute('aria-checked', String(!!o.on()));
    // greyed, never removed: why it is off goes in its tip (shown when tooltips are on)
    const why = o.off?.();
    b.disabled = !!why;
    if (why) b.dataset.tip = typeof why === 'string' ? why : (o.why || 'Not available with this selection');
    b.onclick = () => { closeMenus(); act(); };
    return b;
  }));
  const focusItem = d => { const items = [...list.querySelectorAll('.mitem:not(:disabled)')], i = items.indexOf(document.activeElement); items[i < 0 ? (d > 0 ? 0 : items.length - 1) : (i + d + items.length) % items.length]?.focus(); };
  head.onclick = e => {
    e.stopPropagation();
    const was = openMenu === el;
    closeMenus();
    if (vrMenuOpen) openVRMenu(false);
    if (!was) { fill(); el.classList.add('open'); openMenu = el; if (e.detail === 0) focusItem(1); }   // opened from the keyboard: into the list
  };
  head.onmouseenter = () => { if (openMenu && openMenu !== el) { closeMenus(); fill(); el.classList.add('open'); openMenu = el; } };
  // keyboard: down opens and walks the list, up walks back, left and right go to the next menu, Esc closes
  el.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      if (openMenu !== el) { closeMenus(); fill(); el.classList.add('open'); openMenu = el; }
      focusItem(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Escape' && openMenu === el) { e.preventDefault(); e.stopPropagation(); closeMenus(); head.focus(); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && openMenu === el) {
      e.preventDefault(); e.stopPropagation();
      const heads = [...document.querySelectorAll('.menubar .mtitle')], i = heads.indexOf(head);
      const n = heads[(i + (e.key === 'ArrowRight' ? 1 : heads.length - 1)) % heads.length];
      closeMenus(); n.focus(); n.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }
  });
  return el;
}
export const none = () => !sel.length && 'Select a part first';
export let menubar;
/** Every mouse move and key the app answers to: [key, what it does, the word on the key strip (none: not on it)].
 *  The Keys tab and the key strip are both made from this one list. */
export const KEYS = [
  ['Mouse', [['Right drag', 'turn the view'], ['Ctrl + left drag', 'turn the view'], ['Middle drag', 'pan'], ['Wheel', 'zoom to the pointer'],
    ['Left drag on a part', 'move it'], ['Alt + drag', 'move a copy'], ['Left drag on empty space', 'select by box'], ['Shift + click', 'add to the selection']]],
  ['View', [['F', 'fit the selection, or all', 'fit'], ['+  /  -', 'zoom', 'zoom'], ['Shift + F', 'slide along a face you click'], ['R (hold)', 'show the rotation rings', 'rings'], ['T', 'measure between two points (Esc ends it)', 'measure']]],
  ['Path (while it is open)', [['P', 'open or close Path', 'path'], ['V', 'pointer: select and move parts, Path stays open'], ['L / A / C / R', 'line, arc, circle, rectangle'], ['K', 'delete: click a stretch of a line to remove it; U takes it back'],['3', '3D frame on / off: a line under way joins the frame; off, flat again from its last point'],['E', 'edit the selected frame part\'s frame (3D frame or Pointer)'],['F', 'finish the line, open'],
    ['U', 'undo the last point'], ['X', 'cancel the line']]],
  ['3D frame (in Path)', [['Shift (hold)', 'move the mouse up or down: lift or lower the point'], ['D  /  F', 'draw / fill faces'], ['B', 'make solid'], ['N', 'end the strand, or fill the loop'], ['U', 'undo the last step'],
    ['G', 'draw on the plate (again: let go)'], ['Space', 'lock points to the upright grid as it stands (again: unlock)']]],
  ['Parts', [['Arrows', 'move one step (Shift: ten)', 'move'], ['Ctrl + Up / Down', 'raise / lower', 'raise'], ['D', 'drop to the plate', 'drop'], ['H  /  S', 'hole / solid', 'hole / solid'],
    ['M', 'mirror X (Shift: Y, Alt: Z)', 'mirror'], ['Ctrl + M', 'mirror copy on the right'], ['Shift + D', 'lay flat: click the face to put down; N the next flat face'], ['Shift + A', 'arrange the parts on the plate'], ['Ctrl + Shift + A', 'array: copies in a line, grid or ring'], ['Delete', 'delete', 'delete'], ['Esc', 'deselect, or close', 'deselect'], ['F2', 'rename (in the parts list)']]],
  ['Edit', [['Ctrl + Z', 'undo (with parts selected: only them)', 'undo'], ['Ctrl + Shift + Z  /  Ctrl + Y', 'redo (with parts selected: only them)', 'redo'], ['Ctrl + A', 'select all'], ['L', 'several parts selected: light up Align in the panel'], ['Ctrl + C / X / V', 'copy / cut / paste', 'copy / cut / paste'], ['Ctrl + D', 'duplicate', 'duplicate'],
    ['Ctrl + G', 'group', 'group'], ['Ctrl + Shift + G', 'ungroup'], ['Ctrl + I', 'intersect'], ['Ctrl + L', 'lock', 'lock'], ['Ctrl + H', 'hide', 'hide'], ['Ctrl + Shift + H', 'show all']]],
  ['File', [['Ctrl + O', 'open'], ['Ctrl + E', 'export', 'export'], ['Ctrl + Shift + E', 'export again, to a place you pick']]],
];
/** The Keys tab. */
// 3D path keys: listed only while View > 3D path is on (off, they do nothing, so they are not shown)
export const is3dKey = (head, k) => head === '3D frame (in Path)' || (head === 'Path (while it is open)' && (k === '3' || k === 'E'));
export function keysCard() {
  const keys = KEYS.filter(([head]) => path3dOn || head !== '3D frame (in Path)').map(([head, list]) => [head, list.filter(([k]) => path3dOn || !is3dKey(head, k))]);
  return card('Keys', ...keys.map(([head, list]) => h('div', {}, h('div', { class: 'sub' }, head),
    h('div', { class: 'kv keys' }, list.flatMap(([k, v]) => [h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)])))));
}
export let keyStrip;
// 3D path: the 3D frame tool, a work in progress, off unless switched on in View
export let path3dOn = false;
export function setPath3d(on) {
  path3dOn = on;
  folders.remember('path3d', on).catch(() => {});
  if (!on && drawing?.tool === 'frame') setPathTool('frame');   // (3 again: back to flat)
  if (drawing) renderPathFly();
  renderInspector(); panes.keys.replaceChildren(keysCard());
  status(on ? '3D path on (a work in progress): 3D frame (3) is in the Path list.' : '3D path off: Path draws flat only.');
}
export let keyStripOn = false;
export function setKeyStrip(on) {
  keyStripOn = on;
  keyStrip.style.display = on ? '' : 'none';
  folders.remember('keystrip', on).catch(() => {});
}

export function zoom(f) {
  if (viewer.zoomLock) viewer.recenterOnPlate();
  const c = viewer.camera, t = viewer.controls.target;
  c.position.sub(t).multiplyScalar(f).add(t);
  viewer.controls.update();
  viewer.request();
}
export function set_path3dOn(v) { path3dOn = v; }
export function set_keyStripOn(v) { keyStripOn = v; }

export function start1() {
// grid: width, depth and line spacing, in a small panel under its button
gridPop = h('div', { class: 'card pop', style: 'display:none' });
folders.recall('bed').then(v => { if (v?.w > 0 && v?.d > 0) setBed(v, true); }).catch(() => {});
folders.recall('overhang').then(v => { if (v) setOverhangs(v.on, v.deg > 0 ? v.deg : 45, true); }).catch(() => {});
folders.recall('zoomspeed').then(v => { if (v >= 1 && v <= 10) zoomSpeed = viewer.zoomSpeed = v; }).catch(() => {});
folders.recall('zoomhold').then(v => { if (v === false) zoomHold = viewer.zoomHold = false; }).catch(() => {});
}

export function start2() {
document.addEventListener('pointerdown', e => { if (openMenu && !openMenu.contains(e.target)) closeMenus(); });
menubar = h('nav', { class: 'menubar' },
  menu('File', [
    ['New', () => newProject(), { tip: 'Start an empty project' }],
    ['Open...', () => openProject(), { key: 'Ctrl+O', tip: 'Open a project folder, or a .wt3d project file' }],
    [() => lastProject ? `Reopen ${lastProject}` : 'Reopen last project', () => reopenLast(), { off: () => (!lastProject || project?.name === lastProject) && (lastProject ? 'It is open now' : 'No project opened before'), tip: 'Open the project you had open last time' }],
    ['Save as project...', () => pickProjectFolder(), { off: () => !!project && 'Already saving to a project folder', tip: 'Keep every step in a named project folder as you work' }],
    ['Rename project...', () => renameProject(), { off: () => !project && 'Save as a project first' }],
    ['Save file...', () => saveProjectFile(), { tip: 'The whole project as one .wt3d file: parts stay editable, meshes stay exact' }],
    '-',
    ['Import...', () => importInput.click(), { tip: 'Add an STL, 3MF, OBJ or STEP as a part, the parts of a .wt3d project, or a picture to trace or lay on the plate' }],
    ['Export...', () => exportDialog(), { key: 'Ctrl+E', tip: 'Write the model, or the selected parts, as STL, 3MF or OBJ' }],
  ]),
  menu('Edit', [
    ['Undo', () => undo(), { key: 'Ctrl+Z', off: () => !doc.at && 'Nothing to undo' }],
    ['Redo', () => redo(), { key: 'Ctrl+Shift+Z', off: () => doc.at >= doc.history.length && !rewound.length && 'Nothing to redo' }],
    '-',
    ['Copy', () => copySel(), { key: 'Ctrl+C', off: none }],
    ['Paste', () => paste(), { key: 'Ctrl+V', off: () => !clipboard && 'Copy a part first' }],
    ['Duplicate', () => duplicateSel(), { key: 'Ctrl+D', off: none }],
    ['Delete', () => deleteSel(), { key: 'Del', off: none }],
    ['Select all', () => setSel(doc.parts.filter(p => !p.hidden).map(p => p.id)), { key: 'Ctrl+A' }],
    '-',
    ['Group', () => groupSel(), { key: 'Ctrl+G', off: () => sel.length < 2 && 'Select two or more parts' }],
    ['Intersect', () => groupSel('intersect'), { key: 'Ctrl+I', off: () => sel.length < 2 && 'Select two or more parts', tip: 'Keep only where the selected parts overlap' }],
    ['Hull', () => groupSel('hull'), { off: () => sel.length < 2 && 'Select two or more parts', tip: 'Wrap the selected parts in one convex solid, as if shrink-wrapped' }],
    ['Ungroup', () => ungroupSel(), { key: 'Ctrl+Shift+G', off: () => !sel.some(id => ['group', 'array'].includes(doc.top(id)?.kind)) && 'Select a group or an array' }],
    ['Array', () => arraySel(), { key: 'Ctrl+Shift+A', off: () => sel.length !== 1 && 'Select one part', tip: 'Copies in a line, a grid or a ring, kept as one part whose counts and spacing stay editable' }],
    '-',
    ['Snap faces...', () => startFaceSnap(), { tip: 'Click a face to snap to, then a face on another part: that part turns and moves onto the first face' }],
    ['Fit...', () => startScene(tools.find(t => t.id === 'fit')), { off: () => doc.parts.filter(p => !p.hidden).length < 2 && 'Fit needs two parts',
      tip: 'Cut a part back to a surface on another and weld the two: click the surface inside the part it goes into, then a face on the part to fit' }],
    '-',
    ['Mirror X', () => mirrorSel(0), { key: 'M', off: none }],
    ['Mirror Y', () => mirrorSel(1), { key: 'Shift+M', off: none }],
    ['Mirror Z', () => mirrorSel(2), { key: 'Alt+M', off: none }],
    ['Mirror copy right', () => mirrorCopySel(0), { key: 'Ctrl+M', off: none, tip: 'A mirrored copy touching the right side of the selection' }],
    ['Mirror copy back', () => mirrorCopySel(1), { off: none, tip: 'A mirrored copy touching the back of the selection' }],
    ['Mirror copy above', () => mirrorCopySel(2), { off: none, tip: 'A mirrored copy standing on top of the selection' }],
    ['Lay flat', () => startLayFlat(), { key: 'Shift+D', off: () => sel.length !== 1 && 'Select one part', tip: 'Click a face and the part turns it down onto the plate; N steps through its flat faces' }],
    ['Rebase zero point', () => rebaseZeroSel(), { off: none, tip: 'Bake current rotation and scale into the part so Rotation resets to 0, 0, 0 and Scale to 100%, grounded on Z = 0' }],
    ['Arrange', () => arrangeParts(), { key: 'Shift+A', tip: 'Set the shown parts (or the selected ones) out on the plate in rows, 5 mm apart, each standing on it' }],
    ['Drop to plate', () => dropToPlate(), { key: 'D', off: none }],
    ['Lock / unlock', () => toggleLock(), { key: 'Ctrl+L', off: none }],
    ['Hide', () => hideSel(), { key: 'Ctrl+H', off: none }],
    ['Show all', () => showAll(), { key: 'Ctrl+Shift+H' }],
  ]),
  menu('View', [
    ['Show faults', () => setFaults(!faultsOn), { on: () => faultsOn, tip: 'Mark where parts are not closed: open, over-shared and wrongly turned edges, in yellow' }],
    ['Show grid', () => { set_gridOn(!gridOn); viewer.setGrid(gridOn); }, { on: () => gridOn }],
    ['Page center zoom lock', () => setZoomLock(!zoomLock), { on: () => zoomLock, tip: 'Whenever you zoom in or zoom out, always recenter on the build plate' }],
    ['Measure', () => setMeasure(!measureOn), { on: () => measureOn, key: 'T', tip: 'Click two points, on parts or the plate, for the distance between them' }],
    ['3D path (work in progress)', () => setPath3d(!path3dOn), { on: () => path3dOn, tip: 'Off by default, still being built: the 3D frame tool in Path, for drawing in space' }],
    ['Show overhangs', () => setOverhangs(!overhangsOn), { on: () => overhangsOn, tip: 'Stripe the faces that hang out past the angle set in Grid and printer (45 deg unless changed); they face down, so look from below' }],
    ['Grid and printer...', () => showGridPop(true), { tip: 'Grid size and spacing, the printer bed, the overhang angle' }],
    '-',
    ['Background picture...', () => showBackdropPanel(), { tip: 'A picture behind the model, tilted and scaled to line up with it' }],
    ['Plate picture...', () => showPlatePicPanel(), { tip: 'A picture lying on the plate under the grid, to model over' }],
    '-',
    ['Key bindings', () => setKeysTab(!keysTab), { on: () => keysTab, tip: 'A Keys tab beside Parts listing every mouse move and key' }],
    ['Key strip', () => setKeyStrip(!keyStripOn), { on: () => keyStripOn, tip: 'The everyday keys, faint along the bottom of the view' }],
    ['Scale (%) in panel', () => setPanelScale(!panelScaleOn), { on: () => panelScaleOn, tip: 'Show or hide the Scale (%) boxes in the right-hand Transform section' }],
    ['Tooltips', () => setTips(!tipsOn), { on: () => tipsOn, tip: 'Show what a control does when the pointer rests on it' }],
    ['Accessibility...', () => showAccessPop(), { tip: 'Scroll to zoom speed' }],
    ['Stereo', () => setStereo(!stereo.on), { on: () => stereo.on, tip: 'Side-by-side split view for phone goggles or 3D displays' }],
    ['Stereo VR (headset)', () => toggleVR(), { on: () => viewer.xrActive, tip: 'Locked stereoscopic 3D in a VR headset browser via WebXR (no head-tracking jump)' }],
    ['Stereo settings...', () => showStereoPop(), { tip: 'Size of each half, and eye separation' }],
    '-',
    ...SCHEMES.map(([id, label, tip]) => [label, () => setScheme(id), { on: () => scheme === id && !customTheme, tip }]),
    ['Theme builder...', () => showThemeBuilder(), { on: () => !!customTheme, tip: 'Make your own colors for the app and the view, see them live, save and load them as files' }],
    '-',
    ['About...', () => showAboutDialog(), { tip: `Workingtitle3D version (${APP_VERSION}), cyberdeck.cafe, and licence info` }],
  ]),
);
}

export function start3() {
/** The key strip: the everyday keys, faint along the foot of the view, never in the way of the mouse. */
keyStrip = h('div', { class: 'keystrip', style: 'display:none', 'aria-hidden': 'true' },
  ...KEYS.flatMap(([, list]) => list.filter(r => r[2]).map(([k, , s]) => h('span', {}, h('b', {}, k.replace(/\s+/g, ' ')), ' ', s))));
}

export function start4() {

// ---- keys -------------------------------------------------------------------------------------
importInput.addEventListener('change', () => { importFiles([...importInput.files]); importInput.value = ''; });
view.addEventListener('dragover', e => { e.preventDefault(); view.classList.add('dragging'); });
view.addEventListener('dragleave', () => view.classList.remove('dragging'));
view.addEventListener('drop', e => { e.preventDefault(); view.classList.remove('dragging'); importFiles([...e.dataTransfer.files]); });

window.addEventListener('keyup', e => {
  // letting go of R hides the rings again, unless a turn is under way (that ends on release)
  if (e.key.toLowerCase() === 'r' && ringsHeld) { set_ringsHeld(false); if (!hdrag) viewer.setRings(rotateOn); }
});
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (document.querySelector('dialog[open]')) return;   // a dialog has the keys (Esc closes it); shortcuts wait
  const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey, s = e.shiftKey;
  const act = fn => { e.preventDefault(); fn(); };
  if ((c && k === 'z' && s) || (c && k === 'y' && !s)) return act(redo);
  // Ctrl+Z while drawing: first what is being drawn (a piece under way is dropped whole; in the 3D
  // frame, its last step), and only then the last finished change
  if (c && k === 'z' && drawing && (drawing.pts.length || drawing.mark)) return act(() => clearPiece(true));
  if (c && k === 'z' && drawing?.tool === 'frame' && frame.hist.length) return act(() => frameBack());
  if (c && k === 'z' && drawing?.tool === 'erase' && eraseLog.length) return act(() => eraseUndo());
  if (c && k === 'z') return act(undo);
  if (c && s && k === 'a') return act(arraySel);
  if (c && k === 'a') return act(() => setSel(doc.parts.filter(p => !p.hidden).map(p => p.id)));
  if (c && k === 'g' && s) return act(ungroupSel);
  if (c && k === 'g') return act(() => groupSel());
  if (c && k === 'i') return act(() => groupSel('intersect'));
  if (c && k === 'b') return act(() => status('Bundle (group without joining) is not built yet.'));
  if (c && k === 'h' && s) return act(showAll);
  if (c && k === 'h') return act(hideSel);
  if (c && k === 'l') return act(toggleLock);
  if (c && k === 'd') return act(duplicateSel);
  if (c && k === 'c') return act(copySel);
  if (c && k === 'x') return act(() => { copySel(); deleteSel(); });
  if (c && k === 'v') return act(paste);
  if (c && k === 'e') return act(() => exportModel(s));
  if (c && k === 'o') return act(openProject);
  // Path open: its keys are its own (they lend L, A, C, R for as long as it is open)
  if (drawing && !c) {
    if (drawing.tool === 'frame') {
      // the frame's own keys (lending D and F while it is in use)
      if (k === 'd') return act(() => setFrameMode('draw'));
      if (k === 'f') return act(() => setFrameMode('faces'));
      if (k === 'b') return act(() => buildFrame());
      if (k === 'g') return act(() => setFramePlate(!frame.plate));
      if (k === ' ') return act(() => toggleFrameLock());
      if (k === 'n' || k === 'enter') return act(() => frameEnter());
      if (k === 'u' || k === 'backspace') return act(() => frameBack());
      if (k === 'escape' && (frame.cur != null || frame.faceCur.length)) return act(() => { frame.cur = null; frame.faceCur = []; showFrame(null); });
    }
    if (k === 'e' && (drawing.tool === 'frame' || drawing.tool === 'pointer') && frameToEdit()) return act(() => editFrame(frameToEdit()));
    const tool = { v: 'pointer', l: 'line', a: 'arc', c: 'circle', r: 'rect', k: 'erase', ...(path3dOn ? { 3: 'frame' } : {}) }[k];
    if (tool) return act(() => setPathTool(tool));
    if (k === 'p') return act(() => { stopPath(); status('Path closed.'); });
    if (drawing.tool === 'erase') {
      if (k === 'u' || k === 'backspace') return act(() => eraseUndo());
      if (k === 'escape') return act(() => { stopPath(); status('Path closed.'); });
    }
    // Pointer and Delete: Path keeps only its tool keys; every other key does what it does without Path
  }
  if (drawing && !c && drawing.tool !== 'pointer' && drawing.tool !== 'erase') {
    // letters first: Enter, Backspace and Esc mean things to the browser too (they still work)
    if (k === 'f' || k === 'enter') return act(() => finishPiece(false));
    if (k === 'u' || k === 'backspace') return act(() => pointBack());
    if (k === 'x') return act(() => clearPiece(true));
    if (k === 'escape') return act(() => { if (drawing.pts.length || drawing.mark) clearPiece(true); else { stopPath(); status('Path closed.'); } });
  }
  if (placing && k === 'enter') return act(() => commitPlace(true));
  if (placing && k === 'escape') return act(cancelPlace);
  if ((wrap || wrapPick) && k === 'escape') return act(() => { cancelWrap(); status('Wrap cancelled.'); });
  if (viewer.pickingFace && k === 'escape') return act(() => { viewer.pickingFace = false; status('Slide cancelled.'); });
  if (facePlane && sel.length === 1 && sel[0] === facePlane.id && k.startsWith('arrow')) return act(() => {
    // slide along the face it was placed on (Ctrl: straight off or into it)
    const d = moveStep * (s ? 10 : 1);
    const { u, v, n } = { ...viewer.planeAxes(facePlane.n), n: facePlane.n };
    const dir = c ? (k === 'arrowup' ? n : k === 'arrowdown' ? n.clone().negate() : null)
      : { arrowright: u, arrowleft: u.clone().negate(), arrowup: v, arrowdown: v.clone().negate() }[k];
    if (!dir) return;
    doc.update([facePlane.id], `Slide ${doc.top(facePlane.id).name}`, p => { p.xform.pos = p.xform.pos.map((x, i) => +(x + dir.getComponent(i) * d).toFixed(6)); });
  });
  if (c && (k === 'arrowup' || k === 'arrowdown')) return act(() => nudge(0, 0, (k === 'arrowup' ? 1 : -1) * moveStep * (s ? 10 : 1)));
  if (c && k === 'm' && !s) return act(() => mirrorCopySel(0));
  if (c) return;
  if (k.startsWith('arrow')) return act(() => {
    // follow the view: the part moves the way the arrow points on screen
    const b = viewer.bounds(sel);
    const ax = viewer.screenAxes(b ? b.getCenter(b.min.clone()) : null);
    const dir = { arrowright: ax.right, arrowleft: ax.right.map(v => -v), arrowup: ax.up, arrowdown: ax.up.map(v => -v) }[k];
    const d = moveStep * (s ? 10 : 1);
    nudge(dir[0] * d, dir[1] * d, 0);
  });
  if (k === 'delete' || k === 'backspace') return act(deleteSel);
  if (flatPick && k === 'n') return act(layFlatNext);
  if (flatPick && k === 'escape' && !openMenu) return act(() => { endLayFlat(); status('Lay flat ended.'); });
  if (k === 'escape' && fsnap && !openMenu) return act(() => { endFaceSnap(); status('Snap faces ended.'); });
  if (k === 'escape' && measureOn && !openMenu) return act(() => { if (mPts.length) { set_mPts([]); viewer.setMeasure([]); measureText(); } else setMeasure(false); });
  if (k === 't') return act(() => setMeasure(!measureOn));
  if (k === 'p') return act(() => startPath());
  // L with several parts selected: the Align buttons light up, to show they are ready (again: off)
  if (k === 'l' && !s && sel.length > 1) return act(() => { set_alignLit(!alignLit); renderInspector(); status(alignLit ? 'Align: pick a side or the middle in the panel. L again or Esc: off.' : 'Align off.'); });
  if (k === 'escape' && alignLit) return act(() => { set_alignLit(false); renderInspector(); });
  if (k === 'escape' && vrMenuOpen) return act(() => openVRMenu(false, true));
  if (k === 'escape' && viewer.xrActive) return act(() => viewer.exitVR());
  if (k === 'escape') return act(() => { if (openMenu) closeMenus(); else if (colorFor) closeColors(true); else if (floatEl) closeFloat(); else if (gridPop.style.display !== 'none') showGridPop(false); else if (step) cancelStep(); else if (sceneStep) endScene(); else if (past) endPast(); else setSel([]); });
  if (k === 'f' && s) return act(startSlidePick);
  if (k === 'f') return act(() => viewer.view(null, sel));
  if (k === 'h') return act(() => setHole(true));
  if (k === 's') return act(() => setHole(false));
  if (k === 'd' && s) return act(startLayFlat);
  if (k === 'd') return act(dropToPlate);
  if (k === 'a' && s && !e.altKey) return act(() => arrangeParts());
  if (k === 'm') return act(() => mirrorSel(s ? 1 : e.altKey ? 2 : 0));
  if (k === '+' || k === '=') return act(() => zoom(0.8));
  if (k === '-' || k === '_') return act(() => zoom(1.25));
  if (k === 'r' && !c) return act(() => { if (!e.repeat) { set_ringsHeld(true); viewer.setRings(true); } });
  if (k === 'n' || k === 'c') {
    const what = { n: 'Notes', c: 'Cruise' }[k];
    return act(() => status(`${what} is not built yet.`));
  }
});
}
