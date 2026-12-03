// The modelling core, in the worker. A part is a recipe; its mesh is rebuilt from it.
//
//   part = { id, name, kind, params, xform: {pos, rot, scale}, hole, ops: [{tool, params, sel}],
//            children: [part] (groups), blob: id (imported meshes) }
//
// kind: box | cylinder | cone | sphere | torus | wedge | tube | mesh | group.
// Shapes are built in the part's own frame, sitting on z = 0 and centred in x and y;
// xform places them. A group joins its solid children and cuts its hole children.
// Results are cached by recipe key, so moving one part never rebuilds another.
import Module from 'manifold-3d';
import { Matrix4, Euler, Quaternion, Vector3 } from 'three';
import { weld, report, volume, flipAll, repair, bounds, WELD, ToolError, smoothRegion } from './meshcheck.js';
import { solidify } from './solidify.js';
import { decimate } from './decimate.js';
import { textRings } from './text.js';

let M = null, starting = null;
export async function initKernel(wasmBinary) {
  // one engine per worker: two jobs arriving together must not each start their own
  starting ||= Module({ wasmBinary }).then(m => { m.setup(); M = m; });
  return starting;
}

/** What a tool step gets as ctx.kernel: the solid engine and the mesh converters (tests use it too). */
export const toolKernel = () => ({ M, toManifold, toTris });

// ---- recipe keys -------------------------------------------------------------------------
import { shapeKey, arrayPlaces } from './doc.js';
export { shapeKey };

const cache = new Map();   // key -> Manifold, oldest first
const CACHE_MAX = 400;
function remember(key, man) {
  cache.set(key, man);
  while (cache.size > CACHE_MAX) {
    const [k, m] = cache.entries().next().value;
    cache.delete(k);
    m.man?.delete();
  }
}

// ---- transforms -----------------------------------------------------------------------------
export function matrix(x) {
  const m = new Matrix4();
  const r = (x?.rot || [0, 0, 0]).map(d => (d * Math.PI) / 180);
  m.compose(new Vector3(...(x?.pos || [0, 0, 0])), new Quaternion().setFromEuler(new Euler(r[0], r[1], r[2], 'XYZ')),
    new Vector3(...(x?.scale || [1, 1, 1])));
  return m;
}
const isIdentity = x => !x || ((!x.pos || x.pos.every(v => v === 0)) && (!x.rot || x.rot.every(v => v === 0)) && (!x.scale || x.scale.every(v => v === 1)));
function place(man, xform) {
  if (isIdentity(xform)) return man;
  const e = matrix(xform).elements;
  return man.transform(Array.from(e));
}

// ---- shapes --------------------------------------------------------------------------------
import { SHAPES } from './shapes.js';
export { SHAPES };

// ISO 68-1 basic profile: H = 0.866025 P, the thread 5H/8 deep; crest flat P/8, root flat P/4,
// each flank 5P/16 along the axis. depth01(s): 0 at the crest, 1 at the root, for s in pitches
// with the crest centred on s = 0.
const THREAD_DEPTH = 5 / 8 * 0.8660254037844386;   // times the pitch
function depth01(s) {
  s -= Math.floor(s);
  if (s < 1 / 16 || s >= 15 / 16) return 0;
  if (s < 6 / 16) return (s - 1 / 16) / (5 / 16);
  if (s < 10 / 16) return 1;
  return (15 / 16 - s) / (5 / 16);
}
/** A single-start right-hand thread as a solid, z = 0 to h: the cross-section at z = 0 (round
 *  once = one pitch along the profile) extruded with one full turn per pitch. The section at
 *  height z is the one at 0 turned by +360 z / P (counterclockwise seen from above), so a point
 *  on the crest climbs P per turn counterclockwise: right-handed (tests/threads.mjs checks it).
 *  grow: added to every radius (negative for a bolt's clearance, positive for a hole's). */
