/* GLB Animation Viewer — smoke + regression checks.   node verify.mjs
   Boots the viewer on the shipped raptor.glb (desktop + phone), then checks the
   things that matter: zero console errors, the model actually rasterizes pixels,
   all seven clips are listed, animation playback advances time, joints actually
   move across a clip (walk steps, idle breathes), loops close at the seam, and
   the clip chip / play / bone controls respond. Exits non-zero on any failure. */
import { chromium } from 'playwright';
import http from 'http';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8413;
const TYPES = { html: 'text/html', js: 'text/javascript', glb: 'model/gltf-binary', png: 'image/png', json: 'application/json' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try {
    const b = await readFile(path.join(HERE, p));
    res.writeHead(200, { 'Content-Type': TYPES[p.split('.').pop()] || 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(PORT, r));
const wait = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

let pass = 0, fail = 0;
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '✓' : '✗'} ${what}${detail ? '  ' + detail : ''}`);
  cond ? pass++ : fail++;
};
const errors = [];
const open = async (vp) => {
  const page = await browser.newPage(vp);
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return page;
};
const load = async (page, url) => {
  await page.goto(url, { waitUntil: 'load' });
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const s = await page.evaluate('window.__viewer ? (__viewer.loaded && __viewer.textureReady) : false').catch(() => false);
    if (s) return;
    await wait(300);
  }
  throw new Error('viewer did not load within 60s');
};
const jointDelta = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2])));

/* ---------------- desktop ---------------- */
{
  const page = await open({ viewport: { width: 1280, height: 800 } });
  await load(page, `http://127.0.0.1:${PORT}/?clip=walk&t=1.0&paused=1&az=-40&el=10`);
  const v = await page.evaluate('({...window.__viewer, clipList: window.__viewer.clips})');
  ok(v.loaded, 'desktop: model loaded');
  ok(v.tris === 19992, 'desktop: triangle count', `${v.tris}`);
  ok(v.joints === 69, 'desktop: joint count', `${v.joints}`);
  ok(JSON.stringify(v.clipList) === JSON.stringify(['idle', 'walk', 'run', 'jump', 'attack', 'hit', 'death']),
    'desktop: seven clips named', v.clipList.join(','));
  ok(v.clip === 'walk' && Math.abs(v.time - 1.0) < 0.01 && !v.playing,
    'desktop: clip/t/paused URL params honored', `clip=${v.clip} t=${v.time.toFixed(2)}`);

  const px1 = await page.evaluate('window.__viewer.grabPixels()');
  ok(px1.notBgFraction > 0.05 && px1.variance > 30,
    'desktop: pixels on screen (not a black frame)',
    `model covers ${(px1.notBgFraction * 100).toFixed(0)}% of center, mean=${px1.mean.toFixed(1)} var=${px1.variance.toFixed(0)}`);

  const frameDiff = await page.evaluate(`(async () => {
    const V = window.__viewer;
    V.setClip('walk'); V.setTime(0.2);
    const a = await V.grabLuma();
    V.setTime(1.1);
    const b = await V.grabLuma();
    let d = 0;
    for (let i = 0; i < a.luma.length; i++) d += Math.abs(a.luma[i] - b.luma[i]);
    return d / a.luma.length;
  })()`);
  ok(frameDiff > 0.5, 'desktop: rendered frames differ across walk time', `mean luma Δ=${frameDiff.toFixed(2)}`);

  /* definitive GPU skinning check: renders the mesh twice offscreen — real
     per-joint matrices vs every joint pinned to bone 0. A normalization/wiring
     bug that collapses all vertices onto bone 0 (the 'mesh just rides the
     root' symptom) makes the two renders pixel-identical. */
  const skinTest = await page.evaluate('window.__viewer.gpuSkinSilhouetteTest()');
  ok(skinTest.fbOk && skinTest.differs && skinTest.diffPct > 10,
    'desktop: mesh is really skinned (per-joint vs bone-0 renders differ)',
    `real=${skinTest.real}px pinned=${skinTest.pinned}px diff=${skinTest.diffPct}%`);

  /* motion probes straight from the skinning math */
  const m = await page.evaluate(`(() => {
    const V = window.__viewer;
    const pos = (c, t) => V.jointPositions(c, t);
    const lowestY = arr => Math.min(...arr.map(p => p[1]));
    const wi = V.clips.indexOf('walk');
    const d = V.clipDurations[wi];
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= 24; i++) {
      const y = lowestY(pos('walk', d * i / 24));
      lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    const range = hi - lo;
    const idleMove = pos('idle', 0).map((p, i) => { const q = pos('idle', 1.0)[i]; return Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]); });
    const seam = pos('walk', 0).map((p, i) => { const q = pos('walk', d - 0.04)[i]; return Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]); });
    /* per-clip motion floor: summed per-joint coordinate range over the clip —
       catches flattened clips (a bad smoothing pass once turned idle dead-still) */
    const motion = {};
    for (const c of V.clips) {
      const di = V.clips.indexOf(c), dd = V.clipDurations[di];
      const S = [0, 0.2, 0.4, 0.6, 0.8, 1].map(f => pos(c, dd * f));
      let sum = 0;
      for (let j = 0; j < S[0].length; j++) {
        let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
        for (const s of S) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], s[j][k]); mx[k] = Math.max(mx[k], s[j][k]); }
        sum += Math.max(mx[0]-mn[0], mx[1]-mn[1], mx[2]-mn[2]);
      }
      motion[c] = +sum.toFixed(3);
    }
    return {
      walkRange: range,
      idleMaxMove: Math.max(...idleMove),
      seamMean: seam.reduce((a, b) => a + b, 0) / seam.length,
      motion,
    };
  })()`);
  ok(m.walkRange > 0.015, 'desktop: walk foot cycles through the air', `range=${m.walkRange.toFixed(3)} m`);
  ok(m.idleMaxMove > 0.004 && m.idleMaxMove < 0.05, 'desktop: idle breathes (small, bounded)', `max=${m.idleMaxMove.toFixed(4)} m`);
  ok(m.seamMean < 0.03, 'desktop: walk loop seam closes', `mean joint gap=${m.seamMean.toFixed(4)} m`);
  const flat = Object.entries(m.motion).filter(([, v]) => v < 0.12);
  ok(flat.length === 0, 'desktop: every clip actually moves (no flattened clips)', Object.entries(m.motion).map(([k, v]) => `${k}=${v}`).join(' '));

  /* live playback advances */
  await page.evaluate('window.__viewer.setTime(0); window.__viewer.setClip("run");');
  await page.evaluate('document.getElementById("play").click()');   // ensure playing
  const t1 = await page.evaluate('window.__viewer.time');
  await wait(900);
  const t2 = await page.evaluate('window.__viewer.time');
  ok(t2 > t1, 'desktop: playback advances time', `${t1.toFixed(2)} → ${t2.toFixed(2)}`);

  /* UI: chip + bones controls */
  await page.evaluate('window.__viewer.setClip("idle")');
  const chipCount = await page.locator('#clips .chip').count();
  await page.locator('#clips .chip', { hasText: 'attack' }).click();
  ok(chipCount === 7 && await page.evaluate('window.__viewer.clip') === 'attack',
    'desktop: clip chips switch clips', `${chipCount} chips`);
  await page.locator('#bones').click();
  const px2 = await page.evaluate('window.__viewer.grabPixels()');
  ok(await page.locator('#bones').getAttribute('aria-pressed') === 'true', 'desktop: bone overlay toggles',
    `frame variance still ${px2.variance.toFixed(0)}`);

  await page.screenshot({ path: path.join('/tmp/opencode/glb-viewer-desktop.png') });
  await page.close();
}

/* ---------------- mobile 390×844 ---------------- */
{
  const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await load(page, `http://127.0.0.1:${PORT}/`);
  ok(await page.evaluate('window.__viewer.loaded'), 'mobile: model loaded');
  const dims = await page.evaluate(`(() => {
    const c = document.getElementById('gl');
    return { w: c.clientWidth, h: c.clientHeight, dpr: window.devicePixelRatio };
  })()`);
  ok(dims.w === 390 && dims.h === 844, 'mobile: canvas fills viewport', `${dims.w}×${dims.h}@${dims.dpr}`);
  const tb = await page.locator('#transport').boundingBox();
  ok(tb && tb.width <= 390 && tb.height >= 44, 'mobile: transport bar visible with 44px targets',
    tb ? `${Math.round(tb.width)}×${Math.round(tb.height)}` : 'missing');
  /* touch: tapping and the scene must stay alive */
  await page.touchscreen.tap(200, 400);
  const px = await page.evaluate('window.__viewer.grabPixels()');
  ok(px.notBgFraction > 0.02, 'mobile: scene rasterizes',
    `model covers ${(px.notBgFraction * 100).toFixed(0)}% of center, mean=${px.mean.toFixed(1)}`);
  const playPressed = await page.locator('#play').getAttribute('aria-label');
  await page.locator('#play').tap();
  ok(playPressed === 'play or pause', 'mobile: play button tappable',
    await page.locator('#play').textContent());
  await page.close();
}

ok(errors.length === 0, 'zero console errors / pageerrors', errors.join(' | ').slice(0, 300));

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
