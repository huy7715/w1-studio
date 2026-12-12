"""Prepare cover images: full-bleed backgrounds, rounded gameplay plates, and optional ARAM Hextech assets.
usage: python cover_prep.py <project_dir> [--format vertical|landscape|both]
Inputs: media/cover-frame.png (rendered source frame), optional cover.art, cover.augments, cover.proof."""
import json
import math
from pathlib import Path
import sys

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageOps

TIER_COLORS = {
    'silver':    ((226, 232, 240), (148, 163, 184), (203, 213, 225)),
    'gold':      ((255, 228, 132), (217, 119, 6),   (255, 209, 102)),
    'prismatic': ((232, 121, 249), (56, 189, 248),  (192, 132, 252)),
}


def resolve_formats(cover, cli_fmt):
    if cli_fmt:
        if cli_fmt == 'both':
            return ['vertical', 'landscape']
        return [cli_fmt]
    fmts = cover.get('formats')
    if fmts == 'both':
        return ['vertical', 'landscape']
    if isinstance(fmts, list) and fmts:
        return [f for f in fmts if f in ('vertical', 'landscape')] or ['vertical']
    if cover.get('style') == 'aram':
        return ['vertical', 'landscape']
    return ['vertical']


def hex_points(cx, cy, radius):
    # Pointy-top Hextech hexagon
    return [
        (cx + radius * math.cos(math.radians(60 * i - 90)),
         cy + radius * math.sin(math.radians(60 * i - 90)))
        for i in range(6)
    ]


def make_gradient_rect(size, c1, c2):
    w, h = size
    grad = Image.new('RGBA', (w, h))
    px = grad.load()
    denom = max(1, (w - 1) + (h - 1))
    for y in range(h):
        for x in range(w):
            t = (x + y) / denom
            px[x, y] = (
                int(c1[0] + (c2[0] - c1[0]) * t),
                int(c1[1] + (c2[1] - c1[1]) * t),
                int(c1[2] + (c2[2] - c1[2]) * t),
                255,
            )
    return grad


