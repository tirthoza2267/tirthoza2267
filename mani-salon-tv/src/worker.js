// Mani Salon TV — Cloudflare Worker (API + media streaming).
//
// Static pages (TV player at "/", phone remote at "/remote/") are served by Workers
// Static Assets for free and never reach this code. This Worker only handles:
//   /api/*    JSON API (TV polling, phone remote control, uploads)
//   /media/*  R2 objects streamed with HTTP Range support (needed by TV video/audio decoders)
//
// All shared state lives in ONE small JSON object in R2 ("sys/state.json"). There is no
// database and no always-on server: the TV polls, the phone writes, R2 is the source of truth.
//
// Command guard (idea borrowed from RiffPlayer Connect's songId check, not its code): every
// track the TV is told to play carries a play number `n`. The TV reports "ended n"; the server
// only advances if n is still current, so a stale or duplicate report can never skip a song.

const STATE_KEY = 'sys/state.json';
const LIBRARY_KEY = 'sys/library.json';
const TV_KEY = 'sys/tv.json';
const TOKEN_DAYS = 90;
const MAX_HISTORY = 30;
const MAX_QUEUE = 200;

const KINDS = {
  music: { prefix: 'music/', exts: ['mp3', 'm4a', 'aac'] },
  video: { prefix: 'video/', exts: ['mp4'] },
  image: { prefix: 'image/', exts: ['jpg', 'jpeg', 'png'] },
};

const CONTENT_TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', mp4: 'video/mp4',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
};

// Bundled prototype media (served free from static assets, no R2 needed to try it out).
const SAMPLES = [
  { id: 'sample:track1', kind: 'music', title: 'Sample Track One', artist: 'Prototype', url: '/samples/track1.mp3', sample: true },
  { id: 'sample:track2', kind: 'music', title: 'Sample Track Two', artist: 'Prototype', url: '/samples/track2.mp3', sample: true },
  { id: 'sample:promo', kind: 'video', title: 'Sample promo video', url: '/samples/promo.mp4', sample: true },
  { id: 'sample:image', kind: 'image', title: 'Sample promo image', url: '/samples/slide1.jpg', sample: true },
];

function defaultState() {
  return {
    rev: 1,
    playSeq: 0,
    playing: true,
    volume: 0.8,
    shuffle: true,
    includeSamples: true,
    showNowPlaying: true,
    display: 'video', // 'video' | 'image'
    video: { id: 'sample:promo', url: '/samples/promo.mp4', title: 'Sample promo video' },
    image: { id: 'sample:image', url: '/samples/slide1.jpg', title: 'Sample promo image' },
    current: null, // { n, id, title, artist, url }
    queue: [], // [{ qid, id, title, artist, url }]
    history: [], // track ids, most recent last
    cmd: { seq: 0, type: '' }, // one-shot TV commands: 'restart' | 'reload'
    updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------- helpers

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    // CORS "*" is safe here: auth uses a Bearer token, never cookies. Needed by the installed
    // Tizen app, whose pages are loaded from the app package rather than this domain.
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
      ...extra,
    },
  });
}

function errorJson(message, status = 400) {
  return json({ error: message }, status);
}

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function mediaUrl(key) {
  return '/media/' + key.split('/').map(encodeURIComponent).join('/');
}

// "Artist - Title.mp3" -> { artist, title }; anything else -> { title: filename }
function parseName(filename) {
  const base = filename.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim();
  const i = base.indexOf(' - ');
  if (i > 0) return { artist: base.slice(0, i).trim(), title: base.slice(i + 3).trim() };
  return { artist: '', title: base };
}

