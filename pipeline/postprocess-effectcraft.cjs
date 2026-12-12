// EffectCraft Meme VFX + Timed SFX Post-Processor for W1 Studio (Daily News & Shorts)
// Usage (module):
//   const { applyEffectCraftMemePass } = require('./postprocess-effectcraft.cjs');
//   applyEffectCraftMemePass({ inputMp4, outputMp4, projectDir, cfg, news });
// Usage (CLI):
//   node pipeline/postprocess-effectcraft.cjs <input.mp4> <output.mp4> [--project-dir <dir>] [--dry-run]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function loadConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'studio.config.json'), 'utf8'));
}

function parseSrtTime(ts) {
  const m = String(ts).trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

function parseSrt(srtPath) {
  if (!srtPath || !fs.existsSync(srtPath)) return [];
  const raw = fs.readFileSync(srtPath, 'utf8').replace(/\r\n/g, '\n');
  const blocks = raw.split(/\n\n+/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 3) continue;
    const tm = lines[1].match(/(.+?)\s*-->\s*(.+)/);
    if (!tm) continue;
    const start = parseSrtTime(tm[1]);
    const end = parseSrtTime(tm[2]);
    const text = lines.slice(2).join(' ').trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

function probeVideo(ffprobe, filePath) {
  const out = execFileSync(ffprobe, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,width,height',
    '-show_entries', 'format=duration',
    '-of', 'json',
    filePath,
  ], { encoding: 'utf8' });
  const data = JSON.parse(out);
  const vStream = (data.streams || []).find((s) => s.codec_type === 'video');
  const aStream = (data.streams || []).find((s) => s.codec_type === 'audio');
  return {
    width: vStream ? Number(vStream.width) : 1080,
    height: vStream ? Number(vStream.height) : 1920,
    hasAudio: Boolean(aStream),
    duration: Number((data.format && data.format.duration) || 0),
  };
}

function walkFiles(dir, acc = []) {
  if (!dir || !fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, acc);
    else acc.push(full);
  }
  return acc;
}

function buildSfxIndex(cfg) {
  const dirs = [
    path.join(cfg.root, 'tools', 'valo-highlight-pack', 'sfx'),
    path.join(cfg.root, 'tools', 'sfx'),
  ];
  const map = new Map();
  for (const d of dirs) {
    for (const full of walkFiles(d)) {
      const base = path.basename(full).toLowerCase();
      if (!map.has(base)) map.set(base, full);
    }
  }
  return (name) => map.get(String(name).toLowerCase()) || null;
}

