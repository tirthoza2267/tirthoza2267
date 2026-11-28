// Extended playback on a weak connection. Opens the TV player and, for the given number of
// minutes, throttles bandwidth and repeatedly cuts the internet. Measures how long the music was
// silent, song changes, promo loops, promo/next-song memory copies and JS memory growth.
//
//   node scripts/soak.cjs <baseUrl> [minutes=20]
const { chromium } = require('playwright');

const [BASE, MIN = '20'] = process.argv.slice(2);
const MINUTES = Number(MIN);
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  const errors = [];
  tv.on('pageerror', (e) => errors.push(e.message));
  await tv.addInitScript(() => {
    // Keep every offline-related log line (the on-screen log only shows the last few).
    window.__offlineLog = [];
    const watch = setInterval(() => {
      const d = document.getElementById('debug');
      if (!d) return;
      clearInterval(watch);
      new MutationObserver(() => {
        for (const line of d.textContent.split('\n')) {
          if (/^\d\d:\d\d:\d\d .*(offline|back online|failed|stalled|memory|streaming)/.test(line) && window.__offlineLog.indexOf(line) < 0) window.__offlineLog.push(line);
        }
      }).observe(d, { childList: true, characterData: true, subtree: true });
    }, 200);
    window.__m = { silent: 0, playing: 0, songs: 0, loops: 0, lastT: 0, lastUrl: '', promoMem: 0, frozen: 0, lastVT: -1 };
    setInterval(() => {
      const a = document.getElementById('music'), v = document.getElementById('promo');
      if (!a || !v) return;
      const m = window.__m;
      const audible = !a.paused && a.currentTime !== m.lastT;
      if (audible) m.playing++; else m.silent++;
      m.lastT = a.currentTime;
      const u = a.getAttribute('data-url') || '';
      if (u && u !== m.lastUrl) { if (m.lastUrl) m.songs++; m.lastUrl = u; }
      if (v.currentTime + 1 < m.lastVT) m.loops++;
      if (v.currentTime === m.lastVT && !v.paused) m.frozen++;
      m.lastVT = v.currentTime;
      if (String(v.currentSrc).startsWith('blob:')) m.promoMem = 1;
    }, 1000);
  });

  const cdp = await ctx.newCDPSession(tv);
  await cdp.send('Network.enable');
  const throttle = (on) => cdp.send('Network.emulateNetworkConditions', on
    ? { offline: false, latency: 300, downloadThroughput: (2e6 / 8), uploadThroughput: (5e5 / 8) } // 2 Mbps down, 300 ms
    : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  await tv.goto(BASE + '/?debug=1');
  await tv.waitForFunction(() => !document.getElementById('music').paused && document.getElementById('music').currentTime > 0.5, null, { timeout: 60000 });
  const heap0 = await tv.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
  await throttle(true);
  console.log(`soak: ${MINUTES} min, 2 Mbps / 300 ms latency, internet cut for 45 s every 3 min`);

  const end = Date.now() + MINUTES * 60000;
  let cuts = 0;
  while (Date.now() < end) {
    await tv.waitForTimeout(Math.min(135000, Math.max(0, end - Date.now())));
    if (Date.now() >= end) break;
    await ctx.setOffline(true); cuts++;
    await tv.waitForTimeout(45000);
    await ctx.setOffline(false);
    const m = await tv.evaluate(() => window.__m);
    console.log(`  t+${Math.round((MINUTES * 60000 - (end - Date.now())) / 60000)} min: songs ${m.songs}, promo loops ${m.loops}, silent ${m.silent}s, playing ${m.playing}s`);
  }
  await throttle(false);
  await tv.waitForTimeout(15000);

  const m = await tv.evaluate(() => window.__m);
  const heap1 = await tv.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
  const total = m.silent + m.playing;
  const silentPct = (100 * m.silent) / total;
  ok(cuts >= Math.floor(MINUTES / 3) - 1, `${cuts} internet outages of 45 s simulated on a 2 Mbps link`);
  ok(m.songs >= Math.floor(MINUTES * 60 / 50) - 2, `${m.songs} song changes`);
  const dur = await tv.evaluate(() => document.getElementById('promo').duration || 0);
  const size = await tv.evaluate(async () => {
    const v = (await (await fetch('/api/tv/state')).json()).video;
    if (v.size) return v.size;
    const h = await fetch(v.url, { method: 'HEAD' }); // samples don't carry a size in the state
    return Number(h.headers.get('content-length')) || 0;
  });
  ok(dur > 0 && m.loops >= Math.floor((MINUTES * 60) / dur) - 3, `promo (${dur.toFixed(0)} s) looped ${m.loops} times`);
  if (size && size <= 100 * 1048576) ok(m.promoMem === 1, `promo (${(size / 1048576).toFixed(0)} MB) switched to its in-memory copy (loops need no network)`);
  else ok(m.promoMem === 0, `promo (${(size / 1048576).toFixed(0)} MB) is over 100 MB and correctly NOT copied into memory`);
  ok(silentPct < 3, `music silent ${m.silent}s of ${total}s (${silentPct.toFixed(1)}%), including every outage`);
  ok(m.frozen < 10, `promo frozen for ${m.frozen}s`);
  ok(!errors.length, 'no JS errors' + (errors.length ? ': ' + errors.join('; ') : ''));
  ok(!heap0 || heap1 < heap0 * 3 + 20e6, `JS heap ${(heap0 / 1e6).toFixed(1)} MB → ${(heap1 / 1e6).toFixed(1)} MB (no runaway growth)`);
  console.log('TV log (offline events):\n' + (await tv.evaluate(() => window.__offlineLog.join('\n') || '(none)')));
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
