// The document and the view kept in step: refresh, selection, undo and redo, a fresh document.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import { Doc, shapeKey } from '../doc.js';
import { askForFolder, updateHeader } from './files.js';
import { endPast, pastHideOthers, renderInspector } from './inspector.js';
import { cancelPlace, endFaceSnap, endLayFlat, facePlane, renderParts, set_facePlane } from './parts.js';
import { drawing, renderPathFly, stopPath } from './path.js';
import { pool, sendBlobs, shortErr } from './pool.js';
import { busyCheck, status } from './shell.js';
import { building, fileName, holdView, lastDup, meshes, project, projectAsked, ready, set_fileName, set_lastDup, set_project, set_projectAsked } from './state.js';
import { cancelStep, endScene } from './steps.js';
import { frame } from './frame3d.js';
import { dropHint, measureOn, setMeasure, viewer } from './viewtools.js';
import { cancelWrap, wrap, wrapPick } from './wrap.js';


// ---- state --------------------------------------------------------------------------------
export let doc = new Doc();
export let sel = [];                  // selected top-level part ids

// ---- document changes ----------------------------------------------------------------------
export let rewound = [];   // Ctrl+Z steps back with parts selected: [{ steps: [{ i: history index, ids }] }], newest last (see undo)
export function bindDoc() {
  rewound = [];
  const v = document.getElementById('view');
  if (v) v.doc = doc;   // for the browser tests
  doc.on(rewoundFollows);
  doc.on(ev => {
    if (ev.type === 'cmd' && !project && !projectAsked) { set_projectAsked(true); setTimeout(askForFolder, 0); }
    refresh();
  });
}

// Edits can come faster than builds (a size typed, then another while the first builds), and each
// one starts a refresh. A refresh builds only what the part still is when its turn comes: a part
// changed since is left to the refresh that change started, a build already under way for the
// same shape is waited on rather than sent again, and a result for a shape the part no longer has
// is dropped. Each part counts the refreshes building it; its stripes and its held stretched view
// go when the last is done. (Every intermediate shape was built, and the first finished build
// showed the old size and undid the held view.)
const inFlight = new Map();   // part id -> { key, job } of the build under way
const builds = new Map();     // part id -> refreshes building it
// moves, hides and holes show at once; while anything builds, parts it replaces stay shown
// (striped, not pickable) so nothing blinks out and nothing busy gets clicked
const busyNow = () => [...building, ...(building.size ? viewer.kept : [])].filter(id => !holdView.has(id));
/** The view as the meshes in hand are now; a part still building keeps its held stretched view. */
export function showMeshes() {
  viewer.sync(doc.parts, meshes, building.size > 0);
  for (const [id, x] of holdView) viewer.setXform(id, x);
  viewer.setBusy(busyNow());
  busyCheck();
}
/** Bring meshes, view, lists and inspector up to date with the doc. */
export async function refresh() {
  endPast(false);   // any change to the model ends the history view
  sel = sel.filter(id => doc.top(id));
  renderParts();
  renderInspector();
  updateHeader();
  dropHint.style.display = doc.parts.length ? 'none' : '';
  for (const p of doc.parts) {   // meshes already in hand (a placed shape's ghost)
    const k = shapeKey(p), r = ready.get(k);
    if (r && meshes.get(p.id)?.key !== k) { meshes.set(p.id, { key: k, tris: r.tris, volume: r.volume, open: false }); ready.delete(k); }
  }
  const need = doc.parts.filter(p => meshes.get(p.id)?.key !== shapeKey(p));
  for (const p of need) { builds.set(p.id, (builds.get(p.id) || 0) + 1); building.add(p.id); }
  for (const id of holdView.keys()) if (!need.some(p => p.id === id)) holdView.delete(id);
  showMeshes();
  if (!need.length) return;
  const finished = id => {
    const n = (builds.get(id) || 1) - 1;
    if (n > 0) { builds.set(id, n); return; }
    builds.delete(id); building.delete(id); holdView.delete(id);
  };
  // (only the meshes these parts are made from; the rest wait until a part needs them)
  try { await sendBlobs(need); } catch { /* each build below reports its own failure */ }
  // while a project opens (many parts), the view fills in as parts arrive, not all at the end
  let shownAt = performance.now();
  for (const p of need) {
    const key = shapeKey(p), now = () => { const q = doc.top(p.id); return !!q && shapeKey(q) === key; };
    if (!now() || meshes.get(p.id)?.key === key) { finished(p.id); continue; }
    let f = inFlight.get(p.id);
    if (!f || f.key !== key) {
      f = { key, job: pool.call('kern', { type: 'mesh', part: p }, [], (fr, t) => status(`${p.name}: ${t}...`)) };
      inFlight.set(p.id, f);
    }
    const mine = () => inFlight.get(p.id) === f && (inFlight.delete(p.id), true);   // the first to hear of it reports it
    try {
      const r = await f.job;
      const first = mine();
      if (first && now() && meshes.get(p.id)?.key !== key) meshes.set(p.id, { key, tris: r.tris, volume: r.volume, open: r.open });
    } catch (err) {
      if (mine() && now()) status(`${p.name}: ${shortErr(err.message)}`, true);
    }
    finished(p.id);
    if (performance.now() - shownAt > 200) { showMeshes(); shownAt = performance.now(); }
  }
  for (const id of [...meshes.keys()]) if (!doc.find(id)) meshes.delete(id);
  showMeshes();
  renderParts();
  renderInspector();
}

