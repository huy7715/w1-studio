// Export the finished video + cover + YouTube upload text to output/<project>/.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { cfg, project, fc } = require('./lib.cjs');
const { withNamedLock } = require('./project-edit.cjs');
const { assertValidMedia, probeMedia } = require('./media-probe.cjs');

(async () => {
  const p = project(process.argv[2]);
  const e = p.edit;
  if (!fs.existsSync(p.fcproj)) throw new Error('Missing timeline, run build first: ' + p.fcproj);
  const seq = { width: 1080, height: 1920, ...e.sequence };
  const out = path.join(cfg.output, p.name);
  fs.mkdirSync(out, { recursive: true });

  await withNamedLock('w1-export-', p.dir, () => {
    const token = randomUUID().slice(0, 8);
    const mp4 = path.join(out, p.name + '.mp4');
    const tempMp4 = path.join(out, '.' + p.name + '.' + token + '.tmp.mp4');
    const coverDest = path.join(out, p.name + ' - cover.jpg');
    const tempCover = path.join(out, '.' + p.name + '.' + token + '.cover.tmp.jpg');
    const cover16x9Dest = path.join(out, p.name + ' - cover-16x9.jpg');
    const tempCover16x9 = path.join(out, '.' + p.name + '.' + token + '.cover16x9.tmp.jpg');
    const txtDest = path.join(out, 'youtube.txt');
    const tempTxt = path.join(out, '.youtube.' + token + '.tmp.txt');
    const temps = [tempMp4, tempCover, tempCover16x9, tempTxt];

    try {
      const preset = e.export?.preset ?? (seq.height > seq.width ? 'YouTube Shorts 1080\u00d71920' : 'YouTube 1080p Full HD');
      console.log(`Exporting with "${preset}" ...`);
      fc(['--project', p.fcproj, 'export', tempMp4, '--preset', preset], { stdio: ['ignore', 'ignore', 'inherit'] });
      const requireAudio = Boolean(e.voiceover?.lines?.length || e.sfx?.length || e.bgm || probeMedia(e.source).audio);
      const info = assertValidMedia(tempMp4, { requireAudio });

      const hasCover = fs.existsSync(p.coverJpg);
      if (hasCover) fs.copyFileSync(p.coverJpg, tempCover);
      const hasCover16x9 = fs.existsSync(p.coverLandscapeJpg);
      if (hasCover16x9) fs.copyFileSync(p.coverLandscapeJpg, tempCover16x9);

      const yt = e.youtube || {};
      const txt = [
        'TITLE', yt.title || e.title || p.name, '',
        'DESCRIPTION', yt.description || '', '',
        'TAGS', (yt.tags || []).join(', '), '',
      ].join('\r\n');
      fs.writeFileSync(tempTxt, '\ufeff' + txt, 'utf8');

      fs.renameSync(tempMp4, mp4);
      if (hasCover) {
        fs.renameSync(tempCover, coverDest);
        console.log('  cover copied');
      }
      if (hasCover16x9) {
        fs.renameSync(tempCover16x9, cover16x9Dest);
        console.log('  cover-16x9 copied');
      }
      fs.renameSync(tempTxt, txtDest);

      console.log(`  ${mp4}\n  ${info.width}x${info.height} @ ${info.fps}fps, ${info.duration.toFixed(2)}s, ${(fs.statSync(mp4).size / 1048576).toFixed(1)} MB`);
      console.log('Done -> ' + out);
    } finally {
      for (const f of temps) {
        try { fs.rmSync(f, { force: true }); } catch {}
      }
    }
  }, 'Another export is already running for this project. Try again.');
})().catch((err) => { console.error(err.message); process.exitCode = 1; });
