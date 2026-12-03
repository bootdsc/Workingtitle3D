// Grids, inside tests, distance transforms and the Voronoi frame's field.
// A grid is { lo, h, n }: cell (i, j, k) has its centre at lo + (i + 0.5, j + 0.5, k + 0.5) h
// and index i + nx (j + ny k). Fields are positive inside.
import * as THREE from 'three';

export function grid(lo, hi, h, pad) {
  const g0 = lo.map(v => v - pad * h);
  return { lo: g0, h, n: g0.map((v, a) => Math.max(1, Math.ceil((hi[a] - v) / h + pad))) };
}

/** Cells whose centre is inside: +z columns, winding from the facing of each crossing. */
export function occupancy(bvh, G) {
  const [nx, ny, nz] = G.n, h = G.h;
  const occ = new Uint8Array(nx * ny * nz);
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 0, 1));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    // a hair off the centres keeps columns off edges and vertices of the mesh
    ray.origin.set(G.lo[0] + (i + 0.5 + 1.37e-4) * h, G.lo[1] + (j + 0.5 + 2.91e-4) * h, G.lo[2] - h);
    const hits = bvh.raycast(ray, THREE.DoubleSide);
    if (!hits.length) continue;
    const ev = hits.map(x => [x.point.z, x.face.normal.z < 0 ? 1 : -1]).sort((a, b) => a[0] - b[0]);
    const z = [], s = [];
    for (const [d, w] of ev) { const k = z.length - 1; if (k >= 0 && Math.abs(d - z[k]) < 1e-6 && s[k] === w) continue; z.push(d); s.push(w); }
    let w = 0, q = 0;
    for (let k = 0; k < nz; k++) {
      const zc = G.lo[2] + (k + 0.5) * h;
      while (q < z.length && z[q] < zc) w += s[q++];
      if (w > 0) occ[i + nx * (j + ny * k)] = 1;
    }
  }
  return occ;
}

/** Inside cells touched by picked triangles: points every h/2 over each triangle, stepped in
 *  along its normal until they land in an inside cell. */
export function markFaces(tris, list, G, occ) {
  const [nx, ny, nz] = G.n, h = G.h, out = new Uint8Array(occ.length);
  const cell = (x, y, z) => {
    const i = Math.floor((x - G.lo[0]) / h), j = Math.floor((y - G.lo[1]) / h), k = Math.floor((z - G.lo[2]) / h);
    return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : i + nx * (j + ny * k);
  };
  for (const f of list) {
    const o = f * 9, a = [tris[o], tris[o + 1], tris[o + 2]], b = [tris[o + 3], tris[o + 4], tris[o + 5]], c = [tris[o + 6], tris[o + 7], tris[o + 8]];
    const u = [0, 1, 2].map(i => b[i] - a[i]), v = [0, 1, 2].map(i => c[i] - a[i]);
    const nr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...nr) || 1;
    const n = nr.map(x => x / l);
    const m = Math.max(1, Math.ceil(Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2])) / (0.5 * h)));
    for (let s = 0; s <= m; s++) for (let t = 0; t <= m - s; t++) {
      const p = [0, 1, 2].map(i => a[i] + (u[i] * s + v[i] * t) / m);
      for (const depth of [0.25, 0.75, 1.25]) {
        const q = cell(p[0] - n[0] * depth * h, p[1] - n[1] * depth * h, p[2] - n[2] * depth * h);
        if (q >= 0 && occ[q]) { out[q] = 1; break; }
      }
    }
  }
  return out;
}

/** Squared Euclidean distance transform in cell units, in place: f is 0 at sites, a big
 *  number elsewhere (Felzenszwalb and Huttenlocher, one axis at a time). */
