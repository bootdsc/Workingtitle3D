// test: do the rotation rings show after the panel button? Headless, muted.
// sh: PUPPETEER_DIR=... CHROME_DIR=... node tests/rings.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeSTL } from '../src/core/meshio.js';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(ROOT, '.tmp', 'rings'), PROFILE = join(OUT, 'chrome');
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const findChrome = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const h = findChrome(p); if (h) return h; } else if (e.name === 'chrome.exe') return p; } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: findChrome(process.env.CHROME_DIR), headless: true, userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'a'), LOCALAPPDATA: join(PROFILE, 'l') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions'] });
let bad = 0;
try {
  const page = await browser.newPage();
  page.on('pageerror', e => { bad++; console.log('pageerror', e.message); });
  await page.setViewport({ width: 1256, height: 844 });
  await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page.waitForSelector('footer .msg');
  const click = async (sel, text) => { for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())).includes(text) && await e.evaluate(n => n.getClientRects().length > 0)) { await e.click(); await sleep(300); return; } throw new Error(`no ${sel} ${text}`); };
  const state = () => page.evaluate(() => { const v = document.getElementById('view').viewer; return { ringsOn: v.ringsOn, handleFor: v.handleFor, box: !!v.handleBox, handles: v.handles.visible, rings: v.handles.children.filter(c => c.userData.axis !== undefined).map(r => r.visible) }; });
  await click('.tabs button', 'Shape'); await click('.shapes .btn', 'Box'); await page.keyboard.press('Enter'); await sleep(500);
  for (const b of await page.$$('dialog[open] .btn')) { await b.click(); break; }
  await sleep(300);
  console.log('after box', JSON.stringify(await state()));
  await click('button', 'Rotation'); await sleep(400);
  const s = await state();
  console.log('after rings button', JSON.stringify(s));
  if (!s.rings.some(Boolean)) bad++;
  await page.screenshot({ path: join(OUT, 'rings.png') });
  // a big closed sphere, about 650k triangles, imported
  const n = 570, r = 30, t = [];
  const P = (i, j) => { const th = Math.PI * i / n, ph = 2 * Math.PI * j / n; return [r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th) + r]; };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1); if (i > 0) t.push(...a, ...b, ...d); if (i < n - 1) t.push(...b, ...c, ...d); }
  const file = join(OUT, 'big.stl'); writeFileSync(file, writeSTL(Float32Array.from(t)));
  console.log('triangles', t.length / 9);
  await (await page.$('input[type=file][multiple]')).uploadFile(file);
  for (let k = 0; k < 600; k++) { await sleep(500); if (/Imported|ERROR/.test(await page.$eval('footer .msg', e => (e.classList.contains('err') ? 'ERROR ' : '') + e.textContent))) break; }
  await sleep(1500);
  console.log('status', await page.$eval('footer .msg', e => e.textContent));
  const s2 = await state();
  console.log('big imported, rings still on', JSON.stringify(s2));
  console.log('why', JSON.stringify(await page.evaluate(() => { const v = document.getElementById('view').viewer, o = v.objs.get(v.handleFor); return { has: !!o, group: o?.group.visible, root: v.root.visible, keys: o ? Object.keys(o) : null, objs: [...v.objs.keys()] }; })));
  if (!s2.rings.some(Boolean)) bad++;
  await page.screenshot({ path: join(OUT, 'rings-big.png') });
  // both selected, then Group: the merged part
  await page.mouse.click(500, 600); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await sleep(500);
  console.log('both', JSON.stringify(await state()));
  await click('.btn, button', 'Group');
  for (let k = 0; k < 240; k++) { await sleep(500); const m = await page.$eval('footer .msg', e => e.textContent); if (/Group|ERROR|error/i.test(m)) break; }
  await sleep(2000);
  console.log('status', await page.$eval('footer .msg', e => e.textContent));
  const s3 = await state();
  console.log('grouped', JSON.stringify(s3), JSON.stringify(await page.evaluate(() => { const v = document.getElementById('view').viewer; return [...v.objs.keys()]; })));
  if (!s3.handles || !s3.rings.some(Boolean)) bad++;
  await page.screenshot({ path: join(OUT, 'rings-group.png') });
} finally { await browser.close(); }
console.log(bad ? 'FAIL rings' : 'PASS rings');
process.exit(bad ? 1 : 0);
