// Connect: the branching tree between picked faces, as curves with a radius.
//
// Each face is an anchor { p, n, r }: its middle, its outward normal and its size. A stem runs
// out of the face along its normal; then the two nearest loose ends join at a fork, again and
// again, until one tree holds them all (as roots and veins grow: thin where one face feeds a
// branch, thicker where several have joined). Forks sit between the two ends, weighted by how
// much each carries, and drawn towards the rest of the tree by Branch: low forks late, near
// the faces; high forks early, near the middle. Both branches arrive at a fork heading the way
// the tree goes on, so every fork is a smooth Y. Curve bends the branches; Wiggle and the seed
// add the irregular part.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = len(a) || 1; return mul(a, 1 / l); };

/** Integer hash to [0, 1), the same seed giving the same tree. */
function rnd(i, k, seed) {
  let h = (i * 374761393 + k * 668265263 + seed * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * The branches: [{ pts: [[x, y, z, r], ...], chain }], each a polyline sampled from a curve;
 * branches of one chain (a stem and the branch it runs into) are joined exactly, not blended.
 * o: { root, tip, curve, branch, wiggle, seed, expand } (root and tip are radii in mm; expand
 * scales the feet on the faces).
 */
export function grow(anchors, o) {
  const N = anchors.length;
  if (N < 2) throw new Error('Connect needs two faces or more.');
  const rOf = w => o.tip + (o.root - o.tip) * (N > 1 ? Math.sqrt((w - 1) / (N - 1)) : 0);
  const curves = [];   // { a, ta, b, tb, ra, rb, i }
  // stems: from just inside each face out along its normal
  const span = anchors.map((A, i) => Math.min(...anchors.filter((_, j) => j !== i).map(B => len(sub(B.p, A.p)))));
  let live = anchors.map((A, i) => {
    const out = Math.max(2 * o.tip, A.r, (0.1 + 0.25 * o.curve) * span[i]);
    const q = add(A.p, mul(A.n, out));
    // (a foot: the stem flares where it meets its face, 1.6 x the tip at Expand 1; under 1 it
    // narrows, over 1 it swells)
    curves.push({ a: sub(A.p, mul(A.n, o.tip)), ta: A.n, b: q, tb: A.n, ra: 1.6 * o.tip * (o.expand ?? 1), rb: o.tip, i, stem: true, chain: i });
    return { q, d: A.n, w: 1, chain: i };
  });
  let fork = 0;
  while (live.length > 1) {
    // the two nearest loose ends
    let ba = 0, bb = 1, best = Infinity;
    for (let a = 0; a < live.length; a++) for (let b = a + 1; b < live.length; b++) {
      const d = len(sub(live[a].q, live[b].q));
      if (d < best) { best = d; ba = a; bb = b; }
    }
    const A = live[ba], B = live[bb], rest = live.filter((_, k) => k !== ba && k !== bb);
    const W = A.w + B.w, mid = mul(add(mul(A.q, A.w), mul(B.q, B.w)), 1 / W);
    if (!rest.length) {
      // the last join is the trunk: one curve from end to end, thickest in its middle (two
      // branches meeting head on at a point made a knot there)
      // (it runs on from a stem at either end: both stems join its chain)
      const ch = A.chain ?? B.chain ?? -1;
      if (A.chain != null && B.chain != null) for (const C of curves) if (C.chain === B.chain) C.chain = ch;
      curves.push({ a: A.q, ta: A.d, b: B.q, tb: mul(B.d, -1), ra: rOf(A.w), rb: rOf(B.w), rm: rOf(W), i: 100 + 2 * fork, chain: ch });
      break;
    }
    const C = mul(rest.reduce((s, L) => add(s, mul(L.q, L.w)), [0, 0, 0]), 1 / rest.reduce((s, L) => s + L.w, 0));
    // a fork drawn towards the rest of the tree, by Branch, never past half the way
    let J = add(mid, mul(sub(C, mid), 0.5 * o.branch * Math.min(1, best / (len(sub(C, mid)) || 1))));
    const dJ = unit(sub(C, J));
    // the irregular part: a fork moved by up to Wiggle x a quarter of the gap
    const k = fork++;
    J = add(J, mul([rnd(k, 1, o.seed) - 0.5, rnd(k, 2, o.seed) - 0.5, rnd(k, 3, o.seed) - 0.5], 0.5 * o.wiggle * best));
    const r = rOf(W);
    // a branch runs on from its stem as one chain (joined exactly: a blend there made a knuckle)
    for (const L of [A, B]) curves.push({ a: L.q, ta: L.d, b: J, tb: dJ, ra: rOf(L.w), rb: r, i: 100 + k * 2 + (L === A ? 0 : 1), chain: L.chain ?? -2 - 2 * k - (L === A ? 0 : 1) });
    live = [...rest, { q: J, d: dJ, w: W }];
  }
  // each curve a cubic: out along its start direction, in along its end direction
  const c = 0.12 + 0.38 * o.curve;
  return curves.map(C => {
    const L = len(sub(C.b, C.a)), w = C.stem ? 0 : o.wiggle * 0.25 * L;
    const jig = s => [rnd(C.i, s, o.seed) - 0.5, rnd(C.i, s + 1, o.seed) - 0.5, rnd(C.i, s + 2, o.seed) - 0.5].map(v => v * 2 * w);
    const P1 = add(add(C.a, mul(C.ta, L * c)), jig(10)), P2 = add(sub(C.b, mul(C.tb, L * c)), jig(20));
    const n = Math.max(4, Math.min(64, Math.ceil(L / Math.max(0.3, Math.min(C.ra, C.rb)))));
    const pts = [];
    for (let s = 0; s <= n; s++) {
      const t = s / n, u = 1 - t;
      const q = [0, 1, 2].map(a => u * u * u * C.a[a] + 3 * u * u * t * P1[a] + 3 * u * t * t * P2[a] + t * t * t * C.b[a]);
      // radius: smooth from start to end (no step where a branch joins its fork); a trunk
      // swells to rm in its middle and back
      const e = t * t * (3 - 2 * t);
      let r = C.ra + (C.rb - C.ra) * e;
      if (C.rm) { const m = Math.sin(Math.PI * t); r = (1 - m) * r + m * C.rm; }
      pts.push([q[0], q[1], q[2], r]);
    }
    return { pts, chain: C.chain };
  });
}
