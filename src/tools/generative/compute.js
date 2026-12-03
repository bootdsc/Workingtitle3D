// Generative frame: a part turned into a Voronoi frame that follows its load.
//
// 1 Physics (fem.js): the part on a coarse voxel grid, linear elastic, held at the faces
//   tagged hold, pushed at the faces tagged push (the loads are relative: only the result's
//   shape and the ratios reported depend on them). SIMP finds where material earns its place
//   for the share of volume kept. Cached, so changing only the look does not solve again.
// 2 Pattern (field.js): seeds on a graded grid, closer where the density is high; the
//   Voronoi edges (struts) or faces (walls) as a field on a fine grid, thicker where the
//   density is high and gone where it is low, joined to a skin and to pads round the
//   picked faces by smooth unions.
// 3 Solid: the solid engine's level set of that field, cut to the exact part.
// 4 Check: the frame's fill per coarse cell, solved again: stiffness against the solid part.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { weld, ToolError, bounds } from '../../core/meshcheck.js';
import { problem, kinds } from './limits.js';
import { setup, simp, frameCompliance } from './fem.js';
import { grid, occupancy, markFaces, distances, exactNear, sampler, seeds, frameField, freeStruts, march } from './field.js';

const cache = new Map();   // physics results by part and physics settings (2 kept)

function faceNormal(tris, list) {
  const n = [0, 0, 0];
  for (const f of list) {
    const i = f * 9;
    const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
    const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
    n[0] += uy * vz - uz * vy; n[1] += uz * vx - ux * vz; n[2] += ux * vy - uy * vx;
  }
  const l = Math.hypot(...n) || 1;
  return n.map(v => v / l);
}

function keyOf(tris, groups, p) {
  let s = 0;
  const step = Math.max(1, Math.floor(tris.length / 4096));
  for (let i = 0; i < tris.length; i += step) s = (s * 31 + Math.round(tris[i] * 1e4)) | 0;
  return JSON.stringify([tris.length, s, groups.map(g => [g.tag, g.length, g[0]]), p.keep, p.res, p.rounds, p.dir]);
}

/** The physics system on a grid of res cells along the longest side. */
function level(tris, bvh, lo, hi, groups, p, res) {
  const size = Math.max(...hi.map((v, a) => v - lo[a]));
  const G = grid(lo, hi, size / res, 1);
  const occ = occupancy(bvh, G);
  const { hold, push } = kinds(groups);
  const held = new Uint8Array(occ.length);
  for (const g of hold) markFaces(tris, g, G, occ).forEach((v, c) => { if (v) held[c] = 1; });
  const loads = push.map(g => {
    const n = faceNormal(tris, g), cells = [];
    markFaces(tris, g, G, occ).forEach((v, c) => { if (v) cells.push(c); });
    const dir = p.dir === 'out' ? n : p.dir === 'down' ? [0, 0, -1] : n.map(v => -v);
    return { cells, dir, weight: 1 };
  });
  const S = setup(G, occ, held, loads);
  const pushed = new Uint8Array(occ.length);
  for (const L of loads) for (const c of L.cells) pushed[c] = 1;
  const passive = new Uint8Array(S.ne);
  for (let e = 0; e < S.ne; e++) if (held[S.cells[e]] || pushed[S.cells[e]]) passive[e] = 1;
  return { S, loads, passive };
}

const FINE = 4;   // rounds at full physics detail; the rest run at half, 8x fewer cells

