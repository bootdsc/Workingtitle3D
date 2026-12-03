// Make solid: rebuild any triangle soup (holes, overlaps, flipped or stray faces) as one
// closed surface. No DOM, runs in the worker.
//
// f(p) = +d outside, -d inside, d = distance to the nearest triangle. Inside is a vote of
// three rays, along X, Y and Z: a hole lets one ray through, rarely two. The surface f = 0
// is cut by marching tetrahedra on a grid of h, refined from 8-voxel cells down to voxels
// only where it can pass, so the work follows the area, not the volume. Grid vertices are
// shared by grid edge, so the result is closed by construction. Pieces smaller than a few
// voxels (specks from a confused vote) are dropped.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { weld, ToolError, BigMap } from './meshcheck.js';

const TOP = 3;
const NUDGE = 0.01;
const TETS = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];

/**
 * tris: soup. h: voxel size, mm. Returns a closed soup.
 * opts.outer: keep the outer shape and fill everything behind it (see outerMap below).
 * opts.seal: how wide a hole in that outer skin to close, mm.
 * opts.inset: move the surface in by this much, mm.
 */
export function solidify(tris, h, progress = () => {}, opts = {}) {
  const W = weld(tris);
  const nT = W.idx.length / 3;
  if (!nT) throw new ToolError('Nothing to make solid: the mesh has no triangles.');
  const g0 = new THREE.BufferGeometry();
  g0.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(W.pos), 3));
  g0.setIndex(new THREE.BufferAttribute(Uint32Array.from(W.idx), 1));
  const bvh = new MeshBVH(g0);

  const GR = gridFor(W, h, opts.outer ? (opts.seal ?? h) : -1);
  const { lo, hi, org, nc, NX, NY } = GR;
  const B = 1 << TOP;
  h = GR.h;
  const gridCells = GR.cells;
  const seal = () => GR.seal;
  const L = (i, j, k) => i + NX * (j + NY * k);
  const R0 = (B * h * Math.sqrt(3)) / 2;
  const cap = R0 + 2 * h;

  // outer shape only: where a point sits is decided by what the outside can reach, not by a
  // vote, and distances are taken to the outer skin alone, so the inside is empty of surfaces
  let seen = null, distBvh = bvh;
  const NZ = nc[2] + 1;
  if (opts.outer) {
    const m = outerMap(W, org, h, nc, NX, NY, seal(), progress);
    seen = m.seen;
    const skin = visibleSkin(W, m.ids, m.reach, org, h, NX, NY, NZ, bvh, progress) || m.idx;
    if (skin.length) {
      const g1 = new THREE.BufferGeometry();
      g1.setAttribute('position', g0.getAttribute('position'));
      g1.setIndex(new THREE.BufferAttribute(skin, 1));
      distBvh = new MeshBVH(g1);
    }
  }

  // three families of axis rays, cached per column; a point is inside when two of three say so
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3());
  const cache = [new Map(), new Map(), new Map()];
  const column = (axis, u, v) => {
    const key = u + 100003 * v;
    let c = cache[axis].get(key);
    if (c) return c;
    const o = [0, 0, 0], d = [0, 0, 0];
    const ua = (axis + 1) % 3, va = (axis + 2) % 3;
    o[axis] = org[axis] - h; o[ua] = org[ua] + u * h; o[va] = org[va] + v * h;
    d[axis] = 1;
    ray.origin.set(o[0], o[1], o[2]); ray.direction.set(d[0], d[1], d[2]);
    const hits = bvh.raycast(ray, THREE.DoubleSide)
      .map(x => ({ t: x.point.getComponent(axis), s: x.face.normal.getComponent(axis) < 0 ? 1 : -1 }))
      .sort((p, q) => p.t - q.t);
    const t = [], s = [];
    for (const x of hits) {
      const k = t.length - 1;
      if (k >= 0 && Math.abs(x.t - t[k]) < 1e-6 && s[k] === x.s) continue;
      t.push(x.t); s.push(x.s);
    }
    c = { t, s };
    cache[axis].set(key, c);
    return c;
  };
  const insideAxis = (axis, ijk, x) => {
    const ua = (axis + 1) % 3, va = (axis + 2) % 3;
    const c = column(axis, ijk[ua], ijk[va]);
    // winding from the facing of each crossing (overlapping pieces), or odd parity (faces
    // turned the wrong way)
    let w = 0, n = 0;
    for (let q = 0; q < c.t.length && c.t[q] < x; q++) { w += c.s[q]; n++; }
    return w > 0 || (n & 1) === 1;
  };
  // Outer shape only: the outside as balls. Each point on the flood's front is the middle of a
  // ball as big as its distance to the skin, and f is the most any ball pokes past a point, so
  // the solid is what no ball reaches. Where the outside meets the skin, the ball straight out
  // from a point touches the skin where it is, and open surface lands on the paint whatever lies
  // behind it. Where the seal kept the flood out of a gap there is no ball in it, and the gap is
  // bridged by the balls' round sides. Deciding the side per cell instead put the surface on the
  // cells the flood stopped at, which read as crust round every headlight, grille and panel gap.
  // Only front points are tried: a ball further out along the same line gives the same answer.
  const SR = seal() + 2;
  const ballCap = (SR + 2) * h * 2;
  const balls = new BigMap(), vb = new THREE.Vector3(), hb = {};
  const front = c => {
    const i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY));
    return (i > 0 && !seen[c - 1]) || (i < NX - 1 && !seen[c + 1]) || (j > 0 && !seen[c - NX])
      || (j < NY - 1 && !seen[c + NX]) || (k > 0 && !seen[c - NX * NY]) || (k < NZ - 1 && !seen[c + NX * NY]);
  };
  const ballAt = (i, j, k, x, y, z) => {
    let best = -Infinity;
    for (let kk = Math.max(0, k - SR); kk <= Math.min(nc[2], k + SR); kk++) {
      for (let jj = Math.max(0, j - SR); jj <= Math.min(nc[1], j + SR); jj++) {
        for (let ii = Math.max(0, i - SR); ii <= Math.min(nc[0], i + SR); ii++) {
          const c = L(ii, jj, kk);
          if (!seen[c] || !front(c)) continue;
          const qx = org[0] + ii * h, qy = org[1] + jj * h, qz = org[2] + kk * h;
          let rad = balls.get(c);
          if (rad === undefined) {
            vb.set(qx, qy, qz);
            const r = distBvh.closestPointToPoint(vb, hb, 0, ballCap);
            rad = r ? r.distance : ballCap;
            balls.set(c, rad);
          }
          const b = rad - Math.hypot(qx - x, qy - y, qz - z);
          if (b > best) best = b;
        }
      }
    }
    return best;
  };

  const ijk = [0, 0, 0];
  const vq = new THREE.Vector3(), hit = {};
  const G = new BigMap();
  const f = (i, j, k) => {
    const key = L(i, j, k);
    let v = G.get(key);
    if (v !== undefined) return v;
    const x = org[0] + i * h, y = org[1] + j * h, z = org[2] + k * h;
    const b = seen && !seen[key] ? ballAt(i, j, k, x, y, z) : -Infinity;
    vq.set(x, y, z);
    const r = distBvh.closestPointToPoint(vq, hit, 0, cap);
    const d = r ? r.distance : cap;
    if (b > -Infinity) {
      // A ball never reaches past the true surface, so b is at most the signed distance. On open
      // skin it falls a little short (the ball's centre is a grid point, not straight out from
      // this one), which rippled at the grid's pitch; where it agrees with the skin's own distance
      // to within a quarter of a cell, that distance is used. A bridge over a closed gap differs
      // by much more and keeps the ball's value. In between the two are blended: a hard switch
      // left a step wherever it fell, and the steps read as crust round a headlight.
      const e = (b > -d ? d : -d) - b, t1 = 0.25 * h, t2 = 0.5 * h;
      v = b + e * (e <= t1 ? 1 : e >= t2 ? 0 : (t2 - e) / (t2 - t1));
    } else {
      let inside;
      // reached is outside; not reached with no ball near is deep in the fill
      if (seen) inside = !seen[key];
      else {
        ijk[0] = i; ijk[1] = j; ijk[2] = k;
        inside = (insideAxis(0, ijk, x) ? 1 : 0) + (insideAxis(1, ijk, y) ? 1 : 0) + (insideAxis(2, ijk, z) ? 1 : 0) >= 2;
      }
      v = inside ? -d : d;
    }
    // opts.inset: the surface moved in by that much (a core to sit under a skin kept as drawn)
    if (opts.inset) v += opts.inset;
    // the grid's outer layer is outside, whatever the vote says, so the surface never reaches it
    if (i === 0 || j === 0 || k === 0 || i === nc[0] || j === nc[1] || k === nc[2]) v = Math.max(Math.abs(v), h);
    if (Math.abs(v) < NUDGE * h) v = v >= 0 ? NUDGE * h : -NUDGE * h;
    G.set(key, v);
    return v;
  };

  // refine: keep a cell if the surface can pass through it, or if its corners disagree
  // (a vote flipping across a wide hole, far from any triangle)
  let cells = [];
  for (let k = 0; k < nc[2]; k += B) for (let j = 0; j < nc[1]; j += B) for (let i = 0; i < nc[0]; i += B) cells.push(i, j, k);
  for (let m = TOP; m >= 1; m--) {
    const size = 1 << m, half = size >> 1;
    const R = (size * h * Math.sqrt(3)) / 2;
    const next = [];
    const count = cells.length / 3;
    for (let c = 0; c < cells.length; c += 3) {
      const i = cells[c], j = cells[c + 1], k = cells[c + 2];
      const mid = f(i + half, j + half, k + half);
      let keep = Math.abs(mid) <= R + 1e-9;
      if (!keep) {
        for (let q = 0; q < 8 && !keep; q++) {
          const cv = f(i + (q & 1) * size, j + ((q >> 1) & 1) * size, k + ((q >> 2) & 1) * size);
          if ((cv > 0) !== (mid > 0)) keep = true;
        }
      }
      if (!keep) continue;
      for (let dz = 0; dz < size; dz += half) for (let dy = 0; dy < size; dy += half) for (let dx = 0; dx < size; dx += half) next.push(i + dx, j + dy, k + dz);
      if ((c / 3) % 4000 === 0) progress(0.05 + 0.6 * ((TOP - m) + c / 3 / count) / TOP, 'finding the surface');
    }
    cells = next;
  }

  // march
  const cv = [], ce = new BigMap(), ct = [];
  const P = c => [org[0] + (c % NX) * h, org[1] + (Math.floor(c / NX) % NY) * h, org[2] + Math.floor(c / (NX * NY)) * h];
  // a grid edge is its lower corner and the step to the other (each axis -1, 0 or +1)
  const edgeKey = (a, b) => {
    const dx = (b % NX) - (a % NX), dy = (Math.floor(b / NX) % NY) - (Math.floor(a / NX) % NY), dz = Math.floor(b / (NX * NY)) - Math.floor(a / (NX * NY));
    return a * 27 + (dx + 1) + 3 * (dy + 1) + 9 * (dz + 1);
  };
  const edgeVertex = (a, b, ga, gb) => {
    if (a > b) { [a, b] = [b, a]; [ga, gb] = [gb, ga]; }
    const key = edgeKey(a, b);
    let id = ce.get(key);
    if (id !== undefined) return id;
    const pa = P(a), pb = P(b), u = ga / (ga - gb);
    id = cv.length / 3;
    cv.push(pa[0] + (pb[0] - pa[0]) * u, pa[1] + (pb[1] - pa[1]) * u, pa[2] + (pb[2] - pa[2]) * u);
    ce.set(key, id);
    return id;
  };
  const corner = new Array(8), val = new Array(8);
  const total = cells.length / 3;
  // the refinement can miss a vote flipping far from any triangle; so march outwards from every
  // cell with a crossing into each neighbour whose shared face has mixed corners, until none is
  // left: then no crossing reaches the edge of the marched region, and the surface is closed
  const done = new BigMap();
  for (let c = 0; c < cells.length; c += 3) done.set(L(cells[c], cells[c + 1], cells[c + 2]), 1);
  const FACES = [[0, -1, [0, 2, 4, 6]], [0, 1, [1, 3, 5, 7]], [1, -1, [0, 1, 4, 5]], [1, 1, [2, 3, 6, 7]], [2, -1, [0, 1, 2, 3]], [2, 1, [4, 5, 6, 7]]];
  for (let c = 0; c < cells.length; c += 3) {
    const i = cells[c], j = cells[c + 1], k = cells[c + 2];
    let pos = 0;
    for (let q = 0; q < 8; q++) {
      const ii = i + (q & 1), jj = j + ((q >> 1) & 1), kk = k + ((q >> 2) & 1);
      corner[q] = L(ii, jj, kk);
      val[q] = f(ii, jj, kk);
      if (val[q] > 0) pos++;
    }
    if (pos === 0 || pos === 8) continue;
    for (const [axis, dir, qs] of FACES) {
      let fp = 0;
      for (const q of qs) if (val[q] > 0) fp++;
      if (fp === 0 || fp === 4) continue;
      const nb = [i, j, k];
      nb[axis] += dir;
      if (nb[axis] < 0 || nb[axis] >= nc[axis]) continue;
      const key = L(nb[0], nb[1], nb[2]);
      if (done.has(key)) continue;
      done.set(key, 1);
      cells.push(nb[0], nb[1], nb[2]);
    }
    for (const tet of TETS) {
      const pIn = [], pOut = [];   // pIn: outside (f > 0)
      for (const q of tet) (val[q] > 0 ? pIn : pOut).push(q);
      if (!pIn.length || !pOut.length) continue;
      const ev = (a, b) => edgeVertex(corner[a], corner[b], val[a], val[b]);
      let faces;
      if (pIn.length === 1) faces = [[ev(pIn[0], pOut[0]), ev(pIn[0], pOut[1]), ev(pIn[0], pOut[2])]];
      else if (pOut.length === 1) faces = [[ev(pOut[0], pIn[0]), ev(pOut[0], pIn[1]), ev(pOut[0], pIn[2])]];
      else {
        const [a, b] = pIn, [cc, d] = pOut;
        const q = [ev(a, cc), ev(a, d), ev(b, d), ev(b, cc)];
        faces = [[q[0], q[1], q[2]], [q[0], q[2], q[3]]];
      }
      const dir = [0, 0, 0];
      for (const q of pIn) { const p = P(corner[q]); for (let a = 0; a < 3; a++) dir[a] += p[a] / pIn.length; }
      for (const q of pOut) { const p = P(corner[q]); for (let a = 0; a < 3; a++) dir[a] -= p[a] / pOut.length; }
      for (const fc of faces) {
        if (fc[0] === fc[1] || fc[1] === fc[2] || fc[0] === fc[2]) continue;
        const nm = triNormal(cv, fc);
        ct.push(...(nm[0] * dir[0] + nm[1] * dir[1] + nm[2] * dir[2] >= 0 ? fc : [fc[0], fc[2], fc[1]]));
      }
    }
    if ((c / 3) % 5000 === 0) progress(0.65 + 0.25 * (c / 3 / total), 'building the surface');
  }
  if (!ct.length) throw new ToolError('Make solid found no inside: the mesh may be a single open sheet. Try a coarser grid.');

  // drop specks: pieces with fewer than 1% of the largest piece's triangles
  const nf = ct.length / 3;
  const parent = new Int32Array(cv.length / 3).map((_, i) => i);
  const find = x => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (let t = 0; t < nf; t++) {
    const a = find(ct[t * 3]), b = find(ct[t * 3 + 1]), c = find(ct[t * 3 + 2]);
    if (a !== b) parent[a] = b;
    const b2 = find(b);
    if (find(c) !== b2) parent[find(c)] = b2;
  }
  const count = new Map();
  for (let t = 0; t < nf; t++) { const r = find(ct[t * 3]); count.set(r, (count.get(r) || 0) + 1); }
  // Snap onto the model's own surface. The grid gives topology that is closed by construction,
  // the model gives the shape: every marched point moves to the nearest point on the real
  // surface, up to a cap of a cell and a half, so panels, curvature and body lines come back off
  // the original geometry instead of the grid. Moving points cannot open a closed mesh, since
  // what is closed is the connections, not where the corners sit. Detail finer than the grid has
  // no point near it to move, and no amount of snapping can invent it.
  // Not for outer shape only: its field is the skin's own distance wherever the outside meets the
  // skin, so the marched points are on the paint already, and snapping only pulled bridges down
  // into the gaps they close and pitted the panels where two sheets meet (Golf Mk3, 2026-11-03).
  let snapped = 0, snapMax = 0;
  if (opts.snap && !seen) {
    progress(0.92, 'snapping to the surface');
    const cap2 = (opts.snapCap ?? 1.5) * h;
    // a point may move only part of the way to its nearest neighbour. Two points landing on the
    // same spot collapse the triangle between them, and welding those away opens the mesh.
    const near2 = new Float64Array(cv.length / 3).fill(Infinity);
    const sep = (a, b) => { const x = cv[a * 3] - cv[b * 3], y = cv[a * 3 + 1] - cv[b * 3 + 1], z = cv[a * 3 + 2] - cv[b * 3 + 2]; return x * x + y * y + z * z; };
    for (let t = 0; t < ct.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = ct[t + e], b = ct[t + (e + 1) % 3], d = sep(a, b);
        if (d < near2[a]) near2[a] = d;
        if (d < near2[b]) near2[b] = d;
      }
    }
    const q = new THREE.Vector3(), tgt = { point: new THREE.Vector3() };
    for (let v = 0; v < cv.length; v += 3) {
      q.set(cv[v], cv[v + 1], cv[v + 2]);
      const r = distBvh.closestPointToPoint(q, tgt, 0, cap2);
      if (!r || !(r.distance > 0)) continue;
      const room = Math.min(cap2, 0.4 * Math.sqrt(near2[v / 3]));
      const s = Math.min(1, room / r.distance);
      cv[v] += (r.point.x - cv[v]) * s;
      cv[v + 1] += (r.point.y - cv[v + 1]) * s;
      cv[v + 2] += (r.point.z - cv[v + 2]) * s;
      snapped++;
      if (r.distance * s > snapMax) snapMax = r.distance * s;
    }
  }
  const biggest = Math.max(...count.values());
  const out = [];
  let specks = 0;
  for (let t = 0; t < nf; t++) {
    if (count.get(find(ct[t * 3])) < biggest * 0.01) { specks++; continue; }
    for (let q = 0; q < 3; q++) { const v = ct[t * 3 + q] * 3; out.push(cv[v], cv[v + 1], cv[v + 2]); }
  }
  return { tris: Float32Array.from(out), h, cells: gridCells, snapped, snapMax, points: cv.length / 3,
    specks: specks ? new Set([...count.entries()].filter(([, n]) => n < biggest * 0.01).map(([r]) => r)).size : 0 };
}

