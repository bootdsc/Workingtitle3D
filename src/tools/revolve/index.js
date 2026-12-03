// Revolve panel: a flat outline turned round an upright axis into a round solid.
export default {
  id: 'revolve',
  title: 'Revolve',
  blurb: 'Turns the outline into a round solid: draw half a profile flat on the plate (Path, filled), then revolve it. Its depth becomes the height; the axis is its left edge.',
  suffix: 'revolved',
  live: true,
  defaults: { angle: 360, gap: 0, sides: 64 },
  labels: { angle: 'Angle', gap: 'Gap to axis' },
  units: { angle: 'deg' },
  stepLabel: p => `Revolve ${p.angle} deg${p.gap ? `, ${p.gap} mm from the axis` : ''}`,

  validate(p) {
    if (!(p.angle > 0)) return 'The angle must be above zero.';
    if (!(p.gap >= 0)) return 'The gap to the axis cannot be below zero.';
    if (!(p.sides >= 3)) return 'At least 3 facets.';
    return null;
  },

  panel(el, api) {
    const { ui, params: p } = api;
    el.append(
      ui.slider('Angle', p.angle, 'deg', { min: 1, max: 360, step: 1, limits: [0.001, 360] }, v => { p.angle = v; }, v => api.set('angle', v)),
      ui.tip(ui.numfield('Gap to axis', p.gap, 'mm', v => api.set('gap', v), { min: 0, step: 1, digits: 3, lazy: true }),
        'How far left of the outline the axis runs. 0 turns it about its own left edge (a solid middle); more leaves a hole down the middle.'),
      ui.numfield('Facets', p.sides, '', v => api.set('sides', Math.round(v)), { min: 3, step: 4, digits: 0, lazy: true }),
    );
    return { update() {} };
  },
};