// Meme reaction presets matched against Vietnamese gaming news keywords
const KEYWORD_RULES = [
  {
    id: 'voice_toxic',
    pattern: /voice\s*chat|toxic|drama|cấm|ban\s*acc|khóa\s*acc|chửi|căng|nerf\s*nặng|tranh\s*cãi/i,
    title: 'RIP TAI ANH EM!!',
    sub: 'CHUẨN BỊ TINH THẦN BÍP BÍP',
    bg: '#E63946',
    fg: '#FFFFFF',
    vfx: ['shake', 'zoom', 'glitch', 'rgb', 'flash'],
    sfx: [
      { file: 'FX vine_boom.wav', offset: 0.0, vol: 0.45 },
      { file: 'FX censor_beep.wav', offset: 0.85, vol: 0.30 },
    ],
  },
  {
    id: 'wallet_burn',
    pattern: /chợ\s*đêm|night\s*market|skin|giảm\s*giá|sale|gacha|nạp|giá\s*bán|đắt|mua\s*ngay|bundle/i,
    title: 'CHÁY VÍ RỒI ANH EM!',
    sub: 'CỨU CÁI VÍ TRƯỚC KHI QUÁ MUỘN',
    bg: '#D97706',
    fg: '#FFFFFF',
    vfx: ['shake', 'zoom', 'rgb', 'glow', 'flash'],
    sfx: [
      { file: 'FX coin.wav', offset: 0.0, vol: 0.50 },
      { file: 'rea_peak_meme_appear_ding.wav', offset: 0.60, vol: 0.45 },
    ],
  },
  {
    id: 'red_alert',
    pattern: /bắt\s*buộc|lưu\s*ý|cảnh\s*báo|anti[\s-]*cheat|tpm|secure\s*boot|bios|sập|lỗi\s*nặng|hack|cheat/i,
    title: 'BÁO ĐỘNG ĐỎ: LƯU Ý GẤP!',
    sub: 'ĐỌC KỸ KẺO ĐỨNG NGOÀI GAME',
    bg: '#B91C1C',
    fg: '#FFE600',
    vfx: ['shake', 'zoom', 'glitch', 'rgb', 'siren'],
    sfx: [
      { file: 'FX warning_siren.wav', offset: 0.0, vol: 0.28 },
      { file: 'FX bonk.wav', offset: 2.2, vol: 0.52 },
    ],
  },
  {
    id: 'gta6_hype',
    pattern: /gta\s*6|grand\s*theft\s*auto\s*6/i,
    title: 'GTA 6 BEFORE GTA 6!!',
    sub: 'SIÊU BOM TẤN ĐÃ XUẤT HIỆN',
    bg: '#6D28D9',
    fg: '#FFE600',
    vfx: ['shake', 'zoom', 'glitch', 'rgb', 'glow', 'flash'],
    sfx: [
      { file: 'sangtraan_gta6_logo_reveal.wav', offset: 0.0, vol: 0.48 },
      { file: 'sangtraan_gta_panel_slam_1.wav', offset: 0.80, vol: 0.45 },
    ],
  },
  {
    id: 'awards_hype',
    pattern: /game\s*awards|bom\s*tấn|siêu\s*phẩm|goty|trao\s*giải|chung\s*kết|vô\s*địch|trailer\s*mới/i,
    title: 'SIÊU BOM TẤN ĐỔ BỘ!!',
    sub: 'HÓNG ĐỨNG NGỒI KHÔNG YÊN',
    bg: '#6D28D9',
    fg: '#FFE600',
    vfx: ['shake', 'zoom', 'rgb', 'glow', 'flash'],
    sfx: [
      { file: 'sangtraan_gta_panel_slam_1.wav', offset: 0.0, vol: 0.48 },
      { file: 'rea_peak_meme_appear_ding.wav', offset: 0.55, vol: 0.42 },
    ],
  },
  {
    id: 'free_buff',
    pattern: /miễn\s*phí|free|tặng\s*quà|buff\s*mạnh|tăng\s*sức\s*mạnh|quà\s*khủng|sự\s*kiện/i,
    title: 'KÈO THƠM ANH EM ƠI!',
    sub: 'VÀO GAME HỐT NGAY KẺO LỠ',
    bg: '#059669',
    fg: '#FFFFFF',
    vfx: ['zoom', 'rgb', 'glow'],
    sfx: [
      { file: 'FX coin.wav', offset: 0.0, vol: 0.48 },
      { file: 'rea_peak_ragecomic_pop.wav', offset: 0.45, vol: 0.45 },
    ],
  },
];