function threadSolid(d, pitch, h, grow, sides) {
  const { Manifold, CrossSection } = M;
  const R = d / 2 + grow, depth = THREAD_DEPTH * pitch;
  if (!(R - depth > 0)) throw new ToolError('thread: the pitch is too coarse for that diameter.');
  const at = new Set();
  for (let i = 0; i < sides; i++) at.add(i / sides);
  for (const c of [1 / 16, 6 / 16, 10 / 16, 15 / 16]) at.add(c);   // the profile's corners, exactly
  const ring = [...at].sort((a, b) => a - b).map(s => {
    const r = R - depth * depth01(s), a = 2 * Math.PI * s;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const cs = new CrossSection([ring], 'Positive');
  const turns = h / pitch;
  // a copy of the section every 1/32 turn or finer: the chord between copies stays under 0.5 %
  // of the radius off the true helix
  const per = Math.max(16, Math.round(sides / 2));
  const m = Manifold.extrude(cs, h, Math.max(0, Math.ceil(turns * per) - 1), turns * 360);
  cs.delete();
  return m;
}
/** A solid of revolution round z from a profile of [r, z] points (r >= 0), n segments. */
function lathe(profile, n) {
  const { Manifold, CrossSection } = M;
  const cs = new CrossSection([profile], 'Positive');
  const m = Manifold.revolve(cs, n);
  cs.delete();
  return m;
}
/** Keep the part of m inside a round body of radius R from z0 to z1 with 45 deg chamfers c at
 *  the ends where asked (a bolt's tip, a thread's ends). m is freed. */
function chamferEnds(m, R, z0, z1, c, n, bottom = true, top = true) {
  const Rc = R / Math.cos(Math.PI / n) + 0.01;   // the facets' flats clear the crest
  const prof = [[0, z0], [bottom ? Rc - c : Rc, z0], ...(bottom ? [[Rc, z0 + c]] : []), ...(top ? [[Rc, z1 - c]] : []), [top ? Rc - c : Rc, z1], [0, z1]];
  const body = lathe(prof, n);
  const out = m.intersect(body);
  m.delete(); body.delete();
  return out;
}
/** A hex prism, flats s apart, z = 0 to h: corners on +X and -X, a flat facing +Y and -Y
 *  (the engine's circle starts at +X). */
function hexPrism(s, h) {
  return M.Manifold.cylinder(h, s / Math.sqrt(3), s / Math.sqrt(3), 6);
}

function primitive(kind, p) {
  const { Manifold, CrossSection } = M;
  const pos = v => { if (!(v > 0)) throw new ToolError(`${kind}: every size must be above zero.`); return v; };
  const sides = s => Math.max(3, Math.round(s || 64));
  switch (kind) {
    case 'box': {
      const x = pos(p.x), y = pos(p.y), z = pos(p.z);
      // a corner radius rounds every edge: the hull of eight balls, one in each corner (a radius
      // past half the smallest side is that half: the most a box can be rounded)
      const r = Math.min(p.r || 0, x / 2, y / 2, z / 2);
      if (!(r > 0)) return Manifold.cube([x, y, z], true).translate([0, 0, z / 2]);
      const n = Math.max(16, Math.min(96, Math.round(r * 12 / 4) * 4));
      const balls = [];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [0, 1]) {
        balls.push(Manifold.sphere(r, n).translate([sx * (x / 2 - r), sy * (y / 2 - r), sz ? z - r : r]));
      }
      const out = Manifold.hull(balls);
      for (const b of balls) b.delete();
      return out;
    }
    case 'thread': {
      // a threaded rod; for a hole (marked Hole and grouped into a part) the clearance is added
      const d = pos(p.d), P = pos(p.pitch), h = pos(p.h), n = sides(p.sides), fit = Math.max(0, p.fit || 0);
      const m = threadSolid(d, P, h, p.inside ? fit : -fit, n);
      if (p.inside) return m;
      const c = Math.min(THREAD_DEPTH * P, h / 3);
      return chamferEnds(m, d / 2 - fit, 0, h, c, n);
    }
    case 'bolt': {
      // hex head on the plate (prints head down), threaded shank above, its tip chamfered
      const d = pos(p.d), P = pos(p.pitch), L = pos(p.length), s = pos(p.s), k = pos(p.k), n = sides(p.sides), fit = Math.max(0, p.fit || 0);
      if (s <= d) throw new ToolError('bolt: the head must be wider across flats than the thread.');
      const head = hexPrism(s, k);
      const shank = chamferEnds(threadSolid(d, P, L, -fit, n).translate([0, 0, k]), d / 2 - fit, k, k + L, Math.min(THREAD_DEPTH * P, L / 3), n, false, true);
      const out = head.add(shank);
      head.delete(); shank.delete();
      return out;
    }
    case 'nut': {
      // a hex nut: the thread cut through with its clearance, a 45 deg lead-in on both faces
      const d = pos(p.d), P = pos(p.pitch), s = pos(p.s), h = pos(p.h), n = sides(p.sides), fit = Math.max(0, p.fit || 0);
      if (s <= d) throw new ToolError('nut: it must be wider across flats than the thread.');
      const R = d / 2 + fit, minor = R - THREAD_DEPTH * P;
      // the cutter runs one pitch past each face so the thread breaks out cleanly
      const cut = threadSolid(d, P, h + 2 * P, fit, n).translate([0, 0, -P]);
      const lead = Math.min(R - minor + 0.2, h / 3);
      const sink = lathe([[0, -0.01], [R + 0.2, -0.01], [R + 0.2 - lead, lead], [0, lead]], n);
      const sinkTop = sink.mirror([0, 0, 1]).translate([0, 0, h]);
      const hole = Manifold.union([cut, sink, sinkTop]);
      cut.delete(); sink.delete(); sinkTop.delete();
      const body = hexPrism(s, h);
      const out = body.subtract(hole);
      body.delete(); hole.delete();
      return out;
    }
    case 'cylinder': return Manifold.cylinder(pos(p.h), pos(p.d) / 2, p.d / 2, sides(p.sides));
    case 'cone': {
      if (!(p.d1 >= 0 && p.d2 >= 0) || p.d1 + p.d2 <= 0) throw new ToolError('cone: a diameter must be above zero.');
      // the library wants the wide end down; flip if the top is the wide end
      if (p.d1 >= p.d2) return Manifold.cylinder(pos(p.h), p.d1 / 2, p.d2 / 2, sides(p.sides));
      return Manifold.cylinder(pos(p.h), p.d2 / 2, p.d1 / 2, sides(p.sides)).mirror([0, 0, 1]).translate([0, 0, p.h]);
    }
    case 'sphere': return Manifold.sphere(pos(p.d) / 2, sides(p.sides)).translate([0, 0, p.d / 2]);
    case 'torus': {
      const R = (pos(p.d) - pos(p.tube)) / 2;
      if (R <= p.tube / 2) throw new ToolError('torus: the tube is too thick for that diameter.');
      return Manifold.revolve(CrossSection.circle(p.tube / 2, sides(p.tubeSides)).translate([R, 0]), sides(p.sides)).translate([0, 0, p.tube / 2]);
    }
    case 'wedge': {
      const x = pos(p.x) / 2, y = pos(p.y) / 2, z = pos(p.z);
      return Manifold.hull([[-x, -y, 0], [x, -y, 0], [-x, y, 0], [x, y, 0], [-x, -y, z], [-x, y, z]]);
    }
    case 'fillet': {
      // fills an inside corner: an r x r square with a quarter circle scooped from it,
      // curve facing +X/+Z, run along Y; centred in X and Y like every other shape
      const r = pos(p.r), L = pos(p.length);
      const sq = CrossSection.square([r, r]);
      const disk = CrossSection.circle(r, sides(p.sides)).translate([r, r]);
      const prof = sq.subtract(disk);
      sq.delete(); disk.delete();
      const solid = Manifold.extrude(prof, L).rotate([90, 0, 0]).translate([-r / 2, L / 2, 0]);
      prof.delete();
      return solid;
    }
    case 'path': {
      // a drawn line: each stretch a stadium (two circles of the line's width and the hull round
      // them), all joined, so bends and ends are round; a closed loop's inside filled when asked;
      // pushed up h. Points are [x, y] in the part's own plane.
      const pts = p.pts || [];
      if (pts.length < 2) throw new ToolError('path: it needs two points or more.');
      const r = pos(p.width) / 2, n = sides(p.sides);
      const pieces = [];
      const runs = p.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < runs; i++) {
        const a = CrossSection.circle(r, n).translate(pts[i]), b = CrossSection.circle(r, n).translate(pts[(i + 1) % pts.length]);
        pieces.push(CrossSection.hull([a, b]));
        a.delete(); b.delete();
      }
      if (p.closed && p.fill === 'fill' && pts.length >= 3) pieces.push(new CrossSection([pts], 'NonZero'));
      const cs = CrossSection.union(pieces);
      for (const x of pieces) x.delete();
      const m = Manifold.extrude(cs, pos(p.h));
      cs.delete();
      return m;
    }
    case 'text': {
      // the app's own letters, flat on z = 0, pushed up h
      pos(p.size); pos(p.width); pos(p.sx ?? 100); pos(p.sy ?? 100);
      const { rings } = textRings(p);
      if (!rings.length) throw new ToolError('text: type at least one letter.');
      const cs = new CrossSection(rings, 'Positive');
      let m = Manifold.extrude(cs, pos(p.h));
      cs.delete();
      // slant: undersides at 45 deg for printing on a wall. u = which way is down, across the
      // letters' plane. Raised: a point z out stays only where the letter is z further down too.
      // Cut in: a point d deep stays only where the letter is d further up (the cut's ceiling).
      // Checked half way and all the way, so a gap in between (a counter) is not bridged.
      const u = p.slant?.u;
      if (u && Math.hypot(u[0], u[1]) > 1e-3) {
        const base = m;
        for (const f of [0.5, 1]) {
          const a = -f * u[0], b = -f * u[1];
          // raised: p = q - f z u; cut in (d = h - z): p = q + f (h - z) u
          const sh = [1, 0, 0, 0, 0, 1, 0, 0, a, b, 1, 0, p.slant.deboss ? -a * p.h : 0, p.slant.deboss ? -b * p.h : 0, 0, 1];   // 4x4, by columns
          const s = base.transform(sh), next = m.intersect(s);
          s.delete();
          if (m !== base) m.delete();
          m = next;
        }
        base.delete();
      }
      return m;
    }
    case 'tube': {
      if (!(p.wall > 0) || p.wall * 2 >= p.d) throw new ToolError('tube: the wall must be above zero and under half the diameter.');
      const outer = Manifold.cylinder(pos(p.h), p.d / 2, p.d / 2, sides(p.sides));
      const inner = Manifold.cylinder(p.h + 2, p.d / 2 - p.wall, p.d / 2 - p.wall, sides(p.sides)).translate([0, 0, -1]);
      const r = outer.subtract(inner);
      outer.delete(); inner.delete();
      return r;
    }
  }
  throw new ToolError(`No shape called ${kind}.`);
}

