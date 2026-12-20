const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { cfg } = require('../pipeline/lib.cjs');
const { probeMedia, assertValidMedia } = require('../pipeline/media-probe.cjs');

test('real H.264/AAC and video-only MP4 outputs satisfy the intended audio policy', t => {
  const options = { windowsHide: true, timeout: 30000, encoding: 'utf8' };
  for (const key of ['ffmpeg', 'ffprobe']) {
    if (!cfg[key]) return t.skip(key + ' is not configured');
    try { execFileSync(cfg[key], ['-version'], options); }
    catch (err) {
      if (err.code === 'ENOENT') return t.skip(key + ' is missing');
      throw err;
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-media-'));
  try {
    checkMedia(dir, options);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

function checkMedia(dir, options) {
  const sound = path.join(dir, 'with sound.mp4');
  const silent = path.join(dir, 'silent.mp4');
  const ffmpeg = (...args) => execFileSync(cfg.ffmpeg, ['-nostdin', '-v', 'error', ...args], options);
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', sound);
  ffmpeg('-i', sound, '-map', '0:v:0', '-c:v', 'copy', '-an', silent);

  for (const [file, audio] of [[sound, true], [silent, false]]) {
    const info = probeMedia(file);
    assert.equal(info.videoCodec, 'h264');
    assert.equal(info.width, 320);
    assert.equal(info.height, 180);
    assert.equal(info.fps, 30);
    assert.equal(info.audio, audio);
    assert.ok(Math.abs(info.duration - 1) <= 1 / 30, 'duration: ' + info.duration);
    assert.deepEqual(assertValidMedia(file, { requireAudio: audio }), info);
  }
  const codec = execFileSync(cfg.ffprobe, ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', sound], options);
  assert.equal(codec.trim(), 'aac');
  assert.throws(() => assertValidMedia(silent, { requireAudio: true }), /missing audio stream/);

  // Exercise the real CLI flag without creating anything in the configured projects folder.
  const preload = path.join(dir, 'fixture.cjs');
  const lib = JSON.stringify(require.resolve('../pipeline/lib.cjs'));
  fs.writeFileSync(preload, 'require(' + lib + ').cfg.projects = __dirname;');
  const project = path.join(dir, 'clip');
  fs.mkdirSync(project);
  for (const frameSeconds of [null, 0, 1]) {
    const edit = { source: sound, clips: [{ src: 0, start: 0, length: 30 }] };
    if (frameSeconds !== null) edit.cover = { frameSeconds };
    fs.writeFileSync(path.join(project, 'edit.json'), JSON.stringify(edit));
    const result = spawnSync(process.execPath, ['--require', preload, require.resolve('../pipeline/validate.cjs'),
      'clip', '--require-cover', '--json'], options);
    assert.equal(result.status, frameSeconds === 0 ? 0 : 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, frameSeconds === 0);
    if (!report.ok) assert.match(report.errors.join(), /cover frame/i);
  }
}
