// The Path tool: lines, arcs, circles and rectangles drawn on the plate or a face; Delete.
// (Split out of main.js; main.js runs every start chunk in the order the page needs.)
import * as ui from '../ui.js';
import { Vector3, Plane } from 'three';
import { matrix } from '../doc.js';
import { path3dOn } from './commands.js';
import { doc, docUndo, sel, setSel } from './docsync.js';
import { FRAME_HINT, buildFrame, editFrame, frame, frameBack, frameClick, frameDrag, frameDrop, frameEnter, frameGrab, frameNear, frameSave, frameToEdit, setFrameMode, setFramePlate, showFrame, toggleFrameLock } from './frame3d.js';
import { onLattice } from './geom.js';
import { cancelPlace, endFaceSnap, fsnap } from './parts.js';
import { colorFly, colorFor, flyout, moveStep, pathBtn, placeFlyout, status } from './shell.js';
import { cancelStep } from './steps.js';
import { dropHint, measureOn, setMeasure, viewer } from './viewtools.js';
const { h, button } = ui;

// ---- path (P, or Path under Shape tools): lines, arcs, circles and rectangles, by clicking -----
// Path lights its button and opens a list beside the panel (as the color list does). While it is
// open its keys are its own: L line, A arc, C circle, R rectangle, Enter finish, Backspace a point
// back, Esc cancel the piece (Esc again closes Path). The first click of each piece sets its
// height: the plate, or the spot clicked on a part. The piece is drawn level there, X and Y only.
// Points land in move steps (Shift: a line's stretch turns in 15 degree steps).
//   Line: click points; the first point again closes the loop; Finish (or the last point again) ends it open.
//   Arc: from the last point (or a first click), a click it passes through, then where it ends.
//   Circle: the middle, then a point on it. Rectangle: one corner, then the opposite one.
// Each finished piece is a part: a line of the width and height set in the list, round at bends
// and ends; a closed one's inside (hollow, filled, or cut through) is set in the panel after.
export let drawing = null;   // { tool, plane: { o, n, u, v, rot }, pts: [[a, b]] in the plane from o, mark }
export const pathSet = { width: 1, h: 1 };
export let pathFly;
export const PATH_TOOLS = [['pointer', 'Pointer', 'V'], ['line', 'Line', 'L'], ['arc', 'Arc', 'A'], ['circle', 'Circle', 'C'], ['rect', 'Rectangle', 'R'], ['erase', 'Delete', 'K'], ['frame', '3D frame', '3']];
export const PATH_HINT = {
  get pointer() { return path3dOn ? 'Clicks select and move parts again, and a 3D frame\'s points can be dragged (Shift: up and down). Pick a tool to draw.' : 'Clicks select and move parts again. Pick a tool to draw.'; },
  line: 'Click points. F finishes the line; clicking the first point again closes it into a loop.',
  arc: 'From the last point: click where it passes, then where it ends.',
  circle: 'Click the middle, then a point on the circle.',
  rect: 'Click one corner, then the opposite one.',
  get erase() { return path3dOn ? 'Click a stretch of a line, or a frame point or edge, to remove it. U takes it back.' : 'Click a stretch of a line to remove it: an open line splits in two, a loop opens. U takes it back.'; },
};
/** The reference grid while drawing a frame in space: upright through the current point (or the
 *  middle of the view), square to the view, from 100 mm under the plate to 150 mm over it, lines
 *  every 10 mm (stronger every 50 and at the plate); on the locked plane when it is locked; with a
 *  line from the pointer's point straight to the plate. None when drawing on the plate. */
export let gridAngle = null;   // the Path list's readout of the upright grid's turn
// the view hands left clicks and moves to this while a drawing tool is picked; with Pointer it only
// offers frame points to grab (a press anywhere else selects and moves parts as usual)
export const grabbing = { grab: e => frameGrab(e), drag: e => frameDrag(e), drop: e => frameDrop(e),
  hover: e => { viewer.renderer.domElement.style.cursor = path3dOn && drawing &&(drawing.tool === 'pointer' || drawing.tool === 'frame') && frameNear(e) >= 0 ? 'grab' : ''; } };
