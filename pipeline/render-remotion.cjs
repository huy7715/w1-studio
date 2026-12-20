// Incremental Segment-Cached Remotion Renderer (v2 — Single Bundle + Clean Staging + BGM Ducking):
// - Saves a timestamped snapshot of edit.json in build/snapshots/ (for easy restore)
// - Hashes each clip segment (relative to segment start, so deleting/shifting clips keeps unchanged segments cached!)
// - Syncs active project media and caches the bundle across edits
// - Shares one browser across changed segments
// - Copies video streams through the stitch and aligns audio before normalizing.
// usage: node render-remotion.cjs <project> [--no-cache]
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { cfg, project, python, wavSeconds } = require('./lib.cjs');
const { saveSnapshot } = require('./project-edit.cjs');
const { probeMedia } = require('./media-probe.cjs');
const { extractFiles } = require('./ffmpeg-pool.cjs');
const { stitch } = require('./stitch-remotion.cjs');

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

const uncached = segments.filter((s) => !s.cached);
// Keep the last occurrence, matching the previous final write to each cache file.
const toRender = [...new Map(uncached.map((s) => [s.hash, s])).values()];
console.log(`Segment cache: ${segments.length - uncached.length}/${segments.length} cached, ${toRender.length} unique to render`);


// Stage through a temporary name so replacing a source never mutates an old hardlink.
function syncMedia(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, source] of files) {
    const dest = path.join(dir, name);
    const src = fs.statSync(source);
    const old = fs.statSync(dest, { throwIfNoEntry: false });
    if (old && src.size === old.size && Math.abs(src.mtimeMs - old.mtimeMs) < 0.001) continue;
    const temp = path.join(dir, crypto.randomUUID());
    try {
      try {
        fs.linkSync(source, temp);
      } catch {
        fs.copyFileSync(source, temp);
        fs.utimesSync(temp, src.atimeMs / 1000, src.mtimeMs / 1000);
      }
      fs.renameSync(temp, dest);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && !files.has(entry.name)) fs.unlinkSync(path.join(dir, entry.name));
  }
}

