// Tooltips, color schemes, floating panels, plate and background pictures, the theme builder.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import * as folders from '../folders.js';
import { trace } from '../trace.js';
import { doc, sel, setSel } from './docsync.js';
import { defaultSpot, drag, uniqueName } from './parts.js';
import { pool } from './pool.js';
import { IMAGE_EXT, status } from './shell.js';
import { view, viewer } from './viewtools.js';
const { h, button, seg, mm } = ui;

// ---- tooltips and color schemes (remembered on this computer, with the home folder) ------------
// Tooltips: any control's title becomes its tip, shown only when switched on; a greyed control's
// tip says why it is off. Schemes: one accent family each, so nothing rests on telling hues apart.
export let tipsOn = false, scheme = 'mono';
export const SCHEMES = [
  ['mono', 'Monochrome (Achromatopsia)', 'Default: white and stepped grays only, high contrast, no hue reliance'],
  ['yellow', 'Yellow-cone (Stepped contrast)', 'Stepped luminance layers, teal/ice-cyan accents, rose-magenta errors (no yellow or dark-on-dark)'],
  ['protan', 'Protanopia (Red-blind)', 'Azure sky blue and warm gold on stepped cool-charcoal panels'],
  ['deutan', 'Deuteranopia (Green-blind)', 'Cobalt blue and crisp amber on stepped navy-slate panels'],
  ['tritan', 'Tritanopia (Blue-yellow)', 'Turquoise-teal and high-contrast coral-rose errors on stepped warm-slate panels'],
  ['green', 'Classic green', 'Original green theme with lifted borders and clearer grid lines'],
];
export const SCHEME_ALIASES = { blue: 'deutan' };
export let tipBox;
export let tipTimer = 0, tipFor = null;
export function setTips(on) { tipsOn = on; if (!on) tipBox.style.display = 'none'; folders.remember('tips', on).catch(() => {}); status(on ? 'Tooltips on.' : 'Tooltips off.'); }
export function setScheme(id, quiet = false) {
  id = SCHEME_ALIASES[id] || id;
  if (!SCHEMES.some(s => s[0] === id)) id = 'mono';
  scheme = id;
  document.documentElement.dataset.scheme = id;
  viewer?.setScheme?.(id);
  // picking a built-in scheme from the menu drops the built theme
  if (!quiet && customTheme) { clearTheme(); folders.remember('theme', null).catch(() => {}); }
  else if (customTheme) applyTheme(customTheme.colors);   // a remembered scheme arriving late keeps the theme on top
  if (!quiet) { folders.remember('scheme', id).catch(() => {}); status(`Color scheme: ${SCHEMES.find(s => s[0] === id)[1]}.`); }
}

// ---- floating panels (plate picture, background picture, theme builder) --------------------------
// One at a time, over the top left of the view, beside the view buttons. They change things live
// and close with their Close button or Esc.
export let floatEl = null;
export function floatPanel(title, kids, cls = '') {
  closeFloat();
  floatEl = h('div', { class: 'card floatpanel ' + cls, role: 'dialog', 'aria-label': title },
    h('h3', {}, title, h('span', { class: 'grow' }), button('Close', () => closeFloat(), { small: true })), ...kids);
  floatEl.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeFloat(); } });
  // drag it by its title bar anywhere over the view; it stays where it was put while open
  const bar = floatEl.firstChild, el = floatEl;
  bar.classList.add('dragbar');
  bar.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    e.preventDefault();   // no text selection sweeping across the page
    const r = el.getBoundingClientRect(), v = view.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    try { bar.setPointerCapture(e.pointerId); } catch { /* synthetic VR pointer */ }
    const move = ev => {
      el.style.left = Math.max(0, Math.min(v.width - r.width, ev.clientX - v.left - dx)) + 'px';
      el.style.top = Math.max(0, Math.min(v.height - 40, ev.clientY - v.top - dy)) + 'px';
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  if (floatAt[cls]) Object.assign(el.style, floatAt[cls]);
  new MutationObserver(() => { floatAt[cls] = { left: el.style.left, top: el.style.top }; }).observe(el, { attributes: true, attributeFilter: ['style'] });
  view.append(floatEl);
  return floatEl;
}
export const floatAt = {};   // where each kind of panel was last put, this session
export function closeFloat() { floatEl?.remove(); floatEl = null; }
export const pickFile = accept => new Promise(res => {
  const i = h('input', { type: 'file', accept, style: 'display:none' });
  i.addEventListener('change', () => { res(i.files[0] || null); i.remove(); });
  i.addEventListener('cancel', () => { res(null); i.remove(); });
  document.body.append(i);
  i.click();
});
export const fieldRow = (label, el) => h('div', { class: 'field wide' }, h('label', {}, label), el);
export const num = (label, v, unit, set, o = {}) => ui.numfield(label, v, unit, set, { lazy: true, digits: 2, step: 1, ...o });

