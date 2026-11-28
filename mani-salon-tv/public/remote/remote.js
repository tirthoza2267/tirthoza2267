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

  $('upload-files').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    const kind = $('upload-kind').value;
    let done = 0;
    for (const f of files) {
      if (f.size > 95 * 1048576) { toast(f.name + ' is larger than 95 MB'); continue; }
      $('upload-status').textContent = `Uploading ${done + 1} of ${files.length}: ${f.name}`;
      try {
        await uploadOne(f, kind);
        done++;
      } catch (err) {
        toast(f.name + ': ' + err.message);
      }
    }
    $('upload-progress').hidden = true;
    $('upload-status').textContent = done ? `Uploaded ${done} file${done > 1 ? 's' : ''}.` : '';
    e.target.value = '';
    await loadLibrary();
    await refresh();
  });

  // XHR (not fetch) so we can show upload progress.
  function uploadOne(file, kind) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', `/api/upload?kind=${kind}&name=${encodeURIComponent(file.name)}`);
      xhr.setRequestHeader('authorization', 'Bearer ' + token);
      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        $('upload-progress').hidden = false;
        $('upload-bar').style.width = (100 * ev.loaded / ev.total).toFixed(0) + '%';
      };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch (err) {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error || 'Upload failed (' + xhr.status + ')'));
      };
      xhr.onerror = () => reject(new Error('Network error'));
      xhr.send(file);
    });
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