const renderTemp = path.join(p.build, `remotion-temp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
async function renderSegments() {
  if (!toRender.length) return;
  const jobs = new Map();
  const media = new Map();
  // Keep sliced clips in project build/slices/ and stage ONLY active project into remotion/public/projects/<name>/
  const slicesDir = path.join(p.build, 'slices');
  fs.mkdirSync(slicesDir, { recursive: true });

  const pubProjectsRoot = path.join(cfg.remotion, 'public', 'projects');
  const pubRel = path.posix.join('projects', p.name);
  const pubDir = path.join(pubProjectsRoot, p.name);

  const srcW = srcInfo.video.width;
  const srcH = srcInfo.video.height;
  const boost = e.audioBoostDb ? ['-af', `volume=${e.audioBoostDb}dB`] : [];

  // ShortsPro skips empty file entries, so keep the original timeline indices.
  const neededClips = new Set(toRender.map((s) => s.i));
  const clipFiles = e.clips.map((c, i) => {
    if (!neededClips.has(i)) return '';
    const outName = `clip_${sliceVersion}_${c.src}_${c.length}_${e.audioBoostDb || 0}.mp4`;
    const slicePath = path.join(slicesDir, outName);
    if (noCache || !fs.statSync(slicePath, { throwIfNoEntry: false })?.size) {
      const ss = (c.src / fps).toFixed(3);
      const dur = (c.length / fps).toFixed(3);
      jobs.set(slicePath, [
        '-ss', ss, '-i', e.source, '-t', dur,
        '-r', String(fps),
        '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast',
        ...boost,
        '-c:a', 'aac', '-b:a', '192k',
      ]);
    }
    media.set(outName, slicePath);
    return path.posix.join(pubRel, outName);
  });

  const chatZooms = e.chatZooms || [];
  const chatFiles = chatZooms.map((z) => {
    if (!toRender.some(({ clip }) => z.start < clip.start + clip.length && z.start + z.length > clip.start)) return '';
    const crop = z.crop || { left: 0, right: 63, top: 64, bottom: 11 };
    const outName = `chat_${sliceVersion}_${z.src}_${z.length}_${crop.left}_${crop.right}_${crop.top}_${crop.bottom}.mp4`;
    const slicePath = path.join(slicesDir, outName);
    if (noCache || !fs.statSync(slicePath, { throwIfNoEntry: false })?.size) {
      const ss = (z.src / fps).toFixed(3);
      const dur = (z.length / fps).toFixed(3);
      const x = Math.min(srcW - 2, Math.floor(crop.left * srcW / 200) * 2);
      const y = Math.min(srcH - 2, Math.floor(crop.top * srcH / 200) * 2);
      const w = Math.min(srcW - x, Math.max(2, Math.floor((100 - crop.left - crop.right) * srcW / 200) * 2));
      const h = Math.min(srcH - y, Math.max(2, Math.floor((100 - crop.top - crop.bottom) * srcH / 200) * 2));
      jobs.set(slicePath, [
        '-ss', ss, '-i', e.source, '-t', dur,
        '-vf', `crop=${w}:${h}:${x}:${y},unsharp=5:5:0.8:5:5:0.0`,
        '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', '-an',
      ]);
    }
    media.set(outName, slicePath);
    return path.posix.join(pubRel, outName);
  });

  const audioFiles = {};
  for (const f of fs.readdirSync(p.media)) {
    if (f.endsWith('.wav')) {
      media.set(f, path.join(p.media, f));
      audioFiles[f] = path.posix.join(pubRel, f);
    }
  }

  let bgmFile;
  if (bgmSpec?.file && fs.existsSync(bgmSpec.file)) {
    const bgmName = 'bgm' + path.extname(bgmSpec.file);
    media.set(bgmName, bgmSpec.file);
    bgmFile = path.posix.join(pubRel, bgmName);
  }

  console.log(`Preparing ${jobs.size} slice(s) with FFmpeg...`);
  await extractFiles(jobs, 3);
  syncMedia(pubDir, media);
  const propsPath = path.join(p.build, 'remotion-props.json');
  const inputProps = { edit: e, captions, clipFiles, chatFiles, audioFiles, bgmFile };
  fs.writeFileSync(propsPath, JSON.stringify(inputProps, null, 2));

  // Remotion and its Chromium children create profiles and media intermediates in OS temp.
  fs.mkdirSync(renderTemp, { recursive: true });
  const renderEnv = { ...process.env, TMP: renderTemp, TEMP: renderTemp, TMPDIR: renderTemp };

  // Bundle ONCE for all segments (avoids re-bundling & re-copying public/ on every segment)
  const remotionCli = path.join(cfg.remotion, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
  const bundleDir = path.join(p.build, 'remotion-bundle');
  const stamp = path.join(bundleDir, '.src-hash');
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== remotionSrcHash) {
    fs.rmSync(stamp, { force: true });
    // Project media is synced below. Keep other projects out of this project's bundle.
    const sharedPublic = fs.mkdtempSync(path.join(renderTemp, 'shared-public-'));
    const publicRoot = path.dirname(pubProjectsRoot);
    for (const name of fs.readdirSync(publicRoot)) {
      if (name !== 'projects') {
        fs.cpSync(path.join(publicRoot, name), path.join(sharedPublic, name), { recursive: true });
      }
    }
    console.log('Bundling changed Remotion source...');
    execFileSync(process.execPath, [
      remotionCli, 'bundle', 'src/index.ts', '--out-dir', bundleDir, '--public-dir', sharedPublic,
    ], { cwd: cfg.remotion, stdio: 'inherit', env: renderEnv });
    fs.writeFileSync(stamp, remotionSrcHash);
  }
  syncMedia(path.join(bundleDir, 'public', pubRel),
    new Map([...media.keys()].map(name => [name, path.join(pubDir, name)])));

  // The Node API resolves the browser and compositor from the Remotion installation.
  process.chdir(cfg.remotion);
  Object.assign(process.env, { TMP: renderTemp, TEMP: renderTemp, TMPDIR: renderTemp });
  let renderer;
  try {
    renderer = require(require.resolve('@remotion/renderer', { paths: [cfg.remotion] }));
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  const useApi = renderer?.openBrowser && renderer.selectComposition && renderer.renderMedia;
  if (!useApi) console.log('Renderer API unavailable, using the Remotion CLI.');
  const browser = useApi ? await renderer.openBrowser('chrome', { chromiumOptions: { gl: 'angle' } }) : null;
  try {
    const options = { serveUrl: bundleDir, inputProps, puppeteerInstance: browser };
    const composition = browser ? await renderer.selectComposition({ ...options, id: 'ShortsPro' }) : null;
    for (const seg of toRender) {
      const start = seg.clip.start;
      const end = start + seg.clip.length - 1;
      const temp = path.join(renderTemp, `seg_${seg.hash}.mp4`);
      console.log(`Rendering segment #${seg.i + 1} (frames ${start}-${end})...`);
      if (browser) {
        await renderer.renderMedia({ ...options, composition, codec: 'h264', crf: 16, x264Preset: 'veryfast', imageFormat: 'jpeg',
          hardwareAcceleration: 'if-possible', frameRange: [start, end], outputLocation: temp, overwrite: true });
      } else {
        execFileSync(process.execPath, [remotionCli, 'render', bundleDir, 'ShortsPro', temp,
          '--props', propsPath, '--frames', `${start}-${end}`, '--crf', '16', '--x264-preset', 'veryfast'],
        { cwd: cfg.remotion, stdio: 'inherit', env: renderEnv });
      }
      fs.renameSync(temp, seg.segFile);
    }
  } finally {
    if (browser) await browser.close({ silent: true });
  }
}

