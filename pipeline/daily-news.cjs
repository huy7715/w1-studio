// Daily Gaming News Shorts Builder (AI Voice OR Mic Voice + Faster-Whisper + Remotion)
// Usage:
//   node pipeline/daily-news.cjs <project_dir> [--voice ai|mic] [--engine vieneu|omnivoice] [--speaker "w1play_main"] [--audio <path>]
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { timeoutMs, runStage } = require('./worker-process.cjs');
const { assertValidMedia } = require('./media-probe.cjs');

const AUDIO_TIMEOUT_MS = timeoutMs(process.env.W1_AUDIO_TIMEOUT_MS, 30 * 60 * 1000);
const RENDER_TIMEOUT_MS = timeoutMs(process.env.W1_RENDER_TIMEOUT_MS, 30 * 60 * 1000);
const STALE_STAGE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function cleanupStaleStaging(stageRoot, maxAgeMs = STALE_STAGE_MAX_AGE_MS, now = Date.now()) {
  if (!fs.existsSync(stageRoot)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(stageRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(stageRoot, entry.name);
    try {
      const stat = fs.lstatSync(full);
      if (!stat.isDirectory() || now - stat.mtimeMs <= maxAgeMs) continue;
      const owner = path.join(full, '.w1-stage.pid');
      if (!fs.lstatSync(owner).isFile()) continue;
      const pid = Number(fs.readFileSync(owner, 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0) continue;
      try { process.kill(pid, 0); continue; }
      catch (err) { if (err.code !== 'ESRCH') continue; }
      fs.rmSync(full, { recursive: true, force: true });
      removed++;
    } catch {
      // ignore concurrent/in-use entries
    }
  }
  return removed;
}

function createStageContext(stageRoot, jobId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`) {
  if (!/^[a-z0-9_-]+$/i.test(jobId)) throw new Error('Invalid staging ID.');
  const stageDir = path.join(stageRoot, jobId);
  fs.mkdirSync(stageRoot, { recursive: true });
  fs.mkdirSync(stageDir);
  try { fs.writeFileSync(path.join(stageDir, '.w1-stage.pid'), String(process.pid), { flag: 'wx' }); }
  catch (err) { fs.rmdirSync(stageDir); throw err; }
  let closed = false;
  function stageFile(src, destName) {
    if (closed || !/^[a-z0-9_-]+\.[a-z0-9]+$/i.test(destName)) throw new Error('Invalid staging destination.');
    if (!src || !fs.existsSync(src)) return undefined;
    fs.copyFileSync(src, path.join(stageDir, destName));
    return `daily-news/${jobId}/${destName}`;
  }
  function cleanup() {
    if (closed) return;
    fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 3 });
    closed = true;
  }
  return { jobId, stageDir, stageFile, cleanup };
}

function argVal(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main() {
  const { withNamedLock } = require('./project-edit.cjs');
  const { cfg } = require('./lib.cjs');
  if (!process.argv[2] || !fs.existsSync(path.join(process.argv[2], 'news.json'))) {
    throw new Error('Usage: node pipeline/daily-news.cjs <project_dir_with_news_json> [--voice ai|mic] [--audio path]');
  }
  const projectDir = fs.realpathSync.native(process.argv[2]);
  return withNamedLock('w1-daily-news-', projectDir, () => {
    const news = JSON.parse(fs.readFileSync(path.join(projectDir, 'news.json'), 'utf8'));
    const slug = news.slug || path.basename(projectDir);
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) throw new Error('Invalid Daily News output slug.');
    const outDir = path.join(cfg.output, slug);
    fs.mkdirSync(outDir, { recursive: true });
    return withNamedLock('w1-daily-output-', fs.realpathSync.native(outDir), () => render(cfg, projectDir, news, outDir));
  });
}

async function render(cfg, projectDir, news, outDir) {
  const voiceMode = argVal('--voice', 'ai');
  const engine = argVal('--engine', 'omnivoice');
  const speaker = argVal('--speaker', 'w1play_main');
  const model = argVal('--model', 'eleven_flash_v2_5');
  const speed = argVal('--speed', '1.0');
  const audioPath = argVal('--audio', '');
  const skipAudio = process.argv.includes('--skip-audio');
  const skipMeme = process.argv.includes('--no-meme');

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
    await runStage(cfg.python, pyArgs, AUDIO_TIMEOUT_MS);
  } else {
    console.log('\n[1/3] Reusing existing timeline.json (--skip-audio)');
  }

  const timeline = JSON.parse(fs.readFileSync(path.join(projectDir, 'timeline.json'), 'utf8'));

  const stageRoot = path.join(cfg.remotion, 'public', 'daily-news');
  cleanupStaleStaging(stageRoot);
  const stage = createStageContext(stageRoot);
  console.log(`\n[2/3] Staging media into Remotion public/daily-news/${stage.jobId}...`);

  const files = {
    outMp4: path.join(outDir, 'final.mp4'),
    pendingMp4: path.join(outDir, `rendering.${stage.jobId}.partial.mp4`),
    memePendingMp4: path.join(outDir, `rendering.${stage.jobId}.meme.partial.mp4`),
  };
  const { outMp4, pendingMp4, memePendingMp4 } = files;

  try {
    const bgmSrc = news.bgm && fs.existsSync(news.bgm)
      ? news.bgm
      : path.join(cfg.root, 'tools', 'bgm', '03 Cyber Synthwave 128BPM (Hype Montage).mp3');
    const bgmFile = stage.stageFile(bgmSrc, 'bgm' + path.extname(bgmSrc));
    const sfxDir = path.join(cfg.root, 'tools', 'sfx');
    const sfx = {
      boom: stage.stageFile(path.join(sfxDir, 'FX boom.wav'), 'fx_boom.wav'),
      whoosh: stage.stageFile(path.join(sfxDir, 'FX whoosh.wav'), 'fx_whoosh.wav'),
      pop: stage.stageFile(path.join(sfxDir, 'FX pop.wav'), 'fx_pop.wav'),
      ding: stage.stageFile(path.join(sfxDir, 'FX ding.wav'), 'fx_ding.wav'),
    };
    const micAudioFile = stage.stageFile(timeline.micAudioPath, 'mic_full.wav');

    // Stage optional custom assets map (e.g., champion portraits & item icons for motion graphics)
    const stagedAssets = {};
    if (news.assets && typeof news.assets === 'object') {
      for (const [assetKey, relPath] of Object.entries(news.assets)) {
        if (!relPath || !/^[a-z0-9_-]+$/i.test(assetKey)) continue;
        const absPath = path.resolve(projectDir, relPath);
        const staged = stage.stageFile(absPath, `asset_${assetKey}${path.extname(absPath)}`);
        if (staged) stagedAssets[assetKey] = staged;
      }
    }

    const newsSegById = new Map((news.segments || []).map((s) => [s.id, s]));

    const segments = timeline.segments.map((seg, i) => {
      const audioFile = seg.audioPath ? stage.stageFile(seg.audioPath, `vo_${i}.wav`) : undefined;
      const imageFile = seg.image ? stage.stageFile(path.resolve(projectDir, seg.image), `img_${i}${path.extname(seg.image)}`) : undefined;
      const rawSeg = newsSegById.get(seg.id) || (news.segments || [])[i] || {};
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
        motion: rawSeg.motion,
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
      assets: Object.keys(stagedAssets).length ? stagedAssets : undefined,
      segments,
    };

    const propsPath = path.join(projectDir, 'remotion-props.json');
    fs.writeFileSync(propsPath, JSON.stringify(props, null, 2), 'utf8');

    console.log(`\n[3/3] Rendering DailyNews via Remotion (GPU: angle + hardware-acceleration) -> ${outMp4}`);
    const remotionCli = path.join(cfg.remotion, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    await runStage(process.execPath, [
      remotionCli,
      'render',
      'DailyNews',
      pendingMp4,
      `--props=${propsPath}`,
      '--codec=h264',
      '--crf=18',
      '--gl=angle',
      '--hardware-acceleration=if-possible',
    ], RENDER_TIMEOUT_MS, {
      cwd: cfg.remotion,
      env: {
        ...process.env,
        PATH: path.dirname(cfg.ffmpeg) + path.delimiter + process.env.PATH,
      },
    });
    publish(cfg, projectDir, news, files, segments, skipMeme);
  } finally {
    for (const file of [pendingMp4, memePendingMp4]) {
      try { fs.rmSync(file, { force: true }); } catch (err) { console.warn(err.message); }
    }
    try { stage.cleanup(); } catch (err) { console.warn(err.message); }
  }
}

function publish(cfg, projectDir, news, { outMp4, pendingMp4, memePendingMp4 }, segments, skipMeme) {
  const outDir = path.dirname(outMp4);
  let publishSrc = pendingMp4;
  // Optional [4/4] EffectCraft Meme VFX + SFX post-process (enabled by default in studio.config.json)
  const memeEnabled = !skipMeme
    && news.memeVfx !== false
    && (!cfg.postProcess || !cfg.postProcess.effectcraft || cfg.postProcess.effectcraft.dailyNews !== false);

  if (memeEnabled) {
    console.log(`\n[4/4] Applying EffectCraft Meme VFX + SFX pass...`);
    try {
      const { applyEffectCraftMemePass } = require('./postprocess-effectcraft.cjs');
      const res = applyEffectCraftMemePass({
        inputMp4: pendingMp4,
        outputMp4: memePendingMp4,
        projectDir,
        cfg,
        news,
      });
      if (res && res.applied && fs.existsSync(memePendingMp4)) {
        assertValidMedia(memePendingMp4);
        publishSrc = memePendingMp4;
      }
    } catch (err) {
      console.warn(`[EffectCraft] Meme VFX pass failed (${err.message}); falling back to base Remotion video.`);
    }
  }

  // Verify rendered MP4 stream integrity before publishing
  if (publishSrc === pendingMp4) assertValidMedia(pendingMp4);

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
}

if (require.main === module) {
  main().catch(err => { console.error(err.message); process.exitCode = 1; });
}

module.exports = { createStageContext, cleanupStaleStaging, AUDIO_TIMEOUT_MS, RENDER_TIMEOUT_MS };