export function edt(f, n) {
  const [nx, ny, nz] = n, m = Math.max(nx, ny, nz);
  const line = new Float64Array(m), d = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
  const pass = (len, at) => {
    for (let q = 0; q < len; q++) line[q] = f[at(q)];
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    const cut = (q, r) => ((line[q] + q * q) - (line[r] + r * r)) / (2 * q - 2 * r);
    for (let q = 1; q < len; q++) {
      let s = cut(q, v[k]);
      while (s <= z[k]) { k--; s = cut(q, v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const r = v[k];
      d[q] = (q - r) * (q - r) + line[r];
    }
    for (let q = 0; q < len; q++) f[at(q)] = d[q];
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) pass(nx, q => q + nx * (j + ny * k));
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) pass(ny, q => i + nx * (q + ny * k));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pass(nz, q => i + nx * (j + ny * q));
}

/** Signed mm distance from each cell centre to the part's surface (positive inside), and
 *  from each cell to the nearest marked cell. */
export function distances(occ, marks, G) {
  const N = occ.length, BIG = 1e10;   // exact in doubles with q^2 added (grids under 1e4 a side)
  const a = new Float32Array(N), o = new Float32Array(N), b = new Float32Array(N);
  for (let c = 0; c < N; c++) { a[c] = occ[c] ? BIG : 0; o[c] = occ[c] ? 0 : BIG; b[c] = marks[c] ? 0 : BIG; }
  edt(a, G.n); edt(o, G.n); edt(b, G.n);
  const inner = new Float32Array(N), pad = new Float32Array(N);
  for (let c = 0; c < N; c++) {
    inner[c] = occ[c] ? (Math.sqrt(a[c]) - 0.5) * G.h : -(Math.sqrt(o[c]) - 0.5) * G.h;
    pad[c] = b[c] >= BIG / 10 ? 1e9 : Math.sqrt(b[c]) * G.h;
  }
  return { inner, pad };
}

/**
 * Distances from a voxel transform are stepped (whole cells), and a surface drawn from them
 * shows the steps. Within band mm of the surface, replace them with the exact distance to the
 * mesh in bvh, keeping each cell's sign (inside positive). shift: what the stored value adds
 * (inner is distance - 0.5 cell, so the surface sits between centres as before).
 */
export function exactNear(G, arr, bvh, band, signOf, shift = 0) {
  const [nx, ny, nz] = G.n, h = G.h, p = new THREE.Vector3(), hit = { point: new THREE.Vector3(), distance: 0 };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = i + nx * (j + ny * k);
    if (Math.abs(arr[c]) > band) continue;
    p.set(G.lo[0] + (i + 0.5) * h, G.lo[1] + (j + 0.5) * h, G.lo[2] + (k + 0.5) * h);
    const r = bvh.closestPointToPoint(p, hit, 0, band + 2 * h);
    if (r) arr[c] = signOf(c) * r.distance + shift;
  }
}

/** Coarse density at any point: the field spread one cell at a time into cells outside the
 *  part (so the edge reads the inside value), then trilinear between centres. */
export function sampler(rho, S) {
  const G = S.G, [nx, ny, nz] = G.n;
  let v = new Float32Array(nx * ny * nz).fill(-1);
  for (let e = 0; e < S.ne; e++) v[S.cells[e]] = rho[e];
  for (let pass = 0; pass < 3; pass++) {
    const w = v.slice();
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + nx * (j + ny * k);
      if (v[c] >= 0) continue;
      let s = 0, m = 0;
      for (const [di, dj, dk] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const ii = i + di, jj = j + dj, kk = k + dk;
        if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
        const x = v[ii + nx * (jj + ny * kk)];
        if (x >= 0) { s += x; m++; }
      }
      if (m) w[c] = s / m;
    }
    v = w;
  }
  for (let c = 0; c < v.length; c++) if (v[c] < 0) v[c] = 0;
  // two passes of neighbour averaging: the optimiser leaves layers a cell or two apart (the
  // coarse start most of all) that the core's surface showed as terraces
  for (let pass = 0; pass < 2; pass++) {
    const w = v.slice();
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = i + nx * (j + ny * k);
      let s = 2 * v[c], m = 2;
      if (i > 0) { s += v[c - 1]; m++; } if (i < nx - 1) { s += v[c + 1]; m++; }
      if (j > 0) { s += v[c - nx]; m++; } if (j < ny - 1) { s += v[c + nx]; m++; }
      if (k > 0) { s += v[c - nx * ny]; m++; } if (k < nz - 1) { s += v[c + nx * ny]; m++; }
      w[c] = s / m;
    }
    v = w;
  }
  // quadratic B-spline over the 3 nearest centres a side: smooth in its slope too, so a surface
  // drawn from it (the solid core) has no kink at every coarse cell, as trilinear left
  const w3 = (t, w) => { w[0] = 0.5 * (0.5 - t) ** 2; w[1] = 0.75 - t * t; w[2] = 0.5 * (0.5 + t) ** 2; };
  const wx = new Float64Array(3), wy = new Float64Array(3), wz = new Float64Array(3);
  const cl = (q, n) => (q < 0 ? 0 : q >= n ? n - 1 : q);
  return (x, y, z) => {
    const fx = (x - G.lo[0]) / G.h - 0.5, fy = (y - G.lo[1]) / G.h - 0.5, fz = (z - G.lo[2]) / G.h - 0.5;
    const i = Math.round(fx), j = Math.round(fy), k = Math.round(fz);
    w3(fx - i, wx); w3(fy - j, wy); w3(fz - k, wz);
    let s = 0;
    for (let c = 0; c < 3; c++) {
      const kk = cl(k + c - 1, nz);
      for (let b = 0; b < 3; b++) {
        const jj = cl(j + b - 1, ny), wyz = wy[b] * wz[c];
        for (let a = 0; a < 3; a++) s += wx[a] * wyz * v[cl(i + a - 1, nx) + nx * (jj + ny * kk)];
      }
    }
    return s;
  };
}

/** Integer hash to [0, 1): the same pattern number gives the same seeds. */
function rnd(a, b, c, s) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647 + s * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Seeds on a graded grid: the finest has spacing s0 (smallest cell); a point whose indices
 * are all multiples of 2^L belongs to level L and is kept where the wanted spacing is at
 * most s0 2^L sqrt 2. Each is moved by up to jitter x half its level's spacing.
 */
