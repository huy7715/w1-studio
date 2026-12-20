const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function parseFrameRate(rate) {
  if (typeof rate === 'number') return Number.isFinite(rate) && rate > 0 ? rate : 0;
  if (typeof rate !== 'string' || !rate.trim()) return 0;
  const parts = rate.trim().split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (num > 0 && den > 0 && Number.isFinite(num / den)) return num / den;
    return 0;
  }
  const value = Number(rate);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function probeMedia(file) {
  const { cfg } = require('./lib.cjs');
  const json = execFileSync(cfg.ffprobe, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration:stream_disposition=attached_pic:format=duration',
    '-of', 'json', file,
  ], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  const media = JSON.parse(json);
  const video = (media.streams || []).find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audio = (media.streams || []).some((stream) => stream.codec_type === 'audio');
  const videoDuration = Number(video?.duration);
  const duration = Number.isFinite(videoDuration) ? videoDuration : Number(media.format?.duration);
  const fps = parseFrameRate(video?.avg_frame_rate) || parseFrameRate(video?.r_frame_rate);
  const width = Number(video?.width) || 0;
  const height = Number(video?.height) || 0;
  const videoCodec = video?.codec_name || '';
  return { video, audio, duration, fps, width, height, videoCodec };
}

function validateMediaInfo(info, file, opts = {}) {
  const { requireAudio = true, minDuration = 0.1 } = opts;
  const problems = [];
  if (!info?.video) problems.push('missing video stream');
  if (![info?.width, info?.height].every(n => Number.isSafeInteger(n) && n > 0)) {
    problems.push(`invalid dimensions (${info?.width || 0}x${info?.height || 0})`);
  }
  if (!Number.isFinite(info?.fps) || info.fps <= 0) problems.push('invalid fps (' + (info?.fps || 0) + ')');
  if (!Number.isFinite(info?.duration) || info.duration < minDuration) {
    problems.push(`invalid duration (${info?.duration})`);
  }
  if (requireAudio && !info?.audio) problems.push('missing audio stream');
  if (problems.length) {
    throw new Error(`Media output failed validation (${file}): ${problems.join(', ')}`);
  }
  return info;
}

function assertValidMedia(file, opts = {}) {
  if (!file || !fs.existsSync(file)) {
    throw new Error(`Media output does not exist: ${file}`);
  }
  const size = fs.statSync(file).size;
  if (!size) {
    throw new Error(`Media output is empty (0 bytes): ${file}`);
  }
  const info = probeMedia(file);
  return validateMediaInfo(info, file, opts);
}

module.exports = { probeMedia, parseFrameRate, validateMediaInfo, assertValidMedia };
