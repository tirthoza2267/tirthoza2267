# Research: existing open-source projects

These four repositories were studied before building Mani Salon TV, cloned at their `main` branch
in November 2026. Goal: reuse what fits a 2017 Samsung TV and a $0 hosting budget without
importing whole platforms.

| Project | What it is | Licence | Runs on Cloudflare free tier? |
|---|---|---|---|
| [ScreenTinker](https://github.com/screentinker/screentinker) | Full digital-signage platform: Node.js server, socket.io, SQLite, dashboard, players for Android, Tizen, webOS, Roku, BrightSign… | **MIT** | No: needs an always-on Node server with sockets and SQLite |
| [ScreenTinker `tizen/`](https://github.com/screentinker/screentinker/tree/main/tizen) | Samsung Tizen `.wgt` player, ES5, about 8,700 lines | **MIT** | Player only; needs the ScreenTinker server |
| [RiffPlayer](https://github.com/atabayrak460/riffplayer) | Self-hosted music server (Fastify + SQLite + ffmpeg), React web client, Flutter app, "Connect" remote control | **AGPL-3.0** | No: needs a server with the music folder and ffmpeg |
| [screenlite/web-player](https://github.com/screenlite/web-player) | Web signage player: Vite + TypeScript + Tailwind 4 | **MIT** | Static, but targets modern Chrome only |

## ScreenTinker (signage)

**Architecture.** Devices connect to `{server}/device` over socket.io, pair with a 6-digit code,
receive a playlist payload and send a heartbeat every 15 s. The Tizen player renders
layouts and zones, images, video, YouTube and widgets, with an offline media cache and video walls.

**Tizen findings that shaped Mani Salon TV:**
* All Tizen code is **ES5** (`var`, prototypes), because Tizen 3.0–5.0 TVs run Chromium 47–63.
  Mani Salon TV's `tv.js` follows the same rule, enforced by `npm run check:es5`.
* **Video:** `muted`, `playsinline`, `loop` for a single item, with an `onended` fallback and
  a "safety net if 'ended' never fires". Adapted into `tv.js`.
* **Music bed:** a separate `<audio>` element that is "compared by TRACK ID, and a matching id
  is left completely alone. Re-assigning src … is audible as a stutter." Mani Salon TV uses the
  same separation: the video `src` is set in exactly one place and only when the promo changes.
* **Decoders are scarce:** comments note a warmed element "would only hold a decoder". Mani Salon
  TV therefore uses exactly one `<video>` and one `<audio>`, with no preloading of the next song.
* **No content-security-policy in config.xml:** ScreenTinker issue #330 shows a declared CSP
  black-screened real panels. Mani Salon TV's `config.xml` declares none.
* **Keep awake:** `webapis.appcommon.setScreenSaver(SCREEN_SAVER_OFF)`, re-asserted on an interval.
  Adapted (with credit) in `tv.js`.
* **Deployment:** ScreenTinker documents that installing a `.wgt` on a consumer TV needs Developer
  Mode plus a certificate tied to the TV's DUID. Its "URL Launcher" path is for SSSP business
  displays only; the MU6290 is a consumer TV and doesn't have it.

**Not reused:** the server, pairing, socket.io, layouts and zones, video walls, offline cache,
B2B fleet control and partner privileges. They are far beyond one TV in one salon, and they need
a server.

## RiffPlayer (remote music)

**Architecture.** A Fastify server indexes a music folder into SQLite, streams with HTTP ranges
and transcodes with ffmpeg, and offers a Subsonic API, JWT login and a React PWA. **RiffPlayer
Connect** is an in-memory relay over server-sent events: one device plays, the others act as
remotes (play, pause, next, previous, seek, volume, queue add/remove/move).

**Ideas used (no code):**
* Commands carry the song identity they were issued against ("the device ignores the command if
  the ids differ"). In Mani Salon TV every play has a number `n`, and the TV's "song ended"
  report only advances if `n` is still current, so a stale or double report never skips a song.
* "Play next" vs "Add to queue", remote volume, and queue editing from the phone.
* HTTP range streaming of media, so the TV can seek and buffer efficiently.

**Why no code was copied:** RiffPlayer is **AGPL-3.0**. Copying any of it into a network service
would require the whole Mani Salon TV app to be released under the AGPL. Its design also needs
an always-on server with the music on disk, which conflicts with "no computer running".

## screenlite/web-player

**Architecture.** A vanilla TypeScript player (Vite, Tailwind 4, socket.io-client) that computes
the playlist position from wall-clock time and preloads the next item 5 s before a transition
for gapless playback (`GAPLESS_TRANSITIONS.md`).

**Why not reused:** the README says it is "tested and intended for use in Google Chrome only".
Tailwind 4 and the default Vite build target modern browsers; neither runs on Chromium 47.
Its preloading keeps two media elements per section, which would cost a second hardware decoder
on the 2017 TV. That trade-off is wrong here, where the promo video has priority.

## Platform facts verified for the UN40MU6290

* **Tizen 3.0 web engine:** Samsung's older Web Engine Specifications list Chromium **M47** for
  2017 TVs, consistent with ScreenTinker's notes (Tizen 5.0 = Chromium 63).
* **Sideloading on 2017 TVs:** supported through Developer Mode (Apps → 12345 → Host PC IP →
  restart). TizenBrew states it needs "at least Tizen 3.0 (2017 or newer)". Apps2Samsung
  supports "TVs from 2015 on", and its "Install a file…" button "takes any `.wgt`".
* **Certificates:** retail TVs need a **Samsung** distributor certificate that includes the TV's
  DUID; a generic Tizen distributor certificate is rejected.
* **Autorun:** 2017–2021 TVs have Settings → General → Smart Features → *Autorun Smart Hub* and
  *Autorun Last App*. Samsung: "may not be supported depending on the app". It must be tested on
  the TV.
* **Home screen:** shortcuts can be moved or removed; pre-installed apps can't be deleted.
* **Not confirmed by any source:** whether a sideloaded app survives turning Developer Mode off.
  The README therefore says to leave it on.
* **App icon:** no official config.xml size could be confirmed. ScreenTinker ships a 512×512
  `icon.png` that installs on Tizen TVs, so Mani Salon TV uses the same size.

## Result

One small application, built new, using the patterns above:

* **Cloudflare Worker + one Durable Object** (about 600 lines): API, password login, uploads,
  chunked media storage with range streaming, and playlist, queue and live-stream logic. State
  lives in the Durable Object's SQLite storage, so there is no database server, no R2 and no
  payment method: the Workers free plan covers all of it.
* **TV player** (ES5, about 450 lines) packaged as a Tizen `.wgt`, which also runs in any browser
  for previews.
* **Phone remote** (about 340 lines of plain JS) for iPhone Safari.
