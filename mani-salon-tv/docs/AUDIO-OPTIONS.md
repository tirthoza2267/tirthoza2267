# Can the TV act as a wireless speaker for my iPhone?

**Goal:** play YouTube, Spotify or any other iPhone app through the TV's speakers while the
promotional video keeps looping, with the default playlist pausing and resuming automatically.

**Short answer:** not on a Samsung UN40MU6290 (2017, Tizen 3.0), with no extra hardware. Two
independent walls block it: the iPhone cannot hand another app's audio to anything except
AirPlay or Bluetooth, and this TV has neither. The closest working alternative is built into
Mani Salon TV: a **"Radio / live stream"** source that plays an internet audio stream through
the TV, pauses the playlist automatically, and resumes it when the stream stops.

The rest of this document goes through every approach that was asked about, with the evidence.

## Why arbitrary iPhone audio cannot reach this TV

### 1. The iPhone side: only AirPlay and Bluetooth can carry another app's sound

iOS gives apps and web pages no way to capture the audio another app is playing. Spotify's or
YouTube's sound can only leave the phone through the system audio routes: the built-in speaker,
wired headphones, Bluetooth, or AirPlay. Specifically:

* Safari on iOS does not support `getDisplayMedia()` at all (every iOS version is listed as
  "Not supported" on [caniuse](https://caniuse.com/mdn-api_mediadevices_getdisplaymedia)), and a
  WebKit engineer noted there is no system API to capture application audio output
  ([WebKit bug 211829](https://bugs.webkit.org/show_bug.cgi?id=211829)). So a web page (like the
  phone remote) cannot capture Spotify or YouTube and send it anywhere.
* Streaming services also forbid it. Spotify's terms restrict playback to its own apps and
  personal, non-commercial use; playing it in a business needs a separate business-music
  licence. YouTube's terms likewise limit the service to personal, non-commercial use. Mani Salon
  TV does not route around those restrictions.

### 2. The TV side: no AirPlay, no Bluetooth

| Route | UN40MU6290 (2017) | Evidence |
|---|---|---|
| **AirPlay 2** | Not supported | Samsung added AirPlay 2 to 2018 and 2019 models by firmware update; Samsung's support page lists models from 2018 onward ([Samsung](https://www.samsung.com/uk/support/tv-audio-video/streaming-through-airplay), [MacRumors](https://www.macrumors.com/2019/05/13/samsung-smart-tvs-airplay-2-tv-app)). Samsung notes Evolution kits don't add it. No 2017 Samsung model has it. |
| **Bluetooth audio in** | Not available | The MU6290 has no Bluetooth: third-party spec listings show "Bluetooth: No" ([tvsfaq](https://tvsfaq.com/en/specifications/samsung-un40mu6290)) and Samsung's own spec sheet lists Wi-Fi Direct, DLNA and screen mirroring but no Bluetooth ([Samsung spec sheet PDF](https://image-us.samsung.com/SamsungUS/s7/home/televisions-and-home-theater/tvs/full-hd/pd/un40mu6290fxza/TV_MU6290_071417_1.pdf)). Samsung's "Sound Mirroring" (phone → TV speakers over Bluetooth) therefore doesn't exist on this set. |
| **Screen mirroring (Miracast)** | Android only | The TV's "Mobile to TV mirroring" is Miracast. iPhones don't support Miracast. |
| **DLNA** | Present, but useless here | The TV is a DLNA renderer, but "casting" to it launches Samsung's own media player app, which **replaces** Mani Salon TV (see "Independent playback" below), so the promo video stops. iOS apps also can't push Spotify/YouTube audio over DLNA (same capture problem as above). |

### 3. Independent audio and video inside Tizen: one app at a time

Samsung's multitasking guide for TVs states: *"When the user switches from your application to
another application or TV channel, JavaScript execution is paused, and your application must save
its current state to RAM and hide in the background"*, and the model table includes
*"Tizen 3.0 (2017) — All model groups"*
([Samsung multitasking guide](https://developer.samsung.com/smarttv/develop/guides/fundamentals/multitasking.html)).

Consequences:

* Mani Salon TV cannot keep the promo video running while YouTube, the DLNA player, or any
  other app is on screen. One foreground app owns the screen and the speakers.
* The YouTube app can't be used as "the music" behind the promo for the same reason.
* Within Mani Salon TV, video and audio **are** independent: the promo `<video>` and the music
  `<audio>` are separate elements, which is how song changes never touch the video. That's as far
  as independence goes on this platform.

### 4. WebRTC / Wi-Fi audio from the phone into the app

Even setting aside that the phone can't capture other apps' audio, pushing *live* audio from the
phone into the TV app is unverified on this hardware:

* Samsung's web-engine table lists the 2017 engine as M47 (Chromium 47). Its WebRTC row for
  Tizen 3.0 can't be confirmed as supported, and a 2017 developer reported a WebRTC sample that
  worked in the emulator but not on a real Tizen 3.0 TV
  ([Samsung spec page](https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html),
  [Tizen forum](https://developer.tizen.org/?p=9296)).
* A phone-to-TV live link would also need a relay server with persistent connections, which
  the Cloudflare free plan is not designed for, and it would stop the moment the phone locked
  or left Wi-Fi. It would also carry only the microphone, not Spotify.

So no implementation was attempted. It would not meet "reliable and easy for employees".

## What was built instead: "Radio / live stream"

In the phone remote, **Requests → Radio / live stream**:

* Enter a station name and a **direct audio stream address** (an MP3 or AAC stream URL, the
  kind an internet-radio directory lists), tap **Play now** or **Save station**.
* The TV plays it in place of the playlist; the promo video keeps looping; the TV overlay shows
  the station name and "Live".
* **Stop, back to playlist** resumes the playlist. If the stream drops, errors, stalls for about
  a minute, or never starts within 45 seconds, the TV reports it and the playlist resumes by
  itself. The remote shows what happened.
* Volume and the rest of the remote work as usual.

Verified by the automated end-to-end test (`scripts/e2e.cjs`) against the deployed site:
stream starts within a poll interval, playlist resumes on stop, playlist resumes automatically on
a broken stream, and the promo `<video>` element is never reloaded during any of it.

**Licensing note:** an internet radio station playing in a business is still a public
performance. Use stations or services that are licensed for commercial/background use (several
"business music" providers offer licensed streams; many hobby stations such as SomaFM explicitly
prohibit commercial use without a separate licence). Your performance-rights obligations
(ASCAP/BMI/SESAC/GMR in the US) are the same as for the uploaded playlist.

## If you ever want true "phone → TV speakers"

The only no-computer options are hardware, which you said not to add, listed here for completeness:

* Any **2018+ Samsung TV** with AirPlay 2, or
* A **Bluetooth audio receiver** (≈ $15) into the TV's optical/HDMI input — but the TV would then
  be on that input, so the promo video would have to come from the same device.

Neither is part of this project.
