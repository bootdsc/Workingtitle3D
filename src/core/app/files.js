// Project folders, .wt3d files, browser storage, export and import, reopening the last project.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import { sizeText } from '../decimate.js';
import * as ui from '../ui.js';
import { Vector3 } from 'three';
import { Project, packProject, unpackProject, PROJECT_EXT } from '../project.js';
import * as folders from '../folders.js';
import { browserHome } from '../idbfs.js';
import { describe } from '../meshcheck.js';
import { importPicture } from './appearance.js';
import { bed } from './commands.js';
import { bedPast } from './inspector.js';
import { doc, refresh, resetDoc, sel, setSel } from './docsync.js';
import { localBounds, worldBox } from './geom.js';
import { uniqueName } from './parts.js';
import { pool, sendBlobs, sentBlobs } from './pool.js';
import { IMAGE_EXT, autosaveNote, projBtn, projInput, status } from './shell.js';
import { fileName, project, projectAsked, set_fileName, set_project, set_projectAsked } from './state.js';
import { viewer } from './viewtools.js';
const { h, button, seg, ask, count } = ui;

export let fmt = 'stl';
export let lastProject = null;   // the last project's name, offered under File while it is not open

// ---- project folder ------------------------------------------------------------------------
export function updateHeader() {
  // no name box in the view: the name and saved state go in the window title
  if (project) {
    document.title = `${project.name}, ${project.error ? 'NOT SAVED' : project.pending ? 'saving' : 'saved'}: Workingtitle3D`;
    projBtn.style.display = 'none';
    if (project.error) status(`Could not write to the project folder: ${project.error.message}`, true);
  } else {
    document.title = doc.history.length ? 'Not saved: Workingtitle3D' : 'Workingtitle3D';
    projBtn.style.display = doc.history.length ? '' : 'none';
  }
  // there is work and nothing keeps it: a quiet line at the foot of the view says so
  autosaveNote.style.display = !project && doc.history.length ? '' : 'none';
}

export function watch(p) {
  set_project(p);
  p.onstate = () => updateHeader();
  updateHeader();
}

// ---- the home folder: projects/<name>/ inside it ----------------------------------------
export let home = null;

// Browsers without folder access (Firefox, Safari, Brave unless its flag is on) keep projects in
// their own storage instead: the same autosave, the same projects list, kept on this computer.
export const noFolders = () => typeof window.showDirectoryPicker !== 'function';
export const inBrowser = () => !!home?.virtual;
/** The remembered home: the picked folder, or browser storage where there is no folder access. */
export const savedHome = async () => (noFolders() ? { home: await browserHome(), state: 'granted' } : folders.savedHome());

/** The home folder, ready to write. Call from a click: it may need to ask. */
export async function ensureHome() {
  if (home) return home;
  if (noFolders()) {
    try { home = await browserHome(); } catch (err) { status(`This browser will not keep projects: ${err.message}. Save file still writes a .wt3d.`, true); return false; }
    return home;
  }
  const saved = await folders.savedHome();
  try {
    if (saved.home && saved.state === 'granted') return (home = saved.home);
    if (saved.home) {
      // the browser wants a click before it gives the folder back
      const go = await ask(`Allow the projects folder (${saved.home.name}) again?`, [['Cancel', false], ['Allow', true, true]]);
      if (!go) return null;
      if (await folders.allow(saved.home)) return (home = saved.home);
    }
    const go = await ask(h('div', {}, h('p', {}, 'Pick the folder this app lives in (the Workingtitle3D folder).'),
      h('p', {}, 'Projects are kept in a projects folder inside it. This is asked once; after that the app remembers it.')),
      [['Cancel', false], ['Pick folder', true, true]]);
    if (!go) return null;
    home = await folders.pickHome();
    return home;
  } catch (err) {
    if (err.name === 'AbortError') return null;
    status(`Could not use that folder: ${err.message}`, true);
    return false;   // an error, already shown
  }
}

