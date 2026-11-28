# Mani Salon TV

A promotional video that loops on the salon TV all day, with background music you control from
your iPhone. You can search songs, take requests, skip, pause and change the volume, and changing
songs never interrupts the video.

* **TV:** an installed Samsung app called **Mani Salon TV** with your logo on the Smart Hub
  home screen. Built for the 2017 **Samsung UN40MU6290 (Tizen 3.0)**.
* **Phone remote:** `https://<your-site>.workers.dev/remote/`, protected by a password. Add it to
  your iPhone home screen.
* **Hosting:** the Cloudflare Workers **free plan only**, which needs no payment method. Songs
  and videos are stored in the Worker's own free storage (a Durable Object with SQLite, 5 GB).
  No computer runs during the day and there is no extra hardware.
* **Your Google Sites website is not touched.**
* **Live now:** <https://mani-salon-tv.mani-salon-tv.workers.dev/remote/> (phone remote) and
  <https://mani-salon-tv.mani-salon-tv.workers.dev/download/ManiSalonTV.wgt> (TV app).

```
 iPhone remote ──HTTPS──▶  Cloudflare Worker (free)  ◀──polls every 3 s──  Samsung TV app
 (search, request,          • /api    state, queue, login               • <video> promo, muted, loops forever
  skip, volume, upload,     • /media  streams songs/videos (ranges)     • <audio> music or live stream
  radio stream)             • Durable Object: state + media (SQLite)
```

---

## Contents

