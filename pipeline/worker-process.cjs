const path = require('node:path');
const childProcess = require('node:child_process');

const TASKKILL = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe') : null;
const killArgs = (pid) => ['/pid', String(pid), '/T', '/F'];
const running = child => Number.isInteger(child?.pid) && child.pid > 0 && child.exitCode === null && child.signalCode === null;

function timeoutMs(value, fallback) {
  const ms = Number(value);
  return Number.isInteger(ms) && ms > 0 && ms <= 0x7fffffff ? ms : fallback;
}

async function killTree(child) {
  // An exited worker's pipes may still be draining. Never target a recycled PID.
  if (!running(child)) return;
  if (TASKKILL) {
    return new Promise((resolve, reject) => {
      childProcess.execFile(TASKKILL, killArgs(child.pid), { windowsHide: true, timeout: 10000 }, (err, _out, stderr) => {
        if (!err || !running(child)) return resolve();
        reject(new Error(stderr?.trim() || err.message));
      });
    });
  }
  if (!child.kill('SIGKILL') && running(child)) throw new Error('Could not stop the child process.');
}

// Let taskkill see the live parent before Node terminates it. Keep the project
// locked until close, including when a Windows process refuses termination.
function runStage(cmd, args, timeout, options = {}) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(cmd, args, { stdio: 'inherit', windowsHide: true, ...options });
    let failure, stopping;
    const timer = setTimeout(() => {
      if (!running(child)) return;
      failure = new Error(path.basename(cmd) + ' timed out after ' + timeout + 'ms');
      stopping = killTree(child).catch(err => {
        failure.cause = err;
        console.error('Could not stop worker:', err.message);
      });
    }, timeout);
    child.on('error', err => { failure ??= err; });
    child.once('close', async (code, signal) => {
      clearTimeout(timer);
      // The parent can close before taskkill finishes walking its descendants.
      if (stopping) await stopping;
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(path.basename(cmd) + ' exited with ' + (signal || code)));
      else resolve();
    });
  });
}

module.exports = { timeoutMs, TASKKILL, killArgs, running, killTree, runStage };
