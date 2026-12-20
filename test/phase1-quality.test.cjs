const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { timeoutMs, killTree, runStage } = require('../pipeline/worker-process.cjs');

const { validateStudioConfig, runPreflight } = require('../pipeline/preflight.cjs');
const { parseFrameRate, validateMediaInfo } = require('../pipeline/media-probe.cjs');
const { createStageContext, cleanupStaleStaging, AUDIO_TIMEOUT_MS, RENDER_TIMEOUT_MS } = require('../pipeline/daily-news.cjs');
const { DEFAULT_FFMPEG_TIMEOUT_MS } = require('../pipeline/ffmpeg-pool.cjs');
const createDailyNewsHandler = require('../studio/daily-news.cjs');

test('preflight: validateStudioConfig accepts valid config and rejects malformed config', () => {
  const valid = validateStudioConfig({
    root: 'E:/CAPCUT export',
    ffmpeg: 'E:/ffmpeg.exe',
    ffprobe: 'E:/ffprobe.exe',
    python: 'E:/python.exe',
    postProcess: { effectcraft: { dailyNews: true, bitrateKbps: 10000 } },
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.errors, []);

  const invalid = validateStudioConfig({
    root: '',
    ffmpeg: 123,
    postProcess: { effectcraft: { bitrateKbps: -5 } },
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 4);
  assert.equal(runPreflight({ root: 1, remotion: {} }).ready, false);
});

test('preflight: runPreflight reports required/optional readiness accurately', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-preflight-'));
  try {
    const fakeBin = path.join(tmp, 'tool.exe');
    fs.writeFileSync(fakeBin, 'ok');
    const res = runPreflight({
      root: tmp,
      ffmpeg: fakeBin,
      ffprobe: fakeBin,
      python: fakeBin,
      remotion: path.join(tmp, 'missing-remotion'),
    }, { minFreeBytes: 1 });
    assert.equal(res.app, 'w1-studio');
    assert.equal(res.ok, true);
    assert.equal(res.ready, true);
    assert.equal(res.checks.required.ffmpeg, true);
    assert.equal(res.checks.optional.remotionCli, false);

    const broken = runPreflight({
      root: tmp,
      ffmpeg: path.join(tmp, 'nope.exe'),
      ffprobe: fakeBin,
      python: fakeBin,
    }, { minFreeBytes: 1 });
    assert.equal(broken.ok, false);
    assert.equal(broken.checks.required.ffmpeg, false);
    const wrongTypes = runPreflight({ root: fakeBin, ffmpeg: tmp, ffprobe: fakeBin, python: fakeBin });
    assert.equal(wrongTypes.checks.required.root, false);
    assert.equal(wrongTypes.checks.required.ffmpeg, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('media-probe: parseFrameRate parses rational & numeric rates and rejects 0/0', () => {
  assert.equal(parseFrameRate('60/1'), 60);
  assert.ok(Math.abs(parseFrameRate('30000/1001') - 29.97002997) < 1e-4);
  assert.equal(parseFrameRate('0/0'), 0);
  assert.equal(parseFrameRate('N/A'), 0);
  assert.equal(parseFrameRate(null), 0);
  assert.equal(parseFrameRate('1e308/1e-300'), 0);
});

test('media-probe: validateMediaInfo rejects missing audio, 0 fps, or invalid dimensions', () => {
  const good = { video: { codec_type: 'video' }, audio: true, width: 1080, height: 1920, fps: 30, duration: 12.5 };
  assert.equal(validateMediaInfo(good, 'ok.mp4'), good);
  assert.throws(() => validateMediaInfo({ ...good, fps: Infinity }, 'fps.mp4'), /invalid fps/);
  assert.throws(() => validateMediaInfo({ ...good, width: 0.5 }, 'size.mp4'), /invalid dimensions/);

  assert.throws(
    () => validateMediaInfo({ ...good, audio: false }, 'silent.mp4', { requireAudio: true }),
    /missing audio stream/
  );
  assert.throws(
    () => validateMediaInfo({ ...good, fps: 0 }, 'badfps.mp4'),
    /invalid fps/
  );
  assert.throws(
    () => validateMediaInfo({ ...good, width: 0 }, 'badsize.mp4'),
    /invalid dimensions/
  );
  assert.throws(
    () => validateMediaInfo({ ...good, duration: 0 }, 'baddur.mp4'),
    /invalid duration/
  );
});

test('daily-news: staging directories are isolated per jobId and cleanup does not delete sibling jobs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-stage-'));
  try {
    const srcA = path.join(tmp, 'a.wav');
    const srcB = path.join(tmp, 'b.wav');
    fs.writeFileSync(srcA, 'audio-a');
    fs.writeFileSync(srcB, 'audio-b');

    const stageRoot = path.join(tmp, 'public', 'daily-news');
    const jobA = createStageContext(stageRoot, 'job-a');
    const jobB = createStageContext(stageRoot, 'job-b');
    assert.throws(() => createStageContext(stageRoot, '../escape'), /Invalid staging/);
    const unrelated = path.join(stageRoot, 'unrelated');
    fs.mkdirSync(unrelated);

    const relA = jobA.stageFile(srcA, 'vo_0.wav');
    const relB = jobB.stageFile(srcB, 'vo_0.wav');
    assert.equal(relA, 'daily-news/job-a/vo_0.wav');
    assert.equal(relB, 'daily-news/job-b/vo_0.wav');

    jobA.cleanup();
    assert.equal(fs.existsSync(jobA.stageDir), false);
    assert.equal(fs.existsSync(path.join(jobB.stageDir, 'vo_0.wav')), true);
    assert.equal(fs.readFileSync(path.join(jobB.stageDir, 'vo_0.wav'), 'utf8'), 'audio-b');

    // Age alone never makes a live job stale. Simulate a worker that exited without cleanup.
    const abandoned = childProcess.spawnSync(process.execPath, ['-e',
      'require(process.argv[1]).createStageContext(process.argv[2], "abandoned")',
      require.resolve('../pipeline/daily-news.cjs'), stageRoot], { windowsHide: true });
    assert.equal(abandoned.status, 0, abandoned.stderr.toString());
    const removedFresh = cleanupStaleStaging(stageRoot, 60_000, Date.now());
    assert.equal(removedFresh, 0);
    const removedStale = cleanupStaleStaging(stageRoot, 1000, Date.now() + 10_000);
    assert.equal(removedStale, 1);
    assert.equal(fs.existsSync(unrelated), true);
    assert.equal(fs.existsSync(path.join(stageRoot, 'abandoned')), false);
    assert.equal(fs.existsSync(jobB.stageDir), true);
    assert.throws(() => createStageContext(stageRoot, 'job-b'), { code: 'EEXIST' });
    assert.throws(() => jobB.stageFile(srcA, '../outside.wav'), /Invalid staging destination/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('timeouts: default worker timeouts are positive numbers', () => {
  assert.ok(AUDIO_TIMEOUT_MS > 0);
  assert.ok(RENDER_TIMEOUT_MS > 0);
  assert.ok(DEFAULT_FFMPEG_TIMEOUT_MS > 0);
  for (const bad of [-1, 0, 0.5, Infinity, 2 ** 31, 'bad']) assert.equal(timeoutMs(bad, 42), 42);
  assert.equal(timeoutMs('500', 42), 500);
});

test('worker: report nonzero exit and spawn failures', async () => {
  await runStage(process.execPath, ['-e', ''], 5000);
  await assert.rejects(runStage(process.execPath, ['-e', 'process.exit(7)'], 5000), /exited with 7/);
  await assert.rejects(runStage(path.join(__dirname, 'missing-worker.exe'), [], 5000), { code: 'ENOENT' });
});

test('worker: timeout waits for both close and tree termination, never reuses an exited PID', async (t) => {
  const child = Object.assign(new EventEmitter(), { pid: 2147483647, exitCode: null, signalCode: null });
  const events = [];
  const close = () => {
    child.exitCode = 1;
    events.push('close');
    child.emit('close', 1);
  };
  t.mock.method(childProcess, 'spawn', () => child);
  t.mock.method(childProcess, 'execFile', (cmd, args, opts, done) => {
    assert.equal(path.basename(cmd), 'taskkill.exe');
    assert.deepEqual(args, ['/pid', String(child.pid), '/T', '/F']);
    assert.equal(opts.windowsHide, true);
    setImmediate(() => {
      close();
      setImmediate(() => { events.push('taskkill'); done(null); });
    });
  });
  child.kill = signal => { events.push(signal); setImmediate(close); return true; };
  await assert.rejects(runStage('worker', [], 10), /timed out/);
  await killTree(child);
  assert.deepEqual(events, process.platform === 'win32' ? ['close', 'taskkill'] : ['SIGKILL', 'close']);
});

test('worker: a denied taskkill keeps the stage locked until close', { skip: process.platform !== 'win32' }, async (t) => {
  const child = Object.assign(new EventEmitter(), { pid: 2147483647, exitCode: null, signalCode: null });
  t.mock.method(childProcess, 'spawn', () => child);
  t.mock.method(childProcess, 'execFile', (_cmd, _args, _opts, done) => {
    done(new Error('failed'), '', 'Access denied');
    setImmediate(() => { child.exitCode = 0; child.emit('close', 0); });
  });
  t.mock.method(console, 'error', () => {});
  await assert.rejects(runStage('worker', [], 10), err => /timed out/.test(err.message) && err.cause?.message === 'Access denied');
  assert.equal(child.exitCode, 0);
});

test('studio/daily-news: PUT, render and binary uploads enforce revisions', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-dn-rev-'));
  try {
    const slug = 'test-news';
    const projDir = path.join(tmp, 'daily-news', slug);
    fs.mkdirSync(path.join(projDir, 'media'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'output'), { recursive: true });
    const news = {
      slug,
      dateLabel: '15/12/2026',
      badgeText: 'TIN GAME',
      channelName: 'W1 PLAY',
      ctaText: 'SUB',
      bgmVolume: 0.13,
      segments: [{ id: 's1', tag: 'VALORANT', accent: '#ff4655', source: 'Riot', headline: 'Test', bullets: [], text: 'Hello world' }],
    };
    fs.writeFileSync(path.join(projDir, 'news.json'), JSON.stringify(news, null, 2));

    class FakeHttpError extends Error {
      constructor(status, message) { super(message); this.status = status; }
    }
    const handler = createDailyNewsHandler({
      cfg: { root: tmp, projects: path.join(tmp, 'projects'), output: path.join(tmp, 'output'), pipeline: path.join(__dirname, '..', 'pipeline'), ffprobe: 'ffprobe', python: 'python' },
      HttpError: FakeHttpError,
      readBody: async (req) => { req.onRead?.(); return req._body; },
      send: (_res, code, body) => ({ code, body }),
      serveFile: () => {},
      safeName: (s) => s,
      safeFilename: () => true,
      authorizedPath: (p) => p,
      BGM_DIR: path.join(tmp, 'bgm'),
      readSecrets: () => ({}),
      startRender: () => ({ id: 1, status: 'running' }),
      rendering: () => false,
      startUpload: () => ({ id: 2, status: 'running' }),
      uploadOptions: (x) => x,
    });

    // 1. GET to obtain current revision
    const getRes = await handler({ method: 'GET', headers: {} }, {}, [slug], new URL('http://localhost/api/daily-news/' + slug));
    assert.equal(getRes.code, 200);
    const rev = getRes.body.revision;
    assert.ok(rev);

    // 2. PUT without If-Match -> 409
    await assert.rejects(
      () => handler({ method: 'PUT', headers: {}, _body: news }, {}, [slug], new URL('http://localhost/api/daily-news/' + slug)),
      (err) => err.status === 409
    );

    // 3. PUT with stale If-Match -> 409
    await assert.rejects(
      () => handler({ method: 'PUT', headers: { 'if-match': 'stale-rev' }, _body: news }, {}, [slug], new URL('http://localhost/api/daily-news/' + slug)),
      (err) => err.status === 409
    );

    // 4. PUT with valid If-Match -> 200
    const putOk = await handler({ method: 'PUT', headers: { 'if-match': rev }, _body: news }, {}, [slug], new URL('http://localhost/api/daily-news/' + slug));
    assert.equal(putOk.code, 200);
    const rev2 = putOk.body.revision;

    // 5. POST /render without expectedRevision or If-Match -> 409
    await assert.rejects(
      () => handler({ method: 'POST', headers: {}, _body: { voice: 'ai' } }, {}, [slug, 'render'], new URL('http://localhost/api/daily-news/' + slug + '/render')),
      (err) => err.status === 409
    );

    // A matching revision at request start is insufficient if the file changes during the read.
    const renderUrl = new URL('http://localhost/api/daily-news/' + slug + '/render');
    await assert.rejects(
      () => handler({ method: 'POST', headers: {}, _body: { expectedRevision: rev2 },
        onRead: () => fs.appendFileSync(path.join(projDir, 'news.json'), ' ') }, {}, [slug, 'render'], renderUrl),
      (err) => err.status === 409
    );
    const latest = await handler({ method: 'GET', headers: {} }, {}, [slug], renderUrl);
    assert.notEqual(latest.body.revision, rev2);

    // 6. POST /render with valid expectedRevision -> 200
    const renderOk = await handler({ method: 'POST', headers: {}, _body: { voice: 'ai', expectedRevision: latest.body.revision } }, {}, [slug, 'render'], renderUrl);
    assert.equal(renderOk.code, 200);

    const upload = (action, expected) => {
      const headers = expected ? { 'if-match': expected } : {};
      const req = { method: 'POST', headers, async *[Symbol.asyncIterator]() { yield Buffer.from('first take'); } };
      const name = action === 'upload-image' ? 'hero.png' : 'mic.wav';
      return handler(req, {}, [slug, action], new URL('http://localhost/?segId=s1&filename=' + name));
    };
    let current = latest.body.revision;
    for (const action of ['upload-image', 'upload-audio', 'upload-audio']) {
      await assert.rejects(upload(action), { status: 409 });
      await assert.rejects(upload(action, 'stale'), { status: 409 });
      const result = await upload(action, current);
      assert.equal(result.code, 200);
      assert.ok(result.body.revision);
      assert.notEqual(result.body.revision, current);
      await assert.rejects(upload(action, current), { status: 409 });
      current = result.body.revision;
      const fresh = await handler({ method: 'GET', headers: {} }, {}, [slug]);
      assert.equal(fresh.body.revision, current);
    }
    const req = { method: 'POST', headers: { 'if-match': current }, async *[Symbol.asyncIterator]() {
      fs.appendFileSync(path.join(projDir, 'news.json'), ' ');
      yield Buffer.from('stale take');
    } };
    await assert.rejects(handler(req, {}, [slug, 'upload-audio'], new URL('http://localhost/?filename=mic.wav')), { status: 409 });
    assert.equal(fs.readFileSync(path.join(projDir, 'media', 'mic_uploaded.wav'), 'utf8'), 'first take');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