def render_hex_badge(icon_img, tier, radius):
    """Render a 2x supersampled Hextech hexagonal augment medallion with controlled rarity glow."""
    c1, c2, glow_rgb = TIER_COLORS.get((tier or 'gold').lower(), TIER_COLORS['gold'])
    s = 2
    r = radius * s
    pad = int(radius * 0.45 * s)
    box = (r + pad) * 2
    cx = cy = box // 2

    canvas = Image.new('RGBA', (box, box), (0, 0, 0, 0))

    # 1. Controlled outer rarity glow (tight, sharp — not cloudy smoke)
    glow_mask = Image.new('L', (box, box), 0)
    ImageDraw.Draw(glow_mask).polygon(hex_points(cx, cy, r + 4 * s), fill=210)
    glow_mask = glow_mask.filter(ImageFilter.GaussianBlur(14 * s))
    glow_layer = Image.new('RGBA', (box, box), (*glow_rgb, 0))
    glow_layer.putalpha(glow_mask)
    canvas = Image.alpha_composite(canvas, glow_layer)

    # 2. Metallic outer gradient border
    outer_mask = Image.new('L', (box, box), 0)
    ImageDraw.Draw(outer_mask).polygon(hex_points(cx, cy, r), fill=255)
    border_fill = make_gradient_rect((box, box), c1, c2)
    border_fill.putalpha(outer_mask)
    canvas = Image.alpha_composite(canvas, border_fill)

    # 3. Dark Hextech inner bezel
    bezel = Image.new('RGBA', (box, box), (0, 0, 0, 0))
    ImageDraw.Draw(bezel).polygon(hex_points(cx, cy, r - 6 * s), fill=(8, 13, 22, 255))
    canvas = Image.alpha_composite(canvas, bezel)

    # 4. Hex-clipped augment icon
    inner_r = r - 11 * s
    icon_box = int(inner_r * 2.05)
    if icon_img is not None:
        fitted = ImageOps.fit(icon_img.convert('RGBA'), (icon_box, icon_box), Image.Resampling.LANCZOS)
        fitted_rgb = ImageEnhance.Contrast(fitted.convert('RGB')).enhance(1.12)
        fitted_rgb = ImageEnhance.Color(fitted_rgb).enhance(1.15)
        fitted_rgb = fitted_rgb.filter(ImageFilter.UnsharpMask(radius=1.5, percent=80, threshold=2))
        fitted = fitted_rgb.convert('RGBA')
    else:
        fitted = make_gradient_rect((icon_box, icon_box), (22, 34, 52), (10, 16, 28))
        d = ImageDraw.Draw(fitted)
        mid = icon_box // 2
        d.polygon(hex_points(mid, mid, int(icon_box * 0.28)), outline=(*c1, 220), width=4 * s)

    icon_canvas = Image.new('RGBA', (box, box), (0, 0, 0, 0))
    icon_canvas.paste(fitted, (cx - icon_box // 2, cy - icon_box // 2))
    inner_mask = Image.new('L', (box, box), 0)
    ImageDraw.Draw(inner_mask).polygon(hex_points(cx, cy, inner_r), fill=255)
    icon_canvas.putalpha(ImageChops.multiply(icon_canvas.split()[3], inner_mask))
    canvas = Image.alpha_composite(canvas, icon_canvas)

    # 5. Thin crisp inner highlight line
    rim = Image.new('RGBA', (box, box), (0, 0, 0, 0))
    ImageDraw.Draw(rim).polygon(hex_points(cx, cy, r - 10 * s), outline=(*c1, 140), width=2 * s)
    canvas = Image.alpha_composite(canvas, rim)

    final_size = box // s
    return canvas.resize((final_size, final_size), Image.Resampling.LANCZOS)


def render_augment_strip(augments, project, frame, radius):
    """Render 1-3 Hextech hex badges connected by crisp '+' symbols."""
    badges = []
    for aug in augments[:3]:
        icon_img = None
        if aug.get('icon'):
            p = project / aug['icon']
            if p.exists():
                icon_img = Image.open(p)
        elif aug.get('crop') and len(aug['crop']) == 4:
            src = frame
            if aug.get('image'):
                sp = project / aug['image']
                if sp.exists():
                    src = Image.open(sp).convert('RGB')
            icon_img = src.crop(tuple(aug['crop']))
        badges.append(render_hex_badge(icon_img, aug.get('tier', 'gold'), radius))

    if not badges:
        return None, []

    bw, bh = badges[0].size
    gap = int(radius * 0.55)
    total_w = len(badges) * bw + (len(badges) - 1) * gap
    strip = Image.new('RGBA', (total_w, bh), (0, 0, 0, 0))
    centers = []

    for i, b in enumerate(badges):
        x = i * (bw + gap)
        strip.alpha_composite(b, (x, 0))
        centers.append(x + bw // 2)
        if i < len(badges) - 1:
            # Draw crisp '+' connector between badges
            pcx = x + bw + gap // 2
            pcy = bh // 2
            arm = max(12, int(radius * 0.24))
            thick = max(5, int(radius * 0.09))
            d = ImageDraw.Draw(strip)
            # Dark shadow backing
            d.rounded_rectangle((pcx - arm - 3, pcy - thick - 3, pcx + arm + 3, pcy + thick + 3), radius=6, fill=(5, 9, 14, 210))
            d.rounded_rectangle((pcx - thick - 3, pcy - arm - 3, pcx + thick + 3, pcy + arm + 3), radius=6, fill=(5, 9, 14, 210))
            # Bright metallic '+'
            d.rounded_rectangle((pcx - arm, pcy - thick, pcx + arm, pcy + thick), radius=4, fill=(242, 250, 255, 255))
            d.rounded_rectangle((pcx - thick, pcy - arm, pcx + thick, pcy + arm), radius=4, fill=(242, 250, 255, 255))

    return strip, centers


def render_proof_box(proof, project, frame, max_w, max_h):
    """Crop and polish an in-game stat HUD or 6-item build proof box."""
    src = frame
    if proof.get('image'):
        sp = project / proof['image']
        if sp.exists():
            src = Image.open(sp).convert('RGB')
    if proof.get('crop') and len(proof['crop']) == 4:
        src = src.crop(tuple(proof['crop']))

    ratio = min(max_w / max(1, src.width), max_h / max(1, src.height))
    tw = max(80, int(round(src.width * ratio)))
    th = max(60, int(round(src.height * ratio)))
    img = src.resize((tw, th), Image.Resampling.LANCZOS)
    img = ImageEnhance.Color(img).enhance(1.16)
    img = ImageEnhance.Contrast(img).enhance(1.10)
    img = img.filter(ImageFilter.UnsharpMask(radius=1.5, percent=85, threshold=2))

    # Rounded mask
    mask = Image.new('L', (tw * 2, th * 2), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, tw * 2 - 1, th * 2 - 1), radius=28, fill=255)
    img = img.convert('RGBA')
    img.putalpha(mask.resize((tw, th), Image.Resampling.LANCZOS))
    return img


def build_background(art_path, frame, size, focus, is_aram):
    if art_path and art_path.exists():
        bg = ImageOps.fit(Image.open(art_path).convert('RGB'), size, Image.Resampling.LANCZOS, centering=tuple(focus))
        if is_aram:
            bg = ImageEnhance.Contrast(bg).enhance(1.12)
            bg = ImageEnhance.Color(bg).enhance(1.10)
            bg = bg.filter(ImageFilter.UnsharpMask(radius=1.8, percent=65, threshold=3))
        return bg, art_path.name
    bg = ImageOps.fit(frame, size, Image.Resampling.LANCZOS, centering=(0.5, 0.35))
    bg = ImageEnhance.Brightness(bg.filter(ImageFilter.GaussianBlur(5))).enhance(0.75 if is_aram else 0.8)
    return bg, 'blurred source frame'


def build_plate(frame, box, size, radius):
    plate = ImageOps.fit(frame.crop(tuple(box)), size, Image.Resampling.LANCZOS)
    plate = ImageEnhance.Color(plate).enhance(1.19)
    plate = ImageEnhance.Contrast(plate).enhance(1.06)
    plate = plate.filter(ImageFilter.UnsharpMask(radius=2, percent=70, threshold=3))
    mask = Image.new('L', (size[0] * 2, size[1] * 2), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size[0] * 2 - 1, size[1] * 2 - 1), radius=radius * 2, fill=255)
    plate = plate.convert('RGBA')
    plate.putalpha(mask.resize(size, Image.Resampling.LANCZOS))
    return plate


def main():
    project = Path(sys.argv[1])
    cli_fmt = None
    if '--format' in sys.argv:
        idx = sys.argv.index('--format')
        if idx + 1 < len(sys.argv):
            cli_fmt = sys.argv[idx + 1].strip().lower()

    edit = json.loads((project / 'edit.json').read_text(encoding='utf-8'))
    c = edit['cover']
    media = project / 'media'
    frame = Image.open(media / 'cover-frame.png').convert('RGB')
    art = project / c['art'] if c.get('art') else None
    style = (c.get('style') or 'classic').lower()
    is_aram = style == 'aram'
    formats = resolve_formats(c, cli_fmt)
    box = c.get('plateCrop') or [0, 0, frame.width, frame.height]

    meta = {'style': style, 'formats': formats}

    if 'vertical' in formats:
        v_focus = c.get('artFocus', [0.5, 0.22] if is_aram else [0.5, 0.3])
        bg_v, bg_src = build_background(art, frame, (1080, 1920), v_focus, is_aram)
        bg_v.save(media / 'cover-bg.png')
        plate_v = build_plate(frame, box, (944, 472), 21)
        plate_v.save(media / 'cover-plate.png')
        print(f'  vertical background: {bg_src}')

    if 'landscape' in formats:
        h_focus = c.get('artFocus16x9', [0.72, 0.25] if is_aram else [0.5, 0.3])
        bg_h, bg_src = build_background(art, frame, (1280, 720), h_focus, is_aram)
        bg_h.save(media / 'cover-bg-16x9.png')
        plate_h = build_plate(frame, box, (520, 292), 16)
        plate_h.save(media / 'cover-plate-16x9.png')
        print(f'  landscape background: {bg_src}')

    if is_aram:
        augments = c.get('augments') or []
        if augments:
            if 'vertical' in formats:
                r_v = 86 if len(augments) <= 2 else 74
                strip_v, centers_v = render_augment_strip(augments, project, frame, r_v)
                if strip_v:
                    strip_v.save(media / 'cover-augments-v.png')
                    meta['augmentsV'] = {'width': strip_v.width, 'height': strip_v.height, 'centers': centers_v}
            if 'landscape' in formats:
                r_h = 72 if len(augments) <= 2 else 62
                strip_h, centers_h = render_augment_strip(augments, project, frame, r_h)
                if strip_h:
                    strip_h.save(media / 'cover-augments-h.png')
                    meta['augmentsH'] = {'width': strip_h.width, 'height': strip_h.height, 'centers': centers_h}
            print(f'  aram augments: {len(augments)} hex badge(s)')

        proof = c.get('proof')
        if isinstance(proof, dict) and (proof.get('image') or proof.get('crop')):
            if 'vertical' in formats:
                pv = render_proof_box(proof, project, frame, 420, 240)
                pv.save(media / 'cover-proof-v.png')
                meta['proofV'] = {'width': pv.width, 'height': pv.height}
            if 'landscape' in formats:
                ph = render_proof_box(proof, project, frame, 360, 210)
                ph.save(media / 'cover-proof-h.png')
                meta['proofH'] = {'width': ph.width, 'height': ph.height}
            print('  aram proof box prepared')

    (media / 'cover-meta.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
    print('  plate: crop', box)


if __name__ == '__main__':
    main()
