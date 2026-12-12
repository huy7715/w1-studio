const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const { cfg } = require('./lib.cjs');

async function extractFiles(jobs, concurrency) {
  const pending = jobs.entries();
  let failure;
  async function worker() {
    for (const [file, args] of pending) {
      if (failure) return;
      const temp = path.join(path.dirname(file), randomUUID() + path.extname(file));
      try {
        await run(cfg.ffmpeg, ['-y', '-loglevel', 'error', ...args, temp], { windowsHide: true });
        if (!fs.statSync(temp).size) throw new Error('Empty FFmpeg output: ' + file);
        fs.renameSync(temp, file);
      } catch (error) {
        failure = error;
        return;
      } finally {
        fs.rmSync(temp, { force: true });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.size) }, worker));
  if (failure) throw failure;
}
module.exports = { extractFiles };
