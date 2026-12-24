// The document: parts (recipes), stored meshes, and the step history. No DOM.
// Every change is one command holding the before and after of the top-level parts it
// touched, so undo is small (recipes, not meshes) and any part can be rolled back alone.
// Listeners hear every change, which is how the project folder journals each step.
import { Matrix4, Euler, Quaternion, Vector3 } from 'three';

const clone = o => JSON.parse(JSON.stringify(o));

/** What decides a part's shape in its own frame (not where it sits, not its name). */
export function shapeKey(p) {
  // steps run at the part's real size (kernel local), so with steps its scale is part of the shape
  const ops = p.ops?.length ? JSON.stringify(p.ops) + JSON.stringify((p.xform?.scale || [1, 1, 1]).map(Math.abs)) : '[]';
  if (p.kind === 'group' || p.kind === 'array') {
    // a plain group has no params, so its key is as it always was; a fit group's settings and
    // picked faces decide its shape, so they belong in the key; an array's counts and spacing too
    return (p.kind === 'array' ? 'a' : 'g') + (p.mode || '') + (p.params ? JSON.stringify(p.params) : '')
      + '[' + p.children.map(c => (c.hole ? 'h' : 's') + JSON.stringify(c.xform) + shapeKey(c)).join(',') + ']' + ops;
  }
  return p.kind + JSON.stringify(p.params || {}) + (p.blob || '') + ops;
}

/** Where each copy of an array goes, in the array's own frame, as matrices; the first is the
 *  part where it sits. Line: n copies, each (dx, dy, dz) on from the last. Grid: nx by ny, dx and
 *  dy apart. Ring: n copies turned about an upright axis through (cx, cy), spread evenly round a
 *  full turn, or over `angle` degrees with the last copy at the end of it. */
export function arrayPlaces(a) {
  const out = [];
  const whole = v => Math.max(1, Math.round(v || 1));
  if (a.mode === 'grid') {
    for (let j = 0; j < whole(a.ny); j++) for (let i = 0; i < whole(a.nx); i++) out.push(new Matrix4().makeTranslation(i * (a.dx || 0), j * (a.dy || 0), 0));
  } else if (a.mode === 'ring') {
    const n = whole(a.n), A = a.angle ?? 360;
    const step = Math.abs(Math.abs(A) - 360) < 1e-9 || n < 2 ? A / n : A / (n - 1);
    const c = new Matrix4().makeTranslation(a.cx || 0, a.cy || 0, 0), ci = new Matrix4().makeTranslation(-(a.cx || 0), -(a.cy || 0), 0);
    for (let i = 0; i < n; i++) out.push(c.clone().multiply(new Matrix4().makeRotationZ(i * step * Math.PI / 180)).multiply(ci));
  } else {
    for (let i = 0; i < whole(a.n); i++) out.push(new Matrix4().makeTranslation(i * (a.dx || 0), i * (a.dy || 0), i * (a.dz || 0)));
  }
  return out;
}
export const arrayCount = a => a.mode === 'grid' ? Math.max(1, Math.round(a.nx || 1)) * Math.max(1, Math.round(a.ny || 1)) : Math.max(1, Math.round(a.n || 1));
/** What makes a part's form: its shape, turn, scale and solid or hole. Not where it sits,
 *  its name, color, or whether it is hidden or locked. A part's history is its forms. */
export function formKey(p) {
  return shapeKey(p) + '|' + JSON.stringify(p.xform?.rot || []) + JSON.stringify(p.xform?.scale || []) + (p.hole ? 'h' : 's');
}
/** Top-level parts after one command, run forward (dir 1) or back (dir -1). */
function applyCmd(list, cmd, dir) {
  const parts = dir > 0 ? cmd.after : cmd.before;
  const order = dir > 0 ? cmd.afterOrder : cmd.beforeOrder;
  const map = new Map(list.map(p => [p.id, p]));
  for (const id of cmd.touched) { if (parts[id]) map.set(id, clone(parts[id])); else map.delete(id); }
  return order.map(id => map.get(id)).filter(Boolean);
}