/**
 * The grid both the marching and the flood work on. seal < 0 means no flood (the vote method),
 * and no room has to be left for its growth. The grid's empty margin has to hold that growth, or
 * the grown wall reaches the edge of the grid and the outside cannot start. The flood holds a
 * cell per grid point, and how many that is comes back as cells, so the caller can say what it costs.
 */
function gridFor(W, h, sealMm) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < W.nv; v++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], W.pos[v * 3 + a]); hi[a] = Math.max(hi[a], W.pos[v * 3 + a]); }
  const B = 1 << TOP;
  const seal = sealMm >= 0 ? Math.max(0, Math.round(sealMm / h)) : 0;
  const M = 2 + seal;
  const jit = [0.000731, 0.000419, 0.000277];
  const org = lo.map((v, a) => v - M * h + jit[a] * h);
  const nc = lo.map((v, a) => Math.ceil((hi[a] - v + 2 * M * h) / h / B) * B);
  const NX = nc[0] + 1, NY = nc[1] + 1, NZ = nc[2] + 1;
  return { lo, hi, org, nc, NX, NY, h, seal, cells: NX * NY * NZ };
}

/** Cells a flood over this mesh at this grid would hold, for saying what it will cost. */
export function floodCells(tris, h, sealMm = h) {
  return gridFor(weld(tris), h, sealMm).cells;
}

