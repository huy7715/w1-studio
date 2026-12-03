"""Contact sheet: grid of frames labelled with frame number and seconds.
usage: python contact.py <frames_dir> <out.jpg>"""
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFont

frames = sorted(Path(sys.argv[1]).glob('*.png'))
out = Path(sys.argv[2])
if not frames:
    sys.exit('no frames')
with Image.open(frames[0]) as f:
    w0, h0 = f.size
tw = 240 if h0 > w0 else 320
th = round(h0 * tw / w0)
cols = 8 if h0 > w0 else 6
rows = (len(frames) + cols - 1) // cols
sheet = Image.new('RGB', (cols * tw, rows * (th + 26)), '#101821')
draw = ImageDraw.Draw(sheet)
font = ImageFont.load_default(size=18)
for i, p in enumerate(frames):
    x, y = (i % cols) * tw, (i // cols) * (th + 26)
    with Image.open(p) as f:
        sheet.paste(f.convert('RGB').resize((tw, th)), (x, y))
    frame, sec = p.stem.split('_', 1)
    draw.text((x + 6, y + th + 3), f'{frame}  {sec}', font=font, fill='white')
sheet.save(out, quality=88)
print(f'Contact sheet: {out}')