// a picture on the plate, under the grid, to model over (session only)
export let platePic = null;   // {image, name, w, d, x, y, rot, opacity, aspect}
export function showPlatePic() { viewer.setPlateImage(platePic && { ...platePic }); }
export async function loadPlatePic(file, w = 200) {
  // drawn into a canvas first: a bitmap handed to the view straight would land upside down
  const bmp = await createImageBitmap(file);
  const image = document.createElement('canvas');
  image.width = bmp.width; image.height = bmp.height;
  image.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  const aspect = image.height / image.width;
  platePic = { image, file, name: file.name, w, d: +(w * aspect).toFixed(2), x: 0, y: 0, rot: 0, opacity: 0.8, aspect, mirrorX: false, mirrorY: false };
  showPlatePic();
  status(`${file.name} lies on the plate, ${mm(platePic.w)} x ${mm(platePic.d)} mm. View > Plate picture sets its size and place.`);
}
export function showPlatePicPanel() {
  const body = [];
  const load = button(platePic ? 'Other picture...' : 'Pick a picture...', async () => { const f = await pickFile(IMAGE_EXT.join(',')); if (f) { await loadPlatePic(f, platePic?.w || 200); showPlatePicPanel(); } });
  body.push(h('div', { class: 'row' }, load));
  if (platePic) {
    const P = platePic, set = (k, v) => { P[k] = v; if (k === 'w') P.d = +(v * P.aspect).toFixed(3); if (k === 'd') P.w = +(v / P.aspect).toFixed(3); showPlatePic(); };
    // width and depth keep the picture's shape: each follows the other
    const wField = num('Width', P.w, 'mm', v => { set('w', v); dField.set(P.d); }, { min: 0.1 });
    const dField = num('Depth', P.d, 'mm', v => { set('d', v); wField.set(P.w); }, { min: 0.1 });
    body.push(h('div', { class: 'note' }, P.name), wField, dField,
      num('Center X', P.x, 'mm', v => set('x', v)),
      num('Center Y', P.y, 'mm', v => set('y', v)),
      num('Turn', P.rot, 'deg', v => set('rot', v), { step: 15 }),
      ui.check('Mirror left to right', P.mirrorX, v => set('mirrorX', v)),
      ui.check('Mirror front to back', P.mirrorY, v => set('mirrorY', v)),
      ui.slider('See-through', Math.round((1 - P.opacity) * 100), '%', { min: 0, max: 95, step: 5 }, v => set('opacity', 1 - v / 100)),
      h('div', { class: 'row' }, button('Remove', () => { platePic = null; showPlatePic(); showPlatePicPanel(); status('Plate picture removed.'); })));
  }
  ui.tip(load, 'A picture lying flat on the plate under the grid, to model over. Not saved with the project.');
  floatPanel('Plate picture', body);
}
export let backdropImg;
export let backdrop = null;   // {url, file, name, opacity, x, y, scale, tiltX, tiltY, turn, depth}
export const BACKDROP0 = { opacity: 1, x: 0, y: 0, scale: 100, tiltX: 0, tiltY: 0, turn: 0, depth: 1200, mirror: false };
export function showBackdrop() {
  const b = backdrop;
  backdropImg.style.display = b ? '' : 'none';
  viewer.setBackdrop(!!b);
  if (!b) { backdropImg.removeAttribute('src'); return; }
  if (backdropImg.getAttribute('src') !== b.url) backdropImg.src = b.url;
  backdropImg.style.opacity = b.opacity;
  backdropImg.style.transform = `translate(${b.x}%, ${b.y}%) perspective(${b.depth}px) rotateX(${b.tiltX}deg) rotateY(${b.tiltY}deg) rotate(${b.turn}deg) scale(${b.scale / 100}) scaleX(${b.mirror ? -1 : 1})`;
}
export async function setBackdropFile(file) {
  if (backdrop?.url?.startsWith('blob:')) URL.revokeObjectURL(backdrop.url);
  backdrop = { ...BACKDROP0, ...(backdrop && { ...backdrop }), url: URL.createObjectURL(file), file, name: file.name };
  showBackdrop();
  status(`${file.name} is behind the view. View > Background picture tilts and scales it; View > Show grid hides the grid.`);
}
export function showBackdropPanel() {
  const body = [h('div', { class: 'row' }, button(backdrop ? 'Other picture...' : 'Pick a picture...', async () => { const f = await pickFile(IMAGE_EXT.join(',')); if (f) { await setBackdropFile(f); showBackdropPanel(); } }))];
  if (backdrop) {
    const B = backdrop, set = (k, v) => { B[k] = v; showBackdrop(); };
    body.push(h('div', { class: 'note' }, B.name),
      ui.slider('Scale', B.scale, '%', { min: 5, max: 400, step: 1 }, v => set('scale', v)),
      ui.slider('Move right', B.x, '%', { min: -100, max: 100, step: 0.5, digits: 1 }, v => set('x', v)),
      ui.slider('Move down', B.y, '%', { min: -100, max: 100, step: 0.5, digits: 1 }, v => set('y', v)),
      ui.slider('Tilt back', B.tiltX, 'deg', { min: -80, max: 80, step: 0.5, digits: 1 }, v => set('tiltX', v)),
      ui.slider('Tilt sideways', B.tiltY, 'deg', { min: -80, max: 80, step: 0.5, digits: 1 }, v => set('tiltY', v)),
      ui.slider('Turn', B.turn, 'deg', { min: -180, max: 180, step: 0.5, digits: 1 }, v => set('turn', v)),
      ui.check('Mirror', B.mirror, v => set('mirror', v)),
      ui.slider('Depth', B.depth, 'px', { min: 200, max: 4000, step: 10 }, v => set('depth', v)),
      ui.slider('See-through', Math.round((1 - B.opacity) * 100), '%', { min: 0, max: 95, step: 5 }, v => set('opacity', 1 - v / 100)),
      h('div', { class: 'row' }, button('Reset', () => { Object.assign(B, BACKDROP0); showBackdrop(); showBackdropPanel(); }), button('Remove', () => { URL.revokeObjectURL(B.url); backdrop = null; showBackdrop(); showBackdropPanel(); status('Background picture removed.'); })));
  }
  ui.tip(body[0].firstChild, 'A picture behind the model, to see a print in its place. It stays put on the screen, so it lines up from one view: turning the view moves the model, not the picture. Not saved with the project; a theme file can carry it.');
  floatPanel('Background picture', body);
}

