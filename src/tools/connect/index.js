// connect panel: organic branches between faces picked on any parts, made as a new part. Auto
// previews the tree; a look sets its shape in one click; the seed picks the layout. The new
// part keeps its settings, so its sizes stay editable after.
const LOOKS = {
  roots: { root: 8, tip: 2.4, curve: 0.6, branch: 0.3, wiggle: 0.35, blend: 2 },
  vines: { root: 3.2, tip: 2, curve: 1, branch: 0.7, wiggle: 0.8, blend: 0.8 },
  bones: { root: 6, tip: 5, curve: 0.2, branch: 0.5, wiggle: 0, blend: 3 },
};

export default {
  id: 'connect',
  title: 'Connect',
  blurb: 'Organic branches between faces on any parts, made as a new part. Click the faces to join, then Auto.',
  scene: true,                         // not a step on one part: picks across parts, makes a part
  minPicks: 2,
  pickHint: 'click faces on any parts to join, then Auto',
  waiting: 'Pick two faces or more.',
  working: 'growing the branches',
  makePart: (picks, params) => ({ kind: 'connect', params: { ...params, anchors: picks.map(({ p, n, r }) => ({ p, n, r })) } }),
  defaults: { ...LOOKS.roots, expand: 1, seed: 1, detail: 0 },
  keys: LOOKS.roots,                   // the settings a look sets (any changed by hand unlights it)
  units: { curve: '', branch: '', wiggle: '', seed: '', expand: '' },   // the inspector's unit per field (mm when left out)
  labels: { expand: 'Expand', root: 'Root thickness', tip: 'Tip thickness', curve: 'Curve', branch: 'Branch', wiggle: 'Wiggle', blend: 'Blend', seed: 'Seed', detail: 'Surface detail' },

  panel(el, api) {
    const { ui, params: p } = api;
    const faceLine = ui.h('div', { class: 'note' });
    const fields = {};
    let look;
    const set = (k, v) => { p[k] = v; if (k in LOOKS.roots) look.set(''); api.set(k, v); };
    const sl = (label, k, unit, o, tip) => ui.tip(fields[k] = ui.slider(label, p[k], unit, o, v => { p[k] = v; }, v => set(k, v)), tip);
    const update = () => {
      const n = api.count();
      faceLine.textContent = `${n} face${n === 1 ? '' : 's'} picked${api.parts() > 1 ? ` on ${api.parts()} parts` : ''}. ${n < 2 ? 'Click faces on any parts to join.' : 'Click a face again to drop it.'}`;
    };
    const fold = (label, ...kids) => {
      const box = ui.h('div', { style: 'display:none' }, ...kids);
      const btn = ui.button(`${label} ▸`, () => { const open = box.style.display === 'none'; box.style.display = open ? '' : 'none'; btn.textContent = `${label} ${open ? '▾' : '▸'}`; }, { small: true });
      return [ui.h('div', { class: 'row wrap' }, btn), box];
    };
    look = ui.seg([['roots', 'Roots'], ['vines', 'Vines'], ['bones', 'Bones']], 'roots', v => {
      Object.assign(p, LOOKS[v]);
      for (const [k, x] of Object.entries(LOOKS[v])) fields[k]?.set(x);
      api.set('root', p.root);
      look.set(v);
    });
    fields.seed = ui.numfield('Seed', p.seed, '', v => { p.seed = v; api.set('seed', v); }, { min: 0, max: 99999, step: 1, digits: 0, lazy: true });
    el.append(
      ui.h('div', { class: 'row wrap' }, ui.tip(ui.button('Auto', () => api.preview(), { go: true }), 'Joins every picked face in one tree and previews it.')),
      ui.tip(look, 'Roots: thick where they join, thin at the faces. Vines: thin and winding. Bones: thick and straight.'),
      sl('Expand', 'expand', '', { min: 0.3, max: 3, step: 0.05, digits: 2, limits: [0.05, 20] }, 'Where the branches meet the faces: 1 is the usual flare; lower deflates the joints, higher inflates them.'),
      ui.tip(fields.seed, 'Another number gives another tree between the same faces.'),
      ui.h('div', { class: 'row wrap' }, ui.button('Random', () => { const v = Math.floor(Math.random() * 100000); fields.seed.set(v); p.seed = v; api.set('seed', v); }, { small: true })),
      faceLine,
      ...fold('More settings',
        sl('Root thickness', 'root', 'mm', { min: 0.5, max: 30, step: 0.1, digits: 1, limits: [0.01, 1000] }, 'Thickness where the branches have all joined.'),
        sl('Tip thickness', 'tip', 'mm', { min: 0.5, max: 30, step: 0.1, digits: 1, limits: [0.01, 1000] }, 'Thickness where a branch meets its face.'),
        sl('Curve', 'curve', '', { min: 0, max: 1, step: 0.05, digits: 2 }, '0 is straight; 1 sweeps out of each face and into each fork.'),
        sl('Branch', 'branch', '', { min: 0, max: 1, step: 0.05, digits: 2 }, '0 joins late, near the faces; 1 joins early, near the middle.'),
        sl('Wiggle', 'wiggle', '', { min: 0, max: 1, step: 0.05, digits: 2 }, '0 is smooth; 1 is gnarled.'),
        sl('Blend', 'blend', 'mm', { min: 0, max: 10, step: 0.1, digits: 1, limits: [0, 100] }, 'Rounds where branches meet each other and the faces. 0 is sharp.'),
        ui.tip(fields.detail = ui.numfield('Surface detail', p.detail, 'mm', v => set('detail', v), { min: 0, step: 0.05, digits: 2, lazy: true }), 'The grid the surface is made on. 0 picks one from the tip thickness; smaller is smoother and slower.')),
    );
    update();
    return { update };
  },
};