/**
 * The outer surface as the model itself drew it: its own triangles, the ones the outside can
 * see, with everything behind them dropped. Nothing is resampled and no vertex moves, so every
 * seam, crease and panel line survives exactly as it was. What is left is open wherever the
 * model was open, so the caller closes it. opts.outermost: of those, only the triangles that
 * reach open air (reachesAir), so a hidden second copy of a panel is dropped too.
 * Returns { tris, kept, dropped, h, cells }.
 */
export function outerSkin(tris, h, opts = {}, progress = () => {}) {
  const W = weld(tris);
  const nT = W.idx.length / 3;
  if (!nT) throw new ToolError('Nothing to keep: the mesh has no triangles.');
  const G = gridFor(W, h, opts.seal ?? h);
  const m = outerMap(W, G.org, G.h, G.nc, G.NX, G.NY, G.seal, progress);
  const idx = opts.outermost ? reachesAir(W, m.ids, progress) : m.idx;
  if (!idx.length) throw new ToolError('The outside could not see any of this model, so there is no outer surface to keep.');
  // Face the right way. A render model's winding is usually not inside out but simply not
  // agreed: half the faces point each way, which is why such a model shades in light and dark
  // patches. Following shared edges cannot settle that on a surface of sheets and junctions,
  // because there is nothing to settle it against. The flood can: the side the outside reached
  // is the front. One step out along the normal and one step back, and whichever lands in a
  // cell the outside got to says which way this triangle should face.
  const F = Int32Array.from(idx);
  const nf = F.length / 3;
  const { org, h: gh, nc, NX, NY } = G, NZ = nc[2] + 1, reach = m.reach;
  const cellAt = (x, y, z) => {
    const i = Math.round((x - org[0]) / gh), j = Math.round((y - org[1]) / gh), k = Math.round((z - org[2]) / gh);
    if (i < 0 || j < 0 || k < 0 || i >= NX || j >= NY || k >= NZ) return 1;   // off the grid is outside
    return reach[i + NX * (j + NY * k)];
  };
  const swap = f => { const t = F[f * 3 + 1]; F[f * 3 + 1] = F[f * 3 + 2]; F[f * 3 + 2] = t; };
  const face = f => {   // unit normal, middle and twice the area of a triangle as it stands
    const a = F[f * 3] * 3, b = F[f * 3 + 1] * 3, c = F[f * 3 + 2] * 3;
    const ux = W.pos[b] - W.pos[a], uy = W.pos[b + 1] - W.pos[a + 1], uz = W.pos[b + 2] - W.pos[a + 2];
    const vx = W.pos[c] - W.pos[a], vy = W.pos[c + 1] - W.pos[a + 1], vz = W.pos[c + 2] - W.pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    return { l, n: l > 0 ? [nx / l, ny / l, nz / l] : null,
      m: [(W.pos[a] + W.pos[b] + W.pos[c]) / 3, (W.pos[a + 1] + W.pos[b + 1] + W.pos[c + 1]) / 3, (W.pos[a + 2] + W.pos[b + 2] + W.pos[c + 2]) / 3] };
  };
  progress(0.95, 'facing the surface out');
  // Deciding each triangle on its own leaves them arguing along every seam, which is worse to
  // look at than the original. So: make each patch agree with itself first, then let the flood
  // vote on which way that whole patch should face, weighted by area. One answer per patch.
  const half = new Map();
  const key = (p, q) => (p < q ? p * W.nv + q : q * W.nv + p);
  for (let f = 0; f < nf; f++) for (let c = 0; c < 3; c++) {
    const k = key(F[f * 3 + c], F[f * 3 + (c + 1) % 3]);
    const l = half.get(k);
    if (l) l.push(f); else half.set(k, [f]);
  }
  const comp = new Int32Array(nf).fill(-1);
  const patches = [];
  let spread = 0;
  for (let s = 0; s < nf; s++) {
    if (comp[s] >= 0) continue;
    const id = patches.length, list = [s], stack = [s];
    comp[s] = id;
    while (stack.length) {
      const f = stack.pop();
      for (let c = 0; c < 3; c++) {
        const p = F[f * 3 + c], q = F[f * 3 + (c + 1) % 3];
        const l = half.get(key(p, q));
        if (!l || l.length !== 2) continue;   // where more than two faces meet there is no one answer
        const g = l[0] === f ? l[1] : l[0];
        if (g === f || comp[g] >= 0) continue;
        let same = false;
        for (let k = 0; k < 3; k++) if (F[g * 3 + k] === p && F[g * 3 + (k + 1) % 3] === q) same = true;
        if (same) { swap(g); spread++; }
        comp[g] = id; list.push(g); stack.push(g);
      }
    }
    patches.push(list);
  }
  let flipped = 0;
  for (const list of patches) {
    let vote = 0;
    for (const f of list) {
      const { l, n, m } = face(f);
      if (!n) continue;
      const front = cellAt(m[0] + n[0] * gh, m[1] + n[1] * gh, m[2] + n[2] * gh);
      const back = cellAt(m[0] - n[0] * gh, m[1] - n[1] * gh, m[2] - n[2] * gh);
      if (front === back) continue;           // a free sheet: the outside is on both sides
      vote += front ? l : -l;
    }
    if (vote >= 0) continue;
    for (const f of list) swap(f);
    flipped += list.length;
  }
  const out = new Float32Array(F.length * 3);
  for (let i = 0; i < F.length; i++) {
    const v = F[i] * 3;
    out[i * 3] = W.pos[v]; out[i * 3 + 1] = W.pos[v + 1]; out[i * 3 + 2] = W.pos[v + 2];
  }
  return { tris: out, kept: nf, dropped: nT - nf, flipped, spread, patches: patches.length, h: G.h, cells: G.cells };
}

