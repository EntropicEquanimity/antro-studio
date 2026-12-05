#!/usr/bin/env python3
"""Regenerate the studio app icons from the mark in web/logo.svg.

The tentative logo lives in two places and both are plain files:
  web/logo.svg               the compact mark: sidebar, browser tab icon (the web UI reads only this)
  assets/logo-source.png     the full wordmark artwork, kept as the reference
To swap the logo: replace web/logo.svg, update the MARK constants below to match (rounded
red square + triangle), then run  python tools/brand/make-icons.py  (needs Pillow).
Output: tools/installer/studio.ico (installer, shortcuts, uninstall entry).
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
BOX = (232, 69, 44, 255)       # fill of the rounded square in logo.svg
TRI = (200, 209, 217, 255)     # fill of the triangle in logo.svg
CORNER = 15 / 64               # rx / width
POINTS = [(24, 17), (51, 32), (24, 47)]  # triangle in the 64 x 64 viewBox


def render(size):
    big = size * 8
    im = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, big - 1, big - 1), radius=int(big * CORNER), fill=BOX)
    d.polygon([(x * big / 64, y * big / 64) for x, y in POINTS], fill=TRI)
    return im.convert("RGBa").resize((size, size), Image.LANCZOS).convert("RGBA")


if __name__ == "__main__":
    render(256).save(ROOT / "tools" / "installer" / "studio.ico", sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
