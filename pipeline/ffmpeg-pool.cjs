const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);

const { timeoutMs } = require('./worker-process.cjs');
const DEFAULT_FFMPEG_TIMEOUT_MS = timeoutMs(process.env.W1_FFMPEG_TIMEOUT_MS, 5 * 60 * 1000);

async function extractFiles(jobs, concurrency, opts = {}) {
  const { cfg } = require('./lib.cjs');
  const timeout = timeoutMs(opts.timeoutMs, DEFAULT_FFMPEG_TIMEOUT_MS);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Expected positive FFmpeg concurrency.');
  const pending = jobs.entries();
  let failure;
  async function worker() {
    for (const [file, args] of pending) {
      if (failure) return;
      const temp = path.join(path.dirname(file), randomUUID() + path.extname(file));
      try {
        await run(cfg.ffmpeg, ['-y', '-loglevel', 'error', ...args, temp], { windowsHide: true, timeout, killSignal: 'SIGKILL' });
        if (!fs.statSync(temp).size) throw new Error('Empty FFmpeg output: ' + file);
        fs.renameSync(temp, file);
      } catch (error) {
        failure ??= error;
        return;
      } finally {
        try { fs.rmSync(temp, { force: true }); } catch (err) { failure ??= err; }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.size) }, worker));
  if (failure) throw failure;
}
module.exports = { extractFiles, DEFAULT_FFMPEG_TIMEOUT_MS };
