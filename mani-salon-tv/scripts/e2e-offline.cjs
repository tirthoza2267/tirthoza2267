// Offline pack test with a SIMULATED Samsung TV.
//
// The real TV APIs (tizen.download, tizen.filesystem, tizen.systeminfo) are replaced by a mock
// that saves downloads into a real folder (the "TV disk", served on its own port so file URIs
// survive a page reload like a TV restart). Then: fill the pack, check playback uses stored
// copies, cut the internet and restart the app, check it plays from the pack, restore the
// internet, check it rejoins the remote, turn the pack off, check the files are deleted.
//
//   node scripts/e2e-offline.cjs http://127.0.0.1:8787 test-pass-123
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const [BASE, PASSWORD] = process.argv.slice(2);
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const APP_PORT = 8795, DISK_PORT = 8796;
const dataUrl = (tv) => tv.evaluate(() => document.getElementById('music').getAttribute('data-url') || '');
// Samsung-only keys (Play/Pause etc.) can't be typed, so dispatch them with the TV's key codes.
const tvKey = (tv, code) => tv.evaluate((c) => { const e = new KeyboardEvent('keydown', { bubbles: true }); Object.defineProperty(e, 'keyCode', { get: () => c }); document.dispatchEvent(e); }, code);
async function waitChange(tv, before, ms = 15000) {
  return tv.waitForFunction((b) => { const a = document.getElementById('music'); return (a.getAttribute('data-url') || '') !== b && !a.paused; }, before, { timeout: ms }).then(() => true, () => false);
}

