// All heavy work: reading, repairing, checking, writing, and every tool's compute.
// Tool computes are collected from src/tools/*/compute.js by the build.
import tools from 'virtual:tools-compute';
import { readMesh, writeMesh, unpackWasm } from './meshio.js';
import { repair, report, adjacency, describe, thinWall, shells, bounds, featureEdges, faultEdges, weld, ToolError } from './meshcheck.js';
import { initKernel, partMesh, flatten, unionShells, seed, extrudeRings, splitPart } from './kernel.js';
import { BufferGeometry, BufferAttribute } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import packedWasm from 'manifold-3d/manifold.wasm';

const blobs = new Map();   // stored meshes the parts refer to, sent once by the app
// the solid engine travels deflated in the page (the build packs it): unpacked once, when first needed
let wasm = null;
const engine = async () => initKernel(await (wasm ||= unpackWasm(packedWasm)));

// One job at a time, in the order they came. A job that waits (the engine starting, a file being
// read) let the next message start in its middle, so two builds could share the engine's cache at
// once and one could overwrite the other's cached solid without freeing it.
let queue = Promise.resolve();
self.onmessage = e => { queue = queue.then(() => job(e.data)).catch(() => {}); };

async function job(m) {
  const id = m.id;
  const progress = (frac, text) => self.postMessage({ id, type: 'progress', frac, text });
  const done = (data, transfer = []) => self.postMessage({ id, type: 'done', ...data }, transfer);
  try {
    if (m.type === 'load') {
      progress(0.1, 'reading');
      const raw = m.tris || await readMesh(m.name, m.buf);
      progress(0.4, 'checking');
      // a big model gets a quick mend on the way in (one weld try, no shell joining); Repair in
      // its options does the full search when it is wanted (imports took too long)
      const big = raw.length / 9 > 300000;
      let { tris, fixes } = repair(raw, undefined, { quick: big });
      if (!fixes.after.watertight && !big) {
        // pieces that touch or overlap: close each shell on its own, then join them
        progress(0.6, 'joining shells');
        await engine();
        const parts = shells(tris).map(t => repair(t).tris);
        const u = unionShells(parts);
        if (u) {
          const rep = report(u.tris);
          // a join that loses most of the model is worse than the error: the result must fill the same box
          const b0 = bounds(raw), b1 = bounds(u.tris);
          const kept = [0, 1, 2].every(i => b1.hi[i] - b1.lo[i] >= 0.9 * (b0.hi[i] - b0.lo[i]));
          fixes = { ...fixes, shells: parts.length, droppedShells: u.dropped, keptBox: kept };
          if (rep.watertight && kept) { tris = u.tris; fixes = { ...fixes, shells: parts.length, droppedShells: u.dropped, bridged: u.bridged, after: rep }; }
        }
      }
      done({ tris, fixes, report: fixes.after }, [tris.buffer]);   // (the face map that was made here was never used)
    } else if (m.type === 'run') {
      const tool = tools[m.tool];
      if (!tool) throw new ToolError(`No tool called ${m.tool}.`);
      const out = await tool.run(m.tris, m.params, { progress, selection: m.selection || [] });
      const tris = out instanceof Float32Array ? out : out.tris;
      progress(0.98, 'checking');
      const rep = report(tris);
      if (!rep.watertight) {
        throw new ToolError(`Internal check failed: the result is ${describe(rep)}. Nothing was changed.`);
      }
      done({ tris, report: rep, notes: out.notes || [] }, [tris.buffer]);
    } else if (m.type === 'save') {
      const rep = report(m.tris);
      const bytes = writeMesh(m.tris, m.fmt, m.groups);
      const back = report(await readMesh('check.' + m.fmt, bytes.slice().buffer));
      if (back.triangles !== rep.triangles) throw new ToolError(`The ${m.fmt.toUpperCase()} data read back with ${back.triangles} triangles, not ${rep.triangles}, so it was not saved.`);
      done({ bytes }, [bytes.buffer]);
    } else if (m.type === 'check') {
      const rep = report(await readMesh(m.name, m.buf));
      done({ report: rep, text: describe(rep) });
    } else if (m.type === 'seed') {
      await engine();
      for (const it of m.items) seed(it.key, it.tris);
      done({});
    } else if (m.type === 'blob') {
      blobs.set(m.blobId, m.tris);
      done({});
    } else if (m.type === 'mesh') {
      await engine();
      const notes = [];
      const r = await partMesh(m.part, { blobs, tools, progress, notes });
      done({ key: r.key, tris: r.tris, volume: r.volume, open: !!r.open, notes }, [r.tris.buffer]);
    } else if (m.type === 'flatten') {
      await engine();
      progress(0.3, 'joining parts');
      const opts = { bridge: !!m.bridge };
      const tris = await flatten(m.parts, { blobs, tools, progress }, opts);
      done({ tris, thin: m.bridge || opts.open ? null : thinWall(report(tris)), bridged: opts.bridged || 0, open: opts.open }, [tris.buffer]);
    } else if (m.type === 'extras') {
      // a big part's feature lines, faults and picking tree, from the one copy the page sent
      const out = {}, transfer = [];
      if (m.edges || m.faults) {
        const w = weld(m.tris);   // (one weld for both)
        if (m.edges) { out.segs = featureEdges(m.tris, m.angle || 40, w); transfer.push(out.segs.buffer); }
        if (m.faults) { out.faults = faultEdges(m.tris, undefined, w); transfer.push(out.faults.segs.buffer); }
      }
      if (m.bvh) {
        // a search tree for picking a big part, built here so the page never stops for it
        const g = new BufferGeometry();
        g.setAttribute('position', new BufferAttribute(m.tris, 3));
        const data = MeshBVH.serialize(new MeshBVH(g), { cloneBuffers: false });
        out.bvh = { version: data.version, roots: data.roots, index: data.index };
        transfer.push(...data.roots, data.index.buffer);
      }
      done(out, transfer);
    } else if (m.type === 'split') {
      await engine();
      const r = await splitPart(m.part, { blobs, tools, progress }, m.axis, m.at);
      done(r, [r.a?.buffer, r.b?.buffer].filter(Boolean));
    } else if (m.type === 'extrude') {
      await engine();
      const tris = extrudeRings(m.rings, m.height);
      done({ tris }, [tris.buffer]);
    } else if (m.type === 'adj') {
      const adj = adjacency(m.tris);
      done({ adj }, [adj.buffer]);
    }
  } catch (err) {
    self.postMessage({ id, type: 'error', user: err instanceof ToolError, message: err instanceof ToolError ? err.message : `Internal error: ${err.message}` });
  }
}
