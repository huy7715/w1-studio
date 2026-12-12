// Create a project from a video in the input folder.
// usage: node new-project.cjs <video file in input> [project-name]
const fs = require('node:fs');
const path = require('node:path');
const { cfg, slug, projectPaths, filmcraft, probe } = require('./lib.cjs');
const { withSourceLock } = require('./storage-paths.cjs');

(async () => {
  const video = process.argv[2];
  if (!video) throw new Error('usage: new <video file in input folder> [-Name name]');
  const source = path.isAbsolute(video) ? video : path.join(cfg.input, video);
  if (!fs.existsSync(source)) throw new Error('Video not found: ' + source);

  const name = slug(process.argv[3] || path.parse(source).name);
  const p = projectPaths(name);
  if (fs.existsSync(p.editPath)) throw new Error('Project already exists: ' + p.dir);

  await withSourceLock(source, () => {
    if (!fs.existsSync(source)) throw new Error('Video not found: ' + source);
    if (fs.existsSync(p.editPath)) throw new Error('Project already exists: ' + p.dir);
    for (const d of [p.media, p.build, p.review]) fs.mkdirSync(d, { recursive: true });

    const info = probe(source);
    console.log(`Source: ${info.width}x${info.height} @ ${info.fps}fps, ${info.seconds.toFixed(2)}s (${info.frames} frames)`);

    // Review project: source at native size, used for frame grabs and contact sheets.
    filmcraft('review', [
      { id: 'file.import', params: { paths: [source] } },
      { id: 'file.newSequence', params: { name: 'Source review', width: info.width, height: info.height, fps: Math.round(info.fps), video: 1, audio: 1 } },
      { id: 'timeline.place', params: { item: 1, track: 'V1', audioTrack: 'A1', frame: 0 } },
    ], { dir: p.build, save: p.reviewProject });

    const edit = JSON.parse(fs.readFileSync(path.join(cfg.templates, 'edit.template.json'), 'utf8'));
    edit.name = name;
    edit.source = source.replace(/\\/g, '/');
    edit._source = { width: info.width, height: info.height, fps: info.fps, seconds: +info.seconds.toFixed(3), frames: info.frames };
    edit._status = 'draft - template values below come from the Kalista example; rewrite clips/headlines/cues for this video';
    fs.writeFileSync(p.editPath, JSON.stringify(edit, null, 2) + '\n');
    console.log('Project created: ' + p.dir);
    console.log('Next: .\\yt.ps1 review ' + name + '   (contact sheet of the source)');
  });
})().catch((err) => { console.error(err.message); process.exitCode = 1; });
