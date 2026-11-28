#!/usr/bin/env python3
"""Turn the salon logo (any size PNG/JPG) into the 512x512 Samsung TV app icon.

The logo is scaled to fit inside a 512x512 square with a margin, centred on the salon's
background colour, so non-square logos are never stretched.

    python3 scripts/make-icon.py tizen/logo.png tizen/icon.png [#2a1433]
"""
import sys
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
bg = sys.argv[3] if len(sys.argv) > 3 else "#2a1433"
SIZE, MARGIN = 512, 40

logo = Image.open(src).convert("RGBA")
logo.thumbnail((SIZE - 2 * MARGIN, SIZE - 2 * MARGIN), Image.LANCZOS)
canvas = Image.new("RGBA", (SIZE, SIZE), bg)
canvas.alpha_composite(logo, ((SIZE - logo.width) // 2, (SIZE - logo.height) // 2))
canvas.convert("RGB").save(dst, "PNG", optimize=True)
print(f"Wrote {dst} ({SIZE}x{SIZE}) from {src}")