// ---- mesh conversion -------------------------------------------------------------------------
// Where surfaces cross, a boolean can leave points a hair apart. Every file reader and our
// own check weld points closer than WELD, which would fold those slivers into bad edges,
// so collapse them in the library first, where the result stays a valid solid.
const TIDY = 2e-4;   // mm, above the 1e-4 weld
const BRIDGE = 0.1;  // mm, half-width of the bridge laid along an edge where two pieces only touch
function tidy(man) {
  return man.simplify(TIDY);
}

export function toManifold(tris) {
  const { pos, idx } = weld(tris);
  const mesh = new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(pos), triVerts: Uint32Array.from(idx) });
  mesh.merge();
  try {
    return M.Manifold.ofMesh(mesh);
  } catch {
    throw new ToolError('An imported mesh is not a closed solid, so it cannot be joined, cut or given a step. It can still be moved and viewed.');
  }
}

/** Join closed shells into one solid. Shells that will not close are left out; says how many. */
export function unionShells(list) {
  const mans = [];
  let dropped = 0;
  for (const t of list) {
    try { mans.push(toManifold(t)); } catch { dropped++; }
  }
  if (!mans.length) return null;
  let man = mans.length === 1 ? mans[0] : M.Manifold.union(mans);
  let tris = toTris(man), bridged = 0;
  const rep = report(tris);
  if (!rep.watertight && rep.overEdges.length) {
    // shells that only touch along an edge: the same thin bridge the export offers
    const r = BRIDGE, around = (x, y, z) => [[x - r, y, z], [x + r, y, z], [x, y - r, z], [x, y + r, z], [x, y, z - r], [x, y, z + r]];
    const bridges = rep.overEdges.map(e => M.Manifold.hull([...around(e[0], e[1], e[2]), ...around(e[3], e[4], e[5])]));
    const fused = M.Manifold.union([man, ...bridges]);
    tris = toTris(fused);
    bridged = bridges.length;
    for (const b of bridges) b.delete();
    fused.delete();
  }
  for (const x of mans) if (x !== man) x.delete();
  man.delete();
  return { tris, dropped, bridged };
}

/**
 * A solid as triangles for a file, kept closed through the reader's weld. The engine keeps a
 * point on each side where two pieces only touch, both at one position, and leaves slivers a
 * hair apart where surfaces cross; a file keeps positions only, so a reader welds both into
 * pinched edges. Slivers are collapsed first (tidy), then every pair of points the 1e-4 weld
 * would make one is moved apart by APART, each away from the other's ring of faces. On the Golf
 * RC body: 993 pinched edges at a 1e-4 weld before, none after, at every weld down to 1e-9.
 */
const APART = 0.005;   // mm
export function toTrisApart(man) {
  const mesh = tidy(man).getMesh(), np = mesh.numProp, T = mesh.triVerts;
  const P = Float64Array.from(mesh.vertProperties), nv = P.length / np, C = 2 * TIDY;
  for (const sh of [0, 0.5, 0.25]) {   // passes on shifted cells catch pairs the first cells split
    const cells = new Map();
    for (let i = 0; i < nv; i++) {
      const k = `${Math.round(P[i * np] / C + sh)},${Math.round(P[i * np + 1] / C + sh)},${Math.round(P[i * np + 2] / C + sh)}`;
      const g = cells.get(k);
      if (g) g.push(i); else cells.set(k, [i]);
    }
    const twin = new Uint8Array(nv);
    for (const g of cells.values()) if (g.length > 1) for (const i of g) twin[i] = 1;
    const ring = new Float64Array(nv * 3), cnt = new Uint32Array(nv);
    for (let t = 0; t < T.length; t += 3) for (let c = 0; c < 3; c++) {
      const v = T[t + c];
      if (!twin[v]) continue;
      for (const o of [T[t + (c + 1) % 3], T[t + (c + 2) % 3]]) { for (let q = 0; q < 3; q++) ring[v * 3 + q] += P[o * np + q]; cnt[v]++; }
    }
    const moves = [];
    for (const g of cells.values()) {
      if (g.length < 2) continue;
      const mid = [0, 0, 0];
      let k = 0;
      for (const v of g) if (cnt[v]) { for (let q = 0; q < 3; q++) mid[q] += ring[v * 3 + q] / cnt[v]; k++; }
      if (!k) continue;
      for (const v of g) {
        if (!cnt[v]) continue;
        const d = [0, 1, 2].map(q => ring[v * 3 + q] / cnt[v] - mid[q] / k), l = Math.hypot(...d);
        if (l > 0) moves.push(v, ...d.map(x => (x / l) * APART / 2));
      }
    }
    for (let i = 0; i < moves.length; i += 4) for (let q = 0; q < 3; q++) P[moves[i] * np + q] += moves[i + 1 + q];
  }
  const out = new Float32Array(T.length * 3);
  for (let i = 0; i < T.length; i++) for (let q = 0; q < 3; q++) out[i * 3 + q] = P[T[i] * np + q];
  return out;
}