export let alignLit = false;   // L: the Align buttons lit (several parts selected); a new selection puts it out
export function setSel(ids) {
  if (ids.length !== sel.length || ids.some((id, i) => id !== sel[i])) alignLit = false;
  endPast(false);
  if (facePlane && !(ids.length === 1 && ids[0] === facePlane.id)) set_facePlane(null);
  // another part picked while text is being wrapped: the wrap is let go (its text comes back flat)
  if ((wrap || wrapPick) && !(ids.length === 1 && ids[0] === (wrap?.id || wrapPick))) { cancelWrap(); status('Wrap cancelled: another part was selected.'); }
  sel = ids.filter(id => doc.top(id));
  viewer.select(sel);
  viewer.solo(pastHideOthers && sel.length ? [...sel] : null);   // Hide other parts follows the selection
  renderParts();
  renderInspector();
  if (drawing && (drawing.tool === 'frame' || drawing.tool === 'pointer')) renderPathFly();   // Edit frame follows the selection
}

// ---- undo -----------------------------------------------------------------------------------
// Ctrl+Z and Ctrl+Shift+Z: with parts selected, only they go back or forward; with none, the
// whole model does (the last change, whatever it touched).
// A step back takes every selected part back by one change of its own, all at once (two parts
// moved one after the other both go back a move, not the later one all the way first): each finds
// the last change that touched it and not yet stepped back, and is put as it was before it, all as
// one new step (marked rewind, so the next Ctrl+Z looks past it). Parts such a change made or
// removed (a group, its members) go with it, so nothing goes missing. A step forward puts the parts
// of the last step back as those changes left them. A new change to a part drops its steps forward.
export function docUndo() { cancelStep(); const c = doc.undo(); if (c) status(`Undone: ${c.label}.`); }
export function docRedo() { cancelStep(); const c = doc.redo(); if (c) status(`Redone: ${c.label}.`); }
export function rewindIds(c, want) {
  // the selected parts the change touched, and any it made or removed
  return c.touched.filter(id => want.has(id) || !c.before[id] || !c.after[id]);
}
export function setStates(label, states) {
  doc.commit(label, parts => {
    for (const [id, st] of states) {
      const i = parts.findIndex(p => p.id === id);
      if (st && i >= 0) parts[i] = structuredClone(st);
      else if (st) parts.push(structuredClone(st));
      else if (i >= 0) parts.splice(i, 1);
    }
  }, { kind: 'rollback', rewind: true });
}
// A change that made or removed parts (Group, Ungroup, Intersect, Delete, Paste, an array) is taken
// back whole, and only while every part it touched is still exactly as it left it: then putting
// back its "before" can neither leave a piece loose and inside a group at once nor lose a later
// change. Otherwise the selected parts stop there and the status says which part changed since.
const changesParts = c => c.touched.some(id => !c.before[id] || !c.after[id]);
const asLeft = (c, id) => {
  const now = doc.top(id);
  return c.after[id] ? !!now && JSON.stringify(now) === JSON.stringify(c.after[id]) : !now;
};
export function undo() {
  const want = new Set(sel);
  if (!want.size) { docUndo(); return; }
  // if the very last history step purely created the currently selected part(s), undo it directly
  // so Add A -> Add B -> Ctrl+Z -> Ctrl+Z removes B then A cleanly without leaving an orphaned rewind
  if (!rewound.length && doc.at > 0) {
    const tip = doc.history[doc.at - 1];
    if (!tip.rewind && tip.touched.length === want.size && tip.touched.every(id => !tip.before[id] && want.has(id))) {
      docUndo();
      return;
    }
  }
  cancelStep();
  viewer.setNested([]);
  const done = new Set(rewound.flatMap(r => r.steps.flatMap(s => s.ids.map(id => `${s.i}:${id}`))));
  const steps = [], states = new Map();
  let blocked = null;
  for (const id of want) {
    if (states.has(id)) continue;   // already taken back with another part's change
    for (let i = doc.at - 1; i >= 0; i--) {
      const c = doc.history[i];
      if (c.rewind || !c.touched.includes(id) || done.has(`${i}:${id}`)) continue;
      if (changesParts(c)) {
        // taken back already with another selected part, or it shares a part with one taken back
        // this press: that one goes first, this one on the next Ctrl+Z (the part keeps its place)
        if (c.touched.some(x => states.has(x))) break;
        const moved = c.touched.find(x => !asLeft(c, x));
        if (moved) { blocked = { c, moved }; break; }
        const ids = c.touched;
        for (const x of ids) states.set(x, c.before[x]);
        steps.push({ i, ids });
        break;
      }
      const ids = rewindIds(c, new Set([id])).filter(x => !states.has(x));
      for (const x of ids) states.set(x, c.before[x]);
      steps.push({ i, ids });
      break;
    }
  }
  if (!steps.length) {
    if (blocked) {
      const name = doc.find(blocked.moved)?.part.name || blocked.c.before[blocked.moved]?.name || 'a part';
      status(`Cannot step back past "${blocked.c.label}": ${name} changed after it. Click empty space, then Ctrl+Z undoes everything in order.`);
    } else status('Nothing earlier for the selected part' + (want.size > 1 ? 's.' : '.'));
    return;
  }
  const labels = [...new Set(steps.map(s => doc.history[s.i].label))];
  setStates(`Step back ${states.size > 1 ? states.size + ' parts' : doc.find([...states.keys()][0])?.part.name || 'part'}: before "${labels.join('", "')}"`, [...states]);
  rewound.push({ steps });
  // keep going from here: the parts as they now stand stay selected (a group put back by
  // taking back an Ungroup is selected in place of its pieces), so the next Ctrl+Z goes on
  const back = [...states].filter(([x, s]) => s && doc.top(x)).map(([x]) => x);
  setSel([...new Set([...sel.filter(id => doc.top(id)), ...back])]);
  status(`Stepped back: before "${labels.join('", "')}" (only the selected part${want.size > 1 ? 's' : ''}).`);
}
export function redo() {
  const want = new Set(sel);
  if (!want.size) {
    if (doc.at < doc.history.length) { docRedo(); return; }
    if (rewound.length) {
      const r = rewound.pop();
      const ids = r.steps.flatMap(s => s.ids);
      const labels = [...new Set(r.steps.map(s => doc.history[s.i].label))];
      setStates(`Step forward: "${labels.join('", "')}" again`, r.steps.flatMap(s => s.ids.map(id => [id, doc.history[s.i].after[id]])));
      setSel(ids.filter(id => doc.top(id)));
      status(`Stepped forward: "${labels.join('", "')}" again.`);
      return;
    }
    docRedo();
    return;
  }
  cancelStep();
  for (let k = rewound.length - 1; k >= 0; k--) {
    const r = rewound[k], ids = r.steps.flatMap(s => s.ids);
    if (!ids.some(id => want.has(id))) continue;
    rewound.splice(k, 1);
    const labels = [...new Set(r.steps.map(s => doc.history[s.i].label))];
    setStates(`Step forward: "${labels.join('", "')}" again`, r.steps.flatMap(s => s.ids.map(id => [id, doc.history[s.i].after[id]])));
    setSel([...new Set([...sel.filter(id => doc.top(id)), ...ids.filter(id => doc.top(id))])]);
    status(`Stepped forward: "${labels.join('", "')}" again.`);
    return;
  }
  status('Nothing later for the selected part' + (want.size > 1 ? 's.' : '.'));
}
// a new change to a part drops its steps forward; a whole-model undo or redo drops them all
// (bound with each model, in bindDoc)
export function rewoundFollows(ev) {
  if (ev.type === 'cmd' && !ev.cmd.rewind) rewound = rewound.filter(r => !r.steps.some(s => s.ids.some(id => ev.cmd.touched.includes(id))));
  else if (ev.type === 'undo' || ev.type === 'redo') rewound = [];
}

export function resetDoc() {
  // every mode the last model had open ends with it: steps, scene tools, wrap, placing, lay
  // flat, snap, measure, the history view, the path and its 3D frame
  cancelStep();
  endScene();
  cancelWrap();
  cancelPlace();
  endLayFlat();
  endFaceSnap();
  if (measureOn) setMeasure(false);
  endPast(false);
  if (drawing) stopPath();
  Object.assign(frame, { verts: [], edges: [], cur: null, mode: 'draw', faces: [], faceCur: [], hist: [], open: [], plate: false, lock: null });
  viewer.setFrame({});
  set_facePlane(null);
  holdView.clear();
  project?.detach?.();
  set_project(null);
  doc = new Doc();
  bindDoc();
  meshes.clear();
  sel = [];
  set_lastDup(null);
  set_projectAsked(false);
  set_fileName(null);
}
export function set_alignLit(v) { alignLit = v; }

export function start1() {
bindDoc();
}
