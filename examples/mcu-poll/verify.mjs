/* MCU Movie Poll — smoke suite.   node verify.mjs
   Serves the page against a THROWAWAY textdb bucket (?poll=<fresh key>) so the
   live poll is never touched, then drives the things that matter: 39 films
   listed, include/exclude and ▲▼ reordering work, a full desktop vote really
   lands in the remote bucket and renders on the live board, mobile loads with
   tappable controls — and zero console errors throughout. Cleans up by deleting
   the scratch bucket. Exits non-zero on any failure. */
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
const open = async (vp) => {
  const page = await browser.newPage(vp);
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return page;
};

/* ---------------- desktop: build and cast a ballot ---------------- */
let castOk = false;
{
  const page = await open({ viewport: { width: 1280, height: 800 } });
  await page.goto(`http://127.0.0.1:${PORT}/?poll=${KEY}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__poll && window.__poll.ready', null, { timeout: 20000 });

  ok(await page.evaluate('window.__poll.movies') === 39, 'desktop: 39 films in the slate');
  ok(await page.locator('#ballot li.row').count() === 39, 'desktop: 39 ballot rows rendered');
  ok(await page.evaluate('window.__poll.included') === 39, 'desktop: all films included by default');

  /* ▲ on the second row swaps it with the first */
  const b1 = await page.evaluate('window.__poll.ballot()');
  await page.locator('#ballot li.row').nth(1).locator('.mv button').first().click();
  const b2 = await page.evaluate('window.__poll.ballot()');
  ok(b2[0] === b1[1] && b2[1] === b1[0] && JSON.stringify(b2.slice(2)) === JSON.stringify(b1.slice(2)),
    'desktop: ▲ nudges a film up one slot');

  /* ⇈ sends a deep row to the very top, ⇊ sends it to the very bottom */
  const jid = +(await page.locator('#ballot li.row').nth(12).getAttribute('data-id'));
  await page.locator(`#ballot li[data-id="${jid}"] .mv button.jump`).first().click();
  const b3 = await page.evaluate('window.__poll.ballot()');
  ok(b3[0] === jid && b3[1] === b2[0], 'desktop: ⇈ jumps a film to the very top');
  await page.locator(`#ballot li[data-id="${jid}"] .mv button.jump`).last().click();
  const b4 = await page.evaluate('window.__poll.ballot()');
  ok(b4[b4.length - 1] === jid && b4.length === b2.length, 'desktop: ⇊ drops a film to the very bottom');

  /* exclude five films */
  for (let i = 0; i < 5; i++) await page.locator('#ballot li.row').nth(i).locator('.inc').uncheck();
  ok(await page.evaluate('window.__poll.included') === 34, 'desktop: unchecking drops films from the ballot');
  ok(await page.evaluate('window.__poll.ballot().length') === 34, 'desktop: excluded films leave the order');

  await page.fill('#nick', 'Smoke Tester');
  await page.click('#b-submit');
  await page.waitForFunction('document.getElementById("tab-results").getAttribute("aria-selected")==="true"',
    null, { timeout: 45000 });
  await page.waitForFunction('window.__poll.votes >= 1', null, { timeout: 30000 });
  castOk = true;

  ok(await page.locator('#rows tr').count() === 39, 'desktop: leaderboard lists every film');
  ok(await page.locator('#podium .pcard').count() === 3, 'desktop: podium shows the top 3');
  const topPts = await page.evaluate('window.__poll.board()[0].pts');
  ok(topPts > 0, 'desktop: leader has points', `${topPts.toFixed(1)}`);
  await page.screenshot({ path: '/tmp/opencode/mcu-poll-desktop.png' });
  await page.close();
}

/* the ballot must really exist server-side */
try {
  const doc = await bucket();
  const v = doc.votes.find(v => v.name === 'Smoke Tester') || {};
  ok(doc.votes.length === 1, 'server: scratch bucket holds exactly the smoke ballot', `votes=${doc.votes.length}`);
  ok(Array.isArray(v.o) && v.o.length === 34 && new Set(v.o).size === 34, 'server: 34-film ballot stored', `len=${v.o?.length}`);
} catch (e) { ok(false, 'server: scratch bucket readable', String(e).slice(0, 120)); }

/* ---------------- mobile 390×844 ---------------- */
{
  const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.goto(`http://127.0.0.1:${PORT}/?poll=${KEY}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__poll && window.__poll.ready', null, { timeout: 20000 });
  ok(await page.locator('#ballot li.row').count() === 39, 'mobile: ballot renders');
  const bar = await page.locator('.submitbar').boundingBox();
  ok(bar && bar.height >= 44, 'mobile: submit bar has touch-height targets', bar ? `${Math.round(bar.width)}×${Math.round(bar.height)}` : 'missing');
  const grip = await page.locator('#ballot .grip').first().boundingBox();
  ok(grip && grip.height >= 40, 'mobile: drag handle is a 40px+ touch target');
  await page.locator('#tab-results').tap();
  await page.waitForFunction('window.__poll.votes >= 1', null, { timeout: 30000 });
  ok(await page.locator('#rows tr').count() === 39, 'mobile: live board renders after tap');
  await page.screenshot({ path: '/tmp/opencode/mcu-poll-mobile.png' });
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

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
