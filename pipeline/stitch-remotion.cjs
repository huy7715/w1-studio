const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { cfg } = require('./lib.cjs');
const { probeMedia } = require('./media-probe.cjs');

function ffmpeg(args) {
  execFileSync(cfg.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit', windowsHide: true });
}

function concatLine(file, seconds) {
  return "file '" + file.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'\nduration " + seconds.toFixed(6);
}

function stitch(segments, { build, output, fps, loudness }) {
  const checked = segments.map(({ segFile, clip }) => {
    const media = probeMedia(segFile);
    const seconds = clip.length / fps;
    if (!media.video || !(media.duration > 0) || Math.abs(media.duration - seconds) > Math.max(2 / fps, 0.12)) {
      throw new Error('A rendered segment has no video or the wrong duration: ' + path.basename(segFile));
    }
    return { file: segFile, seconds, audio: media.audio };
  });
  const hasAudio = checked.some((segment) => segment.audio);
  const total = checked.reduce((sum, segment) => sum + segment.seconds, 0);
  const work = fs.mkdtempSync(path.join(build, 'stitch-'));
  const temp = path.join(path.dirname(output), '.' + path.parse(output).name + '.' + randomUUID() + '.tmp.mp4');
  try {
    const manifest = checked.map(({ file, seconds, audio }, i) => {
      if (!hasAudio) return concatLine(file, seconds);
      // PCM has no encoder priming between clips. Encode once after stitching.
      const staged = path.join(work, 'segment-' + i + '.mov');
      const source = audio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
      ffmpeg(['-i', file, ...source, '-map', '0:v:0', '-map', audio ? '0:a:0' : '1:a:0',
        '-c:v', 'copy', '-af', 'aresample=48000:async=1:first_pts=0,apad',
        '-t', seconds.toFixed(6), '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', staged]);
      return concatLine(staged, seconds);
    }).join('\n') + '\n';
    const concatFile = path.join(work, 'concat.txt');
    fs.writeFileSync(concatFile, manifest);
    const outputArgs = ['-f', 'concat', '-safe', '0', '-i', concatFile, '-map', '0:v:0', '-c:v', 'copy'];
    if (hasAudio) {
      const filters = loudness == null ? [] : ['loudnorm=I=' + loudness + ':TP=-1.5:LRA=11'];
      // Keep the audio within the timeline even when normalization adds a tail.
      filters.push('aresample=48000', 'apad', 'atrim=duration=' + total.toFixed(6));
      outputArgs.push('-map', '0:a:0', '-af', filters.join(','), '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k');
    } else outputArgs.push('-an');
    ffmpeg([...outputArgs, '-movflags', '+faststart', temp]);
    const result = probeMedia(temp);
    if (!result.video || !(result.duration > 0) || Math.abs(result.duration - total) > Math.max(2 / fps, 0.12) || (hasAudio && !result.audio)) {
      throw new Error('Export did not pass the video, duration and audio checks.');
    }
    fs.renameSync(temp, output);
    fs.rmSync(path.join(build, 'stitched.mp4'), { force: true });
  } finally {
    fs.rmSync(temp, { force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { ffmpeg, stitch };
