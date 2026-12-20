const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cfg } = require('../pipeline/lib.cjs');
const { pinned, checkedInput, checkedProject, cachePath, withSourceLock } = require('../pipeline/storage-paths.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-paths-'));
const root = path.join(tmp, 'data');
const input = path.join(root, 'input');
const original = { ...cfg };
test.after(() => {
  Object.assign(cfg, original);
  fs.rmSync(tmp, { recursive: true, force: true });
});
Object.assign(cfg, { root, input, projects: path.join(root, 'projects'), remotion: path.join(root, 'remotion') });
fs.mkdirSync(input, { recursive: true });

test('pinned accepts missing children but rejects traversal and sibling prefixes', () => {
  const file = path.join(input, 'new', 'clip.mp4');
  assert.equal(pinned(file), file);
  for (const target of [tmp, root + '-other', path.join(input, '..', '..', 'escape.mp4')]) {
    assert.throws(() => pinned(target), { status: 403 });
  }
});

test('pinned rejects redirected ancestors even when the child is missing', () => {
  const link = path.join(root, 'redirect');
  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => pinned(path.join(link, 'new.mp4')), { status: 403 });
});

test('download filenames reject traversal, device names and templates', () => {
  assert.doesNotThrow(() => checkedInput('My clip 01.mp4'));
  for (const file of ['../a', '..\\b', 'CON.mp4', 'lpt1', 'x:', 'x.', 'x ', '%(title)s', 'a*']) {
    assert.throws(() => checkedInput(file), { status: 403 });
  }
});

test('project and cache paths require a valid project slug', () => {
  assert.equal(checkedProject('W1-clip').dir, path.join(cfg.projects, 'W1-clip'));
  assert.equal(cachePath('W1-clip'), path.join(cfg.remotion, 'public', 'projects', 'W1-clip'));
  for (const name of [undefined, null, '', '..', '../other', 'x\\y', 'nul', 'COM1', 'a'.repeat(82)]) {
    assert.throws(() => checkedProject(name), { status: 403 });
    assert.throws(() => cachePath(name), { status: 403 });
  }
});

test('source lock blocks aliases, allows unrelated work and releases after errors', async () => {
  const source = path.join(input, 'clip.mp4');
  fs.writeFileSync(source, 'fixture');
  const alias = input + path.sep + '.' + path.sep + 'clip.mp4';
  await withSourceLock(source, async () => {
    await assert.rejects(withSourceLock(alias, () => assert.fail('lock bypassed')), { status: 409 });
    assert.equal(await withSourceLock(source + '.other', () => 1), 1);
  });
  await assert.rejects(withSourceLock(source, () => { throw new Error('work failed'); }), /work failed/);
  assert.equal(await withSourceLock(source, () => 2), 2);
});
