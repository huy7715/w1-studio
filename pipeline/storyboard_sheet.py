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

W, ROW_H = 1280, 210
THUMB_W, THUMB_H = 320, 180
PAD = 16
HEADER_H = 60

img = Image.new('RGB', (W, HEADER_H + len(rows) * ROW_H + PAD), '#0B141E')
draw = ImageDraw.Draw(img)

def get_font(size):
    for p in [r'C:\Windows\Fonts\arialbd.ttf', r'C:\Windows\Fonts\segoeui.ttf', r'C:\Windows\Fonts\arial.ttf']:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

f_title = get_font(26)
f_head = get_font(22)
f_meta = get_font(18)
f_vo = get_font(19)

draw.text((PAD, 16), f"STORYBOARD: {meta['name']}  |  Total: {meta['totalSec']}s  ({len(rows)} clips)", font=f_title, fill='#6FF2C4')

try:
    import cv2
    detector = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    if detector.empty():
        detector = None
except (ImportError, OSError, AttributeError):
    detector = None

for idx, r in enumerate(rows):
    face_warning = ""
    if detector is None:
        face_warning = "Face check unavailable"

    y = HEADER_H + idx * ROW_H
    draw.rounded_rectangle((PAD, y, W - PAD, y + ROW_H - 12), radius=14, fill='#122232', outline='#234A59', width=2)
    for j, label in enumerate(("in", "mid", "out")):
        w, h = 99, 176
        x, top = PAD + 8 + j * 104, y + 5
        with Image.open(r["images"][label]) as source:
            tile = ImageOps.fit(source.convert("RGB"), (w, h))
            if not r["talking"]:
                tile = Image.new("RGB", (w, h), "#0b141e")
                tile.paste(ImageOps.fit(source.convert("RGB"), (95, 53)), (2, 43))
        if detector is not None and r["captions"] and r["talking"]:
            with Image.open(r["images"][label]) as source:
                gray = ImageOps.fit(source.convert("L"), (270, 480))
            import numpy as np
            top_y, bottom_y = (1665,1800) if r["chatZoom"] else (1340,1520)
            for fx, fy, fw, fh in detector.detectMultiScale(np.asarray(gray), minNeighbors=5):
                overlap = max(0, min(fy+fh,bottom_y/4) - max(fy,top_y/4))
                if overlap / fh > .15:
                    suggested = max(100, int(fy*4)-190)
                    face_warning = f"Possible face/caption overlap; review captionY ~ {suggested}"
        shade = ImageDraw.Draw(tile, "RGBA")
        shade.rectangle((w*880/1080, 0, w, h), fill=(255,100,80,45))
        shade.rectangle((0, h*1580/1920, w, h), fill=(255,100,80,45))
        img.paste(tile, (x, top))
        draw.text((x, top+h), label, font=f_meta, fill="#EDF8F5")
    if face_warning:
        r["warnings"] = " / ".join(filter(None, (r["warnings"],face_warning)))
    tx = PAD + THUMB_W + 28
    tag = f"#{r['index']}   TL: {r['tlRange']}   |   SRC: {r['srcRange']}" + ("   [ALL CHAT ZOOM]" if r['chatZoom'] else "")
    draw.text((tx, y + 16), tag, font=f_meta, fill='#6FF2C4')
    draw.text((tx, y + 52), r['headline'][:62], font=f_head, fill='#FFD584')
    for j, (label, key) in enumerate([("VO", "vo"), ("Captions", "captions"), ("Overlays", "overlays"), ("Warnings", "warnings")]):
        draw.text((tx, y+83+26*j), label + ": " + (r[key] or "—")[:68], font=f_meta, fill="#EDF8F5")

Path(sys.argv[1]).write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')
img.save(out, quality=90)
print(f'Storyboard image: {out}')