/** In-page dialog asking for a project name. */
export function askName(message, def) {
  return new Promise(res => {
    const input = h('input', { type: 'text', class: 'name-in', value: def, spellcheck: 'false' });
    const d = h('dialog', {}, h('div', {}, message), h('div', { class: 'row' }, input));
    const done = v => { d.close(); d.remove(); res(v); };
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') done(folders.cleanName(input.value) || null); if (e.key === 'Escape') done(null); });
    d.append(h('div', { class: 'row' }, button('Cancel', () => done(null)), button('Save', () => done(folders.cleanName(input.value) || null), { go: true })));
    d.addEventListener('cancel', () => done(null));
    document.body.append(d);
    d.showModal();
    input.select();
  });
}

export async function nextUntitled() {
  const names = home ? await folders.listProjects(home) : [];
  let n = 1;
  while (names.includes(`Untitled ${n}`)) n++;
  return `Untitled ${n}`;
}

export async function askForFolder() { await saveToProjects(); }

/** Save the current parts as a new named project under projects/. */
export async function saveToProjects() {
  const got = await ensureHome();
  if (!got) { if (got === null) status('Not saved to disk yet. "Save as project" (top right) when ready.'); return; }
  const taken = await folders.listProjects(home);
  let name = await askName(inBrowser() ? 'Name this project. Every step is saved as you work, in this browser on this computer (this browser has no folder access). Save file writes a copy you can keep anywhere.'
    : 'Name this project. Every step is saved in projects/ as you work.', await nextUntitled());
  while (name && taken.includes(name)) name = await askName(`"${name}" already exists. Pick another name.`, name + ' 2');
  if (!name) { status('Not saved to disk yet. "Save as project" (top right) when ready.'); return; }
  try {
    const dir = await folders.projectFolder(home, name, true);
    watch(await Project.create(dir, doc));
    await folders.remember('last', name); lastProject = name;
    status(inBrowser() ? `Saving ${name} in this browser. Every step is kept as you work.` : `Saving to projects/${name}. Every step is written there.`);
  } catch (err) { status(`Could not start the project: ${err.message}`, true); }
}
export let pickProjectFolder;

/** Rename the project: its folder under projects/ is copied to the new name, then the old one removed. */
export async function renameProject() {
  if (!project) return saveToProjects();
  const pdir = home && await folders.projectsDir(home);
  const inside = pdir && (await pdir.resolve(project.dir).catch(() => null))?.length === 1;
  if (!inside) { status(`${project.name} is not in projects/, so rename its folder outside the app.`); return; }
  const old = project.name, taken = await folders.listProjects(home);
  let name = await askName('New name for this project.', old);
  while (name && name !== old && taken.includes(name)) name = await askName(`"${name}" already exists. Pick another name.`, name + ' 2');
  if (!name || name === old) return;
  try {
    await project.moveTo(await folders.projectFolder(home, name, true));
  } catch (err) {
    await pdir.removeEntry(name, { recursive: true }).catch(() => {});   // the half-made copy; the project stays where it was
    status(`Could not rename the project: ${err.message}`, true);
    return;
  }
  await pdir.removeEntry(old, { recursive: true }).catch(() => {});
  await folders.remember('last', name); lastProject = name;
  updateHeader();
  status(`Project renamed: ${old} is now ${name}.`);
}

export async function newProject() {
  if (!project && doc.history.length && !(await ask('Drop the current parts? They are not saved to a folder.', [['Keep them', false], ['Drop them', true, true]]))) return;
  resetDoc();
  refresh();
  status('New project.');
}

