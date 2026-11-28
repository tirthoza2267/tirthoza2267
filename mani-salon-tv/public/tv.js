/*
 * Mani Salon TV — TV player.
 *
 * Runs in the built-in web browser of a 2017 Samsung UN40MU6290 (Tizen 3.0, Chromium 47 engine),
 * so this file is deliberately plain ES5: no let/const, arrow functions, classes, template strings,
 * fetch, NodeList.forEach, Array.find or Object.assign. Checked by `npm run check:es5`.
 *
 * Two independent layers:
 *   1. Promo layer  — a muted <video loop> whose src is only ever set when the promo itself
 *      changes. Song changes never touch it, so the promotional video is never interrupted.
 *   2. Music layer  — a single <audio> element that plays whatever the server says is current.
 *
 * The TV polls the Worker every few seconds (no WebSockets: cheaper, and nothing to keep alive
 * on an old TV). Patterns adapted from ScreenTinker's Tizen player (MIT, see THIRD_PARTY_NOTICES.md):
 * muted+playsinline video with an 'ended' fallback when `loop` is ignored, a separate audio element
 * that is left alone when unchanged, and the Samsung screensaver-off call.
 */
(function () {
  'use strict';

  // The installed Tizen app may load this file twice (server copy, then bundled fallback).
  if (window.__maniSalonStarted) return;
  window.__maniSalonStarted = true;

  // Installed app: config.js sets MANI_CONFIG.server. Browser: same-origin, so BASE is ''.
  var CFG = window.MANI_CONFIG || {};
  var BASE = String(CFG.server || '').replace(/\/+$/, '');
  var IS_APP = !!window.tizen || location.protocol === 'file:' || location.protocol === 'app:';

  var POLL_MS = 3000;
  var HEARTBEAT_MS = 30000;
  var WATCHDOG_MS = 5000;
  var DEBUG = /[?&]debug=1/.test(location.search);

  var video = document.getElementById('promo');
  var poster = document.getElementById('poster');
  var audio = document.getElementById('music');
  var npBox = document.getElementById('np');
  var npTitle = document.getElementById('np-title');
  var npArtist = document.getElementById('np-artist');
  var startBox = document.getElementById('start');
  var debugBox = document.getElementById('debug');

  var bootAt = Date.now();
  var state = null;          // last state from the server
  var loadedN = 0;           // play number of the track (or live stream) loaded in <audio>
  var liveN = 0;             // play number of the live stream in <audio> (0 = playing the playlist)
  var liveStartedAt = 0;
  var cmdSeq = null;         // last one-shot command seen
  var videoUrl = '';         // promo currently in <video>
  var videoFailedAt = 0;     // when the promo last failed to play (falls back to the image)
  var needsStart = false;    // browser blocked autoplay with sound: waiting for OK button
  var autoplayWorked = false;
  var reportingEnd = false;
  var trackErrors = 0;       // consecutive track failures (offline / bad files)
  var pollFailures = 0;
  var errors = [];
  var lastVideoTime = -1, videoStuck = 0;
  var lastAudioTime = -1, audioStuck = 0;
  var intendedVideoPause = false;

  // ---- weak-connection helpers (all in memory; nothing is written to the TV)
  var SONG_PRELOAD_MAX = 40 * 1048576;   // preload the next song if it is up to 40 MB
  var PROMO_MEMORY_MAX = 100 * 1048576;  // keep the promo in memory if it is up to 100 MB
  var nextMem = { url: '', blobUrl: '', loading: '' }; // next song, fully downloaded
  var playingBlob = '';                  // blob URL the <audio> is playing (revoked when replaced)
  var localAhead = null;                 // { fromN, url } song played without the server (offline)
  var pendingEndN = 0, pendingEndTimer = null;
  var promoMem = { url: '', blobUrl: '', loading: '', req: null }; // promo kept in memory
  var videoSrcNow = '';                  // what the <video> element actually plays (URL or blob:)
  var bothPlayingSec = 0;    // seconds the promo video and music have played at the same time
  var platform = detectPlatform();
  var msgBox = document.getElementById('msg');

  function abs(url) { return url && url.charAt(0) === '/' ? BASE + url : url; }

  function detectPlatform() {
    var p = { mode: IS_APP ? 'tizen-app' : 'browser', tizen: '', model: '', firmware: '' };
    try { p.tizen = window.tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version'); } catch (e) {}
    try { p.model = window.webapis.productinfo.getRealModel(); } catch (e) {}
    try { p.firmware = window.webapis.productinfo.getFirmware(); } catch (e) {}
    return p;
  }

  // ---- splash: shown until the promo (or still image) is actually on screen
  var splash = document.getElementById('splash');
  var splashStatus = document.getElementById('splash-status');
  var splashGone = false;
  function hideSplash(why) {
    if (splashGone || !splash) return;
    splashGone = true;
    splash.className = 'splash hide';
    setTimeout(function () { splash.style.display = 'none'; }, 1300);
    log('splash hidden: ' + why);
  }
  function splashText(t) { if (splashStatus && !splashGone) splashStatus.textContent = t || ''; }

  function showMsg(text) {
    if (!msgBox) return;
    msgBox.textContent = text || '';
    msgBox.style.display = text ? '' : 'none';
  }

  // ------------------------------------------------------------------ utilities

  function log(msg) {
    var line = new Date().toTimeString().slice(0, 8) + ' ' + msg;
    errors.push(line);
    if (errors.length > 20) errors.shift();
    if (DEBUG || debugBox.style.display !== 'none') renderDebug();
  }

  function renderDebug() {
    debugBox.style.display = 'block';
    var s = state || {};
    debugBox.textContent =
      'Mani Salon TV  (press UP to hide)\n' +
      'UA: ' + navigator.userAgent + '\n' +
      'state rev: ' + s.rev + '  playing: ' + s.playing + '  vol: ' + s.volume + '\n' +
      'track n=' + loadedN + ' ' + (s.current ? s.current.title : '-') + '\n' +
      'audio: paused=' + audio.paused + ' t=' + Math.round(audio.currentTime) + '/' + Math.round(audio.duration || 0) +
      ' readyState=' + audio.readyState + '\n' +
      'video: ' + videoUrl + ' paused=' + video.paused + ' t=' + Math.round(video.currentTime) +
      ' failed=' + (videoFailedAt ? 'yes' : 'no') + '\n' +
      'needsStart=' + needsStart + ' pollFailures=' + pollFailures + '\n\n' +
      errors.slice(-12).join('\n');
  }

  function xhr(method, url, body, cb) {
    var req = new XMLHttpRequest();
    req.open(method, BASE + url, true);
    req.timeout = 10000;
    // text/plain keeps this a "simple" CORS request (no preflight) when running as an installed app.
    if (body) req.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    req.onreadystatechange = function () {
      if (req.readyState !== 4) return;
      var data = null;
      try { data = JSON.parse(req.responseText); } catch (e) {}
      if (req.status >= 200 && req.status < 300 && data) cb(null, data);
      else cb(new Error('HTTP ' + req.status), data);
    };
    req.ontimeout = function () { /* onreadystatechange fires with status 0 */ };
    req.send(body ? JSON.stringify(body) : null);
  }

  // play() returns a Promise on newer engines and undefined on Chromium 47.
  function safePlay(el, onBlocked) {
    var p;
    try { p = el.play(); } catch (e) { if (onBlocked) onBlocked(e); return; }
    if (p && typeof p.then === 'function') {
      p.then(null, function (e) {
        if (e && e.name === 'NotAllowedError' && onBlocked) onBlocked(e);
        else if (e && e.name !== 'AbortError') log('play() failed: ' + e.name);
      });
    }
  }

  // ------------------------------------------------------------------ start / autoplay

  function showStart() {
    if (needsStart) return;
    needsStart = true;
    hideSplash('needs OK');
    startBox.style.display = '';
    log('autoplay with sound blocked: waiting for OK');
  }

  function userStart() {
    needsStart = false;
    startBox.style.display = 'none';
    var de = document.documentElement;
    try {
      var rfs = de.requestFullscreen || de.webkitRequestFullscreen || de.webkitRequestFullScreen;
      if (rfs && !(document.fullscreenElement || document.webkitFullscreenElement)) rfs.call(de);
    } catch (e) {}
    if (displayMode() === 'video') safePlay(video);
    if (state && state.playing) safePlay(audio);
  }

  document.addEventListener('click', userStart);

  // ------------------------------------------------------------------ promo layer

  function displayMode() {
    if (!state) return 'video';
    if (state.display === 'image' || !state.video) return 'image';
    if (videoFailedAt && Date.now() - videoFailedAt < 120000) return 'image'; // retry video every 2 min
    return 'video';
  }

  function applyPromo() {
    var mode = displayMode();
    if (mode === 'video') {
      var want = abs(state.video.url);
      if (want !== videoUrl) {
        videoUrl = want;
        lastVideoTime = -1; videoStuck = 0;
        var stored = offLocal(state.video.url);
        videoSrcNow = stored || want;
        video.setAttribute('data-url', want);
        video.src = videoSrcNow;   // the promo src changes only here and at a loop point (memory/stored copy)
        safePlay(video);
        if (!stored) loadPromoIntoMemory(want, state.video.size || 0);
      } else if (video.paused) {
        safePlay(video);
      }
      video.style.display = '';
      poster.style.display = 'none';
    } else {
      if (state.image && poster.getAttribute('src') !== abs(state.image.url)) poster.src = abs(state.image.url);
      poster.style.display = state.image ? '' : 'none';
      video.style.display = 'none';
      if (videoUrl) {
        // Release the hardware video decoder while showing the image.
        intendedVideoPause = true;
        try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) {}
        intendedVideoPause = false;
        videoUrl = '';
        videoSrcNow = '';
        dropPromoMemory();
      }
    }
  }

  // Weak connections: download the promo once into memory (if small enough) and switch the
  // <video> to that copy at the next loop point, so looping needs no network and no data.
  function dropPromoMemory() {
    if (promoMem.req) { try { promoMem.req.abort(); } catch (e) {} }
    if (promoMem.blobUrl && promoMem.blobUrl !== videoSrcNow && promoMem.blobUrl.indexOf('blob:') === 0) { try { URL.revokeObjectURL(promoMem.blobUrl); } catch (e) {} }
    promoMem = { url: '', blobUrl: '', loading: '', req: null };
  }

  function loadPromoIntoMemory(url, knownSize) {
    if (promoMem.url === url || promoMem.loading === url) return;
    if (offLocal(url)) return; // stored on the TV already
    if (knownSize > PROMO_MEMORY_MAX) {
      log('promo is ' + Math.round(knownSize / 1048576) + ' MB: streaming it (memory copy only up to ' + PROMO_MEMORY_MAX / 1048576 + ' MB)');
      dropPromoMemory();
      return;
    }
    var old = promoMem.blobUrl;
    dropPromoMemory();
    if (old && old === videoSrcNow) { /* still on screen until the new promo takes over */ }
    if (!window.Blob || !window.URL || !URL.createObjectURL) return;
    var req = new XMLHttpRequest();
    promoMem.loading = url;
    promoMem.req = req;
    req.open('GET', url, true);
    req.responseType = 'blob';
    req.onprogress = function (ev) {
      // Abort as soon as it is clearly too big, whether or not the size was announced.
      if ((ev.lengthComputable && ev.total > PROMO_MEMORY_MAX) || ev.loaded > PROMO_MEMORY_MAX) {
        log('promo is ' + Math.round(ev.total / 1048576) + ' MB: streaming it (memory copy only up to ' + PROMO_MEMORY_MAX / 1048576 + ' MB)');
        try { req.abort(); } catch (e) {}
      }
    };
    req.onload = function () {
      promoMem.req = null;
      promoMem.loading = '';
      if (req.status !== 200 || !req.response || videoUrl !== url) return;
      promoMem.url = url;
      promoMem.blobUrl = URL.createObjectURL(req.response);
      log('promo kept in memory (' + Math.round(req.response.size / 1048576) + ' MB): loops need no network');
    };
    req.onerror = req.onabort = function () { promoMem.req = null; promoMem.loading = ''; };
    req.send();
  }

  // At the moment the promo wraps to the start, switch to the memory copy (seamless enough that
  // it looks like the normal loop point).
  var lastPromoT = 0;
  video.addEventListener('timeupdate', function () {
    var t = video.currentTime;
    var wrapped = t < 0.6 && lastPromoT > 1.5;
    lastPromoT = t;
    if (wrapped && promoMem.blobUrl && promoMem.url === videoUrl && videoSrcNow !== promoMem.blobUrl) {
      intendedVideoPause = true;
      videoSrcNow = promoMem.blobUrl;
      video.src = promoMem.blobUrl;
      safePlay(video);
      intendedVideoPause = false;
      lastPromoT = 0;
    }
  });

  // Some TV engines ignore `loop`; restart manually so the promo loops indefinitely.
  video.addEventListener('ended', function () {
    try { video.currentTime = 0; } catch (e) {}
    safePlay(video);
  });
  video.addEventListener('error', function () {
    if (!videoUrl) return;
    log('promo video error code ' + (video.error ? video.error.code : '?') + ' -> showing image');
    videoFailedAt = Date.now();
    videoUrl = '';
    if (state) applyPromo();
  });
  // If the TV pauses the promo by itself (e.g. while the music element switches tracks), resume it.
  video.addEventListener('pause', function () {
    if (intendedVideoPause || !videoUrl) return;
    setTimeout(function () { if (videoUrl && video.paused) safePlay(video); }, 300);
  });
  video.addEventListener('playing', function () { videoFailedAt = 0; hideSplash('promo playing'); });
  poster.addEventListener('load', function () { if (poster.style.display !== 'none') hideSplash('still image shown'); });

  // ------------------------------------------------------------------ music layer

  // External audio (internet radio / direct stream). Same single <audio> element: the playlist
  // pauses by definition, and when the stream stops or fails the playlist resumes.
  function loadLive(live) {
    liveN = live.n;
    loadedN = 0;
    liveStartedAt = Date.now();
    lastAudioTime = -1; audioStuck = 0;
    audio.setAttribute('data-url', live.url);
    audio.src = live.url;
    if (state && typeof state.volume === 'number') audio.volume = state.volume;
    safePlay(audio, showStart);
    updateNowPlaying();
    log('live stream n=' + live.n + ' ' + live.title);
  }

  function liveFailed(reason) {
    if (!liveN) return;
    var n = liveN;
    liveN = 0;
    log('live stream failed: ' + reason);
    xhr('POST', '/api/tv/live-failed', { n: n, reason: reason }, function (err, data) { if (!err) apply(data); });
  }

  // Download the next song into memory while this one plays, so the change to it needs no network.
  function preloadNext(next) {
    if (!next || !window.Blob || !URL.createObjectURL) return;
    var url = abs(next.url);
    if (offLocal(next.url)) return; // already stored on the TV
    if (nextMem.url === url || nextMem.loading === url) return;
    if (next.size && next.size > SONG_PRELOAD_MAX) return;
    if (nextMem.blobUrl) { try { URL.revokeObjectURL(nextMem.blobUrl); } catch (e) {} }
    nextMem = { url: '', blobUrl: '', loading: url };
    var req = new XMLHttpRequest();
    req.open('GET', url, true);
    req.responseType = 'blob';
    req.onprogress = function (ev) { if (ev.loaded > SONG_PRELOAD_MAX) { try { req.abort(); } catch (e) {} } };
    req.onload = function () {
      if (nextMem.loading !== url) return;
      nextMem.loading = '';
      if (req.status === 200 && req.response) { nextMem.url = url; nextMem.blobUrl = URL.createObjectURL(req.response); }
    };
    req.onerror = function () { if (nextMem.loading === url) nextMem.loading = ''; };
    req.send();
  }

  // Use the in-memory copy of a song if we have it; free the copy of the previous song.
  function srcFor(url) {
    var u = abs(url);
    var src = offLocal(url) || u;   // stored on the TV (offline pack) -> no download at all
    if (src === u && nextMem.url === u && nextMem.blobUrl) {
      src = nextMem.blobUrl;
      nextMem = { url: '', blobUrl: '', loading: '' };
    }
    if (playingBlob && playingBlob !== src) { try { URL.revokeObjectURL(playingBlob); } catch (e) {} }
    playingBlob = src.indexOf('blob:') === 0 ? src : '';
    return src;
  }

  // ================================================================== offline pack
  //
  // Keeps the promo, the still image and a few hours of songs in the TV's own storage, so the app
  // can start and play with no internet at all. Tizen 3.0 (2017) has no synchronous file API
  // (that arrived in Tizen 5.0), so files are fetched by the TV's native download service
  // (tizen.download), written straight to storage without passing through JavaScript memory, and
  // played back through a file:// URI (tizen.filesystem File.toURI). Only in the installed app.
  //
  // Everything is guarded: if this TV refuses any step, the pack reports why on the phone's
  // compatibility card and the app simply keeps streaming as before.
  var OFF_INDEX_KEY = 'maniOfflineIndex';
  var OFF_LAST_KEY = 'maniLastSettings';
  var OFF_RESERVE = 400 * 1048576;   // always leave this much free on the TV
  var OFF = {
    supported: false, method: '', dest: '', index: {}, version: '', planned: 0, plannedBytes: 0,
    busy: '', error: '', freeBytes: 0, syncedAt: 0, standalone: false, running: false, nextTry: 0
  };

  function offInit() {
    try {
      OFF.supported = !!(IS_APP && window.tizen && tizen.download && typeof tizen.download.start === 'function' &&
        window.tizen.DownloadRequest && tizen.filesystem && typeof tizen.filesystem.resolve === 'function');
    } catch (e) { OFF.supported = false; }
    try {
      var saved = JSON.parse(localStorage.getItem(OFF_INDEX_KEY) || '{}');
      OFF.index = saved.index || {};
      OFF.version = saved.version || '';
      OFF.dest = saved.dest || '';
      OFF.syncedAt = saved.syncedAt || 0;
    } catch (e) { OFF.index = {}; }
    OFF.method = OFF.supported ? 'tizen.download' : (IS_APP ? 'not available on this TV' : 'browser (no offline pack)');
  }
  function offSave() {
    try { localStorage.setItem(OFF_INDEX_KEY, JSON.stringify({ index: OFF.index, version: OFF.version, dest: OFF.dest, syncedAt: OFF.syncedAt })); } catch (e) {}
  }

  // file:// URI of a stored copy of this media URL, if we have one.
  function offLocal(url) {
    var u = abs(url);
    for (var id in OFF.index) {
      if (OFF.index.hasOwnProperty(id)) {
        var e = OFF.index[id];
        if (e.uri && abs(e.url) === u) return e.uri;
      }
    }
    return '';
  }
  function offSongs() {
    var out = [];
    for (var id in OFF.index) {
      if (OFF.index.hasOwnProperty(id) && OFF.index[id].uri && OFF.index[id].kind === 'music') out.push(OFF.index[id]);
    }
    return out;
  }
  function offEntry(kind) {
    for (var id in OFF.index) {
      if (OFF.index.hasOwnProperty(id) && OFF.index[id].uri && OFF.index[id].kind === kind) return OFF.index[id];
    }
    return null;
  }
  function offStats() {
    var n = 0, bytes = 0, songs = 0, promo = false;
    for (var id in OFF.index) {
      if (OFF.index.hasOwnProperty(id) && OFF.index[id].uri) {
        n++; bytes += OFF.index[id].size || 0;
        if (OFF.index[id].kind === 'music') songs++;
        if (OFF.index[id].kind === 'video') promo = true;
      }
    }
    return { stored: n, bytes: bytes, songs: songs, promo: promo };
  }

  function fileNameFor(item) {
    var ext = (/\.([a-z0-9]{2,4})(\?|$)/i.exec(item.url) || [0, 'bin'])[1].toLowerCase();
    var h = 5381, str = item.url;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return 'mani-' + h.toString(36) + '.' + ext;
  }

  function offDelete(entry) {
    if (!entry || !entry.vpath) return;
    var dir = entry.vpath.split('/')[0];
    try {
      tizen.filesystem.resolve(dir, function (d) {
        try { d.deleteFile(entry.vpath, function () {}, function () {}); } catch (e) {}
      }, function () {}, 'rw');
    } catch (e) {}
  }

  function offFreeSpace(cb) {
    try {
      tizen.systeminfo.getPropertyValue('STORAGE', function (st) {
        var free = 0;
        for (var i = 0; st && st.units && i < st.units.length; i++) {
          if (st.units[i].type === 'INTERNAL') free = Math.max(free, st.units[i].availableCapacity || 0);
        }
        cb(free);
      }, function () { cb(0); });
    } catch (e) { cb(0); }
  }

  // Download one file with the TV's native downloader. Tries the app's private folder first, then
  // the TV's Downloads folder, and remembers whichever works.
  function offDownload(item, done) {
    var dests = OFF.dest ? [OFF.dest] : ['wgt-private', 'downloads'];
    var name = fileNameFor(item);
    var attempt = function (k) {
      if (k >= dests.length) { done('download failed in ' + dests.join(' and ')); return; }
      var dest = dests[k];
      var finished = false, lastProgress = Date.now(), dlId = null, watch = null;
      var finish = function (err, vpath) {
        if (finished) return;
        finished = true;
        clearInterval(watch);
        if (err) { attempt(k + 1); return; }
        try {
          tizen.filesystem.resolve(vpath, function (file) {
            var uri = '';
            try { uri = file.toURI(); } catch (e) {}
            if (!uri) { done('stored but no file URI for ' + vpath); return; }
            OFF.dest = dest;
            done(null, { vpath: vpath, uri: uri });
          }, function (e) { done('stored but cannot open ' + vpath + ': ' + (e && e.message)); }, 'r');
        } catch (e) { done('resolve failed: ' + e.message); }
      };
      try {
        var req = new tizen.DownloadRequest(abs(item.url), dest, name);
        dlId = tizen.download.start(req, {
          onprogress: function () { lastProgress = Date.now(); },
          onpaused: function () {},
          oncanceled: function () { finish('canceled'); },
          oncompleted: function (id, fullPath) {
            // Use our own virtual path (the returned path may be a real filesystem path); if the
            // TV renamed the file, keep its name.
            var base = String(fullPath || name).split('/').pop() || name;
            finish(null, dest + '/' + base);
          },
          onfailed: function (id, error) { log('offline pack: ' + dest + ' failed: ' + (error && (error.name + ' ' + error.message))); finish('failed'); }
        });
      } catch (e) {
        log('offline pack: cannot start download to ' + dest + ': ' + e.message);
        finish('start failed');
        return;
      }
      // Give up on a download that makes no progress for 5 minutes; the next sync resumes.
      watch = setInterval(function () {
        if (Date.now() - lastProgress > 300000) {
          try { tizen.download.cancel(dlId); } catch (e) {}
          finish('stalled');
        }
      }, 30000);
    };
    attempt(0);
  }

  function offSync() {
    if (!OFF.supported || OFF.running) return;
    OFF.running = true;
    OFF.busy = 'checking';
    xhr('GET', '/api/tv/offline-plan?r=' + Date.now(), null, function (err, plan) {
      if (err || !plan || !plan.items) { OFF.running = false; OFF.busy = ''; OFF.nextTry = Date.now() + 600000; return; }
      offFreeSpace(function (free) {
        OFF.freeBytes = free;
        // Keep what the plan still wants; delete everything else.
        var want = {}, i;
        for (i = 0; i < plan.items.length; i++) want[plan.items[i].id] = plan.items[i];
        for (var id in OFF.index) {
          if (OFF.index.hasOwnProperty(id) && (!want[id] || abs(want[id].url) !== abs(OFF.index[id].url))) {
            offDelete(OFF.index[id]);
            delete OFF.index[id];
          }
        }
        offSave();
        // Fit the plan into the free space (promo and image come first in the plan).
        var budget = free ? Math.max(0, free - OFF_RESERVE) : Infinity;
        var todo = [], planned = 0, plannedBytes = 0;
        for (i = 0; i < plan.items.length; i++) {
          var it = plan.items[i];
          if (OFF.index[it.id] && OFF.index[it.id].uri) { planned++; plannedBytes += it.size || 0; continue; }
          if ((it.size || 0) > budget) continue;
          budget -= it.size || 0;
          todo.push(it);
          planned++; plannedBytes += it.size || 0;
        }
        OFF.planned = planned;
        OFF.plannedBytes = plannedBytes;
        OFF.error = planned < plan.items.length ? 'TV storage is too small for the whole pack: keeping ' + planned + ' of ' + plan.items.length + ' files' : '';
        var k = 0, failures = 0;
        var next = function () {
          if (k >= todo.length) {
            OFF.version = failures ? '' : plan.version;
            OFF.syncedAt = Date.now();
            OFF.running = false;
            OFF.busy = '';
            OFF.nextTry = Date.now() + (failures ? 600000 : 0);
            offSave();
            log('offline pack: ' + offStats().stored + ' files stored' + (failures ? ', ' + failures + ' failed' : ''));
            return;
          }
          var item = todo[k++];
          OFF.busy = 'downloading ' + k + ' of ' + todo.length + ': ' + (item.title || item.id);
          offDownload(item, function (e, res) {
            if (e) {
              failures++;
              OFF.error = 'Could not store "' + (item.title || item.id) + '": ' + e;
              log('offline pack: ' + OFF.error);
            } else {
              OFF.index[item.id] = { id: item.id, url: item.url, kind: item.kind, title: item.title || '', artist: item.artist || '', size: item.size || 0, vpath: res.vpath, uri: res.uri };
              offSave();
              if (item.kind === 'video' && state && state.video && abs(state.video.url) === abs(item.url)) offPromoReady();
            }
            next();
          });
        };
        next();
      });
    });
  }

  // When the stored promo is ready, switch to it at the next loop point (like the memory copy).
  function offPromoReady() {
    var uri = offLocal(state.video.url);
    if (!uri || videoSrcNow === uri) return;
    dropPromoMemory();
    promoMem = { url: abs(state.video.url), blobUrl: uri, loading: '', req: null };
    log('promo stored on the TV: loops play from local storage');
  }

  // ---- standalone: no internet at start-up (or a long outage) -> play from the pack
  function offRandomSong(exceptUrl) {
    var songs = offSongs(), pool = [], i;
    for (i = 0; i < songs.length; i++) if (abs(songs[i].url) !== exceptUrl) pool.push(songs[i]);
    if (!pool.length) pool = songs;
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  }

  function offPlayLocal(entry) {
    audio.setAttribute('data-url', abs(entry.url));
    audio.src = entry.uri;
    lastAudioTime = -1; audioStuck = 0;
    safePlay(audio, showStart);
    if (state) state.current = { n: -1, id: entry.id, title: entry.title, artist: entry.artist, url: entry.url };
    npShownFor = '';
    updateNowPlaying();
  }

  function offStartStandalone() {
    if (OFF.standalone || state || !offSongs().length) return false;
    var last = {};
    try { last = JSON.parse(localStorage.getItem(OFF_LAST_KEY) || '{}'); } catch (e) {}
    var promo = offEntry('video'), image = offEntry('image');
    OFF.standalone = true;
    log('no internet: starting from the offline pack (' + offSongs().length + ' songs)');
    state = {
      rev: -1, playing: true, volume: typeof last.volume === 'number' ? last.volume : 0.8,
      npMode: last.npMode || 'brief', display: promo ? 'video' : 'image',
      video: promo ? { id: promo.id, url: promo.url, size: promo.size } : null,
      image: image ? { id: image.id, url: image.url, size: image.size } : null,
      current: null, next: null, cmd: null
    };
    audio.volume = state.volume;
    if (promo) {
      videoUrl = abs(promo.url);
      videoSrcNow = promo.uri;
      video.setAttribute('data-url', videoUrl);
      video.src = promo.uri;
      safePlay(video);
    } else {
      applyPromo();
    }
    offPlayLocal(offRandomSong(''));
    splashText('');
    return true;
  }

  function loadTrack(cur) {
    loadedN = cur.n;
    liveN = 0;
    localAhead = null;
    lastAudioTime = -1; audioStuck = 0;
    audio.setAttribute('data-url', abs(cur.url));
    audio.src = srcFor(cur.url);
    if (state && typeof state.volume === 'number') audio.volume = state.volume;
    if (state && state.playing) {
      safePlay(audio, showStart);
      // Chromium 47 has no play() promise: detect a silent autoplay block another way.
      setTimeout(function () {
        if (!autoplayWorked && audio.paused && state && state.playing && audio.readyState >= 2) showStart();
      }, 2500);
    }
    updateNowPlaying();
    log('loaded track n=' + cur.n + ' ' + cur.title);
  }

  // Song tag. Mode from the phone: 'brief' (default: ~9 s when a song starts), 'always' or 'off'.
  var npShownFor = '', npHideTimer = null;
  var eqBox = npBox.getElementsByTagName('div')[0];
  function npMode() {
    if (!state) return 'brief';
    if (state.npMode === 'off' || state.npMode === 'always' || state.npMode === 'brief') return state.npMode;
    return state.showNowPlaying === false ? 'off' : 'brief';
  }
  function updateNowPlaying() {
    var cur = state && (liveN && state.live ? { title: state.live.title, artist: 'Live radio', key: 'live' + liveN } : state.current);
    var mode = npMode();
    if (!cur || mode === 'off') { npBox.className = 'np'; npShownFor = ''; return; }
    var key = cur.key || ('n' + cur.n);
    npTitle.textContent = cur.title || '';
    npArtist.textContent = cur.artist || '';
    npArtist.style.display = cur.artist ? '' : 'none';
    if (eqBox) eqBox.className = audio.paused ? 'eq paused' : 'eq';
    if (mode === 'always') { npBox.className = 'np show'; npShownFor = key; return; }
    if (npShownFor !== key && splashGone) {
      npShownFor = key;
      npBox.className = 'np show';
      clearTimeout(npHideTimer);
      npHideTimer = setTimeout(function () { npBox.className = 'np'; }, 9000);
    } else if (npShownFor !== key) {
      // song started while the splash was still up: show it once the splash is gone
      setTimeout(updateNowPlaying, 1500);
    }
  }
  audio.addEventListener('pause', function () { if (eqBox) eqBox.className = 'eq paused'; });

  function reportEnded(reason) {
    if (reportingEnd || !loadedN) return;
    reportingEnd = true;
    var n = loadedN;
    log('track n=' + n + ' ' + reason);
    // Nightly refresh at a song boundary (02:00-05:00) keeps a long-running TV browser healthy.
    var hour = new Date().getHours();
    var longUp = Date.now() - bootAt > 20 * 3600 * 1000;
    xhr('POST', '/api/tv/ended', { n: n }, function (err, data) {
      reportingEnd = false;
      if (err) { log('ended report failed: ' + err.message); continueOffline(n); return; }
      if (longUp && autoplayWorked && hour >= 2 && hour < 5) { location.reload(); return; }
      apply(data);
    });
  }

  // The internet dropped at a song change: keep the music going without the server. Play the
  // preloaded next song (the server will choose exactly that one), else replay the current one,
  // and keep telling the server the song ended until it hears us.
  function continueOffline(n) {
    if (localAhead && localAhead.fromN === n && !audio.paused) return;
    var next = state && state.next;
    var nextUrl = next ? abs(next.url) : '';
    if (nextUrl && nextMem.url === nextUrl && nextMem.blobUrl) {
      localAhead = { fromN: n, url: nextUrl };
      audio.setAttribute('data-url', nextUrl);
      audio.src = srcFor(next.url);
      log('offline: playing the preloaded next song');
    } else if (offSongs().length) {
      var pick = offRandomSong(audio.getAttribute('data-url') || '');
      localAhead = { fromN: n, url: abs(pick.url) };
      audio.setAttribute('data-url', abs(pick.url));
      audio.src = pick.uri;
      log('offline: playing a song from the offline pack');
    } else {
      localAhead = { fromN: n, url: '' };
      try { audio.currentTime = 0; } catch (e) {}
      log('offline: replaying the current song');
    }
    lastAudioTime = -1; audioStuck = 0;
    if (state && state.playing) safePlay(audio, showStart);
    pendingEndN = n;
    clearTimeout(pendingEndTimer);
    pendingEndTimer = setTimeout(retryPendingEnd, 10000);
  }

  function retryPendingEnd() {
    pendingEndTimer = null;
    if (!pendingEndN) return;
    xhr('POST', '/api/tv/ended', { n: pendingEndN }, function (err, data) {
      if (err) { pendingEndTimer = setTimeout(retryPendingEnd, 15000); return; }
      pendingEndN = 0;
      log('back online: song change reported');
      apply(data);
    });
  }

  audio.addEventListener('ended', function () {
    trackErrors = 0;
    if (liveN) { liveFailed('stream ended'); return; }
    if (OFF.standalone) { offPlayLocal(offRandomSong(audio.getAttribute('data-url') || '')); return; }
    if (localAhead) { continueOffline(localAhead.fromN); return; } // still offline: keep going
    reportEnded('ended');
  });
  audio.addEventListener('playing', function () {
    if (eqBox) eqBox.className = 'eq';
    // If the promo can't show (no video, failed), don't keep the splash up once music plays.
    if (!videoUrl || videoFailedAt) setTimeout(function () { if (!videoUrl || videoFailedAt) hideSplash('music playing'); }, 4000);
    autoplayWorked = true;
    trackErrors = 0;
    if (needsStart) { needsStart = false; startBox.style.display = 'none'; }
  });
  audio.addEventListener('error', function () {
    if (!audio.getAttribute('src')) return;
    if (liveN) { liveFailed('error code ' + (audio.error ? audio.error.code : '?')); return; }
    trackErrors++;
    log('audio error code ' + (audio.error ? audio.error.code : '?') + ' (' + trackErrors + ' in a row)');
    // Offline (the server can't be reached either): don't skip through the playlist, retry this song.
    if (pollFailures > 0) {
      var n0 = loadedN;
      setTimeout(function () {
        if (loadedN !== n0 || liveN) return;
        var cur = state && state.current;
        if (cur && cur.n === n0) { audio.src = abs(cur.url); safePlay(audio, showStart); }
      }, 15000);
      return;
    }
    // Skip the bad track; back off if everything is failing (e.g. internet down).
    var wait = trackErrors > 3 ? 20000 : 2000;
    setTimeout(function () { reportEnded('failed'); }, wait);
  });

  // ------------------------------------------------------------------ apply server state

  function apply(s) {
    if (!s || !s.rev) return;
    if (!state) setTimeout(function () { hideSplash('timeout'); }, 25000);
    if (OFF.standalone) {
      // Internet is back: rejoin the phone's control at the next song change, without cutting off
      // the song that is playing from the pack now.
      OFF.standalone = false;
      if (s.current) loadedN = s.current.n;
      npShownFor = s.current ? 'n' + s.current.n : '';
      log('internet back: rejoining the phone remote at the next song');
    }
    state = s;
    try { localStorage.setItem(OFF_LAST_KEY, JSON.stringify({ volume: s.volume, npMode: s.npMode })); } catch (e) {}
    if (OFF.supported && !OFF.running && s.offlineVersion && s.offlineVersion !== OFF.version && Date.now() > OFF.nextTry) {
      OFF.nextTry = Date.now() + 60000;
      setTimeout(offSync, splashGone ? 5000 : 30000); // let playback settle first
    }

    applyPromo();

    if (s.live) {
      if (s.live.n !== liveN) loadLive(s.live);
    } else if (liveN) {
      liveN = 0;
      loadedN = 0; // force the playlist song to reload below
    }
    if (!s.live) {
      if (localAhead && s.current) {
        if (s.current.n === localAhead.fromN) {
          // Server hasn't heard the song ended yet; keep playing locally.
        } else if (localAhead.url && abs(s.current.url) === localAhead.url) {
          loadedN = s.current.n;  // the server caught up to exactly what we are playing
          localAhead = null;
        } else {
          // The server moved on differently (e.g. a song picked on the TV while offline): keep
          // playing what is on now and rejoin the server at the next song change.
          loadedN = s.current.n;
          localAhead = null;
          pendingEndN = 0;
        }
      } else if (s.current && s.current.n !== loadedN) {
        loadTrack(s.current);
      } else if (!s.current && audio.getAttribute('src')) {
        audio.pause();
      }
    }

    if (typeof s.volume === 'number' && Math.abs(audio.volume - s.volume) > 0.005) audio.volume = s.volume;

    if (s.playing) {
      if (audio.paused && !needsStart && (loadedN || liveN) && !reportingEnd && audio.readyState >= 1) safePlay(audio, showStart);
    } else if (!audio.paused) {
      audio.pause();
    }

    if (s.cmd) {
      if (cmdSeq === null) cmdSeq = s.cmd.seq;
      else if (s.cmd.seq !== cmdSeq) {
        cmdSeq = s.cmd.seq;
        if (s.cmd.type === 'restart') { try { audio.currentTime = 0; } catch (e) {} }
        if (s.cmd.type === 'reload') { location.reload(); return; }
      }
    }

    if (!s.live && s.next) preloadNext(s.next);

    updateNowPlaying();
    if (debugBox.style.display !== 'none') renderDebug();
  }

  var pollTimer = null, polling = false;
  function poll() {
    if (polling) return;
    polling = true;
    clearTimeout(pollTimer);
    // Sending our revision lets the server reply with a few bytes when nothing changed.
    xhr('GET', '/api/tv/state?rev=' + (state ? state.rev : 0) + '&r=' + Date.now(), null, function (err, data) {
      polling = false;
      if (err) {
        pollFailures++;
        if (pollFailures === 1 || pollFailures % 20 === 0) log('poll failed: ' + err.message);
        if (!state && pollFailures >= 2 && !offStartStandalone()) splashText('Connecting… please check the TV\'s internet connection');
      } else {
        pollFailures = 0;
        splashText('');
        if (!data.same) apply(data);
        if (pendingEndN && !pendingEndTimer) retryPendingEnd();
      }
      // Back off gently while offline; media already loaded keeps playing meanwhile.
      var delay = pollFailures ? Math.min(30000, POLL_MS * (1 + pollFailures)) : POLL_MS;
      clearTimeout(pollTimer);
      pollTimer = setTimeout(poll, delay);
    });
  }
  poll.now = function () { pollFailures = 0; poll(); };

  // ------------------------------------------------------------------ watchdog + heartbeat

  function watchdog() {
    if (!state) return;
    // Promo frozen (decoder hiccup / network stall) for ~20 s -> reload just the promo.
    if (videoUrl && !video.paused) {
      if (video.currentTime === lastVideoTime) videoStuck++; else videoStuck = 0;
      lastVideoTime = video.currentTime;
      if (videoStuck >= 2) { // ~10 s frozen
        log('promo stalled -> reloading promo');
        var u = videoSrcNow || videoUrl; videoStuck = 0;
        video.src = u; safePlay(video); // videoUrl (the logical promo) is unchanged
      }
    }
    // Live stream stalled for ~60 s (or never started within 45 s) -> back to the playlist.
    if (liveN) {
      if (!audio.paused && audio.currentTime > 0) {
        if (audio.currentTime === lastAudioTime) audioStuck++; else audioStuck = 0;
        lastAudioTime = audio.currentTime;
        if (audioStuck >= 12) { audioStuck = 0; liveFailed('stalled'); }
      } else if (Date.now() - liveStartedAt > 45000 && audio.currentTime === 0 && !needsStart) {
        liveFailed('did not start');
      }
    }
    // Music stalled while it should be playing -> skip to the next song.
    if (!liveN && state.playing && loadedN && !audio.paused && !reportingEnd) {
      if (audio.currentTime === lastAudioTime) audioStuck++; else audioStuck = 0;
      lastAudioTime = audio.currentTime;
      if (audioStuck >= 6) { audioStuck = 0; reportEnded('stalled'); }
    }
    // Music paused unexpectedly while it should be playing -> nudge it.
    if (state.playing && (loadedN || liveN) && audio.paused && !needsStart && !reportingEnd && audio.readyState >= 2) {
      safePlay(audio, showStart);
    }
    // Diagnostics: proves the TV can decode the promo video and the music at the same time.
    if (videoUrl && !video.paused && !audio.paused && audio.currentTime > 0) bothPlayingSec += WATCHDOG_MS / 1000;
    keepAwake();
  }

  function heartbeat() {
    xhr('POST', '/api/tv/heartbeat', {
      n: loadedN,
      position: audio.currentTime || 0,
      duration: audio.duration || 0,
      audioPaused: audio.paused,
      videoOk: !videoFailedAt,
      needsStart: needsStart,
      liveN: liveN,
      promoInMemory: !!(promoMem.blobUrl && videoSrcNow === promoMem.blobUrl),
      nextPreloaded: !!nextMem.blobUrl,
      offlineAhead: !!localAhead,
      offline: (function () {
        var st = offStats();
        return { supported: OFF.supported, method: OFF.method + (OFF.dest ? ' → ' + OFF.dest : ''), version: OFF.version, planned: OFF.planned,
          stored: st.stored, songs: st.songs, promo: st.promo, bytes: st.bytes, plannedBytes: OFF.plannedBytes, freeBytes: OFF.freeBytes,
          busy: OFF.busy, error: OFF.error, standalone: OFF.standalone, syncedAt: OFF.syncedAt };
      })(),
      livePlaying: !!(liveN && !audio.paused && audio.currentTime > 0),
      errors: errors.slice(-5),
      uptime: Math.round((Date.now() - bootAt) / 1000),
      bothPlayingSec: bothPlayingSec,
      autoplayWorked: autoplayWorked,
      platform: platform,
      engine: navigator.userAgent
    }, function () {});
  }

  // Samsung screensaver-off. Only exists when wrapped as an installed Tizen app (webapis);
  // harmless no-op in the TV browser, where the playing video keeps the screen awake.
  // Adapted from ScreenTinker tizen/js/app.js keepAwake() (MIT).
  function keepAwake() {
    try {
      if (window.webapis && window.webapis.appcommon) {
        window.webapis.appcommon.setScreenSaver(window.webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF);
      }
    } catch (e) {}
  }

  // ------------------------------------------------------------------ installed Tizen app

  // Resume video + music whenever the app is opened again (Smart Hub, Autorun Last App, or
  // returning from YouTube). Tizen pauses media when the app goes to the background.
  function resumeAll(reason) {
    log('resume: ' + reason);
    if (state) {
      applyPromo();
      if (videoUrl) safePlay(video);
      if (state.playing && (loadedN || liveN)) safePlay(audio, showStart);
    }
    poll.now();
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      // Going to the background (e.g. user opened YouTube): stop our sound.
      try { audio.pause(); } catch (e) {}
    } else {
      resumeAll('app shown');
    }
  });

  // ================================================================== TV remote buttons
  //
  // The Samsung remote works with or without internet:
  //   Right / Channel up / >>     next song          Left / Channel down / <<   previous song
  //   Down                        song list          Play-pause buttons         play / pause
  //   OK                          start music if the TV asks; otherwise shows the song name
  //   Up                          diagnostics        Return                     close list (never quits)
  // Online, the buttons go through the server exactly like the phone (so the phone stays in
  // sync). With no internet they work on the songs stored in the offline pack.
  var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13, SPACE: 32, RETURN: 10009, CH_UP: 427, CH_DOWN: 428,
    PLAY: 415, PAUSE: 19, PLAYPAUSE: 10252, FF: 417, RW: 412, NEXT: 10233, PREV: 10232 };
  var localHist = [];            // songs played from the pack (for "previous" with no internet)
  var listBox = document.getElementById('songlist');
  var listRows = document.getElementById('sl-rows');
  var listSource = document.getElementById('sl-source');
  var list = { open: false, items: [], pos: 0, timer: null, offline: false };

  function offlineMode() { return OFF.standalone || (pollFailures >= 2 && offSongs().length > 0); }

  // Play a stored song while there is no internet.
  function offSwitch(entry) {
    if (!entry) return;
    var curUrl = audio.getAttribute('data-url') || '';
    if (curUrl) { localHist.push(curUrl); if (localHist.length > 30) localHist.shift(); }
    if (OFF.standalone) { offPlayLocal(entry); return; }
    var fromN = localAhead ? localAhead.fromN : loadedN;
    localAhead = { fromN: fromN, url: abs(entry.url) };
    audio.setAttribute('data-url', abs(entry.url));
    audio.src = entry.uri;
    lastAudioTime = -1; audioStuck = 0;
    safePlay(audio, showStart);
    if (fromN) { pendingEndN = fromN; clearTimeout(pendingEndTimer); pendingEndTimer = setTimeout(retryPendingEnd, 10000); }
    npTitle.textContent = entry.title || '';
    npArtist.textContent = entry.artist || '';
  }

  function offEntryByUrl(u) {
    for (var id in OFF.index) if (OFF.index.hasOwnProperty(id) && OFF.index[id].uri && abs(OFF.index[id].url) === u) return OFF.index[id];
    return null;
  }

  function offlineCommand(action, id) {
    if (action === 'next') { offSwitch(offRandomSong(audio.getAttribute('data-url') || '')); showMsgBriefly('Next song (offline pack)'); }
    else if (action === 'prev') {
      var back = null;
      while (localHist.length && !back) back = offEntryByUrl(localHist.pop());
      if (back) { offSwitch(back); localHist.pop(); showMsgBriefly('Previous song (offline pack)'); }
      else { try { audio.currentTime = 0; } catch (e) {} showMsgBriefly('Restarting this song'); }
    }
    else if (action === 'toggle') {
      if (audio.paused) { safePlay(audio, showStart); if (state) state.playing = true; showMsgBriefly('Playing'); }
      else { audio.pause(); if (state) state.playing = false; showMsgBriefly('Paused'); }
    }
    else if (action === 'playNow') { offSwitch(OFF.index[id]); }
  }

  function tvCommand(action, id) {
    if (offlineMode()) { offlineCommand(action, id); return; }
    var labels = { next: 'Next song', prev: 'Previous song' };
    if (labels[action]) showMsgBriefly(labels[action] + '…');
    xhr('POST', '/api/tv/command', { action: action, id: id }, function (err, data) {
      if (err) {
        if (offSongs().length) { offlineCommand(action, id); return; }
        showMsgBriefly('No internet right now: try again in a moment');
        return;
      }
      apply(data);
      if (action === 'toggle') showMsgBriefly(data.playing ? 'Playing' : 'Paused');
    });
  }

  // ---- on-screen song list
  function closeList() {
    list.open = false;
    listBox.style.display = 'none';
    clearTimeout(list.timer);
  }
  function touchList() {
    clearTimeout(list.timer);
    list.timer = setTimeout(closeList, 20000); // closes by itself so the promo is never covered for long
  }
  function renderList() {
    var n = list.items.length, html = '', start, i;
    if (!n) { listRows.innerHTML = '<div class="sl-empty">No songs yet</div>'; return; }
    var curUrl = audio.getAttribute('data-url') || '';
    start = Math.max(0, Math.min(list.pos - 4, n - 9));
    for (i = start; i < Math.min(n, start + 9); i++) {
      var it = list.items[i];
      var playing = it.url ? abs(it.url) === curUrl : (state && state.current && state.current.id === it.id);
      html += '<div class="sl-row' + (i === list.pos ? ' focus' : '') + '">' +
        '<span class="sl-mark">' + (playing ? '&#9835;' : '') + '</span>' +
        '<span class="sl-text"><span class="sl-t"></span><span class="sl-a"></span></span></div>';
    }
    listRows.innerHTML = html;
    var rows = listRows.getElementsByTagName('div');
    for (i = start; i < Math.min(n, start + 9); i++) {
      var row = rows[i - start];
      row.getElementsByTagName('span')[2].textContent = list.items[i].title || '';
      row.getElementsByTagName('span')[3].textContent = list.items[i].artist || '';
    }
    listSource.textContent = (list.offline ? 'Offline pack · no internet' : list.source) + ' · ' + (list.pos + 1) + ' of ' + n;
  }
  function focusCurrent() {
    var curUrl = audio.getAttribute('data-url') || '';
    for (var i = 0; i < list.items.length; i++) {
      var it = list.items[i];
      if ((it.url && abs(it.url) === curUrl) || (!it.url && state && state.current && state.current.id === it.id)) { list.pos = i; return; }
    }
    list.pos = 0;
  }
  function openList() {
    list.open = true;
    listBox.style.display = '';
    touchList();
    var useOffline = function () {
      var songs = offSongs().slice();
      songs.sort(function (a, b) { return (a.title || '').localeCompare(b.title || ''); });
      list.items = songs; list.offline = true; list.source = 'Offline pack';
      focusCurrent(); renderList();
    };
    if (offlineMode()) { useOffline(); return; }
    list.items = []; list.offline = false; list.source = 'Loading…';
    listRows.innerHTML = '<div class="sl-empty">Loading songs…</div>';
    xhr('GET', '/api/tv/songs?r=' + Date.now(), null, function (err, data) {
      if (!list.open) return;
      if (err || !data || !data.songs) { if (offSongs().length) useOffline(); else listRows.innerHTML = '<div class="sl-empty">No internet: song list unavailable</div>'; return; }
      list.items = data.songs; list.source = data.source; list.offline = false;
      focusCurrent(); renderList();
    });
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    if (list.open) {
      e.preventDefault();
      touchList();
      if (k === KEY.UP) { list.pos = Math.max(0, list.pos - 1); renderList(); }
      else if (k === KEY.DOWN) { list.pos = Math.min(list.items.length - 1, list.pos + 1); renderList(); }
      else if (k === KEY.CH_UP) { list.pos = Math.max(0, list.pos - 9); renderList(); }
      else if (k === KEY.CH_DOWN) { list.pos = Math.min(list.items.length - 1, list.pos + 9); renderList(); }
      else if (k === KEY.OK) {
        var it = list.items[list.pos];
        closeList();
        if (it) { showMsgBriefly('Playing: ' + (it.title || '')); tvCommand('playNow', it.id); }
      }
      else if (k === KEY.RETURN || k === KEY.LEFT) closeList();
      return;
    }
    if (k === KEY.OK || k === KEY.SPACE) {
      e.preventDefault();
      if (needsStart || !state) { userStart(); return; }
      npShownFor = ''; // show the song tag again
      var m = state.npMode; if (m === 'off') state.npMode = 'brief';
      updateNowPlaying();
      state.npMode = m;
    }
    else if (k === KEY.RIGHT || k === KEY.CH_UP || k === KEY.FF || k === KEY.NEXT) { e.preventDefault(); tvCommand('next'); }
    else if (k === KEY.LEFT || k === KEY.CH_DOWN || k === KEY.RW || k === KEY.PREV) { e.preventDefault(); tvCommand('prev'); }
    else if (k === KEY.DOWN) { e.preventDefault(); openList(); }
    else if (k === KEY.UP) {                                             // diagnostics
      e.preventDefault();
      if (debugBox.style.display === 'none') renderDebug(); else debugBox.style.display = 'none';
    }
    else if (k === KEY.PLAYPAUSE || k === KEY.PAUSE) { e.preventDefault(); tvCommand('toggle'); }
    else if (k === KEY.PLAY) { e.preventDefault(); if (needsStart) userStart(); else if (audio.paused) tvCommand('toggle'); }
    else if (k === KEY.RETURN) { e.preventDefault(); showMsgBriefly('Press HOME to leave Mani Salon TV'); }
  });

  if (IS_APP) {
    // Receive the media and channel buttons too (arrows, OK and Return arrive by default).
    var keys = ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaFastForward', 'MediaRewind', 'MediaTrackNext', 'MediaTrackPrevious', 'ChannelUp', 'ChannelDown'];
    for (var ki = 0; ki < keys.length; ki++) {
      try { window.tizen.tvinputdevice.registerKey(keys[ki]); } catch (e) {}
    }
  }

  function showMsgBriefly(text) {
    showMsg(text);
    setTimeout(function () { showMsg(''); }, 2500);
  }

  window.onerror = function (msg, src, line) { log('JS error: ' + msg + ' @' + line); };

  offInit();
  if (DEBUG) renderDebug();
  log('start: ' + platform.mode + (platform.tizen ? ' tizen ' + platform.tizen : '') + ' base=' + (BASE || 'same-origin'));
  poll();
  setInterval(watchdog, WATCHDOG_MS);
  setInterval(heartbeat, HEARTBEAT_MS);
  setTimeout(heartbeat, 5000);
})();