// a picture opened or dropped: trace it into a part, lay it on the plate, or put it behind the view
export async function importPicture(file) {
  let image;
  try { image = await createImageBitmap(file); } catch { status(`${file.name}: this picture could not be read.`, true); return; }
  const W = image.width, H = image.height;
  const cv = new OffscreenCanvas(W, H), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(image, 0, 0);
  const data = cx.getImageData(0, 0, W, H);
  const o = { use: 'trace', threshold: 128, dark: true, smooth: 1, speck: 4, width: 100, height: 2 };
  let traced = null;
  const choice = await new Promise(res => {
    const d = h('dialog', { class: 'picdlg' });
    const done = v => { d.close(); d.remove(); res(v); };
    const prev = h('canvas', { class: 'picprev' });
    const scale = Math.min(1, 360 / W, 240 / H);
    prev.width = Math.max(1, Math.round(W * scale)); prev.height = Math.max(1, Math.round(H * scale));
    const pc = prev.getContext('2d');
    const note = h('div', { class: 'note' });
    const traceBox = h('div');
    let timer = 0;
    const redraw = () => {
      pc.imageSmoothingEnabled = true;
      pc.clearRect(0, 0, prev.width, prev.height);
      pc.globalAlpha = o.use === 'trace' ? 0.45 : 1;
      pc.drawImage(image, 0, 0, prev.width, prev.height);
      pc.globalAlpha = 1;
      if (o.use !== 'trace') { note.textContent = ''; return; }
      traced = trace(data, o);
      const glow = getComputedStyle(document.documentElement).getPropertyValue('--glow').trim() || '#7dcf7d';
      pc.strokeStyle = glow; pc.lineWidth = 1.5;
      for (const l of traced.loops) {
        pc.beginPath();
        for (let i = 0; i < l.length; i += 2) pc[i ? 'lineTo' : 'moveTo'](l[i] * scale, l[i + 1] * scale);
        pc.closePath(); pc.stroke();
      }
      const mmpx = o.width / W;
      note.textContent = traced.loops.length
        ? `${traced.loops.length} outline${traced.loops.length > 1 ? 's' : ''}, ${traced.loops.reduce((n, l) => n + l.length / 2, 0).toLocaleString('en-US')} points. Part ${mm(o.width)} x ${mm(H * mmpx)} x ${mm(o.height)} mm.`
        : 'No outline at this threshold: move it, or switch Solid between Dark and Light.';
    };
    const later = () => { clearTimeout(timer); timer = setTimeout(redraw, 120); };
    traceBox.append(
      ui.slider('Threshold', o.threshold, '', { min: 1, max: 255, step: 1 }, v => { o.threshold = v; later(); }),
      fieldRow('Solid is', seg([['dark', 'Dark'], ['light', 'Light']], 'dark', v => { o.dark = v === 'dark'; later(); })),
      num('Smoothing', o.smooth, 'px', v => { o.smooth = v; later(); }, { min: 0, step: 0.5 }),
      num('Drop specks under', o.speck, 'px2', v => { o.speck = v; later(); }, { min: 0, step: 1 }),
      num('Width', o.width, 'mm', v => { o.width = v; later(); }, { min: 0.01 }),
      num('Height', o.height, 'mm', v => { o.height = v; }, { min: 0.01, step: 0.5 }));
    const plateBox = h('div', { style: 'display:none' }, num('Width on the plate', 200, 'mm', v => { o.plateW = v; }, { min: 0.1 }),
      h('div', { class: 'note' }, 'View > Plate picture moves, turns and sizes it later.'));
    const bgBox = h('div', { style: 'display:none' }, h('div', { class: 'note' }, 'View > Background picture tilts, scales and moves it.'));
    const go = button('Add part', () => done(o.use), { go: true });
    const useSeg = seg([['trace', 'Trace'], ['plate', 'On the plate'], ['back', 'Background']], 'trace', v => {
      o.use = v;
      traceBox.style.display = v === 'trace' ? '' : 'none'; plateBox.style.display = v === 'plate' ? '' : 'none'; bgBox.style.display = v === 'back' ? '' : 'none';
      go.textContent = { trace: 'Add part', plate: 'Lay it down', back: 'Put it behind' }[v];
      redraw();
    });
    d.append(h('h3', {}, `${file.name}  (${W} x ${H} px)`), useSeg, prev, traceBox, plateBox, bgBox, note,
      h('div', { class: 'row' }, go, button('Cancel', () => done(null))));
    d.addEventListener('cancel', () => done(null));
    document.body.append(d);
    d.showModal();
    redraw();
  });
  if (!choice) { status('Picture not used.'); return; }
  if (choice === 'plate') { await loadPlatePic(file, o.plateW || 200); return; }
  if (choice === 'back') { await setBackdropFile(file); return; }
  traced ||= trace(data, o);
  if (!traced.loops.length) { status(`${file.name}: no outline at that threshold, so no part was made.`, true); return; }
  const k = o.width / W;
  const rings = traced.loops.map(l => { const r = []; for (let i = 0; i < l.length; i += 2) r.push([(l[i] - W / 2) * k, (H / 2 - l[i + 1]) * k]); return r; });
  try {
    status(`${file.name}: extruding...`);
    const r = await pool.call('kern', { type: 'extrude', rings, height: o.height });
    const t = r.tris.slice();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity;
    for (let i = 0; i < t.length; i += 3) {
      if (t[i] < x0) x0 = t[i]; if (t[i] > x1) x1 = t[i];
      if (t[i + 1] < y0) y0 = t[i + 1]; if (t[i + 1] > y1) y1 = t[i + 1];
      if (t[i + 2] < z0) z0 = t[i + 2];
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    for (let i = 0; i < t.length; i += 3) { t[i] -= cx; t[i + 1] -= cy; t[i + 2] -= z0; }
    const blob = doc.addBlob(t);
    const id = doc.add({ kind: 'mesh', blob, name: uniqueName(file.name.replace(/\.[^.]+$/, '')), xform: defaultSpot() }, `Trace ${file.name}`);
    setSel([id]);
    status(`Traced ${file.name}: ${traced.loops.length} outlines, ${mm(o.width)} mm wide, ${mm(o.height)} mm high.`);
  } catch (err) { status(`${file.name}: ${err.message}`, true); }
}

// ---- theme builder ------------------------------------------------------------------------------
// Every color of the app and the view, by what it is used for. Pick one, move it, and the app
// changes as you go; a small preview marks where it is used (in words and a dashed frame, not
// by hue). Saved and loaded as a file; the last one is remembered with the other settings.
export const THEME_ROLES = [
  ['--bg', 'Background', 'Behind everything: the page, the panel'],
  ['--panel', 'Panels', 'Cards, menus, dialogs'],
  ['--hex', 'Controls', 'Buttons and lists'],
  ['--hex-hover', 'Control under the pointer'],
  ['--hex-active', 'Control pressed'],
  ['--black', 'Number boxes', 'Inside typing boxes'],
  ['--border', 'Borders', 'Lines round panels and controls'],
  ['--gray', 'Quiet text', 'Labels and notes'],
  ['--gray-lt', 'Text', 'Most text'],
  ['--green', 'Accent', 'Good-state words'],
  ['--green-dk', 'Accent fill', 'Chosen tab, chosen button'],
  ['--green-dim', 'Accent line', 'Focus frames, dialog borders'],
  ['--glow', 'Bright accent', 'Values, ticks, chosen text'],
  ['--yellow', 'Error', 'ERROR lines only'],
  ['view.bg', 'View background', 'Behind the plate'],
  ['view.plate', 'Plate'],
  ['view.grid', 'Grid, 1 mm lines'],
  ['view.gridMajor', 'Grid, 10 mm lines'],
  ['view.select', 'Selected part outline'],
  ['view.inside', 'Inside of a cut'],
  ['view.guide', 'Guide lines on the plate'],
];
export const VIEW_DEFAULT = { bg: '#0a0a0a', plate: '#141414', grid: '#454545', gridMajor: '#7a7a7a' };
export const SCHEME_VIEW = {
  mono:   { bg: '#0a0a0a', plate: '#141414', grid: '#454545', gridMajor: '#7a7a7a', select: '#ffffff', inside: '#484848', guide: '#8a8a8a', fault: '#ffe066' },
  yellow: { bg: '#080a10', plate: '#141924', grid: '#4a5775', gridMajor: '#8599c2', select: '#b8f8ff', inside: '#185466', guide: '#d49bff', fault: '#ff85c0' },
  protan: { bg: '#090c10', plate: '#141a22', grid: '#435063', gridMajor: '#7c92b0', select: '#b3e2ff', inside: '#1c4d73', guide: '#56b4e9', fault: '#ffd166' },
  deutan: { bg: '#090b10', plate: '#141924', grid: '#445066', gridMajor: '#7d91b5', select: '#c4dcff', inside: '#1f4478', guide: '#4d8eff', fault: '#ffe066' },
  tritan: { bg: '#0b0a0e', plate: '#17151c', grid: '#4d4859', gridMajor: '#8a829c', select: '#aef7ee', inside: '#175452', guide: '#2dd4bf', fault: '#ff7a93' },
  green:  { bg: '#0a0a0a', plate: '#131713', grid: '#3c4a3c', gridMajor: '#698069', select: '#7dcf7d', inside: '#2d5a2d', guide: '#4f964f', fault: '#ffe066' },
};
export let customTheme = null;   // {colors: {role: '#rrggbb'}} while a built theme is on
export let themeSaveTimer = 0;
export function themeNow() {
  const cs = getComputedStyle(document.documentElement), out = {};
  for (const [r] of THEME_ROLES) {
    if (r.startsWith('--')) out[r] = toHex(cs.getPropertyValue(r).trim());
    else out[r] = customTheme?.colors[r] || { ...VIEW_DEFAULT, ...SCHEME_VIEW[scheme] }[r.slice(5)];
  }
  return out;
}
export function applyTheme(colors) {
  const root = document.documentElement;
  const view = {};
  for (const [r, v] of Object.entries(colors)) {
    if (!/^#[0-9a-f]{6}$/i.test(v)) continue;
    if (r.startsWith('--')) root.style.setProperty(r, v);
    else if (r.startsWith('view.')) view[r.slice(5)] = v;
  }
  viewer.setViewColors(view);
}
export function clearTheme() {
  for (const [r] of THEME_ROLES) if (r.startsWith('--')) document.documentElement.style.removeProperty(r);
  customTheme = null;
  viewer.setViewColors({ ...VIEW_DEFAULT, ...SCHEME_VIEW[scheme] });
}
export function toHex(c) {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map(x => x + x).join('').toLowerCase();
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
  return m ? '#' + m.slice(1, 4).map(x => (+x).toString(16).padStart(2, '0')).join('') : '#000000';
}
export const hexToRgb = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16) / 255);
export function rgbToHsl([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l * 100];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hh * 60, s * 100, l * 100];
}
export function hslToHex(hh, s, l) {
  s /= 100; l /= 100;
  const k = n => (n + hh / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
export const luminance = x => hexToRgb(x).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

export function showThemeBuilder() {
  const colors = themeNow();
  let role = '--glow';
  const list = h('div', { class: 'rolelist', role: 'listbox', 'aria-label': 'Colors of the app' });
  const editor = h('div');
  const prevBox = h('div', { class: 'themeprev' });
  prevBox.dataset.roles = '--bg';
  const used = h('div', { class: 'note' });
  // the preview: a small panel and a small view, each element tagged with the roles it uses
  const P = (tag, roles, attrs, ...kids) => { const e = h(tag, attrs, ...kids); e.dataset.roles = roles; return e; };
  prevBox.append(
    P('div', '--panel --border', { class: 'tp-card' },
      P('div', '--gray', { class: 'tp-label' }, 'Width'),
      P('div', '--black --glow', { class: 'tp-field' }, '20.00'),
      P('div', '--hex --gray-lt --border', { class: 'tp-btn' }, 'Button'),
      P('div', '--green-dk --glow', { class: 'tp-on' }, 'Chosen'),
      P('div', '--hex-hover --glow', { class: 'tp-hover' }, 'Under pointer'),
      P('div', '--yellow', { class: 'tp-err' }, 'ERROR  example'),
      P('div', '--green-dim', { class: 'tp-focus' }, 'Focus frame')),
    P('div', 'view.bg', { class: 'tp-view' },
      P('div', 'view.plate view.grid view.gridMajor', { class: 'tp-plate' }),
      P('div', 'view.select', { class: 'tp-part' }),
      P('div', 'view.inside', { class: 'tp-cut' }),
      P('div', 'view.guide', { class: 'tp-guide' })));
  const paintPreview = () => {
    const c = colors, s = (sel, css) => prevBox.querySelectorAll(sel).forEach(e => Object.assign(e.style, css));
    prevBox.style.background = c['--bg'];
    prevBox.classList.toggle('uses', role === '--bg');
    s('.tp-card', { background: c['--panel'], borderColor: c['--border'] });
    s('.tp-label', { color: c['--gray'] });
    s('.tp-field', { background: c['--black'], color: c['--glow'], borderColor: c['--border'] });
    s('.tp-btn', { background: c['--hex'], color: c['--gray-lt'], borderColor: c['--border'] });
    s('.tp-on', { background: c['--green-dk'], color: c['--glow'] });
    s('.tp-hover', { background: c['--hex-hover'], color: c['--glow'] });
    s('.tp-err', { color: c['--yellow'] });
    s('.tp-focus', { borderColor: c['--green-dim'], color: c['--gray-lt'] });
    s('.tp-view', { background: c['view.bg'] });
    s('.tp-plate', { background: `${c['view.plate']} repeating-linear-gradient(90deg, ${c['view.gridMajor']} 0 1px, transparent 1px 30px), repeating-linear-gradient(0deg, ${c['view.grid']} 0 1px, transparent 1px 6px)` });
    s('.tp-part', { outlineColor: c['view.select'] });
    s('.tp-cut', { background: c['view.inside'] });
    s('.tp-guide', { borderColor: c['view.guide'] });
    prevBox.querySelectorAll('[data-roles]').forEach(e => e.classList.toggle('uses', e.dataset.roles.split(' ').includes(role)));
    const r = THEME_ROLES.find(x => x[0] === role);
    used.textContent = `${r[1]}: ${r[2] || 'see the marked part of the preview'}. Marked with a dashed frame above.`;
  };
  const set = (r, v) => {
    colors[r] = v;
    customTheme = { colors: { ...colors } };
    applyTheme({ [r]: v });
    clearTimeout(themeSaveTimer); themeSaveTimer = setTimeout(() => folders.remember('theme', customTheme?.colors || null).catch(() => {}), 300);   // not on every drag step
    paintPreview();
    const row = list.querySelector(`[data-r="${r}"]`);
    row.querySelector(".rv").textContent = v; row.querySelector(".chip").style.background = v;
  };
  const edit = () => {
    const v = colors[role], [hh, ss, ll] = rgbToHsl(hexToRgb(v));
    // a background is measured against the text on it; anything else against its background
    const [againstRole, againstName] = role === '--bg' || role === '--panel' || role === '--hex' || role === '--black' ? ['--gray-lt', 'Text']
      : role === 'view.bg' ? ['view.gridMajor', 'Grid, 10 mm lines'] : role.startsWith('view.') ? ['view.bg', 'View background'] : ['--bg', 'Background'];
    const ratio = h('div', { class: 'note' });
    const showRatio = () => { ratio.textContent = `Contrast with ${againstName}: ${contrast(colors[role], colors[againstRole]).toFixed(2)} to 1.`; };
    let H0 = hh, S0 = ss, L0 = ll;
    const hexIn = h('input', { type: 'text', class: 'hex-in', value: v, spellcheck: 'false', 'aria-label': 'Hex' });
    // the picker: a field of strength (across) and lightness (down) for the hue, and a hue strip.
    // A click picks; dragging keeps picking; arrow keys move it one step (Shift: ten).
    const field = h('canvas', { class: 'cpick', width: 220, height: 130, tabindex: 0, 'aria-label': 'Strength across, lightness down' });
    const strip = h('canvas', { class: 'cstrip', width: 220, height: 14, tabindex: 0, 'aria-label': 'Hue' });
    const paint = () => {
      const fx = field.getContext('2d'), W = field.width, Hh = field.height;
      for (let y = 0; y < Hh; y += 2) for (let x = 0; x < W; x += 2) { fx.fillStyle = hslToHex(H0, x / (W - 1) * 100, 100 - y / (Hh - 1) * 100); fx.fillRect(x, y, 2, 2); }
      const px = S0 / 100 * (W - 1), py = (1 - L0 / 100) * (Hh - 1);
      fx.lineWidth = 2; fx.strokeStyle = L0 > 50 ? '#000000' : '#ffffff'; fx.beginPath(); fx.arc(px, py, 6, 0, Math.PI * 2); fx.stroke();
      const sx = strip.getContext('2d');
      for (let x = 0; x < strip.width; x++) { sx.fillStyle = hslToHex(x / (strip.width - 1) * 359, 100, 50); sx.fillRect(x, 0, 1, strip.height); }
      const hx = H0 / 359 * (strip.width - 1);
      sx.lineWidth = 2; sx.strokeStyle = '#000000'; sx.strokeRect(hx - 2, 1, 4, strip.height - 2); sx.strokeStyle = '#ffffff'; sx.strokeRect(hx - 3, 0, 6, strip.height);
    };
    const apply = () => { const x = hslToHex(H0, S0, L0); hexIn.value = x; set(role, x); showRatio(); paint(); };
    const drag = (el, fn) => {
      let held = false;
      el.addEventListener('pointerdown', e => { e.preventDefault(); el.focus(); held = true; try { el.setPointerCapture(e.pointerId); } catch { /* synthetic VR pointer */ } fn(e); });
      el.addEventListener('pointermove', e => { if (held || el.hasPointerCapture?.(e.pointerId)) fn(e); });
      const end = () => { held = false; };
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    };
    const at = (el, e) => { const r = el.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; };
    drag(field, e => { const [x, y] = at(field, e); S0 = x * 100; L0 = (1 - y) * 100; apply(); });
    drag(strip, e => { H0 = at(strip, e)[0] * 359; apply(); });
    field.addEventListener('keydown', e => {
      const d = e.shiftKey ? 10 : 1, k = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[e.key];
      if (!k) return; e.preventDefault(); e.stopPropagation();
      S0 = Math.max(0, Math.min(100, S0 + k[0])); L0 = Math.max(0, Math.min(100, L0 + k[1])); apply();
    });
    strip.addEventListener('keydown', e => {
      const d = (e.shiftKey ? 10 : 1) * ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key] || 0);
      if (!d) return; e.preventDefault(); e.stopPropagation();
      H0 = (H0 + d + 360) % 360; apply();
    });
    hexIn.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') hexIn.blur(); });
    hexIn.addEventListener('change', () => { const x = hexIn.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(x)) { set(role, (x[0] === '#' ? x : '#' + x).toLowerCase()); edit(); } else hexIn.classList.add('bad'); });
    editor.replaceChildren(h('div', { class: 'sub' }, THEME_ROLES.find(x => x[0] === role)[1]), field, strip,
      h('div', { class: 'hexrow' }, 'Hex', hexIn), ratio);
    paint();
    showRatio();
  };
  const pickRole = r => { role = r; list.querySelectorAll('.citem').forEach(b => { const on = b.dataset.r === r; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.querySelector('.ctick').textContent = on ? '✓' : ''; }); edit(); paintPreview(); };
  for (const [r, name] of THEME_ROLES) {
    const b = h('button', { type: 'button', class: 'citem', role: 'option', onclick: () => pickRole(r) },
      h('span', { class: 'ctick' }), h('span', { class: 'chip', style: `background:${colors[r]}` }), h('span', { class: 'rn' }, name), h('span', { class: 'rv' }, colors[r]));
    b.dataset.r = r;
    list.append(b);
  }
  list.addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...list.children], i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault(); e.stopPropagation();
    const n = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
    n.focus(); pickRole(n.dataset.r);
  });
  // which pictures go in the file: either, both or neither (a box is greyed when that picture is not loaded)
  const withBack = ui.check('Include the background picture', !!backdrop, () => {});
  const withPlate = ui.check('Include the plate picture', !!platePic, () => {});
  if (!backdrop) { withBack.querySelector('input').disabled = true; ui.tip(withBack, 'No background picture is loaded'); }
  if (!platePic) { withPlate.querySelector('input').disabled = true; ui.tip(withPlate, 'No plate picture is loaded'); }
  const dataUrl = file => new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
  const PLATE_KEYS = ['w', 'd', 'x', 'y', 'rot', 'opacity', 'mirrorX', 'mirrorY'];
  const save = button('Save theme...', async () => {
    const out = { app: 'Workingtitle3D', kind: 'theme', version: 1, colors: { ...colors } };
    if (withBack.querySelector('input').checked && backdrop?.file) {
      out.background = { ...Object.fromEntries(Object.keys(BACKDROP0).map(k => [k, backdrop[k]])), name: backdrop.name, data: await dataUrl(backdrop.file) };
    }
    if (withPlate.querySelector('input').checked && platePic?.file) {
      out.plate = { ...Object.fromEntries(PLATE_KEYS.map(k => [k, platePic[k]])), name: platePic.name, data: await dataUrl(platePic.file) };
    }
    const bytes = new TextEncoder().encode(JSON.stringify(out, null, 1));
    await saveBytes(bytes, 'my theme.wt3dtheme', 'Workingtitle3D theme', 'application/json', '.wt3dtheme');
  });
  const load = button('Load theme...', async () => {
    const f = await pickFile('.wt3dtheme,.json');
    if (!f) return;
    try {
      const t = JSON.parse(await f.text());
      if (t?.kind !== 'theme' || typeof t.colors !== 'object') throw new Error('not a Workingtitle3D theme');
      clearTheme();
      customTheme = { colors: { ...themeNow(), ...t.colors } };
      applyTheme(customTheme.colors);
      folders.remember('theme', customTheme.colors).catch(() => {});
      if (t.background?.data) {
        const file = new File([await (await fetch(t.background.data)).blob()], t.background.name || 'background');
        await setBackdropFile(file);
        Object.assign(backdrop, Object.fromEntries(Object.keys(BACKDROP0).filter(k => ['number', 'boolean'].includes(typeof t.background[k])).map(k => [k, t.background[k]])));
        showBackdrop();
      } else if (backdrop) { URL.revokeObjectURL(backdrop.url); backdrop = null; showBackdrop(); }
      if (t.plate?.data) {
        const file = new File([await (await fetch(t.plate.data)).blob()], t.plate.name || 'plate');
        await loadPlatePic(file, t.plate.w || 200);
        Object.assign(platePic, Object.fromEntries(PLATE_KEYS.filter(k => ['number', 'boolean'].includes(typeof t.plate[k])).map(k => [k, t.plate[k]])));
        showPlatePic();
      }
      const pics = [t.background?.data && 'background', t.plate?.data && 'plate'].filter(Boolean);
      status(`Theme ${f.name} loaded${pics.length ? ` with its ${pics.join(' and ')} picture${pics.length > 1 ? 's' : ''}` : ''}.`);
      showThemeBuilder();
    } catch (err) { status(`${f.name}: ${err.message}`, true); }
  });
  const reset = button('Back to built-in', () => { clearTheme(); folders.remember('theme', null).catch(() => {}); status(`Theme builder colors cleared: the ${SCHEMES.find(s => s[0] === scheme)[1]} scheme again.`); showThemeBuilder(); });
  floatPanel('Theme builder', [h('div', { class: 'themecols' }, list, h('div', {}, editor, prevBox, used)),
    withBack, withPlate, h('div', { class: 'row wrap' }, save, load, reset)], 'themepanel');
  pickRole(role);
}
/** Write bytes to a file the user picks, or to downloads. */
export async function saveBytes(bytes, name, desc, mime, ext) {
  if (window.showSaveFilePicker) {
    try {
      const fh = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: desc, accept: { [mime]: [ext] } }] });
      const w = await fh.createWritable(); await w.write(bytes); await w.close();
      status(`Saved ${fh.name}.`);
      return;
    } catch (err) { if (err.name === 'AbortError') { status('Not saved.'); return; } }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  status(`Saved ${name} to downloads.`);
}

