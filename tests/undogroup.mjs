// test: Ctrl+Z and redo across Group and Ungroup never duplicate or lose a part. Four shapes, two
// groups of two, grouped again; Ungroup down to loose parts with moves between, then back with
// nothing selected (each undo must give exactly the state before that action), and again with the
// pieces selected (step back only them): no part id twice in the tree, four shapes always, and the
// selected path goes all the way back to the one group. Headless, muted.
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(process.env.WT3D_TMP || join(ROOT, '.tmp'), 'undogroup'), PROFILE = join(OUT, 'chrome');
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
  const keys = async (...k) => { for (const x of k) await page.keyboard.down(x); for (const x of k.reverse()) await page.keyboard.up(x); await sleep(700); };
  const pick = async names => {
    await click('.tabs button', 'Parts');
    for (const [i, n] of names.entries()) {
      if (i) await page.keyboard.down('Shift');
      const h = await page.evaluateHandle(name => {
        const r = [...document.querySelectorAll('.partslot .prow')].find(x => x.textContent.includes(name) && x.getClientRects().length > 0);
        if (r) r.scrollIntoView({ block: 'nearest' });
        return r || null;
      }, n);
      const el = h.asElement();
      if (!el) throw new Error(`no .partslot .prow ${n}`);
      await el.click();
      if (i) await page.keyboard.up('Shift');
      await sleep(150);
    }
    await sleep(300);
  };
  const nudge = async k => { await page.evaluate(() => document.activeElement?.blur()); await keys(k); };   // arrows move parts, not the list focus
  const none = async () => { await page.evaluate(() => document.activeElement?.blur()); await keys('Escape'); };
  // the tree: top-level JSON, every id with how often it occurs, the shapes count, the shown parts
  const tree = () => page.evaluate(() => {
    const v = document.getElementById('view'), d = v.doc, n = {};
    const walk = p => { n[p.id] = (n[p.id] || 0) + 1; (p.children || []).forEach(walk); };
    d.parts.forEach(walk);
    const leaves = d.parts.flatMap(function f(p) { return p.children ? p.children.flatMap(f) : [p]; }).length;
    return { json: JSON.stringify(d.parts), dup: Object.keys(n).filter(k => n[k] > 1), leaves, top: d.parts.length, shown: v.viewer.objs.size,
      sel: [...v.viewer.selected], msg: document.querySelector('footer .msg').textContent };
  });
  const sound = (t, what) => step(what, !t.dup.length && t.leaves === 4 && t.shown === t.top, `top ${t.top}, shown ${t.shown}, shapes ${t.leaves}${t.dup.length ? ', twice: ' + t.dup : ''}; ${t.msg}`);

  for (const s of ['Box', 'Cylinder', 'Sphere', 'Cone']) await addShape(s);
  await pick(['Box 1', 'Cylinder 1']); await keys('Control', 'g');
  await pick(['Sphere 1', 'Cone 1']); await keys('Control', 'g');
  await keys('Control', 'a'); await keys('Control', 'g');
  const H = await tree();
  sound(H, 'two groups grouped into one');
  // the reported path: Ungroup, move a piece, Ungroup the rest, move again; keep every state
  const states = [H.json];
  const act = async (f, what) => { await f(); await sleep(600); const t = await tree(); states.push(t.json); sound(t, what); return t; };
  await act(() => click('.inspector .btn', 'Ungroup'), 'Ungroup: two groups');
  await act(() => keys('ArrowRight'), 'both moved right');
  await act(() => click('.inspector .btn', 'Ungroup'), 'Ungroup again: waits for a pick');   // no change
  states.pop();
  const t4 = await act(() => click('.inspector .btn', 'Ungroup'), 'and again: all four loose');
  step('four loose parts', t4.top === 4);
  await pick(['Box 1']);
  await act(() => nudge('ArrowUp'), 'Box 1 moved');

  // nothing selected: every Ctrl+Z gives exactly the state before, then Ctrl+Y forward again
  await none();
  let exact = 0;
  for (let i = states.length - 2; i >= 0; i--) { await keys('Control', 'z'); const t = await tree(); if (t.json === states[i]) exact++; else sound(t, `undo to state ${i}`); }
  step('Ctrl+Z, nothing selected: each step exactly as before it', exact === states.length - 1, `${exact} of ${states.length - 1}`);
  exact = 0;
  for (let i = 1; i < states.length; i++) { await keys('Control', 'y'); const t = await tree(); if (t.json === states[i]) exact++; }
  step('Ctrl+Y: forward again exactly', exact === states.length - 1, `${exact} of ${states.length - 1}`);

  // pieces selected: step back only them, all the way to the one group, sound at every press
  await keys('Control', 'a');
  let t = await tree(), presses = 0, bad = 0;
  while (t.top > 1 && presses < 12) {
    await keys('Control', 'z'); presses++;
    t = await tree();
    if (t.dup.length || t.leaves !== 4 || t.shown !== t.top) { bad++; sound(t, `selected Ctrl+Z press ${presses}`); }
    if (!t.sel.length) await keys('Control', 'a');   // a press that leaves nothing selected: pick all again
  }
  step('Ctrl+Z with the pieces selected: back to the one group, nothing twice', bad === 0 && t.top === 1 && t.leaves === 4, `${presses} presses; ${t.msg}`);
  await page.screenshot({ path: join(OUT, 'back-to-one.png') });

  // pieces from two levels selected at once (a loose shape and one from the other group)
  // each step back is a step of its own: Ctrl+Z with nothing selected takes them back in turn
  await none();
  for (let i = 0; i < presses; i++) await keys('Control', 'z');
  t = await tree();
  step('Ctrl+Z, nothing selected, takes the step backs back: four loose with the moves', t.json === states.at(-1), `top ${t.top}; ${t.msg}`);
  await pick(['Box 1', 'Sphere 1']);
  for (let i = 0; i < 6; i++) {
    await keys('Control', 'z');
    const u = await tree();
    if (u.dup.length || u.leaves !== 4 || u.shown !== u.top) { sound(u, `two levels, press ${i + 1}`); break; }
    if (!u.sel.length || u.top === 1) break;   // at the one group: no further back here
  }
  sound(await tree(), 'two levels selected: nothing twice, nothing lost');
  // a change after an Ungroup blocks only what it must, and says why
  await none();
  for (let i = 0; i < 6 && (await tree()).json !== states.at(-1); i++) await keys('Control', 'z');
  step('back to four loose again', (await tree()).json === states.at(-1));
  await pick(['Cylinder 1']); await nudge('ArrowLeft');
  await pick(['Box 1']);
  for (let i = 0; i < 4; i++) await keys('Control', 'z');
  t = await tree();
  sound(t, 'Box 1 stepped back while Cylinder 1 moved after the Ungroup');
} catch (e) { fails++; console.log('FAIL stopped:', e.message); }
await browser.close();
console.log(fails ? `${fails} FAILED` : 'PASS undogroup');
process.exit(fails ? 1 : 0);
