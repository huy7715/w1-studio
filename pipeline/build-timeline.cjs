// Build the edited FilmCraft timeline from projects/<name>/edit.json.
// Layout template: vertical Short, gameplay on top, facecam + kill counter panel below.
const fs = require('node:fs');
const path = require('node:path');
const { project, filmcraft, wavSeconds } = require('./lib.cjs');

const p = project(process.argv[2]);
const e = p.edit;
if (e.style === 'fullscreen') {
  require('./build-fullscreen.cjs')(process.argv[2]);
  process.exit(0);
}
const seq = { width: 1080, height: 1920, fps: 30, ...e.sequence };
const tick = Math.round(254016000000 / seq.fps);
const ticks = (f) => f * tick;
const theme = { accent: '#6FF2C4', text: '#EDF8F5', muted: '#9CB6BD', highlight: '#FFD584', background: '#0A1620', font: 'Arial', ...e.theme };
const col = (v) => theme[v] ?? v;
const L = e.layout;
const useCam = !!L.cam && L.cam.enabled !== false;
const cmd = (id, params) => ({ id, params });
const at = (frame) => ({ frame });
const duration = Math.max(...e.clips.map((c) => c.start + c.length));
const W = seq.width, H = seq.height, cx = W / 2;
console.log(`Timeline: ${duration} frames (${(duration / seq.fps).toFixed(2)}s) at ${W}x${H}`);

// Audio cues: sound effects on A3, voice-over on A2, source audio on A1.
const cues = [
  ...(e.sfx || []).map((s) => ({ file: path.join(p.media, `FX ${s.sound}.wav`), at: s.at, track: 'A3' })),
  ...(e.voiceover?.lines || []).map((l) => ({ file: path.join(p.media, `VO ${l.name}.wav`), at: l.at, track: 'A2' })),
];
const files = [...new Set(cues.map((c) => c.file))];
for (const f of files) if (!fs.existsSync(f)) throw new Error('Missing audio (run: .\\yt.ps1 sound ' + p.name + '): ' + f);

const place = (track, clip, sound) => cmd('timeline.place', {
  item: 1, track, audioTrack: 'A1', video: true, audio: sound,
  frame: clip.start, sourceIn: at(clip.src), duration: at(clip.length),
});
const rect = (x, y, w, h, target) => cmd('graphics.newRectangle', { position: [x, y], size: [w, h], ...target });
const words = (text, x, y, size, target) => cmd('graphics.newText', { text, position: [x, y], font: theme.font, fontStyle: 'Bold', size, ...target });
const timing = (a, b) => ({ time: ticks(a), seconds: (b - a) / seq.fps });

const headlines = e.headlines || [];
const counter = e.counter?.steps?.length ? e.counter : null;
const steps = counter ? counter.steps : [];

// 1) Layout: import, sequence, footage, graphics clips.
const layout = [
  cmd('file.import', { paths: [e.source, ...files] }),
  cmd('file.newSequence', { name: e.title || p.name, width: W, height: H, fps: seq.fps, video: 8, audio: 3 }),
];
const placeAt = e.clips.map((clip) => {
  const i = layout.length;
  layout.push(place('V2', clip, true));
  if (useCam) layout.push(place('V4', clip, false));
  return i;
});
const iBg = layout.length; layout.push(rect(cx, H / 2, W, H, { track: 0, ...timing(0, duration) }));
const iMatte = layout.length; layout.push(rect(cx, 194, W, 388, { track: 2, ...timing(0, duration) }));
const iHead = layout.length;
for (const h of headlines) {
  layout.push(words(h.text, cx, h.y ?? 318, h.size ?? 95, { track: h.alt ? 5 : 4, newClip: true, ...timing(h.from, h.to) }));
}
const iCount = layout.length;
for (const [a, b, n] of steps) layout.push(words(`${n} / ${counter.total}`, 530, 1522, 86, { track: 6, newClip: true, ...timing(a, b) }));
const iCta = e.cta?.text ? layout.length : -1;
if (iCta >= 0) layout.push(words(e.cta.text, cx, e.cta.y ?? 1664, e.cta.size ?? 41, { track: 7, newClip: true, ...timing(e.cta.from, duration) }));

const r = filmcraft('01-layout', layout, { dir: p.build, save: p.stage });
if (r[0].errors?.length) throw new Error(JSON.stringify(r[0].errors));
const [sourceId, ...cueIds] = r[0].items;
if (sourceId !== 1 || cueIds.length !== files.length) throw new Error('Unexpected media import: ' + JSON.stringify(r[0]));
const footage = e.clips.map((clip, i) => {
  const k = placeAt[i];
  const [game, audio] = r[k].clips;
  return { clip, game, audio, cam: useCam ? r[k + 1].clips[0] : null };
});
const bg = r[iBg], matte = r[iMatte];
const headers = r.slice(iHead, iHead + headlines.length);
const countGraphics = r.slice(iCount, iCount + steps.length);
const cta = iCta >= 0 ? r[iCta] : null;

