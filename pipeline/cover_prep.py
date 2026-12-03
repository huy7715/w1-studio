"""Prepare cover images: full-bleed background and rounded gameplay plate.
usage: python cover_prep.py <project_dir>
Inputs: media/cover-frame.png (rendered source frame), optional cover.art image in the project folder."""
import json
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageOps

project = Path(sys.argv[1])
edit = json.loads((project / 'edit.json').read_text(encoding='utf-8'))
c = edit['cover']
media = project / 'media'
W, H = 1080, 1920
frame = Image.open(media / 'cover-frame.png').convert('RGB')

art = project / c['art'] if c.get('art') else None
if art and art.exists():
    bg = ImageOps.fit(Image.open(art).convert('RGB'), (W, H), Image.Resampling.LANCZOS, centering=tuple(c.get('artFocus', [0.5, 0.3])))
    print(f'  background: {art.name}')
else:
    bg = ImageOps.fit(frame, (W, H), Image.Resampling.LANCZOS, centering=(0.5, 0.35))
    bg = ImageEnhance.Brightness(bg.filter(ImageFilter.GaussianBlur(5))).enhance(0.8)
    print('  background: blurred source frame (put an image at "cover.art" to use key art)')
bg.save(media / 'cover-bg.png')

box = c.get('plateCrop') or [0, 0, frame.width, frame.height]
plate = ImageOps.fit(frame.crop(tuple(box)), (944, 472), Image.Resampling.LANCZOS)
plate = ImageEnhance.Color(plate).enhance(1.19)
plate = ImageEnhance.Contrast(plate).enhance(1.06)
plate = plate.filter(ImageFilter.UnsharpMask(radius=2, percent=70, threshold=3))
mask = Image.new('L', (1888, 944))
ImageDraw.Draw(mask).rounded_rectangle((0, 0, 1887, 943), radius=42, fill=255)
plate.putalpha(mask.resize(plate.size, Image.Resampling.LANCZOS))
plate.save(media / 'cover-plate.png')
print('  plate: crop', box)
