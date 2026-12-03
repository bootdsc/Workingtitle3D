// Tool steps on one part, and scene tools (Fit, Connect) that pick across parts.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import { shapeKey, IDENT } from '../doc.js';
import { smoothRegion } from '../meshcheck.js';
import { doc, setSel } from './docsync.js';
import { faceRegion, stepBounds, wallRegion } from './geom.js';
import { showHandles } from './handles.js';
import { renderInspector, whenFree } from './inspector.js';
import { worldFace } from './parts.js';
import { pool, sendBlobs, shortErr } from './pool.js';
import { status, stepCard } from './shell.js';
import { meshes, ready } from './state.js';
import { viewer } from './viewtools.js';
const { h, button, card, errorLine, mm } = ui;

export let step = null;               // a tool step being set up: {tool, params, partId, face, previewKey}
export let sceneStep = null;   // a scene tool in progress (see startScene)

// ---- tool steps -----------------------------------------------------------------------------
export function startStep(t, partId) {
  cancelStep();
  endScene();
  const p = doc.top(partId);
  if (!p) return;
  if (p.locked) { status(`${p.name} is locked (Ctrl+L).`); return; }
  if (t.appliesTo && !t.appliesTo(p)) { status(t.notFor?.(p) || `${t.title} does not work on this part.`); return; }
  step = { tool: t, partId, params: structuredClone(t.defaults || {}), face: null, seq: 0 };
  viewer.setHandles(null);
  const body = h('div'), statusEl = h('div'), prog = h('div', { class: 'prog', style: 'display:none' }, h('i'));
  const applyBtn = button('Apply', () => applyStep(), { go: true });
  const row = h('div', { class: 'row' }, button('Preview', () => previewStep()), applyBtn, button('Cancel', () => cancelStep()));
  stepCard.replaceChildren(ui.tip(card(`${t.title}: ${p.name}`, body, statusEl, prog, row), t.blurb || ''));
  renderInspector();
  stepCard.scrollIntoView({ block: 'nearest' });
  const m = meshes.get(partId);
  const lb = m ? stepBounds(p, m) : null;
  const api = {
    params: step.params, ui,
    set(k, v) { step.params[k] = v; stepChanged(); },
    model: () => lb && { bounds: lb, triangles: m.tris.length / 9 },
    selection: () => step?.face,
    clearSelection: () => { step.face = null; step.walls = []; viewer.setFacePick(null); stepChanged(); },
    // for tools that pick their own faces (an Auto button): the part's triangles in its own
    // frame, and a pick of [{ tri, tag, flat }] that replaces the faces picked so far
    mesh: () => m?.tris,
    pickFaces: list => { if (step?.partId === partId) setStepFaces(list); },
    preview: () => previewStep(),
  };
  step.ui = { body, statusEl, prog, applyBtn, hooks: t.panel(body, api) || {} };
  status(t.needsFace ? `${t.title}: click a face on ${p.name} if the step needs one.` : `${t.title}: set it up, then Preview or Apply.`);
  stepChanged();
}

