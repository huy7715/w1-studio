// Incremental Segment-Cached Remotion Renderer (v2 — Single Bundle + Clean Staging + BGM Ducking):
// - Saves a timestamped snapshot of edit.json in build/snapshots/ (for easy restore)
// - Hashes each clip segment (relative to segment start, so deleting/shifting clips keeps unchanged segments cached!)
// - Cleans remotion/public/projects/ so only the active project's clips are staged
// - Runs `remotion bundle` ONCE before rendering only changed segments via `--frames=start-end`
// - Copies video streams through the stitch and aligns audio before normalizing.
// usage: node render-remotion.cjs <project> [--no-cache]
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { cfg, project, python, wavSeconds } = require('./lib.cjs');
const { saveSnapshot } = require('./project-edit.cjs');
const { probeMedia } = require('./media-probe.cjs');
const { ffmpeg, stitch } = require('./stitch-remotion.cjs');

const p = project(process.argv[2]);
const noCache = process.argv.includes('--no-cache');
const { edit: e, editBytes } = p;
let srcInfo;

// Pre-flight check: stop early with plain-language errors instead of failing mid-render
{
  const { validate } = require('./validate.cjs');
  const initial = validate(e, { sourceSeconds: null });
  if (initial.ok) srcInfo = probeMedia(e.source);
  if (srcInfo && (!srcInfo.video || !(srcInfo.duration > 0))) throw new Error('Source is not a playable video.');
  const v = srcInfo ? validate(e, { sourceSeconds: srcInfo.duration }) : initial;
  v.warnings.forEach((m) => console.log('  ⚠ ' + m));
  if (!v.ok) {
    v.errors.forEach((m) => console.log('  ✖ ' + m));
    throw new Error(`${v.errors.length} problem(s) in edit.json must be fixed before rendering.`);
  }
}
const seq = { width: e.sequence?.width ?? 1080, height: e.sequence?.height ?? 1920, fps: e.sequence?.fps ?? 30 };
const fps = seq.fps;

saveSnapshot(p.build, editBytes, 'render');

// 1) Ensure word-level captions exist
python('captions.py', [p.dir]);
const captionsPath = path.join(p.media, 'captions.json');
const captions = fs.existsSync(captionsPath) ? JSON.parse(fs.readFileSync(captionsPath, 'utf8')) : [];

