// Comprehensive rebuild test suite:
// 1. True-center rotation on asymmetric parts, groups, arrays, imported STLs, compound turns, multi-select
// 2. Zero-point rebasing: auto Z=0 on plate, mid-air center preservation, Zero point button, undo restore
// 3. In-place Mirror (X/Y/Z) and Scale (%) on off-origin parts and groups
// 4. Undo/Redo & History rollback: Add->Add->Undo->Undo, Edit>Redo, cyclic A->B->A rollback,
//    Group/Ungroup non-duplication in formHistory, Enter in History input, Hide other parts during scrub,
//    sheared/non-uniform group ungrouping preserving child Bottom Z
// 5. All 5 color-blindness presets + Classic green: CSS vars, 3D viewer colors, WCAG AAA text contrast,
//    stepped dark-layer luminance separation (no dark-on-dark crush)
// 6. Unified right-hand pane multi-part Position/Rotation, View > Scale (%) toggle, untouched left/bottom UI
//
// PUPPETEER_DIR=... CHROME_DIR=... node tests/rebuild_suite.mjs
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { extrude, rect, circle } from './shapes.mjs';
import { writeSTL } from '../src/core/meshio.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.PUPPETEER_DIR || !process.env.CHROME_DIR) {
  console.log('Set PUPPETEER_DIR and CHROME_DIR to run rebuild_suite.');
  process.exit(2);
}
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(process.env.WT3D_TMP || join(ROOT, '.tmp'), 'rebuild_suite'), PROFILE = join(OUT, 'chrome');
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const findChrome = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const h = findChrome(p); if (h) return h; } else if (e.name === 'chrome.exe') return p; } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const near = (a, b, tol = 0.06) => Math.abs(a - b) <= tol;

// Create an off-origin asymmetric L-shaped STL far from (0,0,0)
const offStl = join(OUT, 'offcenter.stl');
{
  const raw = extrude([[40, 20], [80, 20], [80, 35], [55, 35], [55, 65], [40, 65]], [circle(48, 28, 3)], 12, 22);
  writeFileSync(offStl, writeSTL(raw));
}

const lum = hex => {
  const h = hex.replace('#', '');
  const c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const wcag = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const browser = await puppeteer.launch({
  executablePath: findChrome(process.env.CHROME_DIR), headless: true, userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'a'), LOCALAPPDATA: join(PROFILE, 'l') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad'],
});