export const IDENT = () => ({ pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] });

export function matrix(x) {
  const r = (x?.rot || [0, 0, 0]).map(d => (d * Math.PI) / 180);
  return new Matrix4().compose(new Vector3(...(x?.pos || [0, 0, 0])), new Quaternion().setFromEuler(new Euler(r[0], r[1], r[2], 'XYZ')),
    new Vector3(...(x?.scale || [1, 1, 1])));
}
export function xformOf(m) {
  const e = m.elements;
  const offDiag = Math.max(Math.abs(e[1]), Math.abs(e[2]), Math.abs(e[4]), Math.abs(e[6]), Math.abs(e[8]), Math.abs(e[9]));
  const r = v => Math.abs(v) < 1e-9 ? 0 : +v.toFixed(9);
  // pure axis-aligned scale/mirror + translation: keep rot [0,0,0] and exact signed scale
  if (offDiag < 1e-8) {
    return { pos: [e[12], e[13], e[14]].map(r), rot: [0, 0, 0], scale: [e[0], e[5], e[10]].map(r) };
  }
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  m.decompose(p, q, s);
  const eu = new Euler().setFromQuaternion(q, 'XYZ');
  return { pos: p.toArray().map(r), rot: [eu.x, eu.y, eu.z].map(a => r((a * 180) / Math.PI)), scale: s.toArray().map(r) };
}

/** Fast content id for a mesh (FNV-1a over the bytes), so a mesh is stored once. */
export function blobId(tris) {
  const b = new Uint8Array(tris.buffer, tris.byteOffset, tris.byteLength);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < b.length; i++) { h1 = Math.imul(h1 ^ b[i], 16777619); h2 = Math.imul(h2 ^ b[i], 2246822519); }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0') + '-' + tris.length;
}

