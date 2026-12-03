// Fit panel: a part made oversize, cut back to a surface picked on another part and welded to
// it, as one group. Click the surface inside the part it goes into (more than one for a square
// pocket, a wall each), then a face on the part to fit. The group keeps the picks, so the cut is
// made again whenever either part is moved or resized. A part marked hole cuts a pocket of its
// own shape instead of welding on.
export default {
  id: 'fit',
  title: 'Fit',
  blurb: 'Cuts a part back to a surface picked on another part and welds the two, so nothing sticks out. Click the surface inside the part it goes into, then a face on the part to fit.',
  scene: true,                         // not a step on one part: picks across parts
  consumes: true,                      // the picked parts become one fit group
  smoothFaces: true,                   // a round wall is one surface
  minPicks: 2,
  minParts: 2,                         // a surface on one part, a face on the other
  pickHint: 'click the surface inside the part this one goes into, then a face on the part to fit',
  waiting: 'Pick the surface inside one part, then a face on the part to fit.',
  working: 'cutting the part back',
  /** The fit group: the host first, then the parts fitted into it. The faces picked on the
   *  host travel as its own picks, found again whenever the group is rebuilt. */
  makePart(picks, params, get) {
    const host = picks[0].id;
    const inside = picks.filter(q => q.id === host).map(q => q.sel);
    const others = [...new Set(picks.filter(q => q.id !== host).map(q => q.id))];
    return { kind: 'group', mode: 'fit', params: { contact: params.contact, inside },
      children: [host, ...others].map(get) };
  },
  defaults: { contact: 10 },
  units: { contact: 'mm2' },
  labels: { contact: 'Least weld' },

  panel(el, api) {
    const { ui, params: p } = api;
    const line = ui.h('div', { class: 'note' });
    const update = () => {
      const s = api.state();
      line.textContent = !s.host ? 'Click the surface inside the part this one goes into.'
        : !s.insert ? `${s.host}: ${s.faces} surface${s.faces === 1 ? '' : 's'} picked. Click more walls of the pocket, or a face on the part to fit.`
          : `${s.insert} into ${s.host}, on ${s.faces} surface${s.faces === 1 ? '' : 's'}. Click a face again to drop it.`;
    };
    el.append(
      ui.tip(ui.numfield('Least weld', p.contact, 'mm2', v => api.set('contact', v), { min: 0, step: 1, digits: 1, lazy: true }),
        'The cut face lands on the other part exactly, so its area is the weld. Under this it says so: a part hanging on a few mm2 breaks off.'),
      line,
    );
    update();
    return { update };
  },
};