export function seeds(lo, hi, s0, sMax, want, jitter, pattern) {
  const L = Math.max(0, Math.ceil(Math.log2(sMax / s0) - 1e-9));
  const top = 1 << L;
  const n = [0, 1, 2].map(a => Math.ceil((hi[a] - lo[a]) / (s0 * top)) * top);
  const out = [];
  for (let k = 0; k <= n[2]; k++) for (let j = 0; j <= n[1]; j++) for (let i = 0; i <= n[0]; i++) {
    let lv = L;
    while (lv > 0 && ((i | j | k) & ((1 << lv) - 1))) lv--;
    const sp = s0 * (1 << lv);
    const x = lo[0] + i * s0, y = lo[1] + j * s0, z = lo[2] + k * s0;
    if (lv < L && sp * Math.SQRT2 < want(x, y, z)) continue;
    const r = jitter * 0.5 * sp;
    out.push(x + (rnd(i, j, k, pattern) * 2 - 1) * r, y + (rnd(i, j, k, pattern + 7919) * 2 - 1) * r, z + (rnd(i, j, k, pattern + 104729) * 2 - 1) * r);
  }
  return Float64Array.from(out);
}

/** Seeds into cells of side C for neighbour searches. */
function bins(P, lo, hi, C) {
  const n = [0, 1, 2].map(a => Math.max(1, Math.ceil((hi[a] - lo[a]) / C)));
  const of = (x, a) => Math.max(0, Math.min(n[a] - 1, Math.floor((x - lo[a]) / C)));
  const cnt = new Int32Array(n[0] * n[1] * n[2] + 1);
  const ids = new Int32Array(P.length / 3);
  for (let s = 0; s < ids.length; s++) { ids[s] = of(P[3 * s], 0) + n[0] * (of(P[3 * s + 1], 1) + n[1] * of(P[3 * s + 2], 2)); cnt[ids[s] + 1]++; }
  for (let b = 0; b < cnt.length - 1; b++) cnt[b + 1] += cnt[b];
  const at = cnt.slice(), list = new Int32Array(ids.length);
  for (let s = 0; s < ids.length; s++) list[at[ids[s]]++] = s;
  return { n, of, start: cnt, list, C, lo };
}
/** Seeds within r of (x, y, z). */
function near(B, P, x, y, z, r, out) {
  out.length = 0;
  const i0 = B.of(x - r, 0), i1 = B.of(x + r, 0), j0 = B.of(y - r, 1), j1 = B.of(y + r, 1), k0 = B.of(z - r, 2), k1 = B.of(z + r, 2);
  const r2 = r * r;
  for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const b = i + B.n[0] * (j + B.n[1] * k);
    for (let q = B.start[b]; q < B.start[b + 1]; q++) {
      const s = B.list[q], dx = P[3 * s] - x, dy = P[3 * s + 1] - y, dz = P[3 * s + 2] - z;
      if (dx * dx + dy * dy + dz * dz <= r2) out.push(s);
    }
  }
  return out;
}

/**
 * Struts with a free end: the Voronoi edges (one per seed triple) a strut frame would draw that
 * hang off by one end, found on the real edge graph and dropped until none is left. An edge is
 * drawn where rad at the middle of its three seeds is above 0 (as in frameField) and it passes
 * through the part. An end is free where the edge runs to infinity, leaves the part (no skin to
 * meet there), or meets no other drawn edge and no pad, core or skin. Returns { dropped: the
 * dropped edges' keys, segs: the struts kept, node to node }, or null where the grid is too
 * regular for the graph to be well defined.
 *
 * The graph: the Delaunay tets of the seeds, each the node at its circumcentre. Walk from a
 * node across each face (an edge's seed triple) to the next: along the line through the
 * triangle's circumcentre, away from the fourth seed, the first seed the growing empty sphere
 * meets is the next node's fourth.
 */
