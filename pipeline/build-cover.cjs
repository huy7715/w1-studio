// Build vertical (1080x1920) and/or horizontal (1280x720) covers with PhotoCraft.
// Supports both "classic" and original "aram" (Hextech hex badges + Stat Pill + Proof Box) styles.
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { cfg, project, python, arg } = require('./lib.cjs');
const { probeMedia } = require('./media-probe.cjs');
const { coverProblems } = require('./validate.cjs');

const TIER_HEX = {
  silver: '#CBD5E1',
  gold: '#FFD166',
  prismatic: '#C084FC',
};

const p = project(process.argv[2]);
const cliFormat = arg('--format', '').trim().toLowerCase();
const seq = p.edit.sequence || {};
const seqIsLandscape = (seq.width || 1080) > (seq.height || 1920);
const c = p.edit.cover;
const inferredFormat = cliFormat || (c?.formats == null && seqIsLandscape ? 'landscape' : '');
const { video, duration } = probeMedia(p.edit.source);
if (!video || !(duration > 0)) throw new Error('Source is not a playable video.');
const problems = coverProblems(c, duration, true);
if (problems.length) throw new Error(problems[0]);

const tempFrame = path.join(p.media, 'cover-frame-' + randomUUID() + '.tmp.png');
try {
  execFileSync(cfg.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error', '-abort_on', 'empty_output',
    '-ss', String(c.frameSeconds), '-i', p.edit.source, '-frames:v', '1', '-update', '1', tempFrame,
  ], { stdio: 'inherit' });
  if (!fs.statSync(tempFrame, { throwIfNoEntry: false })?.size) throw new Error('Could not extract the selected cover frame.');
  fs.renameSync(tempFrame, path.join(p.media, 'cover-frame.png'));
} finally {
  fs.rmSync(tempFrame, { force: true });
}

const prepArgs = [p.dir];
if (inferredFormat) prepArgs.push('--format', inferredFormat);
python('cover_prep.py', prepArgs);

const metaPath = path.join(p.media, 'cover-meta.json');
const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { style: 'classic', formats: ['vertical'] };
const style = (meta.style || 'classic').toLowerCase();
const formats = meta.formats || ['vertical'];

const th = p.edit.theme || {};
const bg = th.background || '#06161D';
const accent = th.accent || '#66E9C5';
const highlight = th.highlight || '#FFD16B';
const textCol = th.text || '#F2FFFC';
const tag = c.tag ?? p.edit.labels?.top;
const fitSize = (line, base, maxWidth = 960, minSize = 52) =>
  Math.min(base, Math.max(minSize, Math.floor(maxWidth / Math.max(1, line.length * 0.68))));

function createBuilder(width, height, title) {
  const args = ['run', '--new', JSON.stringify({ width, height, mode: 'rgb', depth: 8, name: title, background: bg })];
  const command = (id, params) => args.push('--cmd', id, '--params', JSON.stringify(params));
  const image = (file, name, center, scale = 100) => {
    command('file.placeEmbedded', { path: path.join(p.media, file), smartObject: true, fit: false, center, scale });
    command('layer.renameLayer', { name });
  };
  const gradient = (name, from, to, color, opacity) => {
    command('gradient.fill.create', { from, to, stops: [[0, color], [1, color]], transparency: opacity });
    command('layer.renameLayer', { name });
  };
  const shape = (name, rect, fill, radius = 0, stroke = null) =>
    command('shape.create', { kind: radius ? 'roundedRect' : 'rect', rect, radii: radius, fill, stroke, name });
  const text = (name, line, x, y, opts) => command('type.create', { name, text: line, x, y, ...opts });
  const headline = (name, line, x, y, size, color, align = 'center') => {
    text(name, line, x, y, { font: 'Arial', fontStyle: 'Bold', weight: 700, fauxBold: true, size, color, align, tracking: -24 });
    command('layer.layerStyle.stroke', { size: 7, position: 'outside', color: '#05090E', opacity: 100 });
    command('layer.layerStyle.dropShadow', { size: 18, distance: 10, opacity: 82, color: '#020408', add: true });
  };
  const drawStatPill = (stat, x, y, w, h) => {
    if (!stat || !stat.value) return;
    const tierCol = TIER_HEX[(stat.tier || '').toLowerCase()] || highlight;
    shape('Stat pill bg', [x, y, w, h], '#09101B', 18, { width: 2, color: tierCol, opacity: 88, align: 'inside' });
    command('layer.layerStyle.dropShadow', { size: 22, distance: 10, opacity: 78, color: '#010306' });
    shape('Stat pill accent', [x + 14, y + 18, 8, h - 36], tierCol, 4);
    const valStr = String(stat.value);
    const valSize = Math.min(Math.round(h * 0.62), Math.max(40, Math.floor((w * 0.44) / Math.max(1, valStr.length * 0.62))));
    text('Stat value', valStr, x + 38, y + Math.round(h * 0.72), {
      font: 'Arial', fontStyle: 'Bold', weight: 700, fauxBold: true, size: valSize, color: tierCol, align: 'left', tracking: -20,
    });
    const unitX = x + Math.round(w * 0.48);
    if (stat.unit) {
      text('Stat unit', String(stat.unit).toUpperCase(), unitX, y + Math.round(h * (stat.sub ? 0.44 : 0.62)), {
        font: 'Bahnschrift', weight: 700, size: Math.round(h * 0.28), color: textCol, tracking: 45, align: 'left',
      });
    }
    if (stat.sub) {
      text('Stat sub', String(stat.sub).toUpperCase(), unitX, y + Math.round(h * 0.78), {
        font: 'Bahnschrift', weight: 700, size: Math.round(h * 0.22), color: accent, tracking: 35, align: 'left',
      });
    }
  };
  return { args, command, image, gradient, shape, text, headline, drawStatPill };
}