function planMemeBeats({ cues, duration, news }) {
  // 1. Allow manual override via news.memeBeats in news.json
  if (news && Array.isArray(news.memeBeats) && news.memeBeats.length > 0) {
    return news.memeBeats;
  }

  const beats = [];
  const usedRules = new Set();

  // Intro hook beat (~1.2s - 3.0s)
  if (duration > 5) {
    beats.push({
      id: 'intro_hook',
      tIn: 1.25,
      tOut: Math.min(3.05, duration - 1),
      title: 'TIN CỰC NÓNG!!',
      sub: 'BÁM CHẶT GHẾ ANH EM ƠI',
      bg: '#D92638',
      fg: '#FFFFFF',
      vfx: ['shake', 'zoom', 'rgb', 'flash'],
      sfx: [{ file: 'FX vine_boom.wav', offset: 0.0, vol: 0.45 }],
    });
  }

  // Scan SRT cues (skipping first 4s intro and last 2.2s outro) for keyword-triggered meme beats
  let lastBeatTime = 3.5;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.start < 5.0 || cue.start > duration - 2.6) continue;
    if (cue.start - lastBeatTime < 4.0) continue;

    // Combine current cue + next cue text for multi-line phrases
    const windowText = cue.text + (cues[i + 1] ? ' ' + cues[i + 1].text : '');
    let matched = null;
    for (const rule of KEYWORD_RULES) {
      if (usedRules.has(rule.id)) continue;
      if (rule.pattern.test(windowText)) {
        matched = rule;
        break;
      }
    }
    if (!matched) continue;

    usedRules.add(matched.id);
    const beatDur = matched.id === 'red_alert' ? 4.4 : 2.6;
    const tIn = Number(cue.start.toFixed(2));
    const tOut = Number(Math.min(tIn + beatDur, duration - 1.9).toFixed(2));
    if (tOut - tIn < 1.2) continue;

    beats.push({
      id: matched.id,
      tIn,
      tOut,
      title: matched.title,
      sub: matched.sub,
      bg: matched.bg,
      fg: matched.fg,
      vfx: matched.vfx,
      sfx: matched.sfx,
    });
    lastBeatTime = tOut;
  }

  // Outro CTA beat (last ~2s if caption mentions comment/hóng or video > 10s)
  if (duration > 10) {
    const ctaCue = [...cues].reverse().find((c) => /comment|bình\s*luận|hóng|đăng\s*ký/i.test(c.text));
    const tIn = ctaCue ? Math.max(ctaCue.start, lastBeatTime + 0.2) : Math.max(duration - 2.2, lastBeatTime + 0.2);
    if (tIn < duration - 0.8) {
      beats.push({
        id: 'outro_cta',
        tIn: Number(tIn.toFixed(2)),
        tOut: Number((duration - 0.15).toFixed(2)),
        title: 'COMMENT NGAY BÊN DƯỚI!',
        sub: 'ANH EM HÓNG TIN NÀO NHẤT?',
        bg: '#0284C7',
        fg: '#FFFFFF',
        vfx: ['zoom'],
        sfx: [{ file: 'rea_peak_ragecomic_pop.wav', offset: 0.0, vol: 0.50 }],
      });
    }
  }

  // Ensure no overlapping stamp intervals
  for (let i = 0; i < beats.length - 1; i++) {
    if (beats[i].tOut > beats[i + 1].tIn - 0.15) {
      beats[i].tOut = Number(Math.max(beats[i].tIn + 0.8, beats[i + 1].tIn - 0.15).toFixed(2));
    }
  }

  return beats;
}

