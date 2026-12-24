// The selected part's options in the panel, and its history of forms.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import tools from 'virtual:tools-ui';
import { stlBytes, sizeText } from '../decimate.js';
import * as ui from '../ui.js';
import { Vector3, Box3 } from 'three';
import { shapeKey, formKey, matrix } from '../doc.js';
import { hasGlyph } from '../font.js';
import { KIND_LABELS, SHAPE_TIPS, FACET_KEYS, ZERO_OK, THREAD_KINDS, METRIC, metricOf, metricParams, shownParams } from '../shapes.js';
import { arrayCount } from '../doc.js';
import { num } from './appearance.js';
import { bed, path3dOn } from './commands.js';
import { alignLit, doc, redo, rewound, sel, undo } from './docsync.js';
import { exportDialog } from './files.js';
import { editFrame } from './frame3d.js';
import { boundsOf, onLattice, rotated, scaled, snapped, worldBox } from './geom.js';
import { handleResult, multiSize, showHandles } from './handles.js';
import { ALIGN_WORDS, alignSel, arraySel, deleteSel, dropToPlate, duplicateSel, editable, groupSel, mirrorCopySel, moveSelTo, rebaseZeroSel, rotateSelBy, startFaceSnap, startLayFlat, toggleLock, ungroupSel } from './parts.js';
import { pool, sendBlobs } from './pool.js';
import { colorPicker, curTab, inspector, moveStep, panelScaleOn, partOpts, shapeOpts, status, stepCard } from './shell.js';
import { LABELS, UNITS, colorName, holdView, meshes } from './state.js';
import { sceneStep, startScene, startStep, step } from './steps.js';
import { pastBanner, ringsButton, selCount, viewer } from './viewtools.js';
import { cancelWrap, finishWrap, flatAgain, reformSoon, refreshFlat, rewrap, startWrapPick, textLockRow, wrap } from './wrap.js';
const { h, button, seg, kv, mm, count } = ui;


// ---- inspector ----------------------------------------------------------------------------
export let inspectorFor = null;
// never rebuild under a field being typed in; catch up when focus leaves
export const catchUp = () => {
  if (past) return;
  if (document.activeElement?.tagName !== 'INPUT' || !inspector.contains(document.activeElement)) renderInspector();
};
// nor under a press in the panel or the color list: pressing a button moves focus (and a typed
// value is saved on leaving its field), and a rebuild between press and release swapped the
// button for a copy, so the browser dropped the click and every button needed two. A rebuild
// asked for meanwhile runs once the click is done.
// The same for a step's notes: a preview landing mid-press added a line above Apply, Apply
// moved down and the release fell on the card behind it.
export let pressing = false, owed = false;
export const held = [];
export const whenFree = fn => (pressing ? held.push(fn) : fn());
export const released = () => {
  pressing = false;
  if (owed || held.length) setTimeout(() => { for (const fn of held.splice(0)) fn(); if (owed) { owed = false; catchUp(); } }, 0);
};
/** live: the part as a handle drag would leave it, shown while dragging (with `view`, the
 *  placement of its current mesh that looks the same). */
export let histBlock = null;   // the History block last shown {id, nodes}: kept in place during a drag
/** Three number boxes on one row under a title (Size, Position, Rotation, Scale); extra sits at the
 *  title's right end. Each box keeps its full name (read aloud, and found by it) and shows a letter. */
export const trio = (title, fields, extra) => h('div', { class: 'trio' }, h('div', { class: 'sub' }, h('span', {}, title), ...(extra ? [extra] : [])), h('div', { class: 'trio-row' }, ...fields));
export const mini = (el, letter) => { el.classList.add('mini'); el.querySelector('label').dataset.s = letter; el.title ||= el.querySelector('label').textContent; return el; };
/** Ordered workflow tools list for a uniform 2-column grid. */
const TOOL_ORDER = ['edgeshaper', 'hollower', 'twist', 'revolve', 'simplify', 'repair', 'fit', 'connect', 'generative'];
function orderedTools() {
  return [...TOOL_ORDER.map(id => tools.find(t => t.id === id)).filter(Boolean), ...tools.filter(t => !TOOL_ORDER.includes(t.id))];
}

/** 2x2 fixed Part actions grid: Duplicate | Delete / Drop to plate | Lock. */
function actionRow(locked = false) {
  const none = !sel.length;
  const dup = button('Duplicate', () => duplicateSel(), { small: true, title: 'Duplicate selected parts (Ctrl+D)' });
  const del = button('Delete', () => deleteSel(), { small: true, title: 'Delete selected parts (Delete key; Ctrl+Z brings them back)' });
  const drp = button('Drop to plate', () => dropToPlate(), { small: true, title: 'Drop selected parts onto Z = 0 (D)' });
  const lck = button('Lock', () => toggleLock(), { small: true, title: 'Lock or unlock selected parts (Ctrl+L)' });
  lck.setAttribute('aria-pressed', String(!none && locked));
  lck.classList.toggle('go', !none && locked);
  if (none) for (const x of [dup, del, drp, lck]) ui.off(x, WHY_NONE, status);
  return h('div', { class: 'row actrow grid2' }, dup, del, drp, lck);
}

/** 3-column fixed Rotation actions row: Rotation (rings) | Lay flat | Zero point. */
function rotActionsRow(multi = false, none = false) {
  const rb = ringsButton();
  const lf = button('Lay flat', () => startLayFlat(), { small: true, title: 'Click a face of this part and it turns that face down onto the plate (N steps through its flat faces, largest first)' });
  const zp = button('Zero pt', () => rebaseZeroSel(), { small: true, title: 'Rebase zero point: bake rotation and scale into the part so Rotation resets to 0, 0, 0 and Scale to 100%, grounded on Z = 0' });
  if (none) { ui.off(lf, WHY_NONE, status); ui.off(zp, WHY_NONE, status); }
  else if (multi) ui.off(lf, 'Lay flat works on one part at a time.', status);
  return h('div', { class: 'row grid3' }, rb, lf, zp);
}

