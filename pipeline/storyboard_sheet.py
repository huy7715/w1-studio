"""Render a clean visual storyboard sheet (storyboard.jpg) from storyboard meta.json.
usage: python storyboard_sheet.py <meta.json> <out.jpg>"""
import json
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFont, ImageOps

meta = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
out = Path(sys.argv[2])
rows = meta['rows']
if not rows:
    sys.exit('no clips in storyboard')

W, ROW_H = 1600, 252
PAD = 18
HEADER_H = 62

img = Image.new('RGB', (W, HEADER_H + len(rows) * ROW_H + PAD), '#0B141E')
draw = ImageDraw.Draw(img)


def get_font(size):
    for p in [r'C:\Windows\Fonts\seguisb.ttf', r'C:\Windows\Fonts\arialbd.ttf', r'C:\Windows\Fonts\segoeui.ttf', r'C:\Windows\Fonts\arial.ttf']:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


f_title = get_font(28)
f_head = get_font(24)
f_meta = get_font(19)
f_badge = get_font(15)

draw.text((PAD, 16), f"STORYBOARD: {meta['name']}  |  Total: {meta['totalSec']}s  ({len(rows)} clips)", font=f_title, fill='#6FF2C4')

try:
    import cv2
    detector = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    if detector.empty():
        detector = None
except (ImportError, OSError, AttributeError):
    detector = None


def paste_labeled(canvas, tile, x, y, label):
    canvas.paste(tile, (x, y))
    badge_w = max(36, len(label) * 10 + 12)
    draw.rounded_rectangle((x + 6, y + 6, x + 6 + badge_w, y + 28), radius=6, fill='#0B141E', outline='#2B5C6E', width=1)
    draw.text((x + 12, y + 7), label.upper(), font=f_badge, fill='#EDF8F5')


for idx, r in enumerate(rows):
    face_warning = ""
    if detector is None:
        face_warning = "Face check unavailable"

    y = HEADER_H + idx * ROW_H
    draw.rounded_rectangle((PAD, y, W - PAD, y + ROW_H - 12), radius=14, fill='#122232', outline='#234A59', width=2)

    if r["talking"]:
        # 9:16 vertical: 3 tall crisp tiles side-by-side
        tw, th = 122, 216
        gap = 8
        for j, label in enumerate(("in", "mid", "out")):
            x, top = PAD + 12 + j * (tw + gap), y + 12
            with Image.open(r["images"][label]) as source:
                tile = ImageOps.fit(source.convert("RGB"), (tw, th))
                if detector is not None and r["captions"]:
                    gray = ImageOps.fit(source.convert("L"), (270, 480))
                    import numpy as np
                    top_y, bottom_y = (1665, 1800) if r["chatZoom"] else (1340, 1520)
                    for fx, fy, fw, fh in detector.detectMultiScale(np.asarray(gray), minNeighbors=5):
                        overlap = max(0, min(fy + fh, bottom_y / 4) - max(fy, top_y / 4))
                        if overlap / fh > .15:
                            suggested = max(100, int(fy * 4) - 190)
                            face_warning = f"Possible face/caption overlap; review captionY ~ {suggested}"
            shade = ImageDraw.Draw(tile, "RGBA")
            shade.rectangle((tw * 880 / 1080, 0, tw, th), fill=(255, 100, 80, 45))
            shade.rectangle((0, th * 1580 / 1920, tw, th), fill=(255, 100, 80, 45))
            paste_labeled(img, tile, x, top, label)
        tx = PAD + 12 + 3 * (tw + gap) + 18
    else:
        # 16:9 gameplay: large MID preview (384x216) + stacked IN & OUT (184x104 each)
        mid_w, mid_h = 384, 216
        sub_w, sub_h = 184, 104
        mx, my = PAD + 12, y + 12
        with Image.open(r["images"]["mid"]) as source:
            mid_tile = ImageOps.fit(source.convert("RGB"), (mid_w, mid_h))
        paste_labeled(img, mid_tile, mx, my, "mid")

        sx = mx + mid_w + 8
        for j, label in enumerate(("in", "out")):
            sy = my + j * (sub_h + 8)
            with Image.open(r["images"][label]) as source:
                sub_tile = ImageOps.fit(source.convert("RGB"), (sub_w, sub_h))
            paste_labeled(img, sub_tile, sx, sy, label)
        tx = sx + sub_w + 22

    if face_warning:
        r["warnings"] = " / ".join(filter(None, (r["warnings"], face_warning)))

    tag = f"#{r['index']}   TL: {r['tlRange']}   |   SRC: {r['srcRange']}" + ("   [CHAT ZOOM]" if r['chatZoom'] else "")
    draw.text((tx, y + 16), tag, font=f_meta, fill='#6FF2C4')
    draw.text((tx, y + 52), r['headline'][:74], font=f_head, fill='#FFD584')
    for j, (label, key) in enumerate([("VO", "vo"), ("Captions", "captions"), ("Overlays", "overlays"), ("Warnings", "warnings")]):
        val = (r[key] or "—")
        color = "#FFB3B3" if key == "warnings" and r[key] else "#EDF8F5"
        draw.text((tx, y + 92 + 32 * j), f"{label}: {val[:88]}", font=f_meta, fill=color)

Path(sys.argv[1]).write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')
img.save(out, quality=92)
print(f'Storyboard image: {out}')