// ---- outer shape only -----------------------------------------------------------------------
// "Is this point inside?" nests: a seat inside a body shell is inside the body and inside the
// seat, and a vote by crossings calls it one or the other, so interior detail survives or turns
// into a void. "Can the outside reach it?" does not nest. Cells any triangle passes through
// block the way; the outside floods the rest from the edge of the grid; everything it cannot
// reach is solid, whatever is modelled in there. Holes in the outer skin would let the flood in,
// so the blocked cells are grown by `seal` cells before the flood and the reached cells grown
// back by the same after, which closes a gap about twice that wide and leaves the skin where it
// was. Grown back, the outside can also push through a wall thinner than `seal`, so a skin
// thinner than the gaps it has cannot have both.

/** Does the triangle overlap the box at centre c with half-size r? (Akenine-Moller, 13 axes.) */
function triBox(c, r, p0, p1, p2) {
  const v0 = [p0[0] - c[0], p0[1] - c[1], p0[2] - c[2]];
  const v1 = [p1[0] - c[0], p1[1] - c[1], p1[2] - c[2]];
  const v2 = [p2[0] - c[0], p2[1] - c[1], p2[2] - c[2]];
  for (let a = 0; a < 3; a++) {
    if (Math.min(v0[a], v1[a], v2[a]) > r || Math.max(v0[a], v1[a], v2[a]) < -r) return false;
  }
  const e = [[v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]], [v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2]], [v0[0] - v2[0], v0[1] - v2[1], v0[2] - v2[2]]];
  const n = [e[0][1] * e[1][2] - e[0][2] * e[1][1], e[0][2] * e[1][0] - e[0][0] * e[1][2], e[0][0] * e[1][1] - e[0][1] * e[1][0]];
  const d = n[0] * v0[0] + n[1] * v0[1] + n[2] * v0[2];
  if (Math.abs(d) > r * (Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]))) return false;
  const V = [v0, v1, v2];
  for (let i = 0; i < 3; i++) {
    for (let a = 0; a < 3; a++) {
      const u = (a + 1) % 3, w = (a + 2) % 3;
      const au = -e[i][w], aw = e[i][u];
      let mn = Infinity, mx = -Infinity;
      for (const v of V) { const p = au * v[u] + aw * v[w]; if (p < mn) mn = p; if (p > mx) mx = p; }
      const rad = r * (Math.abs(au) + Math.abs(aw));
      if (mn > rad || mx < -rad) return false;
    }
  }
  return true;
}

