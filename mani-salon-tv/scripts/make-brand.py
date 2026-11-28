#!/usr/bin/env python3
"""Mani Salon TV brand assets.

From the salon logo (tizen/logo.png, any size, transparent PNG works best) this makes:
  tizen/icon.png                     512x512  Samsung Smart Hub app icon
  public/brand/apple-touch-icon.png  180x180  iPhone home-screen icon for the remote
  public/brand/logo.png              <=1200 px wide, transparent: shown on the TV splash screen
  public/brand/splash-bg.jpg         1280x720 pink sunburst behind the splash logo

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

# Salon brand (from the logo and website): hot pink, black, white.
PINK_CENTER = (255, 61, 154)   # #ff3d9a
PINK_EDGE = (200, 14, 116)     # #c80e74
RAY = (255, 255, 255, 30)      # sunburst rays, like the promo's "special" slides
WHITE = (255, 255, 255)
BLACK = (17, 17, 17)
GOLD = WHITE                   # kept for the wordmark fallback
IVORY = WHITE


def font(name, size):
    return ImageFont.truetype(os.path.join(FONTS, name), size)


def background(w, h=None, rays=24):
    """Hot-pink radial gradient with soft sunburst rays (as on the promo's offer slides)."""
    h = h or w
    img = Image.new("RGB", (w, h), PINK_EDGE)
    px = img.load()
    cx, cy = w * 0.5, h * 0.5
    maxd = math.hypot(w, h) * 0.55
    for y in range(h):
        for x in range(w):
            t = min(1.0, math.hypot(x - cx, y - cy) / maxd)
            t = t * t * (3 - 2 * t)  # smoothstep
            px[x, y] = tuple(int(PINK_CENTER[i] * (1 - t) + PINK_EDGE[i] * t) for i in range(3))
    img = img.convert("RGBA")
    # rays: alternating wedges, drawn large then down-sampled for smooth edges
    S = 2
    layer = Image.new("RGBA", (w * S, h * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    R = math.hypot(w, h) * S
    for k in range(rays):
        a0 = 2 * math.pi * k / rays
        a1 = a0 + math.pi / rays
        d.polygon([(cx * S, cy * S), (cx * S + R * math.cos(a0), cy * S + R * math.sin(a0)), (cx * S + R * math.cos(a1), cy * S + R * math.sin(a1))], fill=RAY)
    layer = layer.resize((w, h), Image.LANCZOS)
    img.alpha_composite(layer)
    # soft white glow in the centre so the black-outlined logo pops
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    r = min(w, h) * 0.36
    gd.ellipse([cx - r * 1.6, cy - r, cx + r * 1.6, cy + r], fill=(255, 255, 255, 70))
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(min(w, h) * 0.12)))
    return img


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
    if logo is not None:
        place_logo(img, logo, 0.90)  # wide logo: use nearly the full width of the tile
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
    background(1280, 720, rays=28).convert("RGB").save(os.path.join(ROOT, "public", "brand", "splash-bg.jpg"), quality=86, optimize=True, progressive=False)
    if logo is not None:
        lg = logo.copy()
        lg.thumbnail((1200, 1200), Image.LANCZOS)
        lg.save(out_logo, optimize=True)
    elif os.path.exists(out_logo):
        os.remove(out_logo)  # the TV splash falls back to the typeset wordmark
    print("Wrote tizen/icon.png, public/brand/apple-touch-icon.png" + (", public/brand/logo.png" if logo is not None else ""))


if __name__ == "__main__":
    sys.exit(main())
