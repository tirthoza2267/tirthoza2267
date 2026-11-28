# Third-party notices

## ScreenTinker (MIT)

Small patterns in `public/tv.js` and `tizen/config.xml` are adapted from the ScreenTinker
Tizen player (https://github.com/screentinker/screentinker, `tizen/js/player.js`,
`tizen/js/app.js`, `tizen/config.xml`): the muted/playsinline looping video with an `ended`
fallback, keeping the music element separate from the video, the Samsung screensaver-off call,
and omitting a content-security-policy from config.xml.

```
MIT License

Copyright (c) 2026 ScreenTinker

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## RiffPlayer (AGPL-3.0): ideas only, no code

The general idea of tagging remote commands with the song they refer to comes from RiffPlayer
Connect (https://github.com/atabayrak460/riffplayer). No RiffPlayer source code is included.

## Sample media

`public/samples/*` (placeholder video, two tone-based tracks, still image) were generated for
this project with ffmpeg and contain no third-party content.
