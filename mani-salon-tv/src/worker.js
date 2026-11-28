// Mani Salon TV — Cloudflare Worker + Durable Object (API, state, media storage/streaming).
//
// Everything runs on the Workers FREE plan with no payment method:
//   * Pages (TV player "/", phone remote "/remote/") are embedded in the Worker (src/static.generated.js).
//   * One Durable Object ("salon") holds the playlist state in memory + SQLite, and stores every
//     uploaded song / video / image as 1 MB chunks in its SQLite storage (5 GB free).
//   * /media/* streams those chunks with HTTP Range support (TV decoders need it).
// No R2, no KV, no database server: nothing to pay for and nothing to keep running.
//
// Command guard (idea from RiffPlayer Connect's songId check, no code copied): every track the
// TV is told to play carries a play number `n`. The TV reports "ended n"; the server only
// advances if n is still current, so a stale or duplicate report can never skip a song.

import { DurableObject } from 'cloudflare:workers';
import STATIC from './static.generated.js';

const TOKEN_DAYS = 90;
const MAX_HISTORY = 30;
const MAX_QUEUE = 200;
const MAX_LIVE_URL = 500;
const CHUNK = 1024 * 1024; // 1 MB per SQLite row (row limit is 2 MB)
const MB = 1024 * 1024;
const MAX_SINGLE_UPLOAD = 95 * MB; // one-request uploads (sample seeding); Cloudflare caps a request body at 100 MB
// Large files are uploaded in parts (resumable). Each part is one request well under 100 MB.
const PART_SIZE = 8 * MB; // must be a multiple of CHUNK
const PART_CHUNKS = PART_SIZE / CHUNK;
const MAX_BYTES = { music: 1024 * MB, video: 1024 * MB, image: 25 * MB };
// Free plan: 5 GB of Durable Object storage in total. Keep headroom for state and SQLite overhead.
const STORAGE_BUDGET = 4.6 * 1024 * MB;
const UPLOAD_TTL = 24 * 3600 * 1000; // unfinished uploads are discarded after 24 h (by the alarm)
const MAX_PLAYLISTS = 50;

const KINDS = {
  music: { prefix: 'music/', exts: ['mp3', 'm4a', 'aac'] },
  video: { prefix: 'video/', exts: ['mp4'] },
  image: { prefix: 'image/', exts: ['jpg', 'jpeg', 'png'] },
};
const CONTENT_TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', mp4: 'video/mp4',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
};

// Prototype media: uploaded once at deploy time by scripts/deploy.sh (stored like any upload,
// under the samples/ prefix, so no extra hosting is involved).
const SAMPLES = [
  { id: 'samples/track1.mp3', kind: 'music', title: 'Sample Track One', artist: 'Prototype', sample: true },
  { id: 'samples/track2.mp3', kind: 'music', title: 'Sample Track Two', artist: 'Prototype', sample: true },
  { id: 'samples/promo.mp4', kind: 'video', title: 'Sample promo video', sample: true },
  { id: 'samples/slide1.jpg', kind: 'image', title: 'Sample promo image', sample: true },
].map((s) => ({ ...s, url: mediaUrl(s.id) }));

function defaultState() {
  return {
    rev: 1,
    playSeq: 0,
    playing: true,
    volume: 0.8,
    shuffle: true,
    includeSamples: true,
    showNowPlaying: true,
    npMode: 'brief', // song tag on the TV: 'brief' (a few seconds per song) | 'always' | 'off'
    offlineHours: 2, // offline pack stored on the TV: 0 (off) | hours of songs | 99 (whole playlist)
    display: 'video', // 'video' | 'image'
    video: null, // { id, url, title }  (ensurePlayable picks one)
    image: null,
    current: null, // { n, id, title, artist, url }
    // External audio source (internet radio / direct stream URL). While set, the TV plays it
    // instead of the playlist; when cleared or it fails, the playlist resumes.
    live: null, // { n, url, title, startedAt }
    liveError: null,
    liveStreams: [], // saved stations: [{ id, title, url }]
    queue: [], // [{ qid, id, title, artist, url }]
    history: [], // track ids, most recent last
    cmd: { seq: 0, type: '' }, // one-shot TV commands: 'restart' | 'reload'
    updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------- helpers

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, PUT, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, range',
  'access-control-expose-headers': 'content-range, content-length, accept-ranges',
};

function json(data, status = 200) {
  // CORS "*" is safe: auth is a Bearer token, never a cookie. The installed Tizen app loads
  // its pages from the app package, so its requests are cross-origin.
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}
const errorJson = (message, status = 400) => json({ error: message }, status);

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}
// `version` (upload time) makes a replaced file get a new URL, so the TV reloads it instead of
// mixing cached bytes from the old file. The server ignores the query string.
function mediaUrl(key, version) {
  return '/media/' + key.split('/').map(encodeURIComponent).join('/') + (version ? '?v=' + version : '');
}
// "Artist - Title.mp3" -> { artist, title }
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
const trackRef = (item) => ({ id: item.id, title: item.title, artist: item.artist || '', url: item.url, size: item.size || 0 });
const isHttpUrl = (u) => /^https?:\/\/\S+$/i.test(u) && u.length <= MAX_LIVE_URL;

// ---------------------------------------------------------------- playlist logic (pure)

function setCurrent(state, item) {
  if (state.current && state.current.id) {
    state.history.push(state.current.id);
    if (state.history.length > MAX_HISTORY) state.history = state.history.slice(-MAX_HISTORY);
  }
  state.playSeq = (state.playSeq || 0) + 1;
  state.current = item ? { n: state.playSeq, ...trackRef(item) } : null;
}