/** 3-column fixed Copies row: Array | Mirror copy | Snap faces. */
function copiesRow(multi = false, none = false) {
  const ar = button('Array', () => arraySel(), { small: true, title: 'Copies in a line, a grid or a ring, kept as one part whose counts and spacing stay editable (Ctrl+Shift+A)' });
  const mc = button('Mirror', () => mirrorCopySel(0), { small: true, title: 'Mirror copy: a mirrored copy beside it on the right (Edit > Mirror copy has front, back and above)' });
  const sf = button('Snap', () => startFaceSnap(), { small: true, title: 'Snap faces: click a face to snap to, then a face on another part so it turns and moves onto the first face' });
  if (none) { ui.off(ar, WHY_NONE, status); ui.off(mc, WHY_NONE, status); }
  else if (multi) ui.off(ar, 'Select one part to repeat (group several into one first).', status);
  return h('div', { class: 'row grid3' }, ar, mc, sf);
}

/** Fixed Align grid (always shown in the exact same squares; greyed when fewer than 2 parts selected). */
function alignRows(multi = false) {
  return ['X', 'Y', 'Z'].map((a, i) => h('div', { class: 'row align grid-align' },
    h('span', { class: 'axis' }, a),
    ...ALIGN_WORDS[i].map((l, j) => {
      const b = button(l, () => alignSel(i, j / 2), { small: true, title: `Line the parts up on their ${l.toLowerCase()} ${l === 'Middle' ? 'in ' + a : 'sides'}` });
      if (!multi) ui.off(b, sel.length ? 'Select two or more parts to align.' : WHY_NONE, status);
      else if (alignLit) b.classList.add('go');
      return b;
    })));
}

/** Undo | Redo buttons row (always fixed, greyed only when nothing to undo/redo). */
function undoRedoRow() {
  const u = button('Undo', () => undo(), { small: true, title: 'Undo (Ctrl+Z; with parts selected, steps back only them)' });
  const r = button('Redo', () => redo(), { small: true, title: 'Redo (Ctrl+Shift+Z or Ctrl+Y)' });
  if (!doc.at) ui.off(u, 'Nothing to undo.', status);
  if (doc.at >= doc.history.length && !rewound.length) ui.off(r, 'Nothing to redo.', status);
  return h('div', { class: 'row grid2' }, u, r);
}

/** Build the History section nodes (keeps the first .slider and its immediate .note for tests). */
function historyNodes(p, live) {
  // history: check for cyclic rollback marker
  const hist = live ? null : (p ? doc.formHistory(p.id) : null);
  if (live && p && histBlock?.id === p.id) return histBlock.nodes;
  if (p && hist && hist.length > 1) {
    const n = hist.length, key = formKey(p);
    let cur = n;
    // prefer the exact recorded target step after a cyclic rollback (e.g. A -> B -> A)
    let matched = false;
    for (let i = doc.at - 1; i >= 0; i--) {
      const c = doc.history[i];
      if (!c.touched.includes(p.id)) continue;
      if (c.kind === 'rollback' && typeof c.formStep === 'number' && c.formStep >= 1 && c.formStep <= n && hist[c.formStep - 1].key === key) {
        cur = c.formStep;
        matched = true;
      }
      break;
    }
    if (!matched) for (let i = n - 1; i >= 0; i--) if (hist[i].key === key) { cur = i + 1; break; }
    const at = past?.id === p.id ? past.k : cur;
    const label = h('div', { class: 'note' });
    pastUi = { label, n, hist, cur, id: p.id };
    const nodes = [h('div', { class: 'sub' }, 'History'),
      ui.slider(`Step (of ${n})`, at, '', { min: 1, max: n, step: 1 }, k => scrubTo(k), k => setPast(k)),
      label];
    histBlock = { id: p.id, nodes };
    pastLabel(at);
    return nodes;
  }
  pastUi = null; histBlock = null;
  const s = ui.slider('Step (of 1)', 1, '', { min: 1, max: 1, step: 1 }, () => {}, () => {});
  for (const x of s.querySelectorAll('input')) x.disabled = true;
  s.classList.add('off');
  return [h('div', { class: 'sub' }, 'History'), ui.tip(s, 'Each change to this part\'s shape, size, steps or turn adds a step here; drag back to see and restore an earlier form.'),
    h('div', { class: 'note' }, p ? 'No earlier forms yet.' : 'Nothing selected: click a part.')];
}