// 2) Compute per-segment hashes (relative to each clip's start frame)
const cacheDir = path.join(p.build, 'cache');
fs.mkdirSync(cacheDir, { recursive: true });
const srcRoot = path.join(cfg.remotion, 'src');
const sourceFiles = fs.readdirSync(srcRoot, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(tsx?|css)$/i.test(entry.name))
  .map((entry) => path.relative(srcRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();
const hash = crypto.createHash('sha256');
for (const file of sourceFiles) {
  hash.update(JSON.stringify(file)).update('\\0').update(fs.readFileSync(path.join(srcRoot, file))).update('\\0');
}
const pkg = JSON.parse(fs.readFileSync(path.join(cfg.remotion, 'package.json'), 'utf8'));
for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
  const deps = pkg[group] ?? {};
  hash.update(JSON.stringify([group, Object.keys(deps).sort().map((name) => [name, deps[name]])]));
}
const lock = path.join(cfg.remotion, 'package-lock.json');
if (fs.existsSync(lock)) hash.update(fs.readFileSync(lock));
const remotionSrcHash = hash.digest('hex');

const bgmSpec = e.bgm ? (typeof e.bgm === 'string' ? { file: e.bgm, volume: 0.14 } : e.bgm) : null;
function fingerprint(file) {
  const real = fs.realpathSync(file);
  const { mtimeMs, size } = fs.statSync(real);
  return { file: real, mtimeMs, size };
}
const sourceVersion = fingerprint(e.source);
const bgmVersion = bgmSpec ? fingerprint(bgmSpec.file) : null;
const sliceVersion = crypto.createHash('sha256').update(JSON.stringify({ sourceVersion, fps })).digest('hex').slice(0, 16);

const narration = (e.voiceover?.lines || []).map((line) => {
  const file = path.join(p.media, `VO ${line.name}.wav`);
  if (!fs.existsSync(file)) return { line, frames: 0, digest: null };
  const frames = Math.ceil(wavSeconds(file) * fps);
  const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return { line, frames, digest };
});

function segmentHash(c) {
  const s = c.start;
  const end = c.start + c.length;
  const relHeadlines = (e.headlines || [])
    .filter((h) => h.to > s && h.from < end)
    .map((h) => ({ ...h, from: h.from - s, to: h.to - s }));
  const relChats = (e.chatZooms || [])
    .filter((z) => z.start + z.length > s && z.start < end)
    .map((z) => ({ ...z, start: z.start - s }));
  const relSfx = (e.sfx || [])
    .filter((x) => x.at >= s - 30 && x.at < end)
    .map((x) => ({ ...x, at: x.at - s }));
  const relVo = narration
    .filter(({ line, frames }) => line.at < end && line.at + frames > s)
    .map(({ line, digest }) => ({ ...line, at: line.at - s, digest }));
  const relCaps = captions
    .filter((cap) => cap.endFrame >= s && cap.startFrame < end)
    .map((cap) => ({
      text: cap.text,
      startFrame: cap.startFrame - s,
      endFrame: cap.endFrame - s,
      words: cap.words.map((w) => ({ word: w.word, startFrame: w.startFrame - s, endFrame: w.endFrame - s })),
    }));
  const relCta = e.cta && e.cta.from < end ? { ...e.cta, from: e.cta.from - s, end: e.clips.at(-1).start + e.clips.at(-1).length - s } : null;
  const counterSteps = (e.counter?.steps || [])
    .filter(([from, to]) => to > s && from < end)
    .map(([from, to, value]) => [from - s, to - s, value]);
  const payload = {
    counter: counterSteps.length ? { label: e.counter.label, total: e.counter.total, steps: counterSteps } : null,
    remotionSrcHash,
    sourceVersion,
    bgmVersion,
    seq,
    style: e.style,
    theme: e.theme,
    labels: e.labels,
    audioBoostDb: e.audioBoostDb || 0,
    bgm: bgmSpec,
    bgmStart: bgmSpec ? c.start : null,
    clip: { src: c.src, length: c.length, gainDb: c.gainDb || 0 },
    relOverlays: (e.overlays || []).filter(o => o.from < end && o.to > s)
      .map(o => ({...o, from:o.from-s, to:o.to-s})),
    relHeadlines,
    relChats,
    relSfx,
    relVo,
    relCaps,
    relCta,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

const segments = e.clips.map((c, i) => {
  const hash = segmentHash(c);
  const segFile = path.join(cacheDir, `seg_${hash}.mp4`);
  const cached = !noCache && fs.existsSync(segFile) && fs.statSync(segFile).size > 10000;
  return { i, clip: c, hash, segFile, cached };
});

const toRender = segments.filter((s) => !s.cached);
console.log(`Segment cache: ${segments.length - toRender.length}/${segments.length} cached, ${toRender.length} to render`);


if (toRender.length > 0) {
  // Keep sliced clips in project build/slices/ and stage ONLY active project into remotion/public/projects/<name>/
  const slicesDir = path.join(p.build, 'slices');
  fs.mkdirSync(slicesDir, { recursive: true });

  const pubProjectsRoot = path.join(cfg.remotion, 'public', 'projects');
  fs.rmSync(pubProjectsRoot, { recursive: true, force: true });
  const pubRel = path.posix.join('projects', p.name);
  const pubDir = path.join(pubProjectsRoot, p.name);
  fs.mkdirSync(pubDir, { recursive: true });

  const srcW = srcInfo.video.width;
  const srcH = srcInfo.video.height;
  const boost = e.audioBoostDb ? ['-af', `volume=${e.audioBoostDb}dB`] : [];

  console.log(`Preparing ${e.clips.length} clip(s) with FFmpeg...`);
  const clipFiles = e.clips.map((c) => {
    const outName = `clip_${sliceVersion}_${c.src}_${c.length}_${e.audioBoostDb || 0}.mp4`;
    const slicePath = path.join(slicesDir, outName);
    if (noCache || !fs.existsSync(slicePath)) {
      const ss = (c.src / fps).toFixed(3);
      const dur = (c.length / fps).toFixed(3);
      ffmpeg([
        '-ss', ss, '-i', e.source, '-t', dur,
        '-r', String(fps),
        '-c:v', 'libx264', '-crf', '16', '-preset', 'fast',
        ...boost,
        '-c:a', 'aac', '-b:a', '192k',
        slicePath,
      ]);
    }
    fs.copyFileSync(slicePath, path.join(pubDir, outName));
    return path.posix.join(pubRel, outName);
  });

  const chatZooms = e.chatZooms || [];
  const chatFiles = chatZooms.map((z) => {
    const crop = z.crop || { left: 0, right: 63, top: 64, bottom: 11 };
    const outName = `chat_${sliceVersion}_${z.src}_${z.length}_${crop.left}_${crop.right}_${crop.top}_${crop.bottom}.mp4`;
    const slicePath = path.join(slicesDir, outName);
    if (noCache || !fs.existsSync(slicePath)) {
      const ss = (z.src / fps).toFixed(3);
      const dur = (z.length / fps).toFixed(3);
      const x = Math.min(srcW - 2, Math.floor(crop.left * srcW / 200) * 2);
      const y = Math.min(srcH - 2, Math.floor(crop.top * srcH / 200) * 2);
      const w = Math.min(srcW - x, Math.max(2, Math.floor((100 - crop.left - crop.right) * srcW / 200) * 2));
      const h = Math.min(srcH - y, Math.max(2, Math.floor((100 - crop.top - crop.bottom) * srcH / 200) * 2));
      ffmpeg([
        '-ss', ss, '-i', e.source, '-t', dur,
        '-vf', `crop=${w}:${h}:${x}:${y},unsharp=5:5:0.8:5:5:0.0`,
        '-c:v', 'libx264', '-crf', '14', '-preset', 'fast', '-an',
        slicePath,
      ]);
    }
    fs.copyFileSync(slicePath, path.join(pubDir, outName));
    return path.posix.join(pubRel, outName);
  });

  const audioFiles = {};
  for (const f of fs.readdirSync(p.media)) {
    if (f.endsWith('.wav')) {
      fs.copyFileSync(path.join(p.media, f), path.join(pubDir, f));
      audioFiles[f] = path.posix.join(pubRel, f);
    }
  }

  let bgmFile;
  if (bgmSpec?.file && fs.existsSync(bgmSpec.file)) {
    const bgmName = 'bgm' + path.extname(bgmSpec.file);
    fs.copyFileSync(bgmSpec.file, path.join(pubDir, bgmName));
    bgmFile = path.posix.join(pubRel, bgmName);
  }

  const propsPath = path.join(p.build, 'remotion-props.json');
  fs.writeFileSync(propsPath, JSON.stringify({ edit: e, captions, clipFiles, chatFiles, audioFiles, bgmFile }, null, 2));

  // Remotion and its Chromium children create profiles and media intermediates in OS temp.
  const renderTemp = path.join(p.build, 'remotion-temp');
  fs.mkdirSync(renderTemp, { recursive: true });
  const renderEnv = { ...process.env, TMP: renderTemp, TEMP: renderTemp, TMPDIR: renderTemp };

  // Bundle ONCE for all segments (avoids re-bundling & re-copying public/ on every segment)
  const remotionCli = path.join(cfg.remotion, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
  const bundleDir = path.join(p.build, 'remotion-bundle');
  fs.rmSync(bundleDir, { recursive: true, force: true });
  console.log('Bundling Remotion once for all segments...');
  execFileSync(process.execPath, [
    remotionCli, 'bundle', 'src/index.ts', '--out-dir', bundleDir,
  ], { cwd: cfg.remotion, stdio: 'inherit', env: renderEnv });

  for (const seg of toRender) {
    const fStart = seg.clip.start;
    const fEnd = seg.clip.start + seg.clip.length - 1;
    console.log(`Rendering segment #${seg.i + 1} (frames ${fStart}-${fEnd})...`);
    execFileSync(process.execPath, [
      remotionCli, 'render', bundleDir, 'ShortsPro', seg.segFile,
      '--props', propsPath,
      '--frames', `${fStart}-${fEnd}`,
      '--crf', '16',
    ], { cwd: cfg.remotion, stdio: 'inherit', env: renderEnv });
  }
}

// Publish only after the exported file passes the stream checks.
const outDir = path.join(cfg.output, p.name);
fs.mkdirSync(outDir, { recursive: true });
const outMp4 = path.join(outDir, p.name + '.mp4');
const loudness = e.loudness === false ? null : (e.loudness ?? -16);
console.log('Stitching ' + segments.length + ' segment(s) → ' + outMp4);
stitch(segments, { build: p.build, output: outMp4, fps, loudness });

const sizeMb = (fs.statSync(outMp4).size / 1048576).toFixed(1);
console.log(`Exported: ${outMp4} (${sizeMb} MB)`);

if (fs.existsSync(p.coverJpg)) {
  fs.copyFileSync(p.coverJpg, path.join(outDir, p.name + ' - cover.jpg'));
  console.log('  cover copied');
}
const yt = e.youtube || {};
const txt = [
  'TITLE', yt.title || e.title || p.name, '',
  'DESCRIPTION', yt.description || '', '',
  'TAGS', (yt.tags || []).join(', '), '',
].join('\r\n');
fs.writeFileSync(path.join(outDir, 'youtube.txt'), '\ufeff' + txt, 'utf8');
console.log('Done (Incremental Remotion v2) -> ' + outDir);