export function freeStruts(P, G, inner, pad, o) {
  const { rad, sMax, sMin, padT, skin, core, jitter } = o;
  if (jitter < 0.05) return null;   // a regular grid: eight seeds on a sphere, nodes ambiguous
  const [nx, ny, nz] = G.n, h = G.h;
  const lo = G.lo, hi = lo.map((v, a) => v + G.n[a] * h);
  const cellOf = (x, y, z) => {
    const i = Math.floor((x - lo[0]) / h), j = Math.floor((y - lo[1]) / h), k = Math.floor((z - lo[2]) / h);
    return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : i + nx * (j + ny * k);
  };
  const inAt = (x, y, z) => { const c = cellOf(x, y, z); return c < 0 ? -1e9 : inner[c]; };
  const padAt = (x, y, z) => { const c = cellOf(x, y, z); return c < 0 ? 1e9 : pad[c]; };
  const B = bins(P, lo.map(v => v - sMax), hi.map(v => v + sMax), Math.max(h * 8, sMax / 2));
  const tmp = [];
  const X = s => P[3 * s], Y = s => P[3 * s + 1], Z = s => P[3 * s + 2];

  // circumcentre of a triangle: centre and normal (unit) of its plane
  const tri = (a, b, c) => {
    const ux = X(b) - X(a), uy = Y(b) - Y(a), uz = Z(b) - Z(a), vx = X(c) - X(a), vy = Y(c) - Y(a), vz = Z(c) - Z(a);
    const nxv = uy * vz - uz * vy, nyv = uz * vx - ux * vz, nzv = ux * vy - uy * vx, n2 = nxv * nxv + nyv * nyv + nzv * nzv;
    if (n2 < 1e-24) return null;
    const u2 = ux * ux + uy * uy + uz * uz, v2 = vx * vx + vy * vy + vz * vz;
    // centre = a + (u2 (v x n) + v2 (n x u)) / (2 |n|^2)
    const cx = X(a) + (u2 * (vy * nzv - vz * nyv) + v2 * (nyv * uz - nzv * uy)) / (2 * n2);
    const cy = Y(a) + (u2 * (vz * nxv - vx * nzv) + v2 * (nzv * ux - nxv * uz)) / (2 * n2);
    const cz = Z(a) + (u2 * (vx * nyv - vy * nxv) + v2 * (nxv * uy - nyv * ux)) / (2 * n2);
    const l = Math.sqrt(n2);
    return { c: [cx, cy, cz], n: [nxv / l, nyv / l, nzv / l], r2: (cx - X(a)) ** 2 + (cy - Y(a)) ** 2 + (cz - Z(a)) ** 2 };
  };
  // the next node across triangle abc, away from d: its fourth seed and centre, or null (none)
  const next = (a, b, c, d) => {
    const T = tri(a, b, c);
    if (!T) return null;
    let n = T.n;
    const sd = n[0] * (X(d) - T.c[0]) + n[1] * (Y(d) - T.c[1]) + n[2] * (Z(d) - T.c[2]);
    if (sd > 0) n = n.map(v => -v);
    const tOf = x => {
      const ex = T.c[0] - X(x), ey = T.c[1] - Y(x), ez = T.c[2] - Z(x);
      const den = 2 * (n[0] * ex + n[1] * ey + n[2] * ez);
      return den < -1e-12 ? (T.r2 - (ex * ex + ey * ey + ez * ez)) / den : Infinity;   // only seeds ahead
    };
    const td = (() => { const ex = T.c[0] - X(d), ey = T.c[1] - Y(d), ez = T.c[2] - Z(d); return (T.r2 - (ex * ex + ey * ey + ez * ez)) / (2 * (n[0] * ex + n[1] * ey + n[2] * ez)); })();
    let r = 2 * Math.sqrt(T.r2) + sMax;
    for (let tries = 0; tries < 6; tries++, r *= 2) {
      near(B, P, T.c[0], T.c[1], T.c[2], r, tmp);
      let best = Infinity, e = -1;
      for (const x of tmp) { if (x === a || x === b || x === c || x === d) continue; const t = tOf(x); if (t > td - 1e-9 && t < best) { best = t; e = x; } }
      if (e < 0) { if (r > 4 * sMax + 4 * Math.sqrt(T.r2)) return null; continue; }
      const cc = [T.c[0] + best * n[0], T.c[1] + best * n[1], T.c[2] + best * n[2]];
      const R = Math.sqrt(T.r2 + best * best), reach = Math.hypot(cc[0] - T.c[0], cc[1] - T.c[1], cc[2] - T.c[2]) + R;
      if (reach <= r) return { e, c: cc };
    }
    return null;
  };
  const keyOf = (...q) => q.sort((u, v) => u - v).join(',');

  // start nodes: from points on a lattice through the part, the 4 nearest seeds where they form
  // an empty sphere (a real node); the walk then reaches the rest
  const nodes = new Map(), edges = new Map(), queue = [];
  const addNode = (q, c) => {
    const k = keyOf(...q);
    if (!nodes.has(k)) { nodes.set(k, { q: q.slice(), c, deg: 0 }); queue.push(k); }
    return k;
  };
  const inBox = c => c.every((v, a) => v >= lo[a] - sMax && v <= hi[a] + sMax);
  const step = Math.max(h, sMin / 2);
  for (let z = lo[2] + step / 2; z < hi[2]; z += step) for (let y = lo[1] + step / 2; y < hi[1]; y += step) for (let x = lo[0] + step / 2; x < hi[0]; x += step) {
    if (inAt(x, y, z) <= 0) continue;
    let r = sMax;
    for (let tries = 0; tries < 6 && near(B, P, x, y, z, r, tmp).length < 4; tries++) r *= 2;
    if (tmp.length < 4) continue;
    const q = tmp.map(s => [s, (X(s) - x) ** 2 + (Y(s) - y) ** 2 + (Z(s) - z) ** 2]).sort((u, v) => u[1] - v[1]).slice(0, 4).map(u => u[0]);
    const k = keyOf(...q);
    if (nodes.has(k)) continue;
    // a real node only: the 4 nearest to a point need not share an empty sphere
    const T = tri(q[0], q[1], q[2]);
    if (!T) continue;
    const ex = T.c[0] - X(q[3]), ey = T.c[1] - Y(q[3]), ez = T.c[2] - Z(q[3]), den = 2 * (T.n[0] * ex + T.n[1] * ey + T.n[2] * ez);
    if (Math.abs(den) < 1e-12) continue;
    const t = (T.r2 - (ex * ex + ey * ey + ez * ez)) / den;
    const cc = T.c.map((v, a) => v + t * T.n[a]), R = Math.sqrt(T.r2 + t * t);
    if (near(B, P, cc[0], cc[1], cc[2], R * (1 - 1e-7), tmp).some(s => !q.includes(s))) continue;
    addNode(q, cc);
  }
  if (!nodes.size) return null;
  // a well made graph has about 7 nodes a seed; far more means it went wrong: draw everything
  const cap = 12 * (P.length / 3) + 1000;
  for (let qi = 0; qi < queue.length; qi++) {
    if (nodes.size > cap) return null;
    const N = nodes.get(queue[qi]);
    if (!inBox(N.c)) continue;   // outside the part's box: an end, not walked further
    for (let m = 0; m < 4; m++) {
      const t = N.q.filter((_, i) => i !== m), ek = keyOf(...t);
      const E = edges.get(ek) || edges.set(ek, { t, ends: [] }).get(ek);
      if (E.ends.includes(queue[qi])) continue;
      E.ends.push(queue[qi]);
      if (E.ends.length > 1) continue;
      const T = next(t[0], t[1], t[2], N.q[m]);
      if (!T) { E.ends.push(null); continue; }
      E.ends.push(addNode([...t, T.e], T.c));
    }
  }

  // anchors, drawn edges, then free ends dropped until none is left
  // (within the pad or skin itself, a cell of slack: further out a strut end hangs in the air)
  const anchored = c => (padT > 0 && padAt(...c) <= padT + h) || (core && core(...c) > 0) || (skin > 0 && inAt(...c) < skin + h && inAt(...c) > -h);
  for (const N of nodes.values()) { N.anchor = anchored(N.c); N.out = !N.anchor && inAt(...N.c) <= 0; }
  const drawn = [];
  for (const [k, E] of edges) {
    const t = E.t, mx = (X(t[0]) + X(t[1]) + X(t[2])) / 3, my = (Y(t[0]) + Y(t[1]) + Y(t[2])) / 3, mz = (Z(t[0]) + Z(t[1]) + Z(t[2])) / 3;
    if (!(rad(mx, my, mz) > 0)) continue;
    const ends = E.ends.slice(0, 2).map(e => (e ? nodes.get(e) : null));
    const a = ends[0]?.c, b = ends[1]?.c;
    // through the part? (points along it; an edge to infinity by its one node). An end is also
    // held where the half of the edge nearest it runs through a pad, the core or the skin: a
    // strut through the top pad that leaves by the top face is fixed there, not hanging
    let through = false;
    const held = [false, false];
    if (a && b) for (let s = 0; s <= 12; s++) {
      const f = s / 12, q = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      if (inAt(...q) <= 0) continue;
      through = true;
      if (anchored(q)) held[f <= 0.5 ? 0 : 1] = true;
    }
    else if (a || b) { through = inAt(...(a || b)) > 0; held[a ? 0 : 1] = through && anchored(a || b); }
    if (!through) continue;
    E.ends2 = ends; E.held = held; E.on = true; E.r = rad(mx, my, mz); drawn.push(k);
    for (const N of ends) if (N) N.deg++;
  }
  const free = N => !N || N.out || (!N.anchor && N.deg <= 1);
  const dropped = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const k of drawn) {
      const E = edges.get(k);
      if (!E.on || !((free(E.ends2[0]) && !E.held[0]) || (free(E.ends2[1]) && !E.held[1]))) continue;
      E.on = false; dropped.add(k); changed = true;
      for (const N of E.ends2) if (N) N.deg--;
    }
  }
  // the struts left, as segments node to node: [ax, ay, az, bx, by, bz, r]
  const segs = [];
  for (const k of drawn) {
    const E = edges.get(k), [A, B] = E.ends2;
    if (E.on && A && B) segs.push([...A.c, ...B.c, E.r]);
  }
  return { dropped, segs };
}
export const strutKey = (a, b, c) => [a, b, c].sort((u, v) => u - v).join(',');

