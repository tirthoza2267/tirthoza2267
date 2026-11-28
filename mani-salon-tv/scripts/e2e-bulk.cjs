// Bulk upload test: N songs from the phone page straight into a new playlist, with forced
// connection drops; then the TV plays that playlist.
//
//   node scripts/e2e-bulk.cjs <baseUrl> <password> [count=200]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [BASE, PASSWORD, COUNT = '200'] = process.argv.slice(2);
const N = Number(COUNT);
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const fetch = (() => {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!proxy || /127\.0\.0\.1|localhost/.test(BASE)) return globalThis.fetch;
  const { ProxyAgent } = require('undici');
  const dispatcher = new ProxyAgent(proxy);
  return (u, o = {}) => globalThis.fetch(u, { ...o, dispatcher });
})();

(async () => {
  // Make N distinct song files (same audio, different names and one changed byte so sizes match
  // but content differs), named "Bulk Artist k - Song k.mp3".
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mani-bulk-'));
  const base = fs.readFileSync(path.join(__dirname, '..', 'public', 'samples', 'track1.mp3'));
  const files = [];
  for (let k = 1; k <= N; k++) {
    const f = path.join(dir, `Bulk Artist ${Math.ceil(k / 10)} - Song ${String(k).padStart(3, '0')}.mp3`);
    const b = Buffer.from(base); b[b.length - 1] = k % 256;
    fs.writeFileSync(f, b);
    files.push(f);
  }
  const totalMB = (base.length * N) / 1048576;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  // Drop every 25th part request once, to exercise retries during a long bulk upload.
  let n = 0, dropped = 0;
  await ctx.route('**/api/upload/part?*', (route) => {
    if (++n % 25 === 0) { dropped++; return route.abort('connectionreset'); }
    return route.continue();
  });
  const ph = await ctx.newPage();
  await ph.goto(BASE + '/remote/');
  await ph.fill('#password', PASSWORD);
  await ph.click('button[type=submit]');
  await ph.waitForSelector('#app:not([hidden])');

  // Create a playlist from the Songs tab.
  const plName = 'Bulk test ' + Date.now().toString(36);
  await ph.click('[data-newpl]');
  await ph.fill('#pl-new-name', plName);
  await ph.click('#pl-new-ok');
  await ph.waitForFunction((nm) => [...document.querySelectorAll('#playlist-chips .chip')].some((c) => c.textContent === nm), plName);
  ok(true, 'playlist created: ' + plName);

  // Upload all files into it.
  await ph.click('[data-tab=settings]');
  await ph.selectOption('#upload-kind', 'music');
  const plId = await ph.$eval('#upload-playlist', (sel, nm) => [...sel.options].find((o) => o.textContent === nm).value, plName);
  await ph.selectOption('#upload-playlist', plId);
  const t0 = Date.now();
  await ph.setInputFiles('#upload-files', files);
  let maxActive = 0;
  for (;;) {
    const txt = await ph.textContent('#upload-counts');
    const m = /(\d+) uploading/.exec(txt || '');
    if (m) maxActive = Math.max(maxActive, Number(m[1]));
    if (/Uploaded \d+ (files?\.|of)/.test(await ph.textContent('#upload-status'))) break;
    if (Date.now() - t0 > 40 * 60000) throw new Error('bulk upload timed out');
    await ph.waitForTimeout(1000);
  }
  const secs = (Date.now() - t0) / 1000;
  const status = await ph.textContent('#upload-status');
  ok(new RegExp(`Uploaded ${N} files`).test(status), `${N} songs (${totalMB.toFixed(0)} MB) uploaded in ${secs.toFixed(0)} s: "${status.trim()}"`);
  ok(dropped > 0, `${dropped} dropped connections were retried automatically`);
  ok(maxActive === 2, `uploads ran two at a time (max active: ${maxActive})`);

  // Library + playlist contents.
  const login = await (await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).json();
  const auth = { authorization: 'Bearer ' + login.token };
  const lib = await (await fetch(BASE + '/api/library', { headers: auth })).json();
  const pl = lib.playlists.find((p) => p.id === plId);
  ok(pl && pl.items.length === N, `playlist holds ${pl && pl.items.length} songs`);
  const withDur = lib.items.filter((i) => pl.items.includes(i.id) && i.duration > 30).length;
  ok(withDur === N, `song lengths recorded for ${withDur} of ${N} (for playlist hours)`);

  // Songs tab shows the playlist with its length; "Play on TV" switches the TV to it.
  await ph.click('[data-tab=library]');
  await ph.click(`#playlist-chips [data-view="${plId}"]`);
  await ph.waitForFunction((k) => /songs?/.test(document.getElementById('pl-meta').textContent) && document.getElementById('pl-meta').textContent.startsWith(k + ' songs'), String(N));
  ok(true, 'playlist view: ' + (await ph.textContent('#pl-meta')));
  await ph.click('#pl-play');
  await ph.waitForFunction(() => /playing on the TV/.test(document.getElementById('pl-meta').textContent));
  const st = await (await fetch(BASE + '/api/tv/state')).json();
  ok(st.current && pl.items.includes(st.current.id), 'TV switched to the playlist: now ' + (st.current && st.current.title));
  ok(st.next && pl.items.includes(st.next.id), 'next song comes from the playlist too: ' + (st.next && st.next.id));

  // Storage card shows remaining space.
  await ph.click('[data-tab=settings]');
  await ph.waitForFunction(() => /GB free of/.test(document.getElementById('storage-text').textContent));
  ok(true, 'storage card: ' + (await ph.textContent('#storage-text')) + ' — ' + (await ph.textContent('#storage-detail')));

  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
