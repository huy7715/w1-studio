// Full-screen vertical Short builder:
// - V1: full-bleed blurred ambient background (no black/dark-matte bars)
// - V2: full-width sharp gameplay (minimal/no crop)
// - V3: PiP chat-box zoom callouts with pop-in animation + accent frame
const fs = require('node:fs');
const path = require('node:path');
const { project, filmcraft, wavSeconds } = require('./lib.cjs');

module.exports = function buildFullscreen(projectName) {
  const p = project(projectName);
  const e = p.edit;
  const seq = { width: 1080, height: 1920, fps: 30, ...e.sequence };
  const tick = Math.round(254016000000 / seq.fps);
  const ticks = (f) => f * tick;
  const theme = { accent: '#6FF2C4', text: '#EDF8F5', muted: '#9CB6BD', highlight: '#FFD584', background: '#0A1620', font: 'Arial', ...e.theme };
  const col = (v) => theme[v] ?? v;
  const cmd = (id, params) => ({ id, params });
  const at = (frame) => ({ frame });
  const duration = Math.max(...e.clips.map((c) => c.start + c.length));
  const W = seq.width, H = seq.height, cx = W / 2;
  console.log(`Timeline (fullscreen): ${duration} frames (${(duration / seq.fps).toFixed(2)}s) at ${W}x${H}`);

  const cues = [
    ...(e.sfx || []).map((s) => ({ file: path.join(p.media, `FX ${s.sound}.wav`), at: s.at, track: 'A3' })),
    ...(e.voiceover?.lines || []).map((l) => ({ file: path.join(p.media, `VO ${l.name}.wav`), at: l.at, track: 'A2' })),
  ];
  const files = [...new Set(cues.map((c) => c.file))];
  for (const f of files) if (!fs.existsSync(f)) throw new Error('Missing audio (run: .\\yt.ps1 sound ' + p.name + '): ' + f);

  const place = (track, start, src, len, sound) => cmd('timeline.place', {
    item: 1, track, audioTrack: 'A1', video: true, audio: sound,
    frame: start, sourceIn: at(src), duration: at(len),
  });
  const rect = (x, y, w, h, target) => cmd('graphics.newRectangle', { position: [x, y], size: [w, h], ...target });
  const words = (text, x, y, size, target) => cmd('graphics.newText', { text, position: [x, y], font: theme.font, fontStyle: 'Bold', size, ...target });
  const timing = (a, b) => ({ time: ticks(a), seconds: (b - a) / seq.fps });

  const headlines = e.headlines || [];
  const chatZooms = e.chatZooms || [];

  // 1) Layout
  const layout = [
    cmd('file.import', { paths: [e.source, ...files] }),
    cmd('file.newSequence', { name: e.title || p.name, width: W, height: H, fps: seq.fps, video: 9, audio: 3 }),
  ];
  const placeAt = e.clips.map((c) => {
    const i = layout.length;
    layout.push(place('V1', c.start, c.src, c.length, false)); // blurred full-screen bg (track 0)
    layout.push(place('V3', c.start, c.src, c.length, true));  // sharp main gameplay (track 2)
    return i;
  });
  const chatAt = chatZooms.map((z) => {
    const i = layout.length;
    layout.push(place('V5', z.start, z.src, z.length, false)); // PiP chat zoom (track 4)
    return i;
  });

  // Darken scrim over blurred bg so text & gameplay pop
  const iScrim = layout.length; layout.push(rect(cx, H / 2, W, H, { track: 1, ...timing(0, duration) }));
  // PiP chat border frames (track 3, behind V4)
  const iChatFrames = chatZooms.map((z) => {
    const i = layout.length;
    layout.push(rect(z.position?.[0] ?? cx, z.position?.[1] ?? 1440, z.frameSize?.[0] ?? 960, z.frameSize?.[1] ?? 420, { track: 3, ...timing(z.start, z.start + z.length) }));
    return i;
  });
  const iTopLabel = e.labels?.top ? layout.length : -1;
  if (iTopLabel >= 0) layout.push(words(e.labels.top, cx, 165, 40, { track: 8, newClip: true, ...timing(0, duration) }));
  const iHead = layout.length;
  for (const h of headlines) {
    layout.push(words(h.text, cx, h.y ?? 300, h.size ?? 88, { track: h.alt ? 6 : 5, newClip: true, ...timing(h.from, h.to) }));
  }
  const iCta = e.cta?.text ? layout.length : -1;
  if (iCta >= 0) layout.push(words(e.cta.text, cx, e.cta.y ?? 1720, e.cta.size ?? 38, { track: 7, newClip: true, ...timing(e.cta.from, duration) }));

  const r = filmcraft('01-layout', layout, { dir: p.build, save: p.stage });
  if (r[0].errors?.length) throw new Error(JSON.stringify(r[0].errors));
  const [sourceId, ...cueIds] = r[0].items;
  if (sourceId !== 1 || cueIds.length !== files.length) throw new Error('Unexpected media import');

  const footage = e.clips.map((clip, i) => ({
    clip,
    bg: r[placeAt[i]].clips[0],
    game: r[placeAt[i] + 1].clips[0],
    audio: r[placeAt[i] + 1].clips[1],
  }));
  const chatClips = chatZooms.map((z, i) => ({ z, clip: r[chatAt[i]].clips[0] }));
  const scrim = r[iScrim];
  const chatFrames = iChatFrames.map((idx) => r[idx]);
  const topLabel = iTopLabel >= 0 ? r[iTopLabel] : null;
  const headers = r.slice(iHead, iHead + headlines.length);
  const cta = iCta >= 0 ? r[iCta] : null;

  // 2) Effects
  const param = (clip, effect, name, value, frame) => cmd('effects.setParam', {
    clip, effect, param: name, value, ...(frame === undefined ? {} : { time: ticks(frame), keyframe: true }),
  });
  const effects = [];
  const bgScale = e.layout?.bgScale ?? 270;
  const gameScale = e.layout?.game?.scale ?? 92;
  const gamePos = e.layout?.game?.position ?? [cx, 820];
  const gameAnchor = e.layout?.game?.anchor ?? [640, 360];

  for (const { clip, bg, game, audio } of footage) {
    // Full-bleed blurred background
    effects.push(
      param(bg, 'motion', 'scale', bgScale),
      param(bg, 'motion', 'position', [cx, H / 2]),
      param(bg, 'motion', 'anchor', gameAnchor),
      cmd('effects.apply', { clips: [bg], effect: 'gaussian_blur' }),
      param(bg, 3, 'blurriness', 35),
      // Sharp full-frame main gameplay
      param(game, 'motion', 'scale', gameScale),
      param(game, 'motion', 'position', gamePos),
      param(game, 'motion', 'anchor', gameAnchor),
    );
    if (clip.gainDb != null) effects.push(cmd('clip.audioGain', { clips: [audio], mode: 'set', db: clip.gainDb }));
    const keys = clip.keys || {};
    for (const prop of ['scale', 'position', 'anchor']) for (const [f, v] of keys[prop] || []) effects.push(param(game, 'motion', prop, v, f));
    for (const [f, v] of keys.volume || []) effects.push(param(audio, 'volume', 'level', v, f));
  }

  // PiP chat zoom callouts
  for (const { z, clip } of chatClips) {
    const crop = z.crop || { left: 0, right: 63, top: 64, bottom: 11 };
    const pos = z.position || [cx, 1440];
    const anc = z.anchor || [235, 535];
    const targetScale = z.scale || 215;
    effects.push(
      param(clip, 'motion', 'position', pos),
      param(clip, 'motion', 'anchor', anc),
      cmd('effects.apply', { clips: [clip], effect: 'crop' }),
      param(clip, 3, 'left', crop.left),
      param(clip, 3, 'right', crop.right),
      param(clip, 3, 'top', crop.top),
      param(clip, 3, 'bottom', crop.bottom),
      // Pop-in animation
      param(clip, 'motion', 'scale', 40, z.start),
      param(clip, 'motion', 'scale', Math.round(targetScale * 1.06), z.start + 5),
      param(clip, 'motion', 'scale', targetScale, z.start + 9),
    );
  }

  const sounds = cues.map((c) => cmd('timeline.place', {
    item: cueIds[files.indexOf(c.file)], track: c.track, video: false, audio: true,
    frame: c.at, duration: { seconds: Math.floor(wavSeconds(c.file) * 1000) / 1000 },
  }));
  filmcraft('02-effects', [...effects, ...sounds], { dir: p.build, read: p.stage, save: p.stage });

  // 3) Finish
  const style = (clip, layer, props, frame) => cmd('graphics.set', {
    clip, layer, props, ...(frame === undefined ? {} : { time: ticks(frame), keyframe: true }),
  });
  const type = (c, align = 'center', tracking = 0) => ({ fill_color: col(c), align, tracking });
  const finish = [
    style(scrim.clip, scrim.layer, { fill: true, fill_color: '#061018', opacity: 42 }),
  ];
  for (const cf of chatFrames) {
    finish.push(style(cf.clip, cf.layer, { fill: true, fill_color: col('background'), stroke: true, stroke_color: col('accent'), stroke_width: 6 }));
  }
  if (topLabel) finish.push(style(topLabel.clip, topLabel.layer, { ...type('accent', 'center', 90), stroke: true, stroke_color: col('background'), stroke_width: 3 }));
  if (cta) finish.push(style(cta.clip, cta.layer, { ...type('text', 'center', 40), stroke: true, stroke_color: col('background'), stroke_width: 3 }));
  headers.forEach(({ clip, layer }, i) => {
    const h = headlines[i];
    finish.push(style(clip, layer, { ...type(h.color ?? 'text', 'center', h.tracking ?? 0), stroke: true, stroke_color: col('background'), stroke_width: 5 }));
    if (h.pop) {
      const [a, b] = h.pop === 'big' ? [81, 107] : [91, 101];
      finish.push(style(clip, layer, { scale: a }, h.from), style(clip, layer, { scale: b }, h.from + 4), style(clip, layer, { scale: 100 }, h.from + 8));
    }
  });
  for (const [f, n] of e.markers || []) finish.push(cmd('markers.add', { target: 'program', time: ticks(f), name: n }));
  filmcraft('03-finish', finish, { dir: p.build, read: p.stage, save: p.fcproj });
  console.log('Timeline saved: ' + p.fcproj);
};
