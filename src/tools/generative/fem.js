// Linear elastic voxel solver and SIMP topology optimisation, all relative (E = 1).
// Hex8 elements on a regular grid, matrix free: K u is summed element by element from one
// 24 x 24 element matrix, scaled per element. Jacobi preconditioned CG, warm started.
// Corners are numbered x + 2y + 4z; node (i, j, k) is i + NX (j + NY k), NX = nx + 1.

const PEN = 3, EMIN = 1e-4, MOVE = 0.2, RMIN = 1.5;

/** Element stiffness of a unit cube, E = 1: 2 x 2 x 2 Gauss points. Side h scales it by h,
 *  which no relative answer here depends on. */
function hexKE(nu) {
  const lam = nu / ((1 + nu) * (1 - 2 * nu)), mu = 1 / (2 * (1 + nu));
  const D = [
    [lam + 2 * mu, lam, lam, 0, 0, 0], [lam, lam + 2 * mu, lam, 0, 0, 0], [lam, lam, lam + 2 * mu, 0, 0, 0],
    [0, 0, 0, mu, 0, 0], [0, 0, 0, 0, mu, 0], [0, 0, 0, 0, 0, mu]];
  const KE = new Float64Array(576), g = 1 / Math.sqrt(3);
  for (const gx of [-g, g]) for (const gy of [-g, g]) for (const gz of [-g, g]) {
    const xi = [gx, gy, gz];
    const B = Array.from({ length: 6 }, () => new Float64Array(24));
    for (let c = 0; c < 8; c++) {
      const s = [(c & 1) * 2 - 1, ((c >> 1) & 1) * 2 - 1, ((c >> 2) & 1) * 2 - 1];
      // dN/dx = 2 dN/dxi: the cube [0, 1] is xi in [-1, 1]
      const d = [0, 1, 2].map(a => (2 * s[a] / 8) * [0, 1, 2].reduce((p, b) => (b === a ? p : p * (1 + s[b] * xi[b])), 1));
      const o = 3 * c;
      B[0][o] = d[0]; B[1][o + 1] = d[1]; B[2][o + 2] = d[2];
      B[3][o] = d[1]; B[3][o + 1] = d[0];
      B[4][o + 1] = d[2]; B[4][o + 2] = d[1];
      B[5][o] = d[2]; B[5][o + 2] = d[0];
    }
    for (let r = 0; r < 24; r++) for (let q = 0; q < 24; q++) {
      let s = 0;
      for (let a = 0; a < 6; a++) { if (!B[a][r]) continue; for (let b = 0; b < 6; b++) s += B[a][r] * D[a][b] * B[b][q]; }
      KE[r * 24 + q] += s / 8;   // det J = 1/8, weight 1
    }
  }
  return KE;
}
const KE = hexKE(0.3);

/**
 * The system for a grid: occ (cells inside), held (cells whose corners are fixed), loads
 * [{cells, dir}] with each load's total force split over its cells' corners.
 */
export function setup(G, occ, held, loads) {
  const [nx, ny, nz] = G.n, NX = nx + 1, NY = ny + 1, nn = NX * NY * (nz + 1);
  const cells = [];
  for (let c = 0; c < occ.length; c++) if (occ[c]) cells.push(c);
  const ne = cells.length;
  const el = new Int32Array(ne * 8), ofCell = new Int32Array(occ.length).fill(-1);
  const used = new Uint8Array(nn);
  for (let e = 0; e < ne; e++) {
    const c = cells[e], i = c % nx, j = ((c / nx) | 0) % ny, k = (c / (nx * ny)) | 0;
    ofCell[c] = e;
    for (let q = 0; q < 8; q++) {
      const n = (i + (q & 1)) + NX * ((j + ((q >> 1) & 1)) + NY * (k + ((q >> 2) & 1)));
      el[e * 8 + q] = n; used[n] = 1;
    }
  }
  const fixed = new Uint8Array(nn * 3);
  for (let n = 0; n < nn; n++) if (!used[n]) fixed[3 * n] = fixed[3 * n + 1] = fixed[3 * n + 2] = 1;
  let nHeld = 0;
  for (let e = 0; e < ne; e++) if (held[cells[e]]) { nHeld++; for (let q = 0; q < 8; q++) { const n = el[e * 8 + q]; fixed[3 * n] = fixed[3 * n + 1] = fixed[3 * n + 2] = 1; } }
  const f = new Float64Array(nn * 3);
  for (const L of loads) {
    const list = L.cells.filter(c => ofCell[c] >= 0);
    if (!list.length) continue;
    const share = L.weight / (list.length * 8);
    for (const c of list) {
      const e = ofCell[c];
      for (let q = 0; q < 8; q++) { const n = el[e * 8 + q]; for (let a = 0; a < 3; a++) f[3 * n + a] += share * L.dir[a]; }
    }
  }
  // force on a held corner goes straight into the support: say how much is left to bend the part
  let all = 0, left = 0;
  for (let d = 0; d < f.length; d++) { all += Math.abs(f[d]); if (fixed[d]) f[d] = 0; else left += Math.abs(f[d]); }
  return { G, cells, ofCell, el, ne, nn, fixed, f, nHeld, fLeft: all ? left / all : 0 };
}