function serveDir(dir, port) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4' };
  return http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(f).size;
    const type = types[path.extname(f)] || 'application/octet-stream';
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] ? Number(m[1]) : 0, end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' });
      return fs.createReadStream(f, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
    fs.createReadStream(f).pipe(res);
  }).listen(port, '127.0.0.1');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mani-offline-'));
  const appDir = path.join(tmp, 'app'), disk = path.join(tmp, 'disk');
  fs.mkdirSync(appDir); fs.mkdirSync(path.join(disk, 'wgt-private'), { recursive: true }); fs.mkdirSync(path.join(disk, 'downloads'));
  const wgt = path.join(tmp, 'app.wgt');
  execFileSync('node', [path.join(__dirname, 'build-tizen.mjs'), '--server', BASE, '--out', wgt], { stdio: 'ignore' });
  execFileSync('python3', ['-m', 'zipfile', '-e', wgt, appDir]);
  const s1 = serveDir(appDir, APP_PORT), s2 = serveDir(disk, DISK_PORT);

  const api = async (p, body) => {
    const login = await (await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).json();
    const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + login.token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  // three more songs so the song list and "next" have variety
  {
    const login = await (await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).json();
    const mp3 = fs.readFileSync(path.join(__dirname, '..', 'public', 'samples', 'track1.mp3'));
    for (const name of ['Remote Artist - Alpha.mp3', 'Remote Artist - Bravo.mp3', 'Remote Artist - Charlie.mp3']) {
      const b = Buffer.from(mp3); b[b.length - 1] = name.length;
      await fetch(`${BASE}/api/upload?kind=music&name=${encodeURIComponent(name)}`, { method: 'PUT', headers: { authorization: 'Bearer ' + login.token }, body: b });
    }
  }
  await api('/api/control', { action: 'offlineHours', value: 1 });
  await api('/api/control', { action: 'play' });

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // ---- the TV's disk, driven from Node
  await ctx.exposeFunction('__tvDiskSave', async (url, vpath) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    fs.writeFileSync(path.join(disk, vpath), Buffer.from(await r.arrayBuffer()));
    return true;
  });
  await ctx.exposeFunction('__tvDiskExists', async (vpath) => fs.existsSync(path.join(disk, vpath)));
  await ctx.exposeFunction('__tvDiskDelete', async (vpath) => { try { fs.unlinkSync(path.join(disk, vpath)); } catch (e) {} return true; });
  // ---- mock of the Tizen 3.0 web APIs the offline pack uses
  await ctx.addInitScript((diskPort) => {
    let nextId = 1;
    window.tizen = {
      DownloadRequest: function (url, destination, fileName) { this.url = url; this.destination = destination; this.fileName = fileName; },
      download: {
        start(req, l) {
          const id = nextId++;
          setTimeout(() => {
            window.__tvDiskSave(req.url, req.destination + '/' + req.fileName)
              .then(() => { l.onprogress && l.onprogress(id, 1, 1); l.oncompleted(id, '/opt/usr/home/owner/apps_rw/ManiSalon1/' + req.destination + '/' + req.fileName); })
              .catch((e) => l.onfailed(id, { name: 'NetworkError', message: String(e) }));
          }, 50);
          return id;
        },
        cancel() {},
      },
      filesystem: {
        resolve(p, ok, err) {
          if (p === 'wgt-private' || p === 'downloads') return setTimeout(() => ok({ deleteFile(fp, ok2) { window.__tvDiskDelete(fp).then(() => ok2 && ok2()); } }), 0);
          window.__tvDiskExists(p).then((e) => (e ? ok({ toURI: () => 'http://127.0.0.1:' + diskPort + '/' + p }) : err && err({ message: 'NotFoundError' })));
        },
      },
      systeminfo: { getPropertyValue(name, ok) { setTimeout(() => ok({ units: [{ type: 'INTERNAL', capacity: 8e9, availableCapacity: 2.5e9 }] }), 0); } },
      tvinputdevice: { registerKey() {} },
    };
  }, DISK_PORT);

  let tv = await ctx.newPage();
  const errors = [];
  tv.on('pageerror', (e) => errors.push(e.message));
  await tv.goto(`http://127.0.0.1:${APP_PORT}/index.html?debug=1`);
  await tv.waitForFunction(() => !document.getElementById('music').paused && document.getElementById('music').currentTime > 0.3, null, { timeout: 30000 });
  ok(true, 'app (simulated Samsung) started online');

  // 1. the pack fills
  const plan = await (await fetch(BASE + '/api/tv/offline-plan')).json();
  ok(plan.items.length >= 3, `offline plan: ${plan.items.length} files (${plan.items.map((i) => i.kind).join(', ')})`);
  await tv.waitForFunction((n) => { try { const ix = JSON.parse(localStorage.getItem('maniOfflineIndex')); return Object.keys(ix.index).length >= n && ix.version; } catch (e) { return false; } }, plan.items.length, { timeout: 90000 });
  const onDisk = fs.readdirSync(path.join(disk, 'wgt-private'));
  ok(onDisk.length === plan.items.length, `${onDisk.length} files stored in the TV's private app storage: ${onDisk.join(', ')}`);

  // 2. playback switches to stored copies (promo at its next loop, songs at the next song)
  await tv.evaluate(() => { const a = document.getElementById('music'); a.currentTime = Math.max(0, a.duration - 1); });
  await tv.waitForFunction((p) => document.getElementById('music').currentSrc.indexOf(':' + p + '/') > 0, DISK_PORT, { timeout: 30000 });
  ok(true, 'next song plays from the TV\'s storage');
  await tv.waitForFunction((p) => document.getElementById('promo').currentSrc.indexOf(':' + p + '/') > 0, DISK_PORT, { timeout: 60000 });
  ok(true, 'promo switched to the stored copy at a loop point');

  // ---- TV remote buttons, ONLINE (go through the server, like the phone)
  await tv.bringToFront();
  let before = await dataUrl(tv);
  await tv.keyboard.press('ArrowRight');
  ok(await waitChange(tv, before), 'ONLINE: Right button → next song');
  let srv = (await (await fetch(BASE + '/api/tv/state')).json()).current;
  ok((await dataUrl(tv)).endsWith(srv.url), 'ONLINE: the server (and so the phone) shows the same song: ' + srv.title);
  before = await dataUrl(tv);
  await tv.keyboard.press('ArrowLeft');
  ok(await waitChange(tv, before), 'ONLINE: Left button → previous song');
  await tvKey(tv, 10252);
  await tv.waitForFunction(() => document.getElementById('music').paused, null, { timeout: 10000 });
  ok(!(await (await fetch(BASE + '/api/tv/state')).json()).playing, 'ONLINE: Play/Pause button pauses (server says paused too)');
  await tvKey(tv, 10252);
  await tv.waitForFunction(() => !document.getElementById('music').paused, null, { timeout: 10000 });
  ok(true, 'ONLINE: Play/Pause button resumes');
  await tv.keyboard.press('ArrowDown');
  await tv.waitForFunction(() => document.querySelectorAll('#sl-rows .sl-row').length >= 3, null, { timeout: 10000 });
  ok(true, 'ONLINE: Down button opens the song list: ' + (await tv.textContent('#sl-source')));
  await tv.screenshot({ path: path.join(os.tmpdir(), 'mani-songlist.png') });
  await tv.keyboard.press('ArrowDown');
  await tv.keyboard.press('ArrowDown');
  const pickTitle = await tv.textContent('#sl-rows .sl-row.focus .sl-t');
  before = await dataUrl(tv);
  await tv.keyboard.press('Enter');
  await waitChange(tv, before);
  srv = (await (await fetch(BASE + '/api/tv/state')).json()).current;
  ok(srv.title === pickTitle && (await dataUrl(tv)).endsWith(srv.url), `ONLINE: picked "${pickTitle}" from the list → playing, server agrees`);
  ok(await tv.evaluate(() => document.getElementById('songlist').style.display === 'none'), 'ONLINE: list closes after picking');
  // the pack updates for the newly picked/added songs before going offline
  await tv.waitForFunction(() => { try { return Object.keys(JSON.parse(localStorage.getItem('maniOfflineIndex')).index).length >= 7; } catch (e) { return false; } }, null, { timeout: 90000 });

  // phone remote card
  await new Promise((r) => setTimeout(r, 1000));
  await tv.evaluate(() => { /* heartbeat now */ });
  const st = await api('/api/remote/status');
  ok(true, 'state: offlineHours=' + st.state.offlineHours);

  // 3. internet down + app restarted
  await ctx.route(BASE + '/**', (r) => r.abort('internetdisconnected'));
  await tv.close();
  tv = await ctx.newPage();
  tv.on('pageerror', (e) => errors.push(e.message));
  const t0 = Date.now();
  await tv.goto(`http://127.0.0.1:${APP_PORT}/index.html?debug=1`);
  await tv.waitForFunction((p) => !document.getElementById('music').paused && document.getElementById('music').currentTime > 0.3 && document.getElementById('music').currentSrc.indexOf(':' + p + '/') > 0, DISK_PORT, { timeout: 60000 });
  ok(true, `NO INTERNET: app restarted and music plays from the pack after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await tv.waitForFunction((p) => document.getElementById('promo').currentSrc.indexOf(':' + p + '/') > 0 && document.getElementById('promo').currentTime > 1, DISK_PORT, { timeout: 30000 });
  ok(true, 'NO INTERNET: promo loops from the pack');
  const splashGone = await tv.waitForFunction(() => document.getElementById('splash').style.display === 'none', null, { timeout: 8000 }).then(() => true, () => false);
  ok(splashGone, 'NO INTERNET: splash gone (no "Connecting…" screen)');
  let changes = 0;
  for (let i = 0; i < 3; i++) {
    const before = await tv.evaluate(() => document.getElementById('music').getAttribute('data-url'));
    await tv.waitForFunction(() => { const a = document.getElementById('music'); return isFinite(a.duration) && a.duration > 0 && a.currentTime > 0.2; }, null, { timeout: 20000 });
    await tv.evaluate(() => { const a = document.getElementById('music'); a.currentTime = Math.max(0, a.duration - 0.5); });
    await tv.waitForFunction((b) => document.getElementById('music').getAttribute('data-url') !== b && !document.getElementById('music').paused, before, { timeout: 20000 }).then(() => changes++).catch(() => {});
  }
  ok(changes === 3, `NO INTERNET: ${changes} song changes from the pack`);

  // ---- TV remote buttons, NO INTERNET (work on the offline pack)
  const offA = await dataUrl(tv);
  await tv.keyboard.press('ArrowRight');
  ok(await waitChange(tv, offA), 'NO INTERNET: Right button → next song from the pack');
  const offB = await dataUrl(tv);
  await tv.keyboard.press('ArrowLeft');
  await waitChange(tv, offB);
  ok((await dataUrl(tv)) === offA, 'NO INTERNET: Left button → back to the previous song');
  await tvKey(tv, 10252);
  await tv.waitForFunction(() => document.getElementById('music').paused, null, { timeout: 5000 });
  await tvKey(tv, 10252);
  await tv.waitForFunction(() => !document.getElementById('music').paused, null, { timeout: 5000 });
  ok(true, 'NO INTERNET: Play/Pause button pauses and resumes');
  await tv.keyboard.press('ArrowDown');
  await tv.waitForFunction(() => document.querySelectorAll('#sl-rows .sl-row').length >= 3, null, { timeout: 5000 });
  const src = await tv.textContent('#sl-source');
  ok(/Offline pack/.test(src), 'NO INTERNET: song list shows the stored songs: ' + src);
  await tv.keyboard.press('ArrowDown');
  const offPick = await tv.textContent('#sl-rows .sl-row.focus .sl-t');
  const offBefore = await dataUrl(tv);
  await tv.keyboard.press('Enter');
  await waitChange(tv, offBefore);
  const nowTag = await tv.textContent('#np-title');
  ok(nowTag === offPick, `NO INTERNET: picked "${offPick}" from the list → playing ("${nowTag}" on screen)`);
  await tv.screenshot({ path: path.join(os.tmpdir(), 'mani-offline-tv.png') });

  // 4. internet back -> rejoins the phone remote
  await ctx.unroute(BASE + '/**');
  await tv.waitForFunction(() => /rejoining/.test(document.getElementById('debug').textContent), null, { timeout: 60000 })
    .catch(async (e) => { console.log('DEBUG TV log:\n' + (await tv.evaluate(() => document.getElementById('debug').textContent))); throw e; });
  ok(true, 'internet back: TV reconnected');
  await tv.waitForFunction(() => { const a = document.getElementById('music'); return isFinite(a.duration) && a.duration > 0; }, null, { timeout: 20000 });
  await tv.evaluate(() => { const a = document.getElementById('music'); a.currentTime = Math.max(0, a.duration - 0.5); });
  await new Promise((r) => setTimeout(r, 4000));
  const server = (await (await fetch(BASE + '/api/tv/state')).json()).current;
  const tvUrl = await tv.evaluate(() => document.getElementById('music').getAttribute('data-url'));
  ok(tvUrl.endsWith(server.url), `after the next song the TV follows the server again (${server.title})`);
  await api('/api/control', { action: 'next' });
  await tv.waitForFunction((u) => document.getElementById('music').getAttribute('data-url') !== u, tvUrl, { timeout: 15000 });
  ok(true, 'phone "next" works again after reconnecting');

  // 5. pack off -> files deleted
  await api('/api/control', { action: 'offlineHours', value: 0 });
  await tv.waitForFunction(() => { try { return Object.keys(JSON.parse(localStorage.getItem('maniOfflineIndex')).index).length === 0; } catch (e) { return false; } }, null, { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 1500));
  ok(fs.readdirSync(path.join(disk, 'wgt-private')).length === 0, 'offline pack turned off: files deleted from the TV');
  await api('/api/control', { action: 'offlineHours', value: 2 });

  ok(!errors.length, 'no JS errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  s1.close(); s2.close();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