/**
 * A skin kept as drawn, given a thickness: each patch (faces joined across edges two faces
 * share) becomes a slab, its own triangles on top, the same pushed in by T along the point
 * normals underneath, walls round its open edges. The skin must face out. Returns the slabs
 * joined, and how many patches would not close (a patch that turns on itself).
 */
export function skinSlabs(tris, T) {
  const { pos, idx, nv } = weld(tris);
  const nf = idx.length / 3;
  const em = new Map();
  for (let i = 0; i < idx.length; i++) {
    const a = idx[i], b = idx[i - i % 3 + (i % 3 + 1) % 3], k = a < b ? a * nv + b : b * nv + a;
    const l = em.get(k); if (l) l.push(i); else em.set(k, [i]);
  }
  const par = new Int32Array(nf).map((_, i) => i);
  const find = x => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
  for (const l of em.values()) if (l.length === 2) { const a = find((l[0] / 3) | 0), b = find((l[1] / 3) | 0); if (a !== b) par[a] = b; }
  const groups = new Map();
  for (let f = 0; f < nf; f++) { const r = find(f); const g = groups.get(r); if (g) g.push(f); else groups.set(r, [f]); }
  const slabs = [];
  let failed = 0;
  for (const fs of groups.values()) {
    const map = new Map(), V = [], F = [];
    const vid = v => { let i = map.get(v); if (i === undefined) { i = V.length / 3; map.set(v, i); V.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); } return i; };
    for (const f of fs) F.push(vid(idx[f * 3]), vid(idx[f * 3 + 1]), vid(idx[f * 3 + 2]));
    const m = V.length / 3, N = new Float64Array(m * 3);
    // angle-weighted point normals: a fan of thin triangles does not outvote one wide one
    for (let t = 0; t < F.length; t += 3) for (let c = 0; c < 3; c++) {
      const a = F[t + c] * 3, b = F[t + (c + 1) % 3] * 3, d = F[t + (c + 2) % 3] * 3;
      const u = [V[b] - V[a], V[b + 1] - V[a + 1], V[b + 2] - V[a + 2]], w = [V[d] - V[a], V[d + 1] - V[a + 1], V[d + 2] - V[a + 2]];
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], ln = Math.hypot(...n);
      if (!(ln > 0)) continue;
      const ang = Math.acos(Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w)))));
      for (let q = 0; q < 3; q++) N[a + q] += (n[q] / ln) * ang;
    }
    const all = V.slice();
    for (let i = 0; i < m; i++) {
      const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
      for (let q = 0; q < 3; q++) all.push(V[i * 3 + q] - (N[i * 3 + q] / l) * T);
    }
    const tri = F.slice();
    for (let t = 0; t < F.length; t += 3) tri.push(F[t] + m, F[t + 2] + m, F[t + 1] + m);
    const uses = new Map();
    for (let t = 0; t < F.length; t += 3) for (let c = 0; c < 3; c++) {
      const a = F[t + c], b = F[t + (c + 1) % 3], k = a < b ? a * m + b : b * m + a;
      uses.set(k, (uses.get(k) || 0) + 1);
    }
    for (let t = 0; t < F.length; t += 3) for (let c = 0; c < 3; c++) {
      const a = F[t + c], b = F[t + (c + 1) % 3], k = a < b ? a * m + b : b * m + a;
      if (uses.get(k) === 1) tri.push(b, a, a + m, b, a + m, b + m);
    }
    try {
      slabs.push(M.Manifold.ofMesh(new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(all), triVerts: Uint32Array.from(tri) })));
    } catch { failed++; }
  }
  const man = slabs.length ? M.Manifold.union(slabs) : null;
  for (const s of slabs) s.delete();
  return { man, patches: groups.size, failed };
}

export function toTris(man) {
  const mesh = man.getMesh();
  const t = mesh.triVerts, v = mesh.vertProperties, n = mesh.numProp;
  const out = new Float32Array(t.length * 3);
  for (let i = 0; i < t.length; i++) {
    const k = t[i] * n;
    out[i * 3] = v[k]; out[i * 3 + 1] = v[k + 1]; out[i * 3 + 2] = v[k + 2];
  }
  return out;
}

// ---- building ----------------------------------------------------------------------------------
// A part's shape is { man, soup }: man a closed Manifold (or null), soup the triangles of
// anything that is not a closed solid (or null), both in the part's own frame. STLs are
// often not closed and some never will be; such a part still shows, moves, groups and
// exports as it is. A step that needs a solid (cutting, intersecting, hollowing, edge
// shaping) closes it for that step and says how.

/**
 * The part's shape in its own frame, owned by the cache (do not delete it).
 * ctx: { blobs: Map(id -> Float32Array), tools: {id: {run}}, progress, notes }
 */
