// Export the finished video + cover + YouTube upload text to output/<project>/.
const fs = require('node:fs');
const path = require('node:path');
const { cfg, project, fc, probe } = require('./lib.cjs');

const p = project(process.argv[2]);
const e = p.edit;
if (!fs.existsSync(p.fcproj)) throw new Error('Missing timeline, run build first: ' + p.fcproj);
const seq = { width: 1080, height: 1920, ...e.sequence };
const out = path.join(cfg.output, p.name);
fs.mkdirSync(out, { recursive: true });

const mp4 = path.join(out, p.name + '.mp4');
const preset = e.export?.preset ?? (seq.height > seq.width ? 'YouTube Shorts 1080\u00d71920' : 'YouTube 1080p Full HD');
console.log(`Exporting with "${preset}" ...`);
fc(['--project', p.fcproj, 'export', mp4, '--preset', preset], { stdio: ['ignore', 'ignore', 'inherit'] });
const info = probe(mp4);
console.log(`  ${mp4}\n  ${info.width}x${info.height} @ ${info.fps}fps, ${info.seconds.toFixed(2)}s, ${(fs.statSync(mp4).size / 1048576).toFixed(1)} MB`);

if (fs.existsSync(p.coverJpg)) {
  fs.copyFileSync(p.coverJpg, path.join(out, p.name + ' - cover.jpg'));
  console.log('  cover copied');
}
const yt = e.youtube || {};
const txt = [
  'TITLE', yt.title || e.title || p.name, '',
  'DESCRIPTION', yt.description || '', '',
  'TAGS', (yt.tags || []).join(', '), '',
].join('\r\n');
fs.writeFileSync(path.join(out, 'youtube.txt'), '\ufeff' + txt, 'utf8');
console.log('Done -> ' + out);
