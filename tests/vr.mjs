// Locked WebXR VR stereoscopic 3D test (headless and muted).
// Verifies:
// 1. VR 3D quick icon matches other view icons in size and reports cleanly when WebXR is absent.
// 2. With a spec-style WebXR immersive-vr mock (FBO-backed XRWebGLLayer, asymmetric L/R views,
//    controller gamepads):
//    - Enters WebXR via 'viewer' reference space (no 'local-floor' prompt required).
//    - Icon highlights (.on, aria-pressed="true", inset glow shadow).
//    - Head translation/rotation changes produce ZERO camera jump when locked (default).
//    - Eye cameras stay parallel, preserve asymmetric lens frustum [0,5,8,9], adapt [10,14] to mm
//      near/far, and scale baseline proportionally with zoom distance d.
//    - Both left and right XR viewports render lit pixels (with stereo parallax).
//    - Right stick orbits, left stick zooms (snapping to (0,0,0) under Page center zoom lock),
//      B button exits VR cleanly.
//    - View > Stereo in Auto mode opens WebXR VR when supported and exits on Esc.
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.PUPPETEER_DIR || !process.env.CHROME_DIR) { console.log('Set PUPPETEER_DIR and CHROME_DIR.'); process.exit(2); }
const { default: puppeteer } = await import(pathToFileURL(createRequire(join(process.env.PUPPETEER_DIR, 'package.json')).resolve('puppeteer-core')).href);
const OUT = join(process.env.WT3D_TMP || join(ROOT, '.tmp'), 'vr'), PROFILE = join(OUT, 'chrome');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const findChrome = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) { const h = findChrome(p); if (h) return h; } else if (e.name === 'chrome.exe') return p; } return null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: findChrome(process.env.CHROME_DIR), headless: true, userDataDir: PROFILE,
  env: { ...process.env, TEMP: OUT, TMP: OUT, APPDATA: join(PROFILE, 'a'), LOCALAPPDATA: join(PROFILE, 'l') },
  args: ['--mute-audio', '--no-first-run', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad'],
});
let fail = 0;
const errors = [];
const step = (name, ok, info = '') => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? '  ' + info : ''}`); };

try {
  // ---- Pass 1: without WebXR (file://) ----
  const page1 = await browser.newPage();
  page1.on('pageerror', e => errors.push('p1 pageerror: ' + e.message));
  await page1.setViewport({ width: 1256, height: 844 });
  await page1.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page1.waitForSelector('footer .msg');
  const dims = await page1.evaluate(() => {
    const pick = l => { const r = document.querySelector(`.overlay.tl .viewbtn[aria-label="${l}"]`)?.getBoundingClientRect(); return r && [Math.round(r.width), Math.round(r.height)]; };
    return { fit: pick('Fit (F)'), zl: pick('Page center zoom lock'), vr: pick('3D display mode') };
  });
  step('VR 3D quick icon matches other view icons in size',
    dims.vr && dims.fit && dims.zl && dims.vr[0] === dims.fit[0] && dims.vr[1] === dims.fit[1] && dims.vr[0] === dims.zl[0] && dims.vr[1] === dims.zl[1],
    JSON.stringify(dims));
  const pickMode = async label => {
    await page1.click('.overlay.tl .viewbtn[aria-label="3D display mode"]');
    await sleep(150);
    await page1.$$eval('.vrmenu .mitem', (bs, l) => { const b = bs.find(x => x.querySelector('.mlabel')?.textContent === l); if (b) b.click(); }, label);
    await sleep(250);
  };
  await page1.click('.overlay.tl .viewbtn[aria-label="3D display mode"]');
  await sleep(150);
  const menuItems = await page1.$$eval('.vrmenu .mitem', bs => bs.map(b => [b.querySelector('.mlabel')?.textContent, b.getAttribute('aria-checked')]));
  step('clicking button opens dropdown with Standard 2D (checked), Stereoscopic, WebXR',
    menuItems.length === 3 && menuItems[0][0] === 'Standard 2D' && menuItems[0][1] === 'true' && menuItems[1][0] === 'Stereoscopic' && menuItems[2][0] === 'WebXR',
    JSON.stringify(menuItems));
  await page1.screenshot({ path: join(OUT, 'vr-dropdown-1256.png') });
  await page1.keyboard.press('Escape');
  await sleep(120);
  await pickMode('Stereoscopic');
  const inStereo = await page1.evaluate(() => ({ body: document.body.classList.contains('stereo'), on: document.querySelector('.overlay.tl .viewbtn[aria-label="3D display mode"]').classList.contains('on') }));
  await pickMode('Standard 2D');
  const back2d = await page1.evaluate(() => ({ body: document.body.classList.contains('stereo'), on: document.querySelector('.overlay.tl .viewbtn[aria-label="3D display mode"]').classList.contains('on') }));
  step('dropdown switches to Stereoscopic and back to Standard 2D cleanly',
    inStereo.body && inStereo.on && !back2d.body && !back2d.on,
    JSON.stringify({ inStereo, back2d }));
  await pickMode('WebXR');
  const noXrMsg = await page1.$eval('footer .msg', e => e.textContent);
  step('without WebXR, picking WebXR from dropdown shows clear explanation', /WebXR|HTTPS|VR headset/i.test(noXrMsg), noXrMsg);
  await page1.screenshot({ path: join(OUT, 'vr-icon-idle-1256.png') });
  await page1.close();

  // ---- Pass 2: with spec-compliant WebXR immersive-vr mock ----
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  await page.setViewport({ width: 1256, height: 844 });
  await page.evaluateOnNewDocument(() => {
    window.showSaveFilePicker = undefined;
    window.showDirectoryPicker = undefined;
    const mock = {
      headPos: [0, 0, 0],
      headQuat: [0, 0, 0, 1],
      refTypes: [],
      rightAxes: [0, 0, 0, 0],
      leftAxes: [0, 0, 0, 0],
      rightButtons: [0, 0, 0, 0, 0, 0],
      leftButtons: [0, 0, 0, 0, 0, 0],
      session: null,
      gl: null,
      fb: null,
      w: 640,
      h: 320,
      asymProj(xShift) {
        const near = 0.1, far = 1000;
        const m = new Float32Array(16);
        m[0] = 1.05; m[5] = 1.1; m[8] = xShift; m[9] = 0.04;
        m[10] = -(far + near) / (far - near); m[11] = -1;
        m[14] = -(2 * far * near) / (far - near);
        return m;
      },
      matFromPose(pos, q) {
        const [x, y, z, w] = q;
        const m = new Float32Array(16);
        m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y + z * w);     m[2] = 2 * (x * z - y * w);
        m[4] = 2 * (x * y - z * w);     m[5] = 1 - 2 * (x * x + z * z); m[6] = 2 * (y * z + x * w);
        m[8] = 2 * (x * z + y * w);     m[9] = 2 * (y * z - x * w);     m[10] = 1 - 2 * (x * x + y * y);
        m[12] = pos[0]; m[13] = pos[1]; m[14] = pos[2]; m[15] = 1;
        return m;
      },
      renderOne(t = 100) {
        if (this.session && this.session._cb) {
          const cb = this.session._cb;
          this.session._cb = null;
          cb(t, this.makeFrame());
        }
      },
      makeFrame() {
        const self = this;
        const views = [
          { eye: 'left', x: -0.032, proj: self.asymProj(0.08), vp: { x: 0, y: 0, width: self.w / 2, height: self.h } },
          { eye: 'right', x: 0.032, proj: self.asymProj(-0.08), vp: { x: self.w / 2, y: 0, width: self.w / 2, height: self.h } },
        ].map(v => ({
          eye: v.eye,
          projectionMatrix: v.proj,
          transform: {
            position: { x: self.headPos[0] + v.x, y: self.headPos[1], z: self.headPos[2], w: 1 },
            orientation: { x: self.headQuat[0], y: self.headQuat[1], z: self.headQuat[2], w: self.headQuat[3] },
            matrix: self.matFromPose([self.headPos[0] + v.x, self.headPos[1], self.headPos[2]], self.headQuat),
          },
          _vp: v.vp,
        }));
        return {
          getViewerPose: () => ({
            transform: {
              position: { x: self.headPos[0], y: self.headPos[1], z: self.headPos[2], w: 1 },
              orientation: { x: self.headQuat[0], y: self.headQuat[1], z: self.headQuat[2], w: self.headQuat[3] },
              matrix: self.matFromPose(self.headPos, self.headQuat),
            },
            views,
          }),
          getPose: () => null,
        };
      },
    };
    window.__xrMock = mock;
    class MockXRWebGLLayer {
      constructor(session, gl) {
        mock.gl = gl;
        const fb = gl.createFramebuffer();
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mock.w, mock.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const depth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, mock.w, mock.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        mock.fb = fb;
        this.framebuffer = fb;
        this.framebufferWidth = mock.w;
        this.framebufferHeight = mock.h;
        this.ignoreDepthValues = false;
      }
      getViewport(view) { return view._vp; }
    }
    window.XRWebGLLayer = MockXRWebGLLayer;
    Object.defineProperty(window, 'XRWebGLBinding', { value: undefined, configurable: true });
    const mkInput = (hand, axesKey, btnsKey) => ({
      handedness: hand,
      targetRayMode: 'tracked-pointer',
      gamepad: {
        get axes() { return mock[axesKey]; },
        get buttons() { return mock[btnsKey].map(p => ({ pressed: !!p, touched: !!p, value: p ? 1 : 0 })); },
      },
    });
    const xr = {
      isSessionSupported: async mode => mode === 'immersive-vr',
      requestSession: async (mode, opts) => {
        if (mode !== 'immersive-vr') throw new Error('unsupported mode ' + mode);
        if (opts?.requiredFeatures?.includes('local-floor')) throw new Error('should not require local-floor');
        const listeners = {};
        const s = {
          environmentBlendMode: 'opaque',
          renderState: {},
          enabledFeatures: ['viewer'],
          inputSources: [mkInput('left', 'leftAxes', 'leftButtons'), mkInput('right', 'rightAxes', 'rightButtons')],
          _cb: null,
          addEventListener: (k, f) => { (listeners[k] ||= []).push(f); },
          removeEventListener: (k, f) => { listeners[k] = (listeners[k] || []).filter(x => x !== f); },
          updateRenderState: st => Object.assign(s.renderState, st),
          requestReferenceSpace: async type => { mock.refTypes.push(type); return { type }; },
          requestAnimationFrame: cb => { s._cb = cb; return 1; },
          cancelAnimationFrame: () => { s._cb = null; },
          end: async () => {
            mock.session = null;
            for (const f of [...(listeners.end || [])]) f({ session: s });
          },
        };
        mock.session = s;
        return s;
      },
    };
    Object.defineProperty(navigator, 'xr', { value: xr, configurable: true });
    // Ensure Three.js WebGL2 context accepts makeXRCompatible without a real headset driver
    const origGet = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      const ctx = origGet.call(this, type, attrs);
      if (ctx && (type === 'webgl2' || type === 'webgl')) {
        ctx.makeXRCompatible = async () => {};
      }
      return ctx;
    };
  });
  await page.goto(pathToFileURL(join(ROOT, 'Workingtitle3D.html')).href);
  await page.waitForSelector('footer .msg');
  await sleep(300);

  const click = async (sel, text) => {
    for (const e of await page.$$(sel)) if ((await e.evaluate(n => n.textContent.trim())) === text && await e.evaluate(n => n.getClientRects().length > 0)) { await e.click(); await sleep(200); return; }
    throw new Error(`no ${sel} "${text}"`);
  };
  const menuItem = async (m, item) => {
    for (const t of await page.$$('.menubar .mtitle')) if ((await t.evaluate(n => n.textContent)) === m) { await t.click(); break; }
    await sleep(120);
    for (const b of await page.$$('.menu.open .mitem')) if ((await b.$eval('.mlabel', n => n.textContent)) === item) { await b.click(); await sleep(300); return; }
    throw new Error(`no menu item ${m} > ${item}`);
  };

  // Add a box so both eye viewports have geometry + selection outline
  await click('.tabs button', 'Shape tools');
  await click('.shapes .btn', 'Box');
  await page.keyboard.press('Enter');
  await sleep(500);
  for (const b of await page.$$('dialog[open] .btn')) { await b.click(); break; }
  await sleep(500);

  const xrSup = await page.evaluate(() => document.getElementById('view').viewer.xrSupported);
  step('probeXR detects WebXR support', xrSup === true, String(xrSup));

  // Click 3D display mode dropdown and pick WebXR
  await page.click('.overlay.tl .viewbtn[aria-label="3D display mode"]');
  await sleep(150);
  await page.$$eval('.vrmenu .mitem', bs => { const b = bs.find(x => x.querySelector('.mlabel')?.textContent === 'WebXR'); if (b) b.click(); });
  await sleep(300);
  const entered = await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    const b = document.querySelector('.overlay.tl .viewbtn[aria-label="3D display mode"]');
    const cs = getComputedStyle(b);
    return { active: v.xrActive, refTypes: window.__xrMock.refTypes, on: b.classList.contains('on'), expanded: b.getAttribute('aria-expanded'), shadow: cs.boxShadow, msg: document.querySelector('footer .msg')?.textContent };
  });
  step('dropdown WebXR enters viewer space (no local-floor) and highlights icon',
    entered.active && entered.refTypes[0] === 'viewer' && entered.on && entered.expanded === 'false' && entered.shadow.includes('inset'),
    JSON.stringify(entered));
  await page.screenshot({ path: join(OUT, 'vr-icon-on-1256.png') });

  // Head movement & rotation MUST produce zero camera jump when locked
  const lockCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    m.headPos = [0, 0, 0]; m.headQuat = [0, 0, 0, 1];
    m.renderOne(100);
    const xr = v.renderer.xr.getCamera();
    const p0 = xr.position.toArray(), q0 = xr.quaternion.toArray();
    const e0 = xr.cameras[0].position.toArray(), e1 = xr.cameras[1].position.toArray();
    // Move head 1.5 m sideways/up and turn 45 deg yaw + 30 deg pitch
    const s = Math.sin(0.4);
    m.headPos = [1.5, 0.8, -0.9]; m.headQuat = [s * 0.5, s * 0.86, 0, Math.cos(0.4)];
    m.renderOne(116);
    const p1 = xr.position.toArray(), q1 = xr.quaternion.toArray();
    const e0b = xr.cameras[0].position.toArray(), e1b = xr.cameras[1].position.toArray();
    const diff = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
    return { dp: diff(p0, p1), dq: diff(q0, q1), de0: diff(e0, e0b), de1: diff(e1, e1b) };
  });
  step('locked VR view ignores head translation and rotation (0 jump)',
    lockCheck.dp < 1e-4 && lockCheck.dq < 1e-4 && lockCheck.de0 < 1e-4 && lockCheck.de1 < 1e-4,
    JSON.stringify(lockCheck));

  // Eye cameras stay parallel, preserve asymmetric projection [0,5,8,9], adapt [10,14], scale baseline with distance d
  const optics = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    const probe = dist => {
      v.camera.position.sub(v.controls.target).setLength(dist).add(v.controls.target);
      v.controls.update();
      m.renderOne(200 + dist);
      const xr = v.renderer.xr.getCamera();
      const [L, R] = xr.cameras;
      const pe = L.projectionMatrix.elements;
      const want10 = -(v.camera.far + v.camera.near) / (v.camera.far - v.camera.near);
      const want14 = -(2 * v.camera.far * v.camera.near) / (v.camera.far - v.camera.near);
      return {
        sep: L.position.distanceTo(R.position),
        angle: L.quaternion.angleTo(R.quaternion),
        p0: pe[0], p5: pe[5], p8: pe[8], p9: pe[9],
        d10: Math.abs(pe[10] - want10), d14: Math.abs(pe[14] - want14),
      };
    };
    return { near: probe(60), far: probe(400) };
  });
  step('eye cameras parallel, asymmetric lens preserved, near/far adapted, baseline scales with zoom',
    optics.near.angle < 1e-6 && optics.far.angle < 1e-6 &&
    Math.abs(optics.near.p8 - 0.08) < 1e-5 && Math.abs(optics.near.p9 - 0.04) < 1e-5 &&
    optics.near.d10 < 1e-5 && optics.near.d14 < 1e-4 &&
    Math.abs(optics.far.sep / optics.near.sep - 400 / 60) < 0.05,
    JSON.stringify({ nearSep: +optics.near.sep.toFixed(2), farSep: +optics.far.sep.toFixed(2), p8: +optics.near.p8.toFixed(3), d10: +optics.near.d10.toFixed(6) }));

  // Verify both left and right XR eye viewports render lit pixels with horizontal stereo parallax
  const fbCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    v.view(null, [...v.selected]);
    m.renderOne(700);
    const gl = m.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, m.fb);
    const buf = new Uint8Array(m.w * m.h * 4);
    gl.readPixels(0, 0, m.w, m.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const stat = xOff => {
      let lit = 0, sx = 0;
      for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w / 2; x++) {
        const i = (y * m.w + x + xOff) * 4;
        if (buf[i] > 40 || buf[i + 1] > 40 || buf[i + 2] > 40) { lit++; sx += x; }
      }
      return { lit, cx: lit ? sx / lit : 0 };
    };
    return { L: stat(0), R: stat(m.w / 2) };
  });
  step('both left and right XR viewports render lit model pixels with stereo parallax',
    fbCheck.L.lit > 500 && fbCheck.R.lit > 500 && Math.abs(fbCheck.R.cx - fbCheck.L.cx) > 0.2,
    JSON.stringify({ L: [fbCheck.L.lit, +fbCheck.L.cx.toFixed(2)], R: [fbCheck.R.lit, +fbCheck.R.cx.toFixed(2)] }));

  // Controller sticks: right stick orbits, left stick zooms (respecting zoomLock)
  await page.click('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]');
  await sleep(150);
  const ctrlCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    v.controls.target.set(120, -80, 10);
    v.camera.position.set(280, -300, 180);
    v.controls.update();
    const pStart = v.camera.position.clone().sub(v.controls.target);
    m.rightAxes = [0, 0, 1, 0];
    m.renderOne(800); m.renderOne(850); m.renderOne(900);
    m.rightAxes = [0, 0, 0, 0];
    const pOrbit = v.camera.position.clone().sub(v.controls.target);
    const orbitAngle = pStart.angleTo(pOrbit);
    const dBefore = v.camera.position.distanceTo(v.controls.target);
    m.leftAxes = [0, 0, 0, -1];
    m.renderOne(950); m.renderOne(1000);
    m.leftAxes = [0, 0, 0, 0];
    const dAfter = v.camera.position.distanceTo(v.controls.target);
    const tAfter = v.controls.target.toArray();
    return { orbitAngle, dBefore, dAfter, tAfter };
  });
  step('VR right stick orbits, left stick zooms and respects Page center zoom lock',
    ctrlCheck.orbitAngle > 0.05 && ctrlCheck.dAfter < ctrlCheck.dBefore && Math.hypot(...ctrlCheck.tAfter) < 1e-4,
    JSON.stringify({ angle: +ctrlCheck.orbitAngle.toFixed(3), d: `${ctrlCheck.dBefore.toFixed(1)}->${ctrlCheck.dAfter.toFixed(1)}`, t: ctrlCheck.tAfter.map(x => +x.toFixed(3)) }));

  // B button exits VR cleanly
  await page.evaluate(() => {
    const m = window.__xrMock;
    m.rightButtons = [0, 0, 0, 0, 0, 1];
    m.renderOne(1050);
    m.rightButtons = [0, 0, 0, 0, 0, 0];
  });
  await sleep(250);
  const exitedB = await page.evaluate(() => ({ active: document.getElementById('view').viewer.xrActive, on: document.querySelector('.overlay.tl .viewbtn[aria-label="3D display mode"]').classList.contains('on') }));
  step('VR controller B button exits VR cleanly', !exitedB.active && !exitedB.on, JSON.stringify(exitedB));

  // View > Stereo VR (headset) enters WebXR VR and exits on Esc
  await menuItem('View', 'Stereo VR (headset)');
  await sleep(250);
  const autoVr = await page.evaluate(() => document.getElementById('view').viewer.xrActive);
  await page.keyboard.press('Escape');
  await sleep(250);
  const afterEsc = await page.evaluate(() => document.getElementById('view').viewer.xrActive);
  step('View > Stereo VR (headset) enters WebXR VR and exits on Esc', autoVr === true && afterEsc === false, `autoVr=${autoVr}, afterEsc=${afterEsc}`);

  await page.close();
} catch (e) {
  fail++;
  console.log('FAIL stopped:', e.message);
} finally {
  await browser.close();
}
for (const e of errors) console.log('  ' + e);
console.log(fail || errors.length ? `${fail} FAILED, ${errors.length} page errors` : 'PASS vr');
process.exit(fail || errors.length ? 1 : 0);