export let drawTool;
export let pointerTool;
export function startPath() {
  cancelPlace(); cancelStep();
  if (measureOn) setMeasure(false);
  if (fsnap) endFaceSnap();
  drawing = { tool: 'line', plane: null, pts: [], mark: null };
  viewer.drawTool = drawTool;
  viewer.floor = true;   // zooming in stops above the build plate while drawing
  dropHint.style.display = 'none';
  pathBtn.classList.add('go');
  renderPathFly();
  status('Path, line: ' + PATH_HINT.line);
}
export function stopPath() {
  drawing = null; viewer.drawTool = null; viewer.setDraft([]);
  viewer.floor = false;
  frame.cur = null; frame.faceCur = [];
  viewer.setFrame({});   // the frame is kept; it shows again with the 3D frame tool
  viewer.setRefGrid(null);
  pathFly.style.display = 'none';
  placePathFly();   // an open color list moves back against the panel
  pathBtn.classList.remove('go');
  dropHint.style.display = doc.parts.length ? 'none' : '';
}
export function setPathTool(t) {
  if (!drawing) return;
  // a line or arc carries on as an arc or a line. Any other tool sets the piece under way aside,
  // unfinished, and picking its tool again brings it back as it was (it used to be finished: 3 in
  // the middle of a line made a part of it).
  const kind = x => (x === 'line' || x === 'arc' ? 'line' : x);
  const d = drawing;
  // 3 is a switch: on, into space; again, back to the flat tool it came from. One shape: a flat line
  // under way joins the frame as a strand and the frame carries on from its last point; back to flat,
  // the line starts at the frame's last point, level, and joins the frame again on the next 3.
  let toFlat = false;
  if (t === 'frame' && d.tool === 'frame') { t = d.flat || 'line'; toFlat = true; }
  else if (t === 'frame') {
    d.flat = d.tool === 'pointer' ? 'line' : d.tool;
    if ((d.tool === 'line' || d.tool === 'arc') && d.plane && d.pts.length) {
      frameSave();
      const ids = d.pts.map(q => {
        const w = fromPlane(d.plane, q), p = [w.x, w.y, w.z].map(v => +v.toFixed(6));
        const i = frame.verts.findIndex(v => Math.hypot(v[0] - p[0], v[1] - p[1], v[2] - p[2]) < 1e-4);
        if (i >= 0) return i;
        frame.verts.push(p); return frame.verts.length - 1;
      });
      for (let k = 1; k < ids.length; k++) {
        const a = ids[k - 1], b = ids[k];
        if (a !== b && !frame.edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) frame.edges.push([a, b]);
      }
      frame.cur = ids[ids.length - 1]; frame.plate = false; frame.open = [];
      d.pts = []; d.plane = null; d.mark = null;
    }
  }
  let kept = '';
  if (kind(t) !== kind(d.tool) && (d.pts.length || d.mark)) {
    d.parked = { tool: d.tool, pts: d.pts, plane: d.plane, mark: d.mark };
    d.pts = []; d.plane = null;
    kept = ` The ${d.parked.tool === 'rect' ? 'rectangle' : d.parked.tool} under way is kept: ${PATH_TOOLS.find(x => x[0] === d.parked.tool)[2]} brings it back.`;
  }
  d.mark = null;
  if (d.parked && kind(d.parked.tool) === kind(t) && !d.pts.length) {
    Object.assign(d, { pts: d.parked.pts, plane: d.parked.plane, mark: t === d.parked.tool ? d.parked.mark : null });
    d.parked = null;
  }
  if (toFlat && (t === 'line' || t === 'arc') && !d.pts.length && frame.cur != null) {
    const c = frame.verts[frame.cur];
    d.plane = { o: new Vector3(...c), n: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), rot: [0, 0, 0] };
    d.pts = [[0, 0]];
    frame.cur = null;   // the frame's strand carries on in the flat line
  }
  // Delete: nothing selected, so the stretch under the pointer is the only thing lit
  if (t === 'erase' && d.tool !== 'erase') { eraseLog = []; if (sel.length) setSel([]); }
  d.tool = t;
  viewer.drawTool = t === 'pointer' ? pointerTool : drawTool;
  renderPathFly();
  // Pointer: the frame stays in sight, to come back to and carry on
  if (t === 'pointer') { viewer.setDraft([]); frame.cur = null; frame.faceCur = []; showFrame(null); viewer.setRefGrid(null); status('Pointer: ' + PATH_HINT.pointer + kept); return; }
  if (t === 'frame') { viewer.setDraft([]); showFrame(null); status('3D frame: ' + FRAME_HINT[frame.mode] + kept); return; }
  showFrame(null); viewer.setRefGrid(null);   // the frame stays in sight: the flat line is part of it
  showDraft(null);
  status(`Path, ${PATH_TOOLS.find(x => x[0] === t)[1].toLowerCase()}: ${PATH_HINT[t]}${kept}`);
}
/** The Path list in its place (against the panel, or beside the parts list while that is open),
 *  and an open color list beside it. */
