// Twist: the part's outline, taken half way up, pushed up again to the same height with a turn
// and a taper. Twisted vases, knurled knobs, tapered feet.
import { ToolError } from '../../core/meshcheck.js';
import { profileOf } from '../revolve/compute.js';

export async function run(tris, p, ctx) {
  const K = ctx.kernel;
  if (!K?.M) throw new ToolError('Twist needs the solid kernel.');
  const { M } = K;
  if (!(p.top > 0) && p.top !== 0) throw new ToolError('The top size cannot be below zero.');
  let z0 = Infinity, z1 = -Infinity;
  for (let i = 2; i < tris.length; i += 3) { if (tris[i] < z0) z0 = tris[i]; if (tris[i] > z1) z1 = tris[i]; }
  const h = z1 - z0;
  if (!(h > 0)) throw new ToolError('The part has no height.');
  ctx.progress(0.2, 'reading the outline');
  const cs = profileOf(tris, K);
  // turn and taper about the outline's own middle, so it stays where it was
  const b = cs.bounds();
  const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
  const mid = cs.translate([-cx, -cy]);
  cs.delete();
  // a copy of the outline every 2 deg of turn (and at least 8 up the height), so the sides stay smooth
  const slices = Math.max(8, Math.ceil(Math.abs(p.twist) / 2));
  ctx.progress(0.5, 'twisting');
  const man0 = M.Manifold.extrude(mid, h, slices - 1, p.twist, [p.top / 100, p.top / 100]);
  mid.delete();
  const man = man0.translate([cx, cy, z0]);
  man0.delete();
  if (man.isEmpty()) { man.delete(); throw new ToolError('Nothing was left after the twist.'); }
  const out = K.toTris(man);
  man.delete();
  return { tris: out, notes: [`Turned ${p.twist} deg over ${h.toFixed(2)} mm, top at ${p.top} % of the outline.`] };
}
