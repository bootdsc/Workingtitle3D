// Connect, in the worker: the tree's branches as one smooth solid. Each branch is a chain of
// round cones (an exact union along it, so no bump at every sample); branches meet by smooth
// unions of size Blend, which makes the forks and the feet on the faces organic. The surface
// is marched and smoothed as the generative frame's is.
import { ToolError } from '../../core/meshcheck.js';
import { march } from '../generative/field.js';
import { grow } from './tree.js';

const smax = (a, b, k) => {
  if (k <= 0) return Math.max(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k / 4;
};

/** The connect part's triangles, from its params (anchors in the part's own frame). */
export function build(p) {
  const anchors = p.anchors || [];
  if (anchors.length < 2) throw new ToolError('Connect needs two faces or more.');
  if (!(p.root > 0 && p.tip > 0)) throw new ToolError('Connect: the thicknesses must be above zero.');
  let branches;
  try { branches = grow(anchors, { root: p.root / 2, tip: p.tip / 2, curve: p.curve, branch: p.branch, wiggle: p.wiggle, seed: p.seed | 0, expand: p.expand ?? 1 }); }
  catch (e) { throw new ToolError(e.message); }
  const blend = Math.max(0, p.blend);
  let rMax = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const B of branches) for (const q of B.pts) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a] - q[3]); hi[a] = Math.max(hi[a], q[a] + q[3]); rMax = Math.max(rMax, q[3]); }
  // surface detail: as typed, else a fifth of the thinnest radius; coarser where the grid would
  // pass 40 million cells (warned in the panel, never refused)
  let h = p.detail > 0 ? p.detail : Math.min(1, Math.max(0.08, p.tip / 2 / 2.5));
  const room = blend + 3 * h;
  const size = a => hi[a] - lo[a] + 2 * room;
  while (size(0) * size(1) * size(2) / h ** 3 > 4e7) h *= 1.25;
  const G = { lo: lo.map(v => v - blend - 3 * h), h, n: [0, 1, 2].map(a => Math.ceil(size(a) / h) + 1) };
  const [nx, ny, nz] = G.n, f = new Float32Array(nx * ny * nz).fill(-2 * h);
  const one = new Float32Array(nx * ny * nz);
  // branches of one chain (a stem and what runs on from it) as one exact union
  const chains = new Map();
  for (const B of branches) chains.set(B.chain, [...(chains.get(B.chain) || []), B]);
  for (const list of chains.values()) {
    // this chain alone (max over its cones) in its own box, then smooth into the rest
    const bl = [Infinity, Infinity, Infinity], bh = [-Infinity, -Infinity, -Infinity];
    const segs = list.flatMap(B => B.pts.slice(1).map((q, s) => [B.pts[s], q]));
    for (const B of list) for (const q of B.pts) for (let a = 0; a < 3; a++) { bl[a] = Math.min(bl[a], q[a] - q[3] - blend - 2 * h); bh[a] = Math.max(bh[a], q[a] + q[3] + blend + 2 * h); }
    const i0 = Math.max(0, Math.floor((bl[0] - G.lo[0]) / h)), i1 = Math.min(nx - 1, Math.ceil((bh[0] - G.lo[0]) / h));
    const j0 = Math.max(0, Math.floor((bl[1] - G.lo[1]) / h)), j1 = Math.min(ny - 1, Math.ceil((bh[1] - G.lo[1]) / h));
    const k0 = Math.max(0, Math.floor((bl[2] - G.lo[2]) / h)), k1 = Math.min(nz - 1, Math.ceil((bh[2] - G.lo[2]) / h));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) one[i + nx * (j + ny * k)] = -1e9;
    for (const [A, C] of segs) {
      const ex = C[0] - A[0], ey = C[1] - A[1], ez = C[2] - A[2], L2 = ex * ex + ey * ey + ez * ez || 1e-12;
      const r = Math.max(A[3], C[3]) + blend + 2 * h;
      const a0 = Math.max(i0, Math.floor((Math.min(A[0], C[0]) - r - G.lo[0]) / h)), a1 = Math.min(i1, Math.ceil((Math.max(A[0], C[0]) + r - G.lo[0]) / h));
      const b0 = Math.max(j0, Math.floor((Math.min(A[1], C[1]) - r - G.lo[1]) / h)), b1 = Math.min(j1, Math.ceil((Math.max(A[1], C[1]) + r - G.lo[1]) / h));
      const c0 = Math.max(k0, Math.floor((Math.min(A[2], C[2]) - r - G.lo[2]) / h)), c1 = Math.min(k1, Math.ceil((Math.max(A[2], C[2]) + r - G.lo[2]) / h));
      for (let k = c0; k <= c1; k++) for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
        const x = G.lo[0] + (i + 0.5) * h - A[0], y = G.lo[1] + (j + 0.5) * h - A[1], z = G.lo[2] + (k + 0.5) * h - A[2];
        const t = Math.max(0, Math.min(1, (x * ex + y * ey + z * ez) / L2));
        const v = A[3] + (C[3] - A[3]) * t - Math.hypot(x - t * ex, y - t * ey, z - t * ez);
        const c = i + nx * (j + ny * k);
        if (v > one[c]) one[c] = v;
      }
    }
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = i + nx * (j + ny * k);
      if (one[c] > -1e8) f[c] = smax(f[c], one[c], blend);
    }
  }
  // within 2 cells, never on zero (as the frame's field: no surface point on a grid point)
  for (let c = 0; c < f.length; c++) {
    const v = Math.max(-2 * h, Math.min(2 * h, f[c]));
    f[c] = Math.abs(v) < 0.01 * h ? (v < 0 ? -0.01 * h : 0.01 * h) : v;
  }
  const tris = march(G, f, null, 4);
  if (!tris.length) throw new ToolError('Connect: nothing was made. Raise the thicknesses.');
  return tris;
}
