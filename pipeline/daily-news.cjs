// Daily Gaming News Shorts Builder (AI Voice OR Mic Voice + Faster-Whisper + Remotion)
// Usage:
//   node pipeline/daily-news.cjs <project_dir> [--voice ai|mic] [--engine vieneu|omnivoice] [--speaker "Minh Quân"] [--audio <path>]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { applyEffectCraftMemePass } = require('./postprocess-effectcraft.cjs');

const ROOT = path.resolve(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio.config.json'), 'utf8'));

function argVal(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const projectDir = path.resolve(process.argv[2] || '');
if (!projectDir || !fs.existsSync(path.join(projectDir, 'news.json'))) {
  console.error('Usage: node pipeline/daily-news.cjs <project_dir_with_news_json> [--voice ai|mic] [--audio path]');
  process.exit(1);
}

const voiceMode = argVal('--voice', 'ai');
const engine = argVal('--engine', 'omnivoice');
const speaker = argVal('--speaker', 'w1play_main');
const model = argVal('--model', 'eleven_flash_v2_5');
const speed = argVal('--speed', '1.0');
const audioPath = argVal('--audio', '');
const skipAudio = process.argv.includes('--skip-audio');
const skipMeme = process.argv.includes('--no-meme');

const news = JSON.parse(fs.readFileSync(path.join(projectDir, 'news.json'), 'utf8'));

if (!skipAudio || !fs.existsSync(path.join(projectDir, 'timeline.json'))) {
  console.log(`\n[1/3] Audio + Faster-Whisper captions (mode=${voiceMode}, engine=${engine}, speaker=${speaker})...`);
  const pyArgs = [
    path.join(__dirname, 'daily_news_audio.py'),
    projectDir,
    '--voice', voiceMode,
    '--engine', engine,
    '--speaker', speaker,
    '--model', model,
  ];
  if (speed && speed !== '1.0') pyArgs.push('--speed', speed);
  if (audioPath) pyArgs.push('--audio', audioPath);
  execFileSync(cfg.python, pyArgs, { stdio: 'inherit' });
} else {
  console.log('\n[1/3] Reusing existing timeline.json (--skip-audio)');
}

const timeline = JSON.parse(fs.readFileSync(path.join(projectDir, 'timeline.json'), 'utf8'));

console.log('\n[2/3] Staging media into Remotion public/daily-news...');
const stageDir = path.join(cfg.remotion, 'public', 'daily-news');
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

function stageFile(src, destName) {
  if (!src || !fs.existsSync(src)) return undefined;
  fs.copyFileSync(src, path.join(stageDir, destName));
  return `daily-news/${destName}`;
}

const bgmSrc = news.bgm && fs.existsSync(news.bgm)
  ? news.bgm
  : path.join(cfg.root, 'tools', 'bgm', '03 Cyber Synthwave 128BPM (Hype Montage).mp3');
const bgmFile = stageFile(bgmSrc, 'bgm' + path.extname(bgmSrc));
const sfxDir = path.join(cfg.root, 'tools', 'sfx');
const sfx = {
  boom: stageFile(path.join(sfxDir, 'FX boom.wav'), 'fx_boom.wav'),
  whoosh: stageFile(path.join(sfxDir, 'FX whoosh.wav'), 'fx_whoosh.wav'),
  pop: stageFile(path.join(sfxDir, 'FX pop.wav'), 'fx_pop.wav'),
  ding: stageFile(path.join(sfxDir, 'FX ding.wav'), 'fx_ding.wav'),
};
const micAudioFile = stageFile(timeline.micAudioPath, 'mic_full.wav');

const segments = timeline.segments.map((seg, i) => {
  const audioFile = seg.audioPath ? stageFile(seg.audioPath, `vo_${i}.wav`) : undefined;
  const imageFile = seg.image ? stageFile(path.resolve(projectDir, seg.image), `img_${i}${path.extname(seg.image)}`) : undefined;
  return {
    id: seg.id,
    tag: seg.tag,
    accent: seg.accent,
    source: seg.source,
    headline: seg.headline,
    bullets: seg.bullets || [],
    text: seg.text,
    startFrame: seg.startFrame,
    durationFrames: seg.durationFrames,
    audioFile,
    imageFile,
    words: seg.words || [],
  };
});

const props = {
  channelName: news.channelName || 'W1 PLAY',
  dateLabel: news.dateLabel || new Date().toLocaleDateString('vi-VN'),
  badgeText: news.badgeText || 'TIN GAME HÔM NAY',
  ctaText: news.ctaText || 'ĐĂNG KÝ W1 PLAY ĐỂ CẬP NHẬT TIN GAME MỖI NGÀY',
  bgmFile,
  bgmVolume: news.bgmVolume ?? 0.13,
  micAudioFile,
  sfx,
  segments,
};

const propsPath = path.join(projectDir, 'remotion-props.json');
fs.writeFileSync(propsPath, JSON.stringify(props, null, 2), 'utf8');

const slug = news.slug || path.basename(projectDir);
const outDir = path.join(cfg.root, 'output', slug);
fs.mkdirSync(outDir, { recursive: true });
const outMp4 = path.join(outDir, 'final.mp4');
const pendingMp4 = path.join(outDir, 'rendering.partial.mp4');

console.log(`\n[3/3] Rendering DailyNews via Remotion -> ${outMp4}`);
const remotionCli = path.join(cfg.remotion, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
execFileSync(process.execPath, [remotionCli, 'render', 'DailyNews', pendingMp4, `--props=${propsPath}`, '--codec=h264', '--crf=18'], {
  cwd: cfg.remotion,
  stdio: 'inherit',
  env: {
    ...process.env,
    PATH: path.dirname(cfg.ffmpeg) + path.delimiter + process.env.PATH,
  },
});

// Optional [4/4] EffectCraft Meme VFX + SFX post-process (enabled by default in studio.config.json)
const memeEnabled = !skipMeme
  && news.memeVfx !== false
  && (!cfg.postProcess || !cfg.postProcess.effectcraft || cfg.postProcess.effectcraft.dailyNews !== false);

let publishSrc = pendingMp4;
if (memeEnabled) {
  const memePendingMp4 = path.join(outDir, 'rendering.meme.partial.mp4');
  console.log(`\n[4/4] Applying EffectCraft Meme VFX + SFX pass...`);
  try {
    const res = applyEffectCraftMemePass({
      inputMp4: pendingMp4,
      outputMp4: memePendingMp4,
      projectDir,
      cfg,
      news,
    });
    if (res && res.applied && fs.existsSync(memePendingMp4)) {
      publishSrc = memePendingMp4;
      try { fs.unlinkSync(pendingMp4); } catch {}
    }
  } catch (err) {
    console.warn(`[EffectCraft] Meme VFX pass failed (${err.message}); falling back to base Remotion video.`);
    try { fs.unlinkSync(memePendingMp4); } catch {}
  }
}

// Copy SRT + write upload.txt
fs.renameSync(publishSrc, outMp4);
const srtSrc = path.join(projectDir, 'captions.srt');
if (fs.existsSync(srtSrc)) fs.copyFileSync(srtSrc, path.join(outDir, 'captions.srt'));

const uploadText = [
  `TITLE:`,
  news.youtubeTitle || `${news.badgeText || 'Tin Game'} ${news.dateLabel} | W1 Play`,
  ``,
  `DESCRIPTION:`,
  news.youtubeDescription || segments.map((s, i) => `${i + 1}. [${s.tag}] ${s.headline}`).join('\n'),
  ``,
  `HASHTAGS:`,
  news.hashtags || '#shorts #tingame #valorant #lmht #tft #w1play',
].join('\n');
fs.writeFileSync(path.join(outDir, 'upload.txt'), uploadText, 'utf8');

console.log(`\nDONE! Video saved to: ${outMp4}`);
console.log(`Upload metadata: ${path.join(outDir, 'upload.txt')}`);
