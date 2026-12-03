// generative panel: a part turned into a frame that follows its load. Auto holds the bottom
// and pushes the top; a look sets the shape in one click; the seed picks the layout. Picking
// faces by hand and every single setting are folded away below.
import { problem, kinds } from './limits.js';

// one click sets these together; any setting changed by hand after leaves no look lit
const LOOKS = {
  light: { keep: 20, res: 24, cellMin: 5, cellMax: 12, tMin: 0.8, tMax: 1.8, core: 0, follow: 0.8 },
  balanced: { keep: 30, res: 24, cellMin: 4, cellMax: 10, tMin: 1, tMax: 2.4, core: 0.8, follow: 0.8 },
  strong: { keep: 45, res: 24, cellMin: 3, cellMax: 8, tMin: 1.2, tMax: 3.2, core: 0.6, follow: 0.7 },
};

/** Auto's faces, in the part's own frame: the flat bottom held, the flat top pushed; a part
 *  with no flat bottom or top uses its lowest and highest facet. */
function autoFaces(t) {
  const n = t.length / 9;
  let zlo = Infinity, zhi = -Infinity;
  for (let i = 2; i < t.length; i += 3) { zlo = Math.min(zlo, t[i]); zhi = Math.max(zhi, t[i]); }
  const tol = 1e-3 * Math.max(1, zhi - zlo);
  let bot = -1, top = -1, low = -1, high = -1, cLow = Infinity, cHigh = -Infinity, aBot = 0, aTop = 0;
  for (let f = 0; f < n; f++) {
    const i = f * 9;
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    const cz = ux * vy - uy * vx, a = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, cz) || 1, nz = cz / a;
    const z = (t[i + 2] + t[i + 5] + t[i + 8]) / 3;
    if (z < cLow) { cLow = z; low = f; }
    if (z > cHigh) { cHigh = z; high = f; }
    if (nz < -0.999 && Math.abs(z - zlo) < tol && a > aBot) { aBot = a; bot = f; }
    if (nz > 0.999 && Math.abs(z - zhi) < tol && a > aTop) { aTop = a; top = f; }
  }
  return [{ tri: bot >= 0 ? bot : low, tag: 'hold', flat: true }, { tri: top >= 0 ? top : high, tag: 'push', flat: true }];
}