export async function local(part, ctx) {
  const key = shapeKey(part);
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
  const note = t => ctx.notes?.push(t);
  let shape, skip = 0;
  if (part.kind === 'group' && part.mode === 'fit') {
    shape = await fitShape(part, ctx);
  } else if (part.kind === 'group') {
    const solids = [], holes = [], owned = [], soups = [];
    let soupHole = false;
    // a plain join (no holes, not intersect or hull): an open mesh's closed pieces join the
    // solid too, so where it rests on or runs into another part no face is left doubled or
    // inside (an open mesh beside a box on the plate left the box's floor as a skin under it)
    const join = !part.mode && !part.children.some(c => c.hole);
    const many = part.children.length > 1;
    for (const c of part.children) {
      const base = await local(c, ctx);
      const sp = join && many && base.soup ? openPieces(shapeKey(c), base.soup) : { man: null, soup: base.soup };
      for (const b of [base.man, sp.man]) if (b) {
        const m = place(b, c.xform);
        if (m !== b) owned.push(m);   // a placed copy is ours to free; the cached base is not
        (c.hole ? holes : solids).push(m);
      }
      if (sp.soup) {
        soups.push({ tris: placeSoup(sp.soup, c.xform), hole: !!c.hole, name: c.name });
        if (c.hole) soupHole = true;
        if (join && many) note(`${c.name || 'A part'} is not fully closed: its open pieces are kept as they are, not joined to the rest. Repair in its options closes them.`);
      }
    }
    const cutting = holes.length || soupHole || part.mode === 'intersect' || part.mode === 'hull';
    if (cutting && soups.length) {
      // cutting needs solids: close each open piece for this group
      for (const s of soups) {
        const m = closeSoup(s.tris, s.name, ctx);
        owned.push(m);
        (s.hole ? holes : solids).push(m);
      }
      soups.length = 0;
    }
    let man = null;
    if (!solids.length && holes.length) man = M.Manifold.union(holes);   // a group of holes is one hole
    else if (solids.length) {
      // hull: the tightest convex solid round them all (a hull of holes is still cut out after)
      const s = part.mode === 'intersect' ? M.Manifold.intersection(solids) : part.mode === 'hull' ? M.Manifold.hull(solids) : M.Manifold.union(solids);
      if (holes.length) { const h = M.Manifold.union(holes); man = s.subtract(h); s.delete(); h.delete(); } else man = s;
    }
    for (const m of owned) m.delete();
    if (man) { const t = tidy(man); if (t !== man) { man.delete(); man = t; } }
    shape = { man, soup: soups.length ? concat(soups.map(s => s.tris)) : null };
  } else if (part.kind === 'array') {
    // copies of one part: children[0] where it sits in the array's frame, then each copy moved
    // by arrayPlaces (a line, a grid or a ring), all joined
    const c = part.children?.[0];
    if (!c) throw new ToolError('An array needs a part to copy.');
    const base = await local(c, ctx);
    const places = arrayPlaces(part.params);
    const mans = [], soups = [];
    for (const m4 of places) {
      const full = m4.clone().multiply(matrix(c.xform)), arr = Array.from(full.elements);
      if (base.man) mans.push(base.man.transform(arr));
      if (base.soup) soups.push(placeMatrix(base.soup, full));
    }
    let man = null;
    if (mans.length) { const u = M.Manifold.union(mans); for (const m of mans) m.delete(); man = tidy(u); if (man !== u) u.delete(); }
    shape = { man, soup: soups.length ? concat(soups) : null };
  } else if (part.kind === 'mesh') {
    let tris = ctx.blobs.get(part.blob);
    if (!tris) throw new ToolError(`The mesh for ${part.name || 'a part'} is missing from the project.`);
    // a first step that works on the file as read (repair) gets the raw triangles
    const first = part.ops?.[0] && ctx.tools[part.ops[0].tool];
    if (first?.raw) {
      const out = await first.run(tris, part.ops[0].params, { selection: [], progress: ctx.progress || (() => {}), kernel: toolKernel() });
      if (out.notes) for (const t of out.notes) note(t);
      tris = out.tris || out;
      skip = 1;
    }
    shape = asShape(tris);
  } else if (part.kind === 'connect') {
    // built by its plugin (src/tools/connect) from the faces it was made between
    if (!ctx.tools?.connect?.build) throw new ToolError('The Connect tool is missing from this build.');
    shape = asShape(ctx.tools.connect.build(part.params));
  } else shape = { man: primitive(part.kind, part.params), soup: null };
  // steps work on the part at its real size: scale it, run the steps, then take the scale back
  // off, since the part's xform puts it on again (a 10 mm fillet on a part stretched 3x stays
  // 10 mm). Mirroring stays in the xform. Picks are stored unscaled and scaled here to match.
  const ops = (part.ops || []).slice(skip);
  const k = ops.length ? (part.xform?.scale || [1, 1, 1]).map(Math.abs) : [1, 1, 1];
  const scaled = k.some(v => v !== 1);
  if (scaled) shape = scaleShape(shape, k);
  for (const op0 of ops) {
    const op = scaled ? { ...op0, sel: scaleSel(op0.sel, k) } : op0;
    const tool = ctx.tools[op.tool];
    if (!tool) throw new ToolError(`No tool called ${op.tool}.`);
    let tris;
    if (shape.soup && !tool.openOk) {
      // this step needs a solid
      const m = closeSoup(shapeTris(shape), part.name, ctx);
      freeShape(shape);
      shape = { man: m, soup: null };
    }
    tris = shapeTris(shape);
    // picked edges travel as plan segments; several picked faces as a list, each found again here
    // (a face's kind, where the tool has kinds, rides on its triangle list as .tag)
    const sel = op.sel?.segs ? op.sel : op.sel?.faces ? op.sel.faces.map(s => Object.assign(resolveFace(tris, s), s.tag ? { tag: s.tag } : {})) : resolveFace(tris, op.sel);
    const out = await tool.run(tris, op.params, { selection: sel, progress: ctx.progress || (() => {}), kernel: toolKernel() });
    if (out.notes) for (const t of out.notes) note(t);
    freeShape(shape);
    shape = asShape(out.tris || out);
  }
  if (scaled) shape = scaleShape(shape, k.map(v => 1 / v));
  remember(key, shape);
  return shape;
}

/** The triangles of a face region (indices into tris) as a list of their own. */
function pickTris(tris, faces) {
  const out = new Float32Array(faces.length * 9);
  faces.forEach((f, i) => out.set(tris.subarray(f * 9, f * 9 + 9), i * 9));
  return out;
}

