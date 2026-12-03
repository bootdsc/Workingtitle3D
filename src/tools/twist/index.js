// Twist panel: the outline pushed up again with a turn and a taper.
export default {
  id: 'twist',
  title: 'Twist',
  blurb: 'Pushes the outline up again with a turn and a taper: twisted vases, knurled knobs, tapered feet. The height stays.',
  suffix: 'twisted',
  live: true,
  defaults: { twist: 90, top: 100 },
  labels: { twist: 'Turn', top: 'Top size' },
  units: { twist: 'deg', top: '%' },
  stepLabel: p => `Twist ${p.twist} deg${p.top !== 100 ? `, top ${p.top} %` : ''}`,

  validate(p) {
    if (!(p.top >= 0)) return 'The top size cannot be below zero.';
    if (!Number.isFinite(p.twist)) return 'Type a turn in degrees.';
    return null;
  },

  panel(el, api) {
    const { ui, params: p } = api;
    el.append(
      ui.slider('Turn', p.twist, 'deg', { min: -720, max: 720, step: 5, limits: [-Infinity, Infinity] }, v => { p.twist = v; }, v => api.set('twist', v)),
      ui.tip(ui.slider('Top size', p.top, '%', { min: 0, max: 300, step: 1, limits: [0, Infinity] }, v => { p.top = v; }, v => api.set('top', v)),
        'The outline at the top as a share of the bottom one. 0 ends in a point.'),
    );
    return { update() {} };
  },
};
