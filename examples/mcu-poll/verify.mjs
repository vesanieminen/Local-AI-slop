/* MCU Movie Poll — smoke suite.   node verify.mjs
   Serves the page against a THROWAWAY textdb bucket (?poll=<fresh key>) so the
   live poll is never touched, then drives the things that matter for a
   phone-first tap-to-rank UI: 39 films listed, tapping ranks films in order,
   re-tapping removes, "All 39" appends the rest, a full desktop ballot really
   lands in the remote bucket and renders on the live board, every film carries
   its linked Wikimedia poster and the thumbs actually load, the voter roster
   names every voter and reveals their full ballot on tap, the UI is themed in
   Doomsday green, mobile taps work — and zero console errors throughout.
   Cleans up by deleting the scratch bucket. Exits non-zero on any failure. */
import { chromium } from 'playwright';
import http from 'http';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8417;
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try {
    const b = await readFile(path.join(HERE, p));
    res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(PORT, r));
const wait = ms => new Promise(r => setTimeout(r, ms));

/* throwaway bucket — textdb auto-creates on first write */
const KEY = 'mcusmoke' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const READ = `https://textdb.online/${KEY}`;
const UPDATE = 'https://textdb.online/update';
const bucket = async () => JSON.parse((await (await fetch(READ + '?v=' + Date.now(), { cache: 'no-store' })).text()) || '{"votes":[]}');

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let pass = 0, fail = 0;
const ok = (cond, what, detail = '') => {
  console.log(`${cond ? '✓' : '✗'} ${what}${detail ? '  ' + detail : ''}`);
  cond ? pass++ : fail++;
};
const errors = [];
const posterErrors = [];
const open = async (vp) => {
  const page = await browser.newPage(vp);
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    // a hotlinked poster that 429s would log a resource error; poster loading is
    // asserted explicitly below, so keep CDN noise out of the app-error gate
    if (m.type() === 'error') (/wikimedia/.test(m.text()) ? posterErrors : errors).push('console: ' + m.text());
  });
  return page;
};
const rowCount = page => page.locator('#picked li.row, #unpicked li.row').count();

