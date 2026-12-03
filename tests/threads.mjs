// Threads, nuts, bolts, rounded boxes, arrays and hulls, headless: each a closed solid, the
// thread right-handed, a nut on a rod of the same size clear of it, sizes as asked.
// node tests/threads.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initKernel, partMesh, toolKernel } from '../src/core/kernel.js';
import { SHAPES, METRIC, metricParams } from '../src/core/shapes.js';
import { Doc, arrayPlaces, arrayCount } from '../src/core/doc.js';
import { report, describe, bounds } from '../src/core/meshcheck.js';

await initKernel(readFileSync(createRequire(import.meta.url).resolve('manifold-3d/manifold.wasm')));
const ctx = { blobs: new Map(), tools: {} };
let fail = 0;
const ok = (name, cond, info = '') => { if (!cond) fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name.padEnd(40)} ${info}`); };
const X = (pos = [0, 0, 0], rot = [0, 0, 0]) => ({ pos, rot, scale: [1, 1, 1] });
const part = (kind, params = {}, extra = {}) => ({ id: Math.random().toString(36).slice(2), name: kind, kind, params: { ...SHAPES[kind], ...params }, xform: X(), hole: false, ops: [], ...extra });
const solid = async p => { const { tris } = await partMesh(p, ctx); return { tris, r: report(tris), b: bounds(tris) }; };
const { M, toManifold } = toolKernel();

// every metric size of each thread shape is a closed solid on the plate
for (const kind of ['thread', 'bolt', 'nut']) {
  let bad = [];
  const t0 = performance.now();
  for (const m of METRIC) {
    const { r, b } = await solid(part(kind, metricParams(kind, m.name)));
    if (!r.watertight || Math.abs(b.lo[2]) > 1e-6) bad.push(`${m.name} ${describe(r)}`);
  }
  ok(`${kind}: M2 to M24 closed, on the plate`, !bad.length, bad.join('; ') || `${METRIC.length} sizes  ${(performance.now() - t0).toFixed(0)} ms`);
}

// M8 rod: outside diameter 8 - 2 x clearance, minor diameter 8 - 1.0825 P - 2 x clearance
{
  const p = part('thread', { d: 8, pitch: 1.25, h: 20, fit: 0.15 });
  const { r, b } = await solid(p);
  const w = b.hi[0] - b.lo[0];
  ok('M8 rod: outside 7.7 mm', Math.abs(w - 7.7) < 0.02, `width ${w.toFixed(3)} mm  ${r.triangles} tris`);
  ok('M8 rod: 20 mm tall', Math.abs(b.hi[2] - 20) < 1e-6, `top ${b.hi[2].toFixed(4)}`);
  // volume between the minor and major cylinders (the thread fills about half the space between)
  const R = 3.85, rm = 3.85 - 0.541266 * 1.25;
  const lo = Math.PI * rm * rm * 20, hi = Math.PI * R * R * 20;
  ok('M8 rod: volume between minor and major', r.volume > lo && r.volume < hi, `${r.volume.toFixed(1)} in (${lo.toFixed(1)}, ${hi.toFixed(1)})`);
}

// right hand: the crest at z = 0 points along +X; a quarter pitch up it has turned 90 deg
// counterclockwise seen from above (worked example: crest angle = 360 * z / P).
{
  const P = 2;
  const man = toManifold((await solid(part('thread', { d: 16, pitch: P, h: 8, fit: 0, inside: true }))).tris);
  const crestAngle = z => {
    const polys = man.slice(z).toPolygons();
    let best = -1, ang = 0;
    for (const poly of polys) for (const [x, y] of poly) { const rr = Math.hypot(x, y); if (rr > best + 1e-9) { best = rr; ang = Math.atan2(y, x) * 180 / Math.PI; } }
    return ang;
  };
  // the crest is a flat P/8 long: take the middle of it from the points at the top radius
  const crestMid = z => {
    const polys = man.slice(z).toPolygons();
    let top = 0;
    for (const poly of polys) for (const [x, y] of poly) top = Math.max(top, Math.hypot(x, y));
    const angs = [];
    for (const poly of polys) for (const [x, y] of poly) if (Math.hypot(x, y) > top - 1e-3) angs.push(Math.atan2(y, x));
    const sx = angs.reduce((s, a) => s + Math.cos(a), 0), sy = angs.reduce((s, a) => s + Math.sin(a), 0);
    return Math.atan2(sy, sx) * 180 / Math.PI;
  };
  const a0 = crestMid(2 * P + 0.0001), a1 = crestMid(2 * P + P / 4);
  let turn = a1 - a0; if (turn < -180) turn += 360; if (turn > 180) turn -= 360;
  ok('thread is right-handed', Math.abs(turn - 90) < 8, `crest ${a0.toFixed(1)} deg at z=${2 * P}, ${a1.toFixed(1)} deg a quarter pitch up (turned ${turn.toFixed(1)})`);
  man.delete();
  void crestAngle;
}

// a nut threads onto a rod of the same size: with clearance on both, no overlap at any phase
{
  for (const name of ['M3', 'M8', 'M12']) {
    const mp = metricParams('nut', name);
    const rod = toManifold((await solid(part('thread', { d: mp.d, pitch: mp.pitch, h: 30 }))).tris);
    let worst = 0;
    for (const z of [5, 5 + mp.pitch / 3, 5 + mp.pitch / 2]) {
      // screwed on: a nut z up the rod has turned 360 z / P (its thread at z is then the rod's)
      const nut = toManifold((await solid(part('nut', mp))).tris).rotate([0, 0, 360 * z / mp.pitch]).translate([0, 0, z]);
      const both = rod.intersect(nut);
      worst = Math.max(worst, both.volume());
      both.delete(); nut.delete();
    }
    rod.delete();
    ok(`${name} nut on its rod: no overlap`, worst < 1e-3, `largest overlap ${worst.toFixed(5)} mm3`);
  }
}

// a nut on a rod with no clearance at all still overlaps nothing more than a sliver (same profile)
{
  const rod = toManifold((await solid(part('thread', { d: 10, pitch: 1.5, h: 20, fit: 0 }))).tris);
  const nut = toManifold((await solid(part('nut', { ...metricParams('nut', 'M10'), fit: 0.05 }))).tris).translate([0, 0, 6]);
  const both = rod.intersect(nut), v = both.volume();
  both.delete(); rod.delete(); nut.delete();
  ok('M10 nut, 0.05 clearance, bare rod: clear', v < 1e-3, `overlap ${v.toFixed(5)} mm3`);
}

// hex: flats on +Y and -Y, so the width across Y is the size across flats
{
  const { b } = await solid(part('nut', metricParams('nut', 'M8')));
  const wy = b.hi[1] - b.lo[1], wx = b.hi[0] - b.lo[0];
  ok('nut: 13 across flats (Y), 15.01 across corners (X)', Math.abs(wy - 13) < 1e-3 && Math.abs(wx - 26 / Math.sqrt(3)) < 1e-3, `${wx.toFixed(3)} x ${wy.toFixed(3)}`);
  const bolt = await solid(part('bolt', { ...metricParams('bolt', 'M8'), length: 30 }));
  ok('bolt: head 5.3 + length 30', Math.abs(bolt.b.hi[2] - 35.3) < 1e-3, `top ${bolt.b.hi[2].toFixed(3)}`);
}

// rounded box: same box, round edges; r = 0 is the plain box; a radius past half a side is held
{
  const plain = await solid(part('box', { x: 30, y: 20, z: 10, r: 0 }));
  const round = await solid(part('box', { x: 30, y: 20, z: 10, r: 2 }));
  const big = await solid(part('box', { x: 30, y: 20, z: 10, r: 50 }));
  const w = round.b.hi.map((v, i) => v - round.b.lo[i]);
  ok('box r 0: 6000 mm3', Math.abs(plain.r.volume - 6000) < 1e-6, plain.r.volume.toFixed(3));
  // exact: box minus edge and corner material: 6000 - (4 - pi) r^2 (edge lengths) - (8 - 4pi/3 ... ) r^3
  const r = 2, L = [30 - 2 * r, 20 - 2 * r, 10 - 2 * r];
  const exact = 6000 - (4 - Math.PI) * r * r * (L[0] + L[1] + L[2]) - (8 - 4 / 3 * Math.PI) * r ** 3;
  ok('box r 2: closed, 30 x 20 x 10, volume near exact', round.r.watertight && w.every((v, i) => Math.abs(v - [30, 20, 10][i]) < 1e-6) && Math.abs(round.r.volume - exact) / exact < 0.005,
    `${describe(round.r)}  ${w.map(v => v.toFixed(3)).join(' x ')}  vol ${round.r.volume.toFixed(1)} vs ${exact.toFixed(1)}`);
  ok('box r 50: rounded to the most it can be, closed', big.r.watertight && Math.abs(big.b.hi[2] - 10) < 1e-6, `${describe(big.r)}`);
}

// arrays: a line, a grid and a ring; volumes add up where copies do not touch
{
  const cube = part('box', { x: 10, y: 10, z: 10 });
  const line = part('array', {}, { params: { mode: 'line', n: 4, dx: 15, dy: 0, dz: 0 }, children: [cube] });
  const l = await solid(line);
  ok('array line: 4 cubes, 55 long', l.r.watertight && Math.abs(l.r.volume - 4000) < 1e-3 && Math.abs(l.b.hi[0] - l.b.lo[0] - 55) < 1e-6, `${describe(l.r)} vol ${l.r.volume.toFixed(2)}`);
  const grid = part('array', {}, { params: { mode: 'grid', nx: 3, ny: 2, dx: 12, dy: 12 }, children: [cube] });
  const g = await solid(grid);
  ok('array grid: 6 cubes', g.r.watertight && Math.abs(g.r.volume - 6000) < 1e-3, `vol ${g.r.volume.toFixed(2)}`);
  const ring = part('array', {}, { params: { mode: 'ring', n: 6, angle: 360, cx: -30, cy: 0 }, children: [cube] });
  const rg = await solid(ring);
  ok('array ring: 6 cubes round (-30, 0)', rg.r.watertight && Math.abs(rg.r.volume - 6000) < 1e-3 && Math.abs((rg.b.hi[0] + rg.b.lo[0]) / 2 + 30) < 0.01, `vol ${rg.r.volume.toFixed(2)} middle x ${((rg.b.hi[0] + rg.b.lo[0]) / 2).toFixed(3)}`);
  // overlapping copies join into one solid
  const over = part('array', {}, { params: { mode: 'line', n: 3, dx: 5, dy: 0, dz: 0 }, children: [cube] });
  const o = await solid(over);
  ok('array overlapping: joined, 20 x 10 x 10', o.r.watertight && Math.abs(o.r.volume - 2000) < 1e-3, `vol ${o.r.volume.toFixed(2)}`);
  ok('arrayCount', arrayCount({ mode: 'grid', nx: 3, ny: 4 }) === 12 && arrayCount({ mode: 'ring', n: 5 }) === 5 && arrayPlaces({ mode: 'ring', n: 4, angle: 90 }).length === 4);
  // a 90 deg fan of 4: the last copy sits at 90 deg
  const fan = arrayPlaces({ mode: 'ring', n: 4, angle: 90, cx: 0, cy: 0 });
  const e = fan[3].elements;
  ok('ring over 90 deg: last copy at 90', Math.abs(e[0]) < 1e-9 && Math.abs(e[1] - 1) < 1e-9, `cos ${e[0].toFixed(6)} sin ${e[1].toFixed(6)}`);
}

// hull of two balls is a capsule; a hole in a hull group still cuts
{
  const a = part('sphere', { d: 10 }), b = part('sphere', { d: 10 }, { xform: X([20, 0, 0]) });
  const hull = part('group', {}, { mode: 'hull', children: [a, b] });
  const s = await solid(hull);
  const capsule = Math.PI * 25 * 20 + 4 / 3 * Math.PI * 125;
  ok('hull of two balls: capsule', s.r.watertight && Math.abs(s.r.volume - capsule) / capsule < 0.01, `vol ${s.r.volume.toFixed(1)} vs ${capsule.toFixed(1)}`);
  const hole = part('cylinder', { d: 4, h: 20 }, { hole: true, xform: X([10, 0, -5]) });
  const cut = await solid(part('group', {}, { mode: 'hull', children: [a, b, hole] }));
  ok('hull with a hole: smaller, closed', cut.r.watertight && cut.r.volume < s.r.volume - 50, `vol ${cut.r.volume.toFixed(1)}`);
}

// the document: array, explode back to parts (positions kept), hull group, undo
{
  const doc = new Doc();
  const id = doc.add({ kind: 'box', params: { ...SHAPES.box }, xform: X([5, 0, 0]) });
  const aid = doc.array(id, { mode: 'line', n: 3, dx: 25, dy: 0, dz: 0 });
  ok('doc array: one part holding the box', doc.parts.length === 1 && doc.parts[0].kind === 'array' && doc.parts[0].children[0].id === id);
  const ids = doc.ungroup(aid);
  const xs = doc.parts.map(p => p.xform.pos[0]);
  ok('doc explode: three boxes at 5, 30, 55', ids.length === 3 && doc.parts.length === 3 && [5, 30, 55].every((v, i) => Math.abs(xs[i] - v) < 1e-9), xs.join(', '));
  doc.undo();
  ok('undo explode: the array again', doc.parts.length === 1 && doc.parts[0].kind === 'array');
  const b2 = doc.add({ kind: 'sphere', params: { ...SHAPES.sphere } });
  const hid = doc.group([aid, b2], 'hull');
  ok('doc hull group', doc.top(hid)?.mode === 'hull' && doc.history.at(-1).label.startsWith('Hull of'));
}

// Revolve and Twist steps on a flat part
{
  const revolve = await import('../src/tools/revolve/compute.js');
  const twist = await import('../src/tools/twist/compute.js');
  const c2 = { blobs: new Map(), tools: { revolve, twist } };
  // a 10 x 20 x 2 plate turned 360 about its left edge: a cylinder 20 across, 20 high
  const plate = part('box', { x: 10, y: 20, z: 2 }, { ops: [{ tool: 'revolve', params: { angle: 360, gap: 0, sides: 64 } }] });
  const t1 = (await partMesh(plate, c2)).tris, r1 = report(t1), b1 = bounds(t1);
  const cyl = 0.5 * 64 * 100 * Math.sin(2 * Math.PI / 64) * 20;   // a 64-gon of radius 10, 20 high
  ok('revolve plate: cylinder 20 x 20', r1.watertight && Math.abs(r1.volume - cyl) / cyl < 0.002 && Math.abs(b1.hi[2] - b1.lo[2] - 20) < 1e-4,
    `${describe(r1)} vol ${r1.volume.toFixed(1)} vs ${cyl.toFixed(1)} h ${(b1.hi[2] - b1.lo[2]).toFixed(3)}`);
  // gap 5: a tube from radius 5 to 15
  const tube = part('box', { x: 10, y: 20, z: 2 }, { ops: [{ tool: 'revolve', params: { angle: 360, gap: 5, sides: 128 } }] });
  const r2 = report((await partMesh(tube, c2)).tris), ring = Math.PI * (225 - 25) * 20;
  ok('revolve with a gap: a tube', r2.watertight && Math.abs(r2.volume - ring) / ring < 0.003, `vol ${r2.volume.toFixed(1)} vs ${ring.toFixed(1)}`);
  // half a turn: half the cylinder
  const half = part('box', { x: 10, y: 20, z: 2 }, { ops: [{ tool: 'revolve', params: { angle: 180, gap: 0, sides: 64 } }] });
  const r3 = report((await partMesh(half, c2)).tris);
  ok('revolve 180: half', r3.watertight && Math.abs(r3.volume - cyl / 2) / cyl < 0.003, `vol ${r3.volume.toFixed(1)}`);
  // twist a 20 x 20 x 30 box 90 deg: same volume, same height; taper to 50 %: about (1 + .5 + .25)/3 of it
  const tw = part('box', { x: 20, y: 20, z: 30 }, { ops: [{ tool: 'twist', params: { twist: 90, top: 100 } }] });
  const t4 = (await partMesh(tw, c2)).tris, r4 = report(t4), b4 = bounds(t4);
  // (each skew side between two copies is split into two flat triangles, which bulges a little)
  ok('twist 90: same volume and height', r4.watertight && Math.abs(r4.volume - 12000) / 12000 < 0.01 && Math.abs(b4.hi[2] - 30) < 1e-4 && Math.abs(b4.lo[2]) < 1e-6,
    `vol ${r4.volume.toFixed(1)} h ${b4.hi[2].toFixed(3)}`);
  const tp = part('box', { x: 20, y: 20, z: 30 }, { ops: [{ tool: 'twist', params: { twist: 0, top: 50 } }] });
  const r5 = report((await partMesh(tp, c2)).tris), frustum = 30 / 3 * (400 + 100 + 200);
  ok('taper to 50 %: frustum', r5.watertight && Math.abs(r5.volume - frustum) < 0.01, `vol ${r5.volume.toFixed(2)} vs ${frustum}`);
}

// 3MF with one object per part, named and colored, reads back whole
{
  const { write3MF, readMesh } = await import('../src/core/meshio.js');
  const a = (await solid(part('box', { x: 10, y: 10, z: 10 }))).tris, b = (await solid(part('sphere', { d: 8 }))).tris;
  const all = new Float32Array(a.length + b.length); all.set(a); all.set(b, a.length);
  const bytes = write3MF(all, [{ name: 'Box & "lid"', color: '#d32f2f', n: a.length / 9 }, { name: 'Ball', color: '', n: b.length / 9 }]);
  const back = await readMesh('x.3mf', bytes.slice().buffer);
  const { unzip } = await import('../src/core/meshio.js');
  const xml = new TextDecoder().decode((await unzip(bytes.slice().buffer)).find(f => f[0].endsWith('.model'))[1]);
  ok('3MF: two named objects, one colored, read back whole', back.length === all.length && (xml.match(/<object /g) || []).length === 2
    && xml.includes('name="Box &amp; &quot;lid&quot;"') && xml.includes('displaycolor="#D32F2FFF"') && xml.includes('pid="1" pindex="0"'),
    `${back.length / 9} of ${all.length / 9} triangles`);
}

console.log(fail ? `VERDICT: FAIL (${fail})` : 'VERDICT: PASS');
process.exit(fail ? 1 : 0);
