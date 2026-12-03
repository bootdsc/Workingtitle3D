// Group (join) leaves no skin at the base: parts resting on the plate side by side or overlapping,
// and a big imported mesh that is not fully closed, join into one solid with one floor at z = 0,
// no face doubled or left inside, the volume of the union, and none of the mesh dropped.
// node tests/groupskin.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initKernel, partMesh, SHAPES, clearCache } from '../src/core/kernel.js';
import { report, describe, repair } from '../src/core/meshcheck.js';

await initKernel(readFileSync(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm')));
const blobs = new Map();
const ctx = { blobs, tools: {}, notes: [] };
let fail = 0;
const ok = (name, cond, info = '') => { if (!cond) fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name.padEnd(44)} ${info}`); };
const X = (pos = [0, 0, 0]) => ({ pos, rot: [0, 0, 0], scale: [1, 1, 1] });
const part = (kind, params = {}, extra = {}) => ({ id: Math.random().toString(36).slice(2), name: kind, kind, params: { ...SHAPES[kind], ...params }, xform: X(), hole: false, ops: [], ...extra });
const box = (x, y, sx, sy, sz) => part('box', { x: sx, y: sy, z: sz }, { xform: X([x, y, 0]) });
const group = (kids, mode = '') => part('group', {}, { mode, children: kids });

/** Faces with every corner at z = 0: area facing down (the floor) and facing up (a skin's top). */
function floor(tris) {
  let up = 0, down = 0;
  for (let i = 0; i < tris.length; i += 9) {
    if (Math.max(Math.abs(tris[i + 2]), Math.abs(tris[i + 5]), Math.abs(tris[i + 8])) > 1e-3) continue;
    const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1];
    const cz = (ux * vy - uy * vx) / 2;
    if (cz > 0) up += cz; else down -= cz;
  }
  return { up, down };
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// boxes on the plate: overlapping, and side by side touching along a wall
{
  const r = report((await partMesh(group([box(0, 0, 20, 20, 10), box(10, 5, 20, 20, 6)]), ctx)).tris);
  const f = floor((await partMesh(group([box(0, 0, 20, 20, 10), box(10, 5, 20, 20, 6)]), ctx)).tris);
  const want = 4000 + 2400 - 10 * 15 * 6, area = 400 + 400 - 10 * 15;
  ok('two overlapping boxes on the plate', r.watertight && near(r.volume, want, 1e-3) && near(f.down, area, 1e-3) && f.up === 0,
    `${describe(r)} vol ${r.volume.toFixed(3)} vs ${want}  floor ${f.down.toFixed(3)} vs ${area}  up ${f.up}`);
  const t = (await partMesh(group([box(0, 0, 20, 20, 10), box(20, 0, 20, 20, 10)]), ctx)).tris;
  const r2 = report(t), f2 = floor(t);
  ok('two boxes side by side, touching', r2.watertight && near(r2.volume, 8000, 1e-3) && near(f2.down, 800, 1e-3) && f2.up === 0,
    `${describe(r2)} vol ${r2.volume.toFixed(3)}  floor ${f2.down.toFixed(3)} vs 800  up ${f2.up}`);
}

// a big imported mesh: a dome, flat floor and round top, 360k triangles, lifted off zero in its
// file as models often are; brought in the way the app imports it (quick repair) and set on the plate
function dome(r, rings, segs, z0) {
  const t = [];
  const P = (i, j) => { const th = (Math.PI / 2) * i / rings, ph = 2 * Math.PI * j / segs; return [r * Math.cos(th) * Math.cos(ph), r * Math.cos(th) * Math.sin(ph), r * Math.sin(th) + z0]; };
  for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
    const a = P(i, j), b = P(i, j + 1), c = P(i + 1, j + 1), d = P(i + 1, j);
    t.push(...a, ...b, ...c);
    if (i < rings - 1) t.push(...a, ...c, ...d);
  }
  for (let j = 0; j < segs; j++) t.push(0, 0, z0, ...P(0, j + 1), ...P(0, j));
  return Float32Array.from(t);
}
// the same with one stray face hung on an edge of the round top: that edge has three faces, so the
// mesh is not closed and no quick repair closes it (a common fault in big downloaded models)
const STRAY = [0, 0, 3];
function withStray(t) {
  const s = Array.from(t.subarray(t.length / 2 - (t.length / 2) % 9, t.length / 2 - (t.length / 2) % 9 + 9));
  s[6] += STRAY[0] + 0.5; s[8] += STRAY[2];
  return { tris: Float32Array.from([...t, ...s]), stray: s };
}
function imported(raw, id) {
  const { tris, fixes } = repair(raw, undefined, { quick: raw.length / 9 > 300000 });
  blobs.set(id, tris);
  let lo = Infinity;
  for (let i = 2; i < tris.length; i += 3) lo = Math.min(lo, tris[i]);
  return { part: part('mesh', {}, { name: id, blob: id, xform: X([0, 0, +(-lo).toFixed(6)]) }), closed: fixes.after.watertight };
}

const base = dome(30, 300, 600, 0.1234567);
const solid = imported(base, 'dome');
const { tris: strayRaw, stray } = withStray(base);
const open = imported(strayRaw, 'dome-open');
ok('fixtures: one closed, one open after import', solid.closed && !open.closed);
const cube = () => box(25, 0, 20, 20, 10);

// reference: the closed dome joined with the box (the engine joins closed solids exactly)
clearCache();
let t0 = performance.now();
const ref = (await partMesh(group([solid.part, cube()]), ctx)).tris;
const tRef = performance.now() - t0;
const rRef = report(ref), fRef = floor(ref);
const both = report((await partMesh(group([solid.part, cube()], 'intersect'), ctx)).tris).volume;
const vDome = report((await partMesh(solid.part, ctx)).tris).volume;
const wantVol = vDome + 4000 - both;
ok('closed big mesh + box: one solid, union volume', rRef.watertight && near(rRef.volume, wantVol, 1e-3 * wantVol) && fRef.up === 0,
  `${describe(rRef)} vol ${rRef.volume.toFixed(1)} vs ${wantVol.toFixed(1)}  floor ${fRef.down.toFixed(3)}  up ${fRef.up}  ${tRef.toFixed(0)} ms`);

// the open dome joined with the same box: the floor must be the same single floor, the volume the
// union's (plus the stray face's sliver), and the stray face kept as it was
clearCache();
ctx.notes.length = 0;
t0 = performance.now();
const got = await partMesh(group([open.part, cube()]), ctx);
const tOpen = performance.now() - t0;
const rGot = report(got.tris), fGot = floor(got.tris);
ok('open big mesh + box: no skin at the base', near(fGot.down, fRef.down, 1e-3) && fGot.up === 0,
  `floor ${fGot.down.toFixed(3)} vs ${fRef.down.toFixed(3)} (a doubled floor shows as more)  up ${fGot.up}  ${tOpen.toFixed(0)} ms`);
ok('open big mesh + box: union volume, nothing inside', near(got.volume, wantVol, 2e-3 * wantVol),
  `vol ${got.volume.toFixed(1)} vs ${wantVol.toFixed(1)} (overlap counted twice: ${(vDome + 4000).toFixed(1)})`);
ok('open big mesh + box: only the stray face is open', rGot.openEdges === 2 && rGot.oversharedEdges === 1 && rGot.triangles === rRef.triangles + 1,
  `${describe(rGot)}  ${rGot.triangles} tris vs ${rRef.triangles} + 1`);
let kept = false;
for (let i = 0; i < got.tris.length && !kept; i += 9) {
  let same = true;
  for (let k = 0; k < 9; k++) if (Math.abs(got.tris[i + k] - (stray[k] + (k % 3 === 2 ? open.part.xform.pos[2] : 0))) > 1e-3) same = false;
  kept = same;
}
ok('open big mesh + box: the stray face is kept', kept);
ok('open big mesh + box: says what was not joined', ctx.notes.some(n => /not fully closed/.test(n)), ctx.notes[0] || '');
t0 = performance.now();
await partMesh(group([open.part, box(26, 0, 20, 20, 10)]), ctx);
console.log(`     timing: closed join ${tRef.toFixed(0)} ms, open join ${tOpen.toFixed(0)} ms, open join again after moving the box ${(performance.now() - t0).toFixed(0)} ms`);

console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
