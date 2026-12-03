// Geometry helpers on the page: the 0.05 mm lattice, face regions, boxes in world and part frames.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import { Vector3, Box3 } from 'three';
import { matrix } from '../doc.js';
import { vertFaces } from '../meshcheck.js';
import { meshes } from './state.js';


// ---- the 0.05 mm lattice --------------------------------------------------------------------------
// Every part's low corner (least X, least Y, bottom Z) sits on a 0.05 mm lattice, so parts that
// meet really meet. Moves go in whole steps and keep it there; anything that lands off it
// (rotate, scale, mirror, mid align, a typed position, an old project's first move) is moved
// by under 0.025 mm to the nearest point.
export const LATTICE = 0.05;
export const onLattice = v => Math.round(v / LATTICE) * LATTICE;
export function cornerFix(p, xform = p.xform) {
  const b = worldBox(p, xform);
  if (!b) return [0, 0, 0];
  return [b.min.x, b.min.y, b.min.z].map(v => { const d = onLattice(v) - v; return Math.abs(d) < 1e-7 ? 0 : d; });
}
export function snapped(p, xform) {
  const f = cornerFix(p, xform);
  return { ...xform, pos: xform.pos.map((v, i) => +(v + f[i]).toFixed(6)) };
}

export function wallRegion(t, seed) {
  const nrm = f => {
    const i = f * 9;
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n) || 1;
    return n.map(v => v / l);
  };
  const upright = f => Math.abs(nrm(f)[2]) < 1e-3;
  if (!upright(seed)) return null;
  // the mesh's point-to-face table, made once per mesh and shared with the other floods
  const { idx, start, list } = vertFaces(t);
  const smooth = Math.cos((30 * Math.PI) / 180);   // round sides: neighbouring facets turn less than this
  const seen = new Uint8Array(t.length / 9), stack = [seed], out = [];
  seen[seed] = 1;
  while (stack.length) {
    const f = stack.pop(), nf = nrm(f);
    out.push(f);
    for (let k = 0; k < 3; k++) for (let j = start[idx[f * 3 + k]], e = start[idx[f * 3 + k] + 1]; j < e; j++) {
      const g = list[j];
      if (seen[g] || !upright(g)) continue;
      const ng = nrm(g);
      if (ng[0] * nf[0] + ng[1] * nf[1] < smooth) continue;
      seen[g] = 1; stack.push(g);
    }
  }
  // feet: triangle edges lying on the bottom face
  const z0 = localBounds(t).lo[2], segs = [];
  for (const f of out) for (let k = 0; k < 3; k++) {
    const a = f * 9 + k * 3, b = f * 9 + ((k + 1) % 3) * 3;
    if (Math.abs(t[a + 2] - z0) < 1e-3 && Math.abs(t[b + 2] - z0) < 1e-3) segs.push([t[a], t[a + 1], t[b], t[b + 1]].map(v => +v.toFixed(5)));
  }
  return segs.length ? { tris: out, segs } : null;
}

/** The flat region round a triangle, in the part's own frame. */
export function faceRegion(t, seed) {
  const nrm = f => {
    const i = f * 9;
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = Math.hypot(...n) || 1;
    return { n: n.map(v => v / l), area: l / 2 };
  };
  const { n } = nrm(seed);
  const d = n[0] * t[seed * 9] + n[1] * t[seed * 9 + 1] + n[2] * t[seed * 9 + 2];
  const { idx, start, list } = vertFaces(t);   // made once per mesh (see vertFaces)
  const flat = f => {
    if (nrm(f).n.reduce((s, v, k) => s + v * n[k], 0) < 1 - 1e-6) return false;
    for (let k = 0; k < 9; k += 3) if (Math.abs(n[0] * t[f * 9 + k] + n[1] * t[f * 9 + k + 1] + n[2] * t[f * 9 + k + 2] - d) > 1e-3) return false;
    return true;
  };
  const seen = new Uint8Array(t.length / 9), stack = [seed], out = [];
  seen[seed] = 1;
  let area = 0;
  while (stack.length) {
    const f = stack.pop();
    out.push(f); area += nrm(f).area;
    for (let k = 0; k < 3; k++) for (let j = start[idx[f * 3 + k]], e = start[idx[f * 3 + k] + 1]; j < e; j++) {
      const g = list[j];
      if (!seen[g]) { seen[g] = 1; if (flat(g)) stack.push(g); }
    }
  }
  const i = seed * 9;
  const point = [(t[i] + t[i + 3] + t[i + 6]) / 3, (t[i + 1] + t[i + 4] + t[i + 7]) / 3, (t[i + 2] + t[i + 5] + t[i + 8]) / 3];
  return { tris: out, normal: n, d, point, area };
}

/** A part's world box from its real points; the quick box of a rotated mesh is too big. */
export function worldBox(p, xform = p.xform) {
  const m = meshes.get(p.id);
  if (!m) return null;
  const t = m.tris, M = matrix(xform), e = M.elements, b = new Box3();
  const v = new Vector3();
  const n = t.length / 3, stride = n > 600000 ? Math.ceil(n / 600000) : 1;
  for (let i = 0; i < n; i += stride) {
    const x = t[i * 3], y = t[i * 3 + 1], z = t[i * 3 + 2];
    v.set(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
    b.expandByPoint(v);
  }
  return b;
}

/** The part's xform with new rotations, turned about its own middle so it stays where it is. */
export function rotated(p, rot) {
  const m = meshes.get(p.id);
  const nx = { ...p.xform, rot };
  if (!m) return nx;
  const lb = localBounds(m.tris);
  const c = new Vector3((lb.lo[0] + lb.hi[0]) / 2, (lb.lo[1] + lb.hi[1]) / 2, (lb.lo[2] + lb.hi[2]) / 2);
  const before = c.clone().applyMatrix4(matrix(p.xform));
  const after = c.clone().applyMatrix4(matrix({ ...nx, pos: [0, 0, 0] }));
  nx.pos = [before.x - after.x, before.y - after.y, before.z - after.z].map(v => +v.toFixed(6));
  return snapped(p, nx);
}

export function localBounds(t) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < t.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], t[i + a]); hi[a] = Math.max(hi[a], t[i + a]); }
  return { lo, hi };
}
// the panel asks for these on every redraw (live during a handle drag): one pass per mesh
export const lbSeen = new WeakMap();
export const boundsOf = m => { let b = lbSeen.get(m.tris); if (!b) lbSeen.set(m.tris, b = localBounds(m.tris)); return b; };
/** The part's own box at its real size, as its steps see it (kernel local scales before steps). */
export function stepBounds(p, m) {
  const b = boundsOf(m), k = (p.xform?.scale || [1, 1, 1]).map(Math.abs);
  return { lo: b.lo.map((v, i) => v * k[i]), hi: b.hi.map((v, i) => v * k[i]) };
}