/** Open: the list of projects, or another folder. */
export async function openProject() {
  if (!(await ensureHome())) { projInput.click(); return; }   // no projects folder at all: files only
  const names = await folders.listProjects(home);
  const pick = await new Promise(res => {
    const d = h('dialog', {});
    const done = v => { d.close(); d.remove(); res(v); };
    const list = h('div', { class: 'projlist' }, ...names.map(n => button(n, () => done(n))));
    if (!names.length) list.append(h('p', {}, 'No projects yet.'));
    d.append(h('div', {}, 'Open a project'), list, h('div', { class: 'row' }, button('A .wt3d file...', () => done({ file: true })), noFolders() ? null : button('Other folder...', () => done({ other: true })), button('Cancel', () => done(null))));
    d.addEventListener('cancel', () => done(null));
    document.body.append(d);
    d.showModal();
  });
  if (!pick) return;
  if (pick.file) { projInput.click(); return; }
  if (pick.other) {
    try { await openFolder(await window.showDirectoryPicker({ mode: 'readwrite', id: 'wt3d-other' })); } catch (err) { if (err.name !== 'AbortError') status(err.message, true); }
    return;
  }
  await openFolder(await folders.projectFolder(home, pick));
  await folders.remember('last', pick); lastProject = pick;
}
export async function openFolder(dir, { undoFirst = false } = {}) {
  if (!(await Project.exists(dir))) { status(`${dir.name} holds no project.`, true); return; }
  resetDoc();
  set_projectAsked(true);
  try {
    const { project: p, replayed, torn } = await Project.open(dir, doc);
    watch(p);
    // undone before anything is built, so a step that crashed the app is never run again
    const undone = undoFirst && doc.at ? doc.undo() : null;
    sentBlobs.clear();
    await refresh();
    viewer.view('iso');
    status(`Opened ${dir.name}: ${doc.parts.length} parts, ${doc.at} steps${replayed ? `, ${replayed} recovered from the log` : ''}${torn ? ', 1 unfinished step dropped' : ''}${undone ? `; undone: ${undone.label}` : ''}.`);
  } catch (err) { status(`Could not open ${dir.name}: ${err.message}`, true); }
}

