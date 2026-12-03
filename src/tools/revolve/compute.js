// Revolve: the part's outline, taken half way up, turned round an upright axis beside it. Draw a
// half profile flat on the plate (a Path loop filled, a box, text) and it becomes a knob, a vase,
// a spool. The outline's own Y becomes the height; the axis runs along its left edge, `gap` mm
// further left.
import { ToolError } from '../../core/meshcheck.js';

export function profileOf(tris, K) {
  const man = K.toManifold(tris);
  const bb = man.boundingBox();
  const cs = man.slice((bb.min[2] + bb.max[2]) / 2);
  man.delete();
  if (cs.isEmpty()) { cs.delete(); throw new ToolError('The part has no outline half way up.'); }
  return cs;
}

export async function run(tris, p, ctx) {
  const K = ctx.kernel;
  if (!K?.M) throw new ToolError('Revolve needs the solid kernel.');
  const { M } = K;
  if (!(p.angle > 0)) throw new ToolError('The angle must be above zero.');
  if (!(p.gap >= 0)) throw new ToolError('The gap to the axis cannot be below zero.');
  ctx.progress(0.2, 'reading the outline');
  const cs = profileOf(tris, K);
  const b = cs.bounds();
  // the profile to the right of the axis (x >= gap), its foot on y = 0 (the plate after the turn)
  const moved = cs.translate([-b.min[0] + p.gap, -b.min[1]]);
  cs.delete();
  ctx.progress(0.5, 'turning');
  const n = Math.max(3, Math.round(p.sides || 64));
  const man = M.Manifold.revolve(moved, Math.max(3, Math.round(n * Math.min(360, p.angle) / 360)) * (p.angle < 360 ? 1 : 1), Math.min(360, p.angle));
  moved.delete();
  if (man.isEmpty()) { man.delete(); throw new ToolError('Nothing was left after the turn.'); }
  const out = K.toTris(man);
  const notes = [];
  const w = b.max[0] - b.min[0], h = b.max[1] - b.min[1];
  notes.push(`Outline ${w.toFixed(2)} x ${h.toFixed(2)} mm, turned ${Math.min(360, p.angle)} deg: ${(2 * (w + p.gap)).toFixed(2)} mm across, ${h.toFixed(2)} mm high.`);
  if (p.angle > 360) notes.push('More than one turn is one turn.');
  man.delete();
  return { tris: out, notes };
}
