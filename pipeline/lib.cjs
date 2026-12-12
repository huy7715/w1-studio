// Shared helpers: paths, project loading, FilmCraft/PhotoCraft runners.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { readEdit } = require('./project-edit.cjs');

const DEFAULT_STAGE_TIMEOUT_MS = Number(process.env.W1_STAGE_TIMEOUT_MS || 30 * 60 * 1000);

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {}
}

function runSyncWithTimeout(cmd, args, opts = {}) {
  const timeout = opts.timeout ?? DEFAULT_STAGE_TIMEOUT_MS;
  const res = spawnSync(cmd, args, { windowsHide: true, ...opts, timeout });
  if (res.error) {
    if (res.error.code === 'ETIMEDOUT') {
      killTree(res.pid);
      throw new Error(`${path.basename(cmd)} timed out after ${Math.round(timeout / 1000)}s`);
    }
    throw res.error;
  }
  if (res.status !== 0) {
    const detail = typeof res.stderr === 'string' && res.stderr.trim() ? '\n' + res.stderr.trim() : '';
    throw new Error(`${path.basename(cmd)} exited with code ${res.status}${detail}`);
  }
  return res.stdout;
}

const studio = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'studio.config.json'), 'utf8'));
const cfg = {
  ...studio,
  input: path.join(studio.root, 'input'),
  output: path.join(studio.root, 'output'),
  projects: path.join(studio.root, 'projects'),
  templates: path.join(__dirname, '..', 'templates'),
  pipeline: __dirname,
};

function slug(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60) || 'video';
}

function projectPaths(name) {
  const dir = path.join(cfg.projects, name);
  return {
    name, dir,
    editPath: path.join(dir, 'edit.json'),
    media: path.join(dir, 'media'),
    build: path.join(dir, 'build'),
    review: path.join(dir, 'review'),
    reviewProject: path.join(dir, 'build', 'review.fcproj'),
    stage: path.join(dir, 'build', 'stage.fcproj'),
    fcproj: path.join(dir, name + '.fcproj'),
    coverPcraft: path.join(dir, 'cover.pcraft'),
    coverJpg: path.join(dir, 'cover.jpg'),
    coverLandscapePcraft: path.join(dir, 'cover-landscape.pcraft'),
    coverLandscapeJpg: path.join(dir, 'cover-landscape.jpg'),
  };
}

function project(name) {
  if (!name) throw new Error('Project name required. Run: .\\yt.ps1 status');
  const p = projectPaths(name);
  if (!fs.existsSync(p.editPath)) throw new Error('No project "' + name + '" (missing ' + p.editPath + ')');
  const { edit, bytes } = readEdit(p.editPath);
  p.edit = edit;
  p.editBytes = bytes;
  for (const d of [p.media, p.build, p.review]) fs.mkdirSync(d, { recursive: true });
  return p;
}

// Run FilmCraft CLI with raw args; returns stdout.
function fc(args, opts = {}) {
  return runSyncWithTimeout(cfg.filmcraft, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

// Run a FilmCraft command batch (.jsonl); throws if any command fails.
function filmcraft(name, commands, { dir, read, save }) {
  const file = path.join(dir, name + '.jsonl');
  fs.writeFileSync(file, commands.map((c) => JSON.stringify(c)).join('\n') + '\n');
  const args = ['--compact'];
  if (read) args.push('--project', read);
  if (save) args.push('--save-as', save);
  const reply = fc([...args, 'run', file]);
  const result = reply.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  if (result.length !== commands.length || result.some((l) => !l.ok)) throw new Error(name + ' failed:\n' + reply);
  console.log('  ' + name + ': ' + result.length + ' commands');
  return result.map((l) => l.result);
}

function probe(file) {
  const info = JSON.parse(fc(['probe', file]));
  const fr = info.video?.frame_rate;
  const fps = fr ? fr.num / fr.den : 30;
  const seconds = info.duration / 254016000000;
  return { width: info.video?.width, height: info.video?.height, fps, seconds, frames: Math.round(seconds * fps), raw: info };
}

// Render one Program frame of a project to PNG.
function renderFrame(fcproj, seconds, out, scale = 1) {
  const args = ['--project', fcproj, 'render', '--seconds', String(seconds), '--out', out];
  if (scale !== 1) args.push('--scale', String(scale));
  fc(args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return out;
}

// Duration of a PCM WAV file in seconds (reads the RIFF header).
function wavSeconds(file) {
  const b = fs.readFileSync(file);
  let pos = 12, byteRate = 0;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(pos + 16);
    if (id === 'data') return size / byteRate;
    pos += 8 + size + (size & 1);
  }
  throw new Error('Bad WAV: ' + file);
}

function python(script, args, opts = {}) {
  return runSyncWithTimeout(cfg.python, [path.join(cfg.pipeline, script), ...args],
    { stdio: 'inherit', env: { ...process.env, HF_HOME: cfg.hfCache, PYTHONIOENCODING: 'utf-8' }, ...opts });
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

module.exports = { cfg, slug, project, projectPaths, fc, filmcraft, probe, renderFrame, wavSeconds, python, arg };