1. [Before you start](#1-before-you-start)
2. [Put the server on Cloudflare (about 20 min, one time)](#2-put-the-server-on-cloudflare)
3. [Test from your phone and a browser](#3-test-from-your-phone-and-a-browser)
4. [**Prototype test**: install the app on the TV and verify compatibility](#4-prototype-test-install-the-app-on-the-tv)
5. [Home screen: only Mani Salon TV and YouTube](#5-home-screen-only-mani-salon-tv-and-youtube)
6. [Start automatically when the TV turns on](#6-start-automatically-when-the-tv-turns-on)
7. [Your logo as the app icon](#7-your-logo-as-the-app-icon)
8. [Daily use](#8-daily-use)
9. [Preparing music and videos](#9-preparing-music-and-videos)
10. [Costs and free-tier limits](#10-costs-and-free-tier-limits)
11. [Troubleshooting](#11-troubleshooting)
12. [Testing checklist](#12-testing-checklist)
13. [Using the TV as a wireless speaker for my iPhone?](#13-using-the-tv-as-a-wireless-speaker-for-my-iphone)
14. [How it was built and licensing](#14-how-it-was-built-and-licensing)

---

## 1. Before you start

You need:

| What | Why |
|---|---|
| A free **Cloudflare** account (no card) | Hosts the remote, the API and your media |
| This **GitHub** repository (you already have it) | Holds the code; `npm run deploy` publishes it |
| A free **Samsung account** | Signs the TV app so the TV accepts it |
| **One time only:** a Windows or Mac computer (a borrowed one is fine) on the **same Wi-Fi as the TV** | Installs the app onto the TV. It's not needed afterwards. |

> **Why a computer once?** Samsung TVs only install apps that are signed and pushed from a device
> on the same network in Developer Mode. Nothing can do this from the cloud. The computer is
> needed for about 15 minutes, then never again for daily use. (Apps2Samsung also runs on
> Android phones; on an iPhone it needs a computer anyway.)

---

## 2. Put the server on Cloudflare

**Already done for the prototype.** The site is deployed at
`https://mani-salon-tv.mani-salon-tv.workers.dev` on your Cloudflare account, using only the
Workers free plan (no R2, no paid add-ons, no payment method). This section is how to deploy
again after a change, or to a new account.

### 2.1 One-time: account, subdomain, API token

1. Sign up at <https://dash.cloudflare.com/sign-up> (free plan).
2. Open **Workers & Pages** once and choose a free **workers.dev subdomain**. Your links are
   `https://mani-salon-tv.<subdomain>.workers.dev`.
3. **My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"** template → choose your
   account → **Create Token**. Copy it. (Tokens can be given an expiry; the one used for the
   prototype expires on 2026‑12‑06, so make a new one when you next deploy.)

### 2.2 Deploy

On any computer with Node.js 22 (or in a Claude Code session):

```bash
cd mani-salon-tv
npm install
CLOUDFLARE_API_TOKEN=<token> REMOTE_PASSWORD=<phone password> npm run deploy
```

`scripts/deploy.sh` bundles the pages into the Worker, deploys it, sets the password, uploads
the prototype sample media through the app's own upload API, builds `ManiSalonTV.wgt` for the
live URL and deploys again so the package is downloadable. It prints the three links at the end.

To change the password, run the same command with a new `REMOTE_PASSWORD`. Every phone is
logged out automatically.

> Don't enable **R2** or any paid product: nothing here uses them. If Cloudflare ever shows a
> "purchase" or "add payment method" screen, you've opened something this project doesn't need.

## 3. Test from your phone and a browser

1. On a laptop, open the TV player preview <https://mani-salon-tv.mani-salon-tv.workers.dev/>.
   You should see the "MANI SALON" placeholder video looping, with a sample song playing. If the
   browser blocks sound, click once.
2. On your iPhone, open <https://mani-salon-tv.mani-salon-tv.workers.dev/remote/> and log in.
3. Tap **⏭**: the song changes while the video keeps going. Try the volume slider, search
   "Two", and tap **+ Request**.
4. In Safari, tap **Share → Add to Home Screen** to make it an app-like icon called *Salon Remote*.

The prototype ships with **one promo video and two sample tracks**, so you can test before
uploading anything.

---

## 4. Prototype test: install the app on the TV

Do this **before** uploading your full library. It proves the installed app works on your exact TV.

### 4.1 Put the TV in Developer Mode

1. Connect the TV and the computer to the **same Wi-Fi**.
2. Find the computer's local IP address:
   * Windows: **Settings → Network → Properties**, the "IPv4 address" (for example `192.168.1.23`).
   * Mac: **System Settings → Wi-Fi → Details**, the "IP address".
3. On the TV, press **Home** and open **Apps**.
4. On the TV remote, type **1 2 3 4 5** with the number buttons. The *Developer Mode* window
   opens. On the 2017 smart remote, press the **123** button to get the on-screen number pad.
5. Switch **Developer mode: On**, enter the computer's IP in **Host PC IP**, and press **OK**.
6. **Restart the TV completely:** hold the power button for about 5 seconds until it turns off
   and back on. Unplugging it for 30 seconds also works.

### 4.2 Install with Apps2Samsung (easiest)

[Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung) is a free, open-source installer
(formerly "Jellyfin2Samsung") that supports Samsung TVs from 2015 on. It creates the Samsung
signing certificate for you, so you never open Tizen Studio.

1. On the computer, download the app package:
   <https://mani-salon-tv.mani-salon-tv.workers.dev/download/ManiSalonTV.wgt>
2. Download Apps2Samsung from its [Releases page](https://github.com/Apps2Samsung/Apps2Samsung/releases):
   * Windows: the `…-win-x64.zip` file (or run `winget install Apps2Samsung.Apps2Samsung`)
   * Mac: `…-macos-arm64.dmg` (Apple silicon) or `…-macos-x64.dmg` (Intel)
3. Open Apps2Samsung. It scans for your TV. If the TV isn't found, use **⋯ → Add TV by IP…**.
   The TV's IP is in **Settings → General → Network → Network Status → IP Settings**.
4. On the **Install** tab choose **Install a file…** and pick `ManiSalonTV.wgt`.
5. The first time, it asks you to **sign in to Samsung** to create your signing certificate.
   That certificate is tied to your TV and reused for future installs. Follow the window's
   instructions.
6. When it says installed, **Mani Salon TV** appears under **Apps** on the TV.

<details>
<summary>Alternative: Samsung's official Tizen Studio</summary>

1. Install [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html)
   and, in its Package Manager, the **TV Extensions** and **Samsung Certificate Extension**.
2. **Device Manager → Remote Device Manager → +**: add the TV's IP and connect.
3. **Certificate Manager → +**: choose **Samsung**, TV, and create an author certificate and a
   distributor certificate. Signing in with your Samsung account adds the TV's DUID automatically.
4. In a terminal: `tizen package -t wgt -s <your-profile> -- ManiSalonTV.wgt`, then
   `tizen install -n ManiSalonTV.wgt -t <tv-name-from-device-manager>`.
</details>

### 4.3 Run the compatibility check

1. On the TV, open **Apps → Mani Salon TV**. The promo video should start, with the music on top.
2. On your phone, open the remote, then **TV & Uploads → TV compatibility check**. After about
   30–60 seconds it fills in from the TV itself:

| Check | Expected on the UN40MU6290 |
|---|---|
| TV connected to server | ✅ yes |
| Running as installed Tizen app | ✅ yes |
| Tizen version | ✅ 3.0 |
| TV model | ✅ shows your model and firmware |
| Music started without pressing OK | ✅ yes (installed apps may autoplay sound) |
| Promo video playing | ✅ yes |
| Video + music together | ✅ after 30 s (proves the TV decodes both at once) |

3. Then test these on the TV itself:
   * From the phone, skip songs several times. **The video must not flicker or restart.**
   * Press **Home**, open **YouTube**, then go back to **Mani Salon TV**. Video and music must
     resume by themselves.
   * Turn the TV off and on, then open Mani Salon TV again.
   * Leave it running for an hour, then check the card still shows "TV connected".
   * Press the **Up** arrow on the TV remote to show the diagnostics panel, and Up again to hide it.

**If every check passes, the app is verified on your TV** and you can upload your real music and
promo video (section 8). If something fails, see [Troubleshooting](#11-troubleshooting). The
panel from the Up arrow and the card on your phone show exactly what went wrong.

### 4.4 About Developer Mode afterwards

Leave Developer Mode **on**. It doesn't affect normal TV use. None of the sources checked
confirm whether a sideloaded app keeps working after Developer Mode is switched off, so the safe
choice is to leave it on. Reinstalling (for example after a new logo) repeats 4.2 with the same
computer. The Host PC IP only matters while installing.

---

## 5. Home screen: only Mani Salon TV and YouTube

On the 2017 Samsung Smart Hub, pressing **Home** shows a bar along the bottom of the screen (the
"launcher"). The goal is to have **Mani Salon TV** and **YouTube** as the first two app tiles,
side by side, with every other app tile removed. Removing a tile does not uninstall anything:
the app stays available under **Apps**.

Use the TV remote that came with the TV (the 2017 "Smart Remote"). Its **round pad** moves
around, the **centre** of the pad is **OK/Select**, and the **Home** button has a house icon.

### Step 1: put Mani Salon TV on the bar

After installing (section 4.2) the app may only be under **Apps**.

1. Press **Home**, move to **Apps** (the four-squares tile), press **OK**.
2. Find **Mani Salon TV** (your installed apps are listed in the app list or under **My Apps**,
   depending on firmware).
3. Highlight it, then **press and hold OK** (about 2 seconds). In the menu that appears choose
   **Add to Home**. If you don't see a menu, press **Down** on the pad instead of holding OK.
4. Do the same for **YouTube** if it isn't on the bar already.

### Step 2: move them to the front, next to each other

1. Press **Home**. Highlight the **Mani Salon TV** tile.
2. Press **Down** on the pad (or hold **OK**) and choose **Move**.
3. Press **Left** until the tile is the **first app** on the bar (immediately after Samsung's
   fixed tiles), then press **OK** to drop it.
4. Highlight **YouTube**, choose **Move** the same way, and drop it **directly to the right of
   Mani Salon TV**.

### Step 3: remove every other app tile

1. Highlight a tile you don't want (for example Netflix, Prime Video, Samsung Health, e-Manual,
   Gallery, Internet).
2. Press **Down** (or hold **OK**) and choose **Remove**. Confirm if asked.
3. Repeat until only **Mani Salon TV** and **YouTube** are left after the fixed tiles.

Apps you installed from the store can also be fully deleted under **Apps → ⚙ Settings →
highlight the app → Delete**. Pre-installed apps can only be removed from the bar, not deleted.

### What will still be on the bar

Samsung's own fixed tiles on the left can't be removed on a 2017 consumer TV. Depending on
firmware they are **Settings** (gear), **Source**, **Search**, **Apps**, and sometimes
**Live TV / TV Plus** or **Universal Guide**. They take no space in the middle of the screen.
Some owners report that a **Live TV** tile comes back after the TV is unplugged; if that happens,
just remove it again.

**Result:** `⚙ Source Search Apps | Mani Salon TV | YouTube`. Staff press **Home**, the
highlight starts near **Mani Salon TV**, press **OK**, and the promo and music start.

### Optional: fewer pop-ups and ads on the home screen

* **Settings → Support → Terms & Policy**: turn off **Interest-Based Advertisement** and
  **Viewing Information Services**. This reduces "recommended" content on Samsung's screens.
* **Settings → General → Smart Features**: turn on **Autorun Smart Hub** and **Autorun Last App**
  (section 6).

---

## 6. Start automatically when the TV turns on

On 2017–2021 Samsung TVs, the settings are in **Settings → General → Smart Features**:

1. **Autorun Smart Hub → On**. The home screen opens at power-on, with Mani Salon TV
   first and highlighted, so starting it is one press of **OK**.
2. **Autorun Last App → On**. This reopens the last app used when the TV turns on. Samsung says
   it "may not be supported depending on the app", and owners report it sometimes opens Live TV
   instead. **Test it:** open Mani Salon TV, turn the TV off with the remote, wait 10 seconds,
   and turn it on. When Mani Salon TV opens it resumes video and music by itself.

Also set these so the TV doesn't switch itself off or dim during the day:

* **Settings → General → Eco Solution → Auto Power Off → Off** (otherwise the TV turns off after
  4 hours without remote presses)
* **Settings → General → Eco Solution → Energy Saving Mode → Off** (no dimming) and
  **Motion Lighting → Off**
* **Settings → General → System Manager → Time → Sleep Timer → Off**

Optional: **Settings → General → System Manager → Time → Off Timer** can switch the TV off at
closing time each day.

Powering *on* by itself is different. Samsung's "power on and launch this app" features are for
its business signage displays, not consumer TVs like the MU6290. If your menu shows an **On Timer**,
it turns the TV on but doesn't open a specific app. The realistic routine is: turn the TV on with
its remote each morning; Autorun Last App opens Mani Salon TV, or the home screen opens with it
highlighted and you press **OK**.

---

## 7. Your logo as the app icon and on the TV

The app uses the salon's own logo ("Mani Eyebrow Threading & Waxing", taken from the website and
cut out of its white box) and the salon's colours: hot pink, black and white, with the pink
sunburst rays from the promo's offer slides.

| Where | Size | Design |
|---|---|---|
| Samsung Smart Hub app icon | 512 × 512 | logo across a pink sunburst |
| iPhone home-screen icon for the remote | 180 × 180 | same design |
| TV splash screen (a moment at start-up) | 1280 × 720 background, logo up to 1200 px | logo on the pink sunburst |
| "Press OK" card, phone remote header and login | — | logo, brand pink accents |

The logo file is `tizen/logo.png`. To change it, replace that file with a PNG (transparent
background is best), run `python3 scripts/make-brand.py`, deploy (section 2.2), and **reinstall**
the TV app (section 4.2). Smart Hub only refreshes an app icon on reinstall; the splash screen and
everything else update on their own. Colours are at the top of `scripts/make-brand.py` (icons and
splash background) and in `public/tv.css` (TV screen).

### What the TV looks like

* **Start-up:** the logo on the pink sunburst with three pulsing dots, for a second or two, until
  the promo is on screen. It fades out; it never stays more than 25 seconds.
* **Normal operation:** the promo video **fullscreen with nothing on top of it**.
* **Song name:** when a song starts, a slim black tag with a pink edge, the title, artist and a
  small pink equaliser fades in at the bottom-left for about 9 seconds, then disappears. On the
  phone (**TV & Uploads → Song name on TV**) choose **Off**, **Briefly** (default) or **Always**.
* **No controls, no cursor, no clock.** Diagnostics appear only if someone presses **Up** on the
  TV remote.

---

## 8. Daily use

**Phone remote:** `…/remote/` (saved to your home screen)

* **Now playing:** previous / play-pause / next, volume, and up next.
* **Songs:** search by title or artist. **+ Request** adds to the queue; **⋯** opens
  *Play now*, *Play next*, *Add to playlist* and *Remove from playlist*.
* **Playlists** (the chips at the top of the Songs tab): **+ New playlist**, tap a playlist to see
  its songs and total length, **Play on TV** to make the TV play only that playlist (shuffled or
  in order), **⋯** to rename or delete it. "All songs" plays everything. Deleting a playlist never
  deletes songs.
* **Requests:** the queue. Reorder (↑), remove (✕) or clear it. Requests always play first, then
  the TV goes back to the current playlist.
* **Radio / live stream** (top of the Requests tab): play an internet radio station or any
  direct audio stream through the TV. The playlist pauses by itself and resumes when you tap
  **Stop** or the stream drops. Save stations you use often. See section 13 for why this is the
  closest thing to "phone → TV speaker" this TV can do.
* **TV & Uploads:**
  * **Upload** songs, promo videos and still images straight from your iPhone. Pick **hundreds of
    songs at once** and choose a playlist to put them in. Two songs upload at a time; a big video
    uploads on its own.
  * Every file is sent in 8 MB parts with an overall **percentage and time left**, a per-file
    list, and **automatic retries** when Wi-Fi drops (it waits for the connection to come back).
    The screen is kept awake while uploading. If Safari is closed or reloaded, pick the same files
    again: finished files are skipped and a half-sent file **resumes** where it stopped. Failed
    files get a **Retry failed** button.
  * Files are stored **exactly as uploaded**: no re-encoding, original resolution and quality.
    Songs and videos can be **up to 1 GB each** (long DJ mixes included).
  * Uploading a new promo video makes it the TV's promo automatically. A file with the same name
    replaces the old one, and the TV switches to the new version.
  * **Storage card:** free space left (out of 4.6 GB kept usable on the free plan), how many more
    hours of music fit, and any unfinished uploads (removed automatically after 24 hours, or tap
    **Discard**). An upload that wouldn't fit is refused before it starts.
  * Choose the promo video, or a still image instead of video; song name Off / Briefly / Always;
    shuffle; hide the sample songs; restart the song or reload the TV app remotely.
  * **TV compatibility check:** what the TV itself reports (installed app, Tizen version, model,
    promo looping from memory, next song preloaded, video + music together).

**On the TV's own remote** (inside the app). These work **with or without internet**:

| Button | What it does |
|---|---|
| **Right**, **Channel ▲**, **⏩** | next song |
| **Left**, **Channel ▼**, **⏪** | previous song |
| **Down** | song list: **▲▼** to choose (**Channel ▲▼** jumps a page), **OK** to play, **Left** or **Return** to close (it also closes by itself after 20 s) |
| **⏯ Play/Pause** | pause / resume the music |
| **OK** | starts the music if the TV ever asks; otherwise shows the song name for a few seconds |
| **Up** | diagnostics (press again to hide) |
| **Return** | ignored, so a stray press never closes the app; **Home** leaves as usual |

With internet, these buttons go through the server exactly like the phone, so the phone always
shows what the TV is really playing. Without internet they work on the songs in the **offline
pack** (the list then says "Offline pack · no internet"); when the internet returns, the TV
rejoins the phone at the next song change. The TV's own volume buttons always work.

The TV app downloads its newest player code from your Cloudflare site each time it starts, so
bug fixes and improvements reach the TV **without reinstalling**. If the internet is down when the
TV starts, the copy built into the app runs and the splash shows "Connecting…" until it's back.

### Weak or patchy internet

The TV is built to keep the salon sounding normal when the connection is poor:

* **Next song preloaded:** while a song plays, the TV downloads the next one (up to 40 MB) into
  memory, so a song change needs no internet at all.
* **Song ends while offline:** the TV plays the preloaded next song anyway (the same one the
  server would pick), or replays the current song if nothing was preloaded, and tells the server
  once the connection is back. Music doesn't stop.
* **Promo in memory:** if the promo video is **100 MB or smaller**, the TV keeps a copy in memory
  after the first loop and loops from that, using **no internet and no data** afterwards. Larger
  promos stream on every loop (see section 9).
* **Tiny check-ins:** the TV asks "anything new?" every 3 seconds; when nothing changed the answer
  is a few bytes.
* Media files have permanent cache headers, so the TV doesn't download the same file twice when
  it can avoid it.

### Offline pack: playing with no internet at all

The installed TV app keeps an **offline pack** in the TV's own storage: the promo video, the
still image, and a chosen amount of songs from the current playlist (phone: **TV & Uploads →
Offline pack → Songs to keep: Off / 1 h / 2 h (default) / 4 h / All**).

* It fills and updates **by itself** whenever the internet is up, one file at a time in the
  background, using the TV's own downloader (nothing is held in the app's memory). The same songs
  stay in the pack day to day, so it doesn't re-download.
* While the internet works, the TV **plays the stored copies** instead of downloading them again
  (saves data).
* **If the TV is switched on with no internet**, the app starts from the pack after a few seconds:
  the promo loops and the stored songs play shuffled. There's no "Connecting…" screen.
* **If the internet drops while it's playing**, it continues with songs from the pack instead of
  repeating one song.
* When the internet comes back, the TV **rejoins the phone remote at the next song change** (the
  song that is playing isn't cut off). The phone remote itself needs the internet: during an
  outage the TV plays on its own.
* It never fills the TV: it checks the TV's free space and always leaves 400 MB free; if the pack
  doesn't fit, it keeps the promo and as many songs as fit, and says so on the phone.
* Choosing **Off** deletes the stored files from the TV.
* The phone shows what's stored (promo yes/no, number of songs, MB, TV free space, last update).

This uses three standard Samsung app permissions (download, file read, file write); they are in
the app package from version 1.1.0, so install that version (section 4.2). It works only in the
installed app, not in a web browser. It has been tested against a simulated TV
(`scripts/e2e-offline.cjs`); whether your TV's storage APIs accept it is confirmed by the
**Offline pack** card on the phone after installing.

---

## 9. Preparing music and videos

**Music:** MP3 (128–320 kbps) or M4A/AAC, up to 100 MB each. Name files `Artist - Title.mp3` and
the remote shows the artist and title separately for search.

**Promo video:** MP4, **up to 1 GB**, uploaded and played in its original quality. The
UN40MU6290 decodes H.264 and HEVC up to 4K. The video plays **muted**, since the music provides
the sound. When you pick a video, the remote shows its resolution, length and average bitrate.

Two things to know about big promo files:

* **Wi-Fi:** above about 25 Mbps average bitrate the remote warns that the TV may stutter on
  Wi-Fi. A wired Ethernet cable to the TV removes that risk.
* **Under 100 MB is best:** the TV then keeps the promo in memory and loops it with no internet
  and no data use (section 8, "Weak or patchy internet").
* **Internet data:** a promo over 100 MB is streamed again on each loop. Cloudflare doesn't charge for this, but it counts against your **salon internet
  plan** if that has a data cap: a 162 MB, 2-minute loop is about 10.8 Mbps, roughly 4.9 GB per
  hour if fully re-streamed. With an unlimited plan this doesn't matter.

If you ever want a smaller file, the free [HandBrake](https://handbrake.fr) preset
**General → Fast 1080p30** (MP4, tick **Web Optimized**) keeps 1080p and usually shrinks a promo
by 3–5×.

**Still image:** JPG or PNG, 1920×1080.

**Licensing:** playing music in a business is a *public performance*. Personal streaming
subscriptions and purchased downloads don't cover it. Upload only music licensed for business
use, for example royalty-free or "business music" libraries that include a public performance
licence, or hold the performance-rights licences for your country (in the US: ASCAP, BMI, SESAC
and GMR). Your promo video must also use cleared music, or no music.

---

## 10. Costs and free-tier limits

Expected cost: **$0/month, with no payment method on file.** Everything runs on the Workers
free plan. With the TV on 12 hours a day:

| Free allowance (Workers free plan) | This app uses about |
|---|---|
| 100,000 Worker requests / day | ~18,000 / day (TV checks in every 3 s, status every 30 s, media, phone) |
| 100,000 Durable Object requests / day | same ~18,000 / day |
| 5 GB Durable Object (SQLite) storage | e.g. a 162 MB promo + 500 songs at ~4 MB = ~2.2 GB. The app keeps 0.4 GB spare and refuses uploads beyond 4.6 GB |
| 5,000,000 SQLite rows read / day | worst case ~60,000 / day: a 162 MB promo is 162 rows, re-streamed each loop for 12 h |
| 100,000 SQLite rows written / day | ~300 on a normal day; uploading 1 GB writes ~1,050 (so even 4 GB in one day is ~4,200) |
| 13,000 GB‑s DO compute / day | at most ~11,060: one Durable Object can't run more than 24 h × 128 MB a day |
| 100 MB per request (upload limit) | each upload part is 8 MB |

Even left on 24/7 it stays inside every limit. Cloudflare's documentation for the free plan:
"If you exceed any one of the free tier limits, further operations of that type will fail with
an error." Nothing is ever charged. The deploy script and the app never create R2 buckets, KV namespaces or anything with
a price. Your Google Sites website is unaffected.

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| `npm run deploy` can't find the workers.dev URL | Open **Workers & Pages** in the Cloudflare dashboard once and choose a subdomain. |
| Deploy says the token is unauthorized | Make a new token with the "Edit Cloudflare Workers" template (section 2.1); the old one may have expired. |
| A radio stream won't play | It must be a *direct* audio stream address (MP3/AAC), not a web page or a playlist file (.m3u/.pls). Open the .m3u file in a text editor and copy the http(s) address inside it. |
| Apps2Samsung can't find the TV | Same Wi-Fi? Developer Mode on with **this computer's** IP? TV fully restarted after enabling it? Try **⋯ → Add TV by IP…**. |
| Install fails with a certificate error | Use a **Samsung** certificate (Apps2Samsung's default), not the generic Tizen one. If you changed certificates, delete the old Mani Salon TV app from the TV first. |
| TV shows "Press OK to start the music" | The TV blocked autoplay with sound. Press **OK** once. The phone remote warns you when this happens. |
| Compatibility check: "Promo video failed" | Re-encode the video as in section 9. The TV shows the still image instead, so the screen is never black. |
| Video + music never both play | Use **TV & Uploads → Show: Still image**. Music keeps playing over your image. Report the diagnostics (Up arrow) so the code can be adjusted. |
| "Connecting to Mani Salon TV server…" | Check the TV's internet: **Settings → General → Network → Network Status**. |
| Remote says "TV offline" | The TV is off, the app isn't open, or the TV has no internet. |
| Music stops after some hours | Turn off Auto Power Off and Sleep Timer (section 6). The app also skips any song that stalls. |
| Forgot the remote password | Run the deploy again with a new `REMOTE_PASSWORD` (section 2.2). |

**Preview the TV screen on a computer:** open `…/?debug=1` to see the TV player with its
diagnostics panel.

---

## 12. Testing checklist

**Verified automatically on real Cloudflare infrastructure** (a temporary copy of the app with its
own storage, deleted afterwards), with a simulated TV (Chromium) and a simulated iPhone:

| Test | Result |
|---|---|
| Regression suite, 26 checks (`scripts/e2e.cjs`): playback, login, next/pause/volume, song changes never reload the promo, upload → search → request, auto-advance, radio stream start/stop/failure, compatibility card, exact byte ranges | 26 / 26 |
| 166 MB, 472 MB and **993 MB** 1080p videos (`scripts/e2e-upload.cjs`): 3 forced connection drops retried, page closed at 40% and **resumed at 40%**, file **byte-identical** (sha256), TV switches to it and loops it with music | all pass (993 MB in 122 s) |
| Files over 1 GB refused before any data is sent | pass |
| **300 songs** in one go into a new playlist (`scripts/e2e-bulk.cjs`): 12 forced drops retried, two at a time, lengths recorded ("about 3.3 h"), "Play on TV" switches the TV to the playlist | 183 MB in 81 s, all pass |
| **30-minute** and **15-minute** playback on a **2 Mbps, 300 ms** link with the internet **cut for 45 s every 3 min** (`scripts/soak.cjs`) | music silent **0.8–0.9%** of the time incl. every outage; promo looped from memory with **0 s frozen** (15 min run); no errors; no memory growth |
| A promo **over 100 MB** is streamed, never copied into TV memory | pass (166 MB) |
| Deleting 2.9 GB of files frees the storage in batches | 2.9 GB freed in ~90 s; storage back to 6 MB |
| Offline pack with a **simulated** Samsung TV (`scripts/e2e-offline.cjs`): fills the pack in app storage, plays stored copies, **app restarted with no internet** plays the promo and songs from the pack (3 song changes, no splash), rejoins the phone remote when the internet returns, "Off" deletes the files | 15 / 15, twice in a row (simulated: the real Samsung APIs can only be tested on the TV) |
| TV remote buttons (simulated Samsung, `scripts/e2e-offline.cjs`): online Right/Left/Play-Pause and picking from the song list (server agrees); with no internet Right/Left/Play-Pause and the song list work on the offline pack | all pass |
| TV code parses as ES5 (Tizen 3.0 / Chromium 47) | pass |

Not verifiable without your TV: everything below.

**To verify on the real TV** (section 4.3), in this order:

- [ ] App installs from Apps2Samsung and appears under Apps with the Mani Salon icon
- [ ] Opening it shows the pink logo splash for a moment, then the promo fullscreen with music
- [ ] "TV compatibility check" on the phone turns green (installed app, Tizen 3.0, video + music)
- [ ] Song tag appears for a few seconds when a song starts, then the screen is clean
- [ ] Skip songs 5 times from the phone: video never flickers or restarts
- [ ] Press Home → YouTube → Home → Mani Salon TV: video and music resume by themselves
- [ ] Home screen shows Mani Salon TV and YouTube side by side (section 5)
- [ ] TV off/on with the remote: Autorun Last App reopens the app (or Home shows it first)
- [ ] Radio stream from the phone plays through the TV; Stop returns to the playlist
- [ ] Upload your 162 MB promo from the iPhone; the TV switches to it; watch 3 loops for stutter
- [ ] Upload a folder of songs into a playlist; "Play on TV" plays from it
- [ ] Unplug the internet router for 2 minutes during a song change: music keeps going
- [ ] Phone → TV & Uploads → **Offline pack** shows the promo and songs stored on the TV
- [ ] Unplug the router, turn the TV off and on, open Mani Salon TV: promo and music play from the pack
- [ ] Plug the router back in: within a song, the phone remote controls the TV again
- [ ] TV remote: Right = next, Left = previous, Down = song list, ⏯ = pause (with and without internet)
- [ ] Leave running for a full day: still playing at closing time, remote still shows "TV is on"

## 13. Using the TV as a wireless speaker for my iPhone?

Not possible on this TV without hardware, and the reasons are specific: iOS only lets another
app's audio leave the phone via **AirPlay or Bluetooth**, and the UN40MU6290 has **neither**
(AirPlay 2 came to Samsung's 2018+ models; the MU6290 has no Bluetooth). Samsung's platform
also pauses a TV app's JavaScript the moment another app (YouTube, the DLNA player) is in
front, so nothing can keep the promo looping behind another app's audio.

The closest working alternative, built in: the **Radio / live stream** source (section 8), which
plays a licensed internet stream through the TV while the promo loops, pausing and resuming the
playlist automatically. Full analysis of AirPlay, DLNA, Bluetooth, WebRTC, Wi-Fi audio and
Tizen multitasking, with sources: [docs/AUDIO-OPTIONS.md](docs/AUDIO-OPTIONS.md).

## 14. How it was built and licensing

The design is based on a study of ScreenTinker, RiffPlayer and screenlite/web-player. See
[docs/RESEARCH.md](docs/RESEARCH.md) for what each does, what was reused, and why the result is a
single small app instead of a combination of those projects.

* Mani Salon TV code: MIT licence ([LICENSE](LICENSE)).
* Patterns adapted from **ScreenTinker** (MIT) are credited in
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
* **No code from RiffPlayer** is included. It is AGPL-3.0, and copying it would require
  publishing this whole app under the AGPL. Only its general idea of song-ID-guarded remote
  commands was used.
* The only build dependencies are `wrangler` (Cloudflare's CLI) and `acorn` (the ES5 check).
  There are no runtime libraries on the TV or the phone. The test uses the Playwright that is
  already installed in the Claude Code environment (`require('playwright')`).

### Project layout

```
mani-salon-tv/
├── src/worker.js          Worker router + "Salon" Durable Object: API, login, uploads,
│                          chunked media storage + range streaming, playlist/queue/live logic
├── public/                Pages, embedded into the Worker by scripts/bundle-static.mjs
│   ├── index.html, tv.js, tv.css     TV player (ES5 for Tizen 3.0 / Chromium 47)
│   ├── remote/                       Phone remote
│   └── samples/                      Prototype promo video + 2 sample songs + still image
├── tizen/                 Samsung TV app: config.xml, loader.js, icon.png (+ your logo.png)
├── scripts/deploy.sh         One-command deploy (see section 2.2)
├── scripts/build-tizen.mjs   Builds ManiSalonTV.wgt (no dependencies)
├── scripts/make-brand.py     logo.png → TV icon, iPhone icon, splash logo (or the wordmark)
├── scripts/brand-fonts/      fonts used to draw the icons
├── scripts/e2e.cjs           End-to-end test (simulated TV + iPhone)
├── scripts/e2e-upload.cjs    Large-file upload test (drops, resume, sha256, TV loop)
├── scripts/e2e-bulk.cjs      Bulk upload test (hundreds of songs into a playlist)
├── scripts/soak.cjs          Long playback on a throttled, repeatedly-cut connection
├── scripts/e2e-offline.cjs   Offline pack against a simulated Samsung TV (no-internet restart)
├── docs/AUDIO-OPTIONS.md     Why "phone → TV speaker" can't work here, and what was built instead
└── wrangler.toml          Cloudflare config (Worker name, Durable Object)
```

### Developing locally

```bash
cd mani-salon-tv
npm install
echo 'REMOTE_PASSWORD=test-pass-123' > .dev.vars
npm run dev                                         # http://localhost:8787/ (TV) and /remote/
bash scripts/seed-samples.sh http://127.0.0.1:8787 test-pass-123   # load the prototype media
npm test                                            # end-to-end test against the local server
npm run check:es5                                   # TV code must stay ES5 for Tizen 3.0
```
