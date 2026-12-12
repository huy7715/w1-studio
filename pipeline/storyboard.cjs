// Generate a 1-page Visual Storyboard (storyboard.md + storyboard.jpg) from edit.json
// BEFORE rendering, so the user can approve every cut, timestamp, headline, and VO line in 30s.
// usage: node storyboard.cjs <project>
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { extractFiles } = require('./ffmpeg-pool.cjs');
const { cfg, project, python } = require('./lib.cjs');

const p = project(process.argv[2]);
const e = p.edit;
const fps = (e.sequence || {}).fps || 30;
const sbDir = path.join(p.review, 'storyboard');
const source = fs.realpathSync(e.source);
const { size, mtimeMs } = fs.statSync(source);
const version = createHash('sha256').update(JSON.stringify([source, size, mtimeMs, fps])).digest('hex').slice(0, 16);
const frames = new Set();
const jobs = new Map();
fs.mkdirSync(sbDir, { recursive: true });

const fmtTime = (sec) => {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
};

const capFile = path.join(p.media, 'captions.json');
const chunks = fs.existsSync(capFile) ? JSON.parse(fs.readFileSync(capFile, 'utf8')) : [];
const rows = [];
for (let i = 0; i < (e.clips || []).length; i++) {
  const c = e.clips[i];
  const srcStartSec = c.src / fps;
  const srcEndSec = (c.src + c.length) / fps;
  const images = {};
  const last = c.length - 1;
  const pad = Math.min(Math.round(.15 * fps), Math.floor(last / 2));
  for (const [label, offset] of Object.entries({in: pad, mid: Math.round(last / 2), out: last - pad})) {
    const frame = c.src + offset;
    const name = `f_${frame}_${version}.jpg`;
    const image = path.join(sbDir, name);
    frames.add(name);
    if (!fs.statSync(image, { throwIfNoEntry: false })?.size) {
      jobs.set(image, ['-ss', (frame / fps).toFixed(6), '-i', source, '-vf', 'scale=640:-1',
        '-frames:v', '1', '-q:v', '3']);
    }
    images[label] = image;
  }
  const tlStart = c.start;
  const tlEnd = c.start + c.length;
  const heads = (e.headlines || [])
    .filter((h) => h.to > tlStart && h.from < tlEnd)
    .map((h) => h.text)
    .join(' / ');
  const vos = (e.voiceover?.lines || [])
    .filter((l) => l.at >= tlStart - 15 && l.at < tlEnd)
    .map((l) => l.text)
    .join(' ');
  const hasChat = (e.chatZooms || []).some((z) => z.start < tlEnd && z.start + z.length > tlStart);

  const active = (e.overlays || []).filter(o => o.from < tlEnd && o.to > tlStart);
  const risky = o => o.x > 880 || o.y > 1580 || o.target?.[0] > 880 || o.target?.[1] > 1580 ||
    (o.box && (o.box[0]+o.box[2] > 880 || o.box[1]+o.box[3] > 1580));
  rows.push({
    index: i + 1,
    images, talking: e.style === 'talking',
    captions: chunks.filter(k => k.startFrame < tlEnd && k.endFrame > tlStart).map(k => k.text).join(' / '),
    overlays: active.map(o => [o.type, o.title || o.text || o.label || o.lines?.join(' '), o.from + '–' + o.to].join(' ')).join(' / '),
    warnings: active.filter(risky).map(o => o.type + ': UI safe-zone').concat(hasChat && chunks.some(k => k.startFrame < tlEnd && k.endFrame > tlStart) ? ['Chat caption in lower UI zone'] : []).join(' / '),
    tlRange: `${(tlStart / fps).toFixed(1)}s–${(tlEnd / fps).toFixed(1)}s (${(c.length / fps).toFixed(1)}s)`,
    srcRange: `${fmtTime(srcStartSec)}–${fmtTime(srcEndSec)}`,
    headline: heads || '(none)',
    vo: vos || (e.style === 'talking' ? '(source speech)' : '(gameplay audio only)'),
    chatZoom: hasChat,
  });
}

const totalSec = e.clips.length
  ? (Math.max(...e.clips.map((c) => c.start + c.length)) / fps).toFixed(2)
  : '0.00';

async function publish() {
  console.log(`Storyboard frames: ${frames.size - jobs.size}/${frames.size} cached`);
  await extractFiles(jobs, 4);
  const metaPath = path.join(sbDir, 'meta.json');
  fs.writeFileSync(metaPath, JSON.stringify({ name: p.name, totalSec, rows }, null, 2), 'utf8');
  const sheetPath = path.join(p.review, 'storyboard.jpg');
  python('storyboard_sheet.py', [metaPath, sheetPath]);
  const checked = JSON.parse(fs.readFileSync(metaPath, 'utf8')).rows;
  const mdLines = [
    `# Storyboard — \`${p.name}\` (${totalSec}s, ${rows.length} clips)`,
    '',
    '| # | Timeline | Source Time | Headline | Captions | Overlays | Warnings | VO | Chat |',
    '|---:|---|---|---|---|---|---|---|---|',
    ...checked.map(r => '| ' + [r.index,r.tlRange,r.srcRange,r.headline,r.captions,r.overlays,r.warnings,r.vo,r.chatZoom ? 'YES' : '—'].map(v => String(v || '—').replace(/\|/g,'\\|').replace(/\s+/g,' ')).join(' | ') + ' |'),
    '',
  ];
  const mdPath = path.join(p.review, 'storyboard.md');
  fs.writeFileSync(mdPath, mdLines.join('\n'), 'utf8');

  console.log(`Storyboard ready:\n  ${mdPath}\n  ${sheetPath}`);
  for (const name of fs.readdirSync(sbDir)) {
    if (/^f_.*\.jpg$/.test(name) && !frames.has(name)) fs.unlinkSync(path.join(sbDir, name));
  }
}
publish().catch(error => { console.error(error); process.exitCode = 1; });