/** A fit group: children[0] is the part being fitted into, the rest are cut back to the faces
 *  picked on it (params.inside, kept in its own frame so resizing it keeps them) and welded to
 *  it. The cut is the Fit tool's; this only builds the pieces and places them in one frame. */
async function fitShape(part, ctx) {
  if (!ctx.tools?.fit?.fit) throw new ToolError('The Fit tool is missing from this build.');
  const kids = part.children || [];
  if (kids.length < 2) throw new ToolError('Fit needs the part being fitted into and at least one part to fit.');
  const [host, ...rest] = kids;
  const owned = [];
  const solid = async c => {
    const base = await local(c, ctx);
    if (base.man) return base.man;
    if (base.soup) { const m = closeSoup(base.soup, c.name, ctx); owned.push(m); return m; }
    return null;
  };
  const hman = await solid(host);
  if (!hman) throw new ToolError(`${host.name || 'The part being fitted into'} has nothing solid to fit into.`);
  // the picked faces found again on the host's own mesh, then moved into the group's frame
  const htris = toTris(hman);
  const regions = (part.params?.inside || []).map(s => {
    let faces;
    try { faces = resolveFace(htris, s); }
    catch { throw new ToolError(`Fit: the surface picked on ${host.name || 'the other part'} is gone. Ungroup it (Ctrl+Shift+G) and fit again.`); }
    return placeSoup(pickTris(htris, faces), host.xform);
  });
  const H = place(hman, host.xform);
  if (H !== hman) owned.push(H);
  const inserts = [];
  for (const c of rest) {
    const m = await solid(c);
    if (!m) continue;
    const pm = place(m, c.xform);
    if (pm !== m) owned.push(pm);
    inserts.push({ man: pm, name: c.name || 'a part', hole: !!c.hole });
  }
  const out = ctx.tools.fit.fit({ M, toTris }, { man: H, name: host.name || 'the other part' }, inserts, regions,
    { contact: part.params?.contact ?? 0 });
  for (const t of out.notes) ctx.notes?.push(t);
  const done = tidy(out.man);
  if (done !== out.man) out.man.delete();
  for (const m of owned) m.delete();
  return { man: done, soup: null };
}

/** Put a shape the page already holds back in the cache (a fresh modeller after a restart). */
export function seed(key, tris) {
  if (!cache.has(key)) remember(key, asShape(tris));
}

/** Triangles to a shape: a closed solid when they make one, else kept as they are. */
function asShape(tris) {
  if (report(tris).watertight) {
    try { return { man: toManifold(tris), soup: null }; } catch { /* fall through: keep as is */ }
  }
  return { man: null, soup: tris };
}
/** An open part's triangles for a join: the pieces that close on their own as one solid, the
 *  rest exactly as they were. Nothing is dropped, moved or rebuilt. Kept in the cache beside
 *  the part, so moving another part of the group does not split it again. */
function openPieces(key, tris) {
  const k = key + '#pieces';
  const hit = cache.get(k);
  if (hit) { cache.delete(k); cache.set(k, hit); return hit; }
  const { closed, open } = closedPieces(tris);
  let man = null;
  if (closed.length) {
    // one solid, so an inward piece (a cavity) stays a cavity
    try { man = toManifold(closed.length === 1 ? closed[0].tris : concat(closed.map(p => p.tris))); } catch {
      // closed pieces that touch along an edge: join the outward ones, cut the inward ones
      const out = [], cav = [];
      for (const p of closed) {
        const t = p.vol < 0 ? p.tris.slice() : p.tris;
        if (p.vol < 0) flipAll(t);
        try { (p.vol < 0 ? cav : out).push(toManifold(t)); } catch { open.push(p.tris); }
      }
      if (out.length) {
        const u = M.Manifold.union(out);
        if (cav.length) { const c = M.Manifold.union(cav); man = u.subtract(c); u.delete(); c.delete(); } else man = u;
      } else { open.length = 0; open.push(tris); }   // nothing joins: all of it stays as it was
      for (const m of [...out, ...cav]) m.delete();
    }
    // the solid must hold what its pieces hold (the engine dropped nothing); else keep it all as it was
    const want = closed.reduce((s, p) => s + p.vol, 0);
    if (man && !(man.volume() > 0 && Math.abs(man.volume() - want) <= 1e-4 * Math.abs(want) + 1e-6)) {
      man.delete(); man = null; open.length = 0; open.push(tris);
    }
  }
  const shape = { man, soup: open.length ? concat(open) : null };
  remember(k, shape);
  return shape;
}

/**
 * Split triangles into pieces joined across edges exactly two faces share, and say which
 * pieces are closed: every edge of the piece has one other face of the same piece on it,
 * running the other way, and the piece holds volume. A stray face hung on an edge of a closed
 * body (three faces on that edge) is its own open piece and leaves the body closed. Returns
 * closed: [{tris, vol}] and open: [tris], the faces as they came, none left out.
 */
