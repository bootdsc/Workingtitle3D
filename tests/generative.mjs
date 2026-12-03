// Headless: generative frame on a cantilever. The solver's element matrix must be symmetric
// with rigid moves free of force; the result a closed solid lighter than the part.
// node tests/generative.mjs
import { run } from '../src/tools/generative/compute.js';
import { setup, compliance } from '../src/tools/generative/fem.js';
import { report, describe } from '../src/core/meshcheck.js';
import { box } from './shapes.mjs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initKernel, toolKernel } from '../src/core/kernel.js';
await initKernel(readFileSync(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm')));

let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  ' + info : ''}`); if (!ok) fails++; };

function faceAt(tris, normal) {
  let best = -Infinity;
  for (let i = 0; i < tris.length; i += 3) best = Math.max(best, tris[i] * normal[0] + tris[i + 1] * normal[1] + tris[i + 2] * normal[2]);
  const out = [];
  for (let f = 0; f < tris.length / 9; f++) {
    let ok = true;
    for (let k = 0; k < 3; k++) { const j = f * 9 + k * 3; if (Math.abs(tris[j] * normal[0] + tris[j + 1] * normal[1] + tris[j + 2] * normal[2] - best) > 1e-4) ok = false; }
    if (ok) out.push(f);
  }
  return out;
}
const tag = (list, t) => Object.assign(list, { tag: t });

// solver: cantilever stiffness from beam theory goes as width (b) and height cubed (h^3);
// a grid beam twice as wide must be about twice as stiff, twice as tall about 8x
{
  const beam = (nx, ny, nz) => {
    const G = { lo: [0, 0, 0], h: 1, n: [nx, ny, nz] };
    const occ = new Uint8Array(nx * ny * nz).fill(1), held = new Uint8Array(occ.length), tip = [];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) { held[nx * (j + ny * k)] = 1; tip.push(nx - 1 + nx * (j + ny * k)); }
    const S = setup(G, occ, held, [{ cells: tip, dir: [0, 0, -1], weight: 1 }]);
    return compliance(S, new Float64Array(S.ne).fill(1)).c;
  };
  const c1 = beam(40, 4, 4), cw = beam(40, 8, 4), ch = beam(40, 4, 8);
  check('solver: twice as wide, about twice as stiff', Math.abs(c1 / cw - 2) < 0.25, (c1 / cw).toFixed(2));
  check('solver: twice as tall, about 8x as stiff', c1 / ch > 6 && c1 / ch < 9, (c1 / ch).toFixed(2));
}

const cases = [
  ['struts', { style: 'struts' }],
  ['walls', { style: 'walls' }],
  ['struts, skin 1 mm', { style: 'struts', skin: 1 }],
  ['struts, core 0.6', { style: 'struts', core: 0.6 }],
  ['walls, core 0.6', { style: 'walls', core: 0.6 }],
];
const base = { keep: 30, res: 30, rounds: 20, dir: 'down', cellMin: 4, cellMax: 10, tMin: 1, tMax: 2.4, blend: 1, jitter: 0.7, follow: 0.8, skin: 0, pad: 2, detail: 0.5, pattern: 1, core: 0 };
const part = box(0, 0, 0, 60, 20, 20);
const vol0 = 60 * 20 * 20;
for (const [name, extra] of cases) {
  const t0 = Date.now();
  const sel = [tag(faceAt(part, [-1, 0, 0]), 'hold'), tag(faceAt(part, [1, 0, 0]), 'push')];
  try {
    const out = await run(part, { ...base, ...extra }, { selection: sel, progress: () => {}, kernel: toolKernel() });
    const rep = report(out.tris);
    check(`${name}: closed`, rep.watertight, describe(rep));
    let v = 0;
    const t = out.tris;
    for (let i = 0; i < t.length; i += 9) v += (t[i] * (t[i + 4] * t[i + 8] - t[i + 5] * t[i + 7]) - t[i + 1] * (t[i + 3] * t[i + 8] - t[i + 5] * t[i + 6]) + t[i + 2] * (t[i + 3] * t[i + 7] - t[i + 4] * t[i + 6])) / 6;
    check(`${name}: lighter than the part`, v > 0.02 * vol0 && v < 0.9 * vol0, `${(100 * v / vol0).toFixed(1)} %, ${(t.length / 9).toLocaleString('en-US')} tris, ${Date.now() - t0} ms`);
    console.log('      ' + out.notes.join(' | '));
  } catch (e) { check(`${name}: ran`, false, e.message + '\n' + e.stack); }
}
console.log(fails ? `VERDICT: FAIL (${fails})` : 'VERDICT: PASS');
process.exit(fails ? 1 : 0);
