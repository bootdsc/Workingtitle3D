// Locked WebXR VR stereoscopic 3D + full floating HUD + controller/hand interaction test (headless and muted).
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  await page1.close();

  // ---- Pass 2: with spec-compliant WebXR immersive-vr mock (controllers + hands + HUD) ----
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
  await page.setViewport({ width: 1256, height: 844 });
  await page.evaluateOnNewDocument(() => {
    window.showSaveFilePicker = undefined;
    window.showDirectoryPicker = undefined;
    const mkSpace = (kind) => ({ kind });
    const mock = {
      headPos: [0, 0, 0],
      headQuat: [0, 0, 0, 1],
      refTypes: [],
      sessionOpts: null,
      throwPoseError: false,
      rightAxes: [0, 0, 0, 0],
      leftAxes: [0, 0, 0, 0],
      rightButtons: [0, 0, 0, 0, 0, 0],
      leftButtons: [0, 0, 0, 0, 0, 0],
      rightRayPos: [0, 0, 0],
      rightRayQuat: [0, 0, 0, 1],
      leftRayPos: [-0.2, -0.1, -0.2],
      leftRayQuat: [0, 0, 0, 1],
      session: null,
      listeners: {},
      gl: null,
      fb: null,
      w: 1024,
      h: 512,
      sources: [],
      asymProj(xShift) {
        const near = 0.1, far = 1000;
        const m = new Float32Array(16);
        // Quest-like wide ~95 deg FOV
        m[0] = 0.92; m[5] = 0.95; m[8] = xShift; m[9] = 0.04;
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
      poseOf(pos, q) {
        return {
          transform: {
            position: { x: pos[0], y: pos[1], z: pos[2], w: 1 },
            orientation: { x: q[0], y: q[1], z: q[2], w: q[3] },
            matrix: this.matFromPose(pos, q),
          },
        };
      },
      renderOne(t = 100) {
        if (this.session && this.session._cb) {
          const cb = this.session._cb;
          this.session._cb = null;
          cb(t, this.makeFrame());
        }
      },
      emit(type, ev) {
        for (const f of [...(this.listeners[type] || [])]) f(ev);
      },
      makeFrame() {
        const self = this;
        const views = [
          { eye: 'left', x: -0.032, proj: self.asymProj(0.08), vp: { x: 0, y: 0, width: self.w / 2, height: self.h } },
          { eye: 'right', x: 0.032, proj: self.asymProj(-0.08), vp: { x: self.w / 2, y: 0, width: self.w / 2, height: self.h } },
        ].map(v => ({
          eye: v.eye,
          projectionMatrix: v.proj,
          transform: self.poseOf([self.headPos[0] + v.x, self.headPos[1], self.headPos[2]], self.headQuat).transform,
          _vp: v.vp,
        }));
        return {
          getViewerPose: () => ({
            transform: self.poseOf(self.headPos, self.headQuat).transform,
            views,
          }),
          getPose: (space, ref) => {
            if (self.throwPoseError && ref?.type === 'viewer') {
              throw new DOMException('Simulated viewer-space getPose error', 'SecurityError');
            }
            if (space?.kind === 'rightRay' || space?.kind === 'rightGrip') return self.poseOf(self.rightRayPos, self.rightRayQuat);
            if (space?.kind === 'leftRay' || space?.kind === 'leftGrip') return self.poseOf(self.leftRayPos, self.leftRayQuat);
            if (space?.kind === 'handRay') return self.poseOf(self.rightRayPos, self.rightRayQuat);
            if (space?.type === 'viewer' && ref?.type === 'local') return self.poseOf([0, 0, 0], [0, 0, 0, 1]);
            return null;
          },
          getJointPose: (joint, ref) => {
            if (self.throwPoseError && ref?.type === 'viewer') throw new DOMException('Simulated joint error', 'SecurityError');
            return self.poseOf(self.rightRayPos, self.rightRayQuat);
          },
        };
      },
      // Compute quaternion rotating (0,0,-1) to unit direction d
      quatToDir(dx, dy, dz) {
        const l = Math.hypot(dx, dy, dz) || 1;
        dx /= l; dy /= l; dz /= l;
        // f = (0, 0, -1), dot = -dz, cross = f x d = (dy, -dx, 0)
        const dot = -dz;
        if (dot > 0.999999) return [0, 0, 0, 1];
        if (dot < -0.999999) return [0, 1, 0, 0];
        const x = dy, y = -dx, z = 0, w = 1 + dot;
        const n = Math.hypot(x, y, z, w) || 1;
        return [x / n, y / n, z / n, w / n];
      },
      aimRightAtHudPx(hudX, hudY) {
        const v = document.getElementById('view').viewer;
        const h = v.vrHud;
        const ar = h.appRect;
        const u = (hudX - ar.left) / ar.width;
        const vv = (hudY - ar.top) / ar.height;
        const lx = (u - 0.5) * h.hudW;
        const ly = (0.5 - vv) * h.hudH;
        const qInv = v._xrBaseQuat.clone().invert();
        const targetScene = h.planeOrigin.clone()
          .addScaledVector(h.rightAxis, lx)
          .addScaledVector(h.upAxis, ly);
        const dirScene = targetScene.sub(v._xrCamCenter).normalize();
        const dirLocal = dirScene.applyQuaternion(qInv).normalize();
        this.rightRayPos = [0, 0, 0];
        this.rightRayQuat = this.quatToDir(dirLocal.x, dirLocal.y, dirLocal.z);
      },
      aimRightAtScenePt(px, py, pz) {
        const v = document.getElementById('view').viewer;
        const qInv = v._xrBaseQuat.clone().invert();
        const targetScene = v.camera.position.clone();
        targetScene.set(px, py, pz);
        const dirScene = targetScene.sub(v._xrCamCenter).normalize();
        const dirLocal = dirScene.applyQuaternion(qInv).normalize();
        this.rightRayPos = [0, 0, 0];
        this.rightRayQuat = this.quatToDir(dirLocal.x, dirLocal.y, dirLocal.z);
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
    const mkInput = (hand, axesKey, btnsKey, rayKind, gripKind) => ({
      handedness: hand,
      targetRayMode: 'tracked-pointer',
      targetRaySpace: mkSpace(rayKind),
      gripSpace: mkSpace(gripKind),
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
        mock.sessionOpts = opts;
        mock.listeners = {};
        mock.sources = [
          mkInput('left', 'leftAxes', 'leftButtons', 'leftRay', 'leftGrip'),
          mkInput('right', 'rightAxes', 'rightButtons', 'rightRay', 'rightGrip'),
        ];
        const s = {
          environmentBlendMode: 'opaque',
          renderState: {},
          enabledFeatures: ['viewer', 'local', 'hand-tracking'],
          get inputSources() { return mock.sources; },
          _cb: null,
          addEventListener: (k, f) => { (mock.listeners[k] ||= []).push(f); },
          removeEventListener: (k, f) => { mock.listeners[k] = (mock.listeners[k] || []).filter(x => x !== f); },
          updateRenderState: st => Object.assign(s.renderState, st),
          requestReferenceSpace: async type => { mock.refTypes.push(type); return { type }; },
          requestAnimationFrame: cb => { s._cb = cb; return 1; },
          cancelAnimationFrame: () => { s._cb = null; },
          end: async () => {
            mock.session = null;
            for (const f of [...(mock.listeners.end || [])]) f({ session: s });
          },
        };
        mock.session = s;
        return s;
      },
    };
    Object.defineProperty(navigator, 'xr', { value: xr, configurable: true });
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

  // Enter WebXR from the 3D display mode dropdown
  await page.click('.overlay.tl .viewbtn[aria-label="3D display mode"]');
  await sleep(150);
  await page.$$eval('.vrmenu .mitem', bs => { const b = bs.find(x => x.querySelector('.mlabel')?.textContent === 'WebXR'); if (b) b.click(); });
  await sleep(300);
  const entered = await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    const b = document.querySelector('.overlay.tl .viewbtn[aria-label="3D display mode"]');
    const exitB = document.querySelector('.exitvr');
    return {
      active: v.xrActive,
      refTypes: window.__xrMock.refTypes,
      optFeats: window.__xrMock.sessionOpts?.optionalFeatures || [],
      on: b.classList.contains('on'),
      exitShown: exitB && getComputedStyle(exitB).display !== 'none',
    };
  });
  step('WebXR requests local/hand-tracking optionally, highlights icon, shows Exit VR button',
    entered.active && entered.refTypes.includes('local') && entered.refTypes.includes('viewer')
    && entered.optFeats.includes('hand-tracking') && entered.on && entered.exitShown,
    JSON.stringify(entered));

  // Head movement & rotation MUST produce zero camera jump when locked
  const lockCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    m.headPos = [0, 0, 0]; m.headQuat = [0, 0, 0, 1];
    m.renderOne(100);
    const xr = v.renderer.xr.getCamera();
    const p0 = xr.position.toArray(), q0 = xr.quaternion.toArray();
    const e0 = xr.cameras[0].position.toArray(), e1 = xr.cameras[1].position.toArray();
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

  // Closer Quest FOV framing + #view centered left of aside
  const framing = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    m.renderOne(150);
    const dDesk = v.camera.position.distanceTo(v.controls.target);
    const dVr = v._xrDVr;
    const xrCam = v.renderer.xr.getCamera().cameras[0];
    const tNdc = v.controls.target.clone().project(xrCam);
    return { dDesk: +dDesk.toFixed(1), dVr: +dVr.toFixed(1), tx: +tNdc.x.toFixed(3), ty: +tNdc.y.toFixed(3) };
  });
  step('Quest wide-FOV framing pulls camera closer and centers model in #view (left of aside)',
    framing.dVr < framing.dDesk && framing.tx < 0,
    JSON.stringify(framing));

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
        p8: pe[8], p9: pe[9],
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

  // Verify both left and right XR eye viewports render lit 3D model + right-hand panel HUD + top menu bar
  const fbCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    v.view(null, [...v.selected]);
    v.vrHud.markDirty();
    m.renderOne(700);
    const gl = m.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, m.fb);
    const buf = new Uint8Array(m.w * m.h * 4);
    gl.readPixels(0, 0, m.w, m.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const stat = (x0, x1, y0, y1, xOff) => {
      let lit = 0, sx = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * m.w + x + xOff) * 4;
        if (buf[i] > 35 || buf[i + 1] > 35 || buf[i + 2] > 35) { lit++; sx += x; }
      }
      return { lit, cx: lit ? +(sx / lit).toFixed(2) : 0 };
    };
    const hw = m.w / 2;
    return {
      Lmodel: stat(Math.floor(hw * 0.15), Math.floor(hw * 0.65), Math.floor(m.h * 0.2), Math.floor(m.h * 0.8), 0),
      Rmodel: stat(Math.floor(hw * 0.15), Math.floor(hw * 0.65), Math.floor(m.h * 0.2), Math.floor(m.h * 0.8), hw),
      Laside: stat(Math.floor(hw * 0.68), Math.floor(hw * 0.92), Math.floor(m.h * 0.2), Math.floor(m.h * 0.8), 0),
      Raside: stat(Math.floor(hw * 0.68), Math.floor(hw * 0.92), Math.floor(m.h * 0.2), Math.floor(m.h * 0.8), hw),
      hudUrl: v.vrHud.canvas.toDataURL('image/png'),
    };
  });
  writeFileSync(join(OUT, 'vr-hud.png'), Buffer.from(fbCheck.hudUrl.split(',')[1], 'base64'));
  step('both XR viewports render lit 3D model + right-hand UI panel HUD with stereo parallax',
    fbCheck.Lmodel.lit > 500 && fbCheck.Rmodel.lit > 500 && fbCheck.Laside.lit > 500 && fbCheck.Raside.lit > 500
    && Math.abs(fbCheck.Rmodel.cx - fbCheck.Lmodel.cx) > 0.2,
    JSON.stringify({ L: fbCheck.Lmodel, R: fbCheck.Rmodel, Laside: fbCheck.Laside.lit, Raside: fbCheck.Raside.lit }));

  // ALL controller buttons (0..5) must NEVER exit VR or throw errors (even when getPose throws SecurityError)
  const btnCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    m.throwPoseError = true;
    const states = [];
    for (let bi = 0; bi < 6; bi++) {
      m.rightButtons = [0, 0, 0, 0, 0, 0];
      m.rightButtons[bi] = 1;
      m.renderOne(720 + bi * 20);
      m.rightButtons[bi] = 0;
      m.renderOne(730 + bi * 20);
      states.push(v.xrActive);
    }
    m.throwPoseError = false;
    return { allActive: states.every(Boolean), states };
  });
  step('no controller button (0..5) exits VR or crashes even when getPose throws SecurityError',
    btnCheck.allActive, JSON.stringify(btnCheck));

  // Controller sticks: right stick orbits, left stick zooms (respecting zoomLock)
  await page.click('.overlay.tl .viewbtn[aria-label="Page center zoom lock"]');
  await sleep(150);
  const ctrlCheck = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    m.aimRightAtScenePt(0, 0, 100);
    m.renderOne(790);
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

  // VR point & click UI button (Shape tools -> Cylinder), then aim at plate & trigger to place it
  const uiBefore = await page.evaluate(() => document.getElementById('view').viewer.objs.size);
  await page.evaluate(() => {
    const m = window.__xrMock;
    const cylBtn = [...document.querySelectorAll('.shapes .btn')].find(b => b.textContent.trim() === 'Cylinder');
    const r = cylBtn.getBoundingClientRect();
    m.aimRightAtHudPx(r.left + r.width / 2, r.top + r.height / 2);
    m.rightButtons = [0, 0, 0, 0, 0, 0];
    m.renderOne(1100);
    m.rightButtons = [1, 0, 0, 0, 0, 0];
    m.renderOne(1116);
    m.rightButtons = [0, 0, 0, 0, 0, 0];
    m.renderOne(1132);
  });
  await sleep(500);
  await page.evaluate(() => {
    const m = window.__xrMock;
    // Move laser onto the plate and click to drop the cylinder
    m.aimRightAtScenePt(40, 20, 0);
    m.renderOne(1148);
    m.rightButtons = [1, 0, 0, 0, 0, 0];
    m.renderOne(1164);
    m.rightButtons = [0, 0, 0, 0, 0, 0];
    m.renderOne(1180);
  });
  await sleep(500);
  const afterCyl = await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    return { n: v.objs.size, sel: v.selected.size, names: [...v.objs.values()].map(o => o.part?.name) };
  });
  step('VR laser pointer clicks Cylinder on HUD and places it on the plate',
    afterCyl.n === uiBefore + 1 && afterCyl.sel === 1 && afterCyl.names.some(n => /Cylinder/i.test(n)),
    JSON.stringify({ uiBefore, ...afterCyl }));

  // In-VR numeric keypad (.vrpad) opens on clicking a numfield and commits new size without native focus
  const padTest = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    const wInput = [...document.querySelectorAll('.inspector .field')].find(f => /Width|Diameter/i.test(f.querySelector('label')?.textContent || ''))?.querySelector('input');
    if (!wInput) return { err: 'no input' };
    const before = wInput.value;
    const r = wInput.getBoundingClientRect();
    m.aimRightAtHudPx(r.left + r.width / 2, r.top + r.height / 2);
    m.renderOne(1200);
    m.rightButtons = [1, 0, 0, 0, 0, 0];
    m.renderOne(1216);
    m.rightButtons = [0, 0, 0, 0, 0, 0];
    m.renderOne(1232);
    const padOpen = !!document.querySelector('.vrpad');
    const focused = document.activeElement === wInput;
    const clickPad = label => {
      const b = [...document.querySelectorAll('.vrpad button')].find(x => x.textContent.trim() === label);
      if (!b) return false;
      const br = b.getBoundingClientRect();
      m.aimRightAtHudPx(br.left + br.width / 2, br.top + br.height / 2);
      m.renderOne(1250);
      m.rightButtons = [1, 0, 0, 0, 0, 0]; m.renderOne(1266);
      m.rightButtons = [0, 0, 0, 0, 0, 0]; m.renderOne(1282);
      return true;
    };
    const cOk = clickPad('Clear') && clickPad('3') && clickPad('5') && clickPad('OK');
    return { before, after: wInput.value, padOpen, focused, cOk, padClosed: !document.querySelector('.vrpad') };
  });
  await sleep(300);
  step('clicking numfield in VR opens .vrpad without native IME focus and commits value via VR ray',
    padTest.padOpen && !padTest.focused && padTest.cOk && padTest.padClosed && padTest.after === '35',
    JSON.stringify(padTest));

  // Point, click & drag a 3D part across the plate in VR (aim at mid-height side wall, clear of handles)
  const dragPart = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    v.view(null, [...v.selected]);
    m.renderOne(1300);
    const id = [...v.selected][0];
    const obj = v.objs.get(id);
    const p0 = obj.group.position.toArray();
    const b = v.worldBoxOf(obj);
    const c = b.getCenter(obj.group.position.clone());
    const toCam = v.camera.position.clone().sub(c).setZ(0).normalize();
    const rWall = Math.min(b.max.x - b.min.x, b.max.y - b.min.y) * 0.48;
    const hitPt = c.clone().addScaledVector(toCam, rWall);
    m.aimRightAtScenePt(hitPt.x, hitPt.y, hitPt.z);
    m.renderOne(1316);
    m.rightButtons = [1, 0, 0, 0, 0, 0]; m.renderOne(1332);
    m.aimRightAtScenePt(hitPt.x + 25, hitPt.y + 15, hitPt.z);
    m.renderOne(1360);
    m.rightButtons = [0, 0, 0, 0, 0, 0]; m.renderOne(1380);
    const p1 = v.objs.get(id).group.position.toArray();
    return { p0: p0.map(x => +x.toFixed(1)), p1: p1.map(x => +x.toFixed(1)), dist: +Math.hypot(p1[0] - p0[0], p1[1] - p0[1]).toFixed(2) };
  });
  await sleep(200);
  step('VR laser pointer grabs and drags a 3D part across the build plate',
    dragPart.dist > 5, JSON.stringify(dragPart));

  // Point, click & drag a 3D lift handle in VR
  const dragHandle = await page.evaluate(() => {
    const v = document.getElementById('view').viewer, m = window.__xrMock;
    const id = [...v.selected][0];
    const obj = v.objs.get(id);
    v.updateHandles();
    const lift = v.hparts[5];
    const hp = lift.position.clone();
    const z0 = obj.group.position.z;
    m.aimRightAtScenePt(hp.x, hp.y, hp.z);
    m.renderOne(1400);
    m.rightButtons = [1, 0, 0, 0, 0, 0]; m.renderOne(1416);
    m.aimRightAtScenePt(hp.x, hp.y, hp.z + 20);
    m.renderOne(1440);
    m.rightButtons = [0, 0, 0, 0, 0, 0]; m.renderOne(1460);
    const z1 = v.objs.get(id).group.position.z;
    return { z0: +z0.toFixed(2), z1: +z1.toFixed(2), dz: +(z1 - z0).toFixed(2) };
  });
  await sleep(200);
  step('VR laser pointer grabs and drags 3D lift handle vertically',
    dragHandle.dz > 5, JSON.stringify(dragHandle));

  // Bare-hand tracking (XRHand): gripSpace null, gamepad null, pinch via selectstart/selectend over UI button + plate
  const handBefore = await page.evaluate(() => document.getElementById('view').viewer.objs.size);
  await page.evaluate(() => {
    const m = window.__xrMock;
    const handMap = new Map([['index-finger-tip', {}], ['wrist', {}]]);
    const handSrc = {
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      targetRaySpace: { kind: 'handRay' },
      gripSpace: null,
      hand: handMap,
      gamepad: null,
    };
    m.sources = [handSrc];
    const coneBtn = [...document.querySelectorAll('.shapes .btn')].find(b => b.textContent.trim() === 'Cone');
    const r = coneBtn.getBoundingClientRect();
    m.aimRightAtHudPx(r.left + r.width / 2, r.top + r.height / 2);
    m.renderOne(1500);
    m.emit('selectstart', { inputSource: handSrc });
    m.renderOne(1516);
    m.emit('selectend', { inputSource: handSrc });
    m.renderOne(1532);
  });
  await sleep(500);
  await page.evaluate(() => {
    const m = window.__xrMock;
    const handSrc = m.sources[0];
    m.aimRightAtScenePt(-40, 20, 0);
    m.renderOne(1548);
    m.emit('selectstart', { inputSource: handSrc });
    m.renderOne(1564);
    m.emit('selectend', { inputSource: handSrc });
    m.renderOne(1580);
  });
  await sleep(500);
  const handAfter = await page.evaluate(() => {
    const v = document.getElementById('view').viewer;
    return {
      n: v.objs.size,
      active: v.xrActive,
      names: [...v.objs.values()].map(o => o.part?.name),
    };
  });
  step('bare-hand XRHand pinch (no gripSpace, no gamepad) clicks UI and places Cone without errors or exiting VR',
    handAfter.active && handAfter.n === handBefore + 1 && handAfter.names.some(n => /Cone/i.test(n)),
    JSON.stringify({ handBefore, ...handAfter }));

  // Click on-screen Exit VR button via VR ray to exit cleanly
  await page.evaluate(() => {
    const m = window.__xrMock;
    const handSrc = m.sources[0];
    const ex = document.querySelector('.exitvr');
    const r = ex.getBoundingClientRect();
    m.aimRightAtHudPx(r.left + r.width / 2, r.top + r.height / 2);
    m.renderOne(1600);
    m.emit('selectstart', { inputSource: handSrc });
    m.renderOne(1616);
    m.emit('selectend', { inputSource: handSrc });
    m.renderOne(1632);
  });
  await sleep(250);
  const exitedBtn = await page.evaluate(() => ({
    active: document.getElementById('view').viewer.xrActive,
    on: document.querySelector('.overlay.tl .viewbtn[aria-label="3D display mode"]').classList.contains('on'),
    exitHidden: getComputedStyle(document.querySelector('.exitvr')).display === 'none',
  }));
  step('clicking on-screen Exit VR button in VR exits cleanly back to 2D',
    !exitedBtn.active && !exitedBtn.on && exitedBtn.exitHidden, JSON.stringify(exitedBtn));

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
