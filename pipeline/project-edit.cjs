const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const revisionOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readEdit(file) {
  const bytes = fs.readFileSync(file);
  return { bytes, edit: JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')), revision: revisionOf(bytes) };
}

function saveSnapshot(build, bytes, tag) {
  const dir = path.join(build, 'snapshots');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (;;) {
    const file = path.join(dir, 'edit_' + stamp + '_' + randomUUID() + '_' + tag + '.json');
    let fd;
    try {
      fd = fs.openSync(file, 'wx');
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
    try {
      fs.writeFileSync(fd, bytes);
    } catch (err) {
      fs.closeSync(fd);
      fs.rmSync(file, { force: true });
      throw err;
    }
    fs.closeSync(fd);
    return file;
  }
}

function writeEdit(file, edit) {
  const bytes = Buffer.from(JSON.stringify(edit, null, 2) + '\n');
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx');
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return revisionOf(bytes);
}

// A Windows named pipe has a single listening owner and is released by the OS on exit.
async function withNamedLock(prefix, identity, work, busyMessage = 'Another process is updating this resource. Try again.') {
  const net = require('node:net');
  const key = revisionOf(Buffer.from(process.platform === 'win32' ? identity.toLowerCase() : identity));
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + prefix + key :
    path.join(require('node:os').tmpdir(), prefix + key.slice(0, 32) + '.sock');
  const lock = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once('error', (err) => reject(err.code === 'EADDRINUSE' || err.code === 'EACCES'
      ? Object.assign(new Error(busyMessage), { status: 409 }) : err));
    lock.listen(endpoint, resolve);
  });
  try { return await work(); }
  finally { await new Promise((resolve) => lock.close(resolve)); }
}

async function withEditLock(file, work) {
  const identity = fs.realpathSync.native(path.dirname(file));
  return withNamedLock('w1-edit-', identity, work, 'Another process is updating this project. Try again.');
}

function commitEdit(file, build, current, edit, tag) {
  saveSnapshot(build, current.bytes, tag);
  return writeEdit(file, edit);
}

module.exports = { readEdit, saveSnapshot, writeEdit, commitEdit, withEditLock, withNamedLock };

if (require.main === module) {
  (async () => {
    const [file, expected] = process.argv.slice(2);
    const edit = JSON.parse(fs.readFileSync(0, 'utf8'));
    await withEditLock(file, () => {
      const current = readEdit(file);
      if (current.revision !== expected) throw new Error('Project changed during trim. Open the latest edit and try again.');
      commitEdit(file, path.join(path.dirname(file), 'build'), current, edit, process.argv[4] === 'takes' ? 'before-takes' : 'before-trim-silence');
    });
  })().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
