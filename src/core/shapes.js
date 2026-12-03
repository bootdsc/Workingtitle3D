// The shapes a part can start as: their default sizes, the words for each size, and the metric
// thread table. Shared by the page (shape buttons, panel fields) and the worker (kernel.js), so
// there is one list. No DOM, no solid engine.

export const SHAPES = {
  box: { x: 20, y: 20, z: 20, r: 0 },
  cylinder: { d: 20, h: 20, sides: 64 },
  cone: { d1: 20, d2: 0, h: 20, sides: 64 },
  sphere: { d: 20, sides: 64 },
  torus: { d: 20, tube: 4, sides: 64, tubeSides: 24 },
  wedge: { x: 20, y: 20, z: 20 },
  tube: { d: 20, wall: 2, h: 20, sides: 64 },
  fillet: { r: 5, length: 20, sides: 64 },
  text: { text: 'Text', size: 10, width: 1.7, spacing: 0.8, lineGap: 2.5, h: 2, sx: 100, sy: 100, vertical: false },
  // threads: ISO metric coarse by default (M8), fit = clearance per side for printing
  thread: { d: 8, pitch: 1.25, h: 20, fit: 0.15, inside: false, sides: 64 },
  bolt: { d: 8, pitch: 1.25, length: 20, s: 13, k: 5.3, fit: 0.15, sides: 64 },
  nut: { d: 8, pitch: 1.25, s: 13, h: 6.8, fit: 0.15, sides: 64 },
};

/** Words for each size, as the panel shows them. */
export const SHAPE_LABELS = {
  x: 'Width', y: 'Depth', z: 'Height', h: 'Height', d: 'Diameter', d1: 'Bottom diameter', d2: 'Top diameter',
  tube: 'Tube', wall: 'Wall', sides: 'Facets', tubeSides: 'Tube facets', r: 'Radius', length: 'Length', width: 'Line width',
  pitch: 'Pitch', fit: 'Clearance', s: 'Across flats', k: 'Head height', inside: 'For a hole',
};
/** A size whose word means something else on one shape. */
export const KIND_LABELS = { box: { r: 'Corner radius' } };

/** Tooltips for sizes that need one. */
export const SHAPE_TIPS = {
  fit: 'Taken off each side of the thread (added for a hole), so printed parts screw together. 0.1 to 0.2 mm suits most printers.',
  pitch: 'Distance from one thread to the next. The Metric size list sets the standard coarse pitch.',
  inside: 'For a thread cut into another part: mark this part Hole and group it with that part. The clearance is added instead of taken off.',
  s: 'Width of the hex across two flat sides (the spanner size).',
  r: 'Rounds every edge and corner; 0 is a sharp box.',
};

/** Sizes that are counts, not millimeters. */
export const FACET_KEYS = new Set(['sides', 'tubeSides']);
/** Sizes that may be 0. */
export const ZERO_OK = new Set(['d1', 'd2', 'fit', 'r']);

// ISO 261 coarse pitch; ISO 4032 hex nut width across flats (s) and height (m); ISO 4017 hex head
// height (k). Values in mm. Sizes in the shape list fill d, pitch, s and the nut or head height.
export const METRIC = [
  ['M2', 2, 0.4, 4, 1.6, 1.4],
  ['M2.5', 2.5, 0.45, 5, 2, 1.7],
  ['M3', 3, 0.5, 5.5, 2.4, 2],
  ['M4', 4, 0.7, 7, 3.2, 2.8],
  ['M5', 5, 0.8, 8, 4.7, 3.5],
  ['M6', 6, 1, 10, 5.2, 4],
  ['M8', 8, 1.25, 13, 6.8, 5.3],
  ['M10', 10, 1.5, 16, 8.4, 6.4],
  ['M12', 12, 1.75, 18, 10.8, 7.5],
  ['M14', 14, 2, 21, 12.8, 8.8],
  ['M16', 16, 2, 24, 14.8, 10],
  ['M20', 20, 2.5, 30, 18, 12.5],
  ['M24', 24, 3, 36, 21.5, 15],
].map(([name, d, pitch, s, m, k]) => ({ name, d, pitch, s, m, k }));

export const THREAD_KINDS = new Set(['thread', 'bolt', 'nut']);

/** The metric size a thread shape's d and pitch match, or null. */
export function metricOf(p) {
  return METRIC.find(x => x.d === p.d && x.pitch === p.pitch)?.name || null;
}
/** The sizes a pick from the metric list sets on a shape of this kind. */
export function metricParams(kind, name) {
  const x = METRIC.find(m => m.name === name);
  if (!x) return {};
  if (kind === 'nut') return { d: x.d, pitch: x.pitch, s: x.s, h: x.m };
  if (kind === 'bolt') return { d: x.d, pitch: x.pitch, s: x.s, k: x.k };
  return { d: x.d, pitch: x.pitch };
}

/** A shape's sizes with any size added since the part was made filled in from the defaults (a box
 *  saved before boxes had a corner radius). Only for showing: the stored recipe is not changed. */
export function shownParams(kind, params) {
  const d = SHAPES[kind];
  if (!d || !params) return params;
  const out = { ...params };
  for (const [k, v] of Object.entries(d)) if (!(k in out)) out[k] = v;
  return out;
}
