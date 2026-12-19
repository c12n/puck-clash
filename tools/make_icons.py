#!/usr/bin/env python3
"""Generate Puck Clash PNG icons from the same drawing as web/icon.svg.

Binary icons are generated in CI instead of being committed, so the
repository stays text-only. Requires Pillow.

Copyright (c) 2026 c12n Apps. MIT licensed.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent


def draw(size):
    scale = size / 1024.0

    def box(x0, y0, x1, y1):
        return [x0 * scale, y0 * scale, x1 * scale, y1 * scale]

    img = Image.new("RGB", (size, size), "#0a2540")
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(box(90, 90, 934, 934), radius=180 * scale,
                        fill="#0e3a63")
    d.ellipse(box(182, 182, 842, 842), outline="#bfe3ff",
              width=max(2, int(26 * scale)))
    d.line([512 * scale, 182 * scale, 512 * scale, 842 * scale],
           fill="#e63946", width=max(2, int(30 * scale)))
    d.ellipse(box(362, 362, 662, 662), outline="#e63946",
              width=max(2, int(24 * scale)))
    d.ellipse(box(297, 482, 727, 638), fill="#111418")
    d.ellipse(box(297, 434, 727, 590), fill="#1d2126",
              outline="#f4f7fa", width=max(1, int(10 * scale)))
    try:
        font = ImageFont.truetype("DejaVuSans-Bold.ttf", int(92 * scale))
    except OSError:
        font = ImageFont.load_default()
    d.text((512 * scale, 512 * scale), "PC", font=font, fill="#ffffff",
           anchor="mm")
    return img


TARGETS = [
    ("web/icon-1024.png", 1024),
    ("web/icon-180.png", 180),
    ("ios/PuckClash/Web/icon-1024.png", 1024),
    ("ios/PuckClash/Assets.xcassets/AppIcon.appiconset/icon-1024.png", 1024),
    ("android/app/src/main/assets/web/icon-1024.png", 1024),
    ("android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png", 192),
]


def main():
    for rel, size in TARGETS:
        path = ROOT / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        draw(size).save(path)
        print("wrote", rel, size)
    return 0


if __name__ == "__main__":
    sys.exit(main())
