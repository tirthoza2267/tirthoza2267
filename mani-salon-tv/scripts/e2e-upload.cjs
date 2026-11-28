// Large-video upload test: chunked upload from the phone page with forced connection drops,
// resume after a page reload, byte-exact storage check, TV switches to the new promo and loops it.
//
//   node scripts/e2e-upload.cjs <baseUrl> <password> <video.mp4>
const { chromium, devices } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const [BASE, PASSWORD, FILE] = process.argv.slice(2);
if (!FILE) { console.error('usage: node scripts/e2e-upload.cjs <baseUrl> <password> <video.mp4>'); process.exit(2); }
const SIZE = fs.statSync(FILE).size;
const NAME = path.basename(FILE);
const KEY = 'video/' + NAME;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Node's fetch ignores HTTPS_PROXY; use it when present (sandboxed CI/agents).
const fetch = (() => {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy || /127\.0\.0\.1|localhost/.test(BASE)) return globalThis.fetch;
  const { ProxyAgent } = require('undici');
  const dispatcher = new ProxyAgent(proxy);
  return (u, o = {}) => globalThis.fetch(u, { ...o, dispatcher });
})();

(async () => {
  const login = await (await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).json();
  const auth = { authorization: 'Bearer ' + login.token };
  const post = (p, body) => fetch(BASE + p, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  // Over-limit file is refused before any bytes are sent.
  const big = await post('/api/upload/start', { kind: 'video', name: 'too-big.mp4', size: 1024 * 1048576 + 1 });
  ok(big.status === 413, 'over 1 GB refused up front: ' + (await big.json()).error);

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  let ph = await ctx.newPage();

  // Simulate the connection dropping: abort part 3 twice and part 7 once.
  const drops = { 3: 2, 7: 1 };
  let aborted = 0;
  await ctx.route('**/api/upload/part?*', (route) => {
    const idx = Number(new URL(route.request().url()).searchParams.get('index'));
    if (drops[idx] > 0) { drops[idx]--; aborted++; return route.abort('connectionreset'); }
    return route.continue();
  });

  await ph.goto(BASE + '/remote/');
  await ph.fill('#password', PASSWORD);
  await ph.click('button[type=submit]');
  await ph.waitForSelector('#app:not([hidden])');
  await ph.click('[data-tab=settings]');
  await ph.selectOption('#upload-kind', 'video');

  // Phase 1: start the upload, then "close the page" part-way through.
  const t0 = Date.now();
  await ph.setInputFiles('#upload-files', FILE);
  const pcts = new Set();
  let sawRetry = false;
  for (;;) {
    const pct = parseInt(await ph.textContent('#upload-pct'), 10) || 0;
    pcts.add(pct);
    if (/retrying/.test(await ph.textContent('#upload-status'))) sawRetry = true;
    if (pct >= 40) break;
    await ph.waitForTimeout(250);
  }
  ok(aborted >= 3 && sawRetry, `connection drops retried automatically (${aborted} dropped requests, retry message shown)`);
  ok(pcts.size >= 5, `progress percentage updates (${[...pcts].sort((a, b) => a - b).slice(0, 8).join('%, ')}%…)`);
  await ph.close(); // simulate the phone reloading / Safari closing mid-upload
  ok(true, 'page closed mid-upload at about 40%');

  // Phase 2: open the remote again, pick the same file: it must resume, not restart.
  ph = await ctx.newPage();
  await ph.goto(BASE + '/remote/');
  await ph.waitForSelector('#app:not([hidden])');
  await ph.click('[data-tab=settings]');
  await ph.selectOption('#upload-kind', 'video');
  await ph.setInputFiles('#upload-files', FILE);
  await ph.waitForFunction(() => /resumed/.test(document.getElementById('upload-status').textContent) || /Uploaded/.test(document.getElementById('upload-status').textContent), null, { timeout: 60000 });
  const firstPct = parseInt(await ph.textContent('#upload-pct'), 10) || 0;
  ok(firstPct >= 30, `upload resumed at ${firstPct}% instead of starting over`);
  await ph.waitForFunction(() => /Uploaded 1 file|failed|Pick the same file|error/i.test(document.getElementById('upload-status').textContent), null, { timeout: 30 * 60000 });
  const finalStatus = await ph.textContent('#upload-status');
  if (!/Uploaded 1 file/.test(finalStatus)) throw new Error('upload did not finish: ' + finalStatus);
  const secs = (Date.now() - t0) / 1000;
  ok(true, `${(SIZE / 1048576).toFixed(0)} MB upload finished in ${secs.toFixed(0)} s (${(SIZE * 8 / secs / 1e6).toFixed(1)} Mbps incl. retries)`);
  const note = await ph.textContent('#upload-note');
  ok(/1920×1080/.test(note), 'phone reported the video details: ' + note.trim());

  // Stored file is byte-identical (quality preserved: nothing re-encoded).
  const lib = await (await fetch(BASE + '/api/library', { headers: auth })).json();
  const item = lib.items.find((i) => i.id === KEY);
  ok(item && item.size === SIZE, `library lists ${NAME} at ${item && item.size} bytes`);
  const served = Buffer.from(await (await fetch(BASE + item.url)).arrayBuffer());
  ok(sha(served) === sha(fs.readFileSync(FILE)), 'downloaded file is byte-identical to the original (sha256)');
  const tail = await fetch(BASE + item.url, { headers: { range: 'bytes=-1000' } });
  const tailBuf = Buffer.from(await tail.arrayBuffer());
  ok(tail.status === 206 && tailBuf.equals(fs.readFileSync(FILE).subarray(SIZE - 1000)), 'range request for the last 1000 bytes is exact');
  const leftovers = await (await fetch(BASE + '/api/storage', { headers: auth })).json();
  ok(leftovers.bytes < leftovers.budget, `storage after upload: ${(leftovers.bytes / 1073741824).toFixed(2)} GB of ${(leftovers.budget / 1073741824).toFixed(1)} GB`);

  // TV: switches to the new promo and loops it continuously.
  const state = await (await fetch(BASE + '/api/tv/state')).json();
  ok(state.video && state.video.id === KEY && /\?v=\d+/.test(state.video.url), 'TV promo now points at the new video (versioned URL)');
  const tv = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await tv.addInitScript(() => {
    window.__loops = 0; window.__last = 0; window.__stalls = 0;
    setInterval(() => {
      const v = document.getElementById('promo');
      if (!v) return;
      if (v.currentTime + 1 < window.__last) window.__loops++;
      window.__last = v.currentTime;
    }, 200);
    document.addEventListener('waiting', (e) => { if (e.target.id === 'promo') window.__stalls++; }, true);
  });
  await tv.goto(BASE + '/');
  await tv.waitForFunction((k) => (document.getElementById('promo').getAttribute('data-url') || '').includes(encodeURIComponent(k.split('/')[1])) && document.getElementById('promo').currentTime > 1, KEY, { timeout: 60000 });
  const dur = await tv.evaluate(() => document.getElementById('promo').duration);
  ok(dur > 0, `TV plays the new promo (${dur.toFixed(1)} s long)`);
  await tv.waitForFunction(() => window.__loops >= 2, null, { timeout: (dur * 2 + 60) * 1000 });
  const r = await tv.evaluate(() => ({ loops: window.__loops, stalls: window.__stalls, music: !document.getElementById('music').paused, t: document.getElementById('promo').currentTime }));
  ok(r.loops >= 2 && r.music, `TV looped the promo ${r.loops} times with music playing (buffering pauses: ${r.stalls})`);

  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