function buildEffectCraftCommands({ inputMp4, beats, width, height }) {
  const cmds = [];
  const cx = Math.round(width / 2);
  // Place meme stamps cleanly in the dark gap between News card and Subtitle bar for 9:16 (1080x1920),
  // or lower-third for 16:9.
  const isVertical = height > width;
  const yCenter = isVertical ? Math.round(height * 0.698) : Math.round(height * 0.82);
  const pillW = isVertical ? Math.round(width * 0.80) : Math.round(width * 0.48);
  const pillH = isVertical ? 150.0 : 120.0;
  const titleSize = isVertical ? 48.0 : 40.0;
  const subSize = isVertical ? 25.0 : 21.0;

  // 1. Import base video into a matching comp
  cmds.push({ command: 'file.import', params: { paths: [inputMp4], newComp: true } });

  // 2. Adjustment Layer for procedural VFX impacts
  cmds.push({ command: 'layer.newAdjustment', params: { name: 'Meme VFX Grade' } });
  cmds.push({ command: 'effect.apply', params: { effect: 'ec.vr.digitalglitch' } });
  cmds.push({ command: 'effect.apply', params: { effect: 'ec.vr.chromaticaberrations' } });
  cmds.push({ command: 'effect.apply', params: { effect: 'ec.stylize.glow' } });

  // 3. Red Alert Siren & Impact Flash overlays
  cmds.push({ command: 'layer.newSolid', params: { name: 'Red Alert Flash', color: '#FF1A1A', width, height } });
  cmds.push({ command: 'layer.newSolid', params: { name: 'Impact Flash', color: '#FFE8A3', width, height } });

  // 4. Bouncy Meme Popup Stamps
  beats.forEach((b, idx) => {
    const bgName = `BG_${idx}_${b.id}`;
    const txtName = `TXT_${idx}_${b.id}`;
    const subName = `SUB_${idx}_${b.id}`;
    const tIn = b.tIn;
    const tOut = b.tOut;
    const tPop1 = Number((tIn + 0.14).toFixed(3));
    const tPop2 = Number((tIn + 0.26).toFixed(3));
    const tEnd1 = Number(Math.max(tPop2 + 0.1, tOut - 0.18).toFixed(3));
    const tPre = Number(Math.max(0, tIn - 0.03).toFixed(3));

    cmds.push({
      command: 'layer.newShape',
      params: {
        kind: 'rounded',
        name: bgName,
        size: [pillW, pillH],
        fill: b.bg || '#D92638',
        stroke: '#FFFFFF',
        strokeWidth: 5.0,
        position: [cx, yCenter],
      },
    });
    cmds.push({ command: 'effect.apply', params: { effect: 'ec.perspective.dropshadow', layers: [bgName] } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/scale', time: tIn, value: [0, 0, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/scale', time: tPop1, value: [108, 108, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/scale', time: tPop2, value: [100, 100, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/scale', time: tEnd1, value: [100, 100, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/scale', time: tOut, value: [0, 0, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/opacity', time: tPre, value: 0 } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/opacity', time: tIn, value: 95 } });
    cmds.push({ command: 'prop.addKey', params: { layer: bgName, path: 'transform/opacity', time: tOut, value: 0 } });

    cmds.push({
      command: 'layer.newText',
      params: {
        name: txtName,
        text: b.title,
        position: [cx, yCenter - 6],
        size: titleSize,
        fill: b.fg || '#FFFFFF',
        fauxBold: true,
        tracking: 40.0,
        justify: 'center',
      },
    });
    cmds.push({ command: 'effect.apply', params: { effect: 'ec.perspective.dropshadow', layers: [txtName] } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/scale', time: tIn, value: [0, 0, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/scale', time: tPop1, value: [110, 110, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/scale', time: tPop2, value: [100, 100, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/scale', time: tEnd1, value: [100, 100, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/scale', time: tOut, value: [0, 0, 100] } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/opacity', time: tPre, value: 0 } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/opacity', time: tIn, value: 100 } });
    cmds.push({ command: 'prop.addKey', params: { layer: txtName, path: 'transform/opacity', time: tOut, value: 0 } });

    if (b.sub) {
      cmds.push({
        command: 'layer.newText',
        params: {
          name: subName,
          text: b.sub,
          position: [cx, yCenter + 44],
          size: subSize,
          fill: '#FFF5D6',
          fauxBold: true,
          tracking: 60.0,
          justify: 'center',
        },
      });
      cmds.push({ command: 'prop.addKey', params: { layer: subName, path: 'transform/opacity', time: Number((tIn + 0.08).toFixed(3)), value: 0 } });
      cmds.push({ command: 'prop.addKey', params: { layer: subName, path: 'transform/opacity', time: tPop2, value: 100 } });
      cmds.push({ command: 'prop.addKey', params: { layer: subName, path: 'transform/opacity', time: tEnd1, value: 100 } });
      cmds.push({ command: 'prop.addKey', params: { layer: subName, path: 'transform/opacity', time: tOut, value: 0 } });
    }
  });

  return cmds;
}

function wireExpressions({ ec, projFile, baseLayerName, beats, width, height }) {
  const cx = Math.round(width / 2);
  const cy = Math.round(height / 2);
  const timesFor = (flag) => beats.filter((b) => (b.vfx || []).includes(flag)).map((b) => b.tIn);
  const rangesFor = (flag) => beats.filter((b) => (b.vfx || []).includes(flag)).map((b) => [b.tIn, b.tOut]);

  const shakeTimes = JSON.stringify(timesFor('shake'));
  const zoomTimes = JSON.stringify(timesFor('zoom'));
  const glitchTimes = JSON.stringify(timesFor('glitch'));
  const rgbTimes = JSON.stringify(timesFor('rgb'));
  const flashTimes = JSON.stringify(timesFor('flash'));
  const glowRanges = JSON.stringify(rangesFor('glow'));
  const sirenRanges = JSON.stringify(rangesFor('siren'));

  const setExpr = (layer, propPath, val, expr) => {
    const args = ['--project', projFile, '--save', 'set', '-', layer, propPath, String(val)];
    if (expr) args.push('--expression', expr);
    execFileSync(ec, args, { stdio: 'pipe' });
  };

  setExpr(baseLayerName, 'transform/position', `[${cx},${cy},0]`,
    `var beats=${shakeTimes};var amp=0;for(var i=0;i<beats.length;i++){var dt=time-beats[i];if(dt>=0&&dt<0.45){amp=Math.max(amp,24*Math.exp(-dt*8.5));}}[${cx}+amp*Math.sin(time*95),${cy}+amp*Math.cos(time*117),0];`);

  setExpr(baseLayerName, 'transform/scale', '[100,100,100]',
    `var beats=${zoomTimes};var b=0;for(var i=0;i<beats.length;i++){var dt=time-beats[i];if(dt>=0&&dt<0.55){b=Math.max(b,7.5*Math.exp(-dt*7.0));}}[100+b,100+b,100];`);

  setExpr('Meme VFX Grade', 'effects/#1/masterAmplitude', 0,
    `var beats=${glitchTimes};var v=0;for(var i=0;i<beats.length;i++){var dt=time-beats[i];if(dt>=0&&dt<0.42){v=Math.max(v,95*Math.exp(-dt*6.0));}}v;`);
  setExpr('Meme VFX Grade', 'effects/#1/distortionRate', 18, null);

  setExpr('Meme VFX Grade', 'effects/#2/aberrationRed', 0,
    `var beats=${rgbTimes};var v=0;for(var i=0;i<beats.length;i++){var dt=time-beats[i];if(dt>=0&&dt<0.45){v=Math.max(v,28*Math.exp(-dt*7.0));}}v;`);
  setExpr('Meme VFX Grade', 'effects/#2/aberrationBlue', 0,
    `var beats=${rgbTimes};var v=0;for(var i=0;i<beats.length;i++){var dt=time-beats[i];if(dt>=0&&dt<0.45){v=Math.max(v,-28*Math.exp(-dt*7.0));}}v;`);

  setExpr('Meme VFX Grade', 'effects/#3/threshold', 68, null);
  setExpr('Meme VFX Grade', 'effects/#3/radius', 45, null);
  setExpr('Meme VFX Grade', 'effects/#3/intensity', 0,
    `var rs=${glowRanges};var v=0;for(var i=0;i<rs.length;i++){if(time>=rs[i][0]&&time<rs[i][1]){v=Math.max(v,0.55*Math.exp(-(time-rs[i][0])*1.8));}}v;`);

  setExpr('Red Alert Flash', 'transform/opacity', 0,
    `var rs=${sirenRanges};var v=0;for(var i=0;i<rs.length;i++){if(time>=rs[i][0]&&time<=rs[i][1]){v=9+9*Math.sin((time-rs[i][0])*10);}}v;`);

  setExpr('Impact Flash', 'transform/opacity', 0,
    `var beats=${flashTimes};var v=0;for(var i=0;i<beats.length;i++){var dt=time-beats[i];if(dt>=0&&dt<0.25){v=Math.max(v,28*Math.exp(-dt*14));}}v;`);
}

function mixMemeSfx({ ffmpeg, videoMp4, outputMp4, beats, findSfx }) {
  const events = [];
  for (const b of beats) {
    for (const s of b.sfx || []) {
      const resolved = findSfx(s.file);
      if (!resolved) continue;
      const delayMs = Math.max(0, Math.round((b.tIn + (s.offset || 0)) * 1000));
      events.push({ file: resolved, delayMs, vol: s.vol ?? 0.45 });
    }
  }

  if (events.length === 0) {
    fs.copyFileSync(videoMp4, outputMp4);
    return 0;
  }

  const args = ['-y', '-v', 'warning', '-i', videoMp4];
  const filterParts = ['[0:a]volume=1.0[base]'];
  const mixInputs = ['[base]'];

  events.forEach((ev, idx) => {
    const n = idx + 1;
    args.push('-i', ev.file);
    filterParts.push(`[${n}:a]volume=${ev.vol},adelay=${ev.delayMs}|${ev.delayMs}[s${n}]`);
    mixInputs.push(`[s${n}]`);
  });

  filterParts.push(
    `${mixInputs.join('')}amix=inputs=${events.length + 1}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
  );

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '0:v',
    '-map', '[aout]',
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    outputMp4
  );

  execFileSync(ffmpeg, args, { stdio: 'inherit' });
  return events.length;
}

function applyEffectCraftMemePass({ inputMp4, outputMp4, projectDir, cfg = loadConfig(), news = null, dryRun = false }) {
  const ec = cfg.effectcraft;
  if (!ec || !fs.existsSync(ec)) {
    console.warn(`[EffectCraft] Skipping meme VFX pass: effectcraft-cli not found at ${ec}`);
    return { applied: false, reason: 'missing-binary' };
  }

  const srtPath = projectDir ? path.join(projectDir, 'captions.srt') : '';
  const cues = parseSrt(srtPath);
  const info = probeVideo(cfg.ffprobe, inputMp4);
  const beats = planMemeBeats({ cues, duration: info.duration, news });
  const findSfx = buildSfxIndex(cfg);

  if (beats.length === 0) {
    console.log('[EffectCraft] No meme beats planned; skipping pass.');
    return { applied: false, reason: 'no-beats' };
  }

  console.log(`[EffectCraft] Planned ${beats.length} meme VFX beats (${info.width}x${info.height}, ${info.duration.toFixed(1)}s):`);
  for (const b of beats) {
    const sfxNames = (b.sfx || []).map((s) => `${s.file}${findSfx(s.file) ? '' : ' (MISSING)'}`).join(', ');
    console.log(`  - ${b.tIn.toFixed(2)}s..${b.tOut.toFixed(2)}s | "${b.title}" | vfx=[${(b.vfx || []).join(',')}] | sfx=[${sfxNames}]`);
  }

  if (dryRun) {
    return { applied: false, dryRun: true, beats };
  }

  const workDir = path.join(projectDir || path.dirname(outputMp4), 'effectcraft');
  fs.mkdirSync(workDir, { recursive: true });
  const projFile = path.join(workDir, 'meme_vfx.ecproj');
  const cmdsFile = path.join(workDir, 'build_meme.json');
  const vfxMp4 = path.join(workDir, 'vfx_rendered.mp4');

  const cmds = buildEffectCraftCommands({ inputMp4, beats, width: info.width, height: info.height });
  fs.writeFileSync(cmdsFile, JSON.stringify(cmds, null, 2), 'utf8');

  console.log('[EffectCraft] Building .ecproj and wiring procedural expressions...');
  execFileSync(ec, ['--empty', '--save-as', projFile, 'run', '--commands', cmdsFile], { stdio: 'pipe' });

  const baseLayerName = path.basename(inputMp4);
  wireExpressions({ ec, projFile, baseLayerName, beats, width: info.width, height: info.height });

  const ecCfg = (cfg.postProcess && cfg.postProcess.effectcraft) || {};
  const useGpu = ecCfg.gpu !== false;
  const bitrate = String(ecCfg.bitrateKbps || 10000);

  const renderArgs = ['--project', projFile];
  if (useGpu) renderArgs.push('--gpu');
  renderArgs.push('render', '--out', vfxMp4, '--format', 'h264', '--bitrate', bitrate, '--audio', 'auto', '--progress');

  console.log(`[EffectCraft] Rendering VFX video (${useGpu ? 'GPU' : 'CPU'}, ${bitrate} kbps)...`);
  try {
    execFileSync(ec, renderArgs, { stdio: 'inherit' });
  } catch (err) {
    if (useGpu) {
      console.warn('[EffectCraft] GPU render failed, retrying on CPU...');
      const cpuArgs = renderArgs.filter((a) => a !== '--gpu');
      execFileSync(ec, cpuArgs, { stdio: 'inherit' });
    } else {
      throw err;
    }
  }

  console.log('[EffectCraft] Mixing timed meme SFX...');
  const sfxCount = mixMemeSfx({ ffmpeg: cfg.ffmpeg, videoMp4: vfxMp4, outputMp4, beats, findSfx });

  // Validate output stream integrity before returning
  const outInfo = probeVideo(cfg.ffprobe, outputMp4);
  if (!outInfo.duration || outInfo.duration < info.duration * 0.85) {
    throw new Error(`EffectCraft output duration mismatch (${outInfo.duration}s vs ${info.duration}s)`);
  }

  console.log(`[EffectCraft] Meme VFX pass complete (${beats.length} beats, ${sfxCount} SFX) -> ${outputMp4}`);
  return { applied: true, beats, sfxCount, projFile };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const inputMp4 = args[0] ? path.resolve(args[0]) : '';
  const outputMp4 = args[1] ? path.resolve(args[1]) : '';
  const dryRun = args.includes('--dry-run');
  const pdIdx = args.indexOf('--project-dir');
  const projectDir = pdIdx >= 0 && args[pdIdx + 1] ? path.resolve(args[pdIdx + 1]) : path.dirname(inputMp4);

  if (!inputMp4 || !fs.existsSync(inputMp4) || (!outputMp4 && !dryRun)) {
    console.error('Usage: node pipeline/postprocess-effectcraft.cjs <input.mp4> <output.mp4> [--project-dir <dir>] [--dry-run]');
    process.exit(1);
  }

  const newsPath = path.join(projectDir, 'news.json');
  const news = fs.existsSync(newsPath) ? JSON.parse(fs.readFileSync(newsPath, 'utf8')) : null;
  applyEffectCraftMemePass({ inputMp4, outputMp4, projectDir, news, dryRun });
}

module.exports = { applyEffectCraftMemePass, planMemeBeats };
