// Mani Salon TV — phone remote (iPhone Safari / any modern mobile browser).
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'maniSalonToken';
  const POLL_MS = 3000;

  let token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { /* private mode */ }

  let status = null;        // { state, tv, now }
  let library = [];
  let volumeDragging = false;
  let pollTimer = null;

  // ------------------------------------------------------------- API

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (token) headers.authorization = 'Bearer ' + token;
    if (opts.json !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(path, {
      method: opts.method || (opts.json !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/login') { logout(); throw new Error('Please log in again'); }
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
    return data;
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  async function control(action, extra = {}, okMsg) {
    try {
      const { state } = await api('/api/control', { json: { action, ...extra } });
      if (status) status.state = state; else status = { state };
      render();
      if (okMsg) toast(okMsg);
    } catch (e) {
      toast(e.message);
    }
  }

  // ------------------------------------------------------------- login

  function showLogin() {
    $('app').hidden = true;
    $('login').hidden = false;
    $('password').focus();
  }

  function logout() {
    token = null;
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    clearTimeout(pollTimer);
    showLogin();
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    try {
      const { token: t } = await api('/api/login', { json: { password: $('password').value } });
      token = t;
      try { localStorage.setItem(TOKEN_KEY, t); } catch (err) {}
      $('password').value = '';
      start();
    } catch (err) {
      $('login-error').textContent = err.message;
      $('login-error').hidden = false;
    }
  });

  $('logout').addEventListener('click', logout);

  // ------------------------------------------------------------- rendering

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function render() {
    if (!status || !status.state) return;
    const s = status.state;
    const tv = status.tv;
    const now = status.now || Date.now();

    // TV online indicator (heartbeat every 30 s)
    const online = tv && now - tv.at < 75000;
    const ts = $('tv-status');
    ts.className = 'tv-status ' + (online ? 'on' : 'off');
    $('tv-status-text').textContent = online ? 'TV is on' : tv ? 'TV offline since ' + new Date(tv.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'TV has not connected yet';

    const warn = [];
    if (online && tv.needsStart) warn.push('The TV is waiting for someone to press OK on the TV remote to start the music.');
    if (online && tv.videoOk === false) warn.push('The promo video could not play on the TV, so it is showing the still image instead.');
    $('tv-warning').hidden = !warn.length;
    $('tv-warning').textContent = warn.join(' ');

    // now playing
    const cur = s.live ? { title: s.live.title, artist: 'Live stream', n: s.live.n } : s.current;
    $('now-title').textContent = cur ? cur.title : 'Nothing playing';
    $('now-artist').textContent = cur ? cur.artist || '' : 'Upload songs in “TV & Uploads”';
    const sameTrack = online && cur && !s.live && tv.n === cur.n;
    const dur = sameTrack ? tv.duration : 0;
    let pos = sameTrack ? tv.position : 0;
    if (sameTrack && s.playing && !tv.audioPaused) pos += (now - tv.at) / 1000;
    if (dur) pos = Math.min(pos, dur);
    $('progress-bar').style.width = dur ? (100 * pos / dur).toFixed(1) + '%' : '0%';
    $('pos').textContent = fmt(pos);
    $('dur').textContent = dur ? fmt(dur) : '–:––';
    $('playpause').innerHTML = s.playing ? '&#9208;' : '&#9654;';
    $('playpause').setAttribute('aria-label', s.playing ? 'Pause' : 'Play');

    if (!volumeDragging) {
      $('volume').value = Math.round(s.volume * 100);
      $('volume-val').textContent = Math.round(s.volume * 100) + '%';
    }
    $('up-next').textContent = s.queue.length ? 'Up next: ' + s.queue[0].title + (s.queue[0].artist ? ' — ' + s.queue[0].artist : '') : (s.shuffle ? 'Up next: shuffle' : 'Up next: library order');

    // live stream
    $('live-now').hidden = !s.live;
    if (s.live) {
      $('live-title').textContent = s.live.title;
      const tvHasIt = online && tv.liveN === s.live.n;
      $('live-status').textContent = !online ? 'TV offline' : !tvHasIt ? 'Starting on the TV…' : tv.livePlaying ? 'Playing on the TV' : 'Buffering…';
    }
    const le = s.liveError && now - s.liveError.at < 10 * 60000 ? s.liveError : null;
    $('live-error').hidden = !le;
    if (le) $('live-error').textContent = `“${le.title}” stopped (${le.reason}). The playlist resumed.`;
    const stations = s.liveStreams || [];
    const shtml = stations.map((st) => `
      <li>
        <div class="info"><div class="t">${escapeHtml(st.title)}</div><div class="a">${escapeHtml(st.url)}</div></div>
        <button class="btn small ghost" data-forget="${st.id}" aria-label="Remove station">&#10005;</button>
        <button class="btn small primary" data-live="${st.id}" aria-label="Play station">&#9654;</button>
      </li>`).join('');
    if ($('stations').dataset.html !== shtml) { $('stations').innerHTML = shtml; $('stations').dataset.html = shtml; }

    // queue
    $('queue-count').hidden = !s.queue.length;
    $('queue-count').textContent = s.queue.length;
    $('queue-empty').hidden = !!s.queue.length;
    $('clear-queue').hidden = !s.queue.length;
    $('queue-list').innerHTML = s.queue.map((q, i) => `
      <li>
        <div class="info"><div class="t">${i + 1}. ${escapeHtml(q.title)}</div><div class="a">${escapeHtml(q.artist)}</div></div>
        ${i > 0 ? `<button class="btn small ghost" data-up="${q.qid}" aria-label="Move up">&#8593;</button>` : ''}
        <button class="btn small ghost" data-remove="${q.qid}" aria-label="Remove">&#10005;</button>
      </li>`).join('');

    // settings
    document.querySelectorAll('[data-display]').forEach((b) => b.classList.toggle('active', b.dataset.display === s.display));
    $('opt-np').checked = !!s.showNowPlaying;
    $('opt-shuffle').checked = !!s.shuffle;
    $('opt-samples').checked = !!s.includeSamples;
    fillSelect($('video-select'), 'video', s.video && s.video.id);
    fillSelect($('image-select'), 'image', s.image && s.image.id);

    renderCompat(tv, online);
    $('tv-info').textContent = tv ? 'Last report: ' + new Date(tv.at).toLocaleString() + (tv.ua ? ' · ' + tv.ua : '') : '';

    renderLibrary();
  }

  // Pass/fail list that confirms the Samsung TV can really run the app.
  function renderCompat(tv, online) {
    if (!tv) { $('compat-list').innerHTML = '<li class="muted">Waiting for the TV to connect…</li>'; return; }
    const p = tv.platform || {};
    const rows = [
      ['TV connected to server', online, online ? 'yes' : 'last seen ' + new Date(tv.at).toLocaleString()],
      ['Running as installed Tizen app', p.mode === 'tizen-app', p.mode === 'tizen-app' ? 'yes' : 'no, running in ' + (p.mode || 'browser')],
      ['Tizen version', !!p.tizen, p.tizen || 'unknown'],
      ['TV model', !!p.model, [p.model, p.firmware].filter(Boolean).join(' · ') || 'unknown'],
      ['Music started without pressing OK', tv.autoplayWorked && !tv.needsStart, tv.autoplayWorked ? 'yes' : tv.needsStart ? 'no, waiting for OK press' : 'not yet'],
      ['Promo video playing', tv.videoOk, tv.videoOk ? 'yes' : 'failed, showing still image'],
      ['Video + music together', tv.bothPlayingSec >= 30, tv.bothPlayingSec >= 30 ? `yes (${Math.round(tv.bothPlayingSec / 60)} min)` : `not yet (${tv.bothPlayingSec || 0}s)`],
    ];
    const html = rows.map(([label, ok, detail]) => `
      <li><span aria-hidden="true">${ok ? '✅' : '⏳'}</span>
        <div class="info"><div class="t">${escapeHtml(label)}</div><div class="a">${escapeHtml(detail)}</div></div></li>`).join('');
    if ($('compat-list').dataset.html !== html) { $('compat-list').innerHTML = html; $('compat-list').dataset.html = html; }
  }

  function fillSelect(sel, kind, currentId) {
    const items = library.filter((i) => i.kind === kind);
    const html = items.map((i) => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.title)}${i.sample ? ' (sample)' : ''}</option>`).join('');
    if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
    if (currentId) sel.value = currentId;
  }

  function renderLibrary() {
    const q = $('search').value.trim().toLowerCase();
    const cur = status && status.state.current;
    const songs = library.filter((i) => i.kind === 'music' && (!q || (i.title + ' ' + i.artist).toLowerCase().includes(q)));
    $('library-empty').hidden = !!songs.length;
    const html = songs.slice(0, 300).map((t) => `
      <li class="${cur && cur.id === t.id ? 'playing' : ''}">
        <div class="info"><div class="t">${escapeHtml(t.title)}</div><div class="a">${escapeHtml(t.artist || (t.sample ? 'Sample' : ''))}</div></div>
        <button class="btn small" data-enqueue="${escapeHtml(t.id)}">+ Request</button>
        <button class="btn small primary" data-playnow="${escapeHtml(t.id)}" aria-label="Play now">&#9654;</button>
      </li>`).join('');
    if ($('library-list').dataset.html !== html) { $('library-list').innerHTML = html; $('library-list').dataset.html = html; }

    const files = library.filter((i) => !i.sample);
    const fhtml = files.length ? files.map((f) => `
      <li>
        <div class="info"><div class="t">${escapeHtml(f.title)}</div><div class="a">${f.kind} · ${(f.size / 1048576).toFixed(1)} MB</div></div>
        <button class="btn small ghost" data-delete="${escapeHtml(f.id)}">Delete</button>
      </li>`).join('') : '<li class="muted">No uploads yet.</li>';
    if ($('files-list').dataset.html !== fhtml) { $('files-list').innerHTML = fhtml; $('files-list').dataset.html = fhtml; }
  }

  // ------------------------------------------------------------- events

  document.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el) return;
    const d = el.dataset;
    if (d.action) control(d.action, {}, d.action === 'reloadTv' ? 'Reloading TV page…' : d.action === 'restart' ? 'Restarting song' : undefined);
    else if (d.enqueue) control('enqueue', { id: d.enqueue }, 'Added to requests');
    else if (d.playnow) control('playNow', { id: d.playnow }, 'Playing now');
    else if (d.remove) control('dequeue', { qid: d.remove });
    else if (d.up) control('moveUp', { qid: d.up });
    else if (d.display) control('display', { value: d.display });
    else if (d.live) { const st = (status.state.liveStreams || []).find((x) => x.id === d.live); if (st) control('liveStart', { url: st.url, title: st.title }, 'Starting ' + st.title); }
    else if (d.forget) control('liveForget', { id: d.forget });
    else if (d.delete) deleteFile(d.delete);
    else if (d.tab) {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === el));
      ['library', 'queue', 'settings'].forEach((n) => { $('tab-' + n).hidden = n !== d.tab; });
    }
  });

  $('live-play').addEventListener('click', () => control('liveStart', { url: $('live-url').value, title: $('live-name').value }, 'Starting stream'));
  $('live-save').addEventListener('click', async () => {
    await control('liveSave', { url: $('live-url').value, title: $('live-name').value }, 'Station saved');
    $('live-add').open = false;
  });

  const vol = $('volume');
  vol.addEventListener('input', () => { volumeDragging = true; $('volume-val').textContent = vol.value + '%'; });
  vol.addEventListener('change', async () => {
    await control('volume', { value: Number(vol.value) / 100 });
    volumeDragging = false;
  });

  $('search').addEventListener('input', renderLibrary);
  $('opt-np').addEventListener('change', (e) => control('showNowPlaying', { value: e.target.checked }));
  $('opt-shuffle').addEventListener('change', (e) => control('shuffle', { value: e.target.checked }));
  $('opt-samples').addEventListener('change', (e) => control('includeSamples', { value: e.target.checked }));
  $('video-select').addEventListener('change', (e) => control('setVideo', { id: e.target.value }, 'Promo video changed'));
  $('image-select').addEventListener('change', (e) => control('setImage', { id: e.target.value }, 'Still image changed'));

  const ACCEPT = {
    music: 'audio/mpeg,audio/mp4,audio/aac,.mp3,.m4a,.aac',
    video: 'video/mp4,.mp4',
    image: 'image/jpeg,image/png,.jpg,.jpeg,.png',
  };
  $('upload-kind').addEventListener('change', (e) => { $('upload-files').accept = ACCEPT[e.target.value]; });

  // ------------------------------------------------------------- uploads (resumable, chunked)
  //
  // Files are sent in 8 MB parts (Cloudflare's free plan caps one request at 100 MB). Each part is
  // retried with back-off if the connection drops; the upload id is remembered so re-picking the
  // same file after a reload resumes where it stopped. The bytes are stored unchanged: original
  // resolution and quality are preserved.
  const LIMITS_MB = { music: 100, video: 500, image: 25 };
  const MAX_ATTEMPTS = 12;
  const MB = 1048576;
  let uploading = false;

  const resumeKey = (f, kind) => `maniUpload:${kind}:${f.name}:${f.size}:${f.lastModified}`;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmtMB = (b) => (b / MB).toFixed(b < 10 * MB ? 1 : 0) + ' MB';

  function setProgress(pct, line) {
    $('upload-progress').hidden = false;
    $('upload-bar').style.width = pct.toFixed(1) + '%';
    $('upload-pct').hidden = false;
    $('upload-pct').textContent = Math.floor(pct) + '%';
    if (line !== undefined) $('upload-status').textContent = line;
  }

  // Keep the iPhone screen on while uploading: iOS suspends the page when the screen locks.
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* not supported: fine */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && uploading) keepAwake(true); });

  function waitForOnline() {
    if (navigator.onLine !== false) return Promise.resolve();
    return new Promise((r) => window.addEventListener('online', r, { once: true }));
  }

  // One HTTP request with upload progress. Resolves {status, data}; rejects only on network loss.
  function send(method, url, body, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, url);
      xhr.setRequestHeader('authorization', 'Bearer ' + token);
      if (!(body instanceof Blob)) xhr.setRequestHeader('content-type', 'application/json');
      xhr.timeout = 180000;
      if (onProgress) xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded); };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch (err) {}
        resolve({ status: xhr.status, data });
      };
      xhr.onerror = () => reject(new Error('connection lost'));
      xhr.ontimeout = () => reject(new Error('timed out'));
      xhr.send(body instanceof Blob ? body : JSON.stringify(body));
    });
  }

  // Retries network failures and server hiccups (5xx, 409 incomplete part); gives up on real errors.
  async function withRetry(what, fn, onWait) {
    for (let attempt = 1; ; attempt++) {
      let res, err;
      try { res = await fn(); } catch (e) { err = e; }
      if (res && res.status === 401) { logout(); throw new Error('Please log in again'); }
      if (res && res.status < 300) return res.data;
      const retryable = err || res.status >= 500 || res.status === 409 || res.status === 408 || res.status === 429;
      if (!retryable || attempt >= MAX_ATTEMPTS) throw new Error((res && res.data.error) || (err && err.message) || what + ' failed');
      const wait = Math.min(30, 2 ** (attempt - 1)) * 1000;
      onWait(`${err ? 'Connection lost' : 'Server busy'}: retrying ${what} in ${wait / 1000}s (attempt ${attempt + 1} of ${MAX_ATTEMPTS})…`);
      await sleep(wait);
      await waitForOnline();
    }
  }

  async function uploadFile(file, kind, label) {
    if (file.size > LIMITS_MB[kind] * MB) throw new Error(`larger than ${LIMITS_MB[kind]} MB`);
    const rk = resumeKey(file, kind);
    const status = (t) => { $('upload-status').textContent = `${label}: ${t}`; };

    const start = await withRetry('start', () => send('POST', '/api/upload/start', { kind, name: file.name, size: file.size, resumeId: store.get(rk) || '' }), status);
    store.set(rk, start.id);
    const partSize = start.partSize;
    const received = new Set(start.received);
    const partBytes = (i) => Math.min(partSize, file.size - i * partSize);
    let doneBytes = 0;
    received.forEach((i) => { doneBytes += partBytes(i); });
    const t0 = Date.now(), base = doneBytes;

    const show = (extra) => {
      const pct = (100 * (doneBytes + extra)) / file.size;
      const speed = (doneBytes + extra - base) / Math.max(1, (Date.now() - t0) / 1000);
      const left = speed > 0 ? Math.round((file.size - doneBytes - extra) / speed) : 0;
      setProgress(pct, `${label}: ${fmtMB(doneBytes + extra)} of ${fmtMB(file.size)}` +
        (speed > 50000 && left > 5 ? ` · about ${left >= 90 ? Math.round(left / 60) + ' min' : left + ' s'} left` : '') +
        (start.resumed && base ? ' · resumed' : ''));
    };
    show(0);

    for (let i = 0; i < start.parts; i++) {
      if (received.has(i)) continue;
      const blob = file.slice(i * partSize, i * partSize + partBytes(i));
      await withRetry(`part ${i + 1} of ${start.parts}`, () => send('PUT', `/api/upload/part?id=${start.id}&index=${i}`, blob, (loaded) => show(loaded)), status);
      doneBytes += partBytes(i);
      received.add(i);
      show(0);
    }

    setProgress(100, `${label}: finishing…`);
    let fin;
    try {
      fin = await withRetry('finish', () => send('POST', '/api/upload/finish', { id: start.id }), status);
    } catch (e) {
      if (/expired|not found/i.test(e.message)) store.del(rk);
      throw e;
    }
    store.del(rk);
    return fin;
  }

  // Quick check of a promo video before uploading: resolution, length, average bitrate.
  function describeVideo(file) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(file);
      const done = (info) => { URL.revokeObjectURL(url); resolve(info); };
      v.preload = 'metadata';
      v.muted = true;
      v.onloadedmetadata = () => done({ w: v.videoWidth, h: v.videoHeight, sec: v.duration });
      v.onerror = () => done(null);
      setTimeout(() => done(null), 8000);
      v.src = url;
    });
  }

  $('upload-files').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    const kind = $('upload-kind').value;
    if (!files.length || uploading) return;
    uploading = true;
    $('upload-files').disabled = true;
    keepAwake(true);
    let done = 0;
    const notes = [];
    for (const [n, f] of files.entries()) {
      const label = files.length > 1 ? `${n + 1} of ${files.length} · ${f.name}` : f.name;
      if (kind === 'video') {
        const info = await describeVideo(f);
        if (info && info.sec > 0) {
          const mbps = (f.size * 8) / info.sec / 1e6;
          notes.push(`${f.name}: ${info.w}×${info.h}, ${Math.floor(info.sec / 60)}:${String(Math.round(info.sec % 60)).padStart(2, '0')}, about ${mbps.toFixed(1)} Mbps` +
            (mbps > 25 ? ' (high bitrate: if it stutters on the TV, use HandBrake "Fast 1080p30")' : ''));
          $('upload-note').textContent = notes.join(' · ');
          $('upload-note').hidden = false;
        }
      }
      try {
        await uploadFile(f, kind, label);
        done++;
      } catch (err) {
        toast(f.name + ': ' + err.message);
        $('upload-status').textContent = `${f.name}: ${err.message}. Pick the same file again to resume.`;
      }
    }
    uploading = false;
    keepAwake(false);
    $('upload-files').disabled = false;
    $('upload-pct').hidden = true;
    $('upload-progress').hidden = true;
    if (done) $('upload-status').textContent = `Uploaded ${done} file${done > 1 ? 's' : ''}.` + (kind === 'video' ? ' The TV switches to it within a few seconds.' : '');
    e.target.value = '';
    await loadLibrary();
    await refresh();
  });

  // Warn before closing the page mid-upload (the upload can still be resumed later).
  window.addEventListener('beforeunload', (e) => { if (uploading) { e.preventDefault(); e.returnValue = ''; } });

  // Storage meter (free plan: 5 GB total).
  async function loadStorage() {
    try {
      const st = await api('/api/storage');
      const pct = (100 * st.bytes) / st.budget;
      $('storage-text').textContent = `${(st.bytes / 1024 / MB).toFixed(2)} GB of ${(st.budget / 1024 / MB).toFixed(1)} GB used (free plan)`;
      $('storage-bar').style.width = Math.min(100, pct).toFixed(1) + '%';
    } catch (e) { /* ignore */ }
  }

  async function deleteFile(id) {
    if (!confirm('Delete this file from the salon library?')) return;
    try {
      await api('/api/library/delete', { json: { id } });
      toast('Deleted');
      await loadLibrary();
      await refresh();
    } catch (e) {
      toast(e.message);
    }
  }

  // ------------------------------------------------------------- polling

  async function loadLibrary() {
    try {
      library = (await api('/api/library')).items;
    } catch (e) { /* shown elsewhere */ }
    loadStorage();
  }

  async function refresh() {
    try {
      status = await api('/api/remote/status');
      render();
    } catch (e) { /* offline: keep last view */ }
  }

  function loop() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (!document.hidden && token) await refresh();
      loop();
    }, POLL_MS);
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && token) refresh(); });

  async function start() {
    $('login').hidden = true;
    $('app').hidden = false;
    $('tv-link').textContent = location.origin + '/';
    await Promise.all([loadLibrary(), refresh()]);
    render();
    loop();
  }

  if (token) start(); else showLogin();
})();