function mulK(S, E, x, y) {
  y.fill(0);
  const { el, ne } = S, ue = new Float64Array(24), dof = new Int32Array(24);
  for (let e = 0; e < ne; e++) {
    const s = E[e];
    for (let q = 0; q < 8; q++) { const n = el[e * 8 + q] * 3; dof[3 * q] = n; dof[3 * q + 1] = n + 1; dof[3 * q + 2] = n + 2; }
    for (let r = 0; r < 24; r++) ue[r] = x[dof[r]];
    for (let r = 0; r < 24; r++) {
      let t = 0;
      const o = r * 24;
      for (let c = 0; c < 24; c++) t += KE[o + c] * ue[c];
      y[dof[r]] += s * t;
    }
  }
  const fx = S.fixed;
  for (let d = 0; d < y.length; d++) if (fx[d]) y[d] = 0;
}

// Assembled K: on a regular grid every node couples only to its 27 neighbours, so K is a 3x3
// block per node and neighbour offset (no index lists). One multiply is then about 243 terms a
// node against 576 an element matrix free. Float32 blocks; past ASM_MAX nodes the memory
// (nodes x 972 bytes) is not worth it and the matrix free product is used.
const ASM_MAX = 400000;
function assemble(S, E) {
  const { el, ne, G } = S, NX = G.n[0] + 1, NY = G.n[1] + 1;
  const A = S.A || (S.A = { vals: new Float32Array(S.nn * 243), on: new Uint8Array(S.nn * 27), rows: null });
  A.vals.fill(0);
  if (!A.rows) {
    const seen = new Uint8Array(S.nn), rows = [];
    for (let e = 0; e < ne; e++) for (let q = 0; q < 8; q++) { const n = el[e * 8 + q]; if (!seen[n]) { seen[n] = 1; rows.push(n); } }
    A.rows = Int32Array.from(rows);
    A.off = new Int32Array(27);
    for (let dz = -1, o = 0; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++, o++) A.off[o] = dx + NX * (dy + NY * dz);
  }
  const { vals, on } = A;
  for (let e = 0; e < ne; e++) {
    const s = E[e];
    for (let qa = 0; qa < 8; qa++) {
      const na = el[e * 8 + qa];
      for (let qb = 0; qb < 8; qb++) {
        const o = ((qb & 1) - (qa & 1) + 1) + 3 * ((((qb >> 1) & 1) - ((qa >> 1) & 1) + 1) + 3 * (((qb >> 2) & 1) - ((qa >> 2) & 1) + 1));
        const at = (na * 27 + o) * 9;
        on[na * 27 + o] = 1;
        for (let a = 0; a < 3; a++) { const r = (3 * qa + a) * 24 + 3 * qb; vals[at + 3 * a] += s * KE[r]; vals[at + 3 * a + 1] += s * KE[r + 1]; vals[at + 3 * a + 2] += s * KE[r + 2]; }
      }
    }
  }
  return A;
}
function mulA(S, A, x, y) {
  const { vals, on, rows, off } = A;
  for (let q = 0; q < rows.length; q++) {
    const n = rows[q];
    let y0 = 0, y1 = 0, y2 = 0;
    for (let o = 0; o < 27; o++) {
      if (!on[n * 27 + o]) continue;
      const m = 3 * (n + off[o]), at = (n * 27 + o) * 9, x0 = x[m], x1 = x[m + 1], x2 = x[m + 2];
      y0 += vals[at] * x0 + vals[at + 1] * x1 + vals[at + 2] * x2;
      y1 += vals[at + 3] * x0 + vals[at + 4] * x1 + vals[at + 5] * x2;
      y2 += vals[at + 6] * x0 + vals[at + 7] * x1 + vals[at + 8] * x2;
    }
    y[3 * n] = y0; y[3 * n + 1] = y1; y[3 * n + 2] = y2;
  }
  const fx = S.fixed;
  for (let d = 0; d < y.length; d++) if (fx[d]) y[d] = 0;
}