function physics(tris, bvh, lo, hi, groups, p, progress) {
  const key = keyOf(tris, groups, p);
  if (cache.has(key)) return cache.get(key);
  const { S, loads, passive } = level(tris, bvh, lo, hi, groups, p, p.res);
  if (!S.ne) throw new ToolError('The part is thinner than one physics cell. Raise Physics detail.');
  if (!S.nHeld) throw new ToolError('No held face reached the physics grid. Raise Physics detail, or pick a larger held face.');
  if (!loads.some(L => L.cells.length)) throw new ToolError('No pushed face reached the physics grid. Raise Physics detail, or pick a larger pushed face.');
  // on a thin wall the held and pushed cells can overlap, every push then lands on a held corner
  // and nothing bends (the old answer was "stiffness NaN %" and the part untouched)
  if (S.fLeft < 0.02) throw new ToolError('The pushed faces sit on held cells, so nothing bends. Raise Physics detail until a cell fits between them, or pick faces further apart.');
  // coarse to fine: the early rounds only find the rough load path, so they run at half the
  // detail; the last FINE rounds sharpen it at full. A coarse grid the part or its faces do not
  // survive (thin parts) is skipped and every round runs at full.
  let x0 = null, coarseRounds = 0;
  if (p.rounds > FINE && p.res >= 12) {
    const C = level(tris, bvh, lo, hi, groups, p, Math.round(p.res / 2));
    if (C.S.ne && C.S.nHeld && C.S.fLeft >= 0.02) {
      coarseRounds = p.rounds - FINE;
      const rc = simp(C.S, p.keep / 100, coarseRounds, C.passive, (f, t) => progress(0.05 + 0.35 * f, `physics, coarse ${t}`));
      const at = sampler(rc.rho, C.S), G = S.G;
      x0 = new Float64Array(S.ne);
      for (let e = 0; e < S.ne; e++) {
        const c = S.cells[e], i = c % G.n[0], j = Math.floor(c / G.n[0]) % G.n[1], k = Math.floor(c / (G.n[0] * G.n[1]));
        x0[e] = Math.min(1, Math.max(0, at(G.lo[0] + (i + 0.5) * G.h, G.lo[1] + (j + 0.5) * G.h, G.lo[2] + (k + 0.5) * G.h)));
      }
      // the coarse answer keeps its own volume share only roughly: scale it back to keep
      let v = 0;
      for (let e = 0; e < S.ne; e++) v += x0[e];
      const s = (p.keep / 100) * S.ne / (v || 1);
      for (let e = 0; e < S.ne; e++) x0[e] = Math.min(1, x0[e] * s);
    }
  }
  const r = simp(S, p.keep / 100, p.rounds - coarseRounds, passive, (f, t) => progress((coarseRounds ? 0.4 : 0.05) + (coarseRounds ? 0.15 : 0.5) * f, `physics, ${t}`), 1e-2, x0);
  r.rounds += coarseRounds;
  const out = { S, passive, ...r };
  cache.set(key, out);
  while (cache.size > 2) cache.delete(cache.keys().next().value);
  return out;
}

