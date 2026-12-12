// W1 Studio — local web UI for the Shorts pipeline, using Node built-ins only.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const { cfg, slug, projectPaths } = require('../pipeline/lib.cjs');
const { validate } = require('../pipeline/validate.cjs');
const { youtubeStatus, uploadOptions } = require('../pipeline/youtube-upload.cjs');
const { readEdit, withEditLock, commitEdit } = require('../pipeline/project-edit.cjs');

const { pinned, cachePath, sourceReferences, withSourceLock } = require('../pipeline/storage-paths.cjs');

const PORT = Number(process.env.STUDIO_PORT || 4747);
const PUBLIC = path.join(__dirname, 'public');
const ROOT = path.resolve(cfg.root);
const PIPE = cfg.pipeline;
const BGM_DIR = path.join(ROOT, 'tools', 'bgm');
const SFX_DIR = path.join(ROOT, 'tools', 'sfx');
const SECRETS_FILE = path.join(ROOT, 'tools', 'studio-secrets.json');
const REPO_ENV_FILE = path.join(__dirname, '..', '.env');
const DEFAULT_GEMINI_MODEL = 'gemini-3.7-flash';
const ALLOWED_GEMINI_MODELS = new Set(['gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']);

function readEnvGeminiKey() {
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) return process.env.GEMINI_API_KEY.trim();
  try {
    const raw = fs.readFileSync(REPO_ENV_FILE, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith('GEMINI_API_KEY=')) {
        const val = t.slice('GEMINI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
        if (val) return val;
      }
    }
  } catch {}
  return '';
}

function readSecrets() {
  let fileData = {};
  try { fileData = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8')); } catch {}
  const fileKey = typeof fileData.geminiApiKey === 'string' ? fileData.geminiApiKey.trim() : '';
  const envKey = readEnvGeminiKey();
  const geminiApiKey = fileKey || envKey;
  const geminiModel = ALLOWED_GEMINI_MODELS.has(fileData.geminiModel) ? fileData.geminiModel : DEFAULT_GEMINI_MODEL;
  return { geminiApiKey, geminiModel, source: fileKey ? 'settings' : (envKey ? 'env' : 'none') };
}

function maskKey(k) {
  if (!k) return '';
  if (k.length <= 10) return '••••••';
  return k.slice(0, 6) + '…' + k.slice(-4);
}

function writeSecrets({ geminiApiKey, geminiModel }) {
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8')); } catch {}
  if (geminiApiKey !== undefined) {
    if (typeof geminiApiKey !== 'string' || /[\r\n]/.test(geminiApiKey)) throw new HttpError(400, 'Invalid API key format.');
    const trimmed = geminiApiKey.trim();
    if (trimmed) cur.geminiApiKey = trimmed;
    else delete cur.geminiApiKey;
  }
  if (geminiModel !== undefined) {
    if (!ALLOWED_GEMINI_MODELS.has(geminiModel)) throw new HttpError(400, 'Unsupported Gemini model.');
    cur.geminiModel = geminiModel;
  }
  fs.mkdirSync(path.dirname(SECRETS_FILE), { recursive: true });
  const tmp = SECRETS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, SECRETS_FILE);
  return readSecrets();
}
const MEDIA_ROOTS = [cfg.input, cfg.projects, cfg.output, BGM_DIR, SFX_DIR];
const BUILTIN_SFX = [
  ['hit', 'Hit (Crisp impact / kill)'],
  ['boom', 'Boom (808 dramatic Vine-style drop)'],
  ['whoosh', 'Whoosh (Fast stereo transition swipe)'],
  ['pop', 'Pop (Clean UI / card / text pop)'],
  ['ding', 'Ding (Crystal bell / headshot / augment)'],
  ['chime', 'Chime (Level-up / milestone)'],
  ['finisher', 'Finisher (Big multi-kill / Nexus)'],
  ['riser', 'Riser (1.1s tension build-up)'],
  ['glitch', 'Glitch (Digital stutter / outplay)'],
  ['coin', 'Coin (Gold bounty / item spike)'],
  ['shutter', 'Shutter (Freeze-frame / chat zoom)'],
  ['horn', 'Horn (Hype victory / clutch stab)'],
  ['bonk', 'Bonk (Funny fail / whiff)'],
  ['rewind', 'Rewind (Tape scrub / flashback)'],
];
const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.webm', '.avi']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.ogg']);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
};
const STATIC = new Map([['/', 'index.html'], ['/index.html', 'index.html'], ['/app.js', 'app.js'], ['/ai-script.js', 'ai-script.js'], ['/storyboard-view.js', 'storyboard-view.js'], ['/cover-editor.js', 'cover-editor.js'], ['/style.css', 'style.css']]);
const MEDIA_EXT = new Set(Object.keys(MIME).filter((ext) => !['.html', '.js', '.css', '.ico'].includes(ext)));
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i;
const HEALTH = { app: 'w1-studio', ok: true };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (res, code, error) => send(res, code, { error });
function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'Send an application/json request.');
  }
  const limit = 20 * 1024 * 1024;
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'This request is too large.');
  const body = await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new HttpError(413, 'This request is too large.'));
      } else chunks.push(chunk);
    });
    req.on('end', () => { if (!tooLarge) resolve(Buffer.concat(chunks, size)); });
    req.on('error', reject);
  });
  let value;
  try { value = JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object.');
  return value;
}

function safeFilename(name) {
  return typeof name === 'string' && !!name && !DEVICE.test(name) &&
    !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name);
}

function safeName(name) {
  if (!safeFilename(name) || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(name)) throw new HttpError(400, 'Invalid project name.');
  return name;
}

