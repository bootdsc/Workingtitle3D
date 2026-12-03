// The workers: io (files, checks), kern (part meshes and their cache), cad (STEP, on demand).
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import workerSrc from 'virtual:worker-src';
import { doc } from './docsync.js';
import { busyCheck } from './shell.js';


// ---- workers ------------------------------------------------------------------------------
// "io" reads, writes and checks files; "kern" builds part meshes and keeps their cache;
// "cad" reads STEP, started only when needed (its reader is large).
export class Pool {
  constructor() {
    this.url = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));
    this.jobs = new Map();
    this.seq = 0;
    this.w = { io: this.spawn('io'), kern: this.spawn('kern') };
  }
  spawn(kind) {
    // the STEP worker's source sits in the page as text (see build.mjs), read the first time a
    // STEP file opens; the page's own script never holds it
    if (kind === 'cad') this.cadUrl ||= URL.createObjectURL(new Blob([document.getElementById('cadworker').textContent], { type: 'text/javascript' }));
    const w = new Worker(kind === 'cad' ? this.cadUrl : this.url);
    w.onmessage = e => this.msg(e.data);
    w.onerror = e => {
      e.preventDefault();
      this.failAll(kind, new Error(`Internal error in the worker: ${e.message || 'it stopped'}`));
      this.w[kind] = this.spawn(kind);
      if (kind === 'kern') sentBlobs.clear();
    };
    return w;
  }
  failAll(kind, err) { for (const [id, j] of this.jobs) if (j.kind === kind) { this.jobs.delete(id); j.rej(err); } busyCheck(); }
  call(kind, msg, transfer = [], onProgress = null) {
    const id = ++this.seq;
    const t0 = performance.now();
    if (!this.w[kind]) this.w[kind] = this.spawn(kind);
    // handing meshes over is housekeeping: no busy bar for it, and it never counts as heavy work
    const chore = msg.type === 'blob' || msg.type === 'seed' || msg.type === 'extras';
    const p = new Promise((res, rej) => {
      this.jobs.set(id, { kind, res, rej, onProgress, chore }); busyCheck();
      this.w[kind].postMessage({ ...msg, id }, transfer);
    });
    // A browser keeps a worker's peak memory (and the solid engine's never shrinks), so a
    // worker that has done heavy work is replaced once idle. The new modeller is not refilled
    // up front (with big models that refill was itself heavy work, so it restarted again and
    // again, twice a second); meshes go over again only when a build needs them.
    p.finally(() => { if (!chore && (kind !== 'kern' || performance.now() - t0 > 3000)) this.recycleSoon(kind); }).catch(() => {});
    return p;
  }
  recycleSoon(kind) {
    clearTimeout(this.timers?.[kind]);
    (this.timers ||= {})[kind] = setTimeout(() => {
      if ([...this.jobs.values()].some(j => j.kind === kind)) { this.recycleSoon(kind); return; }
      this.w[kind].terminate();
      if (kind === 'cad') { this.w.cad = null; return; }   // started again when next needed
      this.w[kind] = this.spawn(kind);
      if (kind === 'kern') sentBlobs.clear();
    }, 1500);
  }
  msg(d) {
    const j = this.jobs.get(d.id);
    if (!j) return;
    if (d.type === 'progress') { j.onProgress?.(d.frac, d.text); return; }
    this.jobs.delete(d.id); busyCheck();
    if (d.type === 'done') j.res(d); else j.rej(Object.assign(new Error(d.message), { user: d.user }));
  }
}
export let pool;
export const sentBlobs = new Set();
/** An error short enough for one line; an internal one names what to try. */
export function shortErr(msg) {
  if (/Invalid array length|out of memory|Array buffer allocation failed|maximum size exceeded/i.test(msg)) return 'Too big for memory at this detail: try a larger Detail value.';
  if (/^Internal error/.test(msg)) return 'Internal error. ' + msg.replace(/^Internal error:\s*/, '').split(/[.\n]/)[0] + '.';
  return msg;
}

/** Hand the solid worker the stored meshes it does not have yet: those the given parts are made
 *  from (any depth of group), or all of them. Each goes as a copy handed over, not copied again
 *  on the way (the page keeps its own); one the worker never got is sent again next time. */
export async function sendBlobs(parts = null) {
  let want = null;
  if (parts) {
    want = new Set();
    const walk = p => { if (p.blob) want.add(p.blob); for (const c of p.children || []) walk(c); };
    parts.forEach(walk);
  }
  for (const [id, tris] of doc.blobs) {
    if (sentBlobs.has(id) || (want && !want.has(id))) continue;
    sentBlobs.add(id);
    const copy = tris.slice();
    try { await pool.call('kern', { type: 'blob', blobId: id, tris: copy }, [copy.buffer]); } catch (err) { sentBlobs.delete(id); throw err; }
  }
}

export function start1() {
pool = new Pool();
}
