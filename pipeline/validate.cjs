// Pre-flight shared by the CLI and Studio. Frame ranges are half-open.
const fs = require('node:fs');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFrame = (value) => Number.isSafeInteger(value) && value >= 0;
const isPositive = (value) => Number.isFinite(value) && value > 0;
const isText = (value) => typeof value === 'string' && value.trim().length > 0;

function isFile(value) {
  if (!isText(value)) return false;
  try { return fs.statSync(value).isFile(); } catch { return false; }
}

function coverProblems(cover, seconds, required = false) {
  if (cover == null && !required) return [];
  if (!isObject(cover)) return ['Set a cover frame before building the cover.'];
  const time = cover.frameSeconds;
  if (!Number.isFinite(time) || time < 0) return ['Cover frame must be a non-negative source time.'];
  if (isPositive(seconds) && time >= seconds) return ['Cover frame is at or after the end of the source video.'];
  return [];
}

function validate(edit, { requireCover = false, sourceSeconds } = {}) {
  const errors = [];
  const warnings = [];
  if (!isObject(edit)) return { ok: false, errors: ['Project must be a JSON object.'], warnings, totalSec: 0, clips: 0 };
  const e = edit;
  const seq = isObject(e.sequence) ? e.sequence : {};
  const fps = seq.fps ?? 30;
  const width = seq.width ?? 1080;
  const height = seq.height ?? 1920;
  const fpsOK = isPositive(fps);
  if ((e.sequence != null && !isObject(e.sequence)) || !fpsOK || !isFrame(width) || !isFrame(height) || !width || !height) {
    errors.push('Sequence must have a positive FPS and positive whole-number dimensions.');
  }

  if (!isFile(e.source)) errors.push(isText(e.source) ? 'Source video not found or is not a file: ' + e.source : 'Set a source video.');
  const seconds = sourceSeconds === undefined ? e._source?.seconds : sourceSeconds;
  const sourceRange = (src, length, label) => {
    if (!isFrame(src) || !isFrame(length) || !length || !isFrame(src + length)) {
      errors.push(label + ': source start and length must be whole frames, with length greater than zero.');
      return false;
    }
    if (fpsOK && isPositive(seconds) && (src + length) / fps > seconds + 0.001) {
      errors.push(label + ': source range goes past the end of the video.');
    }
    return true;
  };
  const list = (value, label) => {
    if (value == null) return [];
    if (Array.isArray(value)) return value;
    errors.push(label + ' must be a list.');
    return [];
  };
  const clips = list(e.clips, 'Clips');
  if (!clips.length) errors.push('There are no clips yet — add at least one clip.');
  let expected = 0;
  let total = 0;
  clips.forEach((c, i) => {
    const label = 'Clip ' + (i + 1);
    if (!isObject(c)) { errors.push(label + ' must be an object.'); return; }
    const rangeOK = sourceRange(c.src, c.length, label);
    if (!isFrame(c.start) || (rangeOK && !isFrame(c.start + c.length))) {
      errors.push(label + ': timeline start and end must be non-negative whole frames.');
      return;
    }
    if (!rangeOK) return;
    if (c.start !== expected) {
      errors.push(label + (c.start > expected ? ': close the gap before this clip.' : ': remove the overlap with the previous clip.'));
    }
    expected = c.start + c.length;
    total = Math.max(total, expected);
  });
  const totalSec = fpsOK ? total / fps : 0;
  if (height >= width && totalSec > 180) errors.push('Square and vertical Shorts can be at most 180 seconds (3 minutes).');
  else if (height >= width && totalSec > 0 && totalSec < 15) warnings.push('This Short is under 15 seconds.');

  const inside = (frame) => isFrame(frame) && frame < total;
  list(e.overlays, 'Overlays').forEach((o, i) => {
    const name = 'Overlay ' + (i+1);
    if (!isObject(o) || !['lowerThird','statCard','callout','kinetic'].includes(o.type)) {
      errors.push(name + ': unknown overlay type.'); return;
    }
    if (!inside(o.from) || !isFrame(o.to) || o.to <= o.from || o.to > total) errors.push(name + ': invalid frame range.');
    const tuple = (v,n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
    if (o.type === 'callout' && (!tuple(o.box,4) || o.box[2]<=0 || o.box[3]<=0 || !tuple(o.target,2))) errors.push(name + ': invalid callout geometry.');
    if (o.type === 'kinetic' && (!Array.isArray(o.lines) || !o.lines.every(isText))) errors.push(name + ': expected text lines.');
    for (const key of ['x','y']) if (o[key]!=null && !Number.isFinite(o[key])) errors.push(name + ': invalid '+key);
    if (height >= width && (o.x > 900 || o.y > 1600 || o.target?.[0]>900 || o.target?.[1]>1600 ||
      (tuple(o.box,4) && (o.box[0]+o.box[2]>900 || o.box[1]+o.box[3]>1600)))) warnings.push(name + ': overlaps Shorts UI risk zone.');
  });
  list(e.headlines, 'Headlines').forEach((h, i) => {
    const label = 'Headline ' + (i + 1);
    if (!isObject(h) || !inside(h.from) || !isFrame(h.to) || h.to <= h.from || h.to > total) {
      errors.push(label + ': set a valid start and end within the video.');
    }
    if (!isText(h?.text)) warnings.push(label + ' has no text.');
  });

  if (e.voiceover != null && !isObject(e.voiceover)) errors.push('Voice-over must be an object.');
  if (e.voiceover?.engine !== undefined && !['vieneu', 'omnivoice'].includes(e.voiceover.engine)) {
    errors.push('Voice-over engine must be vieneu or omnivoice.');
  }
  const names = new Set();
  const timed = [];
  list(e.voiceover?.lines, 'Voice lines').forEach((l, i) => {
    if (!isObject(l)) { errors.push('Voice line ' + (i + 1) + ' must be an object.'); return; }
    const label = 'Voice line ' + (isText(l.name) ? '"' + l.name + '"' : i + 1);
    if (!isText(l.name) || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(l.name)) {
      errors.push(label + ': enter a valid file-safe name.');
    } else {
      const key = l.name.normalize('NFC').toLowerCase();
      if (names.has(key)) errors.push(label + ': the name is already used by another voice line.');
      names.add(key);
    }
    if (!isText(l.text)) errors.push(label + ' has no text.');
    if (!inside(l.at)) errors.push(label + ': start must be a whole frame before the end of the video.');
    else timed.push({ line: l, label });
    if (l.maxSeconds != null && !isPositive(l.maxSeconds)) errors.push(label + ': max length must be positive.');
  });
  timed.sort((a, b) => a.line.at - b.line.at).forEach(({ line: l, label }, i, lines) => {
    if (!fpsOK || !isPositive(l.maxSeconds)) return;
    const end = l.at + l.maxSeconds * fps;
    if (end > total) warnings.push(label + ' may be cut off at the end of the video.');
    if (lines[i + 1] && end > lines[i + 1].line.at + 3) warnings.push(label + ' may overlap the next voice line.');
  });

  list(e.chatZooms, 'Chat zooms').forEach((z, i) => {
    const label = 'Chat zoom ' + (i + 1);
    if (!isObject(z)) { errors.push(label + ' must be an object.'); return; }
    sourceRange(z.src, z.length, label);
    if (!inside(z.start) || !isFrame(z.length) || z.start + z.length > total) errors.push(label + ': range must be inside the video.');
    if (z.crop != null) {
      const { left, right, top, bottom } = z.crop;
      if (![left, right, top, bottom].every((n) => Number.isFinite(n) && n >= 0) || left + right >= 100 || top + bottom >= 100) {
        errors.push(label + ': crop percentages must be non-negative and each pair must add up to less than 100.');
      }
    }
  });
  list(e.sfx, 'Sound effects').forEach((s, i) => {
    if (!isObject(s) || !inside(s.at)) errors.push('Sound effect ' + (i + 1) + ': start must be a whole frame before the end of the video.');
  });
  if (e.cta != null && (!isObject(e.cta) || !inside(e.cta.from))) errors.push('Call to action must start on a whole frame before the end of the video.');

  if (e.bgm != null && e.bgm !== false) {
    const file = typeof e.bgm === 'string' ? e.bgm : e.bgm.file;
    if (!isFile(file)) errors.push('Background music must point to an existing file.');
    if (e.bgm.volume != null && (!Number.isFinite(e.bgm.volume) || e.bgm.volume < 0)) errors.push('Background music volume must be non-negative.');
  }
  errors.push(...coverProblems(e.cover, seconds, requireCover));
  if (e.loudness != null && e.loudness !== false && (!Number.isFinite(e.loudness) || e.loudness < -70 || e.loudness > -5)) {
    errors.push('Loudness must be false or a number from -70 to -5 LUFS.');
  }

  const yt = e.youtube || {};
  if (!isText(yt.title)) warnings.push('No YouTube title yet.');
  if (typeof yt.title === 'string' && yt.title.length > 100) errors.push('YouTube title is over 100 characters.');
  if (typeof yt.description === 'string' && yt.description.length > 5000) errors.push('YouTube description is over 5000 characters.');
  if (yt.tags != null && (!Array.isArray(yt.tags) || !yt.tags.every((tag) => typeof tag === 'string'))) {
    errors.push('YouTube tags must be a list of text values.');
  }
  return { ok: errors.length === 0, errors, warnings, totalSec: Number(totalSec.toFixed(2)), clips: clips.length };
}

module.exports = { validate, coverProblems };

if (require.main === module) {
  const { project } = require('./lib.cjs');
  const p = project(process.argv[2]);
  const requireCover = process.argv.includes('--require-cover');
  let sourceSeconds;
  if (requireCover && isFile(p.edit.source)) {
    const { probeMedia } = require('./media-probe.cjs');
    const media = probeMedia(p.edit.source);
    if (!media.video || !(media.duration > 0)) throw new Error('Source is not a playable video.');
    sourceSeconds = media.duration;
  }
  const r = validate(p.edit, { requireCover, sourceSeconds });
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  else {
    console.log('Checking "' + p.name + '" — ' + r.clips + ' clips, ' + r.totalSec + 's');
    r.errors.forEach((m) => console.log('  ✖ ' + m));
    r.warnings.forEach((m) => console.log('  ⚠ ' + m));
    if (r.ok && !r.warnings.length) console.log('  ✔ Everything looks good.');
    if (!r.ok) console.log(r.errors.length + ' problem(s) must be fixed before rendering.');
  }
  if (!r.ok) process.exitCode = 1;
}
