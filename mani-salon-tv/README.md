# Mani Salon TV

A promotional video that loops on the salon TV all day, with background music you control from
your iPhone. You can search songs, take requests, skip, pause and change the volume, and changing
songs never interrupts the video.

* **TV:** an installed Samsung app called **Mani Salon TV** with your logo on the Smart Hub
  home screen. Built for the 2017 **Samsung UN40MU6290 (Tizen 3.0)**.
* **Phone remote:** `https://<your-site>.workers.dev/remote/`, protected by a password. Add it to
  your iPhone home screen.
* **Hosting:** Cloudflare's free tier (Workers, static assets and R2 storage). No computer runs
  during the day and there is no extra hardware.
* **Your Google Sites website is not touched.**

```
 iPhone remote ──HTTPS──▶  Cloudflare Worker  ◀──polls every 3 s──  Samsung TV app
 (search, request,          • /api   state, queue, login           • <video> promo, muted, loops forever
  skip, volume, upload)     • /media streams from R2               • <audio> music, one song at a time
                            • R2: songs, videos, state.json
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
12. [How it was built and licensing](#12-how-it-was-built-and-licensing)

---

## 1. Before you start

You need:

| What | Why |
|---|---|
| A free **Cloudflare** account | Hosts the remote, the API and your media |
| This **GitHub** repository (you already have it) | Deploys to Cloudflare automatically |
| A free **Samsung account** | Signs the TV app so the TV accepts it |
| **One time only:** a Windows or Mac computer (a borrowed one is fine) on the **same Wi-Fi as the TV** | Installs the app onto the TV. It's not needed afterwards. |

> **Why a computer once?** Samsung TVs only install apps that are signed and pushed from a device
> on the same network in Developer Mode. Nothing can do this from the cloud. The computer is
> needed for about 15 minutes, then never again for daily use. (Apps2Samsung also runs on
> Android phones; on an iPhone it needs a computer anyway.)

---

## 2. Put the server on Cloudflare

### 2.1 Create the Cloudflare account and turn on R2

1. Sign up at <https://dash.cloudflare.com/sign-up>.
2. In the dashboard, open **Workers & Pages** once. If asked, pick your free **workers.dev
   subdomain** (for example `manisalon`). Your links will look like
   `https://mani-salon-tv.manisalon.workers.dev`.