// ---- project files (.wt3d) --------------------------------------------------------------------
export async function openProjectFile(file) {
  if (!project && doc.history.length && !(await ask('Drop the current parts? They are not saved.', [['Keep them', false], ['Drop them', true, true]]))) return;
  try {
    const { snap, blobs } = await unpackProject(await file.arrayBuffer(), file.name);
    resetDoc();
    doc.load(snap, blobs);
    sentBlobs.clear();
    set_fileName(file.name);
    await refresh();
    viewer.view('iso');
    status(`Opened ${file.name}: ${doc.parts.length} parts, ${doc.at} steps. Changes ask for a project folder; Save file writes a .wt3d again.`);
  } catch (err) { status(`Could not open ${file.name}: ${err.message}`, true); }
}
export async function saveProjectFile() {
  if (!doc.parts.length) { status('Nothing to save yet.'); return; }
  const bytes = packProject(doc);
  const name = (fileName || (project ? project.name + PROJECT_EXT : 'Untitled' + PROJECT_EXT));
  if (window.showSaveFilePicker) {
    let handle;
    try { handle = await window.showSaveFilePicker({ suggestedName: name, id: 'wt3d-project', types: [{ description: 'Workingtitle3D project', accept: { 'application/octet-stream': [PROJECT_EXT] } }] }); }
    catch (err) { if (err.name === 'AbortError') { status('Not saved.'); return; } }
    if (handle) {
      try {
        const w = await handle.createWritable(); await w.write(bytes); await w.close();
        // read it back: the same parts and every mesh
        await unpackProject(await (await handle.getFile()).arrayBuffer(), handle.name);
        set_fileName(handle.name);
        status(`Saved ${handle.name}: ${doc.parts.length} parts, ${doc.blobs.size} meshes, ${sizeText(bytes.length)}, read back and checked.`);
      } catch (err) { status(`Could not save: ${err.message}`, true); }
      return;
    }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  status(`Saved ${name} to downloads: ${doc.parts.length} parts, ${sizeText(bytes.length)}.`);
}

/** Export: the file type, all parts or the selected ones (joined, or one file each), the
 *  name, then where. The choices are kept for Export as... (Ctrl+Shift+E). */
export let expWhat = 'all', expSplit = 'joined', expName = '';
export async function exportDialog() {
  const pick = await new Promise(res => {
    const d = h('dialog', { class: 'expdlg' });
    const done = v => { d.close(); d.remove(); res(v); };
    let f = fmt, what = sel.length ? 'sel' : 'all', split = expSplit;   // parts selected: those are what goes out, unless All is picked
    const nameIn = h('input', { type: 'text', class: 'name-in', spellcheck: 'false', 'aria-label': 'File name' });
    nameIn.value = defaultExportName(what);
    nameIn.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') go.click(); if (e.key === 'Escape') done(null); });
    const whatSeg = seg([['all', 'All'], ['sel', 'Selected']], what, v => { what = v; if (!nameTouched) nameIn.value = defaultExportName(v); upd(); });
    let nameTouched = false;
    nameIn.addEventListener('input', () => { nameTouched = true; upd(); });
    const selBtn = whatSeg.querySelector('[data-v="sel"]');
    if (!sel.length) { selBtn.disabled = true; ui.tip(selBtn, 'Select parts first'); }
    const splitSeg = seg([['joined', 'Joined'], ['each', 'One each']], split, v => { split = v; upd(); });
    const splitRow = h('div', { class: 'field wide' }, h('label', {}, 'Several'), splitSeg);
    const note = h('div', { class: 'note' });
    const upd = () => {
      const many = what === 'sel' && sel.length > 1;
      splitRow.style.display = many ? '' : 'none';
      const parts = what === 'sel' ? sel.map(id => doc.top(id)).filter(Boolean) : doc.parts.filter(p => !p.hidden && !p.hole);
      const n = parts.length;
      const base = folders.cleanName(nameIn.value) || 'model';
      const files = many && split === 'each' ? `${base}-0.${f} to ${base}-${n - 1}.${f}` : `${base}.${f}`;
      const objects = f === '3mf' && n > 1 && !(many && split === 'each') ? `, ${n} parts as ${n} objects${parts.some(p => p.color) ? ', each with its color' : ''}` : '';
      note.textContent = `Writes ${files}${objects}.`;
    };
    const go = button(home && !inBrowser() ? 'Export to exports/' : 'Export', () => done({ f, what, split, name: nameIn.value, pick: false }), { go: true });
    d.append(h('h3', {}, 'Export'),
      h('div', { class: 'field wide' }, h('label', {}, 'Type'), seg([['stl', 'STL'], ['3mf', '3MF'], ['obj', 'OBJ']], f, v => { f = v; upd(); })),
      h('div', { class: 'field wide' }, h('label', {}, 'Parts'), whatSeg),
      splitRow,
      h('div', { class: 'field wide' }, h('label', {}, 'Name'), nameIn),
      note,
      h('div', { class: 'row' }, go, button('Choose where...', () => done({ f, what, split, name: nameIn.value, pick: true })), button('Cancel', () => done(null))));
    upd();
    d.addEventListener('cancel', () => done(null));
    document.body.append(d);
    d.showModal();
  });
  if (!pick) return;
  fmt = pick.f; expWhat = pick.what; expSplit = pick.split; expName = folders.cleanName(pick.name) || '';
  await exportModel(pick.pick);
}
export function defaultExportName(what) {
  if (what === 'sel' && sel.length === 1) return doc.top(sel[0])?.name || 'part';
  return project?.name || 'model';
}

// ---- import and export ----------------------------------------------------------------------
export async function importFiles(files) {
  for (const file of files) {
    status(`Reading ${file.name}...`);
    if (file.name.toLowerCase().endsWith(PROJECT_EXT)) {
      try {
        const { snap, blobs } = await unpackProject(await file.arrayBuffer(), file.name);
        const ids = doc.importParts(snap.parts, blobs, `Import ${file.name}`);
        setSel(ids);
        status(`Imported ${ids.length} part${ids.length === 1 ? '' : 's'} from ${file.name}.`);
      } catch (err) { status(`${file.name}: ${err.message}`, true); }
      continue;
    }
    const lower = file.name.toLowerCase();
    if (IMAGE_EXT.some(x => lower.endsWith(x))) { await importPicture(file); continue; }
    try {
      const buf = await file.arrayBuffer();
      let r;
      if (lower.endsWith('.step') || lower.endsWith('.stp')) {
        // STEP: the CAD reader turns its surfaces into triangles (within 0.01 mm), then the
        // same repair and checks as any mesh
        const s = await pool.call('cad', { type: 'read', buf }, [buf], (f, t) => status(`${file.name}: ${t}...`));
        status(`${file.name}: checking...`);
        r = await pool.call('io', { type: 'load', name: file.name, tris: s.tris }, [s.tris.buffer]);
      } else r = await pool.call('io', { type: 'load', name: file.name, buf }, [buf]);
      const open = r.report.watertight ? '' : (() => { const f = r.fixes || {}; return ` Not fully closed (${describe(r.report).replace(/^not closed: /, '')}${f.shells ? `; ${f.shells} pieces, ${f.droppedShells || 0} will not close` : ''}). It still works; Repair in its options closes it.`; })();
      const b0 = localBounds(r.tris);
      // center imported meshes in their own local frame (X/Y middle at 0, bottom Z at 0) so
      // rotation, mirroring, scaling and handles always work about the true center
      const cx0 = (b0.lo[0] + b0.hi[0]) / 2, cy0 = (b0.lo[1] + b0.hi[1]) / 2, z0 = b0.lo[2];
      const tris = r.tris.slice();
      for (let i = 0; i < tris.length; i += 3) { tris[i] -= cx0; tris[i + 1] -= cy0; tris[i + 2] -= z0; }
      const blob = doc.addBlob(tris);
      const b = localBounds(tris);
      // out of the way: its corner nearest the middle at 100 mm left and 100 mm back (as the
      // view sees the plate), on the lattice; the model runs on left and back from there
      const ax = viewer.screenAxes(new Vector3(0, 0, 0));
      const pos = [0, 0, -b.lo[2]];
      for (const [dir, far] of [[ax.right, true], [ax.up, false]]) {
        const k = dir[0] ? 0 : 1, s = dir[k], a = (far ? -100 : 100) * s;
        pos[k] = far ? (s > 0 ? a - b.hi[k] : a - b.lo[k]) : (s > 0 ? a - b.lo[k] : a - b.hi[k]);
      }
      // the same file again: a name of its own (brick 2, brick 3) and a place beside the last
      // copy, so it does not sit exactly on top and look as if nothing came in
      const gap = (b.hi[0] - b.lo[0]) + 5;
      const others = doc.parts.filter(q => q.kind === 'mesh' && q.blob === blob).map(q => worldBox(q)).filter(Boolean);
      const overlaps = () => others.some(w => pos[0] + b.lo[0] < w.max.x && w.min.x < pos[0] + b.hi[0] && pos[1] + b.lo[1] < w.max.y && w.min.y < pos[1] + b.hi[1]);
      for (let k = 0; k < 1000 && overlaps(); k++) pos[0] -= gap;
      const id = doc.add({ kind: 'mesh', blob, name: uniqueName(file.name.replace(/\.[^.]+$/, '')),
        xform: { pos: pos.map(v => +v.toFixed(6)), rot: [0, 0, 0], scale: [1, 1, 1] } }, `Import ${file.name}`);
      setSel([id]);
      const f = r.fixes;
      const fixed = [f.degenerate && `${f.degenerate} zero-area dropped`, f.duplicates && `${f.duplicates} duplicates dropped`, f.tjunctions && `${f.tjunctions} T-junctions split`, f.holes && `${f.holes} holes filled`, f.reoriented && `${f.reoriented} faces re-wound`, f.flipped && 'turned right way out', f.shells > 1 && `${f.shells} shells joined`, f.droppedShells && `${f.droppedShells} unclosable shells left out`, f.bridged && `${f.bridged} touching edges bridged 0.2 mm wide`].filter(Boolean);
      status(`Imported ${file.name}${fixed.length ? ' (' + fixed.join(', ') + ')' : ''}.${open}`);
    } catch (err) { status(`${file.name}: ${err.message}`, true); }
  }
}

export const MIME = { stl: 'model/stl', '3mf': 'model/3mf', obj: 'model/obj' };
/** A name not yet used in this folder: name.stl, name-1.stl, name-2.stl ... */
export async function freeName(dir, base, ext) {
  const exists = async n => { try { await dir.getFileHandle(n); return true; } catch { return false; } };
  if (!(await exists(`${base}.${ext}`))) return `${base}.${ext}`;
  for (let i = 1; ; i++) if (!(await exists(`${base}-${i}.${ext}`))) return `${base}-${i}.${ext}`;
}
export const fileExists = async (dir, n) => { try { await dir.getFileHandle(n); return true; } catch { return false; } };

/** Export with the dialog's choices: into exports/ next to projects/ (one file never
 *  overwrites: -1, -2 are added; numbered files ask before replacing), or pick = true
 *  (Export as...) asks where. Each file is read back and checked after it is written. */
export async function exportModel(pick = false) {
  const chosen = expWhat === 'sel' ? sel.map(id => doc.top(id)).filter(Boolean) : doc.parts;
  if (!chosen.length) { status(expWhat === 'sel' ? 'Select the parts to export, or pick All parts.' : 'Nothing to export.'); return; }
  const base = expName || folders.cleanName(defaultExportName(expWhat)) || 'model';
  // one file per part only when several are chosen; numbers start at 0
  const jobs = expWhat === 'sel' && expSplit === 'each' && chosen.length > 1
    ? chosen.map((p, i) => ({ parts: [p], name: `${base}-${i}.${fmt}`, label: p.name }))
    : [{ parts: chosen, name: `${base}.${fmt}` }];
  // where: a folder (exports/ or one picked), one file picked, or downloads
  let dir = null, handle = null;
  if (!pick && home && !inBrowser()) {   // exports in browser storage could not be reached: those go to downloads
    try { dir = await home.getDirectoryHandle('exports', { create: true }); } catch (err) { status(`Could not use the exports folder: ${err.message}`, true); return; }
    if (jobs.length === 1) jobs[0].name = await freeName(dir, base, fmt);
  } else if (window.showSaveFilePicker) {
    // ask for the place first, while the click still counts as a click
    try {
      if (jobs.length > 1) dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'wt3d-export' });
      else handle = await window.showSaveFilePicker({ suggestedName: jobs[0].name, id: 'wt3d-export', types: [{ description: fmt.toUpperCase(), accept: { [MIME[fmt]]: ['.' + fmt] } }] });
    } catch (err) { if (err.name === 'AbortError') { status('Export cancelled.'); return; } status(err.message, true); return; }
  }
  if (dir && jobs.length > 1) {
    const there = [];
    for (const j of jobs) if (await fileExists(dir, j.name)) there.push(j.name);
    if (there.length && !(await ask(`${there.length} of these files are already in ${dir.name}/ (${there.slice(0, 3).join(', ')}${there.length > 3 ? ' ...' : ''}). Replace them?`, [['Cancel', false], ['Replace', true, true]]))) { status('Export cancelled.'); return; }
  }
  let bridge = null;   // asked once per export
  const done = [];
  const tExport = performance.now();
  for (const [i, j] of jobs.entries()) {
    const tag = jobs.length > 1 ? ` (${i + 1} of ${jobs.length})` : '';
    status(`Joining parts${tag}...`);
    let out, bridged = 0, openParts = 0, closedText = 'one closed solid';
    try {
      await sendBlobs();
      const solids = j.parts.filter(p => !p.hole && !p.hidden);
      if (fmt === '3mf' && solids.length > 1) {
        // a 3MF keeps each part as its own object with its color, so a slicer lists them and
        // gives each its filament; parts that touch stay apart, so there is nothing to bridge
        const pieces = [], groups = [];
        for (const p of solids) {
          status(`Writing ${p.name}${tag}...`);
          const r = await pool.call('kern', { type: 'flatten', parts: [p] });
          pieces.push(r.tris);
          groups.push({ name: p.name, color: p.color || '', n: r.tris.length / 9 });
          openParts += r.open || 0;
        }
        const tris = new Float32Array(pieces.reduce((a, t) => a + t.length, 0));
        let at = 0;
        for (const t of pieces) { tris.set(t, at); at += t.length; }
        closedText = `${solids.length} parts, each its own object${groups.some(g => g.color) ? ' with its color' : ''}`;
        out = [(await pool.call('io', { type: 'save', tris, fmt, groups }, [tris.buffer])).bytes];
        // (the read back below checks the whole file)
      } else {
      let { tris, thin, open } = await pool.call('kern', { type: 'flatten', parts: j.parts });
      if (thin) {
        // parts only touching along an edge: offer to join them for this file
        if (bridge === null) {
          bridge = await ask(h('div', {}, h('p', {}, thin),
            h('p', {}, 'Join them with a 0.2 mm wide bridge along where they touch? Only the exported file gets it; the model stays as it is. Or export it as it is.')),
            [['Cancel', 'cancel'], ['Export as it is', false], ['Join and export', true, true]]);
          if (bridge === 'cancel' || bridge == null) { status('Export cancelled.'); return; }
        }
        if (bridge) {
          status(`Joining parts with a bridge${tag}...`);
          ({ tris, bridged } = await pool.call('kern', { type: 'flatten', parts: j.parts, bridge: true }));
        } else closedText = 'parts touching along an edge, as they are';
      }
      openParts = open || 0;
      out = [(await pool.call('io', { type: 'save', tris, fmt, open: openParts }, [tris.buffer])).bytes];
      }
    } catch (err) { status(`${j.label || j.name}: ${err.message}`, true); return; }
    const notClosed = openParts ? `not closed (${openParts} part${openParts > 1 ? 's are' : ' is'} open, written as ${openParts > 1 ? 'they are' : 'it is'})` : closedText;
    const fh = handle || (dir && await dir.getFileHandle(j.name, { create: true }).catch(err => { status(`Could not write ${j.name}: ${err.message}`, true); return null; }));
    if (dir && !fh) return;
    if (fh) {
      try {
        const w = await fh.createWritable();
        for (const c of out) await w.write(c);
        await w.close();
        const buf = await (await fh.getFile()).arrayBuffer();
        status(`Reading ${fh.name} back${tag}...`);
        const r = await pool.call('io', { type: 'check', name: fh.name, buf }, [buf]);
        if (!r.report.watertight && !openParts && closedText === 'one closed solid') closedText = describe(r.report);
        done.push(`${fh.name}: ${openParts ? notClosed : closedText}, ${count(r.report.triangles)} triangles${bridged ? `, bridged where parts touched (${bridged} edges)` : ''}`);
      } catch (err) { status(`Could not write ${fh.name}: ${err.message}`, true); return; }
      continue;
    }
    const url = URL.createObjectURL(new Blob(out, { type: MIME[fmt] }));
    const a = h('a', { href: url, download: j.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    done.push(`${j.name}: ${notClosed}`);
  }
  const where = handle ? '' : dir ? `${pick ? dir.name : 'exports'}/` : 'downloads: ';
  // a part that will not fit the printer is said here too, by name
  const pastBed = bed ? jobs.flatMap(j => j.parts).filter(p => !p.hole && !p.hidden && bedPast(worldBox(p)).length).map(p => p.name) : [];
  status(`Exported ${where}${done.join('; ')}. ${handle || dir ? 'Read back and checked' : 'Checked before writing'}, ${((performance.now() - tExport) / 1000).toFixed(1)} s.`
    + (pastBed.length ? ` Past the printer bed: ${pastBed.join(', ')}.` : ''));
}

// The app always starts empty (a reload is nearly always after a crash or a hang,
// and loading the same thing again would crash it again). File > Reopen brings the last
// project back, optionally with its last step undone first.
export async function reopenLast() {
  const saved = await savedHome(), last = await folders.recall('last');
  if (!saved.home || !last) return;
  const undoBox = ui.check('Undo last action before loading', false, () => {});
  const go = await ask(h('div', {}, h('p', {}, `Reopen ${last}?${!project && doc.history.length ? ' The parts here are not saved and will go.' : ''}`), undoBox),
    [['Cancel', false], ['Reopen', true, true]]);
  if (!go) return;
  const undoFirst = undoBox.querySelector('input').checked;
  if (saved.state !== 'granted' && !(await folders.allow(saved.home).catch(() => false))) { status('The browser did not allow the projects folder.', true); return; }
  home = saved.home;
  let dir;
  try { dir = await folders.projectFolder(home, last); } catch { status(`The last project, ${last}, is gone from projects/.`, true); return; }
  await openFolder(dir, { undoFirst });
}
export function set_expWhat(v) { expWhat = v; }

export function start1() {
pickProjectFolder = saveToProjects;
projInput.addEventListener('change', () => { const f = projInput.files[0]; projInput.value = ''; if (f) openProjectFile(f); });
}

export function start2() {

window.addEventListener('beforeunload', e => { if (project?.pending) { e.preventDefault(); } });

refresh();
viewer.view('iso');
(async () => {
  const saved = await savedHome().catch(() => ({})), last = await folders.recall('last');
  if (!saved?.home || !last) return;
  lastProject = last;
  status(`File > Reopen ${last} brings back the last project.`);
})();
}