/** Grow a set by one cell in each of the six directions, r times. */
function grow(a, r, NX, NY, NZ) {
  let src = a;
  for (let pass = 0; pass < r; pass++) {
    const dst = src.slice();
    for (let k = 0; k < NZ; k++) {
      for (let j = 0; j < NY; j++) {
        const row = NX * (j + NY * k);
        for (let i = 0; i < NX; i++) {
          if (src[row + i]) continue;
          const c = row + i;
          if ((i > 0 && src[c - 1]) || (i < NX - 1 && src[c + 1])
            || (j > 0 && src[c - NX]) || (j < NY - 1 && src[c + NX])
            || (k > 0 && src[c - NX * NY]) || (k < NZ - 1 && src[c + NX * NY])) dst[c] = 1;
        }
      }
    }
    src = dst;
  }
  return src;
}

/**
 * Which grid points the outside reaches, and which triangles make up the skin it reaches them
 * through. A cell is the box of side h centred on a grid point, so one cell per point.
 * Returns { reach: the points the outside got to, seen: the same before the seal's growth was
 * given back (the flood's own front, clear of every gap it closed), idx: the skin's triangle
 * indices, ids: the same triangles by number }.
 */
function outerMap(W, org, h, nc, NX, NY, seal, progress) {
  const NZ = nc[2] + 1, N = NX * NY * NZ;
  const nT = W.idx.length / 3, r = h / 2;
  let blocked = new Uint8Array(N);
  const c = [0, 0, 0], p = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const lim = (v, n) => (v < 0 ? 0 : v > n ? n : v);
  // every cell each triangle passes through
  const walk = (t, fn) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let q = 0; q < 3; q++) {
      const v = W.idx[t * 3 + q] * 3;
      for (let a = 0; a < 3; a++) { const x = W.pos[v + a]; p[q][a] = x; if (x < lo[a]) lo[a] = x; if (x > hi[a]) hi[a] = x; }
    }
    const i0 = lim(Math.floor((lo[0] - org[0]) / h - 0.5), NX - 1), i1 = lim(Math.ceil((hi[0] - org[0]) / h + 0.5), NX - 1);
    const j0 = lim(Math.floor((lo[1] - org[1]) / h - 0.5), NY - 1), j1 = lim(Math.ceil((hi[1] - org[1]) / h + 0.5), NY - 1);
    const k0 = lim(Math.floor((lo[2] - org[2]) / h - 0.5), NZ - 1), k1 = lim(Math.ceil((hi[2] - org[2]) / h + 0.5), NZ - 1);
    for (let k = k0; k <= k1; k++) {
      c[2] = org[2] + k * h;
      for (let j = j0; j <= j1; j++) {
        c[1] = org[1] + j * h;
        for (let i = i0; i <= i1; i++) {
          c[0] = org[0] + i * h;
          if (triBox(c, r, p[0], p[1], p[2])) { if (fn(i + NX * (j + NY * k)) === false) return; }
        }
      }
    }
  };
  for (let t = 0; t < nT; t++) {
    walk(t, cell => { blocked[cell] = 1; });
    if ((t & 8191) === 0) progress(0.02 + 0.2 * (t / nT), 'mapping the surface');
  }
  // the outside, from the edge of the grid inwards
  progress(0.24, 'finding the outside');
  let wall = seal > 0 ? grow(blocked, seal, NX, NY, NZ) : blocked;
  if (wall !== blocked) blocked = null;   // dead now, and on a fine grid it is a lot of memory
  let seen = new Uint8Array(N);
  // the queue only ever holds the front of the flood, not the whole grid: one cell per grid
  // point was four bytes a cell of nothing, and that alone set where a fine grid stopped fitting
  const stack = [];
  const push = cell => { if (!wall[cell] && !seen[cell]) { seen[cell] = 1; stack.push(cell); } };
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    if (i === 0 || j === 0 || k === 0 || i === NX - 1 || j === NY - 1 || k === NZ - 1) push(i + NX * (j + NY * k));
  }
  while (stack.length) {
    const cell = stack.pop();
    const i = cell % NX, j = Math.floor(cell / NX) % NY, k = Math.floor(cell / (NX * NY));
    if (i > 0) push(cell - 1);
    if (i < NX - 1) push(cell + 1);
    if (j > 0) push(cell - NX);
    if (j < NY - 1) push(cell + NX);
    if (k > 0) push(cell - NX * NY);
    if (k < NZ - 1) push(cell + NX * NY);
  }
  progress(0.3, 'finding the outside');
  wall = null;
  const reach = seal > 0 ? grow(seen, seal, NX, NY, NZ) : seen;
  // the skin: triangles in a cell the outside is up against. Up against means touching at a
  // corner as well as across a face: where a surface runs at 45 degrees to the grid, the cell
  // the outside got to is diagonally across from the cell holding the surface, and testing six
  // ways instead of twenty six dropped bands of good triangles and left thousands of holes.
  const near = reach.slice();
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) {
    const row = NX * (j + NY * k);
    for (let i = 0; i < NX; i++) {
      if (!reach[row + i]) continue;
      for (let dk = k > 0 ? -1 : 0; dk <= (k < NZ - 1 ? 1 : 0); dk++) {
        for (let dj = j > 0 ? -1 : 0; dj <= (j < NY - 1 ? 1 : 0); dj++) {
          const base = NX * (j + dj + NY * (k + dk));
          for (let di = i > 0 ? -1 : 0; di <= (i < NX - 1 ? 1 : 0); di++) near[base + i + di] = 1;
        }
      }
    }
  }
  const keep = [], ids = [];
  for (let t = 0; t < nT; t++) {
    let on = false;
    walk(t, cell => { if (near[cell]) { on = true; return false; } return true; });
    if (on) { keep.push(W.idx[t * 3], W.idx[t * 3 + 1], W.idx[t * 3 + 2]); ids.push(t); }
    if ((t & 8191) === 0) progress(0.3 + 0.1 * (t / nT), 'finding the outside');
  }
  return { reach, seen, idx: Uint32Array.from(keep), ids: Uint32Array.from(ids) };
}