export function start1() {
document.documentElement.dataset.scheme = scheme;   // the page's colors at once; the view's follow below
tipBox = h('div', { class: 'tipbox', role: 'tooltip' });
document.body.append(tipBox);
document.addEventListener('pointerover', e => {
  const el = e.target.closest?.('[title], [data-tip]');
  if (el?.title) { el.dataset.tip ||= el.title; el.removeAttribute('title'); }   // never the browser's own
  if (el === tipFor) return;
  tipFor = el; clearTimeout(tipTimer); tipBox.style.display = 'none';
  if (!el || !tipsOn || !el.dataset.tip) return;
  tipTimer = setTimeout(() => {
    tipBox.textContent = el.dataset.tip;
    tipBox.style.display = 'block';
    const r = el.getBoundingClientRect(), w = tipBox.offsetWidth, hh = tipBox.offsetHeight;
    tipBox.style.left = Math.max(4, Math.min(innerWidth - w - 4, r.left)) + 'px';
    tipBox.style.top = (r.bottom + 6 + hh > innerHeight ? r.top - hh - 6 : r.bottom + 6) + 'px';
  }, 400);
});
document.addEventListener('pointerdown', () => { clearTimeout(tipTimer); tipBox.style.display = 'none'; });
folders.recall('tips').then(v => { if (v) tipsOn = true; });
// the remembered scheme, else the default (Monochrome); aliases map legacy names
folders.recall('scheme').then(v => setScheme(SCHEME_ALIASES[v] || (SCHEMES.some(s => s[0] === v) ? v : scheme), true), () => setScheme(scheme, true));
}

export function start2() {

// a picture behind the view, tilted and scaled to line up with the model (session only)
backdropImg = h('img', { class: 'backdrop', alt: '', style: 'display:none' });
view.prepend(backdropImg);
folders.recall('theme').then(c => { if (c && typeof c === 'object') { customTheme = { colors: c }; applyTheme(c); } });
}
