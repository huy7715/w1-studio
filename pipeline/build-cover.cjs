// Build the vertical cover / thumbnail (1080x1920) with PhotoCraft.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { cfg, project, renderFrame, python } = require('./lib.cjs');

const p = project(process.argv[2]);
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { probeMedia } = require('./media-probe.cjs');
const { coverProblems } = require('./validate.cjs');

const c = p.edit.cover;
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
python('cover_prep.py', [p.dir]);

const th = p.edit.theme || {};
const bg = th.background || '#06161D';
const accent = th.accent || '#66E9C5';
const highlight = th.highlight || '#FFD16B';
const textCol = th.text || '#F2FFFC';

const args = ['run', '--new', JSON.stringify({ width: 1080, height: 1920, mode: 'rgb', depth: 8, name: p.edit.title || p.name, background: bg })];
const command = (id, params) => args.push('--cmd', id, '--params', JSON.stringify(params));
const image = (file, name, center) => {
  command('file.placeEmbedded', { path: path.join(p.media, file), smartObject: true, fit: false, center, scale: 100 });
  command('layer.renameLayer', { name });
};
const gradient = (name, y0, y1, color, opacity) => {
  command('gradient.fill.create', { from: [540, y0], to: [540, y1], stops: [[0, color], [1, color]], transparency: opacity });
  command('layer.renameLayer', { name });
};
const shape = (name, rect, fill, radius = 0, stroke = null) => command('shape.create', { kind: radius ? 'roundedRect' : 'rect', rect, radii: radius, fill, stroke, name });
const text = (name, line, x, y, opts) => command('type.create', { name, text: line, x, y, ...opts });
const headline = (name, line, y, size, color) => {
  text(name, line, 540, y, { font: 'Arial', fontStyle: 'Bold', weight: 700, fauxBold: true, size, color, align: 'center', tracking: -28 });
  command('layer.layerStyle.stroke', { size: 8, position: 'outside', color: '#05090E', opacity: 100 });
  command('layer.layerStyle.dropShadow', { size: 20, distance: 12, opacity: 80, color: '#020408', add: true });
};

image('cover-bg.png', 'Background', [540, 960]);
gradient('Bottom fade', 586, 1290, bg, [[0, 0], [.30, 7], [.59, 66], [1, 100]]);
gradient('Top fade', 0, 360, bg, [[0, 76], [.53, 26], [1, 0]]);
const tag = c.tag ?? p.edit.labels?.top;
if (tag) {
  shape('Tag background', [78, 326, Math.min(924, Math.max(240, 72 + tag.length * 22)), 67], bg, 15, { width: 2, color: accent, opacity: 85, align: 'inside' });
  shape('Tag accent', [97, 345, 6, 29], accent, 3);
  text('Tag', tag, 118, 374, { font: 'Bahnschrift', weight: 700, size: 32, color: textCol, tracking: 65, align: 'left' });
}
shape('Plate background', [65, 1242, 950, 477], bg, 23);
command('layer.layerStyle.dropShadow', { size: 32, distance: 13, opacity: 74, color: '#010306' });
image('cover-plate.png', 'Gameplay plate', [540, 1480]);
shape('Plate border', [68, 1245, 944, 470], null, 21, { width: 4, color: accent, opacity: 85, align: 'inside' });
if (c.kicker) {
  text('Kicker', c.kicker, 540, 815, { font: 'Bahnschrift', weight: 700, size: 50, color: accent, tracking: 85, align: 'center' });
  command('layer.layerStyle.stroke', { size: 4, position: 'outside', color: '#05090E', opacity: 100 });
}
const fitSize = (line, base, maxWidth = 960) => Math.min(base, Math.max(64, Math.floor(maxWidth / Math.max(1, line.length * 0.68))));
if (c.line1) headline('Headline 1', c.line1, 975, c.line1Size ?? fitSize(c.line1, 148), textCol);
if (c.line2) headline('Headline 2', c.line2, 1166, c.line2Size ?? fitSize(c.line2, 180), highlight);

const reply = execFileSync(cfg.photocraft, [...args, '--out', p.coverPcraft, '--pcraft-full-composite'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
console.log('  ' + reply.trim().split(/\r?\n/).length + ' PhotoCraft commands applied');
execFileSync(cfg.photocraft, ['run', p.coverPcraft, '--out', p.coverJpg, '--quality', '94', '--metadata', 'none', '--jpeg-format', 'optimized'], { stdio: ['ignore', 'ignore', 'inherit'] });
console.log('Cover saved: ' + p.coverJpg);
