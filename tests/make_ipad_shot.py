#!/usr/bin/env python3
"""Composite dashboard screenshot into a transparent-background iPad frame.

Recreates the supplied iPad illustration (black rounded bezel, white screen,
two small buttons on the top edge) as a transparent PNG: the page background
is removed, and the supplied white screen is replaced by the dashboard shot.
Usage: python3 tests/make_ipad_shot.py <desktop-overview.png> [site/ipad-dashboard.png]
(Source shot: tests/mobile_e2e.py saves it to mobile-shots/desktop-overview.png)
"""
from PIL import Image, ImageDraw

import sys
SRC = sys.argv[1] if len(sys.argv) > 1 else "desktop-overview.png"  # dashboard at 1440x1000 @2x
OUT = sys.argv[2] if len(sys.argv) > 2 else "site/ipad-dashboard.png"

W, H = 2048, 1448                 # outer canvas (transparent)
BEZEL = 74                        # black frame thickness
OUTER_R = 110                     # outer corner radius
INNER_R = 44                      # screen corner radius
MARGIN_X, MARGIN_TOP = 26, 34     # room for top-edge buttons + shadow-less margin

canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
d = ImageDraw.Draw(canvas)

body_box = [MARGIN_X, MARGIN_TOP, W - MARGIN_X, H - 26]
# top-edge buttons (volume/power stubs like the reference), drawn before body edges overlap sides
btn_w, btn_h = 118, 16
for bx in (int(W * 0.30), int(W * 0.30) + btn_w + 26):
    d.rounded_rectangle([bx, MARGIN_TOP - 10, bx + btn_w, MARGIN_TOP + 14], radius=8,
                        fill=(24, 24, 28, 255), outline=(70, 70, 78, 255), width=2)

# iPad body: black bezel with a subtle lighter edge
d.rounded_rectangle(body_box, radius=OUTER_R, fill=(10, 10, 13, 255),
                    outline=(96, 96, 106, 255), width=3)
d.rounded_rectangle([body_box[0] + 5, body_box[1] + 5, body_box[2] - 5, body_box[3] - 5],
                    radius=OUTER_R - 5, outline=(38, 38, 44, 255), width=2)

inner = [body_box[0] + BEZEL, body_box[1] + BEZEL, body_box[2] - BEZEL, body_box[3] - BEZEL]
iw, ih = inner[2] - inner[0], inner[3] - inner[1]

# dashboard screenshot scaled to cover the screen area (top-anchored crop)
shot = Image.open(SRC).convert("RGB")
scale = max(iw / shot.width, ih / shot.height)
shot = shot.resize((round(shot.width * scale), round(shot.height * scale)), Image.LANCZOS)
left = (shot.width - iw) // 2
shot = shot.crop((left, 0, left + iw, ih))

mask = Image.new("L", (iw, ih), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, iw - 1, ih - 1], radius=INNER_R, fill=255)
canvas.paste(shot, (inner[0], inner[1]), mask)

# screen edge highlight + tiny camera in top bezel
d.rounded_rectangle(inner, radius=INNER_R, outline=(52, 52, 60, 255), width=2)
cx, cy, cr = W // 2, body_box[1] + BEZEL // 2, 11
d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(30, 32, 40, 255), outline=(90, 92, 102, 255), width=2)
d.ellipse([cx - 4, cy - 4, cx + 4, cy + 4], fill=(12, 14, 20, 255))

canvas.save(OUT, optimize=True)
print("wrote", OUT, canvas.size)