export function stepProblem() {
  if (!step) return null;
  const m = meshes.get(step.partId), p = doc.top(step.partId);
  return step.tool.validate?.(step.params, { model: m && p && { bounds: stepBounds(p, m) }, selection: step.face }) || null;
}
export function stepChanged() {
  if (!step) return;
  viewer.preview(step.partId, null);
  // the preview is gone: a status bar still saying "preview ready" would be a lie
  if (step.previewed && !step.tool.live) status(`${step.tool.title}: settings changed. Preview or Apply to see them.`);
  step.previewed = false;
  step.ui.hooks.update?.();
  const p = stepProblem();
  const ui0 = step.ui;
  whenFree(() => ui0.statusEl.replaceChildren(...(!p ? [] : p.wait ? [h('div', { class: 'note' }, p.wait)] : [errorLine(p)])));
  // the panel note can sit below a long panel, out of sight: the status bar always shows
  if (p?.wait) status(`${step.tool.title}: ${p.wait}`);
  step.ui.applyBtn.disabled = !!p;
  if (step.tool.live && !p) { clearTimeout(step.timer); step.timer = setTimeout(previewStep, 200); }
}
export function stepOp() {
  const op = { tool: step.tool.id, params: structuredClone(step.params) };
  if (step.face?.segs) op.sel = { segs: step.face.segs };
  else if (step.face?.faces) op.sel = { faces: step.face.faces.map(r => ({ normal: r.normal, d: r.d, point: r.point, ...(r.tag ? { tag: r.tag } : {}), ...(r.smooth ? { smooth: true } : {}) })) };
  else if (step.face) op.sel = { normal: step.face.normal, d: step.face.d, point: step.face.point, ...(step.face.smooth ? { smooth: true } : {}) };
  return op;
}
export async function previewStep() {
  if (!step) return;
  const bad = stepProblem();
  if (bad) { status(`${step.tool.title}: ${bad.wait || bad}`, !bad.wait); return; }   // never a silent Preview
  const my = ++step.seq, s = step;
  const p = doc.top(s.partId);
  const part = { ...p, ops: [...(p.ops || []), stepOp()] };
  whenFree(() => { if (my === s.seq) s.ui.prog.style.display = ''; });
  s.running = (s.running || 0) + 1;
  try {
    await sendBlobs();
    const r = await pool.call('kern', { type: 'mesh', part }, [], (f, t) => { if (step === s && my === s.seq) { s.ui.prog.firstChild.style.width = `${Math.round(f * 100)}%`; status(`${s.tool.title}: ${t}...`); } });
    if (step !== s || my !== s.seq) return;
    meshes.set('preview', { key: shapeKey(part), tris: r.tris, volume: r.volume, open: r.open });
    viewer.preview(s.partId, r.tris);
    s.previewed = true;
    whenFree(() => s.ui.statusEl.replaceChildren(...(r.notes || []).map(t => h('div', { class: 'note' }, t))));
    status(`${s.tool.title}: preview ready. ${(r.notes || []).join(' ')} Apply keeps it.`);
  } catch (err) {
    if (step === s) { const m = shortErr(err.message); whenFree(() => s.ui.statusEl.replaceChildren(ui.tip(errorLine(m), err.message))); status(`${s.tool.title} did not finish.`, true); }   // the reason is in the panel, once
  } finally {
    s.running--;
    if (step === s) whenFree(() => { if (my === s.seq) s.ui.prog.style.display = 'none'; });
  }
}
export async function applyStep() {
  if (!step || stepProblem()) return;
  const s = step;
  // a live preview due from the last keystroke would start after this one and make it give up,
  // leaving Apply undone: drop the timer, and try again if one already running took over
  clearTimeout(s.timer);
  for (let k = 0; k < 3 && step === s && !s.previewed; k++) await previewStep();
  if (step !== s || !s.previewed) return;
  const op = stepOp();
  const p = doc.top(s.partId);
  const pre = meshes.get('preview');
  cancelStep();
  // the preview already is the new mesh: hand it over so nothing is rebuilt
  if (pre) meshes.set(p.id, { ...pre, key: shapeKey({ ...p, ops: [...(p.ops || []), op] }) });
  doc.update([p.id], `${s.tool.title} on ${p.name}`, q => { q.ops = [...(q.ops || []), op]; });
  status(`${s.tool.title} added to ${p.name} as step ${doc.top(p.id).ops.length}.`);
}
export function cancelStep() {
  if (!step) return;
  viewer.preview(step.partId, null);
  viewer.setFacePick(null);
  clearTimeout(step.timer);
  step = null;
  showHandles();
  meshes.delete('preview');
  stepCard.replaceChildren();
}
export function pickStepFace(face) {
  const m = meshes.get(step.partId);
  if (!m || face < 0) return;
  const region = stepRegion(m.tris, face);
  if (step.tool.multiFace) {
    // many faces: a click adds the face under it, or takes it away if it is already picked. A
    // tool with face kinds (faceTag) tags each face with the kind set in its panel; clicking a
    // picked face with the other kind changes its kind
    const list = step.face?.faces || [];
    const had = list.findIndex(r => r.tris.includes(face));
    const tag = step.tool.faceTag?.(step.params);
    if (had >= 0 && tag && list[had].tag !== tag) list[had].tag = tag;
    else if (had >= 0) list.splice(had, 1);
    else list.push(tag ? { ...region, tag } : region);
    showStepFaces(list);
    status(list.length ? `${list.length} face${list.length > 1 ? 's' : ''} picked. Click a face again to drop it.` : 'No face picked.');
    stepChanged();
    return;
  }
  step.face = region;
  viewer.setFacePick(step.partId, region.tris);
  status(`Face picked: ${mm(region.area)} mm2.`);
  stepChanged();
}