function renderAndSave(args, pcraftPath, jpgPath, outFilename) {
  const reply = execFileSync(cfg.photocraft, [...args, '--out', pcraftPath, '--pcraft-full-composite'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  console.log(`  ${reply.trim().split(/\r?\n/).length} PhotoCraft commands applied -> ${path.basename(pcraftPath)}`);
  execFileSync(cfg.photocraft, ['run', pcraftPath, '--out', jpgPath, '--quality', '94', '--metadata', 'none', '--jpeg-format', 'optimized'], { stdio: ['ignore', 'ignore', 'inherit'] });
  const outDir = path.join(cfg.output, p.name);
  if (fs.existsSync(outDir)) fs.copyFileSync(jpgPath, path.join(outDir, outFilename));
  console.log('Cover saved: ' + jpgPath);
}

function buildVertical() {
  const b = createBuilder(1080, 1920, p.edit.title || p.name);
  b.image('cover-bg.png', 'Background', [540, 960]);

  if (style === 'aram') {
    b.gradient('Bottom fade', [540, 520], [540, 1260], bg, [[0, 0], [0.28, 12], [0.58, 72], [1, 100]]);
    b.gradient('Top fade', [540, 0], [540, 290], bg, [[0, 72], [0.55, 22], [1, 0]]);
    if (tag) {
      const tw = Math.min(924, Math.max(240, 72 + tag.length * 22));
      b.shape('Tag background', [72, 188, tw, 64], '#09101B', 14, { width: 2, color: accent, opacity: 88, align: 'inside' });
      b.shape('Tag accent', [90, 206, 6, 28], accent, 3);
      b.text('Tag', tag, 112, 234, { font: 'Bahnschrift', weight: 700, size: 30, color: textCol, tracking: 60, align: 'left' });
    }

    let cursorY = 760;
    if (meta.augmentsV && fs.existsSync(path.join(p.media, 'cover-augments-v.png'))) {
      const av = meta.augmentsV;
      const stripScale = av.width > 960 ? Math.floor((960 / av.width) * 100) : 100;
      const effW = Math.round(av.width * stripScale / 100);
      const effH = Math.round(av.height * stripScale / 100);
      b.image('cover-augments-v.png', 'Augment hex strip', [540, cursorY], stripScale);
      const leftX = 540 - Math.round(effW / 2);
      const augs = (c.augments || []).slice(0, 3);
      augs.forEach((aug, idx) => {
        if (!aug.label) return;
        const cx = leftX + Math.round((av.centers[idx] || 0) * stripScale / 100);
        const col = TIER_HEX[(aug.tier || 'gold').toLowerCase()] || textCol;
        b.text(`Augment label ${idx + 1}`, aug.label, cx, cursorY + Math.round(effH / 2) + 28, {
          font: 'Bahnschrift', weight: 700, size: 28, color: col, tracking: 20, align: 'center',
        });
        b.command('layer.layerStyle.stroke', { size: 4, position: 'outside', color: '#05090E', opacity: 100 });
      });
      cursorY += Math.round(effH / 2) + 76;
    }

    if (c.stat && c.stat.value) {
      b.drawStatPill(c.stat, 140, cursorY, 800, 124);
      cursorY += 156;
    }

    if (c.kicker) {
      b.text('Kicker', c.kicker, 540, cursorY + 32, { font: 'Bahnschrift', weight: 700, size: 44, color: accent, tracking: 75, align: 'center' });
      b.command('layer.layerStyle.stroke', { size: 4, position: 'outside', color: '#05090E', opacity: 100 });
      cursorY += 58;
    }
    if (c.line1) {
      const s1 = c.line1Size ?? fitSize(c.line1, 128, 940, 62);
      b.headline('Headline 1', c.line1, 540, cursorY + Math.round(s1 * 0.85), s1, textCol);
      cursorY += Math.round(s1 * 1.05);
    }
    if (c.line2) {
      const s2 = c.line2Size ?? fitSize(c.line2, 144, 940, 66);
      b.headline('Headline 2', c.line2, 540, cursorY + Math.round(s2 * 0.85), s2, highlight);
      cursorY += Math.round(s2 * 1.05);
    }

    const showPlate = c.showPlate !== false;
    if (showPlate) {
      const plateScale = Math.max(50, Math.min(104, Number.isFinite(Number(c.plateScale)) ? Number(c.plateScale) : 92));
      const pw = Math.round(944 * plateScale / 100);
      const ph = Math.round(472 * plateScale / 100);
      const px = Math.max(Math.round(pw / 2), Math.min(1080 - Math.round(pw / 2), Number.isFinite(Number(c.plateX)) ? Math.round(c.plateX) : 540));
      const defaultPy = Math.max(1520, Math.min(1650, cursorY + Math.round(ph / 2) + 28));
      const py = Math.max(Math.round(ph / 2), Math.min(1920 - Math.round(ph / 2) - 24, Number.isFinite(Number(c.plateY)) ? Math.round(c.plateY) : defaultPy));
      const pl = Math.round(px - pw / 2);
      const pt = Math.round(py - ph / 2);
      const pr = Math.max(10, Math.round(21 * plateScale / 100));
      b.shape('Plate background', [pl - 3, pt - 3, pw + 6, ph + 6], bg, pr + 2);
      b.command('layer.layerStyle.dropShadow', { size: 30, distance: 12, opacity: 76, color: '#010306' });
      b.image('cover-plate.png', 'Gameplay plate', [px, py], plateScale);
      b.shape('Plate border', [pl, pt, pw, ph], null, pr, { width: 3, color: accent, opacity: 88, align: 'inside' });
    }

    if (meta.proofV && fs.existsSync(path.join(p.media, 'cover-proof-v.png'))) {
      const pv = meta.proofV;
      const tierCol = TIER_HEX[(c.proof?.tier || c.stat?.tier || '').toLowerCase()] || highlight;
      const pcx = showPlate ? 1080 - 64 - Math.round(pv.width / 2) : 540;
      const pcy = showPlate ? 1860 - Math.round(pv.height / 2) : Math.max(1540, cursorY + Math.round(pv.height / 2) + 40);
      const pl = pcx - Math.round(pv.width / 2);
      const pt = pcy - Math.round(pv.height / 2);
      b.shape('Proof bg', [pl - 6, pt - 6, pv.width + 12, pv.height + 12], '#070D16', 16, { width: 3, color: tierCol, opacity: 92, align: 'inside' });
      b.command('layer.layerStyle.dropShadow', { size: 24, distance: 10, opacity: 82, color: '#010306' });
      b.image('cover-proof-v.png', 'Proof crop', [pcx, pcy]);
    }
  } else {
    // Classic 1080x1920 layout (100% backward compatible)
    b.gradient('Bottom fade', [540, 586], [540, 1290], bg, [[0, 0], [0.30, 7], [0.59, 66], [1, 100]]);
    b.gradient('Top fade', [540, 0], [540, 360], bg, [[0, 76], [0.53, 26], [1, 0]]);
    if (tag) {
      b.shape('Tag background', [78, 326, Math.min(924, Math.max(240, 72 + tag.length * 22)), 67], bg, 15, { width: 2, color: accent, opacity: 85, align: 'inside' });
      b.shape('Tag accent', [97, 345, 6, 29], accent, 3);
      b.text('Tag', tag, 118, 374, { font: 'Bahnschrift', weight: 700, size: 32, color: textCol, tracking: 65, align: 'left' });
    }
    const plateScale = Math.max(50, Math.min(108, Number.isFinite(Number(c.plateScale)) ? Number(c.plateScale) : 100));
    const pw = Math.round(944 * plateScale / 100);
    const ph = Math.round(472 * plateScale / 100);
    const px = Math.max(Math.round(pw / 2), Math.min(1080 - Math.round(pw / 2), Number.isFinite(Number(c.plateX)) ? Math.round(c.plateX) : 540));
    const py = Math.max(Math.round(ph / 2), Math.min(1920 - Math.round(ph / 2), Number.isFinite(Number(c.plateY)) ? Math.round(c.plateY) : 1480));
    const pl = Math.round(px - pw / 2);
    const pt = Math.round(py - ph / 2);
    const pr = Math.max(10, Math.round(21 * plateScale / 100));
    b.shape('Plate background', [pl - 3, pt - 3, pw + 6, ph + 6], bg, pr + 2);
    b.command('layer.layerStyle.dropShadow', { size: 32, distance: 13, opacity: 74, color: '#010306' });
    b.image('cover-plate.png', 'Gameplay plate', [px, py], plateScale);
    b.shape('Plate border', [pl, pt, pw, ph], null, pr, { width: 4, color: accent, opacity: 85, align: 'inside' });
    if (c.kicker) {
      b.text('Kicker', c.kicker, 540, 815, { font: 'Bahnschrift', weight: 700, size: 50, color: accent, tracking: 85, align: 'center' });
      b.command('layer.layerStyle.stroke', { size: 4, position: 'outside', color: '#05090E', opacity: 100 });
    }
    if (c.line1) b.headline('Headline 1', c.line1, 540, 975, c.line1Size ?? fitSize(c.line1, 148, 960, 64), textCol);
    if (c.line2) b.headline('Headline 2', c.line2, 540, 1166, c.line2Size ?? fitSize(c.line2, 180, 960, 64), highlight);
  }

  renderAndSave(b.args, p.coverPcraft, p.coverJpg, p.name + ' - cover.jpg');
}

function buildLandscape() {
  const b = createBuilder(1280, 720, (p.edit.title || p.name) + ' (16x9)');
  b.image('cover-bg-16x9.png', 'Background', [640, 360]);

  // Editorial directional left gradient: keeps champion vivid on right, crisp contrast on left
  b.gradient('Left editorial fade', [0, 360], [860, 360], bg, [[0, 95], [0.46, 80], [0.74, 28], [1, 0]]);
  b.gradient('Bottom subtle fade', [640, 500], [640, 720], bg, [[0, 0], [0.55, 34], [1, 74]]);

  if (tag) {
    const tw = Math.min(540, Math.max(200, 64 + tag.length * 16));
    b.shape('Tag background', [48, 38, tw, 48], '#09101B', 11, { width: 2, color: accent, opacity: 88, align: 'inside' });
    b.shape('Tag accent', [62, 50, 5, 24], accent, 2);
    b.text('Tag', tag, 80, 71, { font: 'Bahnschrift', weight: 700, size: 23, color: textCol, tracking: 55, align: 'left' });
  }

  if (style === 'aram') {
    let leftY = 124;

    // 1. Hextech Augment Hex Strip on left panel
    if (meta.augmentsH && fs.existsSync(path.join(p.media, 'cover-augments-h.png'))) {
      const ah = meta.augmentsH;
      const stripScale = ah.width > 610 ? Math.floor((610 / ah.width) * 100) : 100;
      const effW = Math.round(ah.width * stripScale / 100);
      const effH = Math.round(ah.height * stripScale / 100);
      const cy = leftY + Math.round(effH / 2);
      b.image('cover-augments-h.png', 'Augment hex strip', [48 + Math.round(effW / 2), cy], stripScale);
      const augs = (c.augments || []).slice(0, 3);
      let hasLabel = false;
      augs.forEach((aug, idx) => {
        if (!aug.label) return;
        hasLabel = true;
        const cx = 48 + Math.round((ah.centers[idx] || 0) * stripScale / 100);
        const col = TIER_HEX[(aug.tier || 'gold').toLowerCase()] || textCol;
        b.text(`Augment label ${idx + 1}`, aug.label, cx, cy + Math.round(effH / 2) + 22, {
          font: 'Bahnschrift', weight: 700, size: 21, color: col, tracking: 15, align: 'center',
        });
        b.command('layer.layerStyle.stroke', { size: 3, position: 'outside', color: '#05090E', opacity: 100 });
      });
      leftY = cy + Math.round(effH / 2) + (hasLabel ? 52 : 24);
    }

    // 2. Short Poster Hook (2-4 words max) left-aligned
    if (c.line1) {
      const s1 = c.line1Size16x9 ?? fitSize(c.line1, 86, 600, 48);
      b.headline('Headline 1', c.line1, 52, leftY + Math.round(s1 * 0.85), s1, textCol, 'left');
      leftY += Math.round(s1 * 1.02);
    }
    if (c.line2) {
      const s2 = c.line2Size16x9 ?? fitSize(c.line2, 98, 600, 52);
      b.headline('Headline 2', c.line2, 52, leftY + Math.round(s2 * 0.85), s2, highlight, 'left');
      leftY += Math.round(s2 * 1.06);
    }

    // 3. Stat Callout Pill docked bottom-left
    if (c.stat && c.stat.value) {
      const pillY = Math.min(566, Math.max(leftY + 12, 540));
      b.drawStatPill(c.stat, 48, pillY, 540, 108);
    }

    // 4. Proof Box docked bottom-right (lifted above YouTube duration badge!)
    if (meta.proofH && fs.existsSync(path.join(p.media, 'cover-proof-h.png'))) {
      const ph = meta.proofH;
      const tierCol = TIER_HEX[(c.proof?.tier || c.stat?.tier || '').toLowerCase()] || highlight;
      const pcx = 1280 - 44 - Math.round(ph.width / 2);
      const pcy = 720 - 72 - Math.round(ph.height / 2);
      const pl = pcx - Math.round(ph.width / 2);
      const pt = pcy - Math.round(ph.height / 2);
      b.shape('Proof bg', [pl - 5, pt - 5, ph.width + 10, ph.height + 10], '#070D16', 14, { width: 3, color: tierCol, opacity: 92, align: 'inside' });
      b.command('layer.layerStyle.dropShadow', { size: 22, distance: 10, opacity: 82, color: '#010306' });
      b.image('cover-proof-h.png', 'Proof crop', [pcx, pcy]);
    }
  } else {
    // Classic 16:9 layout
    if (c.kicker) {
      b.text('Kicker', c.kicker, 52, 185, { font: 'Bahnschrift', weight: 700, size: 34, color: accent, tracking: 65, align: 'left' });
      b.command('layer.layerStyle.stroke', { size: 4, position: 'outside', color: '#05090E', opacity: 100 });
    }
    if (c.line1) b.headline('Headline 1', c.line1, 52, 300, c.line1Size16x9 ?? fitSize(c.line1, 96, 620, 48), textCol, 'left');
    if (c.line2) b.headline('Headline 2', c.line2, 52, 420, c.line2Size16x9 ?? fitSize(c.line2, 110, 620, 52), highlight, 'left');
    if (c.showPlate !== false && fs.existsSync(path.join(p.media, 'cover-plate-16x9.png'))) {
      const pw = 520, ph = 292;
      const px = 972, py = 496;
      const pl = px - pw / 2, pt = py - ph / 2;
      b.shape('Plate background', [pl - 3, pt - 3, pw + 6, ph + 6], bg, 18);
      b.command('layer.layerStyle.dropShadow', { size: 26, distance: 10, opacity: 75, color: '#010306' });
      b.image('cover-plate-16x9.png', 'Gameplay plate', [px, py]);
      b.shape('Plate border', [pl, pt, pw, ph], null, 16, { width: 3, color: accent, opacity: 85, align: 'inside' });
    }
  }

  renderAndSave(b.args, p.coverLandscapePcraft, p.coverLandscapeJpg, p.name + ' - cover-16x9.jpg');
  if (seqIsLandscape && fs.existsSync(p.coverLandscapeJpg)) {
    const outDir = path.join(cfg.output, p.name);
    if (fs.existsSync(outDir)) fs.copyFileSync(p.coverLandscapeJpg, path.join(outDir, p.name + ' - cover.jpg'));
  }
}

if (formats.includes('vertical')) buildVertical();
if (formats.includes('landscape')) buildLandscape();