function sanitizeFilename(name) {
  return String(name || '')
    .replace(/[\\/]+/g, ' ')
    .replace(/[^\p{L}\p{N} .,'()&!_+-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

function trackRef(item) {
  return { id: item.id, title: item.title, artist: item.artist || '', url: item.url };
}

// ---------------------------------------------------------------- R2 JSON storage

async function readJson(env, key) {
  const obj = await env.MEDIA.get(key);
  if (!obj) return { data: null, etag: null };
  return { data: await obj.json(), etag: obj.etag };
}

async function getState(env) {
  const { data, etag } = await readJson(env, STATE_KEY);
  return { state: data ? { ...defaultState(), ...data } : defaultState(), etag };
}

// Read-modify-write with optimistic concurrency (R2 conditional put), so a TV report and a
// phone command arriving at the same moment cannot overwrite each other.
async function updateState(env, mutate) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { state, etag } = await getState(env);
    const result = await mutate(state);
    if (result === false) return state; // no change
    state.rev = (state.rev || 0) + 1;
    state.updatedAt = Date.now();
    const opts = { httpMetadata: { contentType: 'application/json' } };
    if (etag) opts.onlyIf = { etagMatches: etag }; // very first write is unconditional
    const put = await env.MEDIA.put(STATE_KEY, JSON.stringify(state), opts);
    if (put) return state;
  }
  throw new Error('State is busy, please try again');
}

async function getLibrary(env) {
  const { data } = await readJson(env, LIBRARY_KEY);
  if (data && Array.isArray(data.items)) return data.items;
  return rebuildLibrary(env);
}

// Listing R2 is a (free-tier-limited) Class A operation, so we only do it after uploads/deletes
// and cache the result in sys/library.json, which every other request reads instead.
async function rebuildLibrary(env) {
  const items = [];
  for (const kind of Object.keys(KINDS)) {
    let cursor;
    do {
      const page = await env.MEDIA.list({ prefix: KINDS[kind].prefix, cursor, limit: 1000 });
      for (const o of page.objects) {
        const file = o.key.slice(KINDS[kind].prefix.length);
        if (!KINDS[kind].exts.includes(extOf(file))) continue;
        const meta = o.customMetadata || {};
        const parsed = parseName(file);
        items.push({
          id: o.key,
          kind,
          title: meta.title || parsed.title,
          artist: meta.artist || parsed.artist,
          url: mediaUrl(o.key),
          size: o.size,
          uploaded: o.uploaded ? new Date(o.uploaded).getTime() : 0,
        });
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  items.sort((a, b) => (a.artist + a.title).localeCompare(b.artist + b.title));
  await env.MEDIA.put(LIBRARY_KEY, JSON.stringify({ items, builtAt: Date.now() }), {
    httpMetadata: { contentType: 'application/json' },
  });
  return items;
}

function fullLibrary(state, uploaded) {
  const samples = SAMPLES.filter((s) => s.kind !== 'music' || state.includeSamples);
  return uploaded.concat(samples);
}

function musicOf(state, uploaded) {
  return fullLibrary(state, uploaded).filter((i) => i.kind === 'music');
}

// ---------------------------------------------------------------- playlist logic

function setCurrent(state, item) {
  if (state.current && state.current.id) {
    state.history.push(state.current.id);
    if (state.history.length > MAX_HISTORY) state.history = state.history.slice(-MAX_HISTORY);
  }
  state.playSeq = (state.playSeq || 0) + 1;
  state.current = item ? { n: state.playSeq, ...trackRef(item) } : null;
}

function pickNext(state, music) {
  if (state.queue.length) {
    const q = state.queue.shift();
    return q;
  }
  if (!music.length) return null;
  if (state.shuffle) {
    // Avoid repeating recently played songs (as many as the library allows).
    const avoid = new Set(state.history.slice(-Math.min(10, music.length - 1)));
    if (state.current) avoid.add(state.current.id);
    let pool = music.filter((m) => !avoid.has(m.id));
    // Fall back to "anything except the current song", and only then to the whole library.
    if (!pool.length) pool = music.filter((m) => !state.current || m.id !== state.current.id);
    if (!pool.length) pool = music;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  const idx = state.current ? music.findIndex((m) => m.id === state.current.id) : -1;
  return music[(idx + 1) % music.length];
}

function advance(state, music) {
  setCurrent(state, pickNext(state, music));
}

// Make sure there is always something to play and the promo video/image still exist.
function ensurePlayable(state, uploaded) {
  let changed = false;
  const lib = fullLibrary(state, uploaded);
  const music = lib.filter((i) => i.kind === 'music');
  if (!state.current) {
    if (music.length) {
      advance(state, music);
      changed = true;
    }
  }
  for (const kind of ['video', 'image']) {
    if (!state[kind] || !lib.some((i) => i.id === state[kind].id)) {
      const first = lib.find((i) => i.kind === kind && !i.sample) || lib.find((i) => i.kind === kind);
      state[kind] = first ? { id: first.id, url: first.url, title: first.title } : null;
      changed = true;
    }
  }
  return changed;
}

// What the TV needs — kept small because the TV polls it every few seconds.
function tvView(state) {
  return {
    rev: state.rev,
    playing: state.playing,
    volume: state.volume,
    showNowPlaying: state.showNowPlaying,
    display: state.display,
    video: state.video,
    image: state.image,
    current: state.current,
    upNext: state.queue[0] ? { title: state.queue[0].title, artist: state.queue[0].artist } : null,
    cmd: state.cmd,
    serverTime: Date.now(),
  };
}

// ---------------------------------------------------------------- auth

const enc = new TextEncoder();

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Token = "<expiryMs>.<hmac>". Signed with the password itself (plus an optional extra secret),
// so changing REMOTE_PASSWORD instantly logs out every phone.
function signingSecret(env) {
  return 'mani-salon-tv:' + env.REMOTE_PASSWORD + ':' + (env.SESSION_SECRET || '');
}

async function makeToken(env) {
  const exp = String(Date.now() + TOKEN_DAYS * 864e5);
  return exp + '.' + (await hmacHex(signingSecret(env), exp));
}

async function isAuthed(request, env) {
  if (!env.REMOTE_PASSWORD) return false;
  const h = request.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [exp, sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return timingSafeEqualStr(sig, await hmacHex(signingSecret(env), exp));
}

// ---------------------------------------------------------------- media streaming

async function serveMedia(request, env, key) {
  const prefixOk = Object.values(KINDS).some((k) => key.startsWith(k.prefix));
  if (!prefixOk || key.includes('..')) return new Response('Not found', { status: 404 });

  const headers = new Headers();
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'public, max-age=86400');
  headers.set('access-control-allow-origin', '*');

  if (request.method === 'HEAD') {
    const head = await env.MEDIA.head(key);
    if (!head) return new Response(null, { status: 404 });
    head.writeHttpMetadata(headers);
    headers.set('etag', head.httpEtag);
    headers.set('content-length', String(head.size));
    return new Response(null, { status: 200, headers });
  }

  let obj;
  try {
    obj = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  } catch (e) {
    const head = await env.MEDIA.head(key);
    return new Response('Range not satisfiable', {
      status: 416,
      headers: { 'content-range': 'bytes */' + (head ? head.size : 0) },
    });
  }
  if (!obj) return new Response('Not found', { status: 404 });
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });

  const size = obj.size;
  const r = obj.range;
  if (r && request.headers.has('range')) {
    let start, end;
    if ('suffix' in r && r.suffix !== undefined) {
      start = Math.max(0, size - r.suffix);
      end = size - 1;
    } else {
      start = r.offset || 0;
      end = r.length !== undefined ? start + r.length - 1 : size - 1;
    }
    headers.set('content-range', `bytes ${start}-${end}/${size}`);
    headers.set('content-length', String(end - start + 1));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('content-length', String(size));
  return new Response(obj.body, { status: 200, headers });
}

// ---------------------------------------------------------------- remote control actions

async function control(env, body) {
  const action = body && body.action;
  const uploaded = ['next', 'prev', 'playNow', 'enqueue', 'playNext', 'setVideo', 'setImage', 'includeSamples', 'shuffle'].includes(action)
    ? await getLibrary(env)
    : [];
  return updateState(env, (s) => {
    const lib = fullLibrary(s, uploaded);
    const music = lib.filter((i) => i.kind === 'music');
    const find = (id) => lib.find((i) => i.id === id);
    switch (action) {
      case 'play': s.playing = true; break;
      case 'pause': s.playing = false; break;
      case 'toggle': s.playing = !s.playing; break;
      case 'next': advance(s, music); s.playing = true; break;
      case 'prev': {
        const prevId = s.history.pop();
        const prev = prevId && find(prevId);
        if (prev) {
          s.playSeq++;
          s.current = { n: s.playSeq, ...trackRef(prev) };
        } else {
          s.cmd = { seq: s.cmd.seq + 1, type: 'restart' };
        }
        s.playing = true;
        break;
      }
      case 'restart': s.cmd = { seq: s.cmd.seq + 1, type: 'restart' }; break;
      case 'reloadTv': s.cmd = { seq: s.cmd.seq + 1, type: 'reload' }; break;
      case 'volume': {
        const v = Number(body.value);
        if (!(v >= 0 && v <= 1)) throw new Error('Volume must be 0..1');
        s.volume = Math.round(v * 100) / 100;
        break;
      }
      case 'playNow': {
        const t = find(body.id);
        if (!t || t.kind !== 'music') throw new Error('Song not found');
        setCurrent(s, t);
        s.playing = true;
        break;
      }
      case 'enqueue':
      case 'playNext': {
        const t = find(body.id);
        if (!t || t.kind !== 'music') throw new Error('Song not found');
        if (s.queue.length >= MAX_QUEUE) throw new Error('Queue is full');
        const q = { qid: crypto.randomUUID().slice(0, 8), ...trackRef(t) };
        if (action === 'playNext') s.queue.unshift(q);
        else s.queue.push(q);
        break;
      }
      case 'dequeue': {
        const before = s.queue.length;
        s.queue = s.queue.filter((q) => q.qid !== body.qid);
        if (s.queue.length === before) return false;
        break;
      }
      case 'moveUp': {
        const i = s.queue.findIndex((q) => q.qid === body.qid);
        if (i <= 0) return false;
        const [q] = s.queue.splice(i, 1);
        s.queue.splice(i - 1, 0, q);
        break;
      }
      case 'clearQueue': s.queue = []; break;
      case 'shuffle': s.shuffle = !!body.value; break;
      case 'includeSamples': s.includeSamples = !!body.value; ensurePlayable(s, uploaded); break;
      case 'showNowPlaying': s.showNowPlaying = !!body.value; break;
      case 'display':
        if (body.value !== 'video' && body.value !== 'image') throw new Error('Bad display mode');
        s.display = body.value;
        break;
      case 'setVideo':
      case 'setImage': {
        const kind = action === 'setVideo' ? 'video' : 'image';
        const t = find(body.id);
        if (!t || t.kind !== kind) throw new Error('Not found');
        s[kind] = { id: t.id, url: t.url, title: t.title };
        break;
      }
      default:
        throw new Error('Unknown action');
    }
  });
}

// ---------------------------------------------------------------- router

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, HEAD, POST, PUT, OPTIONS',
          'access-control-allow-headers': 'content-type, authorization, range',
          'access-control-max-age': '86400',
        },
      });
    }

    try {
      if (path.startsWith('/media/') && (method === 'GET' || method === 'HEAD')) {
        const key = path.slice(7).split('/').map(decodeURIComponent).join('/');
        return serveMedia(request, env, key);
      }

      if (!path.startsWith('/api/')) return new Response('Not found', { status: 404 });

      // ---- TV endpoints (public, read-mostly; the TV link must be easy to type on a TV remote)
      if (path === '/api/tv/state' && method === 'GET') {
        let { state } = await getState(env);
        if (!state.current) {
          const uploaded = await getLibrary(env);
          state = await updateState(env, (s) => (ensurePlayable(s, uploaded) ? undefined : false));
        }
        return json(tvView(state));
      }

      if (path === '/api/tv/ended' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const n = Number(body.n);
        const uploaded = await getLibrary(env);
        const state = await updateState(env, (s) => {
          if (!s.current || s.current.n !== n) return false; // stale report: ignore
          advance(s, musicOf(s, uploaded));
        });
        return json(tvView(state));
      }

      if (path === '/api/tv/heartbeat' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const tv = {
          at: Date.now(),
          n: Number(body.n) || 0,
          position: Number(body.position) || 0,
          duration: Number(body.duration) || 0,
          audioPaused: !!body.audioPaused,
          videoOk: body.videoOk !== false,
          needsStart: !!body.needsStart,
          errors: Array.isArray(body.errors) ? body.errors.slice(-5).map((e) => String(e).slice(0, 200)) : [],
          ua: String(request.headers.get('user-agent') || '').slice(0, 200),
          uptime: Number(body.uptime) || 0,
          bothPlayingSec: Number(body.bothPlayingSec) || 0,
          autoplayWorked: !!body.autoplayWorked,
          platform: body.platform && typeof body.platform === 'object'
            ? {
                mode: String(body.platform.mode || '').slice(0, 20),
                tizen: String(body.platform.tizen || '').slice(0, 20),
                model: String(body.platform.model || '').slice(0, 40),
                firmware: String(body.platform.firmware || '').slice(0, 60),
              }
            : null,
          engine: String(body.engine || '').slice(0, 200),
        };
        await env.MEDIA.put(TV_KEY, JSON.stringify(tv), { httpMetadata: { contentType: 'application/json' } });
        return json({ ok: true });
      }

      // ---- login
      if (path === '/api/login' && method === 'POST') {
        if (!env.REMOTE_PASSWORD) return errorJson('The REMOTE_PASSWORD secret has not been set yet.', 503);
        const body = await request.json().catch(() => ({}));
        if (!timingSafeEqualStr(String(body.password || ''), env.REMOTE_PASSWORD)) {
          await new Promise((r) => setTimeout(r, 800)); // slow down guessing
          return errorJson('Wrong password', 401);
        }
        return json({ token: await makeToken(env) });
      }

      // ---- everything below requires the remote password
      if (!(await isAuthed(request, env))) return errorJson('Please log in', 401);

      if (path === '/api/remote/status' && method === 'GET') {
        const [{ state }, tvRes] = await Promise.all([getState(env), readJson(env, TV_KEY)]);
        return json({ state, tv: tvRes.data, now: Date.now() });
      }

      if (path === '/api/library' && method === 'GET') {
        const [{ state }, uploaded] = await Promise.all([getState(env), getLibrary(env)]);
        return json({ items: fullLibrary(state, uploaded) });
      }

      if (path === '/api/control' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        try {
          const state = await control(env, body);
          return json({ state });
        } catch (e) {
          return errorJson(e.message || 'Failed');
        }
      }

      if (path === '/api/upload' && method === 'PUT') {
        const kind = url.searchParams.get('kind');
        if (!KINDS[kind]) return errorJson('Unknown upload type');
        const filename = sanitizeFilename(url.searchParams.get('name'));
        const ext = extOf(filename);
        if (!filename || !KINDS[kind].exts.includes(ext)) {
          return errorJson('Allowed ' + kind + ' file types: ' + KINDS[kind].exts.join(', '));
        }
        if (!request.body) return errorJson('Empty upload');
        const key = KINDS[kind].prefix + filename;
        await env.MEDIA.put(key, request.body, {
          httpMetadata: { contentType: CONTENT_TYPES[ext] || 'application/octet-stream' },
        });
        const items = await rebuildLibrary(env);
        // First real promo video/image replaces the sample automatically.
        if (kind !== 'music') {
          const item = items.find((i) => i.id === key);
          await updateState(env, (s) => {
            if (s[kind] && !String(s[kind].id).startsWith('sample:')) return false;
            s[kind] = { id: item.id, url: item.url, title: item.title };
          });
        }
        return json({ ok: true, id: key });
      }

      if (path === '/api/library/delete' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const id = String(body.id || '');
        if (!Object.values(KINDS).some((k) => id.startsWith(k.prefix))) return errorJson('Cannot delete this item');
        await env.MEDIA.delete(id);
        const items = await rebuildLibrary(env);
        await updateState(env, (s) => {
          const before = JSON.stringify([s.queue, s.video, s.image, s.current]);
          s.queue = s.queue.filter((q) => q.id !== id);
          ensurePlayable(s, items);
          if (JSON.stringify([s.queue, s.video, s.image, s.current]) === before) return false;
        });
        return json({ ok: true });
      }

      if (path === '/api/library/rescan' && method === 'POST') {
        const items = await rebuildLibrary(env);
        return json({ ok: true, count: items.length });
      }

      return errorJson('Not found', 404);
    } catch (e) {
      return errorJson(e.message || 'Server error', 500);
    }
  },
};
