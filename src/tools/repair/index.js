import { gridPicker } from '../hollower/index.js';
// repair panel: close a mesh. As an imported mesh's first step it works on the file as read
// (changing it later re-reads the file); after other steps it works on the part as it is.
export default {
  id: 'repair',
  title: 'Repair',
  blurb: 'Close a mesh: weld gaps, fill holes, or rebuild it as one solid.',
  suffix: 'repaired',
  live: false,
  defaults: { gap: 0.01, maxHole: 0, solid: false, voxel: 0.5, tidy: true, outer: false, seal: 0, keep: true, snap: true },
  units: { seal: 'mm' },
  labels: { seal: 'Close gaps up to' },
  stepLabel: p => p.solid ? `Repair: ${p.outer ? (p.keep !== false ? 'outer surface kept' : 'outer shape rebuilt') : 'make solid'}, ${p.voxel} mm grid` : `Repair: gaps ${p.gap} mm${p.maxHole ? `, holes to ${p.maxHole} mm` : ''}`,

  validate(p) {
    if (!(p.gap >= 0)) return 'Gap close cannot be negative.';
    if (!(p.maxHole >= 0)) return 'Largest hole cannot be negative.';
    if (p.solid && !(p.voxel > 0)) return 'The grid must be above zero.';
    if (p.solid && p.outer && !(p.seal >= 0)) return 'Close gaps up to cannot be negative.';
    return null;
  },

  panel(el, api) {
    const { ui, params: p } = api;
    const solidBox = ui.h('div');
    const fixBox = ui.h('div');
    const outerBox = ui.h('div');
    const tidyBox = ui.h('div');
    const keeping = () => p.solid && p.outer && p.keep !== false;
    const gridNote = ui.h('div', { class: 'note' });
    const snapBox = ui.h('div');
    const show = () => {
      solidBox.style.display = p.solid ? '' : 'none';
      fixBox.style.display = p.solid ? 'none' : '';
      outerBox.style.display = p.solid && p.outer ? '' : 'none';
      // keeping the surface means keeping it: tidying would move it, and the grid only tells
      // inside from outside, so it is not what the detail comes from
      tidyBox.style.display = p.solid && !keeping() ? '' : 'none';
      gridNote.textContent = keeping()
        ? 'The grid only tells inside from outside and builds the core under the surface. It does not set the detail: the surface is kept as it was drawn.'
        : `The surface is rebuilt on this grid${p.snap === false ? ', so detail finer than it is rounded off' : ' and then pulled onto your own, so it is as fine as the grid has points for'}.`;
      snapBox.style.display = p.solid && !keeping() ? '' : 'none';
    };
    fixBox.append(
      ui.tip(ui.numfield('Gap close', p.gap, 'mm', v => api.set('gap', v), { min: 0, step: 0.01, digits: 3 }), 'Points closer than this are joined, and a point this close to an edge is sewn into it.'),
      ui.tip(ui.numfield('Largest hole', p.maxHole, 'mm', v => api.set('maxHole', v), { min: 0, step: 1, digits: 1 }), 'Rim length of the biggest hole to fill. 0 fills every hole.'),
    );
    snapBox.append(ui.tip(ui.check('Snap to the original surface', p.snap !== false, v => { p.snap = v; show(); api.set('snap', v); }),
      'After the grid gives a surface that is closed by construction, every point of it moves onto the nearest point of your own, up to a cell and a half. The shape comes back off your geometry; anything finer than the grid has no point near it to move.'));
    tidyBox.append(ui.check('Tidy flat areas after', p.tidy, v => api.set('tidy', v)));
    outerBox.append(
      ui.tip(ui.seg([['keep', 'Keep the surface'], ['rebuild', 'Rebuild on the grid']], p.keep === false ? 'rebuild' : 'keep',
        v => { p.keep = v === 'keep'; show(); api.set('keep', p.keep); }),
        'Keep the surface: the model\'s own triangles that reach open air are used, so every seam and panel line survives exactly; they are given a thickness and set on a core built on the grid just under them, which closes the part. Rebuild on the grid: the whole surface is made again on the grid, which closes anything but rounds off what is finer than the grid.'),
      ui.tip(ui.numfield('Close gaps up to', p.seal, 'mm', v => api.set('seal', v), { min: 0, step: 0.5, digits: 2, lazy: true }),
        'A hole in the outer skin lets the outside in, and what gets in is kept. Holes up to about twice this wide are closed first and the surface put back where it was. 0 uses one grid square. Large values round off detail of their own size.'),
    );
    solidBox.append(
      ...gridPicker(ui, p.voxel, v => api.set('voxel', v)),
      gridNote,
      snapBox,
      ui.tip(ui.check('Outer shape only', p.outer, v => { p.outer = v; show(); api.set('outer', v); }),
        'Keeps the shape you can see from outside and fills everything behind it: seats, engine, panels, stray shells, all gone. For a model made to be looked at, not printed.'),
      outerBox,
      tidyBox,
    );
    el.append(ui.tip(ui.check('Make solid', p.solid, v => { p.solid = v; show(); api.set('solid', v); }), 'Rebuilds the surface on a grid. Closes anything; detail finer than the grid is rounded.'), fixBox, solidBox);
    show();
  },
};