function absoluteLocalPath(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new HttpError(403, 'Use a path inside the Studio folders.');
  const root = path.parse(filename).root;
  if (process.platform === 'win32' && !/^[a-z]:[\\/]$/i.test(root)) throw new HttpError(403, 'Use a local drive path.');
  for (const part of filename.slice(root.length).split(process.platform === 'win32' ? /[\\/]/ : /\//)) {
    if (part && part !== '.' && part !== '..' && !safeFilename(part)) throw new HttpError(403, 'This path contains an unsupported filename.');
  }
  return path.resolve(filename);
}

function canonical(filename) {
  try { return fs.realpathSync.native(filename); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // A broken link is not a missing child of a valid directory.
    try { fs.lstatSync(filename); } catch (statError) {
      if (statError.code !== 'ENOENT') throw statError;
      const parent = path.dirname(filename);
      if (parent !== filename) return path.join(canonical(parent), path.basename(filename));
    }
    throw err;
  }
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function folderRoot(folder) {
  const resolved = canonical(path.resolve(folder));
  if (!inside(canonical(ROOT), resolved)) throw new HttpError(403, 'This Studio folder points outside the data folder.');
  return resolved;
}

function authorizedPath(filename, folders = MEDIA_ROOTS) {
  const local = absoluteLocalPath(filename);
  // Check the lexical parent before asking Windows to resolve anything.
  const allowed = folders.filter((folder) => inside(path.resolve(folder), local));
  if (!allowed.length) throw new HttpError(403, 'This path is outside the allowed Studio folders.');
  const resolved = canonical(local);
  if (!allowed.some((folder) => inside(folderRoot(folder), resolved))) {
    throw new HttpError(403, 'This path points outside the allowed Studio folder.');
  }
  return resolved;
}

const WORKER_CWD = path.join(__dirname, '..');

function validateEditPaths(edit, project) {
  const sourceRoots = [cfg.input, project.dir];
  const check = (value, roots) => {
    if (value == null || value === '') return value;
    if (typeof value !== 'string' || (!path.isAbsolute(value) && path.parse(value).root)) {
      throw new HttpError(403, 'Use a path inside the Studio folders.');
    }
    const file = path.isAbsolute(value) ? value : WORKER_CWD + path.sep + value;
    const resolved = authorizedPath(file, roots);
    if (path.relative(resolved, canonical(file))) {
      throw new HttpError(403, 'This path resolves differently through a redirected folder.');
    }
    return resolved.replace(/\\/g, '/');
  };

  edit.source = check(edit.source, sourceRoots);
  if (typeof edit.bgm === 'string') edit.bgm = check(edit.bgm, [...sourceRoots, BGM_DIR]);
  else if (edit.bgm?.file != null) edit.bgm.file = check(edit.bgm.file, [...sourceRoots, BGM_DIR]);
}

function safeProject(name) {
  const p = projectPaths(safeName(name));
  const dir = authorizedPath(p.dir, [cfg.projects]);
  // A link cannot make one project name edit a different project.
  if (path.relative(path.join(folderRoot(cfg.projects), name), dir)) throw new HttpError(403, 'This project folder is redirected.');
  for (const entry of [p.editPath, p.build, p.media, p.review, p.coverJpg, p.coverPcraft, path.join(p.build, 'snapshots')]) {
    if (!inside(dir, authorizedPath(entry, [cfg.projects]))) throw new HttpError(403, 'A project path points outside its folder.');
  }
  const out = authorizedPath(path.join(cfg.output, name), [cfg.output]);
  if (path.relative(path.join(folderRoot(cfg.output), name), out)) throw new HttpError(403, 'This output folder is redirected.');
  return p;
}

function pickInput(name) {
  if (!safeFilename(name) || !VIDEO_EXT.has(path.extname(name).toLowerCase())) {
    throw new HttpError(400, 'Pick a video file directly from the input folder.');
  }
  const file = authorizedPath(path.join(cfg.input, name), [cfg.input]);
  if (path.relative(folderRoot(cfg.input), path.dirname(file)) || !VIDEO_EXT.has(path.extname(file).toLowerCase())) {
    throw new HttpError(403, 'Pick a video file directly from the input folder.');
  }
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new HttpError(404, 'That input video was not found.');
  return file;
}

const mb = (bytes) => +(bytes / 1048576).toFixed(1);
const sizeCache = new Map();
function dirSize(dir) {
  const entry = sizeCache.get(dir);
  if (entry && entry.expires > Date.now()) return entry.bytes;
  const bytes = scanDirSize(dir);
  sizeCache.set(dir, { bytes, expires: Date.now() + 30_000 });
  return bytes;
}
function scanDirSize(dir) {
  let total = 0;
  try {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) total += scanDirSize(file);
      else if (item.isFile()) total += fs.statSync(file).size;
    }
  } catch {}
  return total;
}