function publish() {
  // Publish only after the exported file passes the stream checks.
  const outDir = path.join(cfg.output, p.name);
  fs.mkdirSync(outDir, { recursive: true });
  const outMp4 = path.join(outDir, p.name + '.mp4');
  const loudness = e.loudness === false ? null : (e.loudness ?? -16);
  console.log('Stitching ' + segments.length + ' segment(s) → ' + outMp4);
  stitch(segments, { build: p.build, output: outMp4, fps, loudness });

  const sizeMb = (fs.statSync(outMp4).size / 1048576).toFixed(1);
  console.log(`Exported: ${outMp4} (${sizeMb} MB)`);

  const seqIsLandscape = (e.sequence?.width || 1080) > (e.sequence?.height || 1920);
  const primaryCover = (seqIsLandscape && fs.existsSync(p.coverLandscapeJpg)) ? p.coverLandscapeJpg : p.coverJpg;
  if (fs.existsSync(primaryCover)) {
    fs.copyFileSync(primaryCover, path.join(outDir, p.name + ' - cover.jpg'));
    if (seqIsLandscape && fs.existsSync(p.coverLandscapeJpg)) {
      fs.copyFileSync(p.coverLandscapeJpg, path.join(outDir, p.name + ' - cover-16x9.jpg'));
    }
    console.log('  cover copied (' + path.basename(primaryCover) + ')');
  }
  const yt = e.youtube || {};
  const txt = [
    'TITLE', yt.title || e.title || p.name, '',
    'DESCRIPTION', yt.description || '', '',
    'TAGS', (yt.tags || []).join(', '), '',
  ].join('\r\n');
  fs.writeFileSync(path.join(outDir, 'youtube.txt'), '\ufeff' + txt, 'utf8');
  console.log('Done (Incremental Remotion v2) -> ' + outDir);
}

renderSegments().then(publish).finally(() => {
  try { fs.rmSync(renderTemp, { recursive: true, force: true }); } catch { /* Locked by Chromium. */ }
}).catch(error => { console.error(error); process.exitCode = 1; });