/** K(E) u = f by Jacobi PCG from the u given. Returns the iterations used and whether it met tol. */
export function solve(S, E, u, tol = 1e-3, maxit = 4000) {
  const N = S.nn * 3, { f, fixed, el, ne } = S;
  const A = S.nn <= ASM_MAX ? assemble(S, E) : null;
  const mul = A ? (x, y) => mulA(S, A, x, y) : (x, y) => mulK(S, E, x, y);
  const minv = new Float64Array(N);
  for (let e = 0; e < ne; e++) for (let q = 0; q < 8; q++) for (let a = 0; a < 3; a++) {
    const r = 3 * q + a;
    minv[el[e * 8 + q] * 3 + a] += E[e] * KE[r * 24 + r];
  }
  for (let d = 0; d < N; d++) minv[d] = fixed[d] || !minv[d] ? 0 : 1 / minv[d];
  const r = new Float64Array(N), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N);
  for (let d = 0; d < N; d++) if (fixed[d]) u[d] = 0;
  mul(u, Ap);
  let nf = 0, rz = 0;
  for (let d = 0; d < N; d++) { r[d] = f[d] - Ap[d]; z[d] = r[d] * minv[d]; p[d] = z[d]; rz += r[d] * z[d]; nf += f[d] * f[d]; }
  nf = Math.sqrt(nf);
  if (!nf) return { it: 0, ok: true };
  for (let it = 1; it <= maxit; it++) {
    mul(p, Ap);
    let pAp = 0;
    for (let d = 0; d < N; d++) pAp += p[d] * Ap[d];
    const al = rz / pAp;
    let rr = 0;
    for (let d = 0; d < N; d++) { u[d] += al * p[d]; r[d] -= al * Ap[d]; rr += r[d] * r[d]; }
    if (Math.sqrt(rr) < tol * nf) return { it, ok: true };
    let rz2 = 0;
    for (let d = 0; d < N; d++) { z[d] = r[d] * minv[d]; rz2 += r[d] * z[d]; }
    const be = rz2 / rz;
    rz = rz2;
    for (let d = 0; d < N; d++) p[d] = z[d] + be * p[d];
  }
  return { it: maxit, ok: false };
}

/** Per element u_e . KE u_e (strain energy x 2 at E = 1). */
function energies(S, u) {
  const { el, ne } = S, ce = new Float64Array(ne), ue = new Float64Array(24);
  for (let e = 0; e < ne; e++) {
    for (let q = 0; q < 8; q++) { const n = el[e * 8 + q] * 3; ue[3 * q] = u[n]; ue[3 * q + 1] = u[n + 1]; ue[3 * q + 2] = u[n + 2]; }
    let s = 0;
    for (let r = 0; r < 24; r++) { let t = 0; for (let c = 0; c < 24; c++) t += KE[r * 24 + c] * ue[c]; s += ue[r] * t; }
    ce[e] = s;
  }
  return ce;
}

/** Compliance f . u for element stiffnesses E (lower is stiffer). */
export function compliance(S, E, u = new Float64Array(S.nn * 3), tol = 1e-3) {
  const r = solve(S, E, u, tol);
  let c = 0;
  for (let d = 0; d < u.length; d++) c += S.f[d] * u[d];
  return { c, u, ok: r.ok };
}