export function placePathFly() {
  if (drawing) placeFlyout(pathFly, pathBtn.getClientRects().length ? pathBtn : null);
  if (colorFor) placeFlyout(colorFly, colorFor.anchor);
}
export function renderPathFly() {
  const tool = drawing.tool;
  const tb = ([t, label, key]) => {
    const b = button(label, () => setPathTool(t), { small: true, title: `${label} (${key})` });
    b.append(h('span', { class: 'mkey' }, key));
    if (t === tool) b.classList.add('go');
    return b;
  };
  const head = h('h3', {}, 'Path', h('span', { class: 'grow' }), button('Close', () => { stopPath(); status('Path closed.'); }, { small: true, title: 'Esc with nothing being drawn' }));
  // every action shows its key on the button, as the tools do
  const kb = (label, key, fn, title) => { const b = button(label, fn, { small: true, title: `${title} (${key})` }); b.append(h('span', { class: 'mkey' }, key)); return b; };
  // a made frame part selected (Pointer, then a click on it): its frame back for editing, from here
  const ef = frameToEdit();
  const editRow = ef ? [h('div', { class: 'pathtools' }, kb(`Edit frame: ${ef.name}`, 'E', () => editFrame(ef), 'Its 3D frame back to change: drag points, add to it, then Make solid updates the part'))]
    : path3dOn && doc.parts.some(p => p.frame) && !frame.partId ? [h('div', { class: 'note' }, 'To change a made frame: Pointer (V), click the part, then E.')] : [];
  if (tool === 'frame') {
    const draw = kb('Draw', 'D', () => setFrameMode('draw'), 'Lay down points and edges'), faces = kb('Faces', 'F', () => setFrameMode('faces'), 'Fill loops of the frame');
    (frame.mode === 'draw' ? draw : faces).classList.add('go');
    pathFly.replaceChildren(head,
      h('div', { class: 'pathtools' }, ...PATH_TOOLS.filter(x => path3dOn || x[0] !== 'frame').map(tb)),
      h('div', { class: 'pathtools' }, draw, faces),
      ...editRow,
      h('div', { class: 'keyhint' }, h('b', {}, 'Shift'), ' hold: mouse up or down lifts or lowers the point; over a point, straight up from it'),
      h('div', { class: 'note' }, 'Upright grid: ', gridAngle = h('span', { class: 'mono' }, '0°'), frame.lock ? ' from X, locked: points stay on it' : ' from X (turns with the view, whole degrees)'),
      ui.tip(ui.check('Draw on the plate  (G)', frame.plate, v => setFramePlate(v)), 'Every point on the build plate: a flat outline'),
      ui.tip(ui.check('Lock plane  (Space)', !!frame.lock, () => toggleFrameLock()), 'Turn the view until the upright grid faces the way you want, then lock: points stay on that grid, up and across, through the last point'),
      h('div', { class: 'note' }, FRAME_HINT[frame.mode]),
      h('div', { class: 'note' }, `${frame.verts.length} points, ${frame.edges.length} edges, ${frame.faces.length} faces`),
      h('div', { class: 'pathtools' },
        kb('Make solid', 'B', () => buildFrame(), 'The filled faces as a part, if they close up'),
        frame.mode === 'draw' ? kb('End strand', 'N', () => frameEnter(), 'The next click starts a new strand') : kb('Fill loop', 'N', () => frameEnter(), 'Fill the loop picked so far'),
        kb('Undo last step', 'U', () => frameBack(), 'Take back the last point, edge or face'),
        button('Clear frame', () => { frameSave(); Object.assign(frame, { verts: [], edges: [], cur: null, faces: [], faceCur: [], open: [], partId: null }); showFrame(null); renderPathFly(); status('Frame cleared: the next Make solid makes a new part. U brings it back.'); }, { small: true, title: 'Start a new design (U brings this one back)' })));
    placePathFly();
    return;
  }
  if (tool === 'erase') {
    pathFly.replaceChildren(head, h('div', { class: 'pathtools' }, ...PATH_TOOLS.filter(x => path3dOn || x[0] !== 'frame').map(tb)), h('div', { class: 'note' }, PATH_HINT.erase),
      h('div', { class: 'pathtools' }, kb('Undo last delete', 'U', () => eraseUndo(), 'Bring back what the last click deleted')));
    placePathFly();
    return;
  }
  if (tool === 'pointer') {
    pathFly.replaceChildren(head, h('div', { class: 'pathtools' }, ...PATH_TOOLS.filter(x => path3dOn || x[0] !== 'frame').map(tb)), ...editRow, h('div', { class: 'note' }, PATH_HINT.pointer));
    placePathFly();
    return;
  }
  pathFly.replaceChildren(head,
    h('div', { class: 'pathtools' }, ...PATH_TOOLS.filter(x => path3dOn || x[0] !== 'frame').map(tb)),
    h('div', { class: 'note' }, PATH_HINT[tool]),
    ...(tool === 'line' || tool === 'arc' ? [h('div', { class: 'keyhint' }, h('b', {}, 'Shift'), ' hold: turn in 15 degree steps')] : []),
    ui.numfield('Line width', pathSet.width, 'mm', v => { pathSet.width = v; }, { min: 0.01, step: 0.5, lazy: true, digits: 3 }),
    ui.numfield('Height', pathSet.h, 'mm', v => { pathSet.h = v; }, { min: 0.01, step: 0.5, lazy: true, digits: 3 }),
    h('div', { class: 'pathtools' },
      kb('Finish line', 'F', () => finishPiece(false), 'End the line at its last point, open'),
      kb('Undo last point', 'U', () => pointBack(), 'Take the last point clicked back off the line'),
      kb('Cancel line', 'X', () => clearPiece(true), 'Drop the line being drawn')));
  placePathFly();
}
export function clearPiece(say) { if (!drawing) return; drawing.pts = []; drawing.plane = null; drawing.mark = null; showDraft(null); if (say) status('Path: piece dropped. ' + PATH_HINT[drawing.tool]); }
export function pointBack() {
  if (!drawing) return;
  if (drawing.mark) drawing.mark = null; else drawing.pts.pop();
  if (!drawing.pts.length && !drawing.mark) drawing.plane = null;
  showDraft(null);
}
/** Within 0.01 mm of a true arc: the most a step may turn on a circle of radius r. */
export const arcStep = r => 2 * Math.acos(Math.max(-1, 1 - Math.min(0.01 / Math.max(r, 1e-9), 1)));
/** An arc from p0 through p1 to p2 (in the plane), as points from p0 to p2; a straight line if they line up. */
export function arcPoints(p0, p1, p2) {
  const [ax, ay] = p0, [bx, by] = p1, [cx, cy] = p2;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return [p0, p2];
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d, uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ux, ay - uy), T = 2 * Math.PI, norm = x => ((x % T) + T) % T;
  const t0 = Math.atan2(ay - uy, ax - ux), t1 = Math.atan2(by - uy, bx - ux), t2 = Math.atan2(cy - uy, cx - ux);
  const sweep = norm(t1 - t0) < norm(t2 - t0) ? norm(t2 - t0) : -norm(t0 - t2);   // the way round that passes p1
  const n = Math.min(720, Math.max(2, Math.ceil(Math.abs(sweep) / arcStep(r))));
  const out = [p0];
  for (let i = 1; i < n; i++) { const t = t0 + (sweep * i) / n; out.push([+(ux + r * Math.cos(t)).toFixed(6), +(uy + r * Math.sin(t)).toFixed(6)]); }
  out.push(p2);
  return out;
}
export const circlePoints = ([cx, cy], r) => {
  const n = Math.min(720, Math.max(24, Math.ceil((2 * Math.PI) / arcStep(r))));
  return Array.from({ length: n }, (_, i) => [+(cx + r * Math.cos((2 * Math.PI * i) / n)).toFixed(6), +(cy + r * Math.sin((2 * Math.PI * i) / n)).toFixed(6)]);
};
export const rectPoints = ([a0, b0], [a1, b1]) => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
export const onScreen = p => {
  const s = p.clone().project(viewer.camera), r = viewer.renderer.domElement.getBoundingClientRect();
  return [(s.x + 1) / 2 * r.width + r.left, (1 - s.y) / 2 * r.height + r.top];
};
export const fromPlane = (P, [a, b]) => P.o.clone().addScaledVector(P.u, a).addScaledVector(P.v, b);
/** Where the pointer lands on the path's plane, in its own coordinates, on the move step. */
export function pathPoint(e) {
  let P = drawing.plane;
  if (!P) {
    const hit = viewer.placeHit(e);
    if (!hit) return null;
    return [onLattice(hit.point.x), onLattice(hit.point.y)].map(v => +v.toFixed(6));   // the level plane's o is over the origin
  }
  const p = new Vector3();
  if (!viewer.ray(e).ray.intersectPlane(new Plane().setFromNormalAndCoplanarPoint(P.n, P.o), p)) return null;
  p.sub(P.o);
  let a = p.dot(P.u), b = p.dot(P.v);
  const last = drawing.pts[drawing.pts.length - 1];
  if (e.shiftKey && last) {
    // the stretch from the last point turns in 15 degree steps
    const ang = Math.round(Math.atan2(b - last[1], a - last[0]) / (Math.PI / 12)) * (Math.PI / 12), len = Math.hypot(a - last[0], b - last[1]);
    a = last[0] + Math.cos(ang) * len; b = last[1] + Math.sin(ang) * len;
  } else { a = Math.round(a / moveStep) * moveStep; b = Math.round(b / moveStep) * moveStep; }
  return [+a.toFixed(6), +b.toFixed(6)];
}
/** The piece being drawn, with the pointer's point as the next click would make it. */
export function showDraft(cursor) {
  const d = drawing;
  if (!d?.plane) { viewer.setDraft([]); return; }
  let pts = d.pts.slice();
  if (cursor) {
    if (d.tool === 'line') pts.push(cursor);
    else if (d.tool === 'arc') pts = d.mark && pts.length ? [...pts, ...arcPoints(pts[pts.length - 1], d.mark, cursor).slice(1)] : [...pts, ...(d.mark ? [d.mark] : []), cursor];
    else if (d.tool === 'circle' && d.mark) { const c = circlePoints(d.mark, Math.hypot(cursor[0] - d.mark[0], cursor[1] - d.mark[1])); pts = [...c, c[0]]; }
    else if (d.tool === 'rect' && d.mark) { const c = rectPoints(d.mark, cursor); pts = [...c, c[0]]; }
    else pts.push(cursor);
  } else if (d.mark) pts.push(d.mark);
  viewer.setDraft(pts.map(q => fromPlane(d.plane, q)));
}
/** The first click of a piece: its level plane (at the plate or the spot clicked) and the point in it. */
export function planeFrom(e) {
  // always level: at the plate, or at the height of the spot clicked on a part (top, side or
  // slope). A plane tilted to the face clicked stood on edge to the view on a side face, and the
  // mouse met it far off: points flew away. X and Y only from here; the height stays.
  const hit = viewer.placeHit(e);
  if (!hit) return null;
  const z = hit.normal ? +hit.point.z.toFixed(6) : 0;
  drawing.plane = { o: new Vector3(0, 0, z), n: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), rot: [0, 0, 0] };
  return pathPoint(e);
}
export function pathClick(e) {
  const d = drawing;
  if (d.tool === 'frame') { frameClick(e); return; }
  if (d.tool === 'erase') { eraseClick(e); return; }
  const q = d.plane ? pathPoint(e) : planeFrom(e);
  if (!q) return;
  const near = (p, px) => { const [x, y] = onScreen(fromPlane(d.plane, p)); return Math.hypot(x - e.clientX, y - e.clientY) <= px; };
  const same = (p, r) => p && p[0] === r[0] && p[1] === r[1];
  if (d.tool === 'line') {
    if (d.pts.length >= 3 && near(d.pts[0], 8)) { finishPiece(true); return; }
    if (d.pts.length >= 2 && near(d.pts[d.pts.length - 1], 4)) { finishPiece(false); return; }
    if (!same(d.pts[d.pts.length - 1], q)) d.pts.push(q);
  } else if (d.tool === 'arc') {
    if (!d.pts.length) d.pts.push(q);
    else if (!d.mark) { if (!same(d.pts[d.pts.length - 1], q)) d.mark = q; }
    else {
      const end = d.pts.length >= 2 && near(d.pts[0], 8) ? d.pts[0] : q;   // an arc ending on the first point closes the loop
      d.pts.push(...arcPoints(d.pts[d.pts.length - 1], d.mark, end).slice(1));
      d.mark = null;
      if (end === d.pts[0] && d.pts.length >= 4) { d.pts.pop(); finishPiece(true); return; }
    }
  } else if (!d.mark) d.mark = q;
  else {
    const m = d.mark;
    d.mark = null;
    if (d.tool === 'circle') { const r = Math.hypot(q[0] - m[0], q[1] - m[1]); if (r > 0) commitPiece(circlePoints(m, r), true); }
    else if (q[0] !== m[0] && q[1] !== m[1]) commitPiece(rectPoints(m, q), true);
    return;
  }
  showDraft(null);
}
export function finishPiece(closed) {
  const d = drawing;
  if (!d) return;
  if (d.pts.length < 2) { status('Path: a line needs two points or more.'); return; }
  commitPiece(d.pts, closed);
}
/** A finished piece as a part; Path stays open for the next. */
export function commitPiece(pts2, closed) {
  const d = drawing;
  // the part's middle is its bounding-box midpoint (not vertex average, which skews toward arcs)
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [qx, qy] of pts2) {
    if (qx < x0) x0 = qx; if (qx > x1) x1 = qx;
    if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
  }
  const c = [(x0 + x1) / 2, (y0 + y1) / 2];
  const pts = pts2.map(q => [+(q[0] - c[0]).toFixed(6), +(q[1] - c[1]).toFixed(6)]);
  const at = fromPlane(d.plane, c);
  const id = doc.add({ kind: 'path', params: { pts, width: pathSet.width, h: pathSet.h, closed, fill: 'line', sides: 32 },
    xform: { pos: [at.x, at.y, at.z].map(v => +v.toFixed(6)), rot: d.plane.rot, scale: [1, 1, 1] } });
  clearPiece(false);
  setSel([id]);
  status(`Added ${doc.top(id).name}${closed ? ', closed: its inside is set in the panel' : ''}. Draw the next piece, or Esc to close Path.`);
}