const OUT = 3;   // cells past the part's surface the field is worked out to
const NUDGE = 0.01;   // |field| kept at least this many cells from zero

const smax = (a, b, k) => {   // smooth union of two positive-inside fields
  if (k <= 0) return Math.max(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k / 4;
};
const smin = (a, b, k) => -smax(-a, -b, k);

/** Struts as round cones ([a, b, radius at a, radius at b]) on grid G, smooth unions of size blend where they
 *  meet; only near the part. -1e9 where no strut reaches. */
function segField(G, inner, segs, blend) {
  const [nx, ny, nz] = G.n, h = G.h, f = new Float32Array(nx * ny * nz).fill(-1e9);
  for (const [ax, ay, az, bx, by, bz, ra, rb = ra] of segs) {
    if (!(ra > 0 || rb > 0)) continue;
    const ex = bx - ax, ey = by - ay, ez = bz - az, L2 = ex * ex + ey * ey + ez * ez || 1e-12, m = Math.max(ra, rb) + blend + 2 * h;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - m - G.lo[0]) / h)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + m - G.lo[0]) / h));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - m - G.lo[1]) / h)), j1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by) + m - G.lo[1]) / h));
    const k0 = Math.max(0, Math.floor((Math.min(az, bz) - m - G.lo[2]) / h)), k1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + m - G.lo[2]) / h));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = i + nx * (j + ny * k);
      if (inner[c] <= -OUT * h) continue;
      const x = G.lo[0] + (i + 0.5) * h - ax, y = G.lo[1] + (j + 0.5) * h - ay, z = G.lo[2] + (k + 0.5) * h - az;
      const t = Math.max(0, Math.min(1, (x * ex + y * ey + z * ez) / L2));
      const v = ra + (rb - ra) * t - Math.hypot(x - t * ex, y - t * ey, z - t * ez);
      if (v > -m) f[c] = f[c] < -1e8 ? v : smax(f[c], v, blend);
    }
  }
  return f;
}

