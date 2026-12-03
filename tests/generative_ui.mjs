// Drive the built page headless and muted: a 60 mm bar, the Generative frame step, one held
// face and one pushed face clicked on the view, a preview. Screenshots at 1256x844 (panel top
// and scrolled) and 1920x1080 go to .tmp/generative_ui; delete them after.
// node tests/generative_ui.mjs   (PUPPETEER_DIR and CHROME_DIR as for browser.mjs)
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.PUPPETEER_DIR || !process.env.CHROME_DIR) { console.log('Set PUPPETEER_DIR and CHROME_DIR.'); process.exit(2); }
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(ROOT, '.tmp', 'generative_ui');
const PROFILE = join(OUT, 'chrome');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
function findChrome(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const hit = findChrome(p); if (hit) return hit; } else if (e.name === 'chrome.exe') return p;
  }
  return null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: findChrome(process.env.CHROME_DIR), headless: 'new', userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'appdata'), LOCALAPPDATA: join(PROFILE, 'local') },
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
  await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  const statusText = () => page.$eval('footer .msg', e => (e.classList.contains('err') ? 'ERROR ' : '') + e.textContent);
  const waitStatus = async (re, ms = 300000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const s = await statusText(); if (re.test(s)) return s; await sleep(200); }
    throw new Error(`timed out waiting for ${re}; status: ${await statusText()}`);
  };
  const click = async (sel, text) => {
    for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())) === text) { await e.click(); return; }
    throw new Error(`no ${sel} "${text}"`);
  };
  const field = async (label, value) => {
    for (const f of await page.$$('.inspector .field')) if ((await f.$eval('label', l => l.textContent)) === label) {
      const i = await f.$('input');
      await i.click(); await i.type(String(value)); await i.press('Enter');
      await sleep(400);
      return;
    }
    throw new Error('no field ' + label);
  };
  const shot = async name => { await sleep(400); await page.screenshot({ path: join(OUT, name + '.png') }); };

  await click('.tabs button', 'Shape tools'); await click('.shapes .btn', 'Box'); await sleep(300); await page.keyboard.press('Enter');
  // the first change asks for the app's folder a moment later: answer Cancel once it is up
  for (let i = 0; i < 20 && !(await page.$('dialog[open]')); i++) await sleep(100);
  if (await page.$('dialog[open]')) { await click('dialog[open] .btn', 'Cancel'); await sleep(300); }
  await click('.tabs button', 'Parts');
  await sleep(400);
  await field('Width', 60);
  await sleep(800);
  await click('.inspector .btn', 'Generative frame');
  await sleep(500);
  await shot('1-panel-1256');
  // picking by hand and the settings are folded away under Auto: open both
  await click('aside .btn', 'Pick faces by hand ▸');
  await click('aside .btn', 'More settings ▸');
  await sleep(300);

  // the two faces most turned towards the camera: the top (pushed) and a side (held)
  const faces = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, b = v.bounds(), cam = v.camera.position;
    const V = cam.constructor, r = v.renderer.domElement.getBoundingClientRect();
    const c = new V(); b.getCenter(c);
    const sides = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]].map(n => {
      const p = new V(n[0] > 0 ? b.max.x : n[0] < 0 ? b.min.x : c.x, n[1] > 0 ? b.max.y : n[1] < 0 ? b.min.y : c.y, c.z);
      return { p, s: (cam.x - p.x) * n[0] + (cam.y - p.y) * n[1] };
    }).sort((a, b2) => b2.s - a.s);
    const scr = p => { const q = p.clone().project(v.camera); return [r.left + (q.x + 1) / 2 * r.width, r.top + (1 - q.y) / 2 * r.height]; };
    return { top: scr(new V(c.x, c.y, b.max.z)), side: scr(sides[0].p) };
  });
  await page.mouse.click(...faces.side);
  await sleep(500);
  await click('.seg button', 'Pushed');
  await page.mouse.click(...faces.top);
  await sleep(500);
  const line = await page.$$eval('.note', ns => ns.map(n => n.textContent).find(t => t.includes('held')) || '');
  step('one held, one pushed', /1 held .* 1 pushed/.test(line), line);
  await shot('2-faces-1256');
  console.log('picks', JSON.stringify(await page.evaluate(() => { const v = document.getElementById('view').viewer; return (v.pickMeshes || []).map(m => [m.geometry.attributes.position.count / 3, m.material.color.getHexString(), m.visible, m.parent?.visible]); })), JSON.stringify(faces));
  await page.screenshot({ path: join(OUT, '2b-zoom.png'), clip: { x: 340, y: 300, width: 340, height: 260 } });
  const t0 = Date.now();
  await click('aside .btn', 'Preview');
  const s = await waitStatus(/preview ready|ERROR|did not finish/);
  step('preview built', /preview ready/.test(s), `${((Date.now() - t0) / 1000).toFixed(1)} s; ${s}`);
  await shot('3-preview-1256');
  for (const b of await page.$$('.seg button')) if ((await b.evaluate(n => n.textContent + '|' + n.dataset.v)) === 'Y|y') { await b.click(); break; }
  await page.evaluate(() => document.getElementById('view').viewer.view('iso'));
  await shot('3b-cut-1256');
  await page.evaluate(() => document.getElementById('view').viewer.view('front'));
  await shot('3c-cut-front-1256');
  await page.evaluate(() => { const c = document.querySelector('aside .card .row')?.closest('.card'); c?.scrollIntoView({ block: 'end' }); });
  await shot('4-scrolled-1256');
  for (const b of await page.$$('.seg button')) if ((await b.evaluate(n => n.textContent + '|' + n.dataset.v)) === 'Off|off') { await b.click(); break; }
  await field('Pad', 0);
  await click('aside .btn', 'Preview');
  await sleep(1500);
  step('preview, pad 0', /preview ready/.test(await waitStatus(/preview ready|ERROR|did not finish/)));
  await page.evaluate(() => document.getElementById('view').viewer.view('iso'));
  await shot('3d-bare-1256');
  await page.setViewport({ width: 1920, height: 1080 });
  await sleep(800);
  await shot('5-preview-1920');
  const sizes = await page.evaluate(() => { const a = document.querySelector('aside'); const v = document.getElementById('view'); return { aside: [a.clientWidth, a.clientHeight, a.scrollHeight], view: [v.clientWidth, v.clientHeight] }; });
  console.log('sizes at 1920x1080', JSON.stringify(sizes));
} catch (e) { step('ran', false, e.message); }
await browser.close();
for (const e of errors) console.log(e);
step('no page errors', !errors.length);
console.log(fail ? `VERDICT: FAIL (${fail})` : 'VERDICT: PASS');
process.exit(fail ? 1 : 0);