// Chooses the next library song (not the request queue). Never repeats the current song when
// any other exists, and avoids the last few songs played.
function chooseSong(state, music) {
  if (!music.length) return null;
  if (state.shuffle) {
    const avoid = new Set(state.history.slice(-Math.min(10, music.length - 1)));
    if (state.current) avoid.add(state.current.id);
    let pool = music.filter((m) => !avoid.has(m.id));
    if (!pool.length) pool = music.filter((m) => !state.current || m.id !== state.current.id);
    if (!pool.length) pool = music;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  const idx = state.current ? music.findIndex((m) => m.id === state.current.id) : -1;
  return music[(idx + 1) % music.length];
}

// The next song is picked one step ahead (state.nextUp) so the TV can preload it; advancing then
// plays exactly what the TV already has in memory, which keeps music going on weak connections.
function pickNext(state, music) {
  if (state.queue.length) return state.queue.shift();
  const nu = state.nextUp && music.find((m) => m.id === state.nextUp.id);
  return nu || chooseSong(state, music);
}

function advance(state, music) {
  setCurrent(state, pickNext(state, music));
  refreshNextUp(state, music);
}

function refreshNextUp(state, music) {
  if (state.queue.length) { state.nextUp = null; return; }
  if (state.nextUp && state.nextUp.id !== (state.current && state.current.id) && music.some((m) => m.id === state.nextUp.id)) return;
  const n = chooseSong(state, music);
  state.nextUp = n ? trackRef(n) : null;
}

function fullLibrary(state, uploaded) {
  return uploaded.concat(SAMPLES.filter((s) => s.kind !== 'music' || state.includeSamples));
}

// Always have a song, a promo video and an image selected when any exist.
function ensurePlayable(state, uploaded, playMusic) {
  const lib = fullLibrary(state, uploaded);
  const music = playMusic || lib.filter((i) => i.kind === 'music');
  if (!state.current && music.length) advance(state, music);
  else refreshNextUp(state, music);
  for (const kind of ['video', 'image']) {
    const cur = state[kind] && lib.find((i) => i.id === state[kind].id);
    if (cur && !state[kind].size && cur.size) state[kind] = { ...state[kind], size: cur.size }; // backfill for older state
    if (!state[kind] || !lib.some((i) => i.id === state[kind].id)) {
      const first = lib.find((i) => i.kind === kind && !i.sample) || lib.find((i) => i.kind === kind);
      state[kind] = first ? { id: first.id, url: first.url, title: first.title, size: first.size || 0 } : null;
    }
  }
}

// ---------------------------------------------------------------- offline pack
// What the TV should keep in its own storage so it can play with no internet: the promo, the
// still image, and N hours of songs from the active playlist. The song choice is STABLE (sorted
// by a hash of the file key), so the pack doesn't churn and re-download every day.
const ASSUMED_SONG_SEC = 240;
function stableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function offlinePlan(state, music) {
  const hours = state.offlineHours === undefined ? 2 : state.offlineHours;
  const items = [];
  if (hours > 0) {
    if (state.video) items.push({ id: state.video.id, kind: 'video', url: state.video.url, size: state.video.size || 0, title: state.video.title });
    if (state.image) items.push({ id: state.image.id, kind: 'image', url: state.image.url, size: state.image.size || 0, title: state.image.title });
    const songs = music.slice().sort((a, b) => stableHash(a.id) - stableHash(b.id));
    let secs = 0;
    for (const m of songs) {
      if (hours !== 99 && secs >= hours * 3600) break;
      items.push({ id: m.id, kind: 'music', url: m.url, size: m.size || 0, title: m.title, artist: m.artist || '' });
      secs += m.duration > 0 ? m.duration : ASSUMED_SONG_SEC;
    }
  }
  // The version changes whenever any file (or its upload version, inside the URL) changes.
  const version = stableHash(items.map((i) => i.url).join('|')).toString(36) + '-' + items.length;
  return { version, hours, items, totalBytes: items.reduce((a, i) => a + (i.size || 0), 0) };
}

// What the TV polls every few seconds: small on purpose.
function tvView(state) {
  return {
    rev: state.rev,
    playing: state.playing,
    volume: state.volume,
    showNowPlaying: state.showNowPlaying,
    npMode: state.npMode,
    display: state.display,
    video: state.video,
    image: state.image,
    current: state.current,
    live: state.live,
    upNext: state.queue[0] ? { title: state.queue[0].title, artist: state.queue[0].artist } : null,
    // What plays after the current song: the TV preloads it into memory.
    offlineVersion: state.offlineVersion || '',
    next: state.queue[0] ? { id: state.queue[0].id, url: state.queue[0].url, size: state.queue[0].size || 0 } : state.nextUp ? { id: state.nextUp.id, url: state.nextUp.url, size: state.nextUp.size || 0 } : null,
    cmd: state.cmd,
    serverTime: Date.now(),
  };
}

// Returns false when nothing changed.
function applyControl(s, body, lib, playMusic) {
  const action = body && body.action;
  const music = playMusic || lib.filter((i) => i.kind === 'music');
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
      if (action === 'playNext') s.queue.unshift(q); else s.queue.push(q);
      s.nextUp = null;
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
    case 'liveStart': {
      const url = String(body.url || '').trim();
      if (!isHttpUrl(url)) throw new Error('Enter a direct audio stream address starting with http:// or https://');
      s.playSeq = (s.playSeq || 0) + 1;
      s.live = { n: s.playSeq, url, title: String(body.title || '').trim().slice(0, 80) || url.replace(/^https?:\/\//, '').slice(0, 60), startedAt: Date.now() };
      s.liveError = null;
      s.playing = true;
      break;
    }
    case 'liveStop': {
      if (!s.live) return false;
      s.live = null;
      s.playing = true; // playlist resumes
      break;
    }
    case 'liveSave': {
      const url = String(body.url || '').trim();
      const title = String(body.title || '').trim().slice(0, 80);
      if (!isHttpUrl(url) || !title) throw new Error('A station needs a name and an http(s) address');
      s.liveStreams = (s.liveStreams || []).filter((l) => l.url !== url).slice(-29);
      s.liveStreams.push({ id: crypto.randomUUID().slice(0, 8), title, url });
      break;
    }
    case 'liveForget': {
      const before = (s.liveStreams || []).length;
      s.liveStreams = (s.liveStreams || []).filter((l) => l.id !== body.id);
      if (s.liveStreams.length === before) return false;
      break;
    }
    case 'shuffle': s.shuffle = !!body.value; break;
    case 'includeSamples': s.includeSamples = !!body.value; break;
    case 'showNowPlaying': s.showNowPlaying = !!body.value; s.npMode = body.value ? 'brief' : 'off'; break;
    case 'offlineHours': {
      const h = Number(body.value);
      if (![0, 1, 2, 4, 8, 99].includes(h)) throw new Error('Bad offline pack size');
      s.offlineHours = h;
      break;
    }
    case 'npMode':
      if (!['brief', 'always', 'off'].includes(body.value)) throw new Error('Bad song tag mode');
      s.npMode = body.value;
      s.showNowPlaying = body.value !== 'off';
      break;
    case 'display':
      if (body.value !== 'video' && body.value !== 'image') throw new Error('Bad display mode');
      s.display = body.value;
      break;
    case 'setVideo':
    case 'setImage': {
      const kind = action === 'setVideo' ? 'video' : 'image';
      const t = find(body.id);
      if (!t || t.kind !== kind) throw new Error('Not found');
      s[kind] = { id: t.id, url: t.url, title: t.title, size: t.size || 0 };
      break;
    }
    default:
      throw new Error('Unknown action');
  }
  return true;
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
// Token = "<expiryMs>.<hmac>", signed with the password: changing the password logs every phone out.
const signingSecret = (env) => 'mani-salon-tv:' + env.REMOTE_PASSWORD + ':' + (env.SESSION_SECRET || '');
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

// ---------------------------------------------------------------- Durable Object

export class Salon extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS files (
        key TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL, size INTEGER NOT NULL, uploaded INTEGER NOT NULL, sample INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS chunks (key TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (key, idx));
      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
        size INTEGER NOT NULL, parts INTEGER NOT NULL, created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS upload_parts (id TEXT NOT NULL, idx INTEGER NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (id, idx));
      CREATE TABLE IF NOT EXISTS trash (blob TEXT PRIMARY KEY, size INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS playlist_items (pl TEXT NOT NULL, key TEXT NOT NULL, added INTEGER NOT NULL, PRIMARY KEY (pl, key));
    `);
    // v2: a file's bytes live under `blob` (its upload's chunk key), so finishing a 500 MB upload
    // only writes one metadata row instead of rewriting every chunk.
    const cols = (t) => this.sql.exec(`PRAGMA table_info(${t})`).toArray().map((c) => c.name);
    if (!cols('files').includes('blob')) this.sql.exec('ALTER TABLE files ADD COLUMN blob TEXT');
    if (!cols('files').includes('duration')) this.sql.exec('ALTER TABLE files ADD COLUMN duration REAL NOT NULL DEFAULT 0');
    if (!cols('uploads').includes('playlist')) this.sql.exec("ALTER TABLE uploads ADD COLUMN playlist TEXT NOT NULL DEFAULT ''");
    if (!cols('uploads').includes('duration')) this.sql.exec('ALTER TABLE uploads ADD COLUMN duration REAL NOT NULL DEFAULT 0');
    this.state = null;
    this.tv = null; // last heartbeat, memory only (repopulated by the TV every 30 s)
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get('state');
      this.state = saved ? { ...defaultState(), ...saved } : defaultState();
      ensurePlayable(this.state, this.uploaded(), this.playMusic());
      try { this.state.offlineVersion = offlinePlan(this.state, this.playMusic()).version; } catch (e) { /* ignore */ }
    });
  }

  // ---- library

  uploaded() {
    const rows = this.sql.exec('SELECT key, kind, title, artist, size, uploaded, duration FROM files WHERE sample = 0 ORDER BY artist, title').toArray();
    return rows.map((r) => ({ id: r.key, kind: r.kind, title: r.title, artist: r.artist, url: mediaUrl(r.key, r.uploaded), size: r.size, uploaded: r.uploaded, duration: r.duration || 0 }));
  }
  library() {
    return fullLibrary(this.state, this.uploaded());
  }

  playlists() {
    const pls = this.sql.exec('SELECT id, name FROM playlists ORDER BY created').toArray();
    const items = this.sql.exec('SELECT pl, key FROM playlist_items ORDER BY added').toArray();
    return pls.map((p) => ({ id: p.id, name: p.name, items: items.filter((i) => i.pl === p.id).map((i) => i.key) }));
  }

  // Songs the TV chooses from: the active playlist if one is set (and not empty), else everything.
  playMusic(lib) {
    const music = (lib || this.library()).filter((i) => i.kind === 'music');
    const ap = this.state.activePlaylist;
    if (!ap) return music;
    const keys = new Set(this.sql.exec('SELECT key FROM playlist_items WHERE pl = ?', ap.id).toArray().map((r) => r.key));
    const inPl = music.filter((m) => keys.has(m.id));
    return inPl.length ? inPl : music;
  }

  async save() {
    try { this.state.offlineVersion = offlinePlan(this.state, this.playMusic()).version; } catch (e) { /* never block a save */ }
    this.state.rev = (this.state.rev || 0) + 1;
    this.state.updatedAt = Date.now();
    await this.ctx.storage.put('state', this.state);
  }

  // ---- media storage

  // Streams a request body into 1 MB rows of `chunks` starting at row `firstIdx`.
  // Returns the byte count; throws (after removing what it wrote) if more than maxBytes arrive.
  async writeChunks(body, key, firstIdx, maxBytes) {
    const reader = body.getReader();
    let buf = new Uint8Array(CHUNK), fill = 0, idx = firstIdx, size = 0;
    const flush = () => {
      this.sql.exec('INSERT OR REPLACE INTO chunks (key, idx, data) VALUES (?, ?, ?)', key, idx++, buf.slice(0, fill).buffer);
      fill = 0;
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let off = 0;
      while (off < value.length) {
        const n = Math.min(CHUNK - fill, value.length - off);
        buf.set(value.subarray(off, off + n), fill);
        fill += n; off += n; size += n;
        if (size > maxBytes) {
          this.sql.exec('DELETE FROM chunks WHERE key = ? AND idx >= ? AND idx < ?', key, firstIdx, idx + 1);
          throw new Error('Too much data: expected at most ' + maxBytes + ' bytes');
        }
        if (fill === CHUNK) flush();
      }
    }
    if (fill || size === 0) flush();
    return size;
  }

  async storeFile(request, key, kind, type, sample) {
    const blob = 'b/' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    let size;
    try { size = await this.writeChunks(request.body, blob, 0, MAX_SINGLE_UPLOAD); } catch (e) { this.trashBlob(blob, 0); throw e; }
    this.retireFile(key);
    const parsed = parseName(key.slice(key.indexOf('/') + 1));
    this.sql.exec(
      'INSERT OR REPLACE INTO files (key, kind, title, artist, type, size, uploaded, sample, blob) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      key, kind, parsed.title, parsed.artist, type, size, Date.now(), sample ? 1 : 0, blob,
    );
    return size;
  }

  storageUsed() {
    const files = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS b FROM files').one().b;
    const pending = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS b FROM uploads').one().b;
    const trash = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS b FROM trash').one().b;
    return files + pending + trash;
  }

  // Big deletes are done in small batches by an alarm, so no single request has to delete
  // hundreds of megabytes (which is what made finishing near-500 MB uploads fail).
  trashBlob(blob, size) {
    this.sql.exec('INSERT OR REPLACE INTO trash (blob, size, since) VALUES (?, ?, ?)', blob, size || 0, Date.now());
    this.ctx.storage.setAlarm(Date.now() + 2000);
  }

  // Unlink a stored file (if any) and send its bytes to the trash.
  retireFile(key) {
    const old = this.sql.exec('SELECT size, COALESCE(blob, key) AS blob FROM files WHERE key = ?', key).toArray()[0];
    if (!old) return;
    this.sql.exec('DELETE FROM files WHERE key = ?', key);
    this.trashBlob(old.blob, old.size);
  }

  async alarm() {
    // Unfinished uploads expire automatically.
    for (const u of this.sql.exec('SELECT id FROM uploads WHERE created < ?', Date.now() - UPLOAD_TTL).toArray()) this.dropUpload(u.id);
    const BATCH = 40; // ~40 MB per run
    let left = BATCH;
    for (const t of this.sql.exec('SELECT blob FROM trash ORDER BY since').toArray()) {
      const rows = this.sql.exec('SELECT idx FROM chunks WHERE key = ? ORDER BY idx LIMIT ?', t.blob, left).toArray();
      if (rows.length) {
        this.sql.exec('DELETE FROM chunks WHERE key = ? AND idx <= ?', t.blob, rows[rows.length - 1].idx);
        left -= rows.length;
      }
      if (rows.length < BATCH && !this.sql.exec('SELECT 1 FROM chunks WHERE key = ? LIMIT 1', t.blob).toArray().length) {
        this.sql.exec('DELETE FROM trash WHERE blob = ?', t.blob);
      }
      if (left <= 0) break;
    }
    if (this.sql.exec('SELECT 1 FROM trash LIMIT 1').toArray().length) { await this.ctx.storage.setAlarm(Date.now() + 1000); return; }
    // Check back for expiring uploads (one alarm = one row written; only while uploads are pending).
    const oldest = this.sql.exec('SELECT MIN(created) AS c FROM uploads').one().c;
    if (oldest) await this.ctx.storage.setAlarm(Math.max(Date.now() + 60000, oldest + UPLOAD_TTL + 1000));
  }

  dropUpload(id) {
    const u = this.sql.exec('SELECT size FROM uploads WHERE id = ?', id).toArray()[0];
    this.sql.exec('DELETE FROM upload_parts WHERE id = ?', id);
    this.sql.exec('DELETE FROM uploads WHERE id = ?', id);
    if (u) this.trashBlob('tmp/' + id, u.size);
  }

  // After a new file is in place: point the promo/now-playing at the new version.
  afterFileStored(key, kind, filename, version) {
    const s = this.state;
    const url = mediaUrl(key, version);
    if (kind !== 'music') {
      const usingSample = !s[kind] || s[kind].id.startsWith('samples/');
      if (usingSample || s[kind].id === key) {
        const size = this.sql.exec('SELECT size FROM files WHERE key = ?', key).one().size;
        s[kind] = { id: key, url, title: parseName(filename).title, size };
      }
    } else {
      if (s.current && s.current.id === key) s.current = { ...s.current, url };
      s.queue = s.queue.map((q) => (q.id === key ? { ...q, url } : q));
    }
    ensurePlayable(s, this.uploaded(), this.playMusic());
  }

  serveMedia(request, key) {
    const file = this.sql.exec('SELECT type, size, COALESCE(blob, key) AS blob FROM files WHERE key = ?', key).toArray()[0];
    if (!file) return new Response('Not found', { status: 404, headers: CORS });
    const size = file.size;
    // Versioned URLs (?v=upload time) never change content, so devices may cache them for a year.
    const immutable = new URL(request.url).searchParams.has('v');
    const headers = new Headers({ 'content-type': file.type, 'accept-ranges': 'bytes', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=86400', ...CORS });
    let start = 0, end = size - 1, status = 200;
    const range = request.headers.get('range');
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (m[1] === '' && m[2] === '')) return new Response('Bad range', { status: 416, headers: { 'content-range': 'bytes */' + size } });
      if (m[1] === '') { start = Math.max(0, size - Number(m[2])); }
      else { start = Number(m[1]); if (m[2] !== '') end = Math.min(end, Number(m[2])); }
      if (start > end || start >= size) return new Response('Range not satisfiable', { status: 416, headers: { 'content-range': 'bytes */' + size } });
      status = 206;
      headers.set('content-range', `bytes ${start}-${end}/${size}`);
    }
    headers.set('content-length', String(end - start + 1));
    if (request.method === 'HEAD' || size === 0) return new Response(null, { status, headers });

    // Stream one chunk at a time so even a 60 MB video never sits in memory.
    const sql = this.sql;
    const blob = file.blob;
    let idx = Math.floor(start / CHUNK), pos = start;
    const body = new ReadableStream({
      pull(controller) {
        if (pos > end) { controller.close(); return; }
        const row = sql.exec('SELECT data FROM chunks WHERE key = ? AND idx = ?', blob, idx).toArray()[0];
        if (!row) { controller.error(new Error('missing chunk')); return; }
        const data = new Uint8Array(row.data);
        const from = pos - idx * CHUNK;
        const to = Math.min(data.length, end - idx * CHUNK + 1);
        // Whole rows go out as-is (no copy); only the first/last row of a range is trimmed.
        controller.enqueue(from === 0 && to === data.length ? data : data.subarray(from, to));
        pos += to - from;
        idx++;
      },
    });
    // FixedLengthStream keeps an exact Content-Length on the response (a plain stream would be sent
    // chunked). TV media players and the TV's memory-copy size check both rely on it.
    const fixed = new FixedLengthStream(end - start + 1);
    body.pipeTo(fixed.writable).catch(() => {});
    return new Response(fixed.readable, { status, headers });
  }

  // ---- request handling (the Worker forwards /api/* and /media/* here)

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const env = this.env;
    const s = this.state;

    try {
      if (path.startsWith('/media/') && (method === 'GET' || method === 'HEAD')) {
        const key = path.slice(7).split('/').map(decodeURIComponent).join('/');
        if (key.includes('..')) return new Response('Not found', { status: 404 });
        return this.serveMedia(request, key);
      }

      // ---- TV endpoints (public: the TV has no login; they only read or report)
      if (path === '/api/tv/state' && method === 'GET') {
        // The TV sends the revision it has; if nothing changed the reply is a few bytes.
        if (Number(url.searchParams.get('rev')) === s.rev) return json({ same: 1, rev: s.rev });
        return json(tvView(s));
      }

      if (path === '/api/tv/ended' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (s.current && s.current.n === Number(body.n)) {
          advance(s, this.playMusic());
          await this.save();
        }
        return json(tvView(s));
      }

      if (path === '/api/tv/live-failed' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (s.live && s.live.n === Number(body.n)) {
          s.liveError = { at: Date.now(), title: s.live.title, reason: String(body.reason || 'failed').slice(0, 100) };
          s.live = null;
          s.playing = true;
          await this.save();
        }
        return json(tvView(s));
      }

      // Buttons on the TV's own remote (next / previous / play-pause / pick from the song list).
      // Public like the other TV endpoints (the TV has no login), so it is limited to these
      // harmless playback actions; settings, uploads and deletes still need the phone's password.
      if (path === '/api/tv/command' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (!['next', 'prev', 'toggle', 'play', 'pause', 'playNow'].includes(body.action)) return errorJson('Not allowed from the TV');
        const lib = this.library();
        let changed;
        try { changed = applyControl(s, { action: body.action, id: body.id }, lib, this.playMusic(lib)); } catch (e) { return errorJson(e.message); }
        if (changed) { ensurePlayable(s, this.uploaded(), this.playMusic()); await this.save(); }
        return json(tvView(s));
      }

      // Song list for the TV's on-screen picker: the songs the TV is currently choosing from.
      if (path === '/api/tv/songs' && method === 'GET') {
        const music = this.playMusic().slice().sort((a, b) => (a.artist + ' ' + a.title).localeCompare(b.artist + ' ' + b.title));
        return json({
          source: s.activePlaylist ? s.activePlaylist.name : 'All songs',
          songs: music.slice(0, 3000).map((m) => ({ id: m.id, title: m.title, artist: m.artist || '' })),
        });
      }

      // The TV's offline pack: which files to keep in its own storage.
      if (path === '/api/tv/offline-plan' && method === 'GET') {
        return json(offlinePlan(s, this.playMusic()));
      }

      if (path === '/api/tv/heartbeat' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const p = b.platform && typeof b.platform === 'object' ? b.platform : {};
        this.tv = {
          at: Date.now(),
          n: Number(b.n) || 0,
          position: Number(b.position) || 0,
          duration: Number(b.duration) || 0,
          audioPaused: !!b.audioPaused,
          videoOk: b.videoOk !== false,
          needsStart: !!b.needsStart,
          liveN: Number(b.liveN) || 0,
          livePlaying: !!b.livePlaying,
          promoInMemory: !!b.promoInMemory,
          nextPreloaded: !!b.nextPreloaded,
          offlineAhead: !!b.offlineAhead,
          offline: b.offline && typeof b.offline === 'object'
            ? {
                supported: !!b.offline.supported,
                method: String(b.offline.method || '').slice(0, 40),
                version: String(b.offline.version || '').slice(0, 40),
                planned: Number(b.offline.planned) || 0,
                stored: Number(b.offline.stored) || 0,
                songs: Number(b.offline.songs) || 0,
                promo: !!b.offline.promo,
                bytes: Number(b.offline.bytes) || 0,
                plannedBytes: Number(b.offline.plannedBytes) || 0,
                freeBytes: Number(b.offline.freeBytes) || 0,
                busy: String(b.offline.busy || '').slice(0, 120),
                error: String(b.offline.error || '').slice(0, 200),
                standalone: !!b.offline.standalone,
                syncedAt: Number(b.offline.syncedAt) || 0,
              }
            : null,
          errors: Array.isArray(b.errors) ? b.errors.slice(-5).map((e) => String(e).slice(0, 200)) : [],
          ua: String(request.headers.get('user-agent') || '').slice(0, 200),
          uptime: Number(b.uptime) || 0,
          bothPlayingSec: Number(b.bothPlayingSec) || 0,
          autoplayWorked: !!b.autoplayWorked,
          platform: { mode: String(p.mode || '').slice(0, 20), tizen: String(p.tizen || '').slice(0, 20), model: String(p.model || '').slice(0, 40), firmware: String(p.firmware || '').slice(0, 60) },
          engine: String(b.engine || '').slice(0, 200),
        };
        return json({ ok: true });
      }

      // ---- login
      if (path === '/api/login' && method === 'POST') {
        if (!env.REMOTE_PASSWORD) return errorJson('The REMOTE_PASSWORD secret has not been set yet.', 503);
        const body = await request.json().catch(() => ({}));
        if (!timingSafeEqualStr(String(body.password || ''), env.REMOTE_PASSWORD)) {
          await new Promise((r) => setTimeout(r, 800));
          return errorJson('Wrong password', 401);
        }
        return json({ token: await makeToken(env) });
      }

      // ---- everything below needs the remote password
      if (!(await isAuthed(request, env))) return errorJson('Please log in', 401);

      if (path === '/api/remote/status' && method === 'GET') return json({ state: s, tv: this.tv, now: Date.now() });

      if (path === '/api/library' && method === 'GET') return json({ items: this.library(), playlists: this.playlists() });

      if (path === '/api/playlist' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const name = String(b.name || '').trim().slice(0, 60);
        const exists = (id) => this.sql.exec('SELECT 1 FROM playlists WHERE id = ?', id).toArray().length > 0;
        const lib = this.library();
        const validKeys = (keys) => (Array.isArray(keys) ? keys : []).map(String).filter((k) => lib.some((i) => i.id === k && i.kind === 'music')).slice(0, 5000);
        let created = null;
        switch (b.action) {
          case 'create': {
            if (!name) return errorJson('Give the playlist a name');
            if (this.sql.exec('SELECT COUNT(*) AS n FROM playlists').one().n >= MAX_PLAYLISTS) return errorJson('Too many playlists');
            created = crypto.randomUUID().slice(0, 8);
            this.sql.exec('INSERT INTO playlists (id, name, created) VALUES (?, ?, ?)', created, name, Date.now());
            for (const k of validKeys(b.keys)) this.sql.exec('INSERT OR IGNORE INTO playlist_items (pl, key, added) VALUES (?, ?, ?)', created, k, Date.now());
            break;
          }
          case 'rename':
            if (!exists(b.id) || !name) return errorJson('Playlist not found');
            this.sql.exec('UPDATE playlists SET name = ? WHERE id = ?', name, b.id);
            if (s.activePlaylist && s.activePlaylist.id === b.id) { s.activePlaylist = { id: b.id, name }; await this.save(); }
            break;
          case 'delete':
            this.sql.exec('DELETE FROM playlist_items WHERE pl = ?', String(b.id));
            this.sql.exec('DELETE FROM playlists WHERE id = ?', String(b.id));
            if (s.activePlaylist && s.activePlaylist.id === b.id) { s.activePlaylist = null; s.nextUp = null; refreshNextUp(s, this.playMusic()); await this.save(); }
            break;
          case 'add':
          case 'remove': {
            if (!exists(b.id)) return errorJson('Playlist not found');
            const now = Date.now();
            for (const k of validKeys(b.keys)) {
              if (b.action === 'add') this.sql.exec('INSERT OR IGNORE INTO playlist_items (pl, key, added) VALUES (?, ?, ?)', b.id, k, now);
              else this.sql.exec('DELETE FROM playlist_items WHERE pl = ? AND key = ?', b.id, k);
            }
            if (s.activePlaylist && s.activePlaylist.id === b.id) { s.nextUp = null; refreshNextUp(s, this.playMusic()); await this.save(); }
            break;
          }
          case 'play': {
            // Switch the TV to this playlist (null = all songs); the next song comes from it.
            if (b.id && !exists(b.id)) return errorJson('Playlist not found');
            const pl = b.id ? this.sql.exec('SELECT id, name FROM playlists WHERE id = ?', b.id).one() : null;
            s.activePlaylist = pl ? { id: pl.id, name: pl.name } : null;
            s.nextUp = null;
            const music = this.playMusic();
            advance(s, music);
            s.playing = true;
            await this.save();
            break;
          }
          default:
            return errorJson('Unknown playlist action');
        }
        return json({ ok: true, created, playlists: this.playlists(), state: s });
      }

      if (path === '/api/control' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        let changed;
        const lib = this.library();
        try { changed = applyControl(s, body, lib, this.playMusic(lib)); } catch (e) { return errorJson(e.message); }
        if (changed) { ensurePlayable(s, this.uploaded(), this.playMusic()); await this.save(); }
        return json({ state: s });
      }

      if (path === '/api/upload' && method === 'PUT') {
        const kind = url.searchParams.get('kind');
        if (!KINDS[kind]) return errorJson('Unknown upload type');
        const filename = sanitizeFilename(url.searchParams.get('name'));
        const ext = extOf(filename);
        if (!filename || !KINDS[kind].exts.includes(ext)) return errorJson('Allowed ' + kind + ' file types: ' + KINDS[kind].exts.join(', '));
        if (!request.body) return errorJson('Empty upload');
        const sample = url.searchParams.get('sample') === '1' && SAMPLES.some((x) => x.id === 'samples/' + filename);
        const key = (sample ? 'samples/' : KINDS[kind].prefix) + filename;
        try { await this.storeFile(request, key, kind, CONTENT_TYPES[ext], sample); } catch (e) { return errorJson(e.message, 413); }
        if (sample) ensurePlayable(s, this.uploaded(), this.playMusic());
        else this.afterFileStored(key, kind, filename, this.sql.exec('SELECT uploaded FROM files WHERE key = ?', key).one().uploaded);
        await this.save();
        return json({ ok: true, id: key });
      }

      // ---- resumable uploads (any size up to MAX_BYTES[kind]) ------------------------------
      // 1. POST /api/upload/start  {kind, name, size, resumeId?} -> {id, partSize, parts, received[]}
      // 2. PUT  /api/upload/part?id=&index=  (body = that part's bytes; safe to retry)
      // 3. POST /api/upload/finish {id}  -> swaps the new file in atomically
      if (path === '/api/upload/start' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const kind = String(body.kind || '');
        if (!KINDS[kind]) return errorJson('Unknown upload type');
        const filename = sanitizeFilename(body.name);
        const ext = extOf(filename);
        if (!filename || !KINDS[kind].exts.includes(ext)) return errorJson('Allowed ' + kind + ' file types: ' + KINDS[kind].exts.join(', '));
        const size = Number(body.size);
        if (!(size > 0) || !Number.isInteger(size)) return errorJson('Missing file size');
        if (size > MAX_BYTES[kind]) {
          const lim = MAX_BYTES[kind] >= 1024 * MB ? MAX_BYTES[kind] / 1024 / MB + ' GB' : MAX_BYTES[kind] / MB + ' MB';
          return errorJson(`${kind === 'video' ? 'Videos' : kind === 'music' ? 'Songs' : 'Images'} can be up to ${lim}; this file is ${Math.ceil(size / MB)} MB`, 413);
        }
        const playlistId = kind === 'music' && body.playlistId && this.sql.exec('SELECT 1 FROM playlists WHERE id = ?', String(body.playlistId)).toArray().length ? String(body.playlistId) : '';
        const duration = Math.max(0, Math.min(86400, Number(body.duration) || 0));
        const key = KINDS[kind].prefix + filename;

        // Clean out abandoned uploads.
        for (const u of this.sql.exec('SELECT id FROM uploads WHERE created < ?', Date.now() - UPLOAD_TTL).toArray()) this.dropUpload(u.id);

        // Resume an upload of the same file if the phone still has its id.
        const resumeId = String(body.resumeId || '');
        if (resumeId) {
          const u = this.sql.exec('SELECT * FROM uploads WHERE id = ?', resumeId).toArray()[0];
          if (u && u.key === key && u.size === size) {
            if (playlistId && u.playlist !== playlistId) this.sql.exec('UPDATE uploads SET playlist = ? WHERE id = ?', playlistId, u.id);
            const received = this.sql.exec('SELECT idx FROM upload_parts WHERE id = ? ORDER BY idx', resumeId).toArray().map((r) => r.idx);
            return json({ id: u.id, partSize: PART_SIZE, parts: u.parts, received, resumed: true });
          }
        }

        // Free-plan storage guard (replacing a file frees its old size).
        const replacing = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS b FROM files WHERE key = ?', key).one().b;
        const after = this.storageUsed() - replacing + size;
        if (after > STORAGE_BUDGET) {
          return errorJson(`Not enough free storage: this would use ${(after / 1024 / MB).toFixed(2)} GB of the 4.6 GB kept free on the free plan. Delete unused videos or songs first.`, 507);
        }

        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
        const parts = Math.ceil(size / PART_SIZE);
        this.sql.exec('INSERT INTO uploads (id, key, kind, name, size, parts, created, playlist, duration) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, key, kind, filename, size, parts, Date.now(), playlistId, duration);
        // Make sure abandoned uploads get cleaned up even if nobody uploads again.
        if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + UPLOAD_TTL + 1000);
        return json({ id, partSize: PART_SIZE, parts, received: [], resumed: false });
      }

      if (path === '/api/upload/part' && method === 'PUT') {
        const id = url.searchParams.get('id') || '';
        const index = Number(url.searchParams.get('index'));
        const u = this.sql.exec('SELECT * FROM uploads WHERE id = ?', id).toArray()[0];
        if (!u) return errorJson('Upload not found or expired. Start it again.', 404);
        if (!Number.isInteger(index) || index < 0 || index >= u.parts) return errorJson('Bad part number');
        if (!request.body) return errorJson('Empty part');
        const expected = index === u.parts - 1 ? u.size - index * PART_SIZE : PART_SIZE;
        const tmp = 'tmp/' + id;
        const first = index * PART_CHUNKS;
        // Retry-safe: a part sent twice simply overwrites its own rows.
        this.sql.exec('DELETE FROM upload_parts WHERE id = ? AND idx = ?', id, index);
        this.sql.exec('DELETE FROM chunks WHERE key = ? AND idx >= ? AND idx < ?', tmp, first, first + PART_CHUNKS);
        let got;
        try { got = await this.writeChunks(request.body, tmp, first, expected); } catch (e) { return errorJson('Part ' + index + ' was larger than expected', 400); }
        if (got !== expected) {
          this.sql.exec('DELETE FROM chunks WHERE key = ? AND idx >= ? AND idx < ?', tmp, first, first + PART_CHUNKS);
          return errorJson(`Part ${index} arrived incomplete (${got} of ${expected} bytes); send it again`, 409);
        }
        this.sql.exec('INSERT INTO upload_parts (id, idx, size) VALUES (?, ?, ?)', id, index, got);
        const done = this.sql.exec('SELECT COUNT(*) AS n FROM upload_parts WHERE id = ?', id).one().n;
        return json({ ok: true, index, received: done, parts: u.parts });
      }

      if (path === '/api/upload/finish' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const id = String(body.id || '');
        const u = this.sql.exec('SELECT * FROM uploads WHERE id = ?', id).toArray()[0];
        if (!u) return errorJson('Upload not found or expired. Start it again.', 404);
        const got = this.sql.exec('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM upload_parts WHERE id = ?', id).one();
        if (got.n !== u.parts || got.b !== u.size) {
          const received = this.sql.exec('SELECT idx FROM upload_parts WHERE id = ? ORDER BY idx', id).toArray().map((r) => r.idx);
          return json({ error: `Upload incomplete: ${got.n} of ${u.parts} parts`, received }, 409);
        }
        const version = Date.now();
        const parsed = parseName(u.name);
        // Swap in the new file in one transaction: the TV never sees half a file.
        // Only metadata changes here: the file's bytes stay where the parts were written.
        this.ctx.storage.transactionSync(() => {
          this.retireFile(u.key);
          this.sql.exec(
            'INSERT OR REPLACE INTO files (key, kind, title, artist, type, size, uploaded, sample, blob, duration) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
            u.key, u.kind, parsed.title, parsed.artist, CONTENT_TYPES[extOf(u.name)], u.size, version, 'tmp/' + id, u.duration || 0,
          );
          if (u.playlist) this.sql.exec('INSERT OR IGNORE INTO playlist_items (pl, key, added) VALUES (?, ?, ?)', u.playlist, u.key, version);
          this.sql.exec('DELETE FROM upload_parts WHERE id = ?', id);
          this.sql.exec('DELETE FROM uploads WHERE id = ?', id);
        });
        this.afterFileStored(u.key, u.kind, u.name, version);
        await this.save();
        return json({ ok: true, id: u.key, size: u.size });
      }

      if (path === '/api/upload/cancel' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (body.all) for (const u of this.sql.exec('SELECT id FROM uploads').toArray()) this.dropUpload(u.id);
        else this.dropUpload(String(body.id || ''));
        return json({ ok: true });
      }

      if (path === '/api/library/delete' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const id = String(body.id || '');
        if (!Object.values(KINDS).some((k) => id.startsWith(k.prefix))) return errorJson('Cannot delete this item');
        this.retireFile(id);
        this.sql.exec('DELETE FROM playlist_items WHERE key = ?', id);
        if (s.nextUp && s.nextUp.id === id) s.nextUp = null;
        s.queue = s.queue.filter((q) => q.id !== id);
        if (s.current && s.current.id === id) s.current = null;
        ensurePlayable(s, this.uploaded(), this.playMusic());
        await this.save();
        return json({ ok: true });
      }

      if (path === '/api/storage' && method === 'GET') {
        const row = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS files FROM files').toArray()[0];
        const trash = this.sql.exec('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM trash').one();
        const pending = this.sql.exec('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM uploads').one();
        return json({ bytes: row.bytes, files: row.files, budget: STORAGE_BUDGET, used: this.storageUsed(), pendingUploads: pending.n, pendingBytes: pending.b, trashBytes: trash.b, databaseSize: this.sql.databaseSize });
      }

      return errorJson('Not found', 404);
    } catch (e) {
      return errorJson(e.message || 'Server error', 500);
    }
  }
}

// ---------------------------------------------------------------- Worker (router)

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, 'access-control-max-age': '86400' } });

    if (method === 'GET' || method === 'HEAD') {
      const page = STATIC[path] || STATIC[path.replace(/\/$/, '') + '/index.html'];
      if (page) {
        if (request.headers.get('if-none-match') === page.etag) return new Response(null, { status: 304 });
        const body = page.base64 ? Uint8Array.from(atob(page.base64), (c) => c.charCodeAt(0)) : page.body;
        const headers = { 'content-type': page.type, etag: page.etag, 'cache-control': 'public, max-age=0, must-revalidate', ...CORS };
        if (page.download) headers['content-disposition'] = 'attachment; filename="' + path.split('/').pop() + '"';
        if (page.base64 && !page.download) headers['cache-control'] = 'public, max-age=86400';
        return new Response(method === 'HEAD' ? null : body, { headers });
      }
    }

    if (path.startsWith('/api/') || path.startsWith('/media/')) {
      const stub = env.SALON.get(env.SALON.idFromName('salon'));
      return stub.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
