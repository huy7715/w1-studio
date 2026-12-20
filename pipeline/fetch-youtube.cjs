// Fast YouTube downloader with smart local-cut for long VOD sections.
// Usage: node pipeline/fetch-youtube.cjs --url <url> [--name <slug>] [--section <start-end>] [--quality 1080p30|1080p60|720p] [--cookies <file>]
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { cfg, slug, killTree } = require('./lib.cjs');

const FAST_CUT_MIN_SEC = 10 * 60;      // >= 10 min clip triggers full download + fast local ffmpeg cut
const FULL_DL_MAX_VOD_SEC = 2 * 3600;  // <= 2h VOD always safe to full-download for long clips
const FULL_DL_MIN_RATIO = 0.25;        // or if clip is >= 25% of VOD length

function parseArgs(argv) {
  const out = { url: '', name: '', section: '', quality: '1080p30', cookies: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) out.url = argv[++i];
    else if (a === '--name' && argv[i + 1]) out.name = argv[++i];
    else if (a === '--section' && argv[i + 1]) out.section = argv[++i];
    else if (a === '--quality' && argv[i + 1]) out.quality = argv[++i];
    else if (a === '--cookies' && argv[i + 1]) out.cookies = argv[++i];
    else if (!a.startsWith('-') && !out.url) out.url = a;
  }
  return out;
}