3. Open **R2 Object Storage** and click **Purchase R2 Plan / Enable R2**. Cloudflare asks for a
   payment method to enable R2, but the free allowance is 10 GB of storage with free downloads.
   This app stays far inside it (see [Costs](#10-costs-and-free-tier-limits)).
   *Optional:* **Manage Account → Billing → Notifications** can email you if usage ever starts.

### 2.2 Create an API token

1. Go to **My Profile → API Tokens → Create Token**.
2. Use the **"Edit Cloudflare Workers"** template.
3. Check that the permissions include **Workers Scripts: Edit** and **Workers R2 Storage: Edit**.
   Add R2 if it is missing.
4. Under *Account Resources* choose your account, then **Continue → Create Token**, and copy the token.
5. Copy your **Account ID**. It's on the right side of the dashboard's Workers & Pages overview
   page, or in the browser address bar after `dash.cloudflare.com/`.

### 2.3 Add three secrets to GitHub

In this repository on GitHub, go to **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from 2.2 |
| `CLOUDFLARE_ACCOUNT_ID` | your account ID |
| `REMOTE_PASSWORD` | the password for your phone remote (use 10+ characters) |

### 2.4 Deploy

Go to **Actions → Mani Salon TV → Run workflow**. The deploy also runs automatically whenever
something in `mani-salon-tv/` changes.

When it finishes (about 2 minutes), open the run. The **Summary** lists your three links:

* **TV player preview:** `https://mani-salon-tv.<subdomain>.workers.dev/`
* **Phone remote:** `https://mani-salon-tv.<subdomain>.workers.dev/remote/`
* **TV app package:** `https://mani-salon-tv.<subdomain>.workers.dev/download/ManiSalonTV.wgt`

To change the password later, update the `REMOTE_PASSWORD` secret and run the workflow again.
Every phone is logged out automatically.

---

## 3. Test from your phone and a browser

1. On a laptop, open the **TV player preview** link. You should see the "MANI SALON" placeholder
   video looping, with a sample song playing. If the browser blocks sound, click once.
2. On your iPhone, open the **phone remote** link and log in.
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

1. On the computer, download the app package from the **TV app package** link in step 2.4
   (`…/download/ManiSalonTV.wgt`).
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

On the 2017 Smart Hub, the home-screen bar (the "launcher") holds shortcuts. Apps you remove from
the bar stay installed under **Apps**.

**Put the two apps first:**
1. Press **Home**, highlight **Mani Salon TV**, press **Down** (or hold **OK**) and choose **Move**.
2. Move it to the first position and press **OK**. Do the same for **YouTube** in second place.
   If YouTube isn't on the bar, open **Apps**, highlight YouTube, hold **OK** and choose
   **Add to Home**.

**Remove the rest:**
1. Highlight a shortcut you don't want, press **Down** (or hold **OK**) and choose **Remove**.
2. Repeat for each one. Apps you installed yourself can also be deleted completely from
   **Apps → Settings (gear) → Delete**.

**What can't be removed:** the fixed system items on the 2017 bar (**Source**, **Apps**,
**Settings**/menu and, depending on firmware, **Samsung TV Plus** or **Live TV**) are part of
Smart Hub. Pre-installed apps can't be deleted, only removed from the bar. Some owners report a
Live TV shortcut coming back after standby. If that happens, remove it again. The result is
*Mani Salon TV* and *YouTube* first, followed only by Samsung's fixed system entries.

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

## 7. Your logo as the app icon

1. Save your logo as a PNG (a transparent background looks best; square or wide both work).
2. On GitHub, open the folder `mani-salon-tv/tizen/`, choose **Add file → Upload files**, upload
   it named **`logo.png`**, and commit.
3. The workflow turns it into the 512×512 TV icon on the salon's plum background and rebuilds
   the app.
4. **Reinstall** the app on the TV (repeat 4.2 with the new `ManiSalonTV.wgt`). An app icon only
   changes when the app is reinstalled.

To change the background colour, edit `#2a1433` in `scripts/make-icon.py`.

---

## 8. Daily use

**Phone remote:** `…/remote/` (saved to your home screen)

* **Now playing:** previous / play-pause / next, volume, and up next.
* **Songs:** search by title or artist. **+ Request** adds to the queue and **▶** plays now.
* **Requests:** the queue. Reorder (↑), remove (✕) or clear it. When it's empty the TV shuffles
  your library and avoids recent repeats.
* **TV & Uploads:**
  * Upload songs, promo videos and still images straight from your iPhone. Uploading a new
    promo video makes it the TV's promo automatically (the TV switches within a few seconds).
  * Choose the promo video, or a still image instead of video.
  * Show or hide the song name on the TV, turn shuffle on or off, and hide the sample songs.
  * Restart the current song, or reload the TV app remotely.
  * Compatibility card and the TV's last check-in time.

**On the TV remote** (inside the app): **OK** starts music if the TV ever asks, **Up** toggles
diagnostics, **Return** is ignored so a stray press can't stop the music, and **Home** leaves
the app as usual.

The TV app downloads its newest player code from your Cloudflare site each time it starts, so
bug fixes and improvements reach the TV **without reinstalling**. If the internet is down when the
TV starts, the copy built into the app runs and shows "Connecting…" until the internet is back.

---

## 9. Preparing music and videos

**Music:** MP3 (128–320 kbps) or M4A/AAC, up to 95 MB each. Name files `Artist - Title.mp3` and
the remote shows the artist and title separately for search.

**Promo video:** for the 2017 TV, use MP4 with **H.264** video and AAC audio, **1920×1080 or
1280×720**, 30 fps, about 4–8 Mbps, under 95 MB. A 1–3 minute loop is ideal. The video plays
**muted**, since the music provides the sound. To convert any video, use the free
[HandBrake](https://handbrake.fr): preset **General → Fast 1080p30**, format **MP4**, and tick
**Web Optimized**.

**Still image:** JPG or PNG, 1920×1080.

**Licensing:** playing music in a business is a *public performance*. Personal streaming
subscriptions and purchased downloads don't cover it. Upload only music licensed for business
use, for example royalty-free or "business music" libraries that include a public performance
licence, or hold the performance-rights licences for your country (in the US: ASCAP, BMI, SESAC
and GMR). Your promo video must also use cleared music, or no music.

---

## 10. Costs and free-tier limits

Expected cost: **$0/month**. With the TV on 12 hours a day:

| Service | Free allowance | This app uses about |
|---|---|---|
| Workers requests | 100,000 / day | ~16,000 / day (TV checks every 3 s, plus streaming) |
| Static pages (TV page, remote) | unlimited | — |
| R2 storage | 10 GB | ~4 MB per song: about 2,000 songs plus videos |
| R2 reads (Class B) | 10 million / month | ~450,000 / month |
| R2 writes (Class A) | 1 million / month | ~45,000 / month (TV status every 30 s, uploads) |
| R2 download bandwidth | free | — |

Even left on 24/7 it stays well inside every limit. Your Google Sites website is unaffected
and costs nothing extra.

---

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| Workflow says "Skipping deploy" | Add the three GitHub secrets (2.3) and run it again. |
| Workflow error about a workers.dev subdomain | Open **Workers & Pages** in the Cloudflare dashboard once and choose a subdomain. |
| Workflow error mentioning R2 | Enable R2 in the dashboard (2.1) and check the token has **Workers R2 Storage: Edit**. |
| Apps2Samsung can't find the TV | Same Wi-Fi? Developer Mode on with **this computer's** IP? TV fully restarted after enabling it? Try **⋯ → Add TV by IP…**. |
| Install fails with a certificate error | Use a **Samsung** certificate (Apps2Samsung's default), not the generic Tizen one. If you changed certificates, delete the old Mani Salon TV app from the TV first. |
| TV shows "Press OK to start the music" | The TV blocked autoplay with sound. Press **OK** once. The phone remote warns you when this happens. |
| Compatibility check: "Promo video failed" | Re-encode the video as in section 9. The TV shows the still image instead, so the screen is never black. |
| Video + music never both play | Use **TV & Uploads → Show: Still image**. Music keeps playing over your image. Report the diagnostics (Up arrow) so the code can be adjusted. |
| "Connecting to Mani Salon TV server…" | Check the TV's internet: **Settings → General → Network → Network Status**. |
| Remote says "TV offline" | The TV is off, the app isn't open, or the TV has no internet. |
| Music stops after some hours | Turn off Auto Power Off and Sleep Timer (section 6). The app also skips any song that stalls. |
| Forgot the remote password | Change the `REMOTE_PASSWORD` GitHub secret and re-run the workflow. |

**Preview the TV screen on a computer:** open `…/?debug=1` to see the TV player with its
diagnostics panel.

---

## 12. How it was built and licensing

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
  There are no runtime libraries on the TV or the phone.

### Project layout

```
mani-salon-tv/
├── src/worker.js          Cloudflare Worker: API, login, uploads, R2 media streaming, playlist logic
├── public/                Static pages (free on Cloudflare)
│   ├── index.html, tv.js, tv.css     TV player (ES5 for Tizen 3.0 / Chromium 47)
│   ├── remote/                       Phone remote
│   └── samples/                      Prototype promo video + 2 sample songs + still image
├── tizen/                 Samsung TV app: config.xml, loader.js, icon.png (+ your logo.png)
├── scripts/build-tizen.mjs   Builds ManiSalonTV.wgt (no dependencies)
├── scripts/make-icon.py      logo.png → 512×512 icon.png
└── wrangler.toml          Cloudflare config (Worker name, R2 bucket)
```

### Developing locally

```bash
cd mani-salon-tv
npm install
echo 'REMOTE_PASSWORD=test-pass-123' > .dev.vars
npm run dev                 # http://localhost:8787/ (TV) and /remote/ (password test-pass-123)
npm run check:es5           # TV code must stay ES5 for Tizen 3.0
npm run build:tizen -- --server https://mani-salon-tv.<subdomain>.workers.dev
```