/**
 * Of these triangles, the ones a straight line from reaches open air: out along the normal,
 * either side, or tilted 35 or 60 degrees four ways. The flood works in cells, so both of two
 * sheets drawn a hair apart sit in cells it reaches; a game model's body is often two such
 * copies, and keeping both put the hidden copy's edges through the paint. On the Golf Mk3 at
 * 167.5 mm: 154,692 skin triangles in reached cells, 59,651 reach air. Returns vertex indices.
 */
function reachesAir(W, ids, progress) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(W.pos), 3));
  g.setIndex(new THREE.BufferAttribute(Uint32Array.from(W.idx), 1));
  const bvh = new MeshBVH(g);
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3());
  const tilts = [[0, 0]];
  for (const a of [35, 60]) for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) tilts.push([u * Math.sin(a * Math.PI / 180), v * Math.sin(a * Math.PI / 180)]);
  const p = W.pos, keep = [];
  // off the surface by a hair, so a sheet drawn exactly on top of this one still blocks it
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < W.nv; v++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[v * 3 + a]); hi[a] = Math.max(hi[a], p[v * 3 + a]); }
  const eps = 1e-5 * Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  for (let n = 0; n < ids.length; n++) {
    const t = ids[n], a = W.idx[t * 3] * 3, b = W.idx[t * 3 + 1] * 3, c = W.idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz), ul = Math.hypot(ux, uy, uz);
    if (!(l > 0) || !(ul > 0)) continue;
    nx /= l; ny /= l; nz /= l;
    const ex = ux / ul, ey = uy / ul, ez = uz / ul, fx = ny * ez - nz * ey, fy = nz * ex - nx * ez, fz = nx * ey - ny * ex;
    const cx = (p[a] + p[b] + p[c]) / 3, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    let air = false;
    for (const s of [1, -1]) {
      for (const [ta, tb] of tilts) {
        const k = Math.sqrt(Math.max(0, 1 - ta * ta - tb * tb));
        const dx = s * nx * k + ex * ta + fx * tb, dy = s * ny * k + ey * ta + fy * tb, dz = s * nz * k + ez * ta + fz * tb;
        ray.origin.set(cx + dx * eps, cy + dy * eps, cz + dz * eps);
        ray.direction.set(dx, dy, dz);
        if (!bvh.raycastFirst(ray, THREE.DoubleSide)) { air = true; break; }
      }
      if (air) break;
    }
    if (air) keep.push(W.idx[t * 3], W.idx[t * 3 + 1], W.idx[t * 3 + 2]);
    if ((n & 8191) === 0) progress(0.42 + 0.05 * (n / ids.length), 'keeping what reaches open air');
  }
  return Uint32Array.from(keep);
}

