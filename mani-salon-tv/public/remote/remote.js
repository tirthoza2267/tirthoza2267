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
  let playlists = [];        // [{ id, name, items: [fileKey] }]
  let viewPl = '';           // playlist shown in the Songs tab ('' = all songs)
  try { viewPl = localStorage.getItem('maniViewPl') || ''; } catch (e) {}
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
    const src = s.activePlaylist ? s.activePlaylist.name : 'All songs';
    $('up-next').textContent = (s.queue.length ? 'Up next: ' + s.queue[0].title + (s.queue[0].artist ? ' — ' + s.queue[0].artist : '') : (s.nextUp ? 'Up next: ' + s.nextUp.title : 'Up next: ' + (s.shuffle ? 'shuffle' : 'in order'))) + ' · Playing from ' + src;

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
    const np = s.npMode || (s.showNowPlaying === false ? 'off' : 'brief');
    document.querySelectorAll('[data-np]').forEach((b) => b.classList.toggle('active', b.dataset.np === np));
    $('opt-shuffle').checked = !!s.shuffle;
    $('opt-samples').checked = !!s.includeSamples;
    fillSelect($('video-select'), 'video', s.video && s.video.id);
    fillSelect($('image-select'), 'image', s.image && s.image.id);

    renderCompat(tv, online);
    renderOffline(s, tv, online);
    $('tv-info').textContent = tv ? 'Last report: ' + new Date(tv.at).toLocaleString() + (tv.ua ? ' · ' + tv.ua : '') : '';

    renderLibrary();
  }

  function renderOffline(s, tv, online) {
    const hours = s.offlineHours === undefined ? 2 : s.offlineHours;
    document.querySelectorAll('[data-off]').forEach((b) => b.classList.toggle('active', Number(b.dataset.off) === hours));
    const o = tv && tv.offline;
    const gb = (b) => (b / 1073741824).toFixed(b >= 1073741824 ? 1 : 2) + ' GB';
    const mb = (b) => (b >= 1073741824 ? gb(b) : Math.round(b / 1048576) + ' MB');
    let rows;
    if (!tv) rows = [['⏳', 'Waiting for the TV to connect', '']];
    else if (!o || !o.supported) {
      rows = [['ℹ️', 'Not active on this screen', o && o.method ? o.method : 'Only the installed Samsung app can store files (not a web browser).']];
    } else {
      const upToDate = o.version && o.version === s.offlineVersion && !o.busy;
      rows = [
        [o.promo ? '✅' : '⏳', 'Promo video stored on the TV', o.promo ? 'yes: loops without internet' : 'not yet'],
        [o.songs ? '✅' : '⏳', `${o.songs} song${o.songs === 1 ? '' : 's'} stored`, `${mb(o.bytes)} on the TV` + (o.freeBytes ? ` · TV has ${gb(o.freeBytes)} free` : '')],
        [o.busy ? '⏳' : upToDate ? '✅' : hours === 0 ? '✅' : '⏳', o.busy ? 'Updating…' : upToDate || hours === 0 ? 'Up to date' : 'Will update shortly', o.busy || (o.syncedAt ? 'last updated ' + new Date(o.syncedAt).toLocaleString([], { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }) : '')],
      ];
      if (o.standalone) rows.unshift(['📴', 'TV is playing from the offline pack', 'the internet is down; it rejoins the remote automatically']);
      if (o.error) rows.push(['⚠️', 'Note', o.error]);
    }
    const html = rows.map(([icon, t, a]) => `<li><span aria-hidden="true">${icon}</span><div class="info"><div class="t">${escapeHtml(t)}</div><div class="a">${escapeHtml(a)}</div></div></li>`).join('');
    if ($('off-status').dataset.html !== html) { $('off-status').innerHTML = html; $('off-status').dataset.html = html; }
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
      ['Promo loops from TV memory (no data use)', tv.promoInMemory, tv.promoInMemory ? 'yes' : 'no: promo is streamed (over 100 MB, or still loading)'],
      ['Next song preloaded', tv.nextPreloaded, tv.nextPreloaded ? 'yes: a song change needs no internet' : 'not yet'],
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

  const LIST_LIMIT = 400;

  function renderLibrary() {
    const st = status && status.state;
    const cur = st && st.current;
    const active = st && st.activePlaylist ? st.activePlaylist.id : '';
    if (viewPl && !playlists.some((p) => p.id === viewPl)) viewPl = '';

    // playlist chips
    const chips = [{ id: '', name: 'All songs' }].concat(playlists).map((p) =>
      `<button class="chip${p.id === viewPl ? ' active' : ''}${p.id === active ? ' playing' : ''}" data-view="${escapeHtml(p.id)}" role="tab">${escapeHtml(p.name)}</button>`).join('') +
      '<button class="chip add" data-newpl="1">+ New playlist</button>';
    if ($('playlist-chips').dataset.html !== chips) { $('playlist-chips').innerHTML = chips; $('playlist-chips').dataset.html = chips; }

    const pl = playlists.find((p) => p.id === viewPl);
    const inPl = pl ? new Set(pl.items) : null;
    const allSongs = library.filter((i) => i.kind === 'music');
    const scoped = inPl ? allSongs.filter((i) => inPl.has(i.id)) : allSongs;
    const mins = scoped.reduce((a, t) => a + (t.duration || 0), 0) / 60;
    $('pl-name').textContent = pl ? pl.name : 'All songs';
    $('pl-meta').textContent = `${scoped.length} song${scoped.length === 1 ? '' : 's'}` + (mins >= 1 ? ` · about ${mins >= 90 ? (mins / 60).toFixed(1) + ' h' : Math.round(mins) + ' min'}` : '') + (viewPl === active ? ' · playing on the TV' : '');
    $('pl-play').textContent = viewPl === active ? 'Playing' : 'Play on TV';
    $('pl-play').disabled = viewPl === active || !scoped.length;
    $('pl-menu').hidden = !pl;

    const q = $('search').value.trim().toLowerCase();
    const songs = scoped.filter((i) => !q || (i.title + ' ' + i.artist).toLowerCase().includes(q));
    $('library-empty').hidden = !!songs.length;
    $('library-empty').textContent = pl && !scoped.length ? 'This playlist is empty. Use ⋯ on any song in “All songs”, or upload straight into it.' : 'No songs found.';
    $('library-more').hidden = songs.length <= LIST_LIMIT;
    $('library-more').textContent = `Showing ${LIST_LIMIT} of ${songs.length}. Search to find the rest.`;
    const html = songs.slice(0, LIST_LIMIT).map((t) => `
      <li class="${cur && cur.id === t.id ? 'playing' : ''}">
        <div class="info"><div class="t">${escapeHtml(t.title)}</div><div class="a">${escapeHtml(t.artist || (t.sample ? 'Sample' : ''))}</div></div>
        <button class="btn small" data-enqueue="${escapeHtml(t.id)}">+ Request</button>
        <button class="btn small ghost more" data-more="${escapeHtml(t.id)}" aria-label="More options">&#8943;</button>
      </li>`).join('');
    if ($('library-list').dataset.html !== html) { $('library-list').innerHTML = html; $('library-list').dataset.html = html; }

    // upload target
    const opts = '<option value="">None (library only)</option>' + playlists.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
    const sel = $('upload-playlist');
    if (sel.dataset.html !== opts) { const v = sel.value || viewPl; sel.innerHTML = opts; sel.dataset.html = opts; sel.value = playlists.some((p) => p.id === v) ? v : ''; }

    const files = library.filter((i) => !i.sample);
    const fhtml = files.length ? files.slice(0, LIST_LIMIT).map((f) => `
      <li>
        <div class="info"><div class="t">${escapeHtml(f.title)}</div><div class="a">${f.kind} · ${(f.size / 1048576).toFixed(1)} MB</div></div>
        <button class="btn small ghost" data-delete="${escapeHtml(f.id)}">Delete</button>
      </li>`).join('') + (files.length > LIST_LIMIT ? `<li class="muted">…and ${files.length - LIST_LIMIT} more</li>` : '') : '<li class="muted">No uploads yet.</li>';
    if ($('files-list').dataset.html !== fhtml) { $('files-list').innerHTML = fhtml; $('files-list').dataset.html = fhtml; }
  }

  // ------------------------------------------------------------- playlists + action sheet

  async function plApi(body, okMsg) {
    try {
      const r = await api('/api/playlist', { json: body });
      playlists = r.playlists;
      if (r.state && status) status.state = r.state;
      render();
      if (okMsg) toast(okMsg);
      return r;
    } catch (e) { toast(e.message); return null; }
  }

  function openSheet(title, sub, html) {
    $('sheet-title').textContent = title;
    $('sheet-sub').textContent = sub || '';
    $('sheet-body').innerHTML = html;
    $('sheet').hidden = false;
  }
  const closeSheet = () => { $('sheet').hidden = true; };
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet') || e.target.closest('[data-sheet-close]')) closeSheet(); });

  function songSheet(id) {
    const t = library.find((i) => i.id === id);
    if (!t) return;
    const pl = playlists.find((p) => p.id === viewPl);
    const btns = [
      `<button class="btn primary" data-sa="playnow">&#9654; Play now</button>`,
      `<button class="btn" data-sa="playnext">Play next</button>`,
      `<button class="btn" data-sa="enqueue">+ Add to requests</button>`,
      pl ? `<button class="btn" data-sa="plremove">Remove from “${escapeHtml(pl.name)}”</button>` : '',
      `<div class="sheet-label">Add to playlist</div>`,
      ...playlists.filter((p) => !p.items.includes(id)).map((p) => `<button class="btn" data-sa="pladd" data-pl="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`),
      `<button class="btn ghost" data-sa="plnew">+ New playlist with this song</button>`,
    ].join('');
    openSheet(t.title, t.artist, btns);
    $('sheet-body').onclick = async (e) => {
      const b = e.target.closest('[data-sa]');
      if (!b) return;
      const a = b.dataset.sa;
      closeSheet();
      if (a === 'playnow') control('playNow', { id }, 'Playing now');
      else if (a === 'playnext') control('playNext', { id }, 'Plays next');
      else if (a === 'enqueue') control('enqueue', { id }, 'Added to requests');
      else if (a === 'pladd') plApi({ action: 'add', id: b.dataset.pl, keys: [id] }, 'Added to playlist');
      else if (a === 'plremove') plApi({ action: 'remove', id: viewPl, keys: [id] }, 'Removed from playlist');
      else if (a === 'plnew') newPlaylist([id]);
    };
  }

  function newPlaylist(keys) {
    openSheet('New playlist', '', `<input id="pl-new-name" type="text" maxlength="60" placeholder="Playlist name, e.g. Morning chill" autocomplete="off">
      <button class="btn primary" id="pl-new-ok">Create</button>`);
    const input = $('pl-new-name');
    input.focus();
    const go = async () => {
      const name = input.value.trim();
      if (!name) return;
      closeSheet();
      const r = await plApi({ action: 'create', name, keys: keys || [] }, 'Playlist created');
      if (r && r.created) { viewPl = r.created; try { localStorage.setItem('maniViewPl', viewPl); } catch (e) {} render(); }
    };
    $('pl-new-ok').onclick = go;
    input.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }

  $('pl-play').addEventListener('click', () => plApi({ action: 'play', id: viewPl || null }, 'The TV now plays ' + (viewPl ? '“' + $('pl-name').textContent + '”' : 'all songs')));
  $('pl-menu').addEventListener('click', () => {
    const pl = playlists.find((p) => p.id === viewPl);
    if (!pl) return;
    openSheet(pl.name, `${pl.items.length} songs`, `<input id="pl-rename" type="text" maxlength="60" value="${escapeHtml(pl.name)}">
      <button class="btn" id="pl-rename-ok">Rename</button>
      <button class="btn ghost" id="pl-delete" style="color:var(--bad)">Delete playlist (songs stay in the library)</button>`);
    $('pl-rename-ok').onclick = () => { const n = $('pl-rename').value.trim(); if (n) { closeSheet(); plApi({ action: 'rename', id: pl.id, name: n }, 'Renamed'); } };
    $('pl-delete').onclick = () => { if (confirm('Delete the playlist “' + pl.name + '”? The songs stay in the library.')) { closeSheet(); viewPl = ''; plApi({ action: 'delete', id: pl.id }, 'Playlist deleted'); } };
  });

  // ------------------------------------------------------------- events

  document.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el) return;
    const d = el.dataset;
    if (el.closest('#sheet')) return; // handled by the sheet
    if (d.action) control(d.action, {}, d.action === 'reloadTv' ? 'Reloading TV page…' : d.action === 'restart' ? 'Restarting song' : undefined);
    else if (d.enqueue) control('enqueue', { id: d.enqueue }, 'Added to requests');
    else if (d.playnow) control('playNow', { id: d.playnow }, 'Playing now');
    else if (d.remove) control('dequeue', { qid: d.remove });
    else if (d.up) control('moveUp', { qid: d.up });
    else if (d.display) control('display', { value: d.display });
    else if (d.np) control('npMode', { value: d.np });
    else if (d.off !== undefined) control('offlineHours', { value: Number(d.off) }, Number(d.off) ? 'The TV will keep ' + (d.off === '99' ? 'the whole playlist' : d.off + ' h of songs') + ' offline' : 'Offline pack turned off');
    else if (d.live) { const st = (status.state.liveStreams || []).find((x) => x.id === d.live); if (st) control('liveStart', { url: st.url, title: st.title }, 'Starting ' + st.title); }
    else if (d.forget) control('liveForget', { id: d.forget });
    else if (d.delete) deleteFile(d.delete);
    else if (d.view !== undefined) { viewPl = d.view; try { localStorage.setItem('maniViewPl', viewPl); } catch (er) {} $('search').value = ''; renderLibrary(); }
    else if (d.newpl) newPlaylist([]);
    else if (d.more) songSheet(d.more);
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
  const LIMITS_MB = { music: 1024, video: 1024, image: 25 };
  const PARALLEL_SMALL = 2; // two songs at a time; large files go one at a time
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

  // Upload one file in parts. `job` receives progress: job.sent (bytes), job.note (text).
  async function uploadFile(file, kind, playlistId, job) {
    if (file.size > LIMITS_MB[kind] * MB) throw new Error(`larger than ${LIMITS_MB[kind] >= 1024 ? LIMITS_MB[kind] / 1024 + ' GB' : LIMITS_MB[kind] + ' MB'}`);
    const rk = resumeKey(file, kind);
    const note = (t) => { job.note = t; paintUploads(); };

    const start = await withRetry('start', () => send('POST', '/api/upload/start', { kind, name: file.name, size: file.size, playlistId, duration: job.duration || 0, resumeId: store.get(rk) || '' }), note);
    store.set(rk, start.id);
    job.uploadId = start.id;
    const partSize = start.partSize;
    const received = new Set(start.received);
    const partBytes = (i) => Math.min(partSize, file.size - i * partSize);
    let doneBytes = 0;
    received.forEach((i) => { doneBytes += partBytes(i); });
    job.resumed = start.resumed && doneBytes > 0;
    job.sent = doneBytes;
    note(job.resumed ? 'resumed' : 'uploading');

    for (let i = 0; i < start.parts; i++) {
      if (received.has(i)) continue;
      const blob = file.slice(i * partSize, i * partSize + partBytes(i));
      await withRetry(`part ${i + 1} of ${start.parts}`, () => send('PUT', `/api/upload/part?id=${start.id}&index=${i}`, blob, (loaded) => { job.sent = doneBytes + loaded; paintUploads(); }), note);
      doneBytes += partBytes(i);
      received.add(i);
      job.sent = doneBytes;
      note(job.resumed ? 'resumed' : 'uploading');
    }

    note('finishing');
    let fin;
    try {
      fin = await withRetry('finish', () => send('POST', '/api/upload/finish', { id: start.id }), note);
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

  // ---- bulk upload queue: hundreds of songs, two at a time; big files one at a time.
  let jobs = [];        // { file, kind, playlistId, state: 'waiting'|'active'|'done'|'failed', sent, note, error }
  let stopAfter = false;
  let t0 = 0, bytesAtStart = 0;

  function paintUploads() {
    if (!jobs.length) return;
    const total = jobs.reduce((a, j) => a + j.file.size, 0);
    const sent = jobs.reduce((a, j) => a + (j.state === 'done' ? j.file.size : j.sent || 0), 0);
    const nDone = jobs.filter((j) => j.state === 'done').length;
    const nFail = jobs.filter((j) => j.state === 'failed').length;
    const active = jobs.filter((j) => j.state === 'active');
    const speed = (sent - bytesAtStart) / Math.max(1, (Date.now() - t0) / 1000);
    const left = speed > 50000 ? Math.round((total - sent) / speed) : 0;
    const pct = total ? (100 * sent) / total : 0;
    setProgress(uploading ? Math.min(pct, 99.9) : pct,
      uploading
        ? `${fmtMB(sent)} of ${fmtMB(total)}` + (left > 5 ? ` · about ${left >= 90 ? Math.round(left / 60) + ' min' : left + ' s'} left` : '') +
          (active.length ? ` · ${active.map((j) => j.file.name + (j.resumed ? ' (resumed)' : '') + (j.note && !/^(uploading|resumed)$/.test(j.note) ? ' (' + j.note + ')' : '')).join(', ')}` : '')
        : (nDone === jobs.length ? `Uploaded ${nDone} file${nDone > 1 ? 's' : ''}.` : `Uploaded ${nDone} of ${jobs.length} files` + (nFail ? ` · ${nFail} failed` : '') + '.'));
    $('upload-summary').hidden = jobs.length < 2 && !nFail;
    $('upload-counts').textContent = `${nDone} done · ${active.length} uploading · ${jobs.filter((j) => j.state === 'waiting').length} waiting` + (nFail ? ` · ${nFail} failed` : '');
    $('upload-retry').hidden = uploading || !nFail;
    $('upload-stop').hidden = !uploading || jobs.length < 2;
    if (jobs.length > 1) {
      $('upload-list').hidden = false;
      // Show active + failed first, then waiting, then done (keeps the list useful for 300 files).
      const order = { active: 0, failed: 1, waiting: 2, done: 3 };
      const shown = jobs.slice().sort((a, b) => order[a.state] - order[b.state]).slice(0, 60);
      const html = shown.map((j) => {
        const pct = Math.floor((100 * (j.state === 'done' ? j.file.size : j.sent || 0)) / j.file.size);
        const txt = j.state === 'done' ? '✓ uploaded' : j.state === 'failed' ? '✕ ' + j.error : j.state === 'active' ? `${pct}%${j.note && j.note !== 'uploading' ? ' · ' + j.note : ''}` : 'waiting';
        return `<li><div class="info"><div class="t">${escapeHtml(j.file.name)}</div><div class="a ${j.state === 'failed' ? 'err' : j.state === 'done' ? 'ok' : ''}">${escapeHtml(txt)} · ${fmtMB(j.file.size)}</div></div></li>`;
      }).join('') + (jobs.length > 60 ? `<li class="muted">…${jobs.length - 60} more</li>` : '');
      if ($('upload-list').dataset.html !== html) { $('upload-list').innerHTML = html; $('upload-list').dataset.html = html; }
    }
  }

  async function runQueue() {
    if (uploading) return;
    uploading = true;
    stopAfter = false;
    $('upload-files').disabled = true;
    keepAwake(true);
    t0 = Date.now();
    bytesAtStart = jobs.reduce((a, j) => a + (j.state === 'done' ? j.file.size : 0), 0);
    paintUploads();
    const next = () => jobs.find((j) => j.state === 'waiting');
    const worker = async (big) => {
      for (;;) {
        if (stopAfter) return;
        const j = next();
        if (!j) return;
        // A file over 64 MB runs alone so it gets the whole connection.
        if (!big && j.file.size > 64 * MB && jobs.some((x) => x.state === 'active')) { await sleep(500); continue; }
        j.state = 'active';
        j.sent = 0;
        paintUploads();
        try {
          if (j.kind === 'video') await describeVideoNote(j.file);
          if (j.kind === 'music') j.duration = await audioDuration(j.file);
          await uploadFile(j.file, j.kind, j.playlistId, j);
          j.state = 'done';
          j.sent = j.file.size;
        } catch (err) {
          if (/log in/i.test(err.message)) { j.state = 'failed'; j.error = err.message; stopAfter = true; return; }
          j.state = 'failed';
          j.error = err.message;
        }
        paintUploads();
        if (j.state === 'done' && jobs.filter((x) => x.state === 'done').length % 20 === 0) loadLibrary(); // keep the library fresh during long bulk uploads
      }
    };
    const n = jobs.filter((j) => j.state === 'waiting').every((j) => j.file.size <= 64 * MB) ? PARALLEL_SMALL : 1;
    await Promise.all(Array.from({ length: n }, (_, i) => worker(i === 0)));
    uploading = false;
    keepAwake(false);
    $('upload-files').disabled = false;
    paintUploads();
    const failed = jobs.filter((j) => j.state === 'failed').length;
    if (!failed && jobs.some((j) => j.kind === 'video')) $('upload-status').textContent += ' The TV switches to the new video within a few seconds.';
    if (failed) toast(`${failed} file${failed > 1 ? 's' : ''} failed. Tap “Retry failed”.`);
    await loadLibrary();
    await refresh();
  }

  // Song length (for playlist hours); read from the file's header on the phone, no upload needed.
  function audioDuration(file) {
    return new Promise((resolve) => {
      const a = document.createElement('audio');
      const url = URL.createObjectURL(file);
      let done = false;
      const finish = (d) => { if (done) return; done = true; URL.revokeObjectURL(url); a.removeAttribute('src'); resolve(d > 0 && isFinite(d) ? d : 0); };
      a.preload = 'metadata';
      a.onloadedmetadata = () => finish(a.duration);
      a.onerror = () => finish(0);
      setTimeout(() => finish(0), 4000);
      a.src = url;
    });
  }

  const notes = [];
  async function describeVideoNote(f) {
    const info = await describeVideo(f);
    if (!info || !(info.sec > 0)) return;
    const mbps = (f.size * 8) / info.sec / 1e6;
    notes.push(`${f.name}: ${info.w}×${info.h}, ${Math.floor(info.sec / 60)}:${String(Math.round(info.sec % 60)).padStart(2, '0')}, about ${mbps.toFixed(1)} Mbps` +
      (mbps > 25 ? ' (high bitrate: if it stutters on the TV, use HandBrake "Fast 1080p30")' : ''));
    $('upload-note').textContent = notes.slice(-3).join(' · ');
    $('upload-note').hidden = false;
  }

  $('upload-files').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length || uploading) return;
    const kind = $('upload-kind').value;
    const playlistId = kind === 'music' ? $('upload-playlist').value : '';
    // A new batch replaces finished/failed rows from the previous one.
    jobs = jobs.filter((j) => j.state === 'waiting' || j.state === 'active');
    for (const file of files) jobs.push({ file, kind, playlistId, state: 'waiting', sent: 0, note: '' });
    runQueue();
  });
  $('upload-kind').addEventListener('change', (e) => { $('upload-pl-row').hidden = e.target.value !== 'music'; });
  $('upload-retry').addEventListener('click', () => {
    jobs.forEach((j) => { if (j.state === 'failed') { j.state = 'waiting'; j.error = ''; } });
    runQueue();
  });
  $('upload-stop').addEventListener('click', () => { stopAfter = true; toast('Stopping after the current file(s). Pick the files again later to continue.'); });

  // Warn before closing the page mid-upload (the upload can still be resumed later).
  window.addEventListener('beforeunload', (e) => { if (uploading) { e.preventDefault(); e.returnValue = ''; } });

  // Storage meter (free plan: 5 GB total; the app keeps 0.4 GB spare).
  const GB = 1024 * MB;
  async function loadStorage() {
    try {
      const st = await api('/api/storage');
      const used = st.used;
      const free = Math.max(0, st.budget - used);
      $('storage-bar').style.width = Math.min(100, (100 * used) / st.budget).toFixed(1) + '%';
      $('storage-text').textContent = `${(free / GB).toFixed(2)} GB free of ${(st.budget / GB).toFixed(1)} GB`;
      const hours128 = free / (128000 / 8) / 3600; // hours of 128 kbps music that would still fit
      $('storage-detail').textContent = `${st.files} files use ${(st.bytes / GB).toFixed(2)} GB · room for about ${Math.floor(hours128)} more hours of music at 128 kbps` +
        (st.trashBytes ? ` · ${fmtMB(st.trashBytes)} being cleaned up` : '');
      $('pending-row').hidden = !st.pendingUploads;
      $('pending-text').textContent = `${st.pendingUploads} unfinished upload${st.pendingUploads > 1 ? 's' : ''} (${fmtMB(st.pendingBytes)} reserved; removed automatically after 24 h)`;
    } catch (e) { /* ignore */ }
  }
  $('pending-discard').addEventListener('click', async () => {
    if (uploading) { toast('Wait for the current upload to finish first.'); return; }
    if (!confirm('Discard all unfinished uploads? You would have to upload those files again from the start.')) return;
    try { await api('/api/upload/cancel', { json: { all: true } }); toast('Discarded'); loadStorage(); } catch (e) { toast(e.message); }
  });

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
      const lib = await api('/api/library');
      library = lib.items;
      playlists = lib.playlists || [];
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