export class Doc {
  constructor() {
    this.parts = [];
    this.blobs = new Map();
    this.history = [];      // commands
    this.at = 0;            // history[0..at) are applied
    this.seq = 1;
    this.listeners = new Set();
    this.names = {};
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const f of this.listeners) f(ev); }

  newId() { return 'p' + (this.seq++).toString(36); }
  nameFor(kind) {
    const n = (this.names[kind] = (this.names[kind] || 0) + 1);
    return kind[0].toUpperCase() + kind.slice(1) + ' ' + n;
  }

  /** {part, list, index, parent} anywhere in the tree. */
  find(id, list = this.parts, parent = null) {
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.id === id) return { part: p, list, index: i, parent };
      if (p.children) { const r = this.find(id, p.children, p); if (r) return r; }
    }
    return null;
  }
  top(id) { return this.parts.find(p => p.id === id) || null; }

  addBlob(tris) {
    const id = blobId(tris);
    if (!this.blobs.has(id)) { this.blobs.set(id, tris); this.emit({ type: 'blob', id, tris }); }
    return id;
  }

  // ---- commands ------------------------------------------------------------------------------
  /** Run fn(parts) on a working copy; record what changed at the top level as one step. */
  commit(label, fn, extra = null) {
    const beforeList = this.parts;
    const work = clone(this.parts);
    const ret = fn(work);
    const before = {}, after = {};
    const bMap = new Map(beforeList.map(p => [p.id, p])), aMap = new Map(work.map(p => [p.id, p]));
    const touched = [];
    for (const id of new Set([...bMap.keys(), ...aMap.keys()])) {
      const b = bMap.get(id), a = aMap.get(id);
      const bj = b ? JSON.stringify(b) : null, aj = a ? JSON.stringify(a) : null;
      if (bj !== aj) { touched.push(id); before[id] = b ? clone(b) : null; after[id] = a ? clone(a) : null; }
    }
    const beforeOrder = beforeList.map(p => p.id), afterOrder = work.map(p => p.id);
    if (!touched.length && beforeOrder.join() === afterOrder.join()) return ret;
    const cmd = { t: Date.now(), label, touched, before, after, beforeOrder, afterOrder, ...extra };
    this.history.length = this.at;           // a new step drops the redo branch
    this.history.push(cmd);
    this.at++;
    this.parts = work;
    this.emit({ type: 'cmd', cmd, names: { ...this.names } });
    return ret;
  }

  apply(cmd, dir) { this.parts = applyCmd(this.parts, cmd, dir); }

  /** Every part id inside a part, itself included. */
  idsIn(part) { return [part.id, ...(part.children || []).flatMap(c => this.idsIn(c))]; }

  /** A part's history: each form it has had, oldest first, as [{step (1-based into history),
   *  label, state}]. Moving it is not a new form; nor is a roll back through this history,
   *  so stepping back and forth keeps the same list. */
  formHistory(id) {
    const out = [];
    let cur = null;
    for (let i = 0; i < this.at; i++) {
      const c = this.history[i];
      if (!c.touched.includes(id)) continue;
      const s = c.after[id];
      if (!s) continue;   // don't reset cur across Group/Ungroup gaps so identical forms aren't duplicated
      const k = formKey(s);
      if (k !== cur && c.kind !== 'rollback') out.push({ step: i + 1, label: c.label, state: s, key: k });
      cur = k;
    }
    return out;
  }

  /** Top-level parts as they stood after the first t steps. */
  partsAt(t) {
    let parts = [];
    for (let i = 0; i < t; i++) parts = applyCmd(parts, this.history[i], 1);
    return parts;
  }

  /** Set one top-level part to an earlier state of itself, as one new step. */
  setPart(id, state, label) {
    return this.commit(label, parts => {
      const i = parts.findIndex(p => p.id === id);
      if (i >= 0) parts[i] = clone(state);
    });
  }

  undo() {
    if (!this.at) return null;
    const cmd = this.history[--this.at];
    this.apply(cmd, -1);
    this.emit({ type: 'undo', cmd });
    return cmd;
  }
  redo() {
    if (this.at >= this.history.length) return null;
    const cmd = this.history[this.at++];
    this.apply(cmd, 1);
    this.emit({ type: 'redo', cmd });
    return cmd;
  }

  /** The states one top-level part has been through, newest first: [{cmd, state}]. */
  partHistory(id) {
    const out = [];
    for (let i = this.at - 1; i >= 0; i--) {
      const c = this.history[i];
      if (c.touched.includes(id)) out.push({ cmd: c, state: c.after[id], before: c.before[id] });
    }
    return out;
  }

  /** Put one part back to how it was before a given step, leaving every other part alone. */
  rollbackPart(id, cmd) {
    const state = cmd.before[id];
    return this.commit(`Roll back ${state?.name || 'part'}: before "${cmd.label}"`, parts => {
      const i = parts.findIndex(p => p.id === id);
      if (state && i >= 0) parts[i] = clone(state);
      else if (state) parts.push(clone(state));
      else if (i >= 0) parts.splice(i, 1);
    });
  }

  // ---- edits ---------------------------------------------------------------------------------
  add(part, label) {
    const p = { id: this.newId(), name: this.nameFor(part.kind), xform: IDENT(), hole: false, ops: [], ...clone(part) };
    this.commit(label || `Add ${p.name}`, parts => parts.push(p));
    return p.id;
  }

  remove(ids) {
    const set = new Set(ids);
    this.commit(ids.length > 1 ? `Delete ${ids.length} parts` : `Delete ${this.top(ids[0])?.name || 'part'}`, parts => {
      for (let i = parts.length - 1; i >= 0; i--) if (set.has(parts[i].id)) parts.splice(i, 1);
    });
  }

  /** Change top-level parts in place: fn(part) per id. */
  update(ids, label, fn) {
    const set = new Set(ids);
    this.commit(label, parts => { for (const p of parts) if (set.has(p.id)) fn(p); });
  }

  /** Change one part anywhere in the tree, a group's child included. The step is recorded
   *  against the top-level part it sits in, so undo and a part's history work as ever. */
  updateChild(id, label, fn) {
    const walk = list => {
      for (const p of list) {
        if (p.id === id) { fn(p); return true; }
        if (p.children && walk(p.children)) return true;
      }
      return false;
    };
    this.commit(label, parts => walk(parts));
  }

  /** A fit group: the host first, then the parts cut back to the faces picked on it. */
  fit(hostId, insertIds, params) {
    const ids = [hostId, ...insertIds];
    if (ids.length < 2) return null;
    const id = this.newId();
    const what = insertIds.length > 1 ? `${insertIds.length} parts` : this.top(insertIds[0])?.name || 'a part';
    this.commit(`Fit ${what} into ${this.top(hostId)?.name || 'a part'}`, parts => {
      const set = new Set(ids);
      const by = new Map(parts.filter(p => set.has(p.id)).map(p => [p.id, p]));
      const kids = ids.map(x => by.get(x)).filter(Boolean);   // the host is children[0]
      const at = parts.findIndex(p => set.has(p.id));
      for (let i = parts.length - 1; i >= 0; i--) if (set.has(parts[i].id)) parts.splice(i, 1);
      parts.splice(at, 0, { id, name: this.nameFor('fit'), kind: 'group', mode: 'fit', params: clone(params),
        xform: IDENT(), hole: !!kids[0]?.hole, ops: [], children: kids });
    });
    return id;
  }

  /** One part repeated: an array part holding it, with the counts and spacing in params. */
  array(partId, params) {
    const id = this.newId();
    const src = this.top(partId);
    if (!src) return null;
    this.commit(`Array of ${src.name}`, parts => {
      const i = parts.findIndex(p => p.id === partId);
      const kid = parts[i];
      parts.splice(i, 1, { id, name: this.nameFor('array'), kind: 'array', params: clone(params), xform: IDENT(),
        hole: !!kid.hole, ...(kid.color ? { color: kid.color } : {}), ops: [], children: [kid] });
    });
    return id;
  }

  group(ids, mode = '') {
    if (ids.length < 2) return null;
    const id = this.newId();
    this.commit(`${mode === 'intersect' ? 'Intersect' : mode === 'hull' ? 'Hull of' : 'Group'} ${ids.length} parts`, parts => {
      const set = new Set(ids);
      const kids = parts.filter(p => set.has(p.id));
      const at = parts.findIndex(p => set.has(p.id));
      for (let i = parts.length - 1; i >= 0; i--) if (set.has(parts[i].id)) parts.splice(i, 1);
      const allHoles = kids.every(k => k.hole);
      // named for what it does: Group 1, Intersect 1, Hull 1
      parts.splice(at, 0, { id, name: this.nameFor(mode === 'intersect' || mode === 'hull' ? mode : 'group'), kind: 'group', mode, xform: IDENT(), hole: allHoles, ops: [], children: kids });
    });
    return id;
  }

  /** Groups and arrays back to loose parts, all of them as one step (one Ungroup press is one
   *  Ctrl+Z). A group's children keep their ids; an array's first copy keeps the part's id, the
   *  rest are new. Takes one id or a list; returns the ids of the pieces, in order. */
  ungroup(idOrIds, fixPart = null) {
    const want = (Array.isArray(idOrIds) ? idOrIds : [idOrIds]).map(id => this.top(id))
      .filter(g => g && (g.kind === 'group' || g.kind === 'array'));
    if (!want.length) return [];
    const reid = p => ({ ...p, id: this.newId(), children: p.children?.map(reid) });
    // new ids and names are settled before the step, so the step itself is plain data
    const pieces = new Map(want.map(g => {
      if (g.kind === 'group') return [g.id, null];
      const kid = g.children[0];
      return [g.id, arrayPlaces(g.params).map((m4, k) => {
        const c = k ? reid(clone(kid)) : clone(kid);
        if (k) c.name = `${kid.name} ${k + 1}`;
        return { c, m4 };
      })];
    }));
    const ids = [];
    const label = want.length > 1 ? `Ungroup ${want.length} groups` : `Ungroup ${want[0].name}`;
    this.commit(label, parts => {
      for (const g of want) {
        const i = parts.findIndex(p => p.id === g.id);
        const gm = matrix(parts[i].xform);
        const made = g.kind === 'group'
          ? parts[i].children.map(c => ({ ...c, xform: xformOf(gm.clone().multiply(matrix(c.xform))) }))
          : pieces.get(g.id).map(({ c, m4 }) => ({ ...c, xform: xformOf(gm.clone().multiply(m4).multiply(matrix(g.children[0].xform))) }));
        if (fixPart) for (const c of made) fixPart(c);
        ids.push(...made.map(c => c.id));
        parts.splice(i, 1, ...made);
      }
    });
    return ids;
  }
  /** An array back to loose parts (same as ungroup). */
  explode(id) { return this.ungroup(id); }

  duplicate(ids, offset = [0, 0, 0]) {
    const set = new Set(ids), out = [];
    const reid = p => ({ ...p, id: this.newId(), children: p.children?.map(reid) });
    this.commit(ids.length > 1 ? `Duplicate ${ids.length} parts` : `Duplicate ${this.top(ids[0])?.name || 'part'}`, parts => {
      for (const p of parts.filter(q => set.has(q.id))) {
        const c = reid(clone(p));
        c.name = p.name.replace(/( copy( \d+)?)?$/, ' copy');
        c.xform.pos = c.xform.pos.map((v, k) => v + offset[k]);
        parts.push(c);
        out.push(c.id);
      }
    });
    return out;
  }

  /** Parts from another project (a .wt3d), added as one step with fresh ids. */
  importParts(parts, blobs, label) {
    for (const [id, tris] of blobs) if (!this.blobs.has(id)) { this.blobs.set(id, tris); this.emit({ type: 'blob', id, tris }); }
    const reid = p => ({ ...p, id: this.newId(), children: p.children?.map(reid) });
    const out = [];
    this.commit(label, list => { for (const p of parts) { const c = reid(clone(p)); list.push(c); out.push(c.id); } });
    return out;
  }

  // ---- saving -----------------------------------------------------------------------------
  /** The whole state as plain data (blobs listed by id; their bytes are stored separately). */
  snapshot() {
    return { version: 1, seq: this.seq, names: this.names, parts: clone(this.parts), blobs: [...this.blobs.keys()],
      history: this.history.slice(0, this.at), at: this.at };
  }
  load(s, blobs) {
    this.parts = s.parts; this.seq = s.seq; this.names = s.names || {};
    this.history = s.history || []; this.at = s.at ?? this.history.length;
    this.blobs = blobs || new Map();
  }
  /** Replay a journal line written by the project folder. */
  replay(ev) {
    if (ev.type === 'cmd') {
      this.history.length = this.at;
      this.history.push(ev.cmd);
      this.at++;
      this.apply(ev.cmd, 1);
      const m = /^p([0-9a-z]+)$/;
      for (const id of Object.keys(ev.cmd.after)) { const k = m.exec(id); if (k) this.seq = Math.max(this.seq, parseInt(k[1], 36) + 1); }
      if (ev.names) this.names = ev.names;
    } else if (ev.type === 'undo') { if (this.at) this.apply(this.history[--this.at], -1); }
    else if (ev.type === 'redo') { if (this.at < this.history.length) this.apply(this.history[this.at++], 1); }
    else if (ev.type === 'names') this.names = ev.names;
  }
}
