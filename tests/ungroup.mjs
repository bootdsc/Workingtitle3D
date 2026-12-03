// test: Ungroup repeats; several groups left over get dashes and wait to be picked. Headless, muted.
// sh: PUPPETEER_DIR=... CHROME_DIR=... node tests/ungroup.mjs
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(ROOT, '.tmp', 'ungroup'), PROFILE = join(OUT, 'chrome');
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const findChrome = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const h = findChrome(p); if (h) return h; } else if (e.name === 'chrome.exe') return p; } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: findChrome(process.env.CHROME_DIR), headless: true, userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'a'), LOCALAPPDATA: join(PROFILE, 'l') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions'] });
let fails = 0;
const step = (name, ok, info = '') => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${info}`); };
try {
  const page = await browser.newPage();
  page.on('pageerror', e => { fails++; console.log('pageerror', e.message); });
  await page.setViewport({ width: 1256, height: 844 });
  await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page.waitForSelector('footer .msg');
  const click = async (sel, text) => { for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())).includes(text) && await e.evaluate(n => n.getClientRects().length > 0)) { await e.click(); await sleep(300); return; } throw new Error(`no ${sel} ${text}`); };
  const closeAsk = async () => { for (const b of await page.$$('dialog[open] .btn')) { await b.click(); await sleep(200); break; } };
  const addShape = async name => { await click('.tabs button', 'Shape tools'); await click('.shapes .btn', name); await sleep(300); await page.keyboard.press('Enter'); await closeAsk(); await sleep(600); };
  const keys = async (...k) => { for (const x of k) await page.keyboard.down(x); for (const x of k.reverse()) await page.keyboard.up(x); await sleep(1500); };
  const pick = async names => {   // rows in the Parts tab list, Shift+click for the second on
    await click('.tabs button', 'Parts');
    for (const [i, n] of names.entries()) {
      if (i) await page.keyboard.down('Shift');
      await click('.partslot .prow', n);
      if (i) await page.keyboard.up('Shift');
    }
    await sleep(300);
  };
  const st = () => page.evaluate(() => { const v = document.getElementById('view').viewer; return { parts: v.objs.size, sel: v.selected.size, nested: v.nested ? v.nested.size : 0, msg: document.querySelector('footer .msg').textContent }; });
  for (const s of ['Box', 'Cylinder', 'Sphere', 'Cone']) await addShape(s);
  await pick(['Box 1', 'Cylinder 1']); await keys('Control', 'g');
  await pick(['Sphere 1', 'Cone 1']); await keys('Control', 'g');
  await keys('Control', 'a'); await keys('Control', 'g');
  const s0 = await st();
  step('two groups grouped into one', s0.parts === 1, JSON.stringify(s0));
  await click('.inspector .btn', 'Ungroup'); await sleep(800);
  const s1 = await st();
  step('Ungroup: two pieces, both groups, dashed', s1.parts === 2 && s1.sel === 2 && s1.nested === 2, JSON.stringify(s1));
  await page.screenshot({ path: join(OUT, '1-dashed.png') });
  await click('.inspector .btn', 'Ungroup'); await sleep(800);
  const s2 = await st();
  step('Ungroup again on both: waits for a pick and says so', s2.parts === 2 && s2.nested === 2 && /click the one/.test(s2.msg), JSON.stringify(s2));
  // pick one of them: it comes apart, the other keeps its dashes
  const first = await page.evaluate(() => document.querySelector('.partslot .prow')?.dataset.id);
  await page.click(`.partslot .prow[data-id="${first}"]`); await sleep(300);
  await click('.inspector .btn', 'Ungroup'); await sleep(800);
  const s3 = await st();
  step('picked group taken apart, the other still dashed', s3.parts === 3 && s3.nested === 1, JSON.stringify(s3));
  await page.screenshot({ path: join(OUT, '2-one-left.png') });
  // the leftover group: Ungroup takes it apart at once (one group needs no pick)
  const grp = await page.evaluate(() => [...document.getElementById('view').viewer.nested][0]);
  await page.click(`.partslot .prow[data-id="${grp}"]`); await sleep(300);
  await click('.inspector .btn', 'Ungroup'); await sleep(800);
  const s4 = await st();
  step('last group apart: four loose parts, no dashes', s4.parts === 4 && s4.nested === 0, JSON.stringify(s4));
  // the press-again path: back to one group, then Ungroup three times takes all of it apart
  await page.click('#view canvas', { offset: { x: 5, y: 5 } }).catch(() => {});   // focus off the list rows
  for (let i = 0; i < 6 && (await st()).parts !== 1; i++) await keys('Control', 'z');
  await keys('Control', 'a');
  const s5 = await st();
  for (let i = 0; i < 3; i++) { await click('.inspector .btn', 'Ungroup'); await sleep(800); }
  const s6 = await st();
  step('Ungroup three times from the top: all four loose', s5.parts === 1 && s6.parts === 4 && s6.nested === 0, JSON.stringify({ s5, s6 }));
} catch (e) { fails++; console.log('FAIL stopped:', e.message); }
await browser.close();
console.log(fails ? `${fails} FAILED` : 'PASS ungroup');
process.exit(fails ? 1 : 0);