// 2) Effects: framing, crops, gain, keyframes, sound cues, panel decorations.
const param = (clip, effect, name, value, frame) => cmd('effects.setParam', {
  clip, effect, param: name, value, ...(frame === undefined ? {} : { time: ticks(frame), keyframe: true }),
});
const effects = [];
function frameClip(clipId, spec, anchor) {
  effects.push(param(clipId, 'motion', 'scale', spec.scale), param(clipId, 'motion', 'position', spec.position), param(clipId, 'motion', 'anchor', anchor));
  if (spec.crop) {
    effects.push(cmd('effects.apply', { clips: [clipId], effect: 'crop' }));
    for (const [side, v] of Object.entries(spec.crop)) effects.push(param(clipId, 3, side, v));
  }
}
for (const { clip, game, audio, cam } of footage) {
  frameClip(game, L.game, [clip.x ?? L.game.anchor[0], L.game.anchor[1]]);
  if (cam) frameClip(cam, L.cam, L.cam.anchor);
  if (clip.gainDb != null) effects.push(cmd('clip.audioGain', { clips: [audio], mode: 'set', db: clip.gainDb }));
  const keys = clip.keys || {};
  for (const prop of ['scale', 'position', 'anchor']) for (const [f, v] of keys[prop] || []) effects.push(param(game, 'motion', prop, v, f));
  for (const [f, v] of keys.volume || []) effects.push(param(audio, 'volume', 'level', v, f));
}
const sounds = cues.map((c) => cmd('timeline.place', {
  item: cueIds[files.indexOf(c.file)], track: c.track, video: false, audio: true,
  frame: c.at, duration: { seconds: Math.floor(wavSeconds(c.file) * 1000) / 1000 },
}));
const styles = [], layers = [];
const fill = (c) => ({ fill: true, fill_color: col(c) });
const type = (c, align = 'center', tracking = 0) => ({ fill_color: col(c), align, tracking });
const add = (action, props) => { layers.push(action); styles.push(props); };
const bar = (clip, x, y, w, h, c) => add(rect(x, y, w, h, { clip }), fill(c));
const label = (clip, t, x, y, s, c, align, tracking) => add(words(t, x, y, s, { clip }), type(c, align, tracking));
const m = matte.clip;
bar(m, 540, 1613, 1080, 614, 'background');
bar(m, 540, 393, 1080, 5, '#17433F');
bar(m, 540, 393, 140, 5, 'accent');
bar(m, 540, 1305, 1080, 4, '#17433F');
if (useCam) {
  bar(m, 302, 1497, 326, 202, '#1A534D');
  bar(m, 698, 1497, 390, 202, '#112530');
  bar(m, 508, 1497, 5, 202, '#1D5550');
}
if (e.labels?.top) label(m, e.labels.top, 540, 161, 44, 'accent', 'center', 90);
if (e.labels?.corner) label(m, e.labels.corner, 149, 1385, 35, 'muted', 'left', 90);
if (counter?.label) label(m, counter.label, 532, 1456, 35, 'muted', 'left', 44);
countGraphics.forEach(({ clip }, i) => {
  const n = steps[i][2];
  for (let k = 0; k < counter.total; k++) bar(clip, 557 + k * 64, 1553, 50, 9, n === counter.total ? 'highlight' : n > k ? 'accent' : '#27424C');
});
const details = filmcraft('02-effects', [...effects, ...sounds, ...layers], { dir: p.build, read: p.stage, save: p.stage });
const customLayers = details.slice(effects.length + sounds.length);

// 3) Finish: colours, text styles, pop-in animations, markers.
const style = (clip, layer, props, frame) => cmd('graphics.set', {
  clip, layer, props, ...(frame === undefined ? {} : { time: ticks(frame), keyframe: true }),
});
const finish = [style(bg.clip, bg.layer, fill('background')), style(matte.clip, matte.layer, fill('background'))];
if (cta) finish.push(style(cta.clip, cta.layer, type('muted', 'center', 50)));
headers.forEach(({ clip, layer }, i) => {
  const h = headlines[i];
  finish.push(style(clip, layer, { ...type(h.color ?? 'text', 'center', h.tracking ?? 0), stroke: true, stroke_color: col('background'), stroke_width: 3 }));
  if (h.pop) {
    const [a, b] = h.pop === 'big' ? [81, 107] : [91, 101];
    finish.push(style(clip, layer, { scale: a }, h.from), style(clip, layer, { scale: b }, h.from + 4), style(clip, layer, { scale: 100 }, h.from + 8));
  }
});
countGraphics.forEach(({ clip, layer }, i) => finish.push(style(clip, layer, type(steps[i][2] === counter.total ? 'highlight' : 'text', 'left', 25))));
customLayers.forEach(({ clip, layer }, i) => finish.push(style(clip, layer, styles[i])));
for (const [f, n] of e.markers || []) finish.push(cmd('markers.add', { target: 'program', time: ticks(f), name: n }));
filmcraft('03-finish', finish, { dir: p.build, read: p.stage, save: p.fcproj });
console.log('Timeline saved: ' + p.fcproj);