export async function run(tris, p, ctx) {
  const bad = problem(p);
  if (bad) throw new ToolError(bad);
  const groups = (ctx.selection || []).filter(g => g?.length);
  const { hold, push } = kinds(groups);
  if (!hold.length || !push.length) throw new ToolError('Pick at least one held face and one pushed face.');
  const { toManifold, toTris } = ctx.kernel;
  const progress = ctx.progress;

  progress(0.02, 'indexing');
  const W = weld(tris);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(W.pos), 3));
  geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(W.idx), 1));
  const bvh = new MeshBVH(geo);
  const { lo, hi } = bounds(tris);

  const phys = physics(tris, bvh, lo, hi, groups, p, progress);
  const { S, rho } = phys;
  // the cells under picked faces are held solid for the physics; for the look they take
  // their neighbours' density, so Pad alone decides how solid the picked faces are
  const look = rho.slice();
  for (let e = 0; e < S.ne; e++) if (phys.passive[e]) look[e] = -1;
  const dens = sampler(look, S);

  // the look: how much each place matters, 0 to 1
  // (follow load 0: even everywhere; 1: all from the load path, and nothing where it is under 0.3)
  const k0 = p.keep / 100, f = p.follow;
  const imp = (x, y, z) => f * dens(x, y, z) + (1 - f) * k0;
  const want = (x, y, z) => p.cellMax + (p.cellMin - p.cellMax) * imp(x, y, z);
  const radBase = (x, y, z) => {
    const r = dens(x, y, z);
    return r < 0.3 * f ? 0 : 0.5 * (p.tMin + (p.tMax - p.tMin) * imp(x, y, z));
  };

  progress(0.58, 'seeds');
  const P = seeds(lo.map(v => v - p.cellMax), hi.map(v => v + p.cellMax), p.cellMin, p.cellMax, want, p.jitter, p.pattern | 0);

  progress(0.6, 'inside');
  const Gf = grid(lo, hi, p.detail, 4);   // room for the frame to run 2 cells past the part
  const occF = occupancy(bvh, Gf);
  const marks = new Uint8Array(occF.length);
  for (const g of groups) markFaces(tris, g, Gf, occF).forEach((v, c) => { if (v) marks[c] = 1; });
  const { inner, pad } = distances(occF, marks, Gf);
  // exact distances where a surface is drawn from them: near the part's own surface (rounds,
  // skin) and round the picked faces (pads), so neither shows the voxel steps
  // (as deep as the rounding reaches: the thickest strut, swollen by Expand, plus Blend)
  exactNear(Gf, inner, bvh, p.blend + p.skin + 3 * p.detail + 0.5 * p.tMax * Math.max(1, p.expand ?? 1), c => (occF[c] ? 1 : -1));
  if (p.pad > 0) {
    const pk = groups.flatMap(g => [...g]), pt = new Float32Array(pk.length * 9);
    pk.forEach((t, i) => pt.set(tris.subarray(t * 9, t * 9 + 9), i * 9));
    const PW = weld(pt), pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(PW.pos), 3));
    pg.setIndex(new THREE.BufferAttribute(Uint32Array.from(PW.idx), 1));
    exactNear(Gf, pad, new MeshBVH(pg), p.pad + p.blend + 2 * p.detail, () => 1);
  }
  const padAt = (x, y, z) => {
    const i = Math.floor((x - Gf.lo[0]) / Gf.h), j = Math.floor((y - Gf.lo[1]) / Gf.h), k = Math.floor((z - Gf.lo[2]) / Gf.h);
    return i < 0 || j < 0 || k < 0 || i >= Gf.n[0] || j >= Gf.n[1] || k >= Gf.n[2] ? 1e9 : pad[i + Gf.n[0] * (j + Gf.n[1] * k)];
  };

  // solid core: where the load path is denser than Core, solid, its edge where it crosses.
  // Within a largest cell of a pad the load spreads out over the face and the density drops
  // below Core just short of it, leaving columns that stop in the air: there it counts up to
  // double, so a column reaches the pad and flares into it
  // how near the held and pushed faces: 1 at the pad, 0 a largest cell beyond it
  const nearPad = (x, y, z) => Math.max(0, 1 - Math.max(0, padAt(x, y, z) - p.pad) / p.cellMax);
  const ex = p.expand ?? 1;
  const core = p.core > 0 ? (x, y, z) => {
    const near = p.pad > 0 ? nearPad(x, y, z) : 0;
    return (Math.min(1, dens(x, y, z) * (1 + near * ex)) - p.core) * 2 * S.G.h;
  } : null;
  // Expand: struts swell (over 1) or slim (under 1) as they reach the held and pushed faces
  const swell = (x, y, z) => Math.max(0.2, 1 + (ex - 1) * nearPad(x, y, z));
  const rad = ex === 1 ? radBase : (x, y, z) => { const r = radBase(x, y, z); return r > 0 ? r * swell(x, y, z) : 0; };
  // struts left hanging by one end (branch points to nothing) are found on the real Voronoi
  // graph and left out; the rest are drawn from that graph, node to node, each end's
  // thickness swollen by Expand there (so a strut tapers into the face)
  progress(0.61, 'free struts');
  const graph = p.style === 'struts' ? freeStruts(P, Gf, inner, pad, { rad: radBase, sMax: p.cellMax, sMin: p.cellMin, padT: p.pad, skin: p.skin, core, jitter: p.jitter }) : null;
  const dropped = graph?.dropped;
  const segs = graph?.segs.map(s => (ex === 1 ? s : [...s.slice(0, 6), s[6] * swell(s[0], s[1], s[2]), s[6] * swell(s[3], s[4], s[5])]));
  const field = frameField(Gf, inner, pad, P,
    { style: p.style, blend: p.blend, skin: p.skin, padT: p.pad, rad, sMax: p.cellMax, core, dropped, segs },
    t => progress(0.62 + 0.2 * t, 'pattern'));

  // the solid: the field's surface, cut to the exact part. (The solid engine's own level set
  // moves grid points onto the surface, which pinches pieces of frame that nearly touch.)
  progress(0.84, 'surface');
  const [nx, ny, nz] = Gf.n, h = Gf.h;
  const surf = march(Gf, field, t => progress(0.84 + 0.06 * t, 'surface'));
  if (!surf.length) throw new ToolError('Nothing is left. Raise Keep material or the thickness, or lower Follow load.');
  const own = [];
  try {
    const lat = toManifold(surf); own.push(lat);
    const part = toManifold(tris); own.push(part);
    progress(0.92, 'cutting to the part');
    const cut = lat.intersect(part); own.push(cut);
    // where the cut crosses the frame, points can land a hair apart: collapse them in the
    // library, as the kernel does after its booleans, so the check's weld finds none
    const tidy = cut.simplify(2e-4); own.push(tidy);
    if (tidy.isEmpty()) throw new ToolError('Nothing is left. Raise Keep material or the thickness, or lower Follow load.');
    // loose pieces (touching no held or pushed face) would print as debris: drop them
    progress(0.94, 'loose pieces');
    const pieces = tidy.decompose(); own.push(...pieces);
    const reach = Math.max(p.pad, 0) + 2 * h;
    const touches = m => {
      const v = m.getMesh().vertProperties;
      for (let q = 0; q < v.length; q += 3) {
        const i = Math.floor((v[q] - Gf.lo[0]) / h), j = Math.floor((v[q + 1] - Gf.lo[1]) / h), k = Math.floor((v[q + 2] - Gf.lo[2]) / h);
        if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && pad[i + nx * (j + ny * k)] <= reach) return true;
      }
      return false;
    };
    // (inside a skin the empty spaces come back as shells of their own, inside out: keep those)
    const kept = pieces.filter(m => m.volume() < 0 || touches(m)), loose = pieces.length - kept.length;
    if (!kept.length) throw new ToolError('No part of the frame reaches a held or pushed face. Raise the thickness or Keep material, or lower Follow load.');
    // (the library's compose drops inside-out shells, so the kept pieces are joined as one mesh)
    let res = tidy;
    if (loose) {
      const parts = kept.map(m => toTris(m)), all = new Float32Array(parts.reduce((s, t) => s + t.length, 0));
      parts.reduce((at, t) => (all.set(t, at), at + t.length), 0);
      res = toManifold(all); own.push(res);
    }
    const vol = res.volume(), vol0 = part.volume();

    // check: fill per coarse cell from the fine field, then the frame solved
    progress(0.95, 'checking stiffness');
    const fin = new Float64Array(S.ne), all = new Float64Array(S.ne), Gc = S.G;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + nx * (j + ny * k);
      if (inner[c] <= 0) continue;
      const ci = Math.floor((Gf.lo[0] + (i + 0.5) * h - Gc.lo[0]) / Gc.h), cj = Math.floor((Gf.lo[1] + (j + 0.5) * h - Gc.lo[1]) / Gc.h), ck = Math.floor((Gf.lo[2] + (k + 0.5) * h - Gc.lo[2]) / Gc.h);
      if (ci < 0 || cj < 0 || ck < 0 || ci >= Gc.n[0] || cj >= Gc.n[1] || ck >= Gc.n[2]) continue;
      const e = S.ofCell[ci + Gc.n[0] * (cj + Gc.n[1] * ck)];
      if (e < 0) continue;
      all[e]++; if (field[c] > 0) fin[e]++;
    }
    for (let e = 0; e < S.ne; e++) fin[e] = all[e] ? fin[e] / all[e] : 0;
    const fc = frameCompliance(S, fin);
    const out = toTris(res);
    const pc = v => (100 * v).toFixed(v < 0.1 ? 1 : 0);
    const notes = [
      `Weight ${pc(vol / vol0)} % of the solid part, stiffness about ${pc(phys.cSolid / fc.c)} % (coarse estimate, relative loads).`,
      `${(P.length / 3).toLocaleString('en-US')} seeds; physics on ${S.ne.toLocaleString('en-US')} cells of ${Gc.h.toFixed(2)} mm, ${phys.rounds} rounds.`,
    ];
    if (loose) notes.push(`${loose} loose piece${loose > 1 ? 's' : ''} touching no held or pushed face left out.`);
    if (dropped?.size) notes.push(`${dropped.size.toLocaleString('en-US')} struts with a free end left out.`);
    if (S.fLeft < 0.5) notes.push(`Only ${Math.round(100 * S.fLeft)} % of the push reaches the part; the rest lands on held cells. Raise Physics detail for a truer load path.`);
    if (!phys.ok || !fc.ok) notes.push('The solver stopped before it settled: the stiffness figure is rough. Lower Physics detail or pick larger held faces.');
    if (p.tMin < 0.8) notes.push('Struts under 0.8 mm are thinner than two lines of a 0.4 mm nozzle.');
    return { tris: out, notes };
  } finally {
    for (const m of own) m.delete();
  }
}
