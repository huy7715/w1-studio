// Local CI. Run from any directory, without shell glob expansion.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cwd = path.resolve(__dirname, '..');
function entries(dir) {
  return fs.readdirSync(path.join(cwd, dir), { withFileTypes: true });
}

function scripts(dir) {
  const files = [];
  for (const entry of entries(dir)) {
    if (entry.name.toLowerCase() === 'node_modules') continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...scripts(file));
    else if (entry.isFile() && /\.c?js$/i.test(entry.name)) files.push(file);
  }
  return files;
}

function node(...args) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (result.error) console.error(result.error.message);
  if (result.signal) console.error('Node terminated by', result.signal);
  return !result.error && result.status === 0;
}

const files = ['pipeline', 'studio', 'test'].flatMap(scripts).sort();
const tests = entries('test').filter(e => e.isFile() && e.name.endsWith('.test.cjs'))
  .map(e => path.join('test', e.name)).sort();
const failed = files.filter(file => !node('--check', file));
if (!tests.length) console.error('No test/*.test.cjs files found.');
const gates = {
  Syntax: failed.length === 0 && files.length > 0,
  Preflight: node('pipeline/preflight.cjs'),
  Tests: tests.length > 0 && node('--test', ...tests),
};
const ok = Object.values(gates).every(Boolean);
console.log('\nW1 Quality Gate ' + (ok ? 'PASS' : 'FAIL'));
Object.entries(gates).forEach(([name, pass], index) => {
  console.log(`  Gate ${index + 1}  ${name.padEnd(10)} ${pass ? 'PASS' : 'FAIL'}`);
});
console.log((files.length - failed.length) + '/' + files.length + ' scripts checked, ' + tests.length + ' test files');
if (!ok) process.exitCode = 1;