export function renderInspector(live = null) {
  if (pressing && !live) { owed = true; return; }
  showHandles();
  selCount.textContent = `${sel.length} parts selected`;
  selCount.style.display = sel.length > 1 ? '' : 'none';
  shapeOpts.style.display = curTab !== 'shapes' ? 'none' : '';
  partOpts.style.display = curTab !== 'parts' ? 'none' : '';
  inspector.style.display = '';
  inspector.classList.toggle('idle', !sel.length && !sceneStep);
  if (!sel.length && sceneStep) {
    inspectorFor = null;
    inspector.replaceChildren(stepCard);
    return;
  }
  // nothing selected: exact same sections and grid squares, empty and greyed
  if (!sel.length) { if (inspectorFor !== '') { inspectorFor = ''; inspector.replaceChildren(...idleBody()); } return; }
  const key = sel.join();
  if (!live && inspectorFor === key && inspector.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
  inspectorFor = key;
  inspector.style.display = '';

  // ---- Multi-part selection: identical section order and grid squares ----
  if (sel.length > 1) {
    const first = doc.top(sel[0]);
    const holes = sel.map(id => !!doc.top(id)?.hole);
    const allLocked = sel.every(id => !!doc.top(id)?.locked);
    const b = viewer.bounds(sel);
    const sz = b ? b.getSize(new Vector3()).toArray() : [0, 0, 0];
    const mid = b ? [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.min.z] : null;
    const scaleRow = panelScaleOn ? [trio('Scale, %', ['X', 'Y', 'Z'].map((a, i) => mini(ui.numfield(a, 100, '', v => {
      if (!(v > 0)) return;
      const ids = editable();
      if (!ids.length) return;
      const f = v / 100;
      doc.update(ids, `Scale ${ids.length} parts`, q => {
        const s0 = q.xform.scale;
        const ns = keepProp ? s0.map(x => +(x * f).toFixed(6)) : s0.map((x, j) => (j === i ? +(x * f).toFixed(6) : x));
        q.xform = scaled(q, ns);
      });
    }, { min: 0.0001, step: 10, lazy: true, digits: 4 }), a)))] : [];

    inspector.replaceChildren(
      // Section 1: Appearance & Combine
      seg([['solid', 'Solid'], ['hole', 'Hole']], holes.every(x => x) ? 'hole' : holes.every(x => !x) ? 'solid' : null, v => {
        const ids = editable();
        if (ids.length) doc.update(ids, `${ids.length} parts to ${v}`, q => { q.hole = v === 'hole'; });
      }),
      h('div', { class: 'pairrow' }, colorPicker(sel.every(id => doc.top(id)?.color === first?.color) ? first?.color : '', hex => {
        const ids = editable();
        if (ids.length) doc.update(ids, `Color ${ids.length} parts: ${colorName(hex)}`, q => { if (hex) q.color = hex; else delete q.color; q.hole = false; });
      }), ui.tip(ui.check('Hide other parts', pastHideOthers, v => { pastHideOthers = v; viewer.solo(v ? [...sel] : null); }), 'Show only these parts in the view while they are selected')),
      h('div', { class: 'sub' }, 'Combine'), groupRow(),
      h('div', { class: 'sub' }, 'Part actions'), actionRow(allLocked),
      // Section 2: History & Undo
      ...historyNodes(null, false),
      undoRedoRow(),
      // Section 3: Transform (Size, Scale*, Keep proportions, Position, Rotation)
      trio('Size, mm', ['Width', 'Depth', 'Height'].map((label, i) => mini(ui.numfield(label, b ? +sz[i].toFixed(4) : '', '', v => { if (v > 0) multiSize(i, v, keepProp); },
        { min: 0.0001, step: moveStep, lazy: true, digits: 4 }), 'WDH'[i]))),
      ...scaleRow,
      keepBox(),
      ui.tip(trio('Position, mm', [['Center X', 0], ['Center Y', 1], ['Bottom Z', 2]].map(([label, i]) => mini(ui.numfield(label, mid ? +mid[i].toFixed(4) : '', '',
        v => moveSelTo(i, v), { step: moveStep, lazy: true, digits: 3 }), 'XYZ'[i]))),
        'Shared bounding-box center in X and Y, lowest point in Z (0 is on the plate).'),
      ui.tip(trio('Rotation, deg', ['X', 'Y', 'Z'].map((a, i) => mini(ui.numfield(a, 0, '',
        v => rotateSelBy(i, v), { step: 15, lazy: true, digits: 3 }), a))),
        'Turn the selected parts together by this angle about their shared center.'),
      rotActionsRow(true, false),
      // Section 4: Copies & Align
      h('div', { class: 'sub' }, 'Copies'), copiesRow(true, false),
      h('div', { class: 'sub' }, 'Align'), ...alignRows(true),
      // Section 5: Steps & Tools
      h('div', { class: 'sub' }, 'Steps'),
      h('div', { class: 'row wrap steps' }, ...orderedTools().map(t => {
        const btn = button(t.title, () => (t.scene ? startScene(t) : status(`Select one part for ${t.title}.`)), { small: true, title: t.blurb });
        if (!t.scene) ui.off(btn, 'Select one part to apply this step.', status);
        return btn;
      })),
      ...(sceneStep ? [stepCard] : []),
      selTotals());
    return;
  }

  // ---- Single-part selection ----
  const p = live || doc.top(sel[0]);
  if (!p) return;
  const m = meshes.get(p.id);
  const lock = p.locked;
  const upd = (label, fn) => { if (lock) { status(`${p.name} is locked (Ctrl+L).`); return; } doc.update([p.id], label, fn); };
  const body = [
    seg([['solid', 'Solid'], ['hole', 'Hole']], p.hole ? 'hole' : 'solid', v => upd(v === 'hole' ? `${p.name} to hole` : `${p.name} to solid`, q => { q.hole = v === 'hole'; })),
  ];
  const hideOthers = ui.tip(ui.check('Hide other parts', pastHideOthers, v => { pastHideOthers = v; viewer.solo(v ? p.id : null); if (past) scrubTo(past.k); }), 'Show only this part in the view while it is selected');
  body.push(h('div', { class: 'pairrow' }, colorPicker(p.color, hex => upd(`${p.name} color: ${colorName(hex)}${p.hole ? ', solid' : ''}`, q => { if (hex) q.color = hex; else delete q.color; q.hole = false; })), hideOthers));
  body.push(h('div', { class: 'sub' }, 'Combine'), groupRow());
  body.push(h('div', { class: 'sub' }, 'Part actions'), actionRow(!!lock));
  body.push(...historyNodes(p, live));
  body.push(undoRedoRow());
  const own = [];
  // a closed path's inside, the bucket: the line alone, filled, or filled and cut through as a hole
  if (p.kind === 'path' && p.params.closed) {
    const inside = seg([['line', 'Hollow'], ['fill', 'Fill'], ['clear', 'Clear']], p.hole ? 'clear' : p.params.fill === 'fill' ? 'fill' : 'line',
      v => upd(`${p.name} inside: ${v === 'line' ? 'hollow' : v}`, q => { q.params.fill = v === 'line' ? 'line' : 'fill'; q.hole = v === 'clear'; }));
    // once the part has steps (a hollow, an edge shape), the line alone is not a choice: grayed out, saying why
    if (p.ops?.length) {
      // (grayed, not disabled: a disabled button shows no tip; a click says why in the status line)
      const b = inside.querySelector('button[data-v="line"]'), why = `Hollow is off: the part has ${p.ops.length} step${p.ops.length > 1 ? 's' : ''}; remove them under Steps to pick the line alone.`;
      b.classList.add('off'); b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', e => { e.stopImmediatePropagation(); status(why); }, true);   // capture: before the button's own pick
      ui.tip(b, why);
    }
    own.push(ui.tip(h('div', { class: 'sub' }, 'Inside'), 'Hollow: the line alone. Fill: the inside solid. Clear: the inside cuts a hole in what it sits on (in a group).'), inside);
  }
  if (p.kind === 'text') {
    // the words, then the letters' own sizes; sliders stretch and space them
    const P = p.params;
    const ta = h('textarea', { class: 'textin', rows: 2, spellcheck: 'false', 'aria-label': 'Text' });
    ta.value = P.text;
    let wait = 0;
    // while it is wrapped, every change here re-forms the wrapped text too (live while dragging)
    const wrapped = () => wrap?.id === p.id;
    const live = (k, v) => { if (wrapped()) rewrap({ ...doc.top(p.id).params, [k]: v }); };
    const kept = () => { if (wrapped()) rewrap(doc.top(p.id).params); };
    const send = () => { clearTimeout(wait); const v = ta.value; if (v !== doc.top(p.id)?.params.text) { upd(`${p.name}: text`, q => { q.params.text = v; }); kept(); } };
    ta.addEventListener('input', () => { clearTimeout(wait); live('text', ta.value); wait = setTimeout(send, 500); });
    ta.addEventListener('change', send);
    own.push(h('div', { class: 'sub' }, 'Text'), ta);
    const miss = [...new Set([...P.text].filter(c => c !== '\n' && !hasGlyph(c)))];
    if (miss.length) own.push(h('div', { class: 'note' }, `Left out: ${miss.join(' ')}`));
    const set = (k, label) => v => { upd(`${p.name}: ${label.toLowerCase()} ${v}`, q => { q.params[k] = v; }); kept(); };
    const num = (k, label, o) => ui.numfield(label, P[k], 'mm', set(k, label), { lazy: true, digits: 3, ...o });
    const sl = (k, label, unit, o) => ui.slider(label, P[k], unit, o, v => live(k, v), set(k, label));
    own.push(num('size', 'Size', { min: 0.0001, step: 1 }), num('h', 'Height', { min: 0.0001, step: 0.5 }),
      ui.tip(sl('width', 'Line width', 'mm', { min: 0.2, max: Math.max(4, +(P.size / 2).toFixed(1)), step: 0.05, digits: 2, limits: [0.0001, Infinity] }),
        'Grows or shrinks every stroke about its centre line.'),
      sl('spacing', 'Letter spacing', 'mm', { min: -2, max: 10, step: 0.1, digits: 2, limits: [-Infinity, Infinity] }),
      sl('lineGap', 'Line spacing', 'mm', { min: -2, max: 20, step: 0.1, digits: 2, limits: [-Infinity, Infinity] }),
      sl('sx', 'Stretch across', '%', { min: 20, max: 400, step: 1, limits: [0.0001, Infinity] }),
      sl('sy', 'Stretch up', '%', { min: 20, max: 400, step: 1, limits: [0.0001, Infinity] }),
      ui.check('Vertical', P.vertical, v => { upd(`${p.name}: ${v ? 'vertical' : 'across'}`, q => { q.params.vertical = v; }); kept(); }));
    if (wrap?.id === p.id) {
      own.push(h('div', { class: 'sub' }, `On ${doc.top(wrap.target)?.name || 'a part'}`),
        seg([['emboss', 'Emboss'], ['deboss', 'Deboss']], wrap.mode, v => { wrap.mode = v; if (wrap.slant) refreshFlat(); else reformSoon(); }),
        ui.slider('Turn', wrap.rot, 'deg', { min: -180, max: 180, step: 1, limits: [-Infinity, Infinity] }, v => { wrap.rot = v; reformSoon(); }, v => { wrap.rot = v; reformSoon(); if (wrap.slant) refreshFlat(true); }),
        ui.tip(ui.slider('Spiral', wrap.spiral, 'deg', { min: -60, max: 60, step: 1, limits: [-80, 80] }, v => { wrap.spiral = v; reformSoon(); }),
          'Tilts the line the letters sit on; the letters stay upright. Round a cylinder it climbs as a spiral.'),
        ui.tip(ui.slider('Smooth over', wrap.smooth, 'mm', { min: 0, max: 10, step: 0.1, digits: 1, limits: [0, Infinity] }, v => { wrap.smooth = v; reformSoon(); }),
          'Surface detail smaller than this is bridged; larger detail the letters follow. 0 follows every groove and edge.'),
        ui.tip(ui.check('Slant overhangs', wrap.slant, v => { wrap.slant = v; refreshFlat(); }),
          'Undersides of the letters (and the ceilings of cut-in letters) at 45 deg, so text on a wall prints without supports.'),
        h('div', { class: 'row' }, button('Done', () => finishWrap(), { go: true }), button('Cancel', () => cancelWrap())));
    } else {
      own.push(h('div', { class: 'row' }, button('Wrap onto a part', () => startWrapPick(p.id), { title: 'Bend the text onto another part: click where it goes, then press and drag to move it' })));
    }
  }
  if (p.flat) own.push(h('div', { class: 'row' }, button('Flat text again', () => flatAgain(p.id), { title: 'Back to the flat text, before it was wrapped' })));
  // a fit group's params are its settings and its picked faces, not sizes: it draws its own below
  let sizeRow = null;
  const rest = [];
  if (p.params && p.kind !== 'text' && p.mode !== 'fit' && p.kind !== 'array') {
    // sizes added to a shape since the part was made (a box's corner radius) show at their default
    const P = shownParams(p.kind, p.params);
    const word = k => KIND_LABELS[p.kind]?.[k] || LABELS[k] || k;
    const pf = (k, v, facets, unit = facets ? '' : UNITS[k] ?? 'mm') => {
      const f = ui.numfield(word(k), v, unit, nv => upd(`${p.name}: ${word(k).toLowerCase()} ${nv}`, q => { q.params[k] = facets ? Math.round(nv) : nv; }),
        { min: facets ? 3 : ZERO_OK.has(k) || p.kind === 'connect' ? 0 : 0.0001, step: facets ? 4 : k === 'fit' ? 0.05 : k === 'pitch' ? 0.05 : 1, lazy: true, digits: facets ? 0 : 4 });
      return SHAPE_TIPS[k] ? ui.tip(f, SHAPE_TIPS[k]) : f;
    };
    // threads: the metric size first, which sets diameter and pitch (and a nut's or head's size)
    if (THREAD_KINDS.has(p.kind)) {
      const cur = metricOf(P);
      const sizeSel = h('select', { class: 'box sel', 'aria-label': 'Metric size' },
        h('option', { value: '' }, cur ? 'Custom' : 'Custom size'), ...METRIC.map(x => h('option', { value: x.name, selected: x.name === cur }, x.name)));
      if (!cur) sizeSel.value = '';
      sizeSel.addEventListener('change', () => { if (sizeSel.value) upd(`${p.name}: ${sizeSel.value}`, q => Object.assign(q.params, metricParams(p.kind, sizeSel.value))); });
      own.push(ui.tip(h('div', { class: 'field' }, h('label', {}, 'Metric size'), sizeSel), 'Sets the diameter and the standard coarse pitch (and the hex size) for that size. The sizes below can still be typed.'));
    }
    // a box's three sizes on one row
    const xyz = ['x', 'y', 'z'].every(k => typeof P[k] === 'number');
    const sizeBox = (k, i) => {
      // the lock on: one size typed scales all three by the same factor
      const f = ui.numfield(word(k), P[k], '', nv => { if (!(nv > 0) || !(P[k] > 0)) return; const r = nv / P[k];
        upd(`${p.name}: all sizes x${+r.toFixed(4)}`, q => { for (const a of ['x', 'y', 'z']) q.params[a] = +(q.params[a] * r).toFixed(6); }); },
        { min: 0.0001, step: 1, lazy: true, digits: 4 });
      return SHAPE_TIPS[k] ? ui.tip(f, SHAPE_TIPS[k]) : f;
    };
    if (xyz) sizeRow = trio('Size, mm', ['x', 'y', 'z'].map((k, i) => mini(keepProp ? sizeBox(k, i) : pf(k, P[k], false, ''), 'WDH'[i])));
    for (const [k, v] of Object.entries(P)) {
      if (typeof v === 'boolean' && p.kind !== 'path') {   // a switch: a box to tick (text's Vertical has its own)
        const c = ui.check(word(k), v, nv => upd(`${p.name}: ${word(k).toLowerCase()} ${nv ? 'on' : 'off'}`, q => { q.params[k] = nv; }));
        rest.push(SHAPE_TIPS[k] ? ui.tip(c, SHAPE_TIPS[k]) : c);
        continue;
      }
      if (typeof v !== 'number') continue;   // a path's points, closed and inside are not sizes
      if (p.kind === 'path' && k === 'h') continue;   // its height is under Size, with width and depth
      if (xyz && (k === 'x' || k === 'y' || k === 'z')) continue;
      rest.push(pf(k, v, FACET_KEYS.has(k)));
    }
  }
  // Size, then Scale, then the lock that holds both together: on every kind, in this order
  if (!sizeRow) {
    const lb = m && boundsOf(m), sc = (p.view || p.xform).scale;
    sizeRow = trio('Size, mm', ['Width', 'Depth', 'Height'].map((label, i) => {
      const cur = lb ? (lb.hi[i] - lb.lo[i]) * Math.abs(sc[i]) : null;
      return mini(ui.numfield(label, cur == null ? '' : +cur.toFixed(4), '', v => {
        const q0 = doc.top(p.id);
        if (!q0 || !lb || !(v > 0) || !(cur > 0)) return;
        const r = handleResult({ p: q0, lb }, { kind: 'size', axis: i, side: 0, exact: true, size: v }, { shiftKey: keepProp });
        if (!r.same && !lock) holdView.set(p.id, r.view);
        if (!r.same) upd(r.label, q => { q.params = r.part.params; q.xform = r.part.xform; });
      }, { min: 0.0001, step: moveStep, lazy: true, digits: 4 }), 'WDH'[i]);
    }));
  }
  body.push(sizeRow,
    ...(panelScaleOn ? [trio('Scale, %', ['X', 'Y', 'Z'].map((a, i) => mini(ui.numfield(a, +(p.xform.scale[i] * 100).toFixed(4), '', v => upd(`Scale ${p.name}`, q => {
      if (!(v > 0)) return;
      const s0 = q.xform.scale, sign = s0[i] < 0 ? -1 : 1, mag0 = Math.abs(s0[i]) || 1;
      const f = (v / 100) / mag0;
      const next = keepProp ? s0.map(x => +(x * f).toFixed(6)) : s0.map((x, j) => (j === i ? sign * (v / 100) : x));
      q.xform = scaled(q, next);
    }), { min: 0.0001, step: 10, lazy: true, digits: 4 }), a)))] : []),
    keepBox());
  own.push(...rest);
  if (p.kind === 'array') own.push(...arrayBlock(p, upd));
  if (p.kind === 'group' && p.mode === 'fit' && p.children?.length > 1) {
    const prm = p.params || {};
    own.push(h('div', { class: 'sub' }, `Fitted into ${p.children[0].name}`));
    own.push(ui.tip(ui.numfield('Least weld', prm.contact ?? 0, 'mm2',
      v => upd(`${p.name}: least weld ${v} mm2`, q => { q.params = { ...q.params, contact: v }; }), { min: 0, step: 1, digits: 1, lazy: true }),
      'The cut face lands on the other part exactly, so its area is the weld. Under this it says so: a part hanging on a few mm2 breaks off.'));
    // a group's children cannot be picked in the view, so the fitted part is moved from here;
    // the cut follows at once, which is the whole use of a fit group
    for (const k of p.children.slice(1)) {
      own.push(ui.tip(trio(`${k.name}, mm`, ['X', 'Y', 'Z'].map((a, i) => mini(ui.numfield(a, +k.xform.pos[i].toFixed(4), '',
        v => { if (lock) { status(`${p.name} is locked (Ctrl+L).`); return; } doc.updateChild(k.id, `Move ${k.name} in ${p.name}`, q => { const pos = [...q.xform.pos]; pos[i] = +v.toFixed(6); q.xform = { ...q.xform, pos }; }); },
        { step: moveStep, lazy: true, digits: 3 }), a))), `Where ${k.name} sits inside the group. Move it and the cut is made again.`));
    }
  }
  // wrapped text locked to its part says so here (Ungroup in the row at the top unlocks it too)
  if (p.kind === 'group') { const lockRow = textLockRow(p); if (lockRow) own.push(lockRow); }
  if (p.frame && path3dOn) own.push(h('div', { class: 'row' }, button('Edit frame', () => editFrame(doc.top(p.id)), { title: 'Its 3D frame back in Path, where the part is now: add to it, then Make solid updates this part' })));
  // where the part really is: its middle in X and Y, its lowest point in Z (0 = on the plate)
  const wb = worldBox(p, p.view || p.xform);
  const at = wb ? [(wb.min.x + wb.max.x) / 2, (wb.min.y + wb.max.y) / 2, wb.min.z] : null;
  body.push(ui.tip(trio('Position, mm', [['Center X', 0], ['Center Y', 1], ['Bottom Z', 2]].map(([label, i]) => mini(ui.numfield(label, at ? +at[i].toFixed(4) : '', '',
    v => { if (at) upd(`Move ${p.name}`, q => { q.xform.pos[i] = +(q.xform.pos[i] + v - at[i]).toFixed(6); q.xform = snapped(q, q.xform); }); }, { step: moveStep, lazy: true, digits: 3 }), 'XYZ'[i]))),
    'X and Y: the middle of the part. Z: its lowest point (0 is on the plate).'));
  body.push(trio('Rotation, deg', ['X', 'Y', 'Z'].map((a, i) => mini(ui.numfield(a, p.xform.rot[i], '',
    v => upd(`Rotate ${p.name}`, q => { const r = [...q.xform.rot]; r[i] = v; q.xform = rotated(q, r); }), { step: 15, lazy: true, digits: 3 }), a))),
    rotActionsRow(false, false),
    h('div', { class: 'sub' }, 'Copies'),
    copiesRow(false, false),
    h('div', { class: 'sub' }, 'Align'),
    ...alignRows(false));
  // steps
  body.push(h('div', { class: 'sub' }, 'Steps'));
  (p.ops || []).forEach((op, i) => {
    const t = tools.find(x => x.id === op.tool);
    body.push(h('div', { class: 'steprow' }, h('span', {}, `${i + 1}. ${t?.stepLabel?.(op.params) || t?.title || op.tool}`),
      button('Remove', () => upd(`Remove step ${i + 1} from ${p.name}`, q => { q.ops.splice(i, 1); }), { small: true })));
  });
  // an open mesh can only be repaired; Repair itself only fits an imported mesh with no steps yet
  const open = m?.open;
  if (open) body.push(ui.tip(h('div', { class: 'note' }, 'Not closed'), 'It still moves, groups and exports as it is; cutting, hollowing and edge shaping close it for that step. Repair closes it for good.'));
  // every tool shows in a uniform 2-column grid; one that does not fit this part is greyed with its reason
  body.push(h('div', { class: 'row wrap steps' }, ...orderedTools().map(t => {
    const b = button(t.title, () => (t.scene ? startScene(t) : startStep(t, p.id)), { small: true, title: t.blurb });
    if (t.appliesTo && !t.appliesTo(p)) ui.off(b, t.notFor?.(p) || `${t.title} does not work on this part.`, status);
    return b;
  })));
  // a tool's settings open right here, under the button that opened them
  if ((step && step.partId === p.id) || sceneStep) body.push(stepCard);
  if (own.length) body.push(h('div', { class: 'sub' }, p.mode === 'fit' ? 'Fit' : p.kind === 'group' ? 'Group' : p.kind ? p.kind[0].toUpperCase() + p.kind.slice(1) : 'This part'), ...own);
  if (lock) body.push(h('div', { class: 'note' }, 'Locked: Ctrl+L to unlock.'));
  // the numbers and Export sit at the foot of the panel, so they stay put while the rest changes
  const info = h('div', { class: 'infobox' });
  if (m) {
    const b = wb;
    info.append(dimsBox(b && b.getSize(new Vector3())), ...bedNote(b), kv([['volume', `${(realVolume(p, m) / 1000).toFixed(2)} cm3`], ['triangles', count(m.tris.length / 9)], ['STL', `about ${sizeText(stlBytes(m.tris.length / 9))}`]]));
  }
  info.append(h('div', { class: 'row' }, button('Export this part...', () => exportDialog(), { small: true, title: 'Export only this part (Ctrl+E exports with the last choices)' })));
  body.push(info);
  inspector.replaceChildren(...body);
}

/** Keep proportions: one tick under Size and Scale; on, a typed size or scale moves all three. */
export let keepProp = false;
function keepBox() {
  const c = ui.check('Keep proportions', keepProp, v => { keepProp = v; inspectorFor = null; renderInspector(); });
  ui.tip(c, 'On: a size or scale typed for one axis changes all three by the same factor (as Shift does on a size handle).');
  c.classList.add('keepprop');
  return c;
}

/** Nothing selected: one part's sections, empty and greyed. A press says what is missing. */
const WHY_NONE = 'Select a part first: click it in the view or in the parts list.';
function idleBody() {
  const none = () => {};
  const empty = (title, names, letters) => trio(title, names.map((n, i) => mini(ui.numfield(n, '', '', none, { lazy: true }), letters[i])));
  const body = [
    seg([['solid', 'Solid'], ['hole', 'Hole']], null, none),
    h('div', { class: 'pairrow' }, colorPicker('', none), ui.check('Hide other parts', false, none)),
    h('div', { class: 'sub' }, 'Combine'), groupRow(),
    h('div', { class: 'sub' }, 'Part actions'), actionRow(false),
    ...historyNodes(null, false),
    undoRedoRow(),
    empty('Size, mm', ['Width', 'Depth', 'Height'], 'WDH'),
    ...(panelScaleOn ? [empty('Scale, %', ['X', 'Y', 'Z'], 'XYZ')] : []),
    keepBox(),
    empty('Position, mm', ['Center X', 'Center Y', 'Bottom Z'], 'XYZ'),
    empty('Rotation, deg', ['X', 'Y', 'Z'], 'XYZ'),
    rotActionsRow(false, true),
    h('div', { class: 'sub' }, 'Copies'),
    copiesRow(false, true),
    h('div', { class: 'sub' }, 'Align'),
    ...alignRows(false),
    h('div', { class: 'sub' }, 'Steps'),
    h('div', { class: 'row wrap steps' }, ...orderedTools().map(t => (t.scene ? button(t.title, () => startScene(t), { small: true, title: t.blurb }) : button(t.title, none, { small: true })))),
    h('div', { class: 'infobox' }, dimsBox(null), h('div', { class: 'row' }, button('Export this part...', none, { small: true }))),
  ];
  const wrap = h('div', {}, ...body);
  // every field and press is off and says why; a scene tool (it picks faces on any part) and the
  // keep-proportions tick (a setting, not an edit) stay live; the rings button greys itself
  for (const x of wrap.querySelectorAll('input, select, textarea')) if (!x.closest('.keepprop')) x.disabled = true;
  for (const b of wrap.querySelectorAll('button')) {
    if (b.classList.contains('off') || b.closest('.grouprow') || b.closest('.actrow') || b.classList.contains('ringsbtn')) continue;
    if (tools.some(t => t.scene && t.title === b.textContent)) continue;
    ui.off(b, WHY_NONE, status);
  }
  return body;
}

/** The outer size, large, in a frame with its caption on the line (a group box, not a button:
 *  no fill, no hover, the frame in the border gray). s: Vector3 or null while building. */
export function dimsBox(s) {
  return h('div', { class: 'dims' }, h('span', { class: 'cap' }, 'Outer size, mm'),
    ...['X', 'Y', 'Z'].map(a => h('div', { class: 'd' }, h('b', {}, s ? mm(s[a.toLowerCase()]) : '-'), h('span', {}, a))));
}

/** With a printer bed set: whether the box (world, mm) fits it, in words; how far past it on
 *  each axis it reaches if not. The bed is centred on the plate's middle, from z 0 up. */
export function bedPast(b) {
  if (!bed || !b || b.isEmpty()) return [];
  return [['X', Math.max(-bed.w / 2 - b.min.x, b.max.x - bed.w / 2)], ['Y', Math.max(-bed.d / 2 - b.min.y, b.max.y - bed.d / 2)],
    ...(bed.h > 0 ? [['Z', b.max.z - bed.h]] : [])].filter(([, v]) => v > 0.005);
}
export function bedNote(b) {
  if (!bed || !b || b.isEmpty()) return [];
  const past = bedPast(b);
  const size = `${bed.w} x ${bed.d}${bed.h ? ` x ${bed.h}` : ''}`;
  return [h('div', { class: 'note bednote' }, past.length ? `Past the ${size} bed: ${past.map(([a, v]) => `${a} by ${mm(v)} mm`).join(', ')}.` : `Fits the ${size} bed.`)];
}

/** A part's volume at its real size: its mesh is in its own frame, before scale. */
export const realVolume = (p, m) => (m.volume || 0) * Math.abs(((p.view || p.xform)?.scale || [1, 1, 1]).reduce((a, b) => a * b, 1));

/** Several parts selected: their numbers added up (size is the box round them all). */
/** Group, Ungroup, Intersect and Hull: a fixed 2x2 grid in the same place for 0, 1, or 2+ parts;
 *  what cannot apply is greyed and says why. */
function groupRow() {
  const two = sel.length > 1;
  const grouped = sel.some(id => { const k = doc.top(id)?.kind; return k === 'group' || k === 'array'; });
  const gBtn = button('Group', () => groupSel(), { small: true, title: 'Join the selected parts into one; holes among them cut the rest (Ctrl+G)' });
  const uBtn = button('Ungroup', () => ungroupSel(), { small: true, title: 'Back to separate parts; an array becomes its copies (Ctrl+Shift+G)' });
  const iBtn = button('Intersect', () => groupSel('intersect'), { small: true, title: 'Keep only where the selected parts overlap (Ctrl+I)' });
  const hBtn = button('Hull', () => groupSel('hull'), { small: true, title: 'Wrap the selected parts in one convex solid, as if shrink-wrapped (Edit > Hull)' });
  const b = [gBtn, uBtn, iBtn, hBtn];
  if (!sel.length) { for (const x of b) ui.off(x, WHY_NONE, status); return h('div', { class: 'row grouprow grid2' }, ...b); }
  if (!two) for (const x of [gBtn, iBtn, hBtn]) ui.off(x, 'Select two or more parts first (Shift+click, or drag a box).', status);
  if (!grouped) ui.off(uBtn, two ? 'None of these is a group or an array.' : 'This part is not a group or an array.', status);
  return h('div', { class: 'row grouprow grid2' }, ...b);
}

/** An array's settings: Line, Grid or Ring, its counts and spacing. The copied part itself is
 *  changed by ungrouping the array (each copy becomes a part of its own). */
function arrayBlock(p, upd) {
  const a = p.params, kid = p.children[0];
  const put = (label, fn) => upd(`${p.name}: ${label}`, q => { q.params = fn({ ...q.params }); });
  const num = (k, label, unit, o = {}) => ui.numfield(label, +(a[k] ?? 0).toFixed(4), unit, v => put(`${label.toLowerCase()} ${v}`, q => ({ ...q, [k]: v })),
    { lazy: true, digits: 3, step: moveStep, ...o });
  const count = (k, label) => num(k, label, '', { min: 1, step: 1, digits: 0 });
  const out = [h('div', { class: 'sub' }, `Array of ${kid.name}`),
    ui.tip(seg([['line', 'Line'], ['grid', 'Grid'], ['ring', 'Ring']], a.mode, v => put(v, q => ({ ...q, mode: v }))),
      'Line: copies one after another. Grid: rows and columns on the plate. Ring: copies turned round an upright axis.')];
  if (a.mode === 'grid') {
    out.push(trio('Count', [mini(count('nx', 'Across X'), 'X'), mini(count('ny', 'Across Y'), 'Y')]),
      trio('Spacing, mm', [mini(num('dx', 'Spacing X', ''), 'X'), mini(num('dy', 'Spacing Y', ''), 'Y')]));
  } else if (a.mode === 'ring') {
    // the axis is kept as a point; shown as the radius from the copied part's middle to it
    const kx = kid.xform.pos[0], ky = kid.xform.pos[1];
    const r = Math.hypot(kx - (a.cx ?? 0), ky - (a.cy ?? 0));
    const radius = ui.numfield('Radius', +r.toFixed(4), 'mm', v => put(`radius ${v}`, q => {
      const d = Math.hypot(kx - (q.cx ?? 0), ky - (q.cy ?? 0));
      const ux = d > 1e-9 ? (kx - q.cx) / d : 1, uy = d > 1e-9 ? (ky - q.cy) / d : 0;
      return { ...q, cx: +(kx - ux * v).toFixed(6), cy: +(ky - uy * v).toFixed(6) };
    }), { min: 0, step: moveStep, lazy: true, digits: 3 });
    out.push(count('n', 'Copies'), ui.tip(num('angle', 'Angle', 'deg', { step: 15 }), '360 spreads the copies evenly round a full turn; less fans them out, the last copy at the end.'),
      ui.tip(radius, 'From the middle of the copied part to the axis the copies turn about.'));
  } else {
    out.push(count('n', 'Copies'), trio('Step, mm', ['dx', 'dy', 'dz'].map((k, i) => mini(num(k, `Step ${'XYZ'[i]}`, ''), 'XYZ'[i]))));
  }
  const total = arrayCount(a);
  out.push(h('div', { class: 'note' }, `${total} cop${total === 1 ? 'y' : 'ies'} in all${total > 400 ? '. A large array takes a while to build.' : '.'}`));
  return out;
}

export function selTotals() {
  let tris = 0, vol = 0, all = true;
  const b = new Box3();
  for (const id of sel) {
    const p = doc.top(id), m = meshes.get(id);
    if (!p || !m) { all = false; continue; }
    tris += m.tris.length / 9;
    vol += realVolume(p, m);
    const wb = worldBox(p);
    if (wb) b.union(wb);
  }
  const s = b.isEmpty() ? null : b.getSize(new Vector3());
  // the same order as one part's: the outer size, the totals, Export at the foot
  return h('div', { class: 'infobox' }, ...(all ? [] : [h('div', { class: 'sub' }, 'Some still building')]),
    dimsBox(s), ...bedNote(b), kv([['volume', `${(vol / 1000).toFixed(2)} cm3`], ['triangles', count(tris)], ['STL', `about ${sizeText(stlBytes(tris))}`]]),
    h('div', { class: 'row' }, button('Export these parts...', () => exportDialog(), { small: true, title: 'Export only the selected parts, joined or one file each' })));
}

// ---- history view ---------------------------------------------------------------------------
export let past = null;     // {id, k, part, ready} while showing another form of a part
export let pastUi = null;
export let pastSeq = 0;
export let pastHideOthers = false;
export function pastLabel(k) {
  if (!pastUi) return;
  const { n, hist, cur, label } = pastUi;
  label.textContent = `${k === cur ? 'Now: ' : ''}${hist[k - 1].label}`;
  pastBanner.style.display = k !== cur ? '' : 'none';
  pastBanner.textContent = `HISTORY  -  step ${k} of ${n}. Let go to set it; Esc leaves it as it is.`;
}
/** The part in form k of its history, standing where the part stands now: the same middle in
 *  X and Y and the same bottom, and keeping its name, color and switches. Resolves to the part
 *  and its mesh. */
export async function formAt(id, k) {
  const p = doc.top(id), h0 = pastUi?.hist[k - 1];
  if (!p || !h0) return null;
  const s = h0.state;
  const q = { ...structuredClone(p), kind: s.kind, params: structuredClone(s.params), blob: s.blob, ops: structuredClone(s.ops || []), mode: s.mode,
    children: structuredClone(s.children), hole: s.hole, xform: { pos: [0, 0, 0], rot: [...s.xform.rot], scale: [...s.xform.scale] } };
  for (const k2 of Object.keys(q)) if (q[k2] === undefined) delete q[k2];
  await sendBlobs();
  const r = await pool.call('kern', { type: 'mesh', part: q });
  const now = worldBox(p);
  // where the form's own box lands with no move, then shift it onto the part's spot
  const M = matrix(q.xform).elements, t = r.tris, b = new Box3(), v = new Vector3();
  const stride = Math.max(1, Math.ceil(t.length / 3 / 600000));
  for (let i = 0; i < t.length / 3; i += stride) { const x = t[i * 3], y = t[i * 3 + 1], z = t[i * 3 + 2]; b.expandByPoint(v.set(M[0] * x + M[4] * y + M[8] * z, M[1] * x + M[5] * y + M[9] * z, M[2] * x + M[6] * y + M[10] * z)); }
  if (now && !b.isEmpty()) {
    const pos = [(now.min.x + now.max.x) / 2 - (b.min.x + b.max.x) / 2, (now.min.y + now.max.y) / 2 - (b.min.y + b.max.y) / 2, now.min.z - b.min.z];
    // its low corner on the lattice, as every placed part's is
    const lo = [b.min.x, b.min.y, b.min.z];
    q.xform.pos = pos.map((x, i) => +(x + onLattice(lo[i] + x) - (lo[i] + x)).toFixed(6));
  } else q.xform.pos = [...p.xform.pos];
  return { part: q, tris: r.tris, volume: r.volume, open: r.open };
}
export async function scrubTo(k) {
  if (!pastUi) return;
  const { n, cur, id } = pastUi;
  k = Math.max(1, Math.min(n, Math.round(k)));
  if (k === cur) { endPast(false); past = null; showHandles(); pastLabel(k); return; }   // no redraw: the slider is still being dragged
  const my = ++pastSeq;
  past = { id, k, ready: null };
  viewer.setHandles(null);
  pastLabel(k);
  const job = formAt(id, k);
  past.ready = job;
  try {
    const f = await job;
    if (my !== pastSeq || !past || !f) return;
    viewer.showPast([{ tris: f.tris, xform: f.part.xform, color: f.part.color, hole: f.part.hole }], [id], !pastHideOthers);
  } catch (err) { status(err.message, true); }
}
/** Let go of the slider (or Enter in its box): the part takes that form, as one step. */
export async function setPast(k) {
  if (!pastUi) return;
  const { n, cur, id } = pastUi;
  k = Math.max(1, Math.min(n, Math.round(k)));
  if (k === cur) { endPast(); return; }
  if (!past || past.k !== k) scrubTo(k);
  let f;
  try { f = await past?.ready; } catch { f = null; }
  if (!f) { endPast(); return; }
  const name = doc.top(id)?.name;
  endPast(false);
  const q = f.part;
  meshes.set(id, { key: shapeKey(q), tris: f.tris, volume: f.volume, open: f.open });   // already built: no rebuild
  doc.commit(`${name}: history step ${k} of ${n}`, parts => { const i = parts.findIndex(x => x.id === id); if (i >= 0) parts[i] = q; }, { kind: 'rollback', formStep: k });
  status(`${name} set to history step ${k} of ${n}: ${pastUi?.hist[k - 1]?.label || ''}. Ctrl+Z undoes that.`);
}
export function endPast(redraw = true) {
  const had = !!(past || viewer.past);
  past = null;
  pastSeq++;
  pastBanner.style.display = 'none';
  if (viewer.past) viewer.showPast(null);
  showHandles();
  if (had && redraw) renderInspector();
}

export function start1() {
inspector.addEventListener('focusout', () => setTimeout(catchUp, 0));
addEventListener('pointerdown', e => { pressing = !!e.target.closest?.('aside, .flyout'); }, true);
addEventListener('pointerup', released, true);
addEventListener('pointercancel', released, true);
}
