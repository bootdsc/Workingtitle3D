// The 12-02 additions, headless and muted: Thread, Bolt and Nut shapes, a box's corner radius,
// Array (line, ring, then Ungroup), Mirror copy, Lay flat, Hull, Arrange, the Revolve and Twist
// steps, a 3MF export with one object per part and its color, the Edge shaper preview in the
// scheme's colors, and Esc closing Fit and Connect. Screenshots go to .tmp/newparts; delete after.
// node tests/newparts.mjs   (PUPPETEER_DIR and CHROME_DIR as for browser.mjs)
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.PUPPETEER_DIR || !process.env.CHROME_DIR) { console.log('Set PUPPETEER_DIR and CHROME_DIR.'); process.exit(2); }
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(process.env.WT3D_TMP || join(ROOT, '.tmp'), 'newparts');
const PROFILE = join(OUT, 'chrome');
const DL = join(OUT, 'dl');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(DL, { recursive: true });
const findChrome = dir => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const hit = findChrome(p); if (hit) return hit; } else if (e.name === 'chrome.exe') return p;
  }
  return null;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: findChrome(process.env.CHROME_DIR), headless: 'new', userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'appdata'), LOCALAPPDATA: join(PROFILE, 'local') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad'],
});
let fail = 0;
const errors = [];
const step = (name, ok, info = '') => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? '  ' + String(info).slice(0, 300) : ''}`); };
const near = (a, b, d = 0.05) => Math.abs(a - b) <= d;
try {
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  await page.setViewport({ width: 1256, height: 844 });
  await page.evaluateOnNewDocument(() => { window.showSaveFilePicker = undefined; window.showDirectoryPicker = undefined; });
  await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page.waitForSelector('footer .msg');
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });

  const statusText = () => page.$eval('footer .msg', e => (e.classList.contains('err') ? 'ERROR ' : '') + e.textContent);
  const waitStatus = async (re, ms = 120000) => { const t = Date.now(); while (Date.now() - t < ms) { const s = await statusText(); if (re.test(s)) return s; await sleep(100); } return `TIMEOUT ${re}: ${await statusText()}`; };
  const settle = async () => {
    for (let i = 0; i < 300; i++) {
      const busy = await page.evaluate(() => document.querySelector('footer').classList.contains('busy') || /\.\.\.$/.test(document.querySelector('footer .msg').textContent));
      if (!busy) break;
      await sleep(100);
    }
    await sleep(300);
  };
  const click = async (sel, text) => {
    for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())) === text && await e.evaluate(n => n.offsetParent !== null)) { await e.click(); await sleep(150); return; }
    throw new Error(`no ${sel} "${text}"`);
  };
  const key = async (k, mod) => { if (mod) await page.keyboard.down(mod); await page.keyboard.press(k); if (mod) await page.keyboard.up(mod); await sleep(250); };
  const shot = async name => { await settle(); await page.screenshot({ path: join(OUT, name + '.png') }); };
  const closeAsk = async () => { for (let i = 0; i < 8 && !(await page.$('dialog[open]')); i++) await sleep(50); for (const b of await page.$$('dialog[open] .btn')) if ((await b.evaluate(n => n.textContent)) === 'Cancel') { await b.click(); await sleep(150); } };
  const addShape = async name => { await click('.tabs button', 'Shape tools'); await click('.shapes .btn', name); await sleep(300); await key('Enter'); await closeAsk(); await settle(); };
  const clear = async () => { await key('Escape'); await key('a', 'Control'); await key('Delete'); await settle(); };
  // a field in a three-box row ("Size, mm", "Rotation, deg", "Position, mm"), by its heading
  const trioSet = async (title, i, value) => {
    const inputs = await page.$$eval('.inspector .trio', (ts, title) => ts.findIndex(t => t.querySelector('.sub span')?.textContent === title), title);
    if (inputs < 0) throw new Error('no row ' + title);
    const trio = (await page.$$('.inspector .trio'))[inputs];
    const inp = (await trio.$$('input'))[i];
    await inp.click({ clickCount: 3 }); await inp.type(String(value)); await inp.press('Enter');
    await settle();
  };
  const fieldSet = async (label, value) => {
    for (const f of await page.$$('.inspector .field')) if ((await f.$eval('label', l => l.textContent)) === label && await f.evaluate(n => n.offsetParent !== null)) {
      const i = await f.$('input'); await i.click({ clickCount: 3 }); await i.type(String(value)); await i.press('Enter'); await settle(); return;
    }
    throw new Error('no field ' + label);
  };
  // every part in the view: name, kind, triangles, box in the world
  const parts = () => page.evaluate(() => {
    const v = document.getElementById('view').viewer, B = v.bounds().constructor;
    return [...v.objs.values()].filter(o => o.part).map(o => {
      o.group.updateMatrixWorld(true);
      const b = new B().setFromObject(o.mesh);
      return { name: o.part.name, kind: o.part.kind, rot: o.part.xform.rot, tris: o.mesh.geometry.attributes.position.count / 3,
        lo: [b.min.x, b.min.y, b.min.z], hi: [b.max.x, b.max.y, b.max.z] };
    });
  });
  const size = p => p.hi.map((v, i) => +(v - p.lo[i]).toFixed(3));
  // the array panel's "N copies in all"
  const copiesNote = async () => +((await page.$$eval('.inspector .note', ns => ns.map(n => n.textContent).find(t => / in all/.test(t)) || '')).match(/\d+/)?.[0] ?? NaN);

  // ---- threads: a rod, a bolt and a nut are closed solids with turns in them ----------------------
  await addShape('Thread'); await addShape('Bolt'); await addShape('Nut');
  let ps = await parts();
  const by = n => ps.find(p => p.name.startsWith(n));
  step('Thread, Bolt and Nut build', ['Thread', 'Bolt', 'Nut'].every(n => by(n)?.tris > 500), JSON.stringify(ps.map(p => [p.name, p.tris, size(p)])));
  await shot('1-threads');
  await clear();

  // ---- box corner radius: rounded, same outer size --------------------------------------------------
  await addShape('Box');
  await fieldSet('Corner radius', 3);
  ps = await parts();
  step('box corner radius rounds it, outer size kept', ps.length === 1 && ps[0].tris > 100 && size(ps[0]).every(s => near(s, 20, 0.02)), `${ps[0]?.tris} triangles, ${size(ps[0] || { lo: [0, 0, 0], hi: [0, 0, 0] })}`);
  await shot('2-rounded');

  // ---- array: a line, then a ring, then Ungroup into single parts -----------------------------------
  await click('.inspector .btn', 'Array'); await settle();
  ps = await parts();
  const lineCount = await copiesNote();
  step('Array makes one editable part', ps.length === 1 && ps[0].kind === 'array' && size(ps[0])[0] > 40, `${ps.map(p => p.kind)}; ${size(ps[0])}; ${lineCount} copies`);
  await shot('3-array-line');
  await click('.inspector .seg button', 'Ring'); await settle();
  const ring = (await parts())[0];
  step('Ring spreads the copies round', ring && size(ring)[1] > 40 && size(ring)[0] > 40, size(ring));
  await shot('4-array-ring');
  const copies = await copiesNote();
  await click('.inspector .btn', 'Ungroup'); await settle();
  ps = await parts();
  step('Ungroup of an array gives each copy as a part', ps.length === copies && copies > 1, `${ps.length} parts, ${copies} copies`);
  await clear();

  // ---- mirror copy: a second part touching the first on the right -----------------------------------
  await addShape('Box');
  await click('.inspector .btn', 'Mirror'); await settle();
  ps = await parts();
  step('Mirror copy adds a copy touching it on the right', ps.length === 2 && near(ps[1].lo[0], ps[0].hi[0], 0.01), JSON.stringify(ps.map(p => [p.name, p.lo[0], p.hi[0]])));
  await clear();

  // ---- lay flat: a tilted box put back down on a face ----------------------------------------------
  await addShape('Box');
  await trioSet('Size, mm', 2, 6);
  await trioSet('Rotation, deg', 0, 30);
  const tilted = (await parts())[0];
  await click('.inspector .btn', 'Lay flat'); await sleep(300);
  await key('n'); await settle();
  await key('Escape');
  const flat = (await parts())[0];
  step('Lay flat puts its largest face down on the plate', near(flat.lo[2], 0, 0.01) && near(size(flat)[2], 6, 0.02),
    `tilted height ${size(tilted)[2]}, now ${size(flat)}, bottom ${flat.lo[2].toFixed(3)}, rot ${flat.rot}`);
  await clear();

  // ---- hull: two boxes apart wrap into one solid spanning both --------------------------------------
  await addShape('Box'); await addShape('Box');
  await trioSet('Position, mm', 0, 40);
  await key('a', 'Control');
  await click('.inspector .btn', 'Hull'); await settle();
  ps = await parts();
  step('Hull wraps two boxes into one part spanning both, named Hull', ps.length === 1 && ps[0].name === 'Hull 1' && near(size(ps[0])[0], 60, 0.05),JSON.stringify(ps.map(p => [p.name, size(p)])));
  await shot('5-hull');
  await clear();

  // ---- arrange: three boxes on one spot set out apart, each on the plate ----------------------------
  await addShape('Box'); await addShape('Box'); await addShape('Box');
  await key('A', 'Shift'); await settle();
  ps = await parts();
  const overlap = (a, b) => a.lo[0] < b.hi[0] - 0.01 && b.lo[0] < a.hi[0] - 0.01 && a.lo[1] < b.hi[1] - 0.01 && b.lo[1] < a.hi[1] - 0.01;
  const clash = ps.some((a, i) => ps.some((b, j) => j > i && overlap(a, b)));
  step('Arrange sets the parts out apart, each on the plate', ps.length === 3 && !clash && ps.every(p => near(p.lo[2], 0, 0.01)), JSON.stringify(ps.map(p => [p.lo[0].toFixed(1), p.lo[1].toFixed(1), p.lo[2].toFixed(2)])));
  await shot('6-arrange');
  await clear();

  // ---- Revolve and Twist steps apply --------------------------------------------------------------------
  // Revolve spins a flat profile: on a box it is greyed and says so (no donut)
  {
    await addShape('Box');
    await click('.inspector .btn', 'Revolve'); await sleep(400);
    const s = await page.$eval('footer .msg', e => e.textContent);
    const open = await page.$$eval('aside .btn', bs => bs.some(b => b.textContent === 'Apply' && b.offsetParent !== null));
    step('Revolve on a box is refused with its reason', !open && /Revolve/.test(s) && /profile|flat/i.test(s), s);
    await clear();
  }
  for (const tool of ['Twist']) {
    await addShape('Box');
    await click('.inspector .btn', tool); await sleep(400);
    await click('aside .btn', 'Apply');
    const s = await waitStatus(/added to|ERROR/);
    await settle();
    step(`${tool} step applies`, /added to/.test(s), s);
    await shot(`7-${tool.toLowerCase()}`);
    await clear();
  }

  // ---- 3MF: two colored parts go out as two objects, each with its color ------------------------------
  await addShape('Box');
  await click('.inspector .colorbtn', 'Color'); await sleep(200);
  await (await page.$$('.citem'))[3].click(); await settle();
  await addShape('Box');
  await trioSet('Position, mm', 0, 30);
  await click('.inspector .colorbtn', 'Color'); await sleep(200);
  await (await page.$$('.citem'))[6].click(); await settle();
  await key('Escape');
  await key('e', 'Control'); await sleep(400);
  if (!(await page.$('dialog.expdlg[open]'))) {
    for (const t of await page.$$('.menubar .mtitle')) if ((await t.evaluate(n => n.textContent)) === 'File') { await t.click(); break; }
    await sleep(150);
    for (const b of await page.$$('.menu.open .mitem')) if ((await b.$eval('.mlabel', n => n.textContent)).startsWith('Export')) { await b.click(); break; }
    await sleep(300);
  }
  await click('dialog[open] .seg button', '3MF');
  const note = await page.$eval('dialog[open] .note', n => n.textContent);
  await click('dialog[open] .btn', 'Export');
  const s3 = await waitStatus(/Exported|ERROR/);
  let file = '';
  for (let i = 0; i < 50 && !file; i++) { file = readdirSync(DL).find(f => f.endsWith('.3mf') && !f.endsWith('.crdownload')) || ''; if (!file) await sleep(100); }
  const text = file ? readFileSync(join(DL, file)).toString('latin1') : '';
  const objects = (text.match(/<object /g) || []).length, colors = (text.match(/displaycolor=/g) || []).length;
  step('3MF keeps each part as an object with its color', objects === 2 && colors === 2 && /2 objects/.test(note), `${objects} objects, ${colors} colors; ${note}; ${s3}`);
  await clear();

  // ---- the Edge shaper preview draws in the scheme's colors -------------------------------------------
  await addShape('Box');
  await click('.inspector .btn', 'Edge shaper'); await sleep(500);
  const fills = await page.evaluate(() => {
    const poly = document.querySelector('aside svg polygon'), cs = getComputedStyle(document.documentElement);
    if (!poly) return null;
    const probe = document.createElement('i'); document.body.append(probe);
    const as = v => { probe.style.color = v; return getComputedStyle(probe).color; };
    const out = { fill: getComputedStyle(poly).fill, want: as(cs.getPropertyValue('--green-dk')), stroke: getComputedStyle(poly).stroke, wantS: as(cs.getPropertyValue('--glow')) };
    probe.remove();
    return out;
  });
  step('Edge shaper preview in the scheme colors', fills && fills.fill === fills.want && fills.stroke === fills.wantS, JSON.stringify(fills));
  await key('Escape');

  // ---- printer bed: a preset sets it, the panel says when a part reaches past it -------------------
  await clear();
  const menuItem = async (m, item) => {
    for (const t of await page.$$('.menubar .mtitle')) if ((await t.evaluate(n => n.textContent)) === m) { await t.click(); break; }
    await sleep(150);
    for (const b of await page.$$('.menu.open .mitem')) if ((await b.$eval('.mlabel', n => n.textContent)).startsWith(item)) { await b.click(); await sleep(250); return; }
    throw new Error(`no menu item ${m} > ${item}`);
  };
  await menuItem('View', 'Grid and printer');
  await click('.btn', '220'); await sleep(200);
  const bedSet = await page.evaluate(() => document.getElementById('view').viewer.bed);
  const pressed = await page.$$eval('.btn[aria-pressed="true"]', bs => bs.map(b => b.textContent));
  await shot('9-grid-printer');
  await click('.btn', 'Done');
  await addShape('Box');
  await trioSet('Position, mm', 0, 0); await trioSet('Position, mm', 1, 0);
  await trioSet('Size, mm', 0, 300);
  const pastNote = await page.$eval('.inspector .bednote', n => n.textContent).catch(() => '');
  await trioSet('Size, mm', 0, 20);
  const fitNote = await page.$eval('.inspector .bednote', n => n.textContent).catch(() => '');
  step('printer bed: preset, outline, past and fits in words',
    bedSet?.w === 220 && bedSet?.h === 250 && pressed.join() === '220' && /^Past the 220 x 220 x 250 bed: X by 40\.00 mm/.test(pastNote) && /^Fits the 220 x 220 x 250 bed/.test(fitNote),
    `${JSON.stringify(bedSet)}; pressed ${pressed}; "${pastNote}"; "${fitNote}"`);

  // ---- overhangs: a raised box's underside is striped, the same box on the plate is not --------------
  await menuItem('View', 'Show overhangs');
  await trioSet('Position, mm', 2, 10);
  await key('Escape');
  await page.click('.viewbtn[aria-label="Bottom"]'); await settle();
  const stripes = async () => {
    const [cx, cy] = await page.evaluate(() => {
      const v = document.getElementById('view').viewer, b = v.bounds(), c = b.getCenter(new b.min.constructor());
      const q = c.project(v.camera), r = v.renderer.domElement.getBoundingClientRect();
      return [r.left + (q.x + 1) / 2 * r.width, r.top + (1 - q.y) / 2 * r.height];
    });
    const b64 = await page.screenshot({ encoding: 'base64', clip: { x: cx - 20, y: cy - 20, width: 40, height: 40 } });
    return page.evaluate(async b64 => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = new OffscreenCanvas(img.width, img.height), x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, img.width, img.height).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) lit++;
      return lit / (d.length / 4);
    }, b64);
  };
  const raised = await stripes();
  await shot('10-overhang-raised');
  const rows = await page.$$('.partfly .prow');
  if (rows.length) { await rows[0].click(); await sleep(300); } else await key('a', 'Control');
  await trioSet('Position, mm', 2, 0);
  await key('Escape');
  await page.click('.viewbtn[aria-label="Bottom"]'); await settle();
  const resting = await stripes();
  step('overhangs: underside striped when raised, plain on the plate', raised > 0.15 && raised < 0.6 && resting < 0.02, `striped share raised ${raised.toFixed(2)}, resting ${resting.toFixed(2)}`);
  await menuItem('View', 'Show overhangs');
  await menuItem('View', 'Grid and printer'); await click('.btn', 'None'); await click('.btn', 'Done');
  await clear();

  // ---- Esc closes Fit and Connect ---------------------------------------------------------------------
  await addShape('Box');
  for (const tool of ['Fit', 'Connect']) {
    await click('.inspector .btn', tool); await sleep(400);
    const open = await page.$$eval('aside .btn', bs => bs.some(b => b.textContent === 'Apply' && b.offsetParent !== null));
    await page.mouse.move(500, 400);
    await key('Escape');
    const after = await page.$$eval('aside .btn', bs => bs.some(b => b.textContent === 'Apply' && b.offsetParent !== null));
    step(`Esc closes ${tool}`, open && !after, `open ${open}, after Esc ${after}`);
    await shot(`8-esc-${tool.toLowerCase()}`);
    const rows = await page.$$('.partfly .prow');
    if (rows.length) { await rows[0].click(); await sleep(300); }
  }
} catch (e) { step('ran', false, e.stack || e.message); }
await browser.close();
for (const e of errors) console.log(e);
step('no page errors', !errors.length);
console.log(`VERDICT: ${fail ? `FAIL (${fail})` : 'PASS'}`);
process.exit(fail ? 1 : 0);
