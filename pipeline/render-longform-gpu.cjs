// Fast NVIDIA GPU (h264_nvenc) long-form gameplay cut renderer + W1 Play Intro/Outro.
// Usage: node pipeline/render-longform-gpu.cjs <project> [--target-min 22] [--no-intro] [--no-outro]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { cfg, project } = require('./lib.cjs');

const INTRO_FILE = path.join(cfg.root, 'livestream', '04-branding-intro', 'W1_Play_Intro_1080p60.mp4');
const OUTRO_FILE = path.join(cfg.root, 'livestream', '04-branding-intro', 'W1_Play_Outro_1080p60.mp4');

function runAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    child.stderr.on('data', d => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(cmd + ' exited ' + code + ': ' + err.slice(-400))));
  });
}

function hasNvenc() {
  try {
    const out = execFileSync(cfg.ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
    return out.includes('h264_nvenc');
  } catch { return false; }
}

function nvencVideoArgs(useGpu) {
  return useGpu
    ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '20', '-b:v', '10M', '-maxrate', '15M', '-bufsize', '20M', '-pix_fmt', 'yuv420p', '-r', '60']
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '60'];
}

async function encodePool(tasks, concurrency = 3) {
  let idx = 0;
  let done = 0;
  const total = tasks.length;
  async function worker() {
    while (idx < total) {
      const i = idx++;
      await tasks[i]();
      done++;
      if (done % 5 === 0 || done === total) {
        console.log(`GPU NVENC encoded ${done}/${total} segments (${Math.round(done * 100 / total)}%)`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
}

async function main() {
  const args = process.argv.slice(2);
  const name = args.shift();
  if (!name) throw new Error('Usage: render-longform-gpu.cjs <project> [--target-min 22] [--no-intro] [--no-outro] [--reanalyze]');
  let targetMin = 22;
  let useIntro = true;
  let useOutro = true;
  let reanalyze = false;
  while (args.length) {
    const f = args.shift();
    if (f === '--target-min' && args.length) targetMin = Number(args.shift()) || 22;
    else if (f === '--no-intro') useIntro = false;
    else if (f === '--no-outro') useOutro = false;
    else if (f === '--reanalyze') reanalyze = true;
  }

  const p = project(name);
  const e = p.edit;
  const segJson = path.join(p.build, 'longform_segments.json');
  const segDir = path.join(p.build, 'longform-gpu-segs');
  fs.mkdirSync(segDir, { recursive: true });

  if (reanalyze || !fs.existsSync(segJson)) {
    console.log(`Analyzing active gameplay segments (target ~${targetMin} min)...`);
    execFileSync(cfg.python, [
      path.join(cfg.pipeline, 'longform_cut.py'),
      e.source,
      segJson,
      String(Math.round(targetMin * 60)),
      cfg.ffmpeg,
    ], { stdio: 'inherit' });
  }

  const { segments, totalSeconds } = JSON.parse(fs.readFileSync(segJson, 'utf8'));
  if (!Array.isArray(segments) || !segments.length) throw new Error('No segments found in ' + segJson);

  const gpu = hasNvenc();
  console.log(`Renderer: ${gpu ? 'NVIDIA GPU (h264_nvenc + CUDA)' : 'CPU fallback (libx264)'} · ${segments.length} segments (~${(totalSeconds / 60).toFixed(1)} min)`);
  const t0 = Date.now();
  const vArgs = nvencVideoArgs(gpu);
  const aArgs = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];

  const concatParts = [];
  const tasks = [];

  if (useIntro && fs.existsSync(INTRO_FILE)) {
    const introOut = path.join(segDir, '000_intro.mp4');
    concatParts.push(introOut);
    tasks.push(() => runAsync(cfg.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      ...(gpu ? ['-hwaccel', 'cuda'] : []),
      '-i', INTRO_FILE,
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1',
      ...vArgs, ...aArgs, introOut,
    ]));
  }

  segments.forEach(([start, end], i) => {
    const dur = Math.max(0.5, end - start);
    const out = path.join(segDir, `seg_${String(i + 1).padStart(3, '0')}.mp4`);
    concatParts.push(out);
    const fadeOutStart = Math.max(0, dur - 0.04).toFixed(3);
    tasks.push(() => runAsync(cfg.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      ...(gpu ? ['-hwaccel', 'cuda'] : []),
      '-ss', String(start), '-t', String(dur),
      '-i', e.source,
      '-af', `afade=t=in:st=0:d=0.03,afade=t=out:st=${fadeOutStart}:d=0.04`,
      ...vArgs, ...aArgs, out,
    ]));
  });

  if (useOutro && fs.existsSync(OUTRO_FILE)) {
    const outroOut = path.join(segDir, '999_outro.mp4');
    concatParts.push(outroOut);
    tasks.push(() => runAsync(cfg.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      ...(gpu ? ['-hwaccel', 'cuda'] : []),
      '-i', OUTRO_FILE,
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1',
      ...vArgs, ...aArgs, outroOut,
    ]));
  }

  await encodePool(tasks, gpu ? 3 : 2);

  const concatFile = path.join(segDir, 'concat.txt');
  fs.writeFileSync(concatFile, concatParts.map(f => "file '" + f.replace(/'/g, "'\\''") + "'").join('\n'), 'utf8');

  const outDir = path.join(cfg.output, p.name);
  fs.mkdirSync(outDir, { recursive: true });
  const outMp4 = path.join(outDir, p.name + '.mp4');

  console.log('Concatenating into final MP4 -> ' + outMp4);
  await runAsync(cfg.ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', concatFile,
    '-c', 'copy', '-movflags', '+faststart', outMp4,
  ]);

  // Copy landscape cover + youtube.txt
  const primaryCover = fs.existsSync(p.coverLandscapeJpg) ? p.coverLandscapeJpg : p.coverJpg;
  if (fs.existsSync(primaryCover)) {
    fs.copyFileSync(primaryCover, path.join(outDir, p.name + ' - cover.jpg'));
    if (fs.existsSync(p.coverLandscapeJpg)) {
      fs.copyFileSync(p.coverLandscapeJpg, path.join(outDir, p.name + ' - cover-16x9.jpg'));
    }
  }
  const yt = e.youtube || {};
  const txt = [
    'TITLE', yt.title || e.title || p.name, '',
    'DESCRIPTION', yt.description || '', '',
    'TAGS', (yt.tags || []).join(', '), '',
  ].join('\r\n');
  fs.writeFileSync(path.join(outDir, 'youtube.txt'), '\ufeff' + txt, 'utf8');

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  const sizeMb = (fs.statSync(outMp4).size / 1048576).toFixed(1);
  console.log(`DONE in ${elapsed}s! Output: ${outMp4} (${sizeMb} MB)`);
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
