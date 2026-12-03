// Fit, in the worker: a part made oversize, cut back to a surface picked on another part and
// welded to it. Two booleans, so the cut follows the other part's curve exactly however involved
// it is: nothing is remeshed, nothing is sampled on a grid, and the fitted part needs no
// matching curve of its own. That is the whole point of the tool.
//
// The pocket is whatever lies on the front side of every picked face (a face's front is the way
// it faces, which for a wall seen from inside a bowl is into the bowl). split() gives the fitted
// part's material inside the host and the rest in one pass; the rest cannot straddle the host's
// wall, since the wall was taken out of it, so each separate lump of it is wholly in the pocket
// or wholly outside, and the one vertex furthest from a picked face decides which. What is kept
// is the material inside the host plus the lumps in the pocket: for a solid that welds it to the
// host along the cut (the material inside the host is the host's own, so it adds nothing), and
// for a hole it cuts a pocket that follows the same curve without bursting out the far side.
import { BufferGeometry, BufferAttribute, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { ToolError } from '../../core/meshcheck.js';

const SAMPLES = 2048;    // vertices tested per lump per picked face
const TRIS = 60000;      // triangles measured per lump before the contact area is sampled
const ON = 1e-3;         // mm, a triangle counted as sitting on the host's surface

/** A search tree over a triangle list. Building it shuffles the geometry's index, so a hit's
 *  faceIndex points into that index, never into the list it was made from: keep both. */
function bvhOf(tris) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(tris, 3));
  const bvh = new MeshBVH(g);
  return { bvh, pos: g.attributes.position.array, index: g.index.array };
}

/** The unit normal of the triangle a hit landed on. */
function hitNormal(reg, f) {
  const p = reg.pos, a = reg.index[f * 3] * 3, b = reg.index[f * 3 + 1] * 3, c = reg.index[f * 3 + 2] * 3;
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n) || 1;
  return n.map(v => v / l);
}

/** A triangle's unit normal and twice its area, from a flat triangle list. */
function nrm(t, f) {
  const i = f * 9;
  const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
  const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
  const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n) || 1;
  return { n: n.map(v => v / l), l };
}
const mid = (t, f, k) => (t[f * 9 + k] + t[f * 9 + 3 + k] + t[f * 9 + 6 + k]) / 3;

/** How far q is in front of a picked face: its distance along the face's normal at the nearest
 *  point on it. Negative is behind the face, which for a bowl's inner wall means in the wall or
 *  outside the bowl. */
function frontOf(reg, q, hit) {
  const r = reg.bvh.closestPointToPoint(q, hit);
  if (!r) return 0;
  const n = hitNormal(reg, r.faceIndex);
  return (q.x - r.point.x) * n[0] + (q.y - r.point.y) * n[1] + (q.z - r.point.z) * n[2];
}

/** A solid's vertices, thinned to at most n of them, as [x, y, z, x, y, z, ...]. */
function vertsOf(man, n) {
  const mesh = man.getMesh(), v = mesh.vertProperties, np = mesh.numProp;
  const nv = Math.floor(v.length / np), step = Math.max(1, Math.ceil(nv / n)), out = [];
  for (let i = 0; i < nv; i += step) out.push(v[i * np], v[i * np + 1], v[i * np + 2]);
  return out;
}

/** A solid's middle by volume, from its triangles (signed tetrahedra on the origin). */
function middleOf(tris) {
  let v6 = 0, cx = 0, cy = 0, cz = 0;
  for (let f = 0; f < tris.length / 9; f++) {
    const i = f * 9;
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx2 = tris[i + 6], cy2 = tris[i + 7], cz2 = tris[i + 8];
    const d = ax * (by * cz2 - bz * cy2) - ay * (bx * cz2 - bz * cx2) + az * (bx * cy2 - by * cx2);
    v6 += d;
    cx += d * (ax + bx + cx2); cy += d * (ay + by + cy2); cz += d * (az + bz + cz2);
  }
  if (!v6) return [0, 0, 0];
  return [cx / (4 * v6), cy / (4 * v6), cz / (4 * v6)];
}

/** True when a lump sits in front of every picked face. Triangle middles decide it, not
 *  vertices: a lump cut out of the host is bounded by the cut itself, and every vertex of that
 *  cut sits on the picked face, a hair either side, saying nothing. The middle furthest from
 *  each face decides, starting from the lump's own middle so that a sliver hugging the face all
 *  over is still called by where its body is. */