function closedPieces(tris) {
  const { idx, nv } = weld(tris);
  const nf = idx.length / 3;
  // the faces round each point
  const start = new Int32Array(nv + 1);
  for (let i = 0; i < idx.length; i++) start[idx[i] + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nv), list = new Int32Array(idx.length);
  for (let i = 0; i < idx.length; i++) list[fill[idx[i]]++] = (i / 3) | 0;
  const flat = new Uint8Array(nf);   // two corners welded into one: no edge to close on
  for (let f = 0; f < nf; f++) { const a = idx[f * 3], b = idx[f * 3 + 1], c = idx[f * 3 + 2]; if (a === b || b === c || a === c) flat[f] = 1; }
  // g runs the edge b -> a (the other way to a -> b): 1; a -> b: -1; does not hold it: 0
  const runs = (g, a, b) => {
    for (let c = 0; c < 3; c++) if (idx[g * 3 + c] === b) { const n = idx[g * 3 + (c + 1) % 3], p = idx[g * 3 + (c + 2) % 3]; return n === a ? 1 : p === a ? -1 : 0; }
    return 0;
  };
  const par = new Int32Array(nf);
  for (let f = 0; f < nf; f++) par[f] = f;
  const find = x => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
  for (let f = 0; f < nf; f++) {
    if (flat[f]) continue;
    for (let c = 0; c < 3; c++) {
      const a = idx[f * 3 + c], b = idx[f * 3 + (c + 1) % 3];
      let n = 0, o = -1;
      for (let j = start[a]; j < start[a + 1]; j++) { const g = list[j]; if (g !== f && !flat[g] && runs(g, a, b)) { n++; o = g; } }
      if (n === 1) { const x = find(f), y = find(o); if (x !== y) par[x] = y; }
    }
  }
  const bad = new Uint8Array(nf), vol = new Float64Array(nf);
  for (let f = 0; f < nf; f++) {
    const r = find(f);
    if (flat[f]) { bad[r] = 1; continue; }
    for (let c = 0; c < 3; c++) {
      const a = idx[f * 3 + c], b = idx[f * 3 + (c + 1) % 3];
      let n = 0, ok = true;
      for (let j = start[a]; j < start[a + 1]; j++) {
        const g = list[j];
        if (g === f || flat[g] || find(g) !== r) continue;
        const d = runs(g, a, b);
        if (d) { n++; if (d < 0) ok = false; }
      }
      if (n !== 1 || !ok) { bad[r] = 1; break; }
    }
    const i = f * 9;
    vol[r] += (tris[i] * (tris[i + 4] * tris[i + 8] - tris[i + 5] * tris[i + 7]) - tris[i + 1] * (tris[i + 3] * tris[i + 8] - tris[i + 5] * tris[i + 6]) + tris[i + 2] * (tris[i + 3] * tris[i + 7] - tris[i + 4] * tris[i + 6])) / 6;
  }
  const faces = new Map(), loose = [];
  for (let f = 0; f < nf; f++) {
    const r = find(f);
    if (bad[r] || !(Math.abs(vol[r]) > 1e-9)) { loose.push(f); continue; }
    const l = faces.get(r); if (l) l.push(f); else faces.set(r, [f]);
  }
  const pick = fs => { const out = new Float32Array(fs.length * 9); fs.forEach((f, j) => out.set(tris.subarray(f * 9, f * 9 + 9), j * 9)); return out; };
  return { closed: [...faces].map(([r, fs]) => ({ tris: pick(fs), vol: vol[r] })), open: loose.length ? [pick(loose)] : [] };
}
function shapeTris(shape) {
  const parts = [];
  if (shape.man) parts.push(toTris(shape.man));
  if (shape.soup) parts.push(shape.soup);
  return parts.length === 1 ? parts[0] : concat(parts);
}
function freeShape(shape) { shape.man?.delete(); }
/** A shape this function owns, scaled per axis (k all positive); the old one is freed. */
function scaleShape(shape, k) {
  const x = { scale: k }, out = { man: shape.man ? place(shape.man, x) : null, soup: shape.soup ? placeSoup(shape.soup, x) : null };
  if (out.man !== shape.man) freeShape(shape);
  return out;
}
/** A stored pick in the unscaled frame to the frame scaled by k: points and plan segments
 *  stretch, a face's normal turns the other way (n / k), and its plane follows. */
function scaleSel(sel, k) {
  if (!sel) return sel;
  if (sel.segs) return { ...sel, segs: sel.segs.map(([x1, y1, x2, y2]) => [x1 * k[0], y1 * k[1], x2 * k[0], y2 * k[1]]) };
  const face = s => {
    const p = s.point.map((v, i) => v * k[i]), n = s.normal.map((v, i) => v / k[i]), l = Math.hypot(...n);
    const nn = n.map(v => v / l);
    return { ...s, normal: nn, point: p, d: nn[0] * p[0] + nn[1] * p[1] + nn[2] * p[2] };
  };
  return sel.faces ? { ...sel, faces: sel.faces.map(face) } : face(sel);
}

/** Close an open surface for a step that needs a solid: repair first, and if that cannot,
 *  rebuild it on a grid fine enough for its size. */
function closeSoup(tris, name, ctx) {
  const r = repair(tris, WELD, { gap: 0.01 });
  if (r.fixes.after.watertight) {
    try { const m = toManifold(r.tris); ctx.notes?.push(`${name || 'A part'} was not closed: repaired for this step.`); return m; } catch { /* rebuild */ }
  }
  const b = bounds(tris);
  const size = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
  const h = Math.min(1, Math.max(0.1, Math.round(size / 300 * 20) / 20));
  const solid = decimate(solidify(tris, h).tris, { target: 0, tol: 0.01 }).tris;
  ctx.notes?.push(`${name || 'A part'} was not closed: rebuilt as a solid on a ${h} mm grid for this step. Repair with Make solid sets the grid.`);
  return toManifold(solid);
}