function parseTimestamp(str) {
  const parts = String(str || '').trim().split(':').map(Number);
  if (!parts.length || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function parseSection(raw) {
  const clean = String(raw || '').trim().replace(/^\*/, '');
  if (!clean) return null;
  const idx = clean.indexOf('-');
  if (idx <= 0) return { raw: '*' + clean, startSec: null, endSec: null, durationSec: null };
  const startSec = parseTimestamp(clean.slice(0, idx));
  const endSec = parseTimestamp(clean.slice(idx + 1));
  if (startSec == null || endSec == null || endSec <= startSec) {
    return { raw: '*' + clean, startSec: null, endSec: null, durationSec: null };
  }
  return { raw: '*' + clean, startSec, endSec, durationSec: endSec - startSec };
}

function formatSelector(quality) {
  switch (quality) {
    case '720p':
      return [
        'bestvideo[height<=720][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=720]+bestaudio',
        'best[height<=720]/best',
      ].join('/');
    case '1080p60':
      return [
        'bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=1080]+bestaudio',
        'best',
      ].join('/');
    case '1080p30':
    default:
      return [
        'bestvideo[height<=1080][fps<=30][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=1080][fps<=30][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]',
        'bestvideo[height<=1080]+bestaudio',
        'best',
      ].join('/');
  }
}

function hasAria2c() {
  try {
    const res = spawnSync('aria2c', ['--version'], { stdio: 'ignore', windowsHide: true, timeout: 3000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

function probeVideoMeta(ytdlp, url, cookies) {
  const args = [
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '--dump-single-json', '--no-warnings', '--skip-download', '--no-playlist',
    ...(cookies ? ['--cookies', cookies] : []),
    '--', url,
  ];
  try {
    const res = spawnSync(ytdlp, args, { encoding: 'utf8', windowsHide: true, timeout: 25000, maxBuffer: 8 * 1024 * 1024 });
    if (res.status !== 0 || !res.stdout) return null;
    const data = JSON.parse(res.stdout);
    return {
      duration: Number.isFinite(Number(data.duration)) ? Number(data.duration) : null,
      isLive: Boolean(data.is_live),
      title: typeof data.title === 'string' ? data.title : '',
    };
  } catch {
    return null;
  }
}

function fmtMin(sec) {
  return (sec / 60).toFixed(1).replace(/\.0$/, '') + 'm';
}

let activeChild = null;
let tempDirToClean = null;

function cleanupTemp() {
  if (!tempDirToClean) return;
  try { fs.rmSync(tempDirToClean, { recursive: true, force: true }); } catch {}
  tempDirToClean = null;
}

function onSignal(sig) {
  if (activeChild && activeChild.pid) killTree(activeChild.pid);
  cleanupTemp();
  process.exit(sig === 'SIGINT' ? 130 : 143);
}
process.on('SIGINT', () => onSignal('SIGINT'));
process.on('SIGTERM', () => onSignal('SIGTERM'));

function runChild(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', windowsHide: true });
    activeChild = child;
    child.on('error', (err) => {
      activeChild = null;
      reject(err);
    });
    child.on('close', (code) => {
      activeChild = null;
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(cmd)} exited with code ${code}`));
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.url) {
    console.error('Usage: node pipeline/fetch-youtube.cjs --url <url> [--name <slug>] [--section <start-end>] [--quality 1080p30|1080p60|720p]');
    process.exit(1);
  }

  fs.mkdirSync(cfg.input, { recursive: true });
  const ytdlp = path.join(path.dirname(cfg.python), 'yt-dlp.exe');
  const ffmpeg = cfg.ffmpeg;
  const ffDir = path.dirname(ffmpeg);
  const fmt = formatSelector(opts.quality);
  const sec = parseSection(opts.section);
  const useAria2 = hasAria2c();

  const commonArgs = [
    '--js-runtimes', 'node', '--remote-components', 'ejs:github',
    '-f', fmt,
    '--merge-output-format', 'mp4',
    '--ffmpeg-location', ffDir,
    '--concurrent-fragments', '8',
    '--http-chunk-size', '10M',
    '--buffer-size', '16K',
    '--retries', '10',
    '--fragment-retries', '10',
    '--no-playlist',
    '--newline',
    ...(opts.cookies ? ['--cookies', opts.cookies] : []),
  ];

  // Decide whether to use fast full-download + local FFmpeg cut for long sections
  let useLocalCut = false;
  if (sec && sec.durationSec != null && sec.durationSec >= FAST_CUT_MIN_SEC) {
    console.log(`Checking video length for ${sec.raw} (${fmtMin(sec.durationSec)})...`);
    const meta = probeVideoMeta(ytdlp, opts.url, opts.cookies);
    if (meta && meta.isLive) {
      console.log('Video is currently live — using direct --download-sections.');
    } else if (!meta || !meta.duration) {
      useLocalCut = true;
    } else if (meta.duration <= FULL_DL_MAX_VOD_SEC || (sec.durationSec / meta.duration) >= FULL_DL_MIN_RATIO) {
      useLocalCut = true;
      console.log(`Fast mode: VOD is ${fmtMin(meta.duration)} and clip is ${fmtMin(sec.durationSec)} → downloading full video at max speed, then cutting locally with FFmpeg.`);
    } else {
      console.log(`VOD is very long (${fmtMin(meta.duration)}) vs clip (${fmtMin(sec.durationSec)}) — using direct --download-sections.`);
    }
  }

  const baseName = opts.name ? slug(opts.name) : '';

  if (useLocalCut) {
    const tmpDir = path.join(cfg.input, `.dl-tmp-${Date.now()}-${process.pid}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    tempDirToClean = tmpDir;
    try {
      const tmpOut = path.join(tmpDir, (baseName || '%(title).60s') + '.%(ext)s');
      const dlArgs = [
        ...commonArgs,
        ...(useAria2 ? ['--downloader', 'aria2c', '--downloader-args', 'aria2c:-x 8 -s 8 -k 1M'] : []),
        '-o', tmpOut,
        '--', opts.url,
      ];
      console.log(`Downloading (${opts.quality}${useAria2 ? ', aria2c' : ', multi-chunk'})...`);
      await runChild(ytdlp, dlArgs);

      const files = fs.readdirSync(tmpDir)
        .filter((f) => /\.(mp4|mkv|webm|mov)$/i.test(f) && !f.endsWith('.part'))
        .map((f) => path.join(tmpDir, f));
      if (!files.length) throw new Error('Downloaded video file was not found in temporary folder.');
      const fullFile = files[0];
      const finalName = (baseName || slug(path.parse(fullFile).name)) + '.mp4';
      const finalPath = path.join(cfg.input, finalName);

      console.log(`Cutting ${sec.raw} locally with FFmpeg (-c copy) → ${finalName}...`);
      await runChild(ffmpeg, [
        '-y', '-hide_banner', '-loglevel', 'warning', '-stats',
        '-ss', String(sec.startSec),
        '-i', fullFile,
        '-t', String(sec.durationSec),
        '-c', 'copy',
        '-avoid_negative_ts', 'make_zero',
        '-movflags', '+faststart',
        finalPath,
      ]);
      console.log(`Saved ${finalPath}`);
    } finally {
      cleanupTemp();
    }
    return;
  }

  // Standard path: full download (no section) or short section via --download-sections
  const outTmpl = path.join(cfg.input, (baseName || '%(title).60s') + '.%(ext)s');
  const dlArgs = [
    ...commonArgs,
    ...(!sec && useAria2 ? ['--downloader', 'aria2c', '--downloader-args', 'aria2c:-x 8 -s 8 -k 1M'] : []),
    ...(sec ? ['--download-sections', sec.raw] : []),
    '-o', outTmpl,
    '--', opts.url,
  ];
  console.log(`Downloading (${opts.quality}${sec ? ', section ' + sec.raw : ''})...`);
  await runChild(ytdlp, dlArgs);
}

main().catch((err) => {
  cleanupTemp();
  console.error('✖ ' + (err && err.message ? err.message : String(err)));
  process.exit(1);
});