/**
 * The frame's field on grid G (positive inside), only where the part is: struts along the
 * Voronoi edges of the seeds or walls on their faces, half-thickness rad(x, y, z), joined
 * with a skin of the part and pads round the picked faces, all by smooth unions of size blend.
 * The seed search is per block of 8 cells: the candidates for every cell in a block are the
 * seeds within (4th nearest to the block centre) + the block's diagonal.
 */
export function frameField(G, inner, pad, P, o, progress) {
  const { style, blend, skin, padT, rad, sMax } = o;
  const [nx, ny, nz] = G.n, h = G.h, out = new Float32Array(nx * ny * nz).fill(-h);
  const hi = G.lo.map((v, a) => v + G.n[a] * h);
  const C = Math.max(h * 8, sMax / 2);
  const B = bins(P, G.lo.map(v => v - sMax), hi.map(v => v + sMax), C);
  const BS = 8, cand = [], tmp = [];
  const nb = G.n.map(v => Math.ceil(v / BS));
  const reach = Math.sqrt(3) * BS * h;
  let done = 0;
  const total = nb[0] * nb[1] * nb[2];
  const d = new Float64Array(4), id = new Int32Array(4);
  // struts from the graph (freeStruts' segs): round cones node to node, smooth unions where
  // they meet. Exact at any thickness; drawn from the nearest seeds instead, a strut thicker
  // than its cells was cut off where it left them, in steps a cell wide
  const sf = style === 'struts' && o.segs ? segField(G, inner, o.segs, blend) : null;
  for (let bk = 0; bk < nb[2]; bk++) {
    progress?.(done / total);
    for (let bj = 0; bj < nb[1]; bj++) for (let bi = 0; bi < nb[0]; bi++, done++) {
      // anything of the part in this block?
      let any = false;
      for (let k = bk * BS; k < Math.min(nz, bk * BS + BS) && !any; k++) for (let j = bj * BS; j < Math.min(ny, bj * BS + BS) && !any; j++) for (let i = bi * BS; i < Math.min(nx, bi * BS + BS); i++) if (inner[i + nx * (j + ny * k)] > -OUT * h) { any = true; break; }
      if (!any) continue;
      if (!sf) {
        const cx = G.lo[0] + (bi * BS + BS / 2) * h, cy = G.lo[1] + (bj * BS + BS / 2) * h, cz = G.lo[2] + (bk * BS + BS / 2) * h;
        let r = C, d4 = Infinity;
        for (let tries = 0; tries < 8; tries++, r *= 2) {
          near(B, P, cx, cy, cz, r, tmp);
          if (tmp.length >= 4) {
            const ds = tmp.map(s => (P[3 * s] - cx) ** 2 + (P[3 * s + 1] - cy) ** 2 + (P[3 * s + 2] - cz) ** 2).sort((a, b) => a - b);
            d4 = Math.sqrt(ds[3]);
            if (d4 <= r) break;
          }
        }
        if (!Number.isFinite(d4)) continue;
        near(B, P, cx, cy, cz, d4 + reach, cand);
      }
      for (let k = bk * BS; k < Math.min(nz, bk * BS + BS); k++) for (let j = bj * BS; j < Math.min(ny, bj * BS + BS); j++) for (let i = bi * BS; i < Math.min(nx, bi * BS + BS); i++) {
        const c = i + nx * (j + ny * k);
        if (inner[c] <= -OUT * h) continue;
        const x = G.lo[0] + (i + 0.5) * h, y = G.lo[1] + (j + 0.5) * h, z = G.lo[2] + (k + 0.5) * h;
        let f;
        if (sf) f = sf[c];
        else {
        d.fill(Infinity);
        for (const s of cand) {
          const q = (P[3 * s] - x) ** 2 + (P[3 * s + 1] - y) ** 2 + (P[3 * s + 2] - z) ** 2;
          if (q >= d[3]) continue;
          let m = 3;
          while (m > 0 && d[m - 1] > q) { d[m] = d[m - 1]; id[m] = id[m - 1]; m--; }
          d[m] = q; id[m] = s;
        }
        // distances to the bisector planes of seed 1 with seeds 2, 3, 4, and their normals
        const s1 = id[0], w = [0, 0, 0], nrm = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        for (let m = 1; m < 4; m++) {
          const s = id[m];
          const ex = P[3 * s] - P[3 * s1], ey = P[3 * s + 1] - P[3 * s1 + 1], ez = P[3 * s + 2] - P[3 * s1 + 2];
          const len = Math.hypot(ex, ey, ez) || 1e-9;
          w[m - 1] = (d[m] - d[0]) / (2 * len);
          nrm[m - 1] = [ex / len, ey / len, ez / len];
        }
        // each strut (or wall) is kept or dropped whole, with one thickness, from the settings
        // at the middle of the seeds that make it: none ends partway, so none is left loose
        const radOf = (...q) => {
          let sx = 0, sy = 0, sz = 0;
          for (const m of q) { sx += P[3 * id[m]]; sy += P[3 * id[m] + 1]; sz += P[3 * id[m] + 2]; }
          return rad(sx / q.length, sy / q.length, sz / q.length);
        };
        const NONE = -1e9;
        // a strut with a free end (freeStruts) is not drawn
        const kept = (...q) => !o.dropped || !o.dropped.has(strutKey(id[q[0]], id[q[1]], id[q[2]]));
        if (style === 'walls') { const r = radOf(0, 1); f = r > 0 ? r - w[0] : NONE; }
        else {
          // distance to the line where two bisector planes meet, for the three pairs
          const edge = (a, b) => {
            const cs = nrm[a][0] * nrm[b][0] + nrm[a][1] * nrm[b][1] + nrm[a][2] * nrm[b][2];
            const sn2 = Math.max(0.09, 1 - cs * cs);
            return Math.sqrt(Math.max(0, (w[a] * w[a] + w[b] * w[b] - 2 * w[a] * w[b] * cs) / sn2));
          };
          const strut = (a, b, r) => (r > 0 ? r - edge(a, b) : NONE);
          f = smax(smax(strut(0, 1, kept(0, 1, 2) ? radOf(0, 1, 2) : 0), strut(0, 2, kept(0, 1, 3) ? radOf(0, 1, 3) : 0), blend), strut(1, 2, kept(0, 2, 3) ? radOf(0, 2, 3) : 0), blend);
        }
        }
        if (o.core) f = smax(f, o.core(x, y, z), blend);
        // where struts and core meet the part's own surface, round the edge (a smooth
        // intersection with the inside), half a cell in so the exact cut never grazes it. Pads
        // and skin come after: they keep the part's crisp faces
        f = smin(f, inner[c] - 0.5 * h, blend);
        if (skin > 0) f = smax(f, skin - inner[c], blend);
        if (padT > 0) f = smax(f, padT - pad[c], blend);
        // the frame runs a little past the part, so the exact cut crosses it cleanly instead of
        // grazing a surface that lies almost on the part's own
        f = Math.min(f, inner[c] + (OUT - 1) * h);
        // within 2 cells, and never on zero: only values near zero place the surface, and a
        // value on zero would put a surface point on a grid point, where separate pieces of
        // surface meet and the check's weld joins them into bad edges
        f = Math.max(-2 * h, Math.min(2 * h, f));
        out[c] = Math.abs(f) < NUDGE * h ? (f < 0 ? -NUDGE * h : NUDGE * h) : f;
      }
    }
  }
  return out;
}