/**
 * The skin triangles a straight line from the outside can reach. Render models draw a panel as two
 * sheets a fraction of a cell apart (on the Golf, 42% of the triangles have another surface within
 * a tenth of a cell behind them), and both sheets sit in cells the outside is up against. Measured
 * to the inner sheet, a point just inside the panel comes out nearer the surface than it is, so the
 * surface is cut short of the paint by up to half a cell, in bands that follow the grid: rings on
 * a hood, streaks down a door. So a triangle is kept only if a line from it reaches one of the
 * nearest grid points the outside got to, within two cells, without passing through another
 * triangle first. Returns its triangles' vertex indices, or null if none passed.
 */
function visibleSkin(W, ids, reach, org, h, NX, NY, NZ, bvh, progress) {
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3());
  const R = 2, TRIES = 4, eps = 1e-3 * h;
  const cand = [];
  const sees = (t, x, y, z) => {
    const i0 = Math.round((x - org[0]) / h), j0 = Math.round((y - org[1]) / h), k0 = Math.round((z - org[2]) / h);
    cand.length = 0;
    for (let k = Math.max(0, k0 - R); k <= Math.min(NZ - 1, k0 + R); k++) {
      for (let j = Math.max(0, j0 - R); j <= Math.min(NY - 1, j0 + R); j++) {
        for (let i = Math.max(0, i0 - R); i <= Math.min(NX - 1, i0 + R); i++) {
          if (!reach[i + NX * (j + NY * k)]) continue;
          const dx = org[0] + i * h - x, dy = org[1] + j * h - y, dz = org[2] + k * h - z;
          cand.push([dx * dx + dy * dy + dz * dz, dx, dy, dz]);
        }
      }
    }
    cand.sort((a, b) => a[0] - b[0]);
    for (let q = 0; q < Math.min(TRIES, cand.length); q++) {
      const [d2, dx, dy, dz] = cand[q], l = Math.sqrt(d2);
      ray.direction.set(dx / l, dy / l, dz / l);
      ray.origin.set(x + dx / l * eps, y + dy / l * eps, z + dz / l * eps);
      const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0, l - eps);
      // a hit on its own triangle is a line running along it, which hides nothing
      if (!hit || hit.faceIndex === t) return true;
    }
    return false;
  };
  const p = W.pos, keep = [];
  for (let n = 0; n < ids.length; n++) {
    const t = ids[n], a = W.idx[t * 3] * 3, b = W.idx[t * 3 + 1] * 3, c = W.idx[t * 3 + 2] * 3;
    const L = Math.max(Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]),
      Math.hypot(p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]), Math.hypot(p[a] - p[c], p[a + 1] - p[c + 1], p[a + 2] - p[c + 2]));
    // a big triangle can be half hidden: try points across it, centre first
    const s = Math.min(8, Math.max(1, Math.ceil(L / (h / 2))));
    let seen = false;
    for (let u0 = 0; u0 < s && !seen; u0++) {
      for (let v0 = 0; u0 + v0 < s && !seen; v0++) {
        const u = (u0 + 1 / 3) / s, v = (v0 + 1 / 3) / s, w = 1 - u - v;
        seen = sees(t, p[a] * w + p[b] * u + p[c] * v, p[a + 1] * w + p[b + 1] * u + p[c + 1] * v, p[a + 2] * w + p[b + 2] * u + p[c + 2] * v);
      }
    }
    if (seen) keep.push(W.idx[t * 3], W.idx[t * 3 + 1], W.idx[t * 3 + 2]);
    if ((n & 8191) === 0) progress(0.4 + 0.05 * (n / ids.length), 'finding what the outside sees');
  }
  return keep.length ? Uint32Array.from(keep) : null;
}

function triNormal(V, fc) {
  const a = fc[0] * 3, b = fc[1] * 3, c = fc[2] * 3;
  const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
  const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
