// Repair: close an imported mesh. Gets the triangles as read from the file (raw).
import { repair, report, describe, shells, WELD } from '../../core/meshcheck.js';
import { unionShells, toolKernel, toManifold, skinSlabs, toTrisApart } from '../../core/kernel.js';
import { solidify, outerSkin } from '../../core/solidify.js';
import { decimate, stlBytes, sizeText } from '../../core/decimate.js';

export const raw = true;      // as an imported mesh's first step it gets the file as read
export const openOk = true;   // and anywhere else it takes the part as it is, closed or not

/** The model's own outer triangles, kept as they were drawn, made solid. Only triangles that
 *  reach open air are kept, so a hidden second copy of a panel goes too. Each patch of them is
 *  given a thickness (a slab, 1.5 cells), and the slabs are joined with a core rebuilt on the
 *  grid and moved in 0.75 of a cell, so it sits under the skin and shows only where the skin
 *  has a hole. Mending the skin itself (weld, fill) could not close a render model's panels of
 *  no thickness: the Golf Mk3 stayed open at 54,764 edges; this closes it at every weld. */
function keepOuter(tris, p, progress) {
  const notes = [];
  const say = t => `${(t.length / 9).toLocaleString('en-US')} triangles, STL about ${sizeText(stlBytes(t.length / 9))}.`;
  const h = p.voxel, seal = p.seal || p.voxel;
  progress(0.02, 'finding the outer surface');
  let k;
  try { k = outerSkin(tris, h, { seal, outermost: true }, (fr, t) => progress(0.02 + fr * 0.2, t)); }
  catch (err) {
    notes.push(`${err.message} Kept as it is.`, say(tris));
    return { tris, notes };
  }
  progress(0.25, 'building the core under it');
  let core = solidify(tris, h, (fr, t) => progress(0.25 + fr * 0.4, t), { outer: true, seal, inset: 0.75 * h }).tris;
  // the core shows only through holes in the skin; thinned, it joins in a fraction of the time
  core = decimate(core, { target: 0, tol: 0.01, progress: fr => progress(0.65 + fr * 0.15, 'thinning the core') }).tris;
  progress(0.82, 'joining the surface to the core');
  const s = skinSlabs(k.tris, 1.5 * h);
  const coreMan = toManifold(core);
  const body = s.man ? toolKernel().M.Manifold.union([coreMan, s.man]) : coreMan;
  const out = toTrisApart(body);
  if (s.man) s.man.delete();
  if (body !== coreMan) body.delete();
  coreMan.delete();
  const on = `${h} mm, ${(k.cells / 1e6).toFixed(1)} million cells`;
  notes.push(`Outer surface kept as it was drawn: ${k.kept.toLocaleString('en-US')} triangles reach open air, ${k.dropped.toLocaleString('en-US')} behind them dropped (told apart on a ${on} grid). Each patch of it is ${(1.5 * h).toFixed(2)} mm thick, on a core rebuilt on the grid ${(0.75 * h).toFixed(2)} mm under it.`);
  if (s.failed) notes.push(`${s.failed} of ${s.patches} patches turn on themselves and were left to the core.`);
  if (k.flipped || k.spread) notes.push(`${(k.flipped + k.spread).toLocaleString("en-US")} faces were pointing the wrong way and were turned: ${k.flipped.toLocaleString("en-US")} the outside could settle on its own, the rest brought into line with their neighbours.`);
  const after = report(out);
  if (!after.watertight) notes.push(`Still not closed: ${describe(after).replace(/^not closed: /, '')}.`);
  notes.push(say(out));
  return { tris: out, notes };
}

export async function run(tris, p, ctx) {
  const progress = ctx.progress || (() => {});
  // Keeping the outer surface drops most of the model, so mending it first is work thrown
  // away: on a 732k triangle car, filling the holes in geometry about to go took 20 of the
  // 33 seconds. The flood reads raw triangles, so it goes straight there and mends once, at
  // the end, on what is left.
  if (p.solid && p.outer && p.keep !== false) return keepOuter(tris, p, progress);
  progress(0.02, 'welding');
  const r = repair(tris, WELD, { gap: p.gap ?? 0.01, maxHole: p.solid ? 0 : p.maxHole ?? 0 });
  const f = r.fixes;
  let out = r.tris, rep = f.after;
  const notes = [];
  const did = [f.tjunctions && `${f.tjunctions} edges sewn`, f.holes && `${f.holes} holes filled`,
    f.reoriented && `${f.reoriented} faces turned`, f.duplicates && `${f.duplicates} duplicates dropped`].filter(Boolean);

  if (!p.solid) {
    if (!rep.watertight) {
      progress(0.4, 'joining pieces');
      const parts = shells(out).map(t => repair(t, WELD, { gap: p.gap ?? 0.01, maxHole: p.maxHole ?? 0 }).tris);
      const u = unionShells(parts);
      if (u) {
        const ur = report(u.tris);
        if (ur.watertight && !u.dropped) {
          out = u.tris; rep = ur;
          did.push(`${parts.length} pieces joined`);
          if (u.bridged) did.push(`${u.bridged} touching edges bridged`);
        }
      }
    }
    if (!rep.watertight) {
      // keep the best it managed; the part still works, and cutting closes it per step
      notes.push(`${did.length ? did.join(', ') + '. ' : ''}Still not closed: ${describe(rep).replace(/^not closed: /, '')}${f.holesLeft ? `; ${f.holesLeft} holes are bigger than the limit` : ''}. Raise Gap close or Largest hole, or tick Make solid.`);
    } else notes.push(did.length ? `Closed: ${did.join(', ')}.` : 'Already closed.');
  } else {
    progress(0.1, p.outer ? 'finding the outer shape' : 'making solid');
    let s;
    try { s = solidify(out, p.voxel, (fr, t) => progress(0.1 + fr * (p.tidy ? 0.6 : 0.85), t), { outer: !!p.outer, seal: p.outer ? (p.seal || p.voxel) : 0, snap: p.snap !== false }); }
    catch (err) {
      // nothing inside to rebuild (one open sheet): keep the mesh as it is
      notes.push(`${err.message} Kept as it is.`, `${(out.length / 9).toLocaleString('en-US')} triangles, STL about ${sizeText(stlBytes(out.length / 9))}.`);
      return { tris: out, notes };
    }
    out = s.tris;
    const grid = out.length / 9;
    if (p.tidy) {
      progress(0.75, 'tidying');
      out = decimate(out, { target: 0, tol: 0.01, progress: (fr) => progress(0.75 + fr * 0.2, 'tidying') }).tris;
    }
    const on = `${p.voxel} mm grid, ${(s.cells / 1e6).toFixed(1)} million cells`;
    notes.push(`${p.outer ? 'Outer shape kept, everything behind it filled' : 'Rebuilt'} on a ${on}${s.specks ? `, ${s.specks} specks dropped` : ''}: ${grid.toLocaleString('en-US')} triangles${p.tidy ? `, ${(out.length / 9).toLocaleString('en-US')} after tidying` : ''}.`);
    if (s.snapped) notes.push(`${s.snapped.toLocaleString('en-US')} of ${s.points.toLocaleString('en-US')} points moved onto your own surface, by up to ${s.snapMax.toFixed(3)} mm. Anything finer than the grid has no point near it to move.`);
  }
  notes.push(`${(out.length / 9).toLocaleString('en-US')} triangles, STL about ${sizeText(stlBytes(out.length / 9))}.`);
  return { tris: out, notes };
}