function voices() {
  const list = [];
  try {
    const f = path.join(path.dirname(path.dirname(cfg.python)), 'Lib', 'site-packages', 'vieneu', 'assets', 'voices_v3_nano.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const [name, v] of Object.entries(j.presets || {})) list.push({ name, description: v.description || '', kind: 'preset' });
  } catch {}
  try {
    for (const f of fs.readdirSync(path.join(ROOT, 'tools', 'voices'))) if (f.endsWith('.wav')) list.push({ name: f.slice(0, -4), description: 'Your cloned voice', kind: 'custom' });
  } catch {}
  return list;
}

function projectSummary(name) {
  const p = safeProject(name);
  const out = path.join(cfg.output, name);
  let edit, validation;
  try { ({ edit } = readEdit(p.editPath)); validation = validate(edit); } catch {}
  return {
    name,
    title: edit?.youtube?.title || edit?.title || name,
    state: fs.existsSync(path.join(out, name + '.mp4')) ? 'done' : fs.existsSync(path.join(p.review, 'storyboard.jpg')) ? 'storyboard' : 'draft',
    seconds: validation?.totalSec || 0,
    problems: validation?.errors.length ?? 1,
    sizeMb: mb(dirSize(p.dir)),
    updated: fs.statSync(p.editPath).mtimeMs,
  };
}

function projectFiles(p) {
  const out = path.join(cfg.output, p.name);
  const f = (file) => {
    try {
      const real = authorizedPath(file);
      const st = fs.statSync(real);
      return st.isFile() ? { path: real, mtime: st.mtimeMs, sizeMb: mb(st.size) } : null;
    } catch { return null; }
  };
  let youtubeTxt = null;
  try { youtubeTxt = fs.readFileSync(authorizedPath(path.join(out, 'youtube.txt')), 'utf8').replace(/^\ufeff/, ''); } catch {}
  const voFiles = {};
  try {
    for (const item of fs.readdirSync(p.media, { withFileTypes: true })) {
      if (!item.isFile() || !/^VO .+\.wav$/i.test(item.name)) continue;
      const lineName = item.name.slice(3, -4);
      const info = f(path.join(p.media, item.name));
      if (info) voFiles[lineName] = info;
    }
  } catch {}
  return {
    storyboard: f(path.join(p.review, 'storyboard.jpg')),
    cover: f(path.join(out, p.name + ' - cover.jpg')) || f(p.coverJpg),
    video: f(path.join(out, p.name + '.mp4')),
    outputDir: out,
    projectDir: p.dir,
    youtubeTxt,
    voFiles,
  };
}

function aiScriptState(p) {
  let aiDraft = null;
  let aiNotes = '';
  try {
    const file = authorizedPath(path.join(p.review, 'ai-script-latest.json'), [cfg.projects]);
    aiDraft = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  try {
    const file = authorizedPath(path.join(p.review, 'ai-script-notes.txt'), [cfg.projects]);
    aiNotes = fs.readFileSync(file, 'utf8').slice(0, 5000);
  } catch {}
  return { aiDraft, aiNotes };
}

function storyboardMeta(p) {
  try {
    const file = authorizedPath(path.join(p.review, 'storyboard', 'meta.json'), [cfg.projects]);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function snapshots(p) {
  const dir = path.join(p.build, 'snapshots');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.json'))
    .map((f) => ({ file: f.name, mtime: fs.statSync(path.join(dir, f.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime).slice(0, 50);
}

function projectCleanInfo(p) {
  const outDir = path.join(cfg.output, p.name);
  const remotionPub = cachePath(p.name);
  pinned(p.dir);
  pinned(outDir);
  const workingBytes = dirSize(p.dir) + dirSize(remotionPub);
  const outputBytes = fs.existsSync(outDir) ? dirSize(outDir) : 0;
  let source = null;
  let revision = null;
  try {
    const loaded = readEdit(p.editPath);
    revision = loaded.revision;
    const { edit } = loaded;
    if (edit.source) {
      const real = authorizedPath(edit.source, [cfg.input]);
      const st = fs.statSync(real, { throwIfNoEntry: false });
      if (st && st.isFile() && !path.relative(folderRoot(cfg.input), path.dirname(real))) {
        const refs = sourceReferences(p.name, real);
        source = { name: path.basename(real), path: real, sizeMb: mb(st.size), bytes: st.size, ...refs };
      }
    }
  } catch {}
  return {
    name: p.name,
    revision,
    workingMb: mb(workingBytes),
    outputMb: mb(outputBytes),
    hasOutput: outputBytes > 0 || fs.existsSync(outDir),
    source,
  };
}

// One job at a time. The subscription set belongs to the server, not to a job.
let job = null;
let jobSeq = 0;
let shuttingDown = false;
const clients = new Set();
const active = (j) => j && (j.status === 'running' || j.status === 'cancelling');
const nodeStep = (label, script, ...args) => ({ label, cmd: process.execPath, args: [path.join(PIPE, script), ...args] });
const pyStep = (label, script, ...args) => ({ label, cmd: cfg.python, args: [path.join(PIPE, script), ...args] });

function stepsFor(action, name, opts) {
  const dir = name && projectPaths(name).dir;
  switch (action) {
    case 'check': return [nodeStep('Checking for problems', 'validate.cjs', name)];
    case 'highlights': {
      const mode = opts.mode === 'speech' ? 'speech' : (opts.mode === 'ai' ? 'ai' : 'game');
      const args = [dir, '--mode', mode];
      if (mode === 'ai') {
        const secrets = readSecrets();
        if (!secrets.geminiApiKey) {
          throw new HttpError(400, 'Chưa có GEMINI_API_KEY. Bấm nút "⚙ API Key" ở góc trên bên phải để dán key của bạn.');
        }
        const model = ALLOWED_GEMINI_MODELS.has(opts.model) ? opts.model : secrets.geminiModel;
        args.push('--model', model);
        if (typeof opts.prompt === 'string' && opts.prompt.trim()) {
          args.push('--prompt', opts.prompt.trim().slice(0, 500));
        }
      }
      const label = mode === 'ai'
        ? 'Scanning video with Gemini Agentic Vision'
        : (mode === 'speech' ? 'Transcribing & finding speech highlights' : 'Scanning audio for combat & action spikes');
      return [pyStep(label, 'highlights.py', ...args)];
    }
    case 'trim-silence': {
      const args = [dir];
      if (Number.isFinite(Number(opts.threshold))) args.push('--threshold', String(Number(opts.threshold)));
      if (Number.isFinite(Number(opts.minSilence))) args.push('--min-silence', String(Number(opts.minSilence)));
      return [pyStep('Auto-trimming silent pauses', 'trim_silence.py', ...args)];
    }
    case 'storyboard': return [nodeStep('Checking for problems', 'validate.cjs', name), nodeStep('Making storyboard preview', 'storyboard.cjs', name)];
    case 'script': {
      const notes = typeof opts.notes === 'string' ? opts.notes.trim() : '';
      if (notes.length > 5000) throw new HttpError(400, 'Keep skeleton notes under 5,000 characters.');
      return [pyStep('Reviewing cut frames with free OpenRouter vision', 'ai-script.py', dir, '--notes', notes)];
    }
    case 'voice': return [pyStep('Generating voice-over & sound effects', 'sound.py', dir, ...(opts.revoice === true ? ['--revoice'] : []))];
    case 'cover': return [nodeStep('Building cover image', 'build-cover.cjs', name)];
    case 'render': return [
      nodeStep('Checking for problems', 'validate.cjs', name, '--require-cover'),
      pyStep('Generating voice-over & sound effects', 'sound.py', dir, ...(opts.revoice === true ? ['--revoice'] : [])),
      nodeStep('Building cover image', 'build-cover.cjs', name),
      nodeStep('Rendering video (only changed parts)', 'render-remotion.cjs', name, ...(opts.noCache === true ? ['--no-cache'] : [])),
    ];
    case 'new': return [nodeStep('Creating project', 'new-project.cjs', opts.video, name)];
    case 'fetch': {
      const args = ['-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best',
        '--merge-output-format', 'mp4', '--ffmpeg-location', path.dirname(cfg.ffmpeg), '--newline',
        '-o', path.join(cfg.input, opts.name ? safeName(slug(opts.name)) + '.%(ext)s' : '%(title).60s.%(ext)s'), '--', opts.url];
      return [{ label: 'Downloading video (1080p)', cmd: path.join(path.dirname(cfg.python), 'yt-dlp.exe'), args }];
    }
    default: throw new HttpError(400, 'Unknown job action.');
  }
}

function writeEvent(client, data) {
  const { res } = client;
  if (res.destroyed || res.writableEnded) return;
  if (res.writableNeedDrain) { client.missed = true; return; }
  if (!res.write(data) && !client.drainTimer) {
    client.drainTimer = setTimeout(() => res.destroy(), 5000);
  }
}

function eventData(evt) { return 'data: ' + JSON.stringify(evt) + '\n\n'; }
function broadcast(evt) {
  const data = eventData(evt);
  for (const client of clients) writeEvent(client, data);
}

function jobView(j) {
  if (!j) return null;
  return { id: j.id, title: j.title, project: j.project, action: j.action, steps: j.steps.map((s) => s.label), step: j.step,
    status: j.status, progress: j.progress, started: j.started, ended: j.ended, error: j.error, log: j.log.slice(-200) };
}

function state(j) {
  if (j === job) broadcast({ type: 'state', job: jobView(j) });
}

function addLog(j, line) {
  line = line.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().slice(0, 1000);
  if (!line) return;
  j.log.push(line);
  if (j.log.length > 2000) j.log.splice(0, j.log.length - 2000);
  const m = line.match(/(\d{1,3}(?:\.\d)?)%/) || line.match(/Rendered (\d+)\/(\d+)/);
  if (m) j.progress = m[2] ? Math.round((+m[1] / +m[2]) * 100) : Math.min(100, Math.round(+m[1]));
  if (j === job) broadcast({ type: 'log', jobId: j.id, line, progress: j.progress });
}

function collectLines(stream, output) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  stream.on('data', (chunk) => {
    const parts = (pending + decoder.write(chunk)).split(/\r\n|[\r\n]/);
    pending = parts.pop();
    parts.forEach(output);
    if (pending.length >= 1000) {
      output(pending);
      pending = '';
    }
  });
  return () => output(pending + decoder.end());
}

function finish(j, status, error) {
  j.status = status;
  j.error = error;
  j.ended = Date.now();
  sizeCache.clear();
  state(j);
}

function startJob(action, project, opts, preparedSteps) {
  if (shuttingDown || active(job)) throw new HttpError(409, 'Wait for the current task to finish or stop first.');
  const steps = preparedSteps || stepsFor(action, project, opts);
  const titles = { check: 'Check for problems', highlights: 'Find highlight moments', 'trim-silence': 'Auto-trim silences', script: 'AI script suggestions', storyboard: 'Storyboard preview', voice: 'Voice-over', cover: 'Cover image', render: 'Make final video', new: 'Create project', fetch: 'Download from YouTube',
    'youtube-auth': 'Connect YouTube', 'upload-youtube': 'Upload YouTube' };
  const j = { id: ++jobSeq, action, title: action === 'daily-news' ? 'Render Daily News' : titles[action], project, steps, step: -1, status: 'running',
    progress: null, log: [], started: Date.now(), child: null };
  job = j;
  const runNext = () => {
    if (j !== job || j.status !== 'running') return;
    const step = steps[++j.step];
    if (!step) return finish(j, 'done');
    j.progress = null;
    addLog(j, '▶ ' + step.label);
    state(j);
    let child;
    try {
      const secrets = readSecrets();
      const childEnv = { ...process.env, HF_HOME: cfg.hfCache || '', PYTHONIOENCODING: 'utf-8', FORCE_COLOR: '0' };
      if (secrets.geminiApiKey) childEnv.GEMINI_API_KEY = secrets.geminiApiKey;
      if (project && action !== 'new' && action !== 'daily-news') {
        const p = safeProject(project);
        validateEditPaths(readEdit(p.editPath).edit, p);
      }
      child = spawn(step.cmd, step.args, { cwd: WORKER_CWD, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: childEnv });
    } catch (err) {
      addLog(j, '✖ ' + err.message);
      return finish(j, 'failed', step.label + ' could not start.');
    }
    const worker = { child };
    j.child = worker;
    const flushOut = collectLines(child.stdout, (line) => addLog(j, line));
    const flushErr = collectLines(child.stderr, (line) => addLog(j, line));
    child.on('error', (err) => { addLog(j, '✖ ' + err.message); });
    worker.closed = new Promise((resolve) => child.once('close', (code) => {
      flushOut();
      flushErr();
      worker.isClosed = true;
      resolve();
      if (j.status === 'cancelling') return;
      j.child = null;
      if (j !== job || j.status !== 'running') return;
      if (code === 0) runNext();
      else finish(j, 'failed', '"' + step.label + '" failed. See the log for details.');
    }));
  };
  runNext();
  return jobView(j);
}

const TASKKILL = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe') : null;
const killArgs = (pid) => ['/pid', String(pid), '/T', '/F'];

function killWorker(worker) {
  if (!worker?.child.pid || worker.isClosed) return Promise.resolve();
  if (!TASKKILL) {
    if (worker.child.kill('SIGTERM')) return Promise.resolve();
    return Promise.reject(new Error('Could not signal the child process.'));
  }
  return new Promise((resolve, reject) => {
    execFile(TASKKILL, killArgs(worker.child.pid), { windowsHide: true, timeout: 10000 }, (err, _out, stderr) => {
      if (err && !worker.isClosed && worker.child.exitCode === null && worker.child.signalCode === null) {
        reject(new Error(stderr.trim() || err.message));
      } else resolve();
    });
  });
}

function waitClosed(worker) {
  if (!worker || worker.isClosed) return Promise.resolve();
  let timer;
  return Promise.race([
    worker.closed,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The process is still closing.')), 10000); }),
  ]).finally(() => clearTimeout(timer));
}

function cancelJob(j) {
  if (j.cancel) return j.cancel;
  if (j.status !== 'running') return Promise.resolve();
  const worker = j.child;
  j.status = 'cancelling';
  state(j);
  j.cancel = (async () => {
    try {
      await killWorker(worker);
      await waitClosed(worker);
      j.child = null;
      addLog(j, '■ Task stopped.');
      finish(j, 'cancelled');
    } catch (err) {
      addLog(j, '✖ Could not stop the task: ' + err.message);
      if (worker?.isClosed) {
        j.child = null;
        finish(j, 'failed', 'The task stopped with a cancellation error. See the log.');
      } else {
        // Remain locked. A second Stop retries without allowing later steps to run.
        state(j);
        worker?.closed.then(() => {
          if (j.status === 'cancelling' && !j.cancel) {
            j.child = null;
            finish(j, 'cancelled');
          }
        });
      }
      throw new HttpError(503, 'The task is still stopping. Try Stop again or check the log.');
    } finally {
      j.cancel = null;
    }
  })();
  return j.cancel;
}

// A cancellation retry can only target the same job and worker.
function requestCancel(j) {
  if (j.status === 'cancelling' && !j.cancel) j.status = 'running';
  return cancelJob(j);
}

function stopWorkerOnExit() {
  const worker = active(job) ? job.child : null;
  if (!worker?.child.pid || worker.isClosed) return;
  try {
    if (TASKKILL) execFileSync(TASKKILL, killArgs(worker.child.pid), { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    else worker.child.kill('SIGKILL');
  } catch (err) { console.error('Unable to stop the active task during exit:', err.message); }
}

function parseRange(header, size) {
  const m = typeof header === 'string' && /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const length = BigInt(size);
  if (m[1]) {
    const first = BigInt(m[1]);
    const last = m[2] ? BigInt(m[2]) : length - 1n;
    if (first >= length || first > last) return false;
    return { start: Number(first), end: Number(last >= length ? length - 1n : last) };
  }
  const suffix = BigInt(m[2]);
  if (!size || suffix === 0n) return false;
  return { start: Number(suffix < length ? length - suffix : 0n), end: size - 1 };
}

async function serveFile(req, res, file) {
  let fd;
  try {
    fd = await fs.promises.open(file, 'r');
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err.code)) throw new HttpError(404, 'File not found.');
    throw err;
  }
  try {
    const st = await fd.stat();
    if (!st.isFile()) throw new HttpError(404, 'File not found.');
    if (res.destroyed) return;
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    const range = req.method === 'GET' && req.headers.range ? parseRange(req.headers.range, st.size) : null;
    if (range === false) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + st.size });
      return res.end();
    }
    headers['Content-Length'] = range ? range.end - range.start + 1 : st.size;
    if (range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + st.size;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD' || !st.size) return res.end();
    const input = fd.createReadStream(range || {});
    fd = null; // The stream owns the descriptor, including on an aborted response.
    pipeline(input, res, (err) => {
      if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('Media stream:', err.message);
    });
  } finally {
    if (fd) await fd.close();
  }
}

function subscribe(res) {
  if (clients.size >= 32) throw new HttpError(503, 'Too many Studio tabs are open.');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const client = { res };
  const drain = () => {
    if (!client.drainTimer) return;
    clearTimeout(client.drainTimer);
    client.drainTimer = null;
    // Send a fresh state after skipped events.
    if (client.missed) {
      client.missed = false;
      writeEvent(client, eventData({ type: 'state', job: jobView(job) }));
    }
  };
  const ping = setInterval(() => writeEvent(client, ': ping\n\n'), 20000);
  const cleanup = () => {
    clearInterval(ping);
    clearTimeout(client.drainTimer);
    clients.delete(client);
    res.off('drain', drain);
    res.off('close', cleanup);
    res.off('error', cleanup);
  };
  res.on('drain', drain);
  res.on('close', cleanup);
  res.on('error', cleanup);
  clients.add(client);
  writeEvent(client, eventData({ type: 'state', job: jobView(job) }));
}

function authorizeRequest(req) {
  const host = req.headers.host;
  if (!host || !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host)) throw new HttpError(403, 'Open Studio from localhost.');
  if (host.includes(':') && Number(host.split(':')[1]) !== server.address()?.port) throw new HttpError(403, 'Use the Studio port.');
  if (['POST', 'PUT', 'DELETE'].includes(req.method) && req.headers.origin != null) {
    if (req.headers.origin !== new URL('http://' + host).origin) throw new HttpError(403, 'Open Studio directly to make changes.');
  }
}

function currentRevision(p, expected) {
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new HttpError(400, 'Reload this project before saving or restoring.');
  }
  if (active(job) && job.project?.toLowerCase() === p.name.toLowerCase()) {
    throw new HttpError(409, 'A task is using this project. Wait for it to finish or stop it, then try again.');
  }
  const current = readEdit(p.editPath);
  if (current.revision !== expected) throw new HttpError(409, 'This project changed in another tab. Open the latest version before saving or restoring.');
  return current;
}

STATIC.set('/daily-news.js', 'daily-news.js');
STATIC.set('/w1-studio.ico', 'w1-studio.ico');
const dailyNews = require('./daily-news.cjs')({ cfg, BGM_DIR, safeName, safeFilename, authorizedPath, readBody,
  readSecrets, send, serveFile, HttpError,
  rendering: name => active(job) && job.action === 'daily-news' && job.project.toLowerCase() === name.toLowerCase(),
  startRender: (name,args) => startJob('daily-news', name, {}, [nodeStep('Audio, captions and Remotion', 'daily-news.cjs', ...args)]) });

async function handle(req, res) {
  authorizeRequest(req);
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const M = req.method;
  const read = M === 'GET' || M === 'HEAD';
  if (read && STATIC.has(url.pathname)) return serveFile(req, res, path.join(PUBLIC, STATIC.get(url.pathname)));
  if (read && url.pathname === '/media') {
    const filename = url.searchParams.get('path');
    if (!filename || !MEDIA_EXT.has(path.extname(filename).toLowerCase())) throw new HttpError(403, 'Only supported media files can be opened here.');
    const file = authorizedPath(filename);
    if (!MEDIA_EXT.has(path.extname(file).toLowerCase())) throw new HttpError(403, 'Only supported media files can be opened here.');
    return serveFile(req, res, file);
  }

  const [api, a, b, c] = parts;
  if (api === 'api' && a === 'daily-news') return dailyNews(req,res,parts.slice(2),url);
  if (api !== 'api' || parts.length > 4) throw new HttpError(404, 'Not found.');
  if (a === 'health' && !b && M === 'GET') return send(res, 200, HEALTH);

  if (a === 'youtube' && !c) {
    if (M === 'GET' && b === 'status') return send(res, 200, youtubeStatus());
    if (M === 'POST' && b === 'auth') {
      if (req.headers['transfer-encoding'] || Number(req.headers['content-length'])) await readBody(req);
      return send(res, 200, startJob('youtube-auth', null, {}, [
        nodeStep('Approve access in your browser', 'youtube-upload.cjs', '--auth'),
      ]));
    }
  }

  if (a === 'status' && !b && M === 'GET') {
    fs.mkdirSync(folderRoot(cfg.input), { recursive: true });
    fs.mkdirSync(folderRoot(cfg.projects), { recursive: true });
    const input = [];
    for (const item of fs.readdirSync(cfg.input, { withFileTypes: true })) {
      if (!item.isFile() || !VIDEO_EXT.has(path.extname(item.name).toLowerCase())) continue;
      try {
        const file = pickInput(item.name);
        input.push({ name: item.name, path: file, sizeMb: mb(fs.statSync(file).size) });
      } catch {}
    }
    const projects = [];
    for (const item of fs.readdirSync(cfg.projects, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      try {
        const p = safeProject(item.name);
        if (fs.existsSync(p.editPath)) projects.push(projectSummary(item.name));
      } catch {}
    }
    projects.sort((x, y) => y.updated - x.updated);
    fs.mkdirSync(BGM_DIR, { recursive: true });
    const bgm = [];
    for (const item of fs.readdirSync(BGM_DIR, { withFileTypes: true })) {
      if (!item.isFile() || !AUDIO_EXT.has(path.extname(item.name).toLowerCase())) continue;
      try {
        const file = authorizedPath(path.join(BGM_DIR, item.name), [BGM_DIR]);
        bgm.push({ name: item.name, path: file.replace(/\\/g, '/'), sizeMb: mb(fs.statSync(file).size) });
      } catch {}
    }
    bgm.sort((x, y) => x.name.localeCompare(y.name));
    fs.mkdirSync(SFX_DIR, { recursive: true });
    const builtinMap = new Map(BUILTIN_SFX);
    const sfxMap = new Map();
    for (const [id, label] of BUILTIN_SFX) {
      const wavPath = path.join(SFX_DIR, 'FX ' + id + '.wav');
      let preview = null;
      try {
        if (fs.existsSync(wavPath)) preview = authorizedPath(wavPath, [SFX_DIR]).replace(/\\/g, '/');
      } catch {}
      sfxMap.set(id, { id, label, path: preview, kind: 'builtin' });
    }
    for (const item of fs.readdirSync(SFX_DIR, { withFileTypes: true })) {
      if (!item.isFile() || !AUDIO_EXT.has(path.extname(item.name).toLowerCase())) continue;
      try {
        const file = authorizedPath(path.join(SFX_DIR, item.name), [SFX_DIR]).replace(/\\/g, '/');
        const stem = path.parse(item.name).name;
        const id = stem.startsWith('FX ') ? stem.slice(3) : stem;
        if (!builtinMap.has(id)) {
          sfxMap.set(id, { id, label: id + ' (custom)', path: file, kind: 'custom' });
        } else if (!sfxMap.get(id).path) {
          sfxMap.get(id).path = file;
        }
      } catch {}
    }
    const sec = readSecrets();
    return send(res, 200, {
      root: ROOT, inputDir: cfg.input, bgmDir: BGM_DIR, sfxDir: SFX_DIR,
      input, bgm, sfx: [...sfxMap.values()], projects, job: jobView(job), voices: voices(),
      geminiConfigured: !!sec.geminiApiKey, geminiModel: sec.geminiModel, geminiKeyMask: maskKey(sec.geminiApiKey),
    });
  }

  if (a === 'settings' && !b) {
    if (M === 'GET') {
      const sec = readSecrets();
      return send(res, 200, {
        geminiConfigured: !!sec.geminiApiKey,
        geminiKeyMask: maskKey(sec.geminiApiKey),
        geminiModel: sec.geminiModel,
        geminiKeySource: sec.source,
        models: [...ALLOWED_GEMINI_MODELS],
      });
    }
    if (M === 'PUT') {
      const body = await readBody(req);
      const sec = writeSecrets({ geminiApiKey: body.geminiApiKey, geminiModel: body.geminiModel });
      return send(res, 200, {
        ok: true,
        geminiConfigured: !!sec.geminiApiKey,
        geminiKeyMask: maskKey(sec.geminiApiKey),
        geminiModel: sec.geminiModel,
        geminiKeySource: sec.source,
      });
    }
  }

  if (a === 'job' && !c) {
    if (M === 'GET' && b === 'stream') return subscribe(res);
    if (M === 'POST' && b === 'cancel') {
      const { jobId } = await readBody(req);
      if (!Number.isSafeInteger(jobId)) throw new HttpError(400, 'Choose the task to stop.');
      if (!job || job.id !== jobId) throw new HttpError(409, 'That task has already been replaced.');
      const target = job;
      await requestCancel(target);
      return send(res, 200, { ok: true, job: jobView(target) });
    }
    if (M === 'POST' && b === 'start') {
      const body = await readBody(req);
      const { action } = body;
      let name = null;
      if (action === 'fetch') {
        let url;
        try { url = new URL(body.url); } catch {}
        if (!url || !['http:', 'https:'].includes(url.protocol) || !/^(?:(?:www|m)\.)?(?:youtube\.com|youtu\.be)$/i.test(url.hostname) || url.username || url.password) {
          throw new HttpError(400, 'Please paste a YouTube link (youtube.com or youtu.be).');
        }
        if (body.name != null && typeof body.name !== 'string') throw new HttpError(400, 'Enter a valid file name.');
        folderRoot(cfg.input);
      } else if (action === 'new') {
        if (body.name != null && typeof body.name !== 'string') throw new HttpError(400, 'Enter a valid project name.');
        body.video = pickInput(body.video);
        name = safeName(slug(body.name || path.parse(body.video).name));
        if (fs.existsSync(safeProject(name).editPath)) throw new HttpError(409, 'A project with that name already exists.');
      } else if (['check', 'highlights', 'trim-silence', 'script', 'storyboard', 'voice', 'cover', 'render'].includes(action)) {
        const p = safeProject(body.project);
        if (!fs.existsSync(p.editPath)) throw new HttpError(404, 'Project not found.');
        name = p.name;
      }
      return send(res, 200, startJob(action, name, body));
    }
  }

  if (a === 'open' && !b && M === 'POST') {
    const body = await readBody(req);
    const target = authorizedPath(body.path);
    const st = fs.statSync(target, { throwIfNoEntry: false });
    if (!st) throw new HttpError(404, 'File or folder not found.');
    execFile('explorer.exe', st.isFile() ? ['/select,', target] : [target], { windowsHide: true }, (err) => {
      if (err && err.code === 'ENOENT') console.error('Explorer is unavailable:', err.message);
    });
    return send(res, 200, { ok: true });
  }
  if (a === 'validate' && !b && M === 'POST') return send(res, 200, validate(await readBody(req)));

  if (a === 'projects' && b) {
    const p = safeProject(b);
    if (!fs.existsSync(p.editPath)) throw new HttpError(404, 'Project not found: ' + p.name);
    if (c === 'upload-youtube' && M === 'POST') {
      const body = await readBody(req);
      let opts;
      try { opts = uploadOptions(body); } catch (err) { throw new HttpError(400, err.message); }
      const args = [p.name, '--privacy', opts.privacy];
      if (opts.publishAt) args.push('--publish-at', opts.publishAt);
      if (opts.noThumbnail) args.push('--no-thumbnail');
      return send(res, 200, startJob('upload-youtube', p.name, opts, [
        nodeStep('Uploading ' + p.name + '.mp4', 'youtube-upload.cjs', ...args),
      ]));
    }
    if (!c && M === 'GET') {
      const { edit, revision } = readEdit(p.editPath);
      let highlights = null;
      try { highlights = JSON.parse(fs.readFileSync(path.join(p.review, 'highlights.json'), 'utf8')); } catch {}
      return send(res, 200, { name: p.name, edit, revision, validation: validate(edit), files: projectFiles(p), snapshots: snapshots(p), highlights, storyboardMeta: storyboardMeta(p), ...aiScriptState(p) });
    }
    if (c === 'edit' && M === 'PUT') {
      const { edit, expectedRevision } = await readBody(req);
      if (!edit || typeof edit !== 'object' || !Array.isArray(edit.clips)) throw new HttpError(400, 'This project must contain a clips list.');
      validateEditPaths(edit, p);
      const validation = validate(edit);
      const saveEdit = () => withEditLock(p.editPath, () =>
        commitEdit(p.editPath, p.build, currentRevision(p, expectedRevision), edit, 'before-save'));
      const revision = typeof edit.source === 'string' && edit.source
        ? await withSourceLock(edit.source, saveEdit)
        : await saveEdit();
      sizeCache.clear();
      return send(res, 200, { ok: true, revision, validation, snapshots: snapshots(p) });
    }
    if (c === 'restore' && M === 'POST') {
      const { file, expectedRevision } = await readBody(req);
      if (!safeFilename(file) || !/^[\w.-]+\.json$/.test(file)) throw new HttpError(400, 'Invalid snapshot.');
      const dir = path.join(p.build, 'snapshots');
      const src = authorizedPath(path.join(dir, file), [cfg.projects]);
      if (!inside(canonical(dir), src)) throw new HttpError(403, 'This snapshot points outside History.');
      if (!fs.statSync(src, { throwIfNoEntry: false })?.isFile()) throw new HttpError(404, 'Snapshot not found.');
      const { edit } = readEdit(src);
      const validation = validate(edit);
      const revision = await withEditLock(p.editPath, () =>
        commitEdit(p.editPath, p.build, currentRevision(p, expectedRevision), edit, 'before-restore'));
      sizeCache.clear();
      return send(res, 200, { ok: true, edit, revision, validation, snapshots: snapshots(p) });
    }
    if (c === 'clean-info' && M === 'GET') {
      return send(res, 200, projectCleanInfo(p));
    }
    if (c === 'delete' && M === 'POST') {
      const body = await readBody(req);
      const deleteOutput = body.deleteOutput === undefined ? false : body.deleteOutput;
      const deleteSource = body.deleteSource === undefined ? false : body.deleteSource;
      if (typeof deleteOutput !== 'boolean' || typeof deleteSource !== 'boolean') {
        throw new HttpError(400, 'deleteOutput and deleteSource must be true or false.');
      }
      const result = await withEditLock(p.editPath, () => {
        // Recheck active jobs & revision AFTER reading the body, immediately before filesystem mutations
        currentRevision(p, body.expectedRevision);
        if (active(job)) {
          const sameProject = job.project && job.project.toLowerCase() === p.name.toLowerCase();
          if (sameProject || job.action === 'new' || (deleteSource && job.action === 'fetch')) {
            throw new HttpError(409, 'Wait for the current task to finish before deleting this project.');
          }
        }
        const info = projectCleanInfo(p);
        if (deleteSource && (!info.source || info.source.sharedBy.length || info.source.unresolved.length)) {
          throw new HttpError(409, 'The source may be used by another project. Keep the source or check the other project files.');
        }
        sizeCache.clear();
        const deleted = [];
        let freedMb = 0;
        // Delete optional targets first and project working dir (edit.json) LAST so locked-file failures stay retryable
        if (deleteSource && info.source) {
          fs.rmSync(info.source.path, { force: true });
          deleted.push('raw source video');
          freedMb = +(freedMb + info.source.sizeMb).toFixed(1);
        }
        if (deleteOutput) {
          const outDir = authorizedPath(path.join(cfg.output, p.name), [cfg.output]);
          if (!path.relative(path.join(folderRoot(cfg.output), p.name), outDir) && fs.existsSync(outDir)) {
            fs.rmSync(outDir, { recursive: true, force: true });
            deleted.push('finished output');
            freedMb = +(freedMb + info.outputMb).toFixed(1);
          }
        }
        fs.rmSync(cachePath(p.name), { recursive: true, force: true });
        fs.rmSync(p.dir, { recursive: true, force: true });
        deleted.push('project working files');
        freedMb = +(freedMb + info.workingMb).toFixed(1);
        return { ok: true, deleted, freedMb };
      });
      return send(res, 200, result);
    }
  }
  throw new HttpError(404, 'Not found.');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (err.status) return fail(res, err.status, err.message);
    if (err instanceof URIError) return fail(res, 400, 'Invalid URL.');
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return fail(res, 404, 'File not found.');
    console.error(err);
    fail(res, 500, 'Studio could not finish this request. See the Studio window for details.');
  });
});

function openBrowser(port) {
  if (!process.argv.includes('--open')) return;
  execFile('cmd.exe', ['/d', '/c', 'start', '', 'http://127.0.0.1:' + port], { windowsHide: true }, (err) => {
    if (err) { console.error('Could not open the browser:', err.message); process.exitCode = 1; }
  });
}

function checkRunningStudio(port) {
  return new Promise((resolve) => {
    const request = http.get({ hostname: '127.0.0.1', port, path: '/api/health', timeout: 1500 }, (res) => {
      if (res.statusCode !== 200) { res.destroy(); return resolve(false); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
        if (data.length > 1024) { resolve(false); res.destroy(); }
      });
      res.on('error', () => resolve(false));
      res.on('end', () => {
        try {
          const reply = JSON.parse(data);
          resolve(reply.app === HEALTH.app && reply.ok === true);
        } catch { resolve(false); }
      });
    });
    request.on('timeout', () => { resolve(false); request.destroy(); });
    request.on('error', () => resolve(false));
  });
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  for (const { res } of clients) res.destroy();
  try {
    if (active(job)) await requestCancel(job);
  } catch (err) {
    console.error(err.message);
    stopWorkerOnExit();
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
process.on('exit', stopWorkerOnExit);
server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE' && await checkRunningStudio(PORT)) {
    console.log('W1 Studio is already running at http://127.0.0.1:' + PORT);
    openBrowser(PORT);
    return;
  }
  console.error(err.code === 'EADDRINUSE'
    ? 'Port ' + PORT + ' is in use by another application. Close it or select a different STUDIO_PORT.'
    : 'W1 Studio could not start: ' + err.message);
  process.exitCode = 1;
});
server.listen(PORT, '127.0.0.1', () => {
  const { port } = server.address();
  console.log('\n  W1 Studio is running →  http://127.0.0.1:' + port + '\n  Data folder: ' + ROOT + '\n  Keep this window open while you work.\n');
  openBrowser(port);
});