export default {
  id: 'generative',
  title: 'Generative frame',
  blurb: 'Turn a part into a light frame that follows its load. Auto holds the bottom and pushes the top; pick a look and a seed, or pick the faces by hand.',
  suffix: 'frame',
  live: false,
  needsFace: true,
  multiFace: true,
  smoothFaces: true,                   // a click on a round wall takes the whole wall
  faceTags: ['hold', 'push'],          // a click tags the face with the kind set in the panel; the first kind is drawn dim
  faceTag: p => p.mode,
  defaults: {
    mode: 'hold', dir: 'into', rounds: 24,
    ...LOOKS.balanced, style: 'struts', blend: 1, jitter: 0.7,
    skin: 0, pad: 2, detail: 0.5, pattern: 1, expand: 1,
  },
  stepLabel: p => `Generative frame, ${p.style}, keep ${p.keep} %, seed ${p.pattern}`,

  validate(p, { selection } = {}) {
    const bad = problem(p);
    if (bad) return bad;
    const { hold, push } = kinds(selection);
    if (!hold.length) return { wait: 'Press Auto, or click the faces the part is held by.' };
    if (!push.length) return { wait: 'Set Click faces as to Pushed, then click the faces it is pushed on.' };
    return null;
  },

  panel(el, api) {
    const { ui, params: p } = api;
    const faceLine = ui.h('div', { class: 'note' });
    const big = ui.h('div', { class: 'note' });
    const fields = {};
    let look;
    const set = (k, v) => { p[k] = v; if (k in LOOKS.balanced) look.set(''); api.set(k, v); };
    const sl = (label, k, unit, o, tip) => ui.tip(fields[k] = ui.slider(label, p[k], unit, o, v => { p[k] = v; }, v => set(k, v)), tip);
    const num = (label, k, unit, o, tip, after) => ui.tip(fields[k] = ui.numfield(label, p[k], unit, v => { set(k, v); after?.(); }, { lazy: true, ...o }), tip);
    const update = () => {
      const { hold, push } = kinds(api.selection());
      const next = !hold.length ? 'Press Auto, or pick faces by hand.' : !push.length ? 'Pick a pushed face by hand.' : '';
      faceLine.textContent = `${hold.length} held (dark), ${push.length} pushed (light). ${next}`;
      // a fine surface on a big part is slow and heavy: say so, never stop it
      const b = api.model()?.bounds;
      const cells = b ? [0, 1, 2].reduce((s, a) => s * ((b.hi[a] - b.lo[a]) / p.detail + 8), 1) : 0;
      big.textContent = cells > 6e7 ? `Warning: surface detail ${p.detail} mm makes about ${Math.round(cells / 1e6)} million grid cells, which is slow and may run out of memory.` : '';
    };
    const fold = (label, ...kids) => {
      const box = ui.h('div', { style: 'display:none' }, ...kids);
      const btn = ui.button(`${label} ▸`, () => { const open = box.style.display === 'none'; box.style.display = open ? '' : 'none'; btn.textContent = `${label} ${open ? '▾' : '▸'}`; }, { small: true });
      return [ui.h('div', { class: 'row wrap' }, btn), box];
    };

    const auto = ui.tip(ui.button('Auto', () => {
      const t = api.mesh();
      if (!t) return;
      api.pickFaces(autoFaces(t));
      api.preview();
    }, { go: true }), 'Holds the bottom face, pushes the top face, then previews.');
    look = ui.seg([['light', 'Light'], ['balanced', 'Balanced'], ['strong', 'Strong']], 'balanced', v => {
      Object.assign(p, LOOKS[v]);
      for (const [k, x] of Object.entries(LOOKS[v])) fields[k]?.set(x);
      api.set('keep', p.keep);
      look.set(v);
    });
    const seed = num('Seed', 'pattern', '', { min: 0, max: 99999, step: 1, digits: 0 }, 'Another number gives another layout of the same cells.');
    const roll = ui.button('Random', () => { const v = Math.floor(Math.random() * 100000); fields.pattern.set(v); p.pattern = v; api.set('pattern', v); }, { small: true });

    el.append(
      ui.h('div', { class: 'row wrap' }, auto),
      // the three looks as a full row: beside a label they ran off the panel
      ui.tip(look, 'Light: least material. Strong: thicker and denser.'),
      sl('Expand', 'expand', '', { min: 0.3, max: 3, step: 0.05, digits: 2, limits: [0.05, 20] }, 'Where the struts meet the held and pushed faces: 1 is as worked out; lower slims the joints, higher swells them.'),
      seed,
      ui.h('div', { class: 'row wrap' }, roll),
      faceLine,
      ...fold('Pick faces by hand',
        ui.tip(ui.h('div', { class: 'field' }, ui.h('label', {}, 'Click faces as'), ui.seg([['hold', 'Held'], ['push', 'Pushed']], p.mode, v => { p.mode = v; })), 'What the next face you click becomes. Held faces are fixed; pushed faces carry the load. Click a face again to drop it.'),
        ui.tip(ui.h('div', { class: 'field' }, ui.h('label', {}, 'Push'), ui.seg([['into', 'In'], ['out', 'Out'], ['down', 'Down']], p.dir, v => set('dir', v))), 'Which way the pushed faces are loaded: into the face, out of it, or down the part\'s own -Z.')),
      ...fold('More settings',
        sl('Keep material', 'keep', '%', { min: 5, max: 80, step: 1, limits: [2, 95] }, 'The share of the part the load path is worked out for.'),
        num('Physics detail', 'res', 'cells', { min: 6, max: 400, step: 4, digits: 0 }, 'Cells along the longest side for the physics. More is finer and slower.'),
        num('Rounds', 'rounds', '', { min: 1, max: 200, step: 4, digits: 0 }, 'Most rounds of optimisation; it stops early once settled.'),
        ui.tip(ui.h('div', { class: 'field' }, ui.h('label', {}, 'Style'), ui.seg([['struts', 'Struts'], ['walls', 'Walls']], p.style, v => set('style', v))), 'Struts: an open frame along the cell edges. Walls: thin plates between cells.'),
        sl('Smallest cell', 'cellMin', 'mm', { min: 1, max: 30, step: 0.5, digits: 1, limits: [0.1, 1000] }, 'Cell size where the load is highest.'),
        sl('Largest cell', 'cellMax', 'mm', { min: 2, max: 60, step: 0.5, digits: 1, limits: [0.1, 1000] }, 'Cell size where the load is lowest.'),
        sl('Thinnest', 'tMin', 'mm', { min: 0.4, max: 6, step: 0.1, digits: 1, limits: [0.01, 100] }, 'Strut or wall thickness where the load is lowest.'),
        sl('Thickest', 'tMax', 'mm', { min: 0.4, max: 10, step: 0.1, digits: 1, limits: [0.01, 100] }, 'Strut or wall thickness where the load is highest.'),
        sl('Solid core', 'core', '', { min: 0, max: 1, step: 0.05, digits: 2 }, 'Where the load path is denser than this, the part stays solid. 0 is off; lower keeps more solid.'),
        sl('Blend', 'blend', 'mm', { min: 0, max: 5, step: 0.1, digits: 1, limits: [0, 100] }, 'Rounds where struts meet each other, the skin and the pads. 0 is sharp.'),
        sl('Jitter', 'jitter', '', { min: 0, max: 1, step: 0.05, digits: 2 }, '0 is a regular grid of cells, 1 is wild.'),
        sl('Follow load', 'follow', '', { min: 0, max: 1, step: 0.05, digits: 2 }, '0 is an even pattern everywhere; 1 puts cells and thickness only where the load runs.'),
        sl('Skin', 'skin', 'mm', { min: 0, max: 5, step: 0.1, digits: 1, limits: [0, 100] }, 'A closed outer wall this thick. 0 leaves the frame open.'),
        sl('Pad', 'pad', 'mm', { min: 0, max: 10, step: 0.1, digits: 1, limits: [0, 100] }, 'Solid this deep under the held and pushed faces.'),
        num('Surface detail', 'detail', 'mm', { min: 0.01, step: 0.05, digits: 2 }, 'The grid the surface is made on. Smaller is smoother, slower and more triangles.', update),
        big),
    );
    update();
    return { update };
  },
};