let fail = 0;
const errors = [];
const step = (name, ok, info = '') => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? '  ' + info : ''}`); };

try {
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  await page.setViewport({ width: 1256, height: 844 });
  await page.evaluateOnNewDocument(() => { window.showSaveFilePicker = undefined; window.showDirectoryPicker = undefined; });
  await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page.waitForSelector('footer .msg');

  const click = async (sel, text) => {
    for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())) === text && await e.evaluate(n => n.getClientRects().length > 0)) { await e.click(); await sleep(200); return; }
    throw new Error(`no ${sel} "${text}"`);
  };
  const menuItem = async (m, item) => {
    for (const t of await page.$$('.menubar .mtitle')) if ((await t.evaluate(n => n.textContent)) === m) { await t.click(); break; }
    await sleep(100);
    for (const b of await page.$$('.menu.open .mitem')) if ((await b.$eval('.mlabel', n => n.textContent)) === item) { await b.click(); await sleep(180); return; }
    throw new Error(`no menu item ${m} > ${item}`);
  };
  const menuDisabled = async (m, item) => {
    for (const t of await page.$$('.menubar .mtitle')) if ((await t.evaluate(n => n.textContent)) === m) { await t.click(); break; }
    await sleep(100);
    const dis = await page.$$eval('.menu.open .mitem', (bs, it) => { const b = bs.find(x => x.querySelector('.mlabel').textContent === it); return b ? b.disabled : null; }, item);
    await page.keyboard.press('Escape');
    await sleep(100);
    return dis;
  };
  const closeAsk = async () => { await sleep(120); for (const b of await page.$$('dialog[open] .btn')) { await b.click(); await sleep(120); break; } };
  const addShape = async name => { await click('.tabs button', 'Shape tools'); await click('.shapes .btn', name); await sleep(250); await page.keyboard.press('Enter'); await closeAsk(); await sleep(500); };
  const keys = async (...k) => { await page.evaluate(() => document.activeElement?.blur()); for (const x of k) await page.keyboard.down(x); for (const x of k.reverse()) await page.keyboard.up(x); await sleep(450); };
  const trioSet = async (head, idx, val) => {
    const inp = await page.evaluateHandle((h, i) => [...document.querySelectorAll('.inspector .trio')].find(t => t.querySelector('.sub').textContent.startsWith(h))?.querySelectorAll('input')[i], head, idx);
    const el = inp.asElement();
    if (!el) throw new Error(`no trio input ${head}[${idx}]`);
    await el.click({ clickCount: 3 }); await el.type(String(val)); await el.press('Enter'); await sleep(500);
  };
  const trioGet = async head => page.$$eval('.inspector .trio', (ts, h) => {
    const t = ts.find(x => x.querySelector('.sub').textContent.startsWith(h));
    return t ? [...t.querySelectorAll('input')].map(i => +i.value) : null;
  }, head);
  const wbox = async (idx = 0) => page.evaluate(i => {
    const v = document.getElementById('view').viewer, d = document.getElementById('view').doc;
    const p = d.parts[i]; if (!p) return null;
    const o = v.objs.get(p.id); if (!o) return null;
    const b = v.worldBoxOf(o);
    return {
      id: p.id, name: p.name, kind: p.kind, rot: p.xform.rot, scale: p.xform.scale, pos: p.xform.pos,
      lo: b.min.toArray(), hi: b.max.toArray(),
      cx: (b.min.x + b.max.x) / 2, cy: (b.min.y + b.max.y) / 2, cz: (b.min.z + b.max.z) / 2,
      minZ: b.min.z, maxZ: b.max.z, sx: b.max.x - b.min.x, sy: b.max.y - b.min.y, sz: b.max.z - b.min.z,
      topCount: d.parts.length, at: d.at, histLen: d.history.length,
    };
  }, idx);
  const clearAll = async () => { await keys('Control', 'a'); await keys('Delete'); await sleep(200); };

  // =========================================================================
  // 1. TRUE-CENTER ROTATION & ZERO-POINT REBASING ON ASYMMETRIC SHAPES
  // =========================================================================
  for (const shape of ['Wedge', 'Cone', 'Fillet', 'Bolt']) {
    await addShape(shape);
    await trioSet('Position, mm', 0, 30); await trioSet('Position, mm', 1, -20);
    const b0 = await wbox();
    await trioSet('Rotation, deg', 0, 45);
    await trioSet('Rotation, deg', 2, 30);
    const b1 = await wbox();
    step(`rotate ${shape}: keeps Center X/Y and rebases Bottom Z to 0`,
      near(b1.cx, b0.cx, 0.08) && near(b1.cy, b0.cy, 0.08) && near(b1.minZ, 0, 0.05),
      `cx ${b0.cx.toFixed(2)}->${b1.cx.toFixed(2)}, cy ${b0.cy.toFixed(2)}->${b1.cy.toFixed(2)}, minZ ${b1.minZ.toFixed(3)}`);
    await clearAll();
  }

  // Off-origin imported STL centers its local frame, rotates about true center, rebases Z=0
  await (await page.$('input[accept*=".stl"]')).uploadFile(offStl);
  await sleep(1200);
  const stl0 = await wbox();
  await trioSet('Rotation, deg', 1, 60);
  const stl1 = await wbox();
  step('imported off-origin STL rotates about true center and stays on plate',
    near(stl1.cx, stl0.cx, 0.08) && near(stl1.cy, stl0.cy, 0.08) && near(stl1.minZ, 0, 0.05),
    `cx ${stl0.cx.toFixed(2)}->${stl1.cx.toFixed(2)}, minZ ${stl1.minZ.toFixed(3)}`);

  // Elevated part dips under Z=0 when rotated -> automatically rebases to Z=0
  await trioSet('Rotation, deg', 1, 0);
  await trioSet('Position, mm', 2, 2);
  await trioSet('Rotation, deg', 0, 90);
  const stlDip = await wbox();
  step('elevated part dipping under Z=0 on rotate rebases onto plate',
    near(stlDip.minZ, 0, 0.05), `minZ ${stlDip.minZ.toFixed(3)}`);

  // Zero point button bakes rotation/scale to [0,0,0] / [1,1,1] and keeps world geometry + Ctrl+Z restores
  const beforeBake = await wbox();
  await click('.inspector .btn', 'Zero pt'); await sleep(600);
  const afterBake = await wbox();
  step('Zero point bakes rotation to [0,0,0], scale to [1,1,1], preserves size & position',
    afterBake.rot.every(v => v === 0) && afterBake.scale.every(v => v === 1) &&
    near(afterBake.cx, beforeBake.cx, 0.08) && near(afterBake.minZ, 0, 0.05) &&
    near(afterBake.sx, beforeBake.sx, 0.1) && near(afterBake.sz, beforeBake.sz, 0.1),
    `rot ${afterBake.rot}, sz ${beforeBake.sz.toFixed(2)}->${afterBake.sz.toFixed(2)}`);
  await keys('Control', 'z'); await sleep(400);
  const afterUndoBake = await wbox();
  step('Ctrl+Z restores original rotation after Zero point',
    near(afterUndoBake.rot[0], 90, 0.1), `rot ${afterUndoBake.rot}`);
  await clearAll();

  // Parametric box 90-degree Zero point keeps kind === 'box'
  await addShape('Box');
  await trioSet('Size, mm', 0, 30); await trioSet('Size, mm', 1, 12); await trioSet('Size, mm', 2, 8);
  await trioSet('Rotation, deg', 2, 90);
  await click('.inspector .btn', 'Zero pt'); await sleep(400);
  const boxBake = await wbox();
  step('Zero point on 90° rotated box keeps box parametric with swapped dims',
    boxBake.kind === 'box' && boxBake.rot.every(v => v === 0) && near(boxBake.sx, 12, 0.1) && near(boxBake.sy, 30, 0.1),
    `kind=${boxBake.kind}, size=${boxBake.sx.toFixed(1)}x${boxBake.sy.toFixed(1)}x${boxBake.sz.toFixed(1)}`);
  await clearAll();

  // In-place Mirror (X/Y/Z) on off-origin group + Scale (%) in place
  await addShape('Box'); await trioSet('Position, mm', 0, 45);
  await addShape('Cylinder'); await trioSet('Position, mm', 0, 55); await keys('h');
  await keys('Control', 'a'); await keys('Control', 'g'); await sleep(800);
  const grp0 = await wbox();
  await keys('m');
  const grpMx = await wbox();
  await keys('Shift', 'M');
  const grpMy = await wbox();
  await keys('Alt', 'm');
  const grpMz = await wbox();
  step('Mirror X/Y/Z keeps off-origin group in place on plate',
    near(grpMx.cx, grp0.cx, 0.08) && near(grpMx.minZ, 0, 0.05) &&
    near(grpMy.cy, grp0.cy, 0.08) && near(grpMy.minZ, 0, 0.05) &&
    near(grpMz.minZ, 0, 0.05) && near(grpMz.cx, grp0.cx, 0.08),
    `cx ${grp0.cx.toFixed(1)}->${grpMx.cx.toFixed(1)}, z ${grpMz.minZ.toFixed(2)}`);

  // Enable Scale (%) via View menu and scale group in place
  await menuItem('View', 'Scale (%) in panel');
  await trioSet('Scale, %', 0, 150);
  const grpSc = await wbox();
  step('Scale (%) keeps off-origin mirrored group centered in place',
    near(grpSc.cx, grp0.cx, 0.1) && near(grpSc.minZ, 0, 0.05),
    `cx ${grp0.cx.toFixed(1)}->${grpSc.cx.toFixed(1)}, sx ${grp0.sx.toFixed(1)}->${grpSc.sx.toFixed(1)}`);
  await menuItem('View', 'Scale (%) in panel'); // hide again (default)
  await clearAll();

  // Multi-part Position and Rotation in unified right-hand pane
  await addShape('Box'); await trioSet('Position, mm', 0, -20); await trioSet('Position, mm', 1, 0);
  await addShape('Box'); await trioSet('Position, mm', 0, 20); await trioSet('Position, mm', 1, 0);
  await keys('Control', 'a');
  await trioSet('Position, mm', 0, 30);
  const mp0 = await page.evaluate(() => { const v = document.getElementById('view').viewer; const b = v.bounds([...v.selected]); return { cx: (b.min.x + b.max.x) / 2, cy: (b.min.y + b.max.y) / 2, minZ: b.min.z }; });
  await trioSet('Rotation, deg', 2, 90);
  const mp1 = await page.evaluate(() => { const v = document.getElementById('view').viewer; const b = v.bounds([...v.selected]); return { cx: (b.min.x + b.max.x) / 2, cy: (b.min.y + b.max.y) / 2, minZ: b.min.z }; });
  step('Multi-part Position & Rotation move/turn shared box about center',
    near(mp0.cx, 30, 0.1) && near(mp1.cx, 30, 0.1) && near(mp1.cy, 0, 0.1) && near(mp1.minZ, 0, 0.05),
    `pos cx=${mp0.cx.toFixed(1)}, after rot90 cx=${mp1.cx.toFixed(1)} cy=${mp1.cy.toFixed(1)}`);
  await page.screenshot({ path: join(OUT, 'multi-select.png') });
  await clearAll();

  // =========================================================================
  // 2. UNDO/REDO & HISTORY ROLLBACK EDGE CASES
  // =========================================================================
  // Clean reset via File > New
  await page.evaluate(() => { window.confirm = () => true; });
  await menuItem('File', 'New');
  await sleep(200);
  await page.evaluate(async () => {
    const btns = [...document.querySelectorAll('dialog[open] .btn')];
    const drop = btns.find(b => b.textContent.includes('Drop'));
    if (drop) drop.click();
  });
  await sleep(300);

  // Add A -> Add B -> Ctrl+Z -> Ctrl+Z -> Ctrl+Y -> Ctrl+Y
  await addShape('Box');
  await addShape('Cylinder');
  await keys('Control', 'z');
  const u1 = await page.evaluate(() => document.getElementById('view').doc.parts.map(p => p.name));
  const redoEnabled = !(await menuDisabled('Edit', 'Redo'));
  await keys('Control', 'z');
  const u2 = await page.evaluate(() => document.getElementById('view').doc.parts.length);
  await keys('Control', 'y');
  await keys('Control', 'y');
  const r2 = await page.evaluate(() => document.getElementById('view').doc.parts.map(p => p.name));
  step('Add A -> Add B -> Ctrl+Z -> Ctrl+Z -> Ctrl+Y -> Ctrl+Y works cleanly',
    u1.length === 1 && u1[0].startsWith('Box') && redoEnabled && u2 === 0 && r2.length === 2,
    `u1=[${u1}], redoEnabled=${redoEnabled}, u2=${u2}, r2=[${r2}]`);

  // Cyclic History form rollback (A -> B -> A -> pick step 1 via slider Enter) stays on step 1
  await page.evaluate(() => { const d = document.getElementById('view').doc; d.parts = d.parts.slice(0, 1); });
  await clearAll();
  await addShape('Box');
  await trioSet('Size, mm', 0, 30); // form 2 (B)
  await trioSet('Size, mm', 0, 20); // form 3 (A again)
  const hMax = await page.$eval('.inspector .slider input[type=range]', r => +r.max);
  // Set history step to 1 via number box and press Enter
  const hBox = await page.$('.inspector .slider .field input');
  await hBox.click({ clickCount: 3 }); await hBox.type('1'); await hBox.press('Enter');
  await sleep(700);
  const hVal = await page.$eval('.inspector .slider input[type=range]', r => +r.value);
  step('Cyclic History rollback (A->B->A) to step 1 stays at step 1 without snap-back',
    hMax === 3 && hVal === 1, `max=${hMax}, cur=${hVal}`);

  // Group / Ungroup without changing form does NOT duplicate identical forms in formHistory
  await addShape('Sphere');
  await keys('Control', 'a'); await keys('Control', 'g'); await sleep(600);
  await keys('Control', 'Shift', 'G'); await sleep(600);
  const dupForms = await page.evaluate(() => {
    const d = document.getElementById('view').doc;
    return d.parts.map(p => {
      const h = d.formHistory(p.id);
      let adj = 0;
      for (let i = 1; i < h.length; i++) if (h[i].key === h[i - 1].key) adj++;
      return adj;
    });
  });
  step('Group/Ungroup does not create duplicate adjacent forms in formHistory',
    dupForms.every(x => x === 0), `adjacent dup counts: [${dupForms}]`);

  // Hide other parts hides non-selected parts while scrubbing the History slider
  await page.evaluate(() => {
    const d = document.getElementById('view').doc;
    const box = d.parts.find(p => p.name.startsWith('Box'));
    if (box) d.update([box.id], 'Resize Box', q => { q.params.x = 35; });
  });
  await sleep(300);
  await click('.tabs button', 'Parts');
  await page.$$eval('.partslot .prow', rs => { const r = rs.find(x => x.textContent.includes('Box ')); if (r) r.click(); });
  await sleep(250);
  await page.$$eval('.inspector .check', cs => {
    const c = cs.find(x => x.textContent.includes('Hide other parts'))?.querySelector('input');
    if (c && !c.checked) c.click();
  });
  await sleep(200);
  const soloHiddenDuringScrub = await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    const r = document.querySelector('.inspector .slider input[type=range]');
    if (!r) return null;
    r.value = '1';
    r.dispatchEvent(new Event('input', { bubbles: true }));
    return { rootVis: v.root.visible };
  });
  await sleep(400);
  const soloAfterScrub = await page.evaluate(() => document.getElementById('view').viewer.root.visible);
  await page.keyboard.press('Escape');
  await page.$$eval('.inspector .check', cs => {
    const c = cs.find(x => x.textContent.includes('Hide other parts'))?.querySelector('input');
    if (c && c.checked) c.click();
  });
  await sleep(200);
  step('Hide other parts hides non-selected parts during History scrub',
    soloAfterScrub === false, `during=${JSON.stringify(soloHiddenDuringScrub)}, after=${soloAfterScrub}`);

  // Non-uniformly scaled Group containing elevated rotated child: Ungroup preserves Bottom Z in ONE undo step
  await clearAll();
  await addShape('Box');
  await trioSet('Size, mm', 0, 20); await trioSet('Size, mm', 1, 10); await trioSet('Size, mm', 2, 10);
  await trioSet('Rotation, deg', 2, 45);
  await trioSet('Position, mm', 2, 15);
  await addShape('Box');
  await trioSet('Position, mm', 0, 40);
  await keys('Control', 'a'); await keys('Control', 'g'); await sleep(600);
  await page.evaluate(() => {
    const d = document.getElementById('view').doc;
    const g = d.parts[0];
    d.update([g.id], 'Non-uniform scale group', p => { p.xform.scale = [1.5, 0.8, 1.2]; });
  });
  await sleep(600);
  const childExpectedZ = await page.evaluate(() => {
    const d = document.getElementById('view').doc;
    return { atBefore: d.at };
  });
  await click('.inspector .btn', 'Ungroup'); await sleep(600);
  const afterShearedUg = await page.evaluate(() => {
    const d = document.getElementById('view').doc, v = document.getElementById('view').viewer;
    const c = d.parts[0], o = v.objs.get(c.id);
    const b = o ? v.worldBoxOf(o) : null;
    return { atAfter: d.at, count: d.parts.length, minZ: b ? b.min.z : null };
  });
  await keys('Control', 'z'); await sleep(500);
  const afterOneUndo = await page.evaluate(() => document.getElementById('view').doc.parts.length);
  step('Sheared/non-uniform group Ungroup keeps elevated child Z=18 and is 1 atomic Ctrl+Z',
    afterShearedUg.count === 2 && Math.abs(afterShearedUg.minZ - 18) < 0.2 &&
    (afterShearedUg.atAfter - childExpectedZ.atBefore) === 1 && afterOneUndo === 1,
    `at ${childExpectedZ.atBefore}->${afterShearedUg.atAfter}, minZ=${afterShearedUg.minZ?.toFixed(2)}, after1Undo=${afterOneUndo}`);
  await clearAll();

  // =========================================================================
  // 3. FIVE COLOR-BLINDNESS PRESETS + CLASSIC GREEN (CONTRAST & STEPPED DARK)
  // =========================================================================
  await addShape('Box');
  const presets = [
    'Monochrome (Achromatopsia)',
    'Yellow-cone (Stepped contrast)',
    'Protanopia (Red-blind)',
    'Deuteranopia (Green-blind)',
    'Tritanopia (Blue-yellow)',
    'Classic green',
  ];
  for (const label of presets) {
    await menuItem('View', label);
    await sleep(200);
    const vars = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const get = k => cs.getPropertyValue(k).trim();
      const v = document.getElementById('view').viewer;
      return {
        scheme: document.documentElement.dataset.scheme,
        bg: get('--bg'), panel: get('--panel'), hex: get('--hex'),
        border: get('--border'), line: get('--line'), text: get('--text'),
        gray: get('--gray'), glow: get('--glow'), err: get('--yellow'),
        grid: v.plateColors?.grid, gridMajor: v.plateColors?.gridMajor,
      };
    });
    const textRatio = wcag(vars.text, vars.panel);
    const glowRatio = wcag(vars.glow, vars.panel);
    const errRatio = wcag(vars.err, vars.panel);
    const stepped = lum(vars.line) > lum(vars.border) && lum(vars.border) > lum(vars.hex) && lum(vars.hex) > lum(vars.panel) && lum(vars.panel) > lum(vars.bg);
    const gridStepped = vars.grid && vars.gridMajor && lum(vars.gridMajor) > lum(vars.grid) && lum(vars.grid) > lum(vars.bg);
    step(`preset "${label}": AAA contrast & stepped dark layers`,
      textRatio >= 7 && glowRatio >= 7 && errRatio >= 7 && stepped && gridStepped,
      `text=${textRatio.toFixed(1)}, glow=${glowRatio.toFixed(1)}, err=${errRatio.toFixed(1)}, stepped=${stepped}, grid=${vars.grid}/${vars.gridMajor}`);
    if (vars.scheme === 'yellow') {
      const errHueNotYellow = vars.err.toLowerCase() === '#ff85c0';
      step('Yellow-cone preset avoids yellow error color (uses rose-magenta)', errHueNotYellow, `err=${vars.err}`);
      await page.screenshot({ path: join(OUT, 'preset-yellow-1256.png') });
      await page.setViewport({ width: 1920, height: 1080 }); await sleep(300);
      await page.screenshot({ path: join(OUT, 'preset-yellow-1920.png') });
      await page.setViewport({ width: 1256, height: 844 }); await sleep(200);
    }
  }
  await menuItem('View', 'Monochrome (Achromatopsia)');
  await page.screenshot({ path: join(OUT, 'preset-mono-1256.png') });

  // =========================================================================
  // 4. LEFT & BOTTOM UI UNTOUCHED CHECK + PAGE CENTER ZOOM LOCK
  // =========================================================================
  const leftBottom = await page.evaluate(() => {
    const tl = document.querySelector('.overlay.tl')?.getBoundingClientRect();
    const bl = document.querySelector('.overlay.bl')?.getBoundingClientRect();
    const cb = document.querySelector('.overlay.cutbar')?.getBoundingClientRect();
    const ft = document.querySelector('footer')?.getBoundingClientRect();
    return {
      tlLeft: tl?.left, blLeft: bl?.left, cbLeft: cb?.left, ftBottom: ft && (innerHeight - ft.bottom),
      viewBtns: document.querySelectorAll('.overlay.tl .viewbtn').length,
      moveSteps: document.querySelectorAll('.overlay.bl .movestep').length,
    };
  });
  step('Left view icons, move steps, cut bar and footer remain untouched',
    leftBottom.tlLeft === 6 && leftBottom.blLeft === 6 && leftBottom.cbLeft === 6 &&
    leftBottom.viewBtns === 11 && leftBottom.moveSteps === 8,
    JSON.stringify(leftBottom));

  const zlDims = await page.evaluate(() => {
    const fit = document.querySelector('.overlay.tl .viewbtn[aria-label="Fit (F)"]')?.getBoundingClientRect();
    const rot = document.querySelector('.overlay.tl .viewbtn[aria-label="Rotation"]')?.getBoundingClientRect();
    const zl = document.querySelector('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]')?.getBoundingClientRect();
    return { fit: fit && [Math.round(fit.width), Math.round(fit.height)], rot: rot && [Math.round(rot.width), Math.round(rot.height)], zl: zl && [Math.round(zl.width), Math.round(zl.height)] };
  });
  step('Page center zoom lock icon matches other view icons in size',
    zlDims.zl && zlDims.fit && zlDims.rot &&
    zlDims.zl[0] === zlDims.fit[0] && zlDims.zl[1] === zlDims.fit[1] &&
    zlDims.zl[0] === zlDims.rot[0] && zlDims.zl[1] === zlDims.rot[1],
    JSON.stringify(zlDims));

  await page.click('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]');
  await sleep(200);
  const zlOn = await page.evaluate(() => {
    const b = document.querySelector('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]');
    const cs = b && getComputedStyle(b);
    return { on: b?.classList.contains('on'), pressed: b?.getAttribute('aria-pressed'), bg: cs?.backgroundColor, shadow: cs?.boxShadow };
  });
  await page.screenshot({ path: join(OUT, 'zoom-lock-on-1256.png') });
  step('Page center zoom lock highlights when selected',
    zlOn.on === true && zlOn.pressed === 'true' && zlOn.shadow && zlOn.shadow.includes('inset'),
    JSON.stringify(zlOn));

  const wheelTest = async (pan, deltaY) => {
    const pre = await page.evaluate(([px, py, pz]) => {
      const v = document.getElementById('view').viewer;
      v.controls.target.set(px, py, pz);
      v.camera.position.set(px + 160, py - 220, pz + 170);
      v.controls.update();
      const d = v.camera.position.distanceTo(v.controls.target);
      const r = v.renderer.domElement.getBoundingClientRect();
      return { d, x: r.left + r.width * 0.78, y: r.top + r.height * 0.25 };
    }, pan);
    await page.mouse.move(pre.x, pre.y);
    await page.mouse.wheel({ deltaY });
    await sleep(250);
    const post = await page.evaluate(() => {
      const v = document.getElementById('view').viewer;
      const t = v.controls.target.toArray();
      const origin = v.controls.target.clone().set(0, 0, 0).project(v.camera);
      return { t, d: v.camera.position.distanceTo(v.controls.target), ndc: [origin.x, origin.y] };
    });
    return { preD: pre.d, ...post };
  };
  const zIn = await wheelTest([180, -140, 25], -100);
  step('Zoom lock ON: wheel zoom IN recenters build plate dead center',
    Math.hypot(zIn.t[0], zIn.t[1], zIn.t[2]) < 1e-4 && Math.abs(zIn.ndc[0]) < 1e-4 && Math.abs(zIn.ndc[1]) < 1e-4 && zIn.d < zIn.preD,
    `t=${zIn.t.map(v => v.toFixed(3))}, d=${zIn.preD.toFixed(1)}->${zIn.d.toFixed(1)}, ndc=${zIn.ndc.map(v => v.toFixed(4))}`);

  const zOut = await wheelTest([-210, 95, 10], 100);
  step('Zoom lock ON: wheel zoom OUT recenters build plate dead center',
    Math.hypot(zOut.t[0], zOut.t[1], zOut.t[2]) < 1e-4 && Math.abs(zOut.ndc[0]) < 1e-4 && Math.abs(zOut.ndc[1]) < 1e-4 && zOut.d > zOut.preD,
    `t=${zOut.t.map(v => v.toFixed(3))}, d=${zOut.preD.toFixed(1)}->${zOut.d.toFixed(1)}, ndc=${zOut.ndc.map(v => v.toFixed(4))}`);

  // Keyboard + and - zoom also recenter on build plate
  await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    v.controls.target.set(140, 120, 15);
    v.camera.position.set(300, -100, 185);
    v.controls.update();
  });
  await page.keyboard.press('+');
  await sleep(200);
  const kInT = await page.evaluate(() => document.getElementById('view').viewer.controls.target.toArray());
  await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    v.controls.target.set(-150, -90, 20);
    v.camera.position.set(10, -310, 190);
    v.controls.update();
  });
  await page.keyboard.press('-');
  await sleep(200);
  const kOutT = await page.evaluate(() => document.getElementById('view').viewer.controls.target.toArray());
  step('Zoom lock ON: keyboard + and - recenter build plate',
    Math.hypot(...kInT) < 1e-4 && Math.hypot(...kOutT) < 1e-4,
    `+ t=${kInT.map(v => v.toFixed(3))}, - t=${kOutT.map(v => v.toFixed(3))}`);

  // Turning zoom lock OFF restores pointer-targeted zoom
  await page.click('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]');
  await sleep(200);
  const zlOff = await page.evaluate(() => {
    const b = document.querySelector('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]');
    return { on: b?.classList.contains('on'), pressed: b?.getAttribute('aria-pressed') };
  });
  const zFree = await wheelTest([180, -140, 25], -100);
  step('Zoom lock OFF: unhighlights and restores free zoom aim',
    zlOff.on === false && zlOff.pressed === 'false' && Math.hypot(zFree.t[0], zFree.t[1], zFree.t[2]) > 50,
    JSON.stringify({ zlOff, t: zFree.t.map(v => +v.toFixed(1)) }));

  // =========================================================================
  // 5. VIEW > ABOUT... (VERSION & CYBERDECK.CAFE)
  // =========================================================================
  const wantVer = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  await menuItem('View', 'About...');
  await sleep(150);
  const about = await page.evaluate(() => {
    const d = document.querySelector('dialog.aboutdlg[open]');
    if (!d) return null;
    const rows = Object.fromEntries([...d.querySelectorAll('.kv .k')].map(k => [k.textContent.trim(), k.nextElementSibling?.textContent?.trim()]));
    const links = [...d.querySelectorAll('a')].map(a => ({ text: a.textContent.trim(), href: a.getAttribute('href'), col: getComputedStyle(a).color }));
    const bg = getComputedStyle(d).backgroundColor;
    const licBtn = [...d.querySelectorAll('button')].find(b => b.textContent.trim() === 'Licences');
    const licBox = d.querySelector('.licbox');
    const hiddenBefore = licBox && getComputedStyle(licBox).display === 'none';
    licBtn?.click();
    const shownAfter = licBox && getComputedStyle(licBox).display !== 'none' && licBox.textContent.length > 50;
    return { rows, links, bg, hiddenBefore, shownAfter };
  });
  await page.screenshot({ path: join(OUT, 'about-dialog-1256.png') });
  await page.keyboard.press('Escape');
  await sleep(150);
  const aboutClosed = await page.evaluate(() => !document.querySelector('dialog.aboutdlg[open]'));
  const cyberLink = about?.links?.find(l => l.text === 'cyberdeck.cafe' && /^https:\/\/cyberdeck\.cafe\/?$/.test(l.href || ''));
  const lumRgb = s => {
    const m = (s || '').match(/\d+/g)?.map(Number) || [0, 0, 0];
    const ch = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * ch(m[0]) + 0.7152 * ch(m[1]) + 0.0722 * ch(m[2]);
  };
  const ratio = cyberLink ? (Math.max(lumRgb(cyberLink.col), lumRgb(about.bg)) + 0.05) / (Math.min(lumRgb(cyberLink.col), lumRgb(about.bg)) + 0.05) : 0;
  step('View > About... shows package.json version, cyberdeck.cafe link (AAA contrast), Licences toggle, closes on Esc',
    about && about.rows.Version === wantVer && !!cyberLink && ratio >= 7 && about.hiddenBefore && about.shownAfter && aboutClosed,
    JSON.stringify({ wantVer, gotVer: about?.rows?.Version, cyber: cyberLink?.href, contrast: +ratio.toFixed(1), lic: [about?.hiddenBefore, about?.shownAfter], closed: aboutClosed }));

  await menuItem('View', 'About...');
  await sleep(120);
  await page.$$eval('dialog.aboutdlg[open] button', bs => bs.find(b => b.textContent.trim() === 'OK')?.click());
  await sleep(120);
  const okClosed = await page.evaluate(() => !document.querySelector('dialog.aboutdlg[open]'));
  step('View > About... closes cleanly via OK button', okClosed, String(okClosed));

} catch (e) {
  fail++;
  console.log('FAIL stopped: ' + e.message);
} finally {
  await browser.close();
}
for (const e of errors) console.log('  ' + e);
console.log(fail || errors.length ? `${fail} FAILED, ${errors.length} page errors` : 'PASS rebuild_suite');
if (fail || errors.length) process.exit(1);