// ---- Scene tools: faces picked on any parts, not a step on one part -------------------------
// A scene tool (src/tools/connect, src/tools/fit): its card sits where a step's does, clicks
// pick faces on any part (clicking one again drops it), Preview shows the result as a mesh that
// is no part yet, and Apply commits it. The tool's makePart(picks, params, get) says what is
// built; with consumes it replaces the picked parts with one group, else it is added as a new
// part. (sceneStep is declared by stepCard, near the top: the inspector reads it before this
// runs.)
export function startScene(t) {
  cancelStep();
  endScene();
  sceneStep = { tool: t, params: structuredClone(t.defaults), picks: [], seq: 0 };
  viewer.setHandles(null);   // the size handles sit on face middles, where the clicks go
  const body = h('div'), statusEl = h('div'), prog = h('div', { class: 'prog', style: 'display:none' }, h('i'));
  const applyBtn = button('Apply', () => applyScene(), { go: true });
  const row = h('div', { class: 'row' }, button('Preview', () => previewScene()), applyBtn, button('Cancel', () => { endScene(); status(`${t.title} cancelled.`); }));
  stepCard.replaceChildren(ui.tip(card(t.title, body, statusEl, prog, row), t.blurb || ''));
  renderInspector();
  stepCard.scrollIntoView({ block: 'nearest' });
  const api = {
    params: sceneStep.params, ui,
    set(k, v) { sceneStep.params[k] = v; sceneChanged(); },
    count: () => sceneStep?.picks.length || 0,
    parts: () => new Set(sceneStep?.picks.map(q => q.id)).size,
    state: () => sceneState(),
    preview: () => previewScene(),
  };
  sceneStep.ui = { body, statusEl, prog, applyBtn, hooks: t.panel(body, api) || {} };
  sceneChanged();
  status(`${t.title}: ${t.pickHint || 'click faces on any parts'}.`);
}
/** The picked parts in pick order: the first is the one a fit goes into, the second the one
 *  fitted. Panels read it to say what is picked and what is still wanted. */
export function sceneState() {
  const picks = sceneStep?.picks || [];
  const ids = [...new Set(picks.map(q => q.id))];
  const name = i => (ids[i] ? doc.top(ids[i])?.name || null : null);
  return { host: name(0), insert: name(1), faces: picks.filter(q => q.id === ids[0]).length, parts: ids.length, count: picks.length };
}
export function endScene() {
  if (!sceneStep) return;
  sceneStep = null;
  viewer.showTemp(null);
  viewer.setFacePicks([]);
  stepCard.replaceChildren();
  showHandles();
  renderInspector();   // the card may have been the only thing the panel was showing
}
export function sceneChanged() {
  if (!sceneStep) return;
  viewer.showTemp(null);
  sceneStep.mesh = null;
  sceneStep.ui.hooks.update?.();
  const t = sceneStep.tool, ui0 = sceneStep.ui, s = sceneState();
  const okNow = s.count >= (t.minPicks || 2) && s.parts >= (t.minParts || 1);
  whenFree(() => ui0.statusEl.replaceChildren(...(okNow ? [] : [h('div', { class: 'note' }, t.waiting || 'Pick two faces or more.')])));
  ui0.applyBtn.disabled = !okNow;
}
export function pickSceneFace(id, face) {
  const t = sceneStep.tool;
  if (sceneStep.running) { status(`${t.title} is working: the picked faces are locked until it finishes.`); return; }
  const had = sceneStep.picks.findIndex(q => q.id === id && q.tris.includes(face));
  if (had >= 0) sceneStep.picks.splice(had, 1);
  else {
    const F = worldFace(id, face, !!t.smoothFaces);
    if (!F) return;
    let area = 0;
    for (let i = 0; i < F.pts.length; i += 3) area += F.pts[i + 1].clone().sub(F.pts[i]).cross(F.pts[i + 2].clone().sub(F.pts[i])).length() / 2;
    const r5 = v => +v.toFixed(5);
    const L = F.local;
    // p, n and r are the face in the world (Connect's anchors); sel is the same pick in the
    // part's own frame, so it is found again after the part is resized (Fit). sel is never
    // rounded: a rounded normal is no longer a unit vector, and the search wants an exact one
    sceneStep.picks.push({ id, tris: L.tris, p: F.c.toArray().map(r5), n: F.n.toArray().map(r5), r: r5(Math.sqrt(area / Math.PI)),
      sel: { normal: L.normal, d: L.d, point: L.point, ...(L.smooth ? { smooth: true } : {}) } });
  }
  const byPart = new Map();
  for (const q of sceneStep.picks) byPart.set(q.id, [...(byPart.get(q.id) || []), ...q.tris]);
  viewer.setFacePicks([...byPart].map(([pid, tris]) => ({ id: pid, tris })));
  status(`${t.title}: ${sceneStep.picks.length} face${sceneStep.picks.length === 1 ? '' : 's'} picked. Click a face again to drop it.`);
  sceneChanged();
}
export const scenePart = () => {
  const made = sceneStep.tool.makePart(sceneStep.picks, structuredClone(sceneStep.params), x => structuredClone(doc.top(x)));
  return { xform: IDENT(), ops: [], ...made };
};
export async function previewScene() {
  if (!sceneStep) return;
  const t = sceneStep.tool, s0 = sceneState();
  if (s0.count < (t.minPicks || 2) || s0.parts < (t.minParts || 1)) { status(`${t.title}: ${t.waiting || 'pick two faces or more.'}`); return; }
  const my = ++sceneStep.seq, c = sceneStep, part = { id: 'scene', ...scenePart() };
  c.running = (c.running || 0) + 1;
  whenFree(() => { if (my === c.seq) c.ui.prog.style.display = ''; });
  status(`${t.title}: ${t.working || 'working'}...`);
  try {
    const r = await pool.call('kern', { type: 'mesh', part }, [], f => { if (sceneStep === c && my === c.seq) c.ui.prog.firstChild.style.width = `${Math.round(f * 100)}%`; });
    if (sceneStep !== c || my !== c.seq) return;
    c.mesh = { tris: r.tris, volume: r.volume, key: shapeKey(part), params: part.params };
    viewer.showTemp(r.tris);
    whenFree(() => c.ui.statusEl.replaceChildren(...(r.notes || []).map(x => h('div', { class: 'note' }, x))));
    status(`${t.title}: preview ready, ${(r.volume / 1000).toFixed(2)} cm3. Apply ${t.consumes ? 'joins the parts' : 'adds it as a part'}.`);
  } catch (err) {
    if (sceneStep === c) { const m = shortErr(err.message); whenFree(() => c.ui.statusEl.replaceChildren(ui.tip(errorLine(m), err.message))); status(`${t.title} did not finish.`, true); }
  } finally {
    c.running--;
    if (sceneStep === c) whenFree(() => { if (my === c.seq) c.ui.prog.style.display = 'none'; });
  }
}
export async function applyScene() {
  if (!sceneStep) return;
  const c = sceneStep, t = c.tool;
  if (!c.mesh) await previewScene();
  if (sceneStep !== c || !c.mesh) return;
  const part = scenePart(), ids = [...new Set(c.picks.map(q => q.id))];
  // the preview already is the part's mesh: hand it over, so the part shows at once
  ready.set(shapeKey(part), { tris: c.mesh.tris, volume: c.mesh.volume });
  endScene();
  const id = t.consumes ? doc.fit(ids[0], ids.slice(1), part.params) : doc.add(part);
  if (!id) { status(`${t.title} did not finish.`, true); return; }
  setSel([id]);
  const made = doc.top(id);
  const fitted = made.children?.slice(1) || [];
  status(t.consumes ? `${made.name}: ${fitted.map(k => k.name).join(' and ')} cut back to ${made.children[0].name} and ${fitted.every(k => k.hole) ? 'cut into it' : 'welded in'}. Where it sits stays editable in the panel; Ctrl+Shift+G takes it apart.`
    : `Added ${made.name}: its sizes stay editable in the panel.`);
}