/** Soup in a part's own frame to its parent's frame; a mirror turns faces back out. */
function placeSoup(tris, xform) {
  if (isIdentity(xform)) return tris;
  return placeMatrix(tris, matrix(xform));
}
/** Soup moved by a matrix, as a new array; a mirror turns faces back out. */
function placeMatrix(tris, m4) {
  const t = tris.slice(), e = m4.elements;
  for (let i = 0; i < t.length; i += 3) {
    const x = t[i], y = t[i + 1], z = t[i + 2];
    t[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    t[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    t[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  if (m4.determinant() < 0) flipAll(t);
  return t;
}

/** A stored face pick ({normal, d, point}) back to triangle indices on this mesh: the flat
 *  region round the triangle nearest the point. Survives size changes that keep the face. */
export function resolveFace(tris, sel) {
  if (!sel) return [];
  const { d, point } = sel;
  // the stored normal may have been rounded on its way through a file, and a normal a hair
  // short of unit length matches nothing: make it a unit vector again before comparing
  const ln = Math.hypot(...sel.normal) || 1;
  const n = ln === 1 ? sel.normal : sel.normal.map(v => v / ln);
  const n3 = tris.length / 9;
  const on = new Uint8Array(n3);
  let seed = -1, best = Infinity;
  for (let f = 0; f < n3; f++) {
    const i = f * 9;
    const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
    const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
    let cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const l = Math.hypot(cx, cy, cz) || 1;
    cx /= l; cy /= l; cz /= l;
    if (cx * n[0] + cy * n[1] + cz * n[2] < 1 - 1e-6) continue;
    let ok = true;
    for (let k = 0; k < 9; k += 3) if (Math.abs(tris[i + k] * n[0] + tris[i + k + 1] * n[1] + tris[i + k + 2] * n[2] - d) > 1e-3) ok = false;
    if (!ok) continue;
    on[f] = 1;
    const mx = (tris[i] + tris[i + 3] + tris[i + 6]) / 3 - point[0], my = (tris[i + 1] + tris[i + 4] + tris[i + 7]) / 3 - point[1], mz = (tris[i + 2] + tris[i + 5] + tris[i + 8]) / 3 - point[2];
    const dd = mx * mx + my * my + mz * mz;
    if (dd < best) { best = dd; seed = f; }
  }
  if (seed < 0) throw new ToolError('The face a step was picked on is gone. Edit that step and pick the face again.');
  const { idx } = weld(tris);
  // a smooth pick (round walls): the clicked facet is the seed, the flood follows the curve
  if (sel.smooth) return smoothRegion(tris, seed, idx);
  // flood over shared vertices among the coplanar triangles
  const byVert = new Map();
  for (let f = 0; f < n3; f++) if (on[f]) for (let k = 0; k < 3; k++) { const v = idx[f * 3 + k]; (byVert.get(v) || byVert.set(v, []).get(v)).push(f); }
  const seen = new Set([seed]), stack = [seed], out = [];
  while (stack.length) {
    const f = stack.pop();
    out.push(f);
    for (let k = 0; k < 3; k++) for (const g of byVert.get(idx[f * 3 + k]) || []) if (!seen.has(g)) { seen.add(g); stack.push(g); }
  }
  return out;
}

/** Display mesh for a part, in its own frame. open: some of it is not a closed solid. */
export async function partMesh(part, ctx) {
  const shape = await local(part, ctx);
  const tris = shapeTris(shape);
  const vol = (shape.man ? shape.man.volume() : 0) + (shape.soup ? Math.abs(volume(shape.soup)) : 0);
  return { key: shapeKey(part), tris: tris === shape.soup ? tris.slice() : tris, volume: vol, open: !!shape.soup };
}

/** Every top-level visible solid joined into one, in world space. Loose holes (not in a
 *  group) cut nothing, as on the plate. Open surfaces are written as they are beside the
 *  joined solid; opts.open says how many parts had one. With opts.bridge, pieces that only
 *  touch along an edge (a wall of zero thickness) get a thin bridge along that edge so the
 *  result is one closed solid; opts.bridged says how many edges. The parts are not changed. */
export async function flatten(parts, ctx, opts = {}) {
  const placed = [], owned = [], loose = [];
  for (const p of parts) {
    if (p.hole || p.hidden) continue;
    const base = await local(p, ctx);
    if (base.man) {
      const m = place(base.man, p.xform);
      if (m !== base.man) owned.push(m);
      placed.push(m);
    }
    if (base.soup) loose.push(placeSoup(base.soup, p.xform));
  }
  opts.open = loose.length;
  if (!placed.length) {
    if (!loose.length) throw new ToolError('Nothing solid to save.');
    return concat(loose);
  }
  const joined = M.Manifold.union(placed);
  const all = tidy(joined);
  let tris = toTris(all);
  if (opts.bridge) {
    const rep = report(tris);
    if (!rep.watertight && rep.overEdges.length && !rep.openEdges) {
      const r = BRIDGE, around = (x, y, z) => [[x - r, y, z], [x + r, y, z], [x, y - r, z], [x, y + r, z], [x, y, z - r], [x, y, z + r]];
      const bridges = rep.overEdges.map(e => M.Manifold.hull([...around(e[0], e[1], e[2]), ...around(e[3], e[4], e[5])]));
      const fused = M.Manifold.union([all, ...bridges]);
      const done = tidy(fused);
      tris = toTris(done);
      opts.bridged = rep.overEdges.length;
      for (const m of [...bridges, fused]) m.delete();
      if (done !== fused) done.delete();
    }
  }
  all.delete();
  if (joined !== all) joined.delete();
  for (const m of owned) m.delete();
  return loose.length ? concat([tris, ...loose]) : tris;
}

/** Split a part at a plane across one axis (0 x, 1 y, 2 z) at `at` mm, in world space. Both
 *  halves come back closed (the cut face is filled), as world triangles; a half the plane
 *  misses is null. An open mesh is closed first, as for any step that needs a solid. */
export async function splitPart(part, ctx, axis, at) {
  const base = await local(part, ctx);
  let man = base.man, owned = null;
  if (!man && base.soup) man = owned = closeSoup(base.soup, part.name, ctx);
  if (!man) throw new ToolError(`${part.name || 'The part'} has nothing to cut.`);
  const placed = place(man, part.xform);
  const n = [0, 0, 0]; n[axis] = 1;
  const [above, below] = placed.splitByPlane(n, at);
  const out = { a: below.isEmpty() ? null : toTris(below), b: above.isEmpty() ? null : toTris(above) };
  above.delete(); below.delete();
  if (placed !== man) placed.delete();
  owned?.delete();
  return out;
}

/** Flat outlines (rings of [x, y] in mm; even-odd: a ring inside another is a hole) pushed
 *  up by height mm from z = 0, as a closed solid's triangles. */
export function extrudeRings(rings, height) {
  if (!(height > 0)) throw new ToolError('The height must be above zero.');
  rings = rings.filter(r => r.length >= 3);
  if (!rings.length) throw new ToolError('Nothing to extrude: no outline encloses any area.');
  const raw = new M.CrossSection(rings, 'EvenOdd');
  // outlines that touch only at a corner would make an edge shared by four faces: grow by
  // 0.01 mm (square corners) and shrink back (round corners), which joins them there with a
  // neck about 0.008 mm wide; inside corners elsewhere get a 0.01 mm round, under 0.005 mm off
  const grown = raw.offset(0.01, 'Miter', 4);
  const cs = grown.offset(-0.01, 'Round', 4, 8);
  raw.delete(); grown.delete();
  if (cs.isEmpty()) { cs.delete(); throw new ToolError('Nothing to extrude: no outline encloses any area.'); }
  const man = M.Manifold.extrude(cs, height);
  cs.delete();
  const tris = toTris(man);
  man.delete();
  return tris;
}

function concat(list) {
  const out = new Float32Array(list.reduce((n, t) => n + t.length, 0));
  let k = 0;
  for (const t of list) { out.set(t, k); k += t.length; }
  return out;
}

export function clearCache() {
  for (const m of cache.values()) m.man?.delete();
  cache.clear();
}
