const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('../pipeline/validate.cjs');

// validate checks file existence only. The media suite covers actual decoding.
function edit() {
  return {
    source: __filename, _source: { seconds: 20 },
    sequence: { fps: 30, width: 1080, height: 1920 },
    clips: [{ start: 0, src: 0, length: 300 }, { start: 300, src: 300, length: 300 }],
    youtube: { title: 'W1', tags: ['gaming'] },
  };
}

function invalid(project, pattern, options) {
  const result = validate(project, options);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), pattern);
}

test('validate accepts contiguous clips and optional overlays, VO and cover', () => {
  assert.deepEqual(validate(edit()), { ok: true, errors: [], warnings: [], totalSec: 20, clips: 2 });
  const project = edit();
  project.overlays = [{ type: 'kinetic', lines: ['Hello'], from: 0, to: 600 }];
  project.voiceover = { engine: 'omnivoice', lines: [{ name: 'start', at: 0, text: 'Hello' }] };
  assert.equal(validate(project).ok, true);
  invalid({ ...project, source: '' }, /set a source video/i);
  invalid({ ...project, clips: [] }, /no clips/i);
});

test('validate reports a one-frame overlap, gap or source overrun', () => {
  const project = edit();
  project.clips[1].start = 299;
  invalid(project, /Clip 2:.*overlap/);
  project.clips[1].start = 301;
  invalid(project, /Clip 2:.*gap/);
  invalid(edit(), /past the end/, { sourceSeconds: 19 });
});

test('validate rejects invalid FPS and dimensions', () => {
  for (const sequence of [{ fps: 0 }, { fps: NaN }, { fps: -1 }, { fps: '30' },
    { width: 0 }, { width: 1.5 }, { height: -1 }, { height: Infinity }]) {
    invalid({ ...edit(), sequence }, /positive FPS.*dimensions/);
  }
});

test('validate reports missing or invalid overlay fields', () => {
  for (const [overlay, pattern] of [
    [{}, /unknown overlay/], [{ type: 'lowerThird', from: 0, to: 601 }, /invalid frame range/],
    [{ type: 'callout', from: 0, to: 1 }, /geometry/],
    [{ type: 'kinetic', from: 0, to: 1, lines: [''] }, /text lines/],
  ]) invalid({ ...edit(), overlays: [overlay] }, pattern);
});

test('validate checks VO engine, required fields, timing and duplicate names', () => {
  const line = { name: 'Intro', text: 'Test', at: 0 };
  for (const [voiceover, pattern] of [
    [{ engine: 'other' }, /engine/], [{ lines: [{}] }, /file-safe name/],
    [{ lines: [{ ...line, text: '' }] }, /no text/],
    [{ lines: [{ ...line, at: 600 }] }, /before the end/],
    [{ lines: [{ ...line, maxSeconds: 0 }] }, /max length/],
    [{ lines: [line, { ...line, name: 'intro', at: 300 }] }, /already used/],
  ]) invalid({ ...edit(), voiceover }, pattern);
});

test('validate enforces YouTube title, description, tag and Shorts limits', () => {
  const youtube = { title: 'a'.repeat(100), description: 'b'.repeat(5000) };
  assert.equal(validate({ ...edit(), youtube }).ok, true);
  invalid({ ...edit(), youtube: { title: youtube.title + 'x' } }, /over 100/);
  invalid({ ...edit(), youtube: { description: youtube.description + 'x' } }, /over 5000/);
  invalid({ ...edit(), youtube: { tags: [1] } }, /tags must/);
  assert.match(validate({ ...edit(), youtube: {} }).warnings.join(), /No YouTube title/);
  const project = { ...edit(), _source: { seconds: 181 }, clips: [{ start: 0, src: 0, length: 5400 }] };
  assert.equal(validate(project).ok, true);
  project.clips[0].length++;
  invalid(project, /180 seconds/);
});

test('validate --require-cover needs a frame inside the probed source', () => {
  const options = { requireCover: true, sourceSeconds: 20 };
  invalid(edit(), /Set a cover frame/, options);
  invalid({ ...edit(), cover: { frameSeconds: -1 } }, /non-negative/, options);
  invalid({ ...edit(), cover: { frameSeconds: 20 } }, /end of the source/, options);
  assert.equal(validate({ ...edit(), cover: { frameSeconds: 0 } }, options).ok, true);
});