/** The region a click on a triangle picks: the flat face round it, or for a tool with smooth
 *  picks the whole round wall (flat: true keeps it to the flat face). */
export function stepRegion(t, face, flat = false) {
  const region = faceRegion(t, face);
  if (!step.tool.smoothFaces || flat) return region;
  region.tris = smoothRegion(t, face);
  region.smooth = true;
  region.area = region.tris.reduce((s, f) => {
    const i = f * 9;
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    return s + Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }, 0);
  return region;
}
export function showStepFaces(list) {
  step.face = list.length ? { faces: list, area: list.reduce((s, r) => s + r.area, 0) } : null;
  const dim = step.tool.faceTags?.[0];
  viewer.setFacePick(step.partId, list.filter(r => !dim || r.tag !== dim).flatMap(r => r.tris), list.filter(r => dim && r.tag === dim).flatMap(r => r.tris));
}
/** A tool's own pick (Auto): [{ tri, tag, flat }] replaces every face picked so far. */
export function setStepFaces(picks) {
  const m = meshes.get(step.partId);
  if (!m) return;
  showStepFaces(picks.map(q => ({ ...stepRegion(m.tris, q.tri, q.flat), ...(q.tag ? { tag: q.tag } : {}) })));
  stepChanged();
}

/** Picking side walls (several): a click adds the wall under it, or takes it away if it is
 *  already picked. A wall is one flat side, or a whole smooth round side. What the step keeps
 *  is each wall's foot on the bottom face, as plan segments. */
export function pickWall(face) {
  const m = meshes.get(step.partId);
  if (!m || face < 0) return;
  step.walls = step.walls || [];
  const had = step.walls.findIndex(wl => wl.tris.includes(face));
  if (had >= 0) step.walls.splice(had, 1);
  else {
    const w = wallRegion(m.tris, face);
    if (!w) { status('That is not a side wall. Click the side of the part whose top or bottom edge to pick.'); return; }
    step.walls.push(w);
  }
  const all = step.walls.flatMap(wl => wl.tris);
  step.face = step.walls.length ? { segs: step.walls.flatMap(wl => wl.segs), walls: step.walls.length } : null;
  viewer.setFacePick(step.partId, all);
  status(`${step.walls.length} wall${step.walls.length === 1 ? '' : 's'} picked. Click a wall again to drop it.`);
  stepChanged();
}
