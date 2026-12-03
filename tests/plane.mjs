// The work plane: its grid stops at 2800 x 2800 mm round the origin, and the X / Y marker sits on
// the plate's -X -Y corner, follows the grid switch and the theme. Headless, muted.
// sh: PUPPETEER_DIR=... CHROME_DIR=... node tests/plane.mjs [tag]
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const TAG = process.argv[2] || '';
const OUT = join(ROOT, '.tmp', 'plane'), PROFILE = join(OUT, 'chrome' + TAG);
rmSync(PROFILE, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const findChrome = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const h = findChrome(p); if (h) return h; } else if (e.name === 'chrome.exe') return p; } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: findChrome(process.env.CHROME_DIR), headless: true, userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'a'), LOCALAPPDATA: join(PROFILE, 'l') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions'] });
let bad = 0;
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) bad++; };
try {
  for (const [w, h] of [[1256, 844], [1920, 1080]]) {
    const page = await browser.newPage();
    page.on('pageerror', e => { bad++; console.log('pageerror', e.message); });
    await page.setViewport({ width: w, height: h });
    await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
    await page.waitForSelector('footer .msg');
    await sleep(800);
    const shot = async name => { await sleep(400); await page.screenshot({ path: join(OUT, `${name}${TAG}-${w}.png`) }); };
    await shot('default');
    // a printer bed set: the marker moves to its corner
    const at = await page.evaluate(() => { const v = document.getElementById('view').viewer; v.setBed({ w: 220, d: 220, h: 250 }); return [v.plateAxes.position.x, v.plateAxes.position.y]; });
    check(at[0] < -90 && at[0] > -110 && at[1] < -90 && at[1] > -110, `marker inside the bed's -X -Y corner (${at.map(n => n.toFixed(1))})`);
    await shot('bed');
    await page.evaluate(() => document.getElementById('view').viewer.viewPlate());
    await shot('plate-fit');
    // a working view of the bed with the hint gone: the marker in the near left corner
    await page.evaluate(() => {
      const v = document.getElementById('view').viewer, h = document.querySelector('.drop'); if (h) h.style.display = 'none';
      v.controls.target.set(-20, -20, 0); v.camera.position.set(120, -330, 220); v.controls.update(); v.request();
    });
    await shot('bed-work');
    await page.evaluate(() => document.getElementById('view').viewer.setBed(null));
    if (w === 1256) {
      // the extent of every grid line, and the marker's
      const ext = await page.evaluate(() => {
        const v = document.getElementById('view').viewer, out = {};
        for (const o of v.plate.children) {
          if (!o.geometry?.attributes.position) continue;
          o.geometry.computeBoundingBox();
          const b = o.geometry.boundingBox;
          out[o.type + (o.name ? ':' + o.name : '') + ':' + v.plate.children.indexOf(o)] = [b.min.x, b.min.y, b.max.x, b.max.y].map(n => +n.toFixed(3));
        }
        return { out, half: v.plateHalf, axes: !!v.plateAxes, axesVisible: v.plateAxes?.visible };
      });
      console.log(JSON.stringify(ext));
      const within = Object.values(ext.out).every(([x0, y0, x1, y1]) => x0 >= -1400 && y0 >= -1400 && x1 <= 1400 && y1 <= 1400);
      check(within, 'default plate: every line within 1400 mm of the origin');
      check(ext.axes, 'X / Y marker present');
      // a grid wider than the cap is drawn only to the cap
      const big = await page.evaluate(() => {
        const v = document.getElementById('view').viewer;
        v.setPlate({ w: 6000, d: 5000, every: 1 });
        let m = 0;
        v.plate.traverse(o => { const p = o.geometry?.attributes.position; if (!p) return; for (let i = 0; i < p.count; i++) m = Math.max(m, Math.abs(p.getX(i)), Math.abs(p.getY(i))); });
        return { m, half: v.plateHalf };
      });
      console.log(JSON.stringify(big));
      check(big.m <= 1400 + 1e-6 && big.m >= 1400 - 1e-6, '6000 x 5000 grid drawn to 1400 mm and no further');
      check(big.half[0] === 3000 && big.half[1] === 2500, 'plateHalf kept as set');
      await page.evaluate(() => document.getElementById('view').viewer.setPlate({ w: 600, d: 600, every: 1 }));
      // grid off hides the marker; on shows it
      const sw = await page.evaluate(() => {
        const v = document.getElementById('view').viewer, seen = () => { let s = true; for (let o = v.plateAxes; o; o = o.parent) s &&= o.visible; return s; };
        v.setGrid(false); const off = seen(); v.setGrid(true); const on = seen();
        return { off, on };
      });
      check(!sw.off && sw.on, 'marker follows the grid switch');
      // theme: the marker takes a step brighter than gridMajor
      const th = await page.evaluate(() => {
        const v = document.getElementById('view').viewer;
        v.setViewColors({ gridMajor: '#3050a0' });
        const c = v.plateAxes.material.color.getHex();
        v.setViewColors({ gridMajor: '#555555' });
        return { c, back: v.plateAxes.material.color.getHex() };
      });
      console.log(JSON.stringify(th));
      check(th.c !== th.back, 'marker color follows the theme');
      // the marker close up, from the top
      await page.evaluate(() => {
        const v = document.getElementById('view').viewer, [hw, hd] = v.plateHalf;
        v.controls.target.set(-hw + 30, -hd + 30, 0); v.camera.position.set(-hw + 30, -hd + 29.99, 160); v.controls.update(); v.request();
      });
      await shot('marker');
    }
    // zoomed out: the plane's edge in sight
    await page.evaluate(() => {
      const v = document.getElementById('view').viewer, d = v.camera.position.clone().sub(v.controls.target).normalize();
      v.controls.target.set(0, 0, 0); v.camera.position.copy(d.multiplyScalar(6000)); v.controls.update(); v.request();
    });
    await shot('zoomed-out');
    await page.evaluate(() => {
      const v = document.getElementById('view').viewer;
      v.controls.target.set(0, 0, 0); v.camera.position.set(0, -2600, 700); v.controls.update(); v.request();
    });
    await shot('low-angle');
    await page.close();
  }
} catch (e) { bad++; console.log('error', e.message); } finally { await browser.close(); rmSync(PROFILE, { recursive: true, force: true }); }
console.log(bad ? `PLANE FAIL (${bad})` : 'PLANE PASS');
process.exit(bad ? 1 : 0);