// tets of a cube, corners numbered x + 2y + 4z; all share the 0-7 diagonal, so neighbouring
// cubes split their shared faces the same way (as in the hollower)
const TETS = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];

/**
 * The surface field = 0 by marching tetrahedra between cell centres, facing out (towards
 * field < 0). One point per grid edge, so the surface is closed; no value is zero, so no
 * point sits on a grid point and separate pieces never share one.
 */
export function march(G, field, progress, smooth = 6) {
  const [nx, ny, nz] = G.n, h = G.h, S = nx * ny;
  const off = [0, 1, nx, 1 + nx, S, 1 + S, nx + S, 1 + nx + S];
  const kind = new Map([[1, 0], [nx, 1], [S, 2], [1 + nx, 3], [1 + S, 4], [nx + S, 5], [1 + nx + S, 6]]);
  const ids = new Map();
  let V = new Float64Array(3 << 16), nv = 0, T = new Int32Array(3 << 16), nt = 0;
  const at = (c, a) => G.lo[a] + ((a === 0 ? c % nx : a === 1 ? Math.floor(c / nx) % ny : Math.floor(c / S)) + 0.5) * h;
  const vert = (a, b) => {
    if (a > b) [a, b] = [b, a];
    const key = a * 8 + kind.get(b - a);
    let id = ids.get(key);
    if (id !== undefined) return id;
    const u = field[a] / (field[a] - field[b]);
    if (nv * 3 + 3 > V.length) { const W = new Float64Array(V.length * 2); W.set(V); V = W; }
    for (let q = 0; q < 3; q++) V[nv * 3 + q] = at(a, q) + (at(b, q) - at(a, q)) * u;
    ids.set(key, id = nv++);
    return id;
  };
  const tri = (a, b, c, dir) => {
    const ux = V[b * 3] - V[a * 3], uy = V[b * 3 + 1] - V[a * 3 + 1], uz = V[b * 3 + 2] - V[a * 3 + 2];
    const vx = V[c * 3] - V[a * 3], vy = V[c * 3 + 1] - V[a * 3 + 1], vz = V[c * 3 + 2] - V[a * 3 + 2];
    const d = (uy * vz - uz * vy) * dir[0] + (uz * vx - ux * vz) * dir[1] + (ux * vy - uy * vx) * dir[2];
    if (nt * 3 + 3 > T.length) { const W = new Int32Array(T.length * 2); W.set(T); T = W; }
    T[nt * 3] = a; T[nt * 3 + 1] = d >= 0 ? b : c; T[nt * 3 + 2] = d >= 0 ? c : b; nt++;
  };
  const corner = new Int32Array(8), val = new Float64Array(8);
  for (let k = 0; k < nz - 1; k++) {
    if (progress && !(k % 8)) progress(k / nz);
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const c0 = i + nx * (j + ny * k);
      let pos = 0;
      for (let q = 0; q < 8; q++) { corner[q] = c0 + off[q]; val[q] = field[corner[q]]; if (val[q] > 0) pos++; }
      if (pos === 0 || pos === 8) continue;
      for (const tet of TETS) {
        const pIn = [], pOut = [];
        for (const q of tet) (val[q] > 0 ? pIn : pOut).push(q);
        if (!pIn.length || !pOut.length) continue;
        // outward: from the inside corners towards the outside ones (corner offsets in cells)
        const dir = [0, 0, 0];
        for (const q of pOut) { dir[0] += (q & 1) / pOut.length; dir[1] += ((q >> 1) & 1) / pOut.length; dir[2] += ((q >> 2) & 1) / pOut.length; }
        for (const q of pIn) { dir[0] -= (q & 1) / pIn.length; dir[1] -= ((q >> 1) & 1) / pIn.length; dir[2] -= ((q >> 2) & 1) / pIn.length; }
        const ev = (a, b) => vert(corner[a], corner[b]);
        if (pIn.length === 1) tri(ev(pIn[0], pOut[0]), ev(pIn[0], pOut[1]), ev(pIn[0], pOut[2]), dir);
        else if (pOut.length === 1) tri(ev(pOut[0], pIn[0]), ev(pOut[0], pIn[1]), ev(pOut[0], pIn[2]), dir);
        else {
          const [a, b] = pIn, [cc, d] = pOut;
          const q0 = ev(a, cc), q1 = ev(a, d), q2 = ev(b, d), q3 = ev(b, cc);
          tri(q0, q1, q2, dir); tri(q0, q2, q3, dir);
        }
      }
    }
  }
  // Taubin smoothing (shrink then swell, so the volume stays): marching on a grid leaves facets
  // and steps a cell wide; each point moves by much less than a cell, so pieces never cross
  if (smooth > 0 && nv) {
    const deg = new Int32Array(nv), sum = new Float64Array(nv * 3);
    for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) { deg[T[t * 3 + e]] += 2; }
    for (let it = 0; it < 2 * smooth; it++) {
      const lam = it % 2 ? -0.53 : 0.5;
      sum.fill(0);
      for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) {
        const a = T[t * 3 + e], b = T[t * 3 + (e + 1) % 3];
        for (let q = 0; q < 3; q++) { sum[a * 3 + q] += V[b * 3 + q]; sum[b * 3 + q] += V[a * 3 + q]; }
      }
      for (let v = 0; v < nv; v++) {
        if (!deg[v]) continue;
        for (let q = 0; q < 3; q++) V[v * 3 + q] += lam * (sum[v * 3 + q] / deg[v] - V[v * 3 + q]);
      }
    }
  }
  const out = new Float32Array(nt * 9);
  for (let t = 0; t < nt * 3; t++) { const v = T[t] * 3; out[t * 3] = V[v]; out[t * 3 + 1] = V[v + 1]; out[t * 3 + 2] = V[v + 2]; }
  return out;
}