/* ---------------- desktop: build and cast a ballot ---------------- */
let castOk = false;
{
  const page = await open({ viewport: { width: 1280, height: 800 } });
  await page.goto(`http://127.0.0.1:${PORT}/?poll=${KEY}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__poll && window.__poll.ready', null, { timeout: 20000 });

  ok(await page.evaluate('window.__poll.movies') === 39, 'desktop: 39 films in the slate');
  ok(await rowCount(page) === 39, 'desktop: 39 rows rendered');
  ok(await page.evaluate('window.__poll.included') === 0, 'desktop: fresh visitor starts with 0 ranked');
  ok(await page.evaluate('getComputedStyle(document.querySelector("#unpicked li.row")).opacity') === '1',
    'desktop: unranked films are full brightness, not dimmed');
  const rowBg = await page.evaluate('getComputedStyle(document.querySelector("#unpicked li.row")).backgroundColor');
  const bgAvg = rowBg.match(/[0-9]+/g).slice(0, 3).reduce((a, x) => a + +x, 0) / 3;
  ok(bgAvg >= 26, 'desktop: rows are not near-black', rowBg);
  ok(await page.locator('#empty').isVisible(), 'desktop: "start tapping" empty state shows');

  /* theme: Doomsday green, not the old MCU red */
  const green = s => { const [r, g, b] = s.match(/\d+/g).map(Number); return g > r && g > b && g >= 80; };
  const markBg = await page.evaluate('getComputedStyle(document.querySelector(".brand .mark")).backgroundColor');
  ok(green(markBg), 'desktop: brand mark is Doomsday green', markBg);
  const btnBg = await page.evaluate('getComputedStyle(document.getElementById("b-submit")).backgroundColor');
  ok(green(btnBg), 'desktop: submit button is Doomsday green', btnBg);

  /* posters: every row has one, pointing at the Wikimedia thumb CDN, and they load */
  ok(await page.locator('#picked .pth, #unpicked .pth').count() === 39, 'desktop: every row carries a poster');
  await page.waitForFunction(
    '[...document.querySelectorAll("#picked .pth img, #unpicked .pth img")].filter(x => x.complete && x.naturalWidth > 0).length >= 5',
    null, { timeout: 30000 });
  ok(true, 'desktop: in-viewport posters render pixels');

  /* tap-to-rank: first tap = #1, second tap = #2, re-tap removes */
  await page.locator('#unpicked li[data-id="5"]').click();
  ok(JSON.stringify(await page.evaluate('window.__poll.ballot()')) === '[5]', 'desktop: tap ranks #1');
  ok(await page.locator('#picked li[data-id="5"]').isVisible(), 'desktop: picked film moves into the ranked stack');
  await page.locator('#unpicked li[data-id="9"]').click();
  ok(JSON.stringify(await page.evaluate('window.__poll.ballot()')) === '[5,9]', 'desktop: next tap ranks #2');
  await page.locator('#picked li[data-id="5"]').click();
  ok(JSON.stringify(await page.evaluate('window.__poll.ballot()')) === '[9]', 'desktop: re-tapping drops a pick');

  /* All 39 appends the rest below existing picks */
  await page.click('#b-rankall');
  const full = await page.evaluate('window.__poll.ballot()');
  ok(full.length === 39 && full[0] === 9, 'desktop: All 39 ranks everything, existing picks keep their ranks',
    `len=${full.length} first=${full[0]}`);

  /* drop five from the bottom to get a 34-film ballot, keeping the #1 */
  const drop5 = full.slice(-5);
  for (const id of drop5) await page.locator(`#picked li[data-id="${id}"]`).click();
  ok(await page.evaluate('window.__poll.included') === 34, 'desktop: taps remove films down to 34');

  /* drag handle exists on ranked rows */
  const grip = await page.locator('#picked li .grip').first().boundingBox();
  ok(grip && grip.height >= 40, 'desktop: drag handle is a 40px+ touch target');

  await page.fill('#nick', 'Smoke Tester');
  await page.click('#b-submit');
  await page.waitForFunction('document.getElementById("tab-results").getAttribute("aria-selected")==="true"',
    null, { timeout: 45000 });
  await page.waitForFunction('window.__poll.votes >= 1', null, { timeout: 30000 });
  castOk = true;

  ok(await page.locator('#rows .brow').count() === 39, 'desktop: leaderboard lists every film');
  ok(await page.locator('#podium .pcard').count() === 3, 'desktop: podium shows the top 3');
  await page.waitForFunction(
    '[...document.querySelectorAll("#podium .pth img")].filter(x => x.complete && x.naturalWidth > 0).length >= 3',
    null, { timeout: 30000 });
  ok(await page.locator('#rows .brow .pth img').count() === 39, 'desktop: every board row shows a poster');

  /* ballot roster: who voted, how big their ballot was, and their full order on tap */
  ok(await page.locator('#voters .voter').count() === 1, 'desktop: voter roster card appears on the board');
  const vsum = (await page.locator('#voters .voter summary').innerText()).replace(/\s+/g, ' ');
  ok(/Smoke Tester/.test(vsum) && /ranked 34/.test(vsum), 'desktop: roster names voter + ballot size', vsum.slice(0, 80));
  ok(await page.locator('#voters .voter.you').count() === 1, 'desktop: your own ballot is tagged YOU');
  await page.locator('#voters .voter summary').click();
  ok(await page.locator('#voters .voter[open] .vrow').count() === 34, 'desktop: expanding a voter reveals their whole ranked ballot');
  ok(await page.locator('#voters .voter[open] .vrow .pth img').count() === 34, 'desktop: revealed ballots carry posters');
  const topPts = await page.evaluate('window.__poll.board()[0].pts');
  ok(topPts > 0, 'desktop: leader has points', `${topPts.toFixed(1)}`);
  await page.screenshot({ path: '/tmp/opencode/mcu-poll-desktop.png' });

  /* every one of the 39 poster URLs must answer 200 (checked from node, lazy-loaded or not) */
  const posterSrcs = await page.evaluate('Array.from(new Set([...document.querySelectorAll("#picked .pth img, #unpicked .pth img")].map(x => x.src)))');
  let pOk = 0;
  for (const u of posterSrcs) {
    try { const r = await fetch(u, { headers: { 'User-Agent': 'mcu-poll-verify/1.0' } }); if (r.ok) pOk++; await r.arrayBuffer(); }
    catch (e) { /* counts as a miss */ }
  }
  ok(posterSrcs.length === 39 && pOk === 39, 'network: all 39 poster thumbs fetch OK', `${pOk}/${posterSrcs.length}`);
  await page.close();
}

/* the ballot must really exist server-side */
try {
  const doc = await bucket();
  const v = doc.votes.find(v => v.name === 'Smoke Tester') || {};
  ok(doc.votes.length === 1, 'server: scratch bucket holds exactly the smoke ballot', `votes=${doc.votes.length}`);
  ok(Array.isArray(v.o) && v.o.length === 34 && new Set(v.o).size === 34, 'server: 34-film ballot stored', `len=${v.o?.length}`);
  ok(v.o[0] === 9, 'server: ballot order preserved end-to-end', `first=${v.o[0]}`);
} catch (e) { ok(false, 'server: scratch bucket readable', String(e).slice(0, 120)); }

/* ---------------- mobile 390×844 ---------------- */
{
  const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.goto(`http://127.0.0.1:${PORT}/?poll=${KEY}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__poll && window.__poll.ready', null, { timeout: 20000 });
  ok(await rowCount(page) === 39, 'mobile: rows render');
  const row = page.locator('#unpicked li.row').first();
  const bb = await row.boundingBox();
  ok(bb && bb.height >= 56 && bb.width <= 390, 'mobile: full-width 56px+ tap rows', bb ? `${Math.round(bb.width)}×${Math.round(bb.height)}` : 'missing');
  const bar = await page.locator('.submitbar').boundingBox();
  ok(bar && bar.height >= 44, 'mobile: fixed submit bar has touch-height targets', bar ? `${Math.round(bar.width)}×${Math.round(bar.height)}` : 'missing');
  await row.locator('.ttl').tap();
  ok(await page.evaluate('window.__poll.included') === 1, 'mobile: tapping a row ranks it');
  await page.locator('#tab-results').tap();
  await page.waitForFunction('window.__poll.votes >= 1', null, { timeout: 30000 });
  ok(await page.locator('#rows .brow').count() === 39, 'mobile: live board renders after tap');
  ok(await page.locator('#voters .voter').count() === 1, 'mobile: voter roster renders');
  await page.screenshot({ path: '/tmp/opencode/mcu-poll-mobile.png' });
  await page.close();
}

/* ---------------- legacy drafts must NOT preselect anything ---------------- */
{
  const page = await open({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(order => localStorage.setItem('mcu-poll-draft',
    JSON.stringify({ order, inc: [...order], nick: 'Legacy Tester' })), [...Array(39).keys()]);
  await page.goto(`http://127.0.0.1:${PORT}/?poll=${KEY}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__poll && window.__poll.ready', null, { timeout: 20000 });
  ok(await page.evaluate('window.__poll.included') === 0,
    'legacy: an old checkbox-era draft (all 39 selected) starts fresh with nothing ranked');
  await page.close();
}

/* ---------------- cleanup: delete the scratch bucket ---------------- */
try {
  const r = await fetch(UPDATE, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'key=' + encodeURIComponent(KEY) + '&value=',
  });
  const j = await r.json().catch(() => null);
  ok(r.ok && j && j.status === 1, 'cleanup: scratch bucket deleted');
} catch (e) { ok(false, 'cleanup: scratch bucket deleted', String(e).slice(0, 120)); }

ok(castOk, 'desktop: full vote flow completed end-to-end');
ok(errors.length === 0, 'zero console errors / pageerrors', errors.join(' | ').slice(0, 300));
ok(posterErrors.length === 0, 'zero poster (Wikimedia CDN) load errors', posterErrors.join(' | ').slice(0, 300));

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
