#!/usr/bin/env python3
"""Mani Salon TV brand assets.

From the salon logo (tizen/logo.png, any size, transparent PNG works best) this makes:
  tizen/icon.png                     512x512  Samsung Smart Hub app icon
  public/brand/apple-touch-icon.png  180x180  iPhone home-screen icon for the remote
  public/brand/logo.png              <=900 px wide, transparent: shown on the TV splash screen

Without a logo it draws an elegant "Mani / SALON" wordmark instead, so the app always has a
finished look. Re-run after changing the logo:  python3 scripts/make-brand.py
"""
import math
import os
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
FONTS = os.path.join(ROOT, "scripts", "brand-fonts")
LOGO = os.path.join(ROOT, "tizen", "logo.png")

PLUM_CENTER = (74, 33, 78)     # #4a214e
PLUM_EDGE = (24, 9, 27)        # #18091b
GOLD = (222, 190, 140)         # champagne
GOLD_DIM = (222, 190, 140, 90)
IVORY = (250, 244, 238)


def font(name, size):
    return ImageFont.truetype(os.path.join(FONTS, name), size)


def background(size):
    """Radial plum gradient with a soft vignette."""
    w = h = size
    img = Image.new("RGB", (w, h), PLUM_EDGE)
    px = img.load()
    cx, cy = w * 0.5, h * 0.42
    maxd = math.hypot(w, h) * 0.62
    for y in range(h):
        for x in range(w):
            t = min(1.0, math.hypot(x - cx, y - cy) / maxd)
            t = t * t * (3 - 2 * t)  # smoothstep
            px[x, y] = tuple(int(PLUM_CENTER[i] * (1 - t) + PLUM_EDGE[i] * t) for i in range(3))
    return img.convert("RGBA")


def ring(img, inset, width, color):
    d = ImageDraw.Draw(img)
    s = img.size[0]
    d.ellipse([inset, inset, s - inset, s - inset], outline=color, width=width)


def wordmark(size, color_main=IVORY, color_sub=GOLD):
    """'Mani' in Cormorant Garamond over letter-spaced 'SALON' in Inter, on transparency."""
    w = h = size
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    f1 = font("cormorant-600.woff", int(size * 0.30))
    f2 = font("inter-600.woff", int(size * 0.072))
    main = "Mani"
    b = d.textbbox((0, 0), main, font=f1)
    mw, mh = b[2] - b[0], b[3] - b[1]
    sub = "S A L O N"
    b2 = d.textbbox((0, 0), sub, font=f2)
    sw, sh = b2[2] - b2[0], b2[3] - b2[1]
    gap = int(size * 0.05)
    top = (h - (mh + gap + sh)) // 2
    d.text(((w - mw) // 2 - b[0], top - b[1]), main, font=f1, fill=color_main)
    # thin rule between the words
    ry = top + mh + gap // 2
    d.line([(w * 0.38, ry), (w * 0.62, ry)], fill=color_sub, width=max(1, size // 256))
    d.text(((w - sw) // 2 - b2[0], ry + gap // 2 - b2[1]), sub, font=f2, fill=color_sub)
    return layer


def place_logo(canvas, logo, box_frac):
    s = canvas.size[0]
    box = int(s * box_frac)
    lg = logo.copy()
    lg.thumbnail((box, box), Image.LANCZOS)
    # soft shadow so light logos stay readable on plum
    sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    a = lg.split()[3] if lg.mode == "RGBA" else Image.new("L", lg.size, 255)
    shadow = Image.new("RGBA", lg.size, (0, 0, 0, 110))
    shadow.putalpha(a.point(lambda v: v * 110 // 255))
    ox, oy = (s - lg.width) // 2, (s - lg.height) // 2
    sh.alpha_composite(shadow, (ox, oy + max(2, s // 100)))
    canvas.alpha_composite(sh.filter(ImageFilter.GaussianBlur(max(2, s // 60))))
    canvas.alpha_composite(lg if lg.mode == "RGBA" else lg.convert("RGBA"), (ox, oy))


def icon(size, logo):
    img = background(size)
    ring(img, int(size * 0.075), max(2, size // 150), GOLD_DIM)
    if logo is not None:
        place_logo(img, logo, 0.62)
    else:
        img.alpha_composite(wordmark(size))
    return img


def main():
    logo = None
    if os.path.exists(LOGO):
        logo = Image.open(LOGO).convert("RGBA")
        bbox = logo.getbbox()  # trim transparent margins
        if bbox:
            logo = logo.crop(bbox)
        print(f"Using logo {LOGO} ({logo.width}x{logo.height})")
    else:
        print("No tizen/logo.png yet: using the Mani Salon wordmark")

    os.makedirs(os.path.join(ROOT, "public", "brand"), exist_ok=True)
    icon(512, logo).convert("RGB").save(os.path.join(ROOT, "tizen", "icon.png"), optimize=True)
    icon(180, logo).convert("RGB").save(os.path.join(ROOT, "public", "brand", "apple-touch-icon.png"), optimize=True)
    out_logo = os.path.join(ROOT, "public", "brand", "logo.png")
    if logo is not None:
        lg = logo.copy()
        lg.thumbnail((900, 900), Image.LANCZOS)
        lg.save(out_logo, optimize=True)
    elif os.path.exists(out_logo):
        os.remove(out_logo)  # the TV splash falls back to the typeset wordmark
    print("Wrote tizen/icon.png, public/brand/apple-touch-icon.png" + (", public/brand/logo.png" if logo is not None else ""))


if __name__ == "__main__":
    sys.exit(main())
