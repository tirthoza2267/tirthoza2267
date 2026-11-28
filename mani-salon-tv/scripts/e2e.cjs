const { chromium, devices } = require('playwright');
// Node's fetch ignores HTTPS_PROXY; route through it when one is configured (CI/agent sandboxes).
const fetch = (() => {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy) return globalThis.fetch;
  const { ProxyAgent } = require('undici');
  const dispatcher = new ProxyAgent(proxy);
  return (u, o = {}) => (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u) ? globalThis.fetch(u, o) : globalThis.fetch(u, { ...o, dispatcher }));
})();
// End-to-end test: simulated TV (1280x720 Chromium) + simulated iPhone against a running server.
//   npm run dev   (in another terminal, with .dev.vars REMOTE_PASSWORD=test-pass-123)
//   node scripts/e2e.cjs [baseUrl] [password]
const path = require('path');
const fs = require('fs');
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const PASSWORD = process.argv[3] || 'test-pass-123';
const SP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mani-e2e-'));
const UPLOAD = path.join(SP, 'Test Artist - Uploaded Song.mp3');
fs.copyFileSync(path.join(__dirname, '..', 'public', 'samples', 'track1.mp3'), UPLOAD);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

(async () => {
  // Reset anything a previous run left behind (live stream, queue) so the test is repeatable.
  const loginRes = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  const { token } = await loginRes.json();
  if (!token) throw new Error('login failed: ' + loginRes.status);
  const ctl = (action, extra = {}) => fetch(BASE + '/api/control', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ action, ...extra }) });
  await ctl('liveStop'); await ctl('clearQueue'); await ctl('play'); await ctl('includeSamples', { value: true });
  await fetch(BASE + '/api/playlist', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ action: 'play', id: null }) });
  await fetch(BASE + '/api/library/delete', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ id: 'music/Test Artist - Uploaded Song.mp3' }) });
  await ctl('next');
  const st0 = await (await fetch(BASE + '/api/remote/status', { headers: { authorization: 'Bearer ' + token } })).json();
  for (const st of st0.state.liveStreams || []) await ctl('liveForget', { id: st.id });

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  // ---- TV
  const tvCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await tvCtx.newPage();
  const tvErrors = [];
  tv.on('pageerror', (e) => tvErrors.push(e.message));
  await tv.addInitScript(() => {
    window.__videoLoads = 0;
    document.addEventListener('loadstart', (e) => { if (e.target.id === 'promo' && !String(e.target.currentSrc || e.target.src).startsWith('blob:')) window.__videoLoads++; }, true);
  });
  await tv.goto(BASE + '/?debug=1');
  await tv.waitForFunction(() => !document.getElementById('music').paused && document.getElementById('music').currentTime > 0.5, null, { timeout: 15000 });
  const tvInfo = () => tv.evaluate(() => {
    const a = document.getElementById('music'), v = document.getElementById('promo');
    return { audioSrc: a.getAttribute('data-url') || a.src, audioPaused: a.paused, vol: a.volume, videoSrc: v.getAttribute('data-url'), videoLoads: window.__videoLoads,
      videoShown: v.style.display !== 'none', poster: document.getElementById('poster').style.display !== 'none',
      np: document.getElementById('np-title').textContent };
  });
  let t0 = await tvInfo();
  ok(!t0.audioPaused && /\/media\//.test(t0.audioSrc), 'TV plays music from the server: ' + t0.np);
  ok(t0.videoShown || t0.poster, 'TV shows promo (' + (t0.videoShown ? 'video' : 'image fallback; this headless Chromium has no H.264') + ')');
  ok(/\/media\/(samples|music)\//.test(t0.audioSrc), 'music streams from the server storage: ' + t0.audioSrc.replace(/^.*\/media\//, ''));

  // ---- Phone remote
  const phCtx = await browser.newContext({ ...devices['iPhone 13'] });
  const ph = await phCtx.newPage();
  ph.on('pageerror', (e) => console.log('remote error', e.message));
  await ph.goto(BASE + '/remote/');
  await ph.fill('#password', 'wrong');
  await ph.click('button[type=submit]');
  await ph.waitForSelector('#login-error:not([hidden])');
  ok(true, 'wrong password rejected');
  await ph.fill('#password', PASSWORD);
  await ph.click('button[type=submit]');
  await ph.waitForSelector('#app:not([hidden])');
  await ph.waitForFunction(() => !/Nothing playing|^—$/.test(document.getElementById('now-title').textContent));
  ok(true, 'remote logged in, now playing: ' + await ph.textContent('#now-title'));

  // Next song: audio must change, promo video must not reload
  const before = await tvInfo();
  await ph.click('[data-action=next]');
  await tv.waitForFunction((src) => (document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src) !== src && !document.getElementById('music').paused, before.audioSrc, { timeout: 10000 });
  const after = await tvInfo();
  ok(after.audioSrc !== before.audioSrc, 'Next: TV switched song to ' + after.np);
  ok(after.videoSrc === before.videoSrc && after.videoLoads === before.videoLoads, `Next: promo element untouched (src same, loads ${before.videoLoads}->${after.videoLoads})`);

  // Volume
  await ph.$eval('#volume', (el) => { el.value = 35; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
  await tv.waitForFunction(() => Math.abs(document.getElementById('music').volume - 0.35) < 0.01, null, { timeout: 8000 });
  ok(true, 'volume 35% reached the TV');

  // Pause / play
  await ph.click('#playpause');
  await tv.waitForFunction(() => document.getElementById('music').paused, null, { timeout: 8000 });
  ok(true, 'pause reached the TV');
  await ph.click('#playpause');
  await tv.waitForFunction(() => !document.getElementById('music').paused, null, { timeout: 8000 });
  ok(true, 'play reached the TV');

  // Upload a song
  await ph.click('[data-tab=settings]');
  await ph.setInputFiles('#upload-files', UPLOAD);
  await ph.waitForFunction(() => /Uploaded 1 file/.test(document.getElementById('upload-status').textContent), null, { timeout: 15000 });
  ok(true, 'upload from phone');

  // Search + request
  await ph.click('[data-tab=library]');
  await ph.fill('#search', 'uploaded');
  await ph.waitForSelector('#library-list li');
  const rows = await ph.$$eval('#library-list li .t', (els) => els.map((e) => e.textContent));
  ok(rows.length === 1 && rows[0] === 'Uploaded Song', 'search finds: ' + rows.join(', '));
  await ph.click('#library-list [data-enqueue]');
  await ph.waitForFunction(() => document.getElementById('queue-count').textContent === '1');
  ok(true, 'song requested (queue = 1)');

  // Skip -> queued request plays, streamed from R2 with Range support
  const vLoads = (await tvInfo()).videoLoads;
  await ph.click('[data-action=next]');
  await tv.waitForFunction(() => /\/media\/music\//.test((document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src)) && document.getElementById('music').currentTime > 0.5, null, { timeout: 12000 });
  const t2 = await tvInfo();
  ok(true, 'requested song plays on TV from storage: ' + decodeURIComponent(t2.audioSrc.replace(BASE, '')));
  ok(t2.videoLoads === vLoads, 'promo still untouched after request');

  // Song end -> auto advance (seek near the end)
  const n1 = await tv.evaluate(() => (document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src));
  await tv.evaluate(() => { const a = document.getElementById('music'); a.currentTime = a.duration - 1; });
  await tv.waitForFunction((s) => (document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src) !== s, n1, { timeout: 12000 });
  ok(true, 'song end auto-advances to: ' + (await tvInfo()).np);

  // Live stream: playlist pauses, stream plays, stop -> playlist resumes; bad stream -> auto-resume
  const liveUrl = BASE + '/media/samples/track2.mp3?as=stream'; // distinct from the playlist's own URL
  await ph.click('[data-tab=queue]');
  await ph.$eval('#live-add', (d) => { d.open = true; });
  await ph.fill('#live-name', 'Test Radio');
  await ph.fill('#live-url', liveUrl);
  await ph.click('#live-save');
  await ph.waitForFunction((u) => [...document.querySelectorAll('#stations li')].some((li) => li.querySelector('.a').textContent === u), liveUrl);
  await ph.$$eval('#stations li', (lis, u) => lis.find((li) => li.querySelector('.a').textContent === u).querySelector('[data-live]').click(), liveUrl);
  try {
    await tv.waitForFunction((u) => (document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src) === u && document.getElementById('music').currentTime > 0.3, liveUrl, { timeout: 20000 });
  } catch (e) {
    console.log('DEBUG tv:', await tv.evaluate(() => document.getElementById('debug').textContent.split('\n').slice(-6).join(' | ')));
    console.log('DEBUG phone toast:', await ph.textContent('#toast'), 'live-now hidden:', await ph.$eval('#live-now', (d) => d.hidden));
    throw e;
  }
  ok(true, 'live stream plays on TV (playlist paused)');
  ok(/Live/.test(await tv.textContent('#np-artist')), 'TV overlay shows it as live');
  await ph.waitForFunction(() => /Playing on the TV/.test(document.getElementById('live-status').textContent), null, { timeout: 40000 });
  ok(true, 'remote shows "Playing on the TV" for the stream');
  const vl2 = (await tvInfo()).videoLoads;
  await ph.click('[data-action=liveStop]');
  await tv.waitForFunction((u) => (document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src) !== u && !document.getElementById('music').paused && document.getElementById('music').currentTime > 0.3, liveUrl, { timeout: 12000 });
  ok(true, 'stop -> playlist resumed: ' + (await tvInfo()).np);
  ok((await tvInfo()).videoLoads === vl2, 'promo untouched across live stream start/stop');
  // Broken stream -> TV reports failure -> playlist resumes automatically
  await ph.$eval('#live-add', (d) => { d.open = true; });
  await ph.fill('#live-name', 'Broken');
  await ph.fill('#live-url', BASE + '/media/samples/does-not-exist.mp3');
  await ph.click('#live-play');
  await tv.waitForFunction(() => /\/media\/(music|samples)\/(track|Test)/.test((document.getElementById('music').getAttribute('data-url') || document.getElementById('music').src)) && !document.getElementById('music').paused, null, { timeout: 15000 });
  await ph.waitForFunction(() => !document.getElementById('live-error').hidden, null, { timeout: 8000 });
  ok(true, 'broken stream -> playlist resumed automatically; remote shows: ' + (await ph.textContent('#live-error')).trim());

  // Heartbeat -> compatibility card
  await tv.evaluate(() => new Promise((r) => {
    const x = new XMLHttpRequest(); x.open('POST', '/api/tv/heartbeat'); x.onload = r;
    x.send(JSON.stringify({ n: 1, position: 3, duration: 40, bothPlayingSec: 45, autoplayWorked: true, platform: { mode: 'browser' }, engine: navigator.userAgent }));
  }));
  await ph.click('[data-tab=settings]');
  await ph.waitForFunction(() => document.querySelectorAll('#compat-list li').length >= 7, null, { timeout: 8000 });
  ok(true, 'compatibility card filled: ' + (await ph.$$eval('#compat-list .t', (e) => e.length)) + ' rows');

  // Range request check
  const r = await ph.evaluate(async () => { const res = await fetch('/media/music/Test%20Artist%20-%20Uploaded%20Song.mp3', { headers: { range: 'bytes=0-99' } }); return [res.status, res.headers.get('content-range'), (await res.arrayBuffer()).byteLength]; });
  ok(r[0] === 206 && r[2] === 100, 'range request: ' + r.join(' '));
  // Range across a 1 MB chunk boundary must be byte-exact
  const r2 = await ph.evaluate(async () => {
    const u = '/media/samples/promo.mp4';
    const full = new Uint8Array(await (await fetch(u)).arrayBuffer());
    const part = new Uint8Array(await (await fetch(u, { headers: { range: 'bytes=1048000-1049000' } })).arrayBuffer());
    let same = part.length === 1001; for (let i = 0; i < part.length && same; i++) same = part[i] === full[1048000 + i];
    return [full.length, part.length, same];
  });
  ok(r2[2], 'chunk-boundary range is byte-exact (' + r2[0] + ' bytes total)');

  await ph.click('[data-tab=library]');
  await ph.fill('#search', '');
  await ph.evaluate(() => window.scrollTo(0, 0));
  await sleep(3500);
  const shots = process.env.SHOTS || SP;
  await ph.screenshot({ path: shots + '/remote.png' });
  await tv.screenshot({ path: shots + '/tv.png' });
  console.log('screenshots in ' + shots);
  ok(tvErrors.length === 0, 'no JS errors on TV page ' + tvErrors.join(';'));
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