/** Density filter: neighbours within RMIN cells, weight RMIN - distance. */
function filterOf(S) {
  const [nx, ny] = S.G.n, start = new Int32Array(S.ne + 1), idx = [], w = [];
  const Hs = new Float64Array(S.ne);
  const R = Math.ceil(RMIN) - 1;
  for (let e = 0; e < S.ne; e++) {
    const c = S.cells[e], i = c % nx, j = ((c / nx) | 0) % ny, k = (c / (nx * ny)) | 0;
    for (let dk = -R; dk <= R; dk++) for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= S.G.n[2]) continue;
      const g = S.ofCell[ii + nx * (jj + ny * kk)];
      const wt = RMIN - Math.hypot(di, dj, dk);
      if (g < 0 || wt <= 0) continue;
      idx.push(g); w.push(wt); Hs[e] += wt;
    }
    start[e + 1] = idx.length;
  }
  return { start, idx: Int32Array.from(idx), w: Float64Array.from(w), Hs };
}
function applyFilter(F, x, out) {
  for (let e = 0; e < out.length; e++) {
    let s = 0;
    for (let q = F.start[e]; q < F.start[e + 1]; q++) s += F.w[q] * x[F.idx[q]];
    out[e] = s / F.Hs[e];
  }
}

/**
 * SIMP: keep (0..1) of the cells' volume, passive cells stay solid. Returns the filtered
 * density per element, the solid part's compliance and the optimum's.
 */
export function simp(S, keep, rounds, passive, progress, tol = 1e-2, x0 = null) {
  const ne = S.ne, F = filterOf(S);
  const E = new Float64Array(ne).fill(1);
  progress(0, 'the solid part');
  const solid = compliance(S, E, undefined, tol);
  const u = solid.u;
  // x0: a start from a coarser run (most rounds are done there, where they are cheap)
  const x = x0 ? Float64Array.from(x0) : new Float64Array(ne).fill(keep), xP = new Float64Array(ne), xn = new Float64Array(ne), xnP = new Float64Array(ne);
  for (let e = 0; e < ne; e++) if (passive[e]) x[e] = 1;
  applyFilter(F, x, xP);
  const dc = new Float64Array(ne), dcf = new Float64Array(ne);
  const target = keep * ne;
  let c = solid.c, ok = solid.ok, used = 0, its = 0;
  for (let it = 0; it < rounds; it++) {
    progress(it / rounds, `round ${it + 1} of ${rounds}`);
    for (let e = 0; e < ne; e++) E[e] = EMIN + Math.pow(xP[e], PEN) * (1 - EMIN);
    const r = solve(S, E, u, tol);
    ok = ok && r.ok;
    its += r.it;
    const ce = energies(S, u);
    c = 0;
    let big = 0;
    for (let e = 0; e < ne; e++) { c += E[e] * ce[e]; dc[e] = -PEN * Math.pow(xP[e], PEN - 1) * (1 - EMIN) * ce[e]; big = Math.max(big, -dc[e]); }
    for (let e = 0; e < ne; e++) dc[e] /= big || 1;
    for (let e = 0; e < ne; e++) dcf[e] = 0;
    for (let e = 0; e < ne; e++) for (let q = F.start[e]; q < F.start[e + 1]; q++) dcf[e] += F.w[q] * dc[F.idx[q]] / F.Hs[F.idx[q]];
    let l1 = 0, l2 = 1e6;
    while ((l2 - l1) / (l1 + l2) > 1e-4) {
      const lm = (l1 + l2) / 2;
      for (let e = 0; e < ne; e++) {
        if (passive[e]) { xn[e] = 1; continue; }
        const b = x[e] * Math.sqrt(Math.max(0, -dcf[e]) / lm);
        xn[e] = Math.max(0, x[e] - MOVE, Math.min(1, x[e] + MOVE, b));
      }
      applyFilter(F, xn, xnP);
      let v = 0;
      for (let e = 0; e < ne; e++) v += xnP[e];
      if (v > target) l1 = lm; else l2 = lm;
    }
    let change = 0;
    for (let e = 0; e < ne; e++) { change = Math.max(change, Math.abs(xn[e] - x[e])); x[e] = xn[e]; xP[e] = xnP[e]; }
    used = it + 1;
    if (change < 0.01) break;
  }
  return { rho: xP, cSolid: solid.c, cOpt: c, rounds: used, ok, its };
}

/** Compliance with element stiffness from a fill share per element (a frame's homogenised
 *  stiffness taken as fill^1.5, between stretch (1) and bending (2) dominated lattices). */
export function frameCompliance(S, fill) {
  const E = new Float64Array(S.ne);
  for (let e = 0; e < S.ne; e++) E[e] = EMIN + Math.pow(fill[e], 1.5) * (1 - EMIN);
  return compliance(S, E, undefined, 1e-2);   // a coarse estimate: 1e-2 moves it well under 1 %
}
