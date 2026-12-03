// Render frames to PNG and build a labelled contact sheet.
// usage: node render.cjs <project> [--final] [--at sec] [--every sec] [--from sec] [--to sec]
//   default (source review): frames of the raw source (labels show source frame numbers = clip "src")
//   --final: frames of the edited timeline (labels show timeline frames = "start"/headline frames)
const fs = require('node:fs');
const path = require('node:path');
const { project, renderFrame, python, arg, probe } = require('./lib.cjs');

const p = project(process.argv[2]);
const final = process.argv.includes('--final');
const fcproj = final ? p.fcproj : p.reviewProject;
if (!fs.existsSync(fcproj)) throw new Error('Missing ' + fcproj + (final ? ' (run build first)' : ''));

const fps = final ? (p.edit.sequence?.fps ?? 30) : (p.edit._source?.fps ?? 30);
const total = final
  ? Math.max(...p.edit.clips.map((c) => c.start + c.length)) / fps
  : (p.edit._source?.seconds ?? probe(p.edit.source).seconds);

let times;
const at = arg('--at');
if (at !== undefined) {
  times = at.split(',').map(Number);
} else {
  const from = +arg('--from', 0);
  const to = Math.min(+arg('--to', total), total - 0.05);
  const every = +arg('--every', Math.max(0.5, Math.ceil(((to - from) / 48) * 2) / 2));
  times = [];
  for (let t = from; t <= to + 1e-9; t += every) times.push(+t.toFixed(3));
}

const tag = (final ? 'final' : 'source') + '_' + (at !== undefined ? 'at' : `${times[0]}-${times.at(-1)}`).replace(/[.,]/g, '_');
const dir = path.join(p.review, tag);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const scale = at !== undefined ? 1 : 0.5;
for (const t of times) {
  const frame = Math.round(t * fps);
  renderFrame(fcproj, t, path.join(dir, `f${String(frame).padStart(6, '0')}_${t.toFixed(2)}s.png`), scale);
}
console.log(`Rendered ${times.length} frame(s) -> ${dir}`);
if (times.length > 1) {
  const sheet = path.join(p.review, tag + '.jpg');
  python('contact.py', [dir, sheet]);
}
