// test: the unified right-hand panel holds still across 0, 1, and 2+ selected parts on both tabs,
// at 1256x844 and 1920x1080. Every Combine, Part actions, Rotation, Copies, Align, and Steps button
// sits in equal-width grid squares. Screenshots in .tmp/panel. Headless, muted.
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(process.env.WT3D_TMP || join(ROOT, '.tmp'), 'panel'), PROFILE = join(OUT, 'chrome');
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const findChrome = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const h = findChrome(p); if (h) return h; } else if (e.name === 'chrome.exe') return p; } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: findChrome(process.env.CHROME_DIR), headless: true, userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'a'), LOCALAPPDATA: join(PROFILE, 'l') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions'] });
let fails = 0;
const step = (name, ok, info = '') => { if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${info}`); };
try {
  for (const [w, hgt] of [[1256, 844], [1920, 1080]]) {
    const page = await browser.newPage();
    page.on('pageerror', e => { fails++; console.log('pageerror', e.message); });
    await page.setViewport({ width: w, height: hgt });
    await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
    await page.waitForSelector('footer .msg');
    const click = async (sel, text) => { for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())).includes(text) && await e.evaluate(n => n.getClientRects().length > 0)) { await e.click(); await sleep(300); return; } throw new Error(`no ${sel} ${text}`); };
    const closeAsk = async () => { for (const b of await page.$$('dialog[open] .btn')) { await b.click(); await sleep(200); break; } };
    const look = () => page.evaluate(() => {
      const vis = e => e && e.getClientRects().length > 0;
      const top = [...document.querySelectorAll('.topslot')].find(vis);
      const ins = document.querySelector('.inspector');
      const fly = document.querySelector('.partfly');
      const names = ['Combine', 'Part actions', 'History', 'Size', 'Position', 'Rotation', 'Copies', 'Align', 'Steps'];
      const ys = names.map(w => { const e = [...ins.querySelectorAll('.sub')].find(x => vis(x) && x.textContent.startsWith(w)); return e ? Math.round(e.getBoundingClientRect().top) : -1; }).join(',');
      const equalGrid = sel => {
        const bs = [...ins.querySelectorAll(sel)].filter(vis);
        if (bs.length < 2) return true;
        const ws = bs.map(b => Math.round(b.getBoundingClientRect().width));
        return ws.every(x => Math.abs(x - ws[0]) <= 2);
      };
      const gridsOk = equalGrid('.grouprow > .btn') && equalGrid('.actrow > .btn') && equalGrid('.steps > .btn:not(:last-child)');
      return { ys, top: top ? Math.round(top.getBoundingClientRect().height) : -1, optsY: vis(ins) ? Math.round(ins.getBoundingClientRect().top) : -1, fly: vis(fly) && fly.style.display !== 'none', gridsOk };
    });
    const r = {};
    await click('.tabs button', 'Shape tools'); r.shapesIdle = await look(); await page.screenshot({ path: join(OUT, `${w}-shapes-idle.png`) });
    await click('.tabs button', 'Parts'); r.partsIdle = await look(); await page.screenshot({ path: join(OUT, `${w}-parts-idle.png`) });
    await click('.tabs button', 'Shape tools'); await click('.shapes .btn', 'Box'); await sleep(300); await page.keyboard.press('Enter'); await sleep(600);
    await closeAsk();
    r.shapesSel = await look(); await page.screenshot({ path: join(OUT, `${w}-shapes-sel.png`) });
    await click('.tabs button', 'Parts'); r.partsSel = await look(); await page.screenshot({ path: join(OUT, `${w}-parts-sel.png`) });
    await click('.tabs button', 'Shape tools'); await click('.shapes .btn', 'Cylinder'); await sleep(300); await page.keyboard.press('Enter'); await sleep(600);
    await closeAsk();
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await sleep(500);
    r.multiSel = await look(); await page.screenshot({ path: join(OUT, `${w}-multi-sel.png`) });
    const k = Object.values(r);
    step(`${w}: top card one height on both tabs`, k.every(x => x.top > 0 && x.top === k[0].top), k.map(x => x.top).join(','));
    step(`${w}: options start at one y, 0/1/2+ selected, either tab`, k.every(x => x.optsY > 0 && x.optsY === k[0].optsY), k.map(x => x.optsY).join(','));
    step(`${w}: every section at same y across 0/1/2+ selected`, k.every(x => !x.ys.includes('-1') && x.ys.split(',').every((y, i) => Math.abs(y - k[0].ys.split(',')[i]) <= 2)), k.map(x => x.ys).join(' | '));
    step(`${w}: Combine, Part actions & Steps are equal-width grid squares`, k.every(x => x.gridsOk));
    step(`${w}: Parts tab does not open the large list`, !r.partsIdle.fly && !r.partsSel.fly);
    await page.close();
  }
} catch (e) { fails++; console.log('FAIL stopped:', e.message); }
await browser.close();
console.log(fails ? `${fails} FAILED` : 'PASS panel');
process.exit(fails ? 1 : 0);
