// Repair and Simplify through the kernel, as the app runs them.
// node tests/tools_repair.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initKernel, partMesh } from '../src/core/kernel.js';
import { report } from '../src/core/meshcheck.js';
import { solidify } from '../src/core/solidify.js';
import * as repair from '../src/tools/repair/compute.js';
import * as simplify from '../src/tools/simplify/compute.js';
await initKernel(readFileSync(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm')));
const tools = { repair, simplify };
const xf = { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] };
const mesh = async (part, blobs = new Map()) => { const notes = []; const r = await partMesh(part, { blobs, tools, notes }); return { ...r, notes }; };
const sph = (await mesh({ id: 's', kind: 'sphere', params: { d: 40, sides: 96 }, xform: xf })).tris;
const box = (await mesh({ id: 'b', kind: 'box', params: { x: 20, y: 20, z: 20 }, xform: xf })).tris;
const cut = (t, keep) => { const o = []; for (let i = 0; i < t.length; i += 9) if (keep(t, i)) o.push(...t.subarray(i, i + 9)); return Float32Array.from(o); };
const shift = (t, d) => t.map((v, i) => v + d[i % 3]);
const cat = (...a) => { const o = new Float32Array(a.reduce((s, x) => s + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
let fail = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${info}`); if (!ok) fail++; };
const holed = cut(sph, (t, i) => !(t[i + 2] > 36 && t[i + 5] > 36 && t[i + 8] > 36));
const blobs = new Map([['holed', holed], ['bigmess', cat(cut(box, (t, i) => i > 18), shift(box, [10, 10, 10]), Float32Array.from([50, 0, 0, 60, 0, 0, 55, 9, 0]))]]);
const part = (blob, params) => ({ id: blob, kind: 'mesh', blob, xform: xf, ops: params ? [{ tool: 'repair', params: { gap: 0.01, maxHole: 0, solid: false, voxel: 0.5, tidy: true, ...params } }] : [] });

let r = await mesh(part('holed'), blobs);
check('open mesh shows as open', r.open, `${r.tris.length / 9} tris`);
r = await mesh(part('holed', {}), blobs);
check('repair fills a 10 mm hole', !r.open && report(r.tris).watertight && Math.abs(r.volume - 33463) / 33463 < 0.03, `vol ${r.volume.toFixed(0)}; ${r.notes.join(' ')}`);
r = await mesh(part('holed', { maxHole: 5 }), blobs);
check('hole above the limit stays open, with a note', r.open && r.notes.some(t => /bigger than the limit/.test(t)), r.notes.join(' '));
// an open mesh still groups, cuts and simplifies
const holedPart = { ...part('holed'), name: 'Holed' };
r = await mesh({ id: 'g1', kind: 'group', xform: xf, children: [holedPart, { id: 'bx', kind: 'box', params: { x: 10, y: 10, z: 10 }, xform: { ...xf, pos: [40, 0, 0] } }] }, blobs);
check('group with an open mesh keeps it as it is', r.open && r.tris.length / 9 === holed.length / 9 + 12, `${r.tris.length / 9} tris`);
r = await mesh({ id: 'g2', kind: 'group', xform: xf, children: [holedPart, { id: 'cy', kind: 'cylinder', hole: true, params: { d: 10, h: 60, sides: 32 }, xform: { ...xf, pos: [0, 0, -10] } }] }, blobs);
check('hole cut through an open mesh', !r.open && report(r.tris).watertight && r.volume < 32000, `vol ${r.volume.toFixed(0)}; ${r.notes.join(' ')}`);
r = await mesh({ ...part('holed'), id: 'h3', ops: [{ tool: 'simplify', params: { percent: 30, preserve: true, tol: 0.1 } }] }, blobs);
check('simplify an open mesh', r.open && r.tris.length < holed.length, `${r.tris.length / 9} tris; ${r.notes.join(' ')}`);
r = await mesh(part('bigmess', { solid: true }), blobs);
check('make solid closes a mess', report(r.tris).watertight, `vol ${r.volume.toFixed(0)}; ${r.notes.join(' ')}`);
r = await mesh({ ...part('holed', {}), id: 'h2', ops: [...part('holed', {}).ops, { tool: 'simplify', params: { percent: 20, preserve: true, tol: 0.05 } }] }, blobs);
check('simplify after repair', report(r.tris).watertight, `${r.tris.length / 9} tris; ${r.notes.join(' ')}`);
r = await mesh({ id: 's2', kind: 'sphere', params: { d: 40, sides: 96 }, xform: xf, ops: [{ tool: 'simplify', params: { percent: 10, preserve: false, tol: 0.05 } }] });
check('simplify a sphere to 10%', report(r.tris).watertight && r.tris.length / 9 <= sph.length / 9 * 0.11, `${r.tris.length / 9} tris; ${r.notes.join(' ')}`);
// Outer shape only: a model made to be looked at, not printed. A skin with detail modelled
// inside it and wound every which way comes back as one solid of the shape you can see.
{
  const flip = t => { const o = t.slice(); for (let i = 0; i < t.length; i += 9) { o.set(t.subarray(i + 6, i + 9), i + 3); o.set(t.subarray(i + 3, i + 6), i + 6); } return o; };
  const small = (await mesh({ id: 'd', kind: 'box', params: { x: 10, y: 10, z: 10 }, xform: xf })).tris;
  const inside = flip(shift(small, [0, 0, 15]));           // a "seat" in the middle, wound inside out
  const ball = report(sph).volume;                         // the skin's own volume, 33426 mm3
  const nicked = cut(sph, (t, i) => !(t[i + 2] > 39.5 && t[i + 5] > 39.5 && t[i + 8] > 39.5));   // a 9 mm hole in the skin
  blobs.set('render', cat(sph, inside));
  blobs.set('render-holed', cat(nicked, inside));

  r = await mesh(part('render', { solid: true }), blobs);
  const old = r.volume;
  check('make solid leaves the inside detail as a void', report(r.tris).watertight && old < ball * 0.98, `vol ${old.toFixed(0)} vs ${ball.toFixed(0)}`);

  r = await mesh(part('render', { solid: true, outer: true, keep: false }), blobs);
  check('outer shape rebuilt on the grid fills the inside detail', report(r.tris).watertight && Math.abs(r.volume - ball) / ball < 0.02 && r.volume > old,
    `vol ${r.volume.toFixed(0)} vs ${ball.toFixed(0)}; ${r.notes.join(' ')}`);

  // keeping the surface: the model's own triangles on the outside, not a rebuild, made solid by
  // a thickness under them and a core (2026-11-03). Every triangle of the skin is still there,
  // exactly where it was; what is new lies under it.
  r = await mesh(part('render', { solid: true, outer: true, keep: true }), blobs);
  const kept = r.tris;
  const tkey = (t, i) => [0, 3, 6].map(o => `${t[i + o].toFixed(4)},${t[i + o + 1].toFixed(4)},${t[i + o + 2].toFixed(4)}`).sort().join('|');
  const have = new Set();
  for (let i = 0; i < kept.length; i += 9) have.add(tkey(kept, i));
  let lost = 0;
  for (let i = 0; i < sph.length; i += 9) if (!have.has(tkey(sph, i))) lost++;
  // the skin comes back whole: testing six ways round a cell instead of twenty six used to drop
  // bands of triangles wherever the surface ran at 45 degrees to the grid
  check('outer surface kept: every triangle of the skin is there, unmoved', lost === 0, `${lost} of the skin's ${sph.length / 9} missing or moved`);
  check('outer surface kept: the inside is gone, the part is closed',
    report(kept).watertight && Math.abs(r.volume - ball) / ball < 0.005,
    `vol ${r.volume.toFixed(0)} vs ${ball.toFixed(0)}; ${r.notes.join(' ')}`);

  // the seal, straight to the core: through the tool a clean hole like this is filled by the
  // repair that runs first, and never reaches it
  const holed = cat(nicked, inside);
  const ask = seal => report(solidify(holed, 0.5, () => {}, { outer: true, seal }).tris).volume;
  const leaked = ask(0.5);
  check('a hole in the skin lets the outside in', leaked < ball * 0.5, `vol ${leaked.toFixed(0)} of ${ball.toFixed(0)}: the outside got in and the inside was kept`);
  const sealed = ask(5);
  check('closing gaps first keeps the outside out', Math.abs(sealed - ball) / ball < 0.03, `vol ${sealed.toFixed(0)} vs ${ball.toFixed(0)}`);
  // and the seal does not swell what it is not closing
  const plain = report(solidify(sph, 0.5, () => {}, { outer: true, seal: 5 }).tris).volume;
  check('a wide seal leaves a sound skin where it is', Math.abs(plain - ball) / ball < 0.01, `vol ${plain.toFixed(0)} vs ${ball.toFixed(0)}`);
}

console.log(fail ? `${fail} FAILED` : 'all passed');
if (fail) process.exitCode = 1;
