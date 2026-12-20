// Create a project from a video in the input folder.
// usage: node new-project.cjs <video file in input> [project-name]
const fs = require('node:fs');
const path = require('node:path');
const { cfg, slug, projectPaths, filmcraft, probe } = require('./lib.cjs');
const { withSourceLock } = require('./storage-paths.cjs');

(async () => {
  const args = process.argv.slice(2);
  let video = '', rawName = '', format = 'short';
  while (args.length) {
    const a = args.shift();
    if (a === '--format') {
      if (!args.length) throw new Error('Missing value for --format (short or landscape).');
      format = args.shift().toLowerCase();
      if (!['short', 'landscape'].includes(format)) throw new Error('Unsupported --format: ' + format + ' (use short or landscape).');
    } else if (!video) video = a;
    else if (!rawName) rawName = a;
    else throw new Error('Unexpected argument: ' + a);
  }
  if (!video) throw new Error('usage: new <video file in input folder> [-Name name] [-Format short|landscape]');
  const source = path.isAbsolute(video) ? video : path.join(cfg.input, video);
  if (!fs.existsSync(source)) throw new Error('Video not found: ' + source);

  const name = slug(rawName || path.parse(source).name);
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
    if (format === 'landscape') {
      edit.sequence = { width: 1920, height: 1080, fps: 60 };
      const cleanTitle = path.parse(source).name;
      edit.title = cleanTitle;
      edit.cover = { frameSeconds: 0, formats: ['landscape'], line1: cleanTitle.slice(0, 32), line2: '' };
      edit.youtube = {
        title: cleanTitle.slice(0, 100),
        description: 'Video gameplay full 16:9 cùng W1 Play!\n\nĐăng ký kênh để xem thêm highlight & livestream mỗi ngày nhé!',
        tags: ['w1 play', 'gaming', 'gameplay'],
      };
      delete edit.layout;
    }
    edit._status = 'draft - template values below come from the example; rewrite clips/headlines/cues for this video';
    fs.writeFileSync(p.editPath, JSON.stringify(edit, null, 2) + '\n');
    console.log(`Project created (${format}): ${p.dir}`);
    console.log('Next: .\\yt.ps1 review ' + name + '   (contact sheet of the source)');
  });
})().catch((err) => { console.error(err.message); process.exitCode = 1; });