// ---- Delete (Path, key K): click a stretch of a drawn line, or a 3D frame point or edge, to remove it --
// Hovering shows what would go: a frame point or edge vanishes under the pointer; a line's stretch
// is drawn over in the selection color. A stretch out of an open line splits it in two parts (an
// end stretch shortens it); out of a closed loop, the loop opens there. A frame point takes its
// edges and faces with it; an edge takes the faces along it; a point left with no edge goes too.
// U takes back the last delete (frame deletes on the frame's own undo, line deletes on the model's).
export let eraseLog = [];   // 'frame' or 'doc' per delete, newest last, for U
/** Distance in pixels from the pointer to the screen segment A B. */
export function segDist(e, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((e.clientX - ax) * dx + (e.clientY - ay) * dy) / L)) : 0;
  return Math.hypot(ax + t * dx - e.clientX, ay + t * dy - e.clientY);
}
/** What a Delete click here would take: {kind: 'vert' | 'edge', i} on the frame, {kind: 'path', id, k} a line's stretch k, or null. */
export function eraseTarget(e) {
  if (path3dOn && frame.verts.length) {
    const i = frameNear(e, 8);
    if (i >= 0) return { kind: 'vert', i };
    let best = -1, bd = 8;
    frame.edges.forEach(([a, b], k) => { const d = segDist(e, onScreen(new Vector3(...frame.verts[a])), onScreen(new Vector3(...frame.verts[b]))); if (d <= bd) { bd = d; best = k; } });
    if (best >= 0) return { kind: 'edge', i: best };
  }
  // a line's stretch: within 8 px of its middle line, or anywhere on a line wider than that on screen
  let hit = null, bd = Infinity;
  for (const p of doc.parts) {
    if (p.kind !== 'path' || p.hidden || !p.params?.pts?.length) continue;
    const M = matrix(p.xform), z = (p.params.h || 0) / 2;
    const W = p.params.pts.map(([x, y]) => new Vector3(x, y, z).applyMatrix4(M));
    const tol = Math.max(8, (p.params.width || 0) / 2 / viewer.pxAt(W[0]));
    const S = W.map(onScreen), runs = p.params.closed ? S.length : S.length - 1;
    for (let k = 0; k < runs; k++) {
      const d = segDist(e, S[k], S[(k + 1) % S.length]);
      if (d <= tol && d < bd) { bd = d; hit = { kind: 'path', id: p.id, k, a: W[k], b: W[(k + 1) % W.length] }; }
    }
  }
  return hit;
}
/** The frame points, edges and faces (index sets) a frame delete takes. */
export function frameGone(t) {
  const verts = new Set(), edges = new Set(), faces = new Set();
  if (t.kind === 'vert') {
    verts.add(t.i);
    frame.edges.forEach(([a, b], k) => { if (a === t.i || b === t.i) edges.add(k); });
    frame.faces.forEach((f, k) => { if (f.includes(t.i)) faces.add(k); });
  } else {
    const [a, b] = frame.edges[t.i];
    edges.add(t.i);
    frame.faces.forEach((f, k) => { for (let j = 0; j < f.length; j++) { const x = f[j], y = f[(j + 1) % f.length]; if ((x === a && y === b) || (x === b && y === a)) faces.add(k); } });
  }
  // a point left with no edge and in no face goes too
  const ends = new Set([...edges].flatMap(k => frame.edges[k]));
  for (const v of ends) if (!verts.has(v) && !frame.edges.some((ed, k) => !edges.has(k) && ed.includes(v)) && !frame.faces.some((f, k) => !faces.has(k) && f.includes(v))) verts.add(v);
  return { verts, edges, faces };
}
export function eraseMove(e) {
  const t = eraseTarget(e);
  viewer.setDraft(t?.kind === 'path' ? [t.a, t.b] : []);
  showFrame(null, t && t.kind !== 'path' ? frameGone(t) : null);
  if (!t) { status('Delete: ' + PATH_HINT.erase); return; }
  status(t.kind === 'path' ? `Click deletes this stretch of ${doc.top(t.id).name}.` : `Click deletes this frame ${t.kind === 'vert' ? 'point' : 'edge'}.`);
}
export function eraseClick(e) {
  const t = eraseTarget(e);
  if (!t) { status('Delete: nothing here. ' + PATH_HINT.erase); return; }
  if (t.kind === 'path') {
    const p = doc.top(t.id);
    if (p.locked) { status(`${p.name} is locked (Ctrl+L).`); return; }
    const P = p.params.pts, k = t.k;
    let msg;
    doc.commit(`Delete a stretch of ${p.name}`, parts => {
      const i = parts.findIndex(q => q.id === p.id), q = parts[i];
      if (q.params.closed) { q.params.pts = [...P.slice(k + 1), ...P.slice(0, k + 1)]; q.params.closed = false; msg = `${p.name} opened there`; return; }
      const pieces = [P.slice(0, k + 1), P.slice(k + 1)].filter(x => x.length >= 2);
      if (!pieces.length) { parts.splice(i, 1); msg = `${p.name} deleted (that was its last stretch)`; return; }
      q.params.pts = pieces[0];
      if (pieces.length === 1) { msg = `${p.name} shortened`; return; }
      const c = structuredClone(q);
      Object.assign(c, { id: doc.newId(), name: doc.nameFor('path') });
      c.params.pts = pieces[1];
      parts.splice(i + 1, 0, c);
      msg = `${p.name} split in two: ${p.name} and ${c.name}`;
    });
    eraseLog.push('doc');
    viewer.setDraft([]);
    status(`${msg}. U takes it back.`);
    return;
  }
  const g = frameGone(t);
  frameSave();
  const map = new Map();
  frame.verts.forEach((v, i) => { if (!g.verts.has(i)) map.set(i, map.size); });
  frame.verts = frame.verts.filter((_, i) => !g.verts.has(i));
  frame.edges = frame.edges.filter((_, k) => !g.edges.has(k)).map(ed => ed.map(v => map.get(v)));
  frame.faces = frame.faces.filter((_, k) => !g.faces.has(k)).map(f => f.map(v => map.get(v)));
  frame.cur = frame.cur != null && map.has(frame.cur) ? map.get(frame.cur) : null;
  frame.faceCur = []; frame.open = [];
  eraseLog.push('frame');
  showFrame(null); renderPathFly();
  const said = [[g.verts.size, 'point'], [g.edges.size, 'edge'], [g.faces.size, 'face']].filter(([n]) => n).map(([n, w]) => `${n} ${w}${n === 1 ? '' : 's'}`);
  status(`Deleted from the frame: ${said.join(', ')}. U takes it back.`);
}
export function eraseUndo() {
  const k = eraseLog.pop();
  if (!k) { status('Delete: nothing to take back.'); return; }
  if (k === 'frame') frameBack(); else docUndo();
  status('Delete taken back.');
}

export function start1() {
pathFly = flyout('pathfly');
drawTool = { ...grabbing, click: e => pathClick(e), move: e => { if (!drawing) return; if (drawing.tool === 'frame') showFrame(e); else if (drawing.tool === 'erase') eraseMove(e); else showDraft(pathPoint(e)); } };
pointerTool = { ...grabbing };
}