function inPocket(tris, regs) {
  const n = tris.length / 9, step = Math.max(1, Math.ceil(n / TRIS));
  const q = new Vector3(), hit = { point: new Vector3() }, c = middleOf(tris);
  for (const reg of regs) {
    let far = frontOf(reg, q.set(c[0], c[1], c[2]), hit);
    for (let f = 0; f < n; f += step) {
      const s = frontOf(reg, q.set(mid(tris, f, 0), mid(tris, f, 1), mid(tris, f, 2)), hit);
      if (Math.abs(s) > Math.abs(far)) far = s;
    }
    if (!(far > 0)) return false;
  }
  return true;
}

/** Area of a solid's surface lying on the host's: the weld's footprint, in mm2. A dense lump is
 *  measured on a sample of its triangles and scaled, so a big mesh costs no more than a small one. */
function contactArea(tris, host) {
  const n = tris.length / 9, step = Math.max(1, Math.ceil(n / TRIS)), q = new Vector3(), hit = { point: new Vector3() };
  let area = 0;
  for (let f = 0; f < n; f += step) {
    q.set(mid(tris, f, 0), mid(tris, f, 1), mid(tris, f, 2));
    const r = host.bvh.closestPointToPoint(q, hit);
    if (r && r.distance < ON) area += nrm(tris, f).l / 2;
  }
  return area * step;
}

/** The shortest distance from a solid's vertices to the host's surface, in mm. */
function gapTo(man, host) {
  const pts = vertsOf(man, SAMPLES), q = new Vector3(), hit = { point: new Vector3() };
  let best = Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const r = host.bvh.closestPointToPoint(q.set(pts[i], pts[i + 1], pts[i + 2]), hit);
    if (r) best = Math.min(best, r.distance);
  }
  return best;
}

/**
 * The fit group's solid. k: {M, toTris}. host: {man, name}, already placed in the group's frame;
 * inserts: [{man, name, hole}] likewise; regions: the picked faces as triangle lists in that same
 * frame; p: {contact: the least weld footprint worth having, mm2}. The result is the caller's to free.
 */
export function fit(k, host, inserts, regions, p) {
  const { M } = k;
  if (!regions.length) throw new ToolError('Fit: no surface was picked on the part being fitted into. Click the surface inside it.');
  if (!inserts.length) throw new ToolError('Fit: nothing to fit. Pick a face on the part to fit as well.');
  const regs = regions.map(bvhOf), hostTree = bvhOf(k.toTris(host.man));
  const own = [], notes = [];
  let man = host.man, dropped = 0;
  for (const ins of inserts) {
    const [inside, rest] = ins.man.split(host.man);   // every insert is cut by the host alone
    own.push(inside, rest);
    const keep = inside.isEmpty() ? [] : [inside];
    let loose = 0;
    for (const lump of rest.decompose()) {
      own.push(lump);
      if (inPocket(k.toTris(lump), regs)) { keep.push(lump); loose++; } else dropped++;
    }
    if (!keep.length) {
      throw new ToolError(`Fit: nothing of ${ins.name} is in front of the picked surface, so the whole part would be cut away. Pick the surface from inside ${host.name}, or move ${ins.name} in.`);
    }
    if (loose > 1) notes.push(`${ins.name} is in ${loose} separate lumps after the cut.`);
    const piece = keep.length === 1 ? keep[0] : M.Manifold.union(keep);
    if (piece !== keep[0]) own.push(piece);
    // what it is tells what it does: a solid welds on, a hole cuts a pocket of the same shape
    const next = ins.hole ? man.subtract(piece) : M.Manifold.union([man, piece]);
    if (man !== host.man) own.push(man);
    man = next;
    if (ins.hole) continue;
    // how good the join is: the cut face lies on the host exactly, so its area is the weld
    const touch = contactArea(k.toTris(piece), hostTree);
    if (touch <= 0) notes.push(`${ins.name} does not reach ${host.name}: the gap is ${gapTo(ins.man, hostTree).toFixed(2)} mm. Move it in and the fit welds.`);
    else if (p.contact > 0 && touch < p.contact) notes.push(`${ins.name} meets ${host.name} over ${touch.toFixed(1)} mm2, under the ${(+p.contact).toFixed(1)} mm2 asked. Push it in further, or it may break off.`);
    else notes.push(`${ins.name} welded over ${touch.toFixed(0)} mm2.`);
  }
  if (dropped) notes.push(`${dropped} piece${dropped === 1 ? '' : 's'} outside the picked surface cut away.`);
  if (man.isEmpty()) throw new ToolError(`Fit: nothing is left of ${host.name}. A hole fitted into it cut all of it away.`);
  for (const m of own) if (m !== man) m.delete();
  return { man, notes };
}
