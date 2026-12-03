const { execFileSync } = require('node:child_process');
const { cfg } = require('./lib.cjs');

function probeMedia(file) {
  const json = execFileSync(cfg.ffprobe, [
    '-v', 'error', '-show_entries', 'stream=codec_type,width,height,duration:format=duration',
    '-of', 'json', file,
  ], { encoding: 'utf8', windowsHide: true });
  const media = JSON.parse(json);
  const video = (media.streams || []).find((stream) => stream.codec_type === 'video');
  const audio = (media.streams || []).some((stream) => stream.codec_type === 'audio');
  const videoDuration = Number(video?.duration);
  const duration = Number.isFinite(videoDuration) ? videoDuration : Number(media.format?.duration);
  return { video, audio, duration };
}

module.exports = { probeMedia };
