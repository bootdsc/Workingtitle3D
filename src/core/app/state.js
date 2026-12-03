// Shared tables and collections: shapes, colors, move steps, the meshes the page holds.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import tools from 'virtual:tools-ui';

import { SHAPES, SHAPE_LABELS } from '../shapes.js';
export { SHAPES };
export let LABELS;
export let UNITS;
export const MOVE_STEPS = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 1, 5];
// Part colors are the model's own content (filament colors), not interface color. The panel
// shows a color only by its name; the list it opens names every color. A part with no color
// set is Gray, the first-listed default, and the list says so.
export const DEFAULT_COLOR = '#9c9c9c';
export const COLORS = [
  ['White', '#f2f2f2'], ['Light gray', '#c4c4c4'], ['Gray', DEFAULT_COLOR], ['Dark gray', '#4a4a4a'], ['Black', '#1e1e1e'],
  ['Red', '#d32f2f'], ['Orange', '#f57c00'], ['Yellow', '#fbc02d'], ['Gold', '#c9a227'], ['Lime', '#9ccc65'], ['Green', '#388e3c'],
  ['Olive', '#827717'], ['Teal', '#00897b'], ['Cyan', '#00acc1'], ['Blue', '#1e88e5'], ['Navy', '#283593'], ['Purple', '#7b1fa2'],
  ['Magenta', '#c2185b'], ['Pink', '#f48fb1'], ['Brown', '#6d4c41'], ['Tan', '#c8a27a'], ['Silver', '#a8b0b8'], ['Copper', '#b87333'],
];
export const OLD_GRAY = '#8a8a8a';   // Gray before 2026-10-15; projects may hold it
export const colorName = hex => {
  const x = (hex || '').toLowerCase();
  if (!x || x === OLD_GRAY) return 'Gray';
  return (COLORS.find(c => c[1] === x) || [x.toUpperCase()])[0];
};
export let project = null;
export let projectAsked = false;
export const meshes = new Map();      // part id -> {key, tris, volume}
export let lastDup = null;
export let fileName = null;   // the .wt3d this doc came from or was last saved to
export const building = new Set();   // part ids whose mesh is being built
// A part resized by a handle or a typed size: until its new mesh is built, its old mesh stays
// shown the way the drag left it (stretched), not striped. Shown at its new settings, the old mesh
// sprang back to its old size for a moment and then jumped to the new one.
export const holdView = new Map();   // part id -> placement of its current mesh that looks like the new form
export const ready = new Map();      // shape key -> {tris, volume}: a mesh built ahead (the placing ghost)
export function set_projectAsked(v) { projectAsked = v; }
export function set_lastDup(v) { lastDup = v; }
export function set_project(v) { project = v; }
export function set_fileName(v) { fileName = v; }

export function start1() {
LABELS = { ...SHAPE_LABELS, ...Object.assign({}, ...tools.map(t => t.labels || {})) };
UNITS = Object.assign({}, ...tools.map(t => t.units || {}));
}
