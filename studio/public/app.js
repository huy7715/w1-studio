// W1 Studio front-end (vanilla JS, no build step)
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const media = (f) => (f ? `/media?path=${encodeURIComponent(typeof f === 'string' ? f : f.path || '')}&t=${Number.isFinite(f.mtime) ? f.mtime : ''}` : '');

const S = {
  status: null, name: null, data: null, edit: null, dirty: false, tab: 'clips',
  job: null, validation: null, log: [], connected: false,
  undo: [], redo: [], lastEditSnap: null, markIn: null, markOut: null, aiNotes: '',
};
const SFX = [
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
const COLORS = [['highlight', 'Gold'], ['accent', 'Mint'], ['text', 'White']];

// ---------- utils ----------
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status });
  return j;
}
let toastT;
function toast(msg, kind = '') {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast ' + kind;
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), kind === 'err' ? 6000 : 3000);
}
const fps = () => {
  const value = S.edit?.sequence?.fps;
  return Number.isFinite(value) && value > 0 ? value : 30;
};
const f2s = (frame) => (frame || 0) / fps();
const s2f = (seconds) => {
  const frame = Math.round(seconds * fps());
  return seconds >= 0 && Number.isSafeInteger(frame) ? frame : NaN;
};
const frameStep = () => Math.min(9, Math.max(3, Math.ceil(Math.log10(fps())) + 1));
const frameSeconds = (frame) => +f2s(frame).toFixed(frameStep());
function clock(seconds) {
  const scale = 10 ** frameStep();
  const ticks = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * scale);
  const minutes = Math.floor(ticks / (60 * scale));
  const remainder = (ticks % (60 * scale) / scale).toFixed(frameStep());
  const [whole, fraction] = remainder.split('.');
  return minutes + ':' + whole.padStart(2, '0') + '.' + (fraction.replace(/0+$/, '') || '0');
}
function parseClock(value) {
  const text = String(value).trim().replace(',', '.');
  if (!/^(?:\d+|\d+(?::\d{1,2})?:\d{2})(?:\.\d+)?$/.test(text)) return NaN;
  const parts = text.split(':').map(Number);
  if (parts.slice(1).some((n) => n >= 60)) return NaN;
  const seconds = parts.reduce((sum, n) => sum * 60 + n, 0);
  return Number.isFinite(seconds) ? seconds : NaN;
}
const totalFrames = () => (S.edit.clips || []).reduce((m, c) => Math.max(m, c.start + c.length), 0);

// ---------- status & sidebar ----------
async function loadStatus() {
  S.status = await api('GET', '/api/status');
  $('#rootPath').textContent = S.status.root;
  const dot = $('#keyDot');
  if (dot) dot.classList.toggle('ok', !!S.status.geminiConfigured);
  renderSidebar();
}
function isLandscape(edit) {
  return (edit?.sequence?.width ?? 1080) > (edit?.sequence?.height ?? 1920);
}
window.isLandscape = isLandscape;

function renderSidebar() {
  const list = $('#projectList');
  const ps = S.status.projects;
  if (!ps.length) { list.innerHTML = '<p class="hint">No projects yet. Click “New video” to start.</p>'; return; }
  const label = { done: 'Finished', storyboard: 'Previewed', draft: 'Draft' };
  list.innerHTML = ps.map((p) => `
    <div class="project ${p.name === S.name ? 'active' : ''}" data-name="${esc(p.name)}">
      <div class="pname">${esc(p.name)}</div>
      <div class="pmeta"><span class="badge">${p.isLandscape ? '16:9' : '9:16'}</span><span class="badge ${p.state}">${label[p.state]}</span>${p.seconds ? `<span>${p.seconds.toFixed(0)}s</span>` : ''}
      ${p.problems ? `<span class="badge err">${p.problems} to fix</span>` : ''}</div>
    </div>`).join('');
  $$('.project', list).forEach((el) => el.onclick = () => openProject(el.dataset.name));
}

// ---------- project ----------
let projectRequest = 0;
let editGeneration = 0;
async function openProject(name, keepTab = false) {
  if (window.dailyNewsLeave && !window.dailyNewsLeave()) return;
  if (window.livestreamLeave && !window.livestreamLeave()) return;
  if (S.dirty && !confirm('You have unsaved changes. Discard them and open the saved version?')) return;
  const request = ++projectRequest;
  const currentName = S.name;
  const generation = editGeneration;
  try {
    const d = await api('GET', '/api/projects/' + encodeURIComponent(name));
    if (request !== projectRequest || S.name !== currentName) return;
    if (editGeneration !== generation) {
      toast('Project kept open because you made changes while loading.');
      return;
    }
    S.name = d.name; S.data = d; S.edit = d.edit; S.validation = d.validation; S.dirty = false; S.aiNotes = d.aiNotes || '';
    S.undo = []; S.redo = []; S.lastEditSnap = JSON.stringify(d.edit);
    S.markIn = null; S.markOut = null;
    if (!keepTab) S.tab = d.files.video ? 'make' : 'clips';
    location.hash = d.name;
    renderSidebar(); renderProject();
  } catch (error) {
    if (request === projectRequest) toast('Could not open the project: ' + error.message, 'err');
  }
}
async function refreshFiles() {
  if (!S.name) return;
  const data = S.data;
  const revision = data.revision;
  const d = await api('GET', '/api/projects/' + encodeURIComponent(S.name));
  if (data !== S.data || data.revision !== revision) return;
  data.files = d.files;
  data.snapshots = d.snapshots;
  data.highlights = d.highlights;
  data.storyboardMeta = d.storyboardMeta;
  data.aiDraft = d.aiDraft;
  if (S.aiNotes === data.aiNotes) S.aiNotes = d.aiNotes || '';
  data.aiNotes = d.aiNotes;
  if (!S.dirty) {
    S.edit = d.edit;
    S.validation = d.validation;
    data.revision = d.revision;
  }
  renderProject();
}

function markDirty(skipHistory = false) {
  editGeneration++;
  if (!skipHistory && S.edit) {
    const cur = JSON.stringify(S.edit);
    if (S.lastEditSnap && S.lastEditSnap !== cur) {
      S.undo.push(S.lastEditSnap);
      if (S.undo.length > 40) S.undo.shift();
      S.redo = [];
    }
    S.lastEditSnap = cur;
  }
  S.dirty = true;
  updateSaveState();
  scheduleValidate();
}
function doUndo() {
  if (!S.undo.length || projectBusy()) return;
  S.redo.push(JSON.stringify(S.edit));
  const prev = S.undo.pop();
  S.edit = JSON.parse(prev);
  S.lastEditSnap = prev;
  markDirty(true);
  renderProject();
  toast('Undone (Ctrl+Z)', 'ok');
}
function doRedo() {
  if (!S.redo.length || projectBusy()) return;
  S.undo.push(JSON.stringify(S.edit));
  const next = S.redo.pop();
  S.edit = JSON.parse(next);
  S.lastEditSnap = next;
  markDirty(true);
  renderProject();
  toast('Redone (Ctrl+Y)', 'ok');
}
let valT;
let validationRequest = 0;
function scheduleValidate() {
  clearTimeout(valT);
  const request = ++validationRequest;
  valT = setTimeout(async () => {
    if (!S.connected || !S.data) return;
    const data = S.data;
    try {
      const validation = await api('POST', '/api/validate', S.edit);
      if (data !== S.data || request !== validationRequest) return;
      S.validation = validation;
      renderProblems();
      updateJobButtons();
    } catch (error) {
      if (S.connected && data === S.data && request === validationRequest) toast(error.message, 'err');
    }
  }, 400);
}

async function save(quiet) {
  if (!S.name || !S.connected || S.data.writing) return false;
  const data = S.data;
  const name = S.name;
  const submitted = JSON.stringify(S.edit);
  data.writing = true;
  updateSaveState();
  try {
    const r = await api('PUT', '/api/projects/' + encodeURIComponent(name) + '/edit', {
      edit: JSON.parse(submitted), expectedRevision: data.revision,
    });
    if (S.data !== data) return false;
    data.revision = r.revision;
    data.snapshots = r.snapshots;
    S.dirty = JSON.stringify(S.edit) !== submitted;
    if (!S.dirty) { S.validation = r.validation; renderProblems(); }
    if (!quiet) toast(S.dirty ? 'Saved. You have newer changes to save.' : 'Saved ✓ (backup kept in History)', 'ok');
    loadStatus().catch(() => {});
    return !S.dirty;
  } catch (error) {
    if (S.data === data) toast('Could not save: ' + error.message, 'err');
    return false;
  } finally {
    data.writing = false;
    if (S.data === data) updateSaveState();
  }
}

function jobBusy() { return S.job?.status === 'running' || S.job?.status === 'cancelling'; }
function projectBusy() {
  return jobBusy() && S.job.project?.toLowerCase() === S.name?.toLowerCase();
}
function updateSaveState() {
  const el = $('#saveState');
  if (!el) return;
  el.textContent = S.data.writing ? 'Saving…' : projectBusy() ? 'Editing paused while this task runs' :
    S.dirty ? '● Unsaved changes' : 'All changes saved';
  el.className = 'save-state' + (S.dirty ? ' dirty' : '');
  $('#saveBtn').disabled = !S.dirty || !S.connected || S.data.writing || projectBusy();
  const ub = $('#undoBtn'), rb = $('#redoBtn');
  if (ub) ub.disabled = !S.undo.length || projectBusy();
  if (rb) rb.disabled = !S.redo.length || projectBusy();
  $$('[data-restore]').forEach((btn) => btn.disabled = !S.connected || S.data.writing || projectBusy());
}

function renderProject() {
  const e = S.edit, f = S.data.files;
  const tabs = [['clips', 'Clips'], ['text', 'Text & voice'], ['publish', 'Cover & YouTube'], ['make', 'Preview & make video'], ['history', 'History'], ['timeline', 'Timeline']];
  const land = isLandscape(e);
  $('#main').innerHTML = `
    <div class="phead">
      <div><h1>${esc(S.name)}</h1><div class="sub">${esc((e.youtube && e.youtube.title) || e.title || '')}</div></div>
      <span class="spacer"></span>
      <button class="btn ghost small" id="toggleFormatBtn" title="Chuyển giữa Short 9:16 và Video dài 16:9">${land ? '📺 16:9 Video dài' : '📱 9:16 Short'}</button>
      <span id="saveState" class="save-state"></span>
      <button class="btn ghost small" id="undoBtn" title="Undo (Ctrl+Z)">↶ Undo</button>
      <button class="btn ghost small" id="redoBtn" title="Redo (Ctrl+Y)">↷ Redo</button>
      <button class="btn primary" id="saveBtn">Save</button>
      <button class="btn ghost" id="openFolder">Open folder</button>
      <button class="btn danger" id="deleteProj">Delete</button>
    </div>
    ${e._status && /draft/i.test(e._status) ? `<div class="banner"><span>This new project still contains <b>example content</b> from the template. Clear it to start from scratch.</span><span class="spacer"></span><button class="btn small" id="clearExample">Clear example content</button><button class="btn small ghost" id="keepExample">Keep</button></div>` : ''}
    <div class="tabs">${tabs.map(([k, l], i) => `<button data-tab="${k}" class="${S.tab === k ? 'active' : ''}"><span class="num">${i + 1}</span>${l}</button>`).join('')}</div>
    <div id="problems"></div>
    <div id="tabBody"></div>`;
  $$('.tabs button[data-tab]').forEach((b) => b.onclick = () => { S.tab = b.dataset.tab; renderProject(); });
  $('#undoBtn').onclick = doUndo;
  $('#redoBtn').onclick = doRedo;
  $('#toggleFormatBtn').onclick = () => {
    const toLand = !isLandscape(e);
    if (!confirm(toLand
      ? 'Chuyển project sang Video dài 16:9 (1920×1080, không giới hạn 3 phút)?'
      : 'Chuyển project sang Short 9:16 (1080×1920, tối đa 3 phút)?')) return;
    recordUndo();
    e.sequence = toLand ? { width: 1920, height: 1080, fps: e.sequence?.fps || 60 } : { width: 1080, height: 1920, fps: e.sequence?.fps || 30 };
    if (e.cover) e.cover.formats = toLand ? ['landscape'] : ['vertical'];
    markDirty();
    renderProject();
  };
  $('#saveBtn').onclick = () => save();
  $('#openFolder').onclick = () => api('POST', '/api/open', { path: f.video ? f.outputDir : f.projectDir }).catch((err) => toast(err.message, 'err'));
  $('#deleteProj').onclick = () => openDeleteDialog();
  const ce = $('#clearExample');
  if (ce) {
    ce.onclick = () => {
      if (!confirm('Remove the example clips, headlines and voice lines?')) return;
      Object.assign(e, { clips: [], headlines: [], chatZooms: [], sfx: [], voiceover: { voice: (e.voiceover && e.voiceover.voice) || 'Minh Quân', lines: [] } });
      delete e.cta; delete e._status; delete e.layout; e.style = 'fullscreen';
      e.youtube = { title: '', description: '', tags: [] };
      markDirty(); renderProject();
    };
    $('#keepExample').onclick = () => { delete e._status; markDirty(); renderProject(); };
  }
  ({ clips: tabClips, text: tabText, publish: tabPublish, make: tabMake, history: tabHistory, timeline: tabTimeline })[S.tab]();
  updateSaveState(); renderProblems();
}

function renderProblems() {
  const el = $('#problems'); if (!el || !S.validation) return;
  const v = S.validation;
  if (S.tab === 'make' || S.tab === 'history') { el.innerHTML = ''; return; }
  if (!v.errors.length && !v.warnings.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="card"><h2>${v.errors.length ? `⚠ ${v.errors.length} thing(s) to fix before making the video` : 'Suggestions'}</h2>
    <ul class="problems">${v.errors.map((m) => `<li class="err">✖ ${esc(m)}</li>`).join('')}${v.warnings.map((m) => `<li class="warn">⚠ ${esc(m)}</li>`).join('')}</ul></div>`;
}

// ---------- timeline helpers ----------
// Keep points with their clip and map only the portions of intervals that survive.
function editClips(change) {
  const e = S.edit;
  const oldTotal = totalFrames();
  const oldClips = e.clips.map((clip) => ({ clip, start: clip.start, length: clip.length }));
  change(e.clips);
  let newTotal = 0;
  for (const clip of e.clips) {
    clip.start = newTotal;
    newTotal += clip.length;
  }
  const retained = new Set(e.clips);
  const spans = oldClips.filter(({ clip }) => retained.has(clip)).map(({ clip, start, length }) => ({
    from: start, to: start + Math.min(length, clip.length), dest: clip.start,
  }));
  const movePoints = (list) => list.flatMap((item) => {
    const span = spans.find(({ from, to }) => item.at >= from && item.at < to);
    return span ? [{ ...item, at: span.dest + item.at - span.from }] : [];
  });
  const moveRanges = (list, zoom) => list.flatMap((item) => {
    const start = zoom ? item.start : item.from;
    const end = zoom ? start + item.length : item.to;
    const parts = spans.flatMap(({ from, to, dest }) => {
      const begin = Math.max(from, start);
      const finish = Math.min(to, end);
      return begin < finish ? [{ start: dest + begin - from, length: finish - begin, offset: begin - start }] : [];
    }).sort((left, right) => left.start - right.start);
    const merged = [];
    for (const part of parts) {
      const last = merged.at(-1);
      if (last && last.start + last.length === part.start && (!zoom || last.offset + last.length === part.offset)) last.length += part.length;
      else merged.push(part);
    }
    return merged.map((part) => zoom
      ? { ...item, start: part.start, length: part.length, src: item.src + part.offset }
      : { ...item, from: part.start, to: part.start + part.length });
  });

  if (Array.isArray(e.headlines)) e.headlines = moveRanges(e.headlines, false);
  if (Array.isArray(e.voiceover?.lines)) e.voiceover.lines = movePoints(e.voiceover.lines);
  if (Array.isArray(e.sfx)) e.sfx = movePoints(e.sfx);
  if (Array.isArray(e.chatZooms)) e.chatZooms = moveRanges(e.chatZooms, true);
  if (e.cta) {
    if (!newTotal) delete e.cta;
    else {
      const distance = Math.max(1, oldTotal - (Number.isFinite(e.cta.from) ? e.cta.from : 0));
      e.cta.from = Math.min(newTotal - 1, Math.max(0, newTotal - distance));
    }
  }
}

function timelineBar() {
  const tot = totalFrames() || 1, secs = f2s(tot);
  const land = isLandscape(S.edit);
  const over = !land && secs > 180;
  return `<div class="timeline">${S.edit.clips.map((c, i) => `<div data-clip="${i}" title="Clip ${i + 1}: plays ${f2s(c.start).toFixed(1)}–${f2s(c.start + c.length).toFixed(1)}s" style="flex:${Number.isFinite(c.length) && c.length > 0 ? c.length : 0}">${i + 1}</div>`).join('')}</div>
    <div class="timeline-legend"><span>0s</span><span class="${over ? 'over' : ''}">Total ${secs.toFixed(1)}s ${land ? '(16:9 · không giới hạn)' : (over ? '(over 180s limit!)' : '/ 180s (3 min)')}</span></div>`;
}

// ---------- tab: clips ----------
let stopAt = null;
let fullPlayIdx = -1;
function tabClips() {
  const e = S.edit;
  fullPlayIdx = -1;
  stopAt = null;
  if (!Array.isArray(e.clips) || e.clips.some((clip) => !clip || typeof clip !== 'object')) {
    $('#tabBody').textContent = 'Open History, then Advanced, to fix the clips list.';
    return;
  }
  const savedMode = S.data.highlights?.mode || 'game';
  $('#tabBody').innerHTML = `
    <div class="grid2">
      <div>
        <div class="card">
          <h2>Clips in your Short</h2>
          <p class="hint">Each clip is a moment from the original video. They play one after another. Keep only action — no walking or waiting.</p>
          ${timelineBar()}
          <div class="items" id="clipList" style="margin-top:12px"></div>
          <div class="add-row">
            <button class="btn" id="addClip">＋ Add 5s clip at player</button>
            <button class="btn ghost" id="playAllBtn" title="Watch all clips back-to-back to check pacing">▶ Play full Short</button>
            <button class="btn ghost" id="trimSil" data-run="trim-silence" title="Great for podcasts, livestreams &amp; talking videos">✂️ Auto-trim silences</button>
          </div>
        </div>
        <div class="card">
          <h2>✨ Suggested highlights</h2>
          <p class="hint">Scan locally (0 tokens, offline) or use <b>Gemini Agentic Vision</b> (understands video visuals using your own free API key).</p>
          <div class="row" style="margin-bottom:10px">
            <select id="hlMode" style="flex:1">
              <option value="game" ${savedMode === 'game' ? 'selected' : ''}>Game VOD — combat &amp; audio spikes (local, 0 tokens)</option>
              <option value="speech" ${savedMode === 'speech' ? 'selected' : ''}>Talk / Commentary — speech transcript (local, 0 tokens)</option>
              <option value="ai" ${savedMode === 'ai' ? 'selected' : ''}>🤖 AI Vision — Gemini Agentic (understands video)</option>
            </select>
            <button class="btn" id="findHl" data-run="highlights">✨ Find highlights</button>
          </div>
          <div id="aiPromptWrap" class="ai-prompt-row ${savedMode === 'ai' ? '' : 'hidden'}">
            <input id="hlPrompt" value="${esc(S.data.highlights?.prompt || '')}" placeholder="Yêu cầu thêm cho AI (tùy chọn), VD: tìm pha pentakill, outplay, pha chết hài...">
            ${S.status?.geminiConfigured ? '' : `<p class="hint" style="margin:6px 0 0">⚠ Chưa cài Gemini API Key. <button type="button" class="btn small ghost" id="openKeyFromHl" style="padding:2px 8px">⚙ Dán API Key</button></p>`}
          </div>
          <div id="hlUsage" class="hl-usage"></div>
          <div class="items" id="hlList"></div>
        </div>
      </div>
      <div class="sticky">
        <div class="card player">
          <h2>Original video</h2>
          <p class="hint">Shortcuts: <code>Space</code> Play/Pause · <code>I</code> Set In · <code>O</code> Set Out · <code>← / →</code> ±1s</p>
          ${e.source ? `<video id="srcVideo" src="${media(e.source)}" controls preload="metadata"></video>` : '<p class="hint">No source video.</p>'}
          <div class="controls">
            <span class="timecode" id="tc">0:00.0</span><span class="spacer"></span>
            <button class="btn small" data-jump="-5">−5s</button><button class="btn small" data-jump="-1">−1s</button>
            <button class="btn small" data-jump="1">+1s</button><button class="btn small" data-jump="5">+5s</button>
          </div>
          <div class="inout-bar">
            <button type="button" class="btn small" id="btnSetIn" title="Mark clip start (key I)">[ Set In (I)</button>
            <button type="button" class="btn small" id="btnSetOut" title="Mark clip end (key O)">Set Out (O) ]</button>
            <span class="inout-pill" id="inOutInfo"></span>
            <span class="spacer"></span>
            <button type="button" class="btn small primary hidden" id="btnAddInOut">＋ Add In→Out</button>
            <button type="button" class="btn small ghost hidden" id="btnClearInOut">✕</button>
          </div>
          <label style="margin-top:12px">Go to source time<input id="gotoTime" placeholder="e.g. 1:29"></label>
        </div>
      </div>
    </div>`;
  const v = $('#srcVideo');
  const list = $('#clipList');
  const drawInOut = () => {
    const info = $('#inOutInfo'), addBtn = $('#btnAddInOut'), clrBtn = $('#btnClearInOut');
    if (S.markIn == null && S.markOut == null) {
      info.textContent = 'Mark In & Out to cut exact clip';
      addBtn.classList.add('hidden'); clrBtn.classList.add('hidden');
      return;
    }
    clrBtn.classList.remove('hidden');
    if (S.markIn != null && S.markOut != null && S.markOut > S.markIn) {
      const len = S.markOut - S.markIn;
      info.textContent = `${clock(S.markIn)} → ${clock(S.markOut)} (${len.toFixed(1)}s)`;
      addBtn.classList.remove('hidden');
    } else if (S.markIn != null) {
      info.textContent = `In: ${clock(S.markIn)} → (press O for Out)`;
      addBtn.classList.add('hidden');
    } else {
      info.textContent = `Out: ${clock(S.markOut)} (press I for In)`;
      addBtn.classList.add('hidden');
    }
  };
  drawInOut();

  const stopFullPlay = () => {
    fullPlayIdx = -1;
    const btn = $('#playAllBtn');
    if (btn) btn.textContent = '▶ Play full Short';
    $$('.item', list).forEach((r) => r.classList.remove('playing'));
  };
  const playClipAt = (idx) => {
    if (!v || idx < 0 || idx >= e.clips.length) { stopFullPlay(); v?.pause(); return; }
    const c = e.clips[idx];
    fullPlayIdx = idx;
    v.currentTime = f2s(c.src);
    stopAt = f2s(c.src + c.length);
    v.play().catch(() => {});
    $$('.item', list).forEach((r) => r.classList.toggle('playing', +r.dataset.i === idx));
    const btn = $('#playAllBtn');
    if (btn) btn.textContent = `■ Stop (Clip ${idx + 1}/${e.clips.length})`;
  };

  const draw = () => {
    list.innerHTML = e.clips.length ? e.clips.map((c, i) => `
      <div class="item clip-item" data-i="${i}">
        <div class="idx">${i + 1}</div>
        <div><span class="cell-label">Source time</span><input data-k="src" value="${clock(f2s(c.src))}"></div>
        <div><span class="cell-label">Length (s)</span><input data-k="len" type="number" step="any" min="${frameSeconds(1)}" value="${frameSeconds(c.length)}"></div>
        <div class="plays">Plays at ${f2s(c.start).toFixed(1)}s – ${f2s(c.start + c.length).toFixed(1)}s</div>
        <div class="actions">
          <button class="btn icon" data-a="play" title="Preview this clip">▶ Play</button>
          <button class="btn icon" data-a="set" title="Use player time as start">⤓ Use player time</button>
          <span class="spacer"></span>
          <button class="btn icon" data-a="up" title="Move up">↑</button>
          <button class="btn icon" data-a="down" title="Move down">↓</button>
          <button class="btn icon danger" data-a="del" title="Delete">✕</button>
        </div>
      </div>`).join('') : '<p class="hint">No clips yet. Find a moment in the video on the right and click “Add clip” or press I / O.</p>';
  };
  const redraw = () => { draw(); tabClipsRefreshTimeline(); };
  draw();

  list.onchange = (ev) => {
    const row = ev.target.closest('.item'); if (!row) return;
    const c = e.clips[+row.dataset.i];
    if (ev.target.dataset.k === 'src') {
      const s = parseClock(ev.target.value);
      const frame = s2f(s);
      if (!Number.isSafeInteger(frame)) { toast('Use minutes:seconds, e.g. 1:29.5', 'err'); ev.target.value = clock(f2s(c.src)); return; }
      c.src = frame;
    } else if (ev.target.dataset.k === 'len') {
      const n = s2f(parseClock(ev.target.value));
      if (!(n > 0)) { ev.target.value = f2s(c.length); return; }
      editClips(() => { c.length = n; });
    }
    markDirty(); redraw();
  };
  list.onclick = (ev) => {
    const b = ev.target.closest('button[data-a]'); if (!b) return;
    const i = +b.closest('.item').dataset.i, c = e.clips[i];
    const a = b.dataset.a;
    if (a === 'play' && v) { stopFullPlay(); v.currentTime = f2s(c.src); stopAt = f2s(c.src + c.length); v.play(); $$('.item', list).forEach((r) => r.classList.toggle('playing', +r.dataset.i === i)); return; }
    if (a === 'set' && v) c.src = s2f(v.currentTime);
    if (a === 'del') { if (!confirm('Delete clip ' + (i + 1) + '?')) return; editClips((clips) => clips.splice(i, 1)); }
    if (a === 'up' || a === 'down') {
      const next = i + (a === 'up' ? -1 : 1);
      if (next < 0 || next >= e.clips.length) return;
      editClips((clips) => { [clips[i], clips[next]] = [clips[next], clips[i]]; });
    }
    markDirty(); redraw();
  };
  function sourceEndFrame() {
    const bounds = [v?.duration, e._source?.seconds, S.data.highlights?.duration]
      .filter((n) => Number.isFinite(n) && n > 0);
    return bounds.length ? Math.floor(Math.min(...bounds) * fps()) : null;
  }
  $('#addClip').onclick = () => {
    const src = v ? s2f(v.currentTime) : 0;
    const end = sourceEndFrame();
    if (end === null) return toast('Wait for the source duration before adding a clip.', 'err');
    const available = end - src;
    const length = Math.min(s2f(5), available);
    if (!Number.isSafeInteger(src) || length <= 0) return toast('Move the player before the end of the source video.', 'err');
    editClips((clips) => clips.push({ start: 0, src, length, gainDb: 0 }));
    markDirty(); redraw();
    toast('Clip added from ' + clock(f2s(src)) + '.', 'ok');
  };
  $('#playAllBtn').onclick = () => {
    if (!e.clips.length) return toast('Add at least one clip first.', 'err');
    if (fullPlayIdx >= 0) { stopFullPlay(); v?.pause(); stopAt = null; return; }
    playClipAt(0);
  };
  $('#btnSetIn').onclick = () => { if (!v) return; S.markIn = v.currentTime; if (S.markOut != null && S.markOut <= S.markIn) S.markOut = null; drawInOut(); };
  $('#btnSetOut').onclick = () => {
    if (!v) return;
    if (S.markIn != null && v.currentTime <= S.markIn) return toast('Out point must be after In point.', 'err');
    S.markOut = v.currentTime; drawInOut();
  };
  $('#btnClearInOut').onclick = () => { S.markIn = null; S.markOut = null; drawInOut(); };
  $('#btnAddInOut').onclick = () => {
    if (S.markIn == null || S.markOut == null || S.markOut <= S.markIn) return;
    const src = s2f(S.markIn), length = Math.max(1, s2f(S.markOut - S.markIn));
    editClips((clips) => clips.push({ start: 0, src, length, gainDb: 0 }));
    S.markIn = null; S.markOut = null; drawInOut();
    markDirty(); redraw();
    toast(`Added clip ${clock(f2s(src))} (${f2s(length).toFixed(1)}s) ✓`, 'ok');
  };
  $('#trimSil').onclick = () => {
    if (!confirm('Replace the current clip list with tight jump-cuts removing all silent pauses from the source video?\n\n(A backup is saved automatically in History so you can undo anytime.)')) return;
    runJob('trim-silence', {});
  };
  $('#hlMode').onchange = () => {
    $('#aiPromptWrap').classList.toggle('hidden', $('#hlMode').value !== 'ai');
  };
  const openKeyHl = $('#openKeyFromHl');
  if (openKeyHl) openKeyHl.onclick = () => openSettingsDialog();

  const hl = S.data.highlights;
  const hlList = $('#hlList');
  const hlUsage = $('#hlUsage');
  if (hl?.mode === 'ai' && hl.usage) {
    const u = hl.usage;
    hlUsage.textContent = `🤖 ${hl.model || 'gemini'} · ${u.seconds}s${u.tokens ? ` · ${u.tokens.toLocaleString()} tokens` : ''}${u.rewatches != null ? ` · ${u.rewatches} agentic zoom(s)` : ''}`;
  } else {
    hlUsage.textContent = '';
  }
  if (hl && Array.isArray(hl.items) && hl.items.length) {
    hlList.innerHTML = hl.items.map((it, idx) => `
      <div class="item hl-item" data-hi="${idx}">
        <span class="badge done">${esc(it.score)}%</span>
        <div class="hl-meta"><b>${clock(it.start)}</b> <span class="hint">(${esc(it.length)}s)</span><div class="hl-reason">${esc(it.reason)}</div></div>
        <div class="actions">
          <button class="btn icon" data-ha="watch" title="Jump player here">▶ Watch</button>
          <button class="btn icon" data-ha="add" title="Add to your Short">＋ Add</button>
        </div>
      </div>`).join('');
  } else if (hl && Array.isArray(hl.items)) {
    hlList.innerHTML = '<p class="hint">No strong highlights found in this mode. Try switching mode or pick clips manually.</p>';
  } else {
    hlList.innerHTML = '<p class="hint">Click “Find highlights” to scan the source video automatically.</p>';
  }
  $('#findHl').onclick = () => {
    const mode = $('#hlMode').value;
    if (mode === 'ai' && !S.status?.geminiConfigured) {
      toast('Dán Gemini API Key trước khi chạy AI Vision.', 'err');
      return openSettingsDialog();
    }
    runJob('highlights', { mode, prompt: mode === 'ai' ? ($('#hlPrompt')?.value || '').trim() : '' });
  };
  hlList.onclick = (ev) => {
    const b = ev.target.closest('button[data-ha]'); if (!b || !hl) return;
    const it = hl.items[+b.closest('.item').dataset.hi];
    if (!it) return;
    if (b.dataset.ha === 'watch' && v) {
      stopFullPlay();
      v.currentTime = it.start; stopAt = it.start + it.length; v.play();
      v.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (b.dataset.ha === 'add') {
      const src = s2f(it.start);
      const maxEnd = sourceEndFrame();
      if (maxEnd === null) return toast('Wait for the source duration before adding a clip.', 'err');
      const available = maxEnd - src;
      const length = Math.min(Math.max(s2f(1), s2f(it.length)), available);
      if (!Number.isSafeInteger(src) || !(length > 0)) return toast('This highlight is at the end of the source video.', 'err');
      editClips((clips) => clips.push({ start: 0, src, length, gainDb: 0 }));
      markDirty(); redraw();
      toast(`Added highlight at ${clock(f2s(src))} (${f2s(length).toFixed(1)}s).`, 'ok');
    }
  };
  if (v) {
    v.ontimeupdate = () => {
      $('#tc').textContent = clock(v.currentTime);
      if (stopAt != null && v.currentTime >= stopAt) {
        if (fullPlayIdx >= 0) {
          if (fullPlayIdx + 1 < e.clips.length) playClipAt(fullPlayIdx + 1);
          else { stopFullPlay(); v.pause(); stopAt = null; }
        } else {
          v.pause(); stopAt = null; $$('.item', list).forEach((r) => r.classList.remove('playing'));
        }
      }
    };
    v.onseeking = () => { if (!v.paused) return; stopAt = null; stopFullPlay(); };
    $$('[data-jump]').forEach((b) => b.onclick = () => { stopFullPlay(); v.currentTime = Math.max(0, v.currentTime + +b.dataset.jump); });
    $('#gotoTime').onchange = (ev) => { const s = parseClock(ev.target.value); if (Number.isFinite(s)) { stopFullPlay(); v.currentTime = s; stopAt = null; } else toast('Use minutes:seconds, e.g. 1:29.5', 'err'); };
  }
  bindTimelineClicks();
}
function tabClipsRefreshTimeline() {
  const card = $('#clipList').closest('.card');
  const old = $('.timeline', card); const legend = $('.timeline-legend', card);
  const tmp = document.createElement('div'); tmp.innerHTML = timelineBar();
  old.replaceWith(tmp.children[0]); legend.replaceWith(tmp.children[0]);
  bindTimelineClicks();
}
function bindTimelineClicks() {
  $$('.timeline [data-clip]').forEach((d) => d.onclick = () => {
    const row = $(`.item[data-i="${d.dataset.clip}"]`); if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const b = row && $('button[data-a="play"]', row); if (b) b.click();
  });
}

// ---------- generic list editor ----------
function listEditor({ el, items, cls, fields, onAdd, empty }) {
  const draw = () => {
    el.innerHTML = items.length ? items.map((it, i) => `<div class="item ${cls}" data-i="${i}"><div class="idx">${i + 1}</div>
      ${fields.map((fd) => `<div><span class="cell-label">${fd.label}</span>${fd.render(it)}</div>`).join('')}
      <div class="actions"><button class="btn icon danger" data-del>✕</button></div></div>`).join('') : `<p class="hint">${empty}</p>`;
  };
  el.oninput = el.onchange = (ev) => {
    const row = ev.target.closest('.item'); if (!row || !ev.target.dataset.f) return;
    const fd = fields.find((x) => x.key === ev.target.dataset.f);
    if (fd.commit && ev.type !== 'change') return;
    const ok = fd.set(items[+row.dataset.i], ev.target.value);
    if (ok && fd.commit) draw();
    if (ok === false && ev.type === 'change') { toast('Enter a valid time. The end must be after the start and within the video.', 'err'); draw(); return; }
    markDirty();
  };
  el.onclick = (ev) => {
    const playBtn = ev.target.closest('[data-sfx-play]');
    if (playBtn) {
      const it = items[+playBtn.closest('.item').dataset.i];
      const entry = (S.status?.sfx || []).find((s) => s.id === it?.sound);
      if (!entry?.path) { toast('Run sound generation once to preview this effect.', 'err'); return; }
      const a = new Audio(media(entry.path));
      a.volume = 0.7;
      a.play().catch((err) => toast(err.message, 'err'));
      return;
    }
    const voPlay = ev.target.closest('[data-vo-play]');
    if (voPlay) {
      const it = items[+voPlay.closest('.item').dataset.i];
      const vf = S.data?.files?.voFiles?.[it?.name];
      if (!vf?.path) { toast('Click "🎙 Generate voice-over" first to listen to this line.', 'err'); return; }
      const a = new Audio(media(vf));
      a.volume = 0.9;
      a.play().catch((err) => toast(err.message, 'err'));
      return;
    }
    if (!ev.target.closest('[data-del]')) return;
    items.splice(+ev.target.closest('.item').dataset.i, 1); markDirty(); draw();
  };
  draw();
  return {
    add: (override) => { items.push(override ? { ...onAdd(), ...override } : onAdd()); markDirty(); draw(); },
    redraw: draw,
  };
}
const secField = (key, label, prop) => ({
  key, label, commit: true,
  render: (it) => '<input data-f="' + key + '" type="number" step="any" min="0" value="' + frameSeconds(it[prop]) + '">',
  set: (it, val) => {
    const next = s2f(parseClock(val));
    const total = totalFrames();
    if (!Number.isSafeInteger(next)) return false;
    if (key === 'from') {
      const end = next + (it.to - it.from);
      if (!(end > next && end <= total)) return false;
      it.to = end;
    } else if (key === 'to' ? !(next > it.from && next <= total) : next >= total) return false;
    it[prop] = next;
    return true;
  },
});

const textField = (key, label, opts = {}) => ({
  key, label,
  render: (it) => opts.area ? `<textarea data-f="${key}" rows="2">${esc(it[key])}</textarea>` : `<input data-f="${key}" value="${esc(it[key])}">`,
  set: (it, v) => { it[key] = v; },
});
const selectField = (key, label, options) => ({
  key, label,
  render: (it) => `<select data-f="${key}">${options.map(([v, l]) => `<option value="${v}" ${String(it[key] ?? '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`,
  set: (it, v) => { it[key] = v === '' ? undefined : v; },
});

// ---------- tab: text & voice ----------
function estimateVoSec(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  return words ? +(words / 3.6 + 0.25).toFixed(1) : 0;
}

function tabText() {
  const e = S.edit;
  e.headlines = e.headlines || []; e.sfx = e.sfx || [];
  e.voiceover = e.voiceover || { voice: 'Minh Quân', lines: [] }; e.voiceover.lines = e.voiceover.lines || [];
  e.labels = e.labels || {};
  const voices = S.status.voices || [];
  const bgmList = S.status.bgm || [];
  const bgmFile = typeof e.bgm === 'string' ? e.bgm : (e.bgm && e.bgm.file) || '';
  const bgmVol = Math.round(((e.bgm && typeof e.bgm === 'object' && Number.isFinite(e.bgm.volume)) ? e.bgm.volume : 0.14) * 100);
  const bgmKnown = bgmList.some((b) => b.path.toLowerCase() === bgmFile.replace(/\\/g, '/').toLowerCase());
  const totF = totalFrames();
  const totS = f2s(totF);
  $('#tabBody').innerHTML = `
    <div class="grid2">
      <div>
        <div class="card"><h2>Where things are in your Short</h2><p class="hint">All times on this page are seconds in the <b>finished Short</b>. Click any clip on the bar to jump the preview player.</p>${timelineBar()}</div>
        ${renderAiScriptCard()}
        <div class="card">
          <h2>Headlines</h2><p class="hint">Big text at the top of the screen. Short, punchy, ALL CAPS works best.</p>
          <div class="items" id="headList"></div>
          <div class="add-row"><button class="btn" id="addHead">＋ Add headline</button></div>
        </div>
        <div class="card">
          <h2>Voice-over</h2>
          <p class="hint">Each line is spoken at its start time. Write abbreviations the way they are spoken (e.g. “A D C”, “S P”). Duration is estimated live as you type.</p>
          <label style="max-width:420px">Voice
            <select id="voiceSel">${voices.map((v) => `<option value="${esc(v.name)}" ${v.name === e.voiceover.voice ? 'selected' : ''}>${esc(v.name)}${v.description ? ' — ' + esc(v.description) : ''}</option>`).join('')}
            ${voices.some((v) => v.name === e.voiceover.voice) ? '' : `<option selected>${esc(e.voiceover.voice)}</option>`}</select></label>
          <div class="items" id="voList"></div>
          <div class="add-row">
            <button class="btn" id="addVo">＋ Add voice line</button>
            <button class="btn ghost" id="genVoBtn" data-run="voice" title="Generate Vietnamese TTS locally (0 tokens) so you can preview each line">🎙 Generate voice-over</button>
          </div>
        </div>
        <div class="card">
          <h2>🔊 Sound effects</h2><p class="hint">14 built-in trending Shorts sounds (boom, whoosh, pop, ding, riser, glitch…) + custom files in your SFX folder. Click ▶ Test to listen.</p>
          <div class="items" id="sfxList"></div>
          <div class="add-row">
            <button class="btn" id="addSfx">＋ Add sound effect</button>
            <button class="btn small ghost" id="openSfx">Open SFX folder</button>
            <button class="btn small ghost" id="refreshSfx">Refresh SFX</button>
          </div>
        </div>
        <div class="card">
          <h2>🎵 Background music (auto-ducking)</h2>
          <p class="hint">Loops softly under the video and automatically lowers whenever your voice-over speaks. Drop royalty-free <code>.mp3</code>/<code>.wav</code> files into the BGM folder.</p>
          <div class="row">
            <label style="flex:2">Music track
              <select id="bgmSel">
                <option value="">(None)</option>
                ${bgmList.map((b) => `<option value="${esc(b.path)}" ${b.path.toLowerCase() === bgmFile.replace(/\\/g, '/').toLowerCase() ? 'selected' : ''}>${esc(b.name)} (${b.sizeMb} MB)</option>`).join('')}
                ${bgmFile && !bgmKnown ? `<option value="${esc(bgmFile)}" selected>${esc(bgmFile.split(/[\\/]/).pop())} (custom)</option>` : ''}
              </select>
            </label>
            <label style="max-width:200px">Volume: <span id="bgmVolTxt">${bgmVol}%</span>
              <input id="bgmVol" type="range" min="4" max="40" step="1" value="${bgmVol}">
            </label>
          </div>
          <div id="bgmPreviewWrap" class="${bgmFile ? '' : 'hidden'}" style="margin-bottom:10px">
            <audio id="bgmAudio" controls preload="none" style="width:100%;height:34px" src="${bgmFile ? media(bgmFile) : ''}"></audio>
            <div id="bgmSync"></div>
          </div>
          <div class="add-row">
            <button class="btn small ghost" id="openBgm">Open BGM folder</button>
            <button class="btn small ghost" id="refreshBgm">Refresh tracks</button>
          </div>
        </div>
        <div class="card">
          <h2>Labels &amp; call to action</h2>
          <div class="row">
            <label>Small label at the top<input id="topLabel" value="${esc(e.labels.top)}" placeholder="KAI'SA / SUMMONER'S RIFT"></label>
          </div>
          <div class="row">
            <label>Call to action at the end<input id="ctaText" value="${esc(e.cta && e.cta.text)}" placeholder="Would you survive this? Comment below!"></label>
            <label style="max-width:160px">Appears at (s)<input id="ctaAt" type="number" step="0.5" value="${e.cta ? frameSeconds(e.cta.from) : ''}"></label>
          </div>
        </div>
      </div>
      <div class="sticky">
        <div class="card player">
          <h2>${isLandscape(e) ? 'Video live preview (16:9)' : 'Short live preview'}</h2>
          <p class="hint">Scrub your timeline and insert Headlines, VO, or SFX at the exact moment.</p>
          ${e.source && e.clips?.length ? `
            <div class="short-stage ${isLandscape(e) ? 'is-landscape' : ''}">
              <video id="shortPrevVideo" src="${media(e.source)}" preload="metadata" playsinline></video>
              <div id="shortOverlay" class="short-overlay hidden"></div>
              <div id="shortSub" class="short-sub hidden"></div>
            </div>
            <input id="shortScrub" type="range" min="0" max="${Math.max(1, totF)}" step="1" value="0">
            <div class="controls">
              <button type="button" class="btn small primary" id="shortPlayBtn">▶ Play</button>
              <button type="button" class="btn small" id="shortBack1">−1s</button>
              <button type="button" class="btn small" id="shortFwd1">+1s</button>
              <span class="spacer"></span>
              <span class="timecode" id="shortTc">0.0s / ${totS.toFixed(1)}s</span>
            </div>
            <div class="add-row" style="margin-top:12px">
              <button type="button" class="btn small" id="qAddHead">＋ Headline @ here</button>
              <button type="button" class="btn small" id="qAddVo">＋ VO @ here</button>
              <button type="button" class="btn small" id="qAddSfx">＋ SFX @ here</button>
            </div>
          ` : '<p class="hint">Add at least one clip in Tab 1 to preview your Short here.</p>'}
        </div>
      </div>
    </div>`;

  const end = () => f2s(totalFrames());
  let shortFrame = 0;
  let shortPlaying = false;
  const sv = $('#shortPrevVideo');

  function clipForShortFrame(frame) {
    for (let i = 0; i < (e.clips || []).length; i++) {
      const c = e.clips[i];
      if (frame >= c.start && frame < c.start + c.length) return { idx: i, clip: c, offset: frame - c.start };
    }
    const last = (e.clips || []).at(-1);
    return last ? { idx: e.clips.length - 1, clip: last, offset: Math.max(0, last.length - 1) } : null;
  }

  function updateShortOverlays(frame) {
    const ov = $('#shortOverlay'), sub = $('#shortSub'), tc = $('#shortTc'), scrub = $('#shortScrub');
    if (tc) tc.textContent = `${f2s(frame).toFixed(1)}s / ${totS.toFixed(1)}s`;
    if (scrub && document.activeElement !== scrub) scrub.value = String(Math.min(totF, Math.max(0, Math.round(frame))));
    if (ov) {
      const h = (e.headlines || []).find((x) => frame >= x.from && frame <= x.to);
      if (h && h.text) {
        ov.textContent = h.text;
        ov.className = 'short-overlay ' + (h.color || 'highlight');
      } else {
        ov.className = 'short-overlay hidden';
      }
    }
    if (sub) {
      const vline = (e.voiceover?.lines || []).find((x) => {
        const estF = Math.max(s2f(1.5), s2f(estimateVoSec(x.text) || 2));
        return frame >= x.at && frame <= x.at + estF;
      });
      if (vline && vline.text) {
        sub.textContent = vline.text;
        sub.classList.remove('hidden');
      } else {
        sub.classList.add('hidden');
      }
    }
  }

  function seekShort(frame, autoplay = false) {
    shortFrame = Math.min(Math.max(0, Math.round(frame)), Math.max(0, totF - 1));
    updateShortOverlays(shortFrame);
    if (!sv) return;
    const hit = clipForShortFrame(shortFrame);
    if (!hit) return;
    sv.currentTime = f2s(hit.clip.src + hit.offset);
    if (autoplay) {
      shortPlaying = true;
      sv.play().catch(() => {});
      const pb = $('#shortPlayBtn'); if (pb) pb.textContent = '⏸ Pause';
    }
  }

  if (sv) {
    sv.onloadedmetadata = () => seekShort(0, false);
    sv.ontimeupdate = () => {
      if (!shortPlaying) return;
      const hit = clipForShortFrame(shortFrame);
      if (!hit) { shortPlaying = false; sv.pause(); return; }
      const clipEndSrc = f2s(hit.clip.src + hit.clip.length);
      if (sv.currentTime >= clipEndSrc - 0.04) {
        if (hit.idx + 1 < e.clips.length) {
          const nextClip = e.clips[hit.idx + 1];
          shortFrame = nextClip.start;
          sv.currentTime = f2s(nextClip.src);
          updateShortOverlays(shortFrame);
        } else {
          shortPlaying = false;
          sv.pause();
          const pb = $('#shortPlayBtn'); if (pb) pb.textContent = '▶ Play';
        }
      } else {
        const rel = Math.max(0, sv.currentTime - f2s(hit.clip.src));
        shortFrame = hit.clip.start + s2f(rel);
        updateShortOverlays(shortFrame);
      }
    };
    $('#shortPlayBtn').onclick = () => {
      if (shortPlaying) {
        shortPlaying = false; sv.pause(); $('#shortPlayBtn').textContent = '▶ Play';
      } else {
        if (shortFrame >= totF - 2) shortFrame = 0;
        seekShort(shortFrame, true);
      }
    };
    $('#shortBack1').onclick = () => seekShort(shortFrame - s2f(1), shortPlaying);
    $('#shortFwd1').onclick = () => seekShort(shortFrame + s2f(1), shortPlaying);
    $('#shortScrub').oninput = (ev) => seekShort(+ev.target.value, false);
    $$('.timeline [data-clip]').forEach((d) => d.onclick = () => {
      const c = e.clips[+d.dataset.clip];
      if (c) seekShort(c.start, true);
    });
  }

  const heads = listEditor({
    el: $('#headList'), items: e.headlines, cls: 'head-item', empty: 'No headlines yet.',
    fields: [secField('from', 'From (s)', 'from'), secField('to', 'To (s)', 'to'), textField('text', 'Text'),
      selectField('color', 'Colour', COLORS), selectField('pop', 'Pop-in', [['', 'None'], ['soft', 'Soft'], ['big', 'Big']])],
    onAdd: () => { const last = e.headlines[e.headlines.length - 1]; const total = totalFrames(); const from = last && last.to < total ? last.to : 0; return { from, to: Math.min(from + s2f(4), total || from + s2f(4)), text: 'NEW HEADLINE', size: 74, color: 'highlight', pop: 'soft' }; },
  });

  const voField = {
    key: 'text', label: 'What to say',
    render: (it) => {
      const est = estimateVoSec(it.text);
      const sorted = [...e.voiceover.lines].sort((a, b) => a.at - b.at);
      const pos = sorted.indexOf(it);
      const next = pos >= 0 ? sorted[pos + 1] : null;
      const gap = next ? f2s(next.at - it.at) : null;
      const overMax = it.maxSeconds && est > it.maxSeconds;
      const overlap = gap != null && est > 0 && est > gap - 0.15;
      const cls = overlap ? 'err' : (overMax ? 'warn' : '');
      const hasWav = !!S.data?.files?.voFiles?.[it.name];
      const msg = est
        ? `~${est}s${overlap ? ` ⚠ có thể đè câu kế (cách ${gap.toFixed(1)}s)` : (overMax ? ` ⚠ dài hơn max ${it.maxSeconds}s` : '')}`
        : 'Chưa nhập lời thoại';
      return `<textarea data-f="text" rows="2">${esc(it.text)}</textarea>
        <div class="vo-meta ${cls}"><span>${msg}</span>${hasWav ? '<button type="button" class="btn small ghost" data-vo-play style="padding:1px 7px;font-size:11px">▶ Nghe WAV</button>' : ''}</div>`;
    },
    set: (it, v) => { it.text = v; },
  };

  const vo = listEditor({
    el: $('#voList'), items: e.voiceover.lines, cls: 'vo-item', empty: 'No voice lines yet — the Short will use game audio only.',
    fields: [secField('at', 'Starts at (s)', 'at'), voField,
      { key: 'maxSeconds', label: 'Max length (s)', render: (it) => `<input data-f="maxSeconds" type="number" step="0.1" min="1" value="${esc(it.maxSeconds ?? '')}">`, set: (it, v) => { it.maxSeconds = v === '' ? undefined : +v; } }],
    onAdd: () => { const names = new Set(e.voiceover.lines.map((line) => String(line.name).toLowerCase())); let n = 1; let name; do { name = String(n++).padStart(2, '0') + ' line'; } while (names.has(name)); const last = e.voiceover.lines.at(-1); const at = Math.min(Math.max(0, totalFrames() - 1), last ? last.at + s2f(5) : s2f(0.3)); return { name, text: '', at, maxSeconds: 4.5 }; },
  });
  $('#voList').addEventListener('input', (ev) => {
    if (ev.target.dataset.f !== 'text') return;
    const row = ev.target.closest('.item');
    const it = row && e.voiceover.lines[+row.dataset.i];
    const meta = row?.querySelector('.vo-meta span');
    if (it && meta) {
      const est = estimateVoSec(it.text);
      meta.textContent = est ? `~${est}s` : 'Chưa nhập lời thoại';
    }
    updateShortOverlays(shortFrame);
  });

  const sfxOptions = (S.status?.sfx?.length ? S.status.sfx.map((s) => [s.id, s.label]) : SFX);
  const sfx = listEditor({
    el: $('#sfxList'), items: e.sfx, cls: 'sfx-item', empty: 'No sound effects.',
    fields: [
      selectField('sound', 'Sound', sfxOptions),
      secField('at', 'At (s)', 'at'),
      { key: 'preview', label: 'Preview', render: () => '<button type="button" class="btn small ghost" data-sfx-play>▶ Test</button>', set: () => {} },
    ],
    onAdd: () => ({ sound: 'boom', at: Math.min(s2f(end() / 2), Math.max(0, totalFrames() - 1)) }),
  });

  $('#addHead').onclick = () => heads.add();
  $('#addVo').onclick = () => vo.add();
  $('#addSfx').onclick = () => sfx.add();
  $('#genVoBtn').onclick = () => runJob('voice', {});
  if ($('#qAddHead')) {
    $('#qAddHead').onclick = () => {
      const from = Math.min(shortFrame, Math.max(0, totF - 1));
      heads.add({ from, to: Math.min(from + s2f(3.5), totF || from + s2f(3.5)) });
      updateShortOverlays(shortFrame);
      toast(`Added headline at ${f2s(from).toFixed(1)}s`, 'ok');
    };
    $('#qAddVo').onclick = () => {
      const at = Math.min(shortFrame, Math.max(0, totF - 1));
      vo.add({ at });
      toast(`Added voice line at ${f2s(at).toFixed(1)}s`, 'ok');
    };
    $('#qAddSfx').onclick = () => {
      const at = Math.min(shortFrame, Math.max(0, totF - 1));
      sfx.add({ at });
      toast(`Added SFX at ${f2s(at).toFixed(1)}s`, 'ok');
    };
  }
  $('#openSfx').onclick = () => api('POST', '/api/open', { path: S.status.sfxDir }).catch((err) => toast(err.message, 'err'));
  $('#refreshSfx').onclick = async () => { try { await loadStatus(); renderProject(); toast('SFX list refreshed', 'ok'); } catch (err) { toast(err.message, 'err'); } };
  $('#voiceSel').onchange = (ev) => { e.voiceover.voice = ev.target.value; markDirty(); };
  const updateBgm = () => {
    const file = $('#bgmSel').value;
    const vol = Number($('#bgmVol').value) / 100;
    $('#bgmVolTxt').textContent = Math.round(vol * 100) + '%';
    if (!file) {
      delete e.bgm;
      $('#bgmPreviewWrap').classList.add('hidden');
      $('#bgmAudio').removeAttribute('src');
    } else {
      e.bgm = { file, volume: +vol.toFixed(2) };
      $('#bgmPreviewWrap').classList.remove('hidden');
      const nextSrc = media(file);
      if ($('#bgmAudio').getAttribute('src') !== nextSrc) $('#bgmAudio').src = nextSrc;
    }
    markDirty();
  };
  const syncMusic = () => W1Music.mount($('#bgmSync'), $('#bgmSel').value, $('#bgmAudio'));
  syncMusic();
  $('#bgmSel').onchange = () => { updateBgm(); syncMusic(); };
  $('#bgmVol').oninput = updateBgm;
  $('#openBgm').onclick = () => api('POST', '/api/open', { path: S.status.bgmDir }).catch((err) => toast(err.message, 'err'));
  $('#refreshBgm').onclick = async () => { try { await loadStatus(); renderProject(); toast('BGM list refreshed', 'ok'); } catch (err) { toast(err.message, 'err'); } };
  $('#topLabel').oninput = (ev) => { e.labels.top = ev.target.value; markDirty(); };
  const setCta = () => {
    const t = $('#ctaText').value.trim(), at = s2f(parseClock($('#ctaAt').value));
    if (!t) { delete e.cta; } else { e.cta = { size: 36, ...(e.cta || {}), text: t, from: Number.isSafeInteger(at) ? Math.min(at, Math.max(0, totalFrames() - 1)) : Math.max(0, totalFrames() - s2f(3)) }; }
    markDirty();
  };
  $('#ctaText').oninput = setCta; $('#ctaAt').onchange = setCta;
  bindAiScriptCard();
}

// ---------- tab: cover & youtube ----------
function tabPublish() {
  const e = S.edit, f = S.data.files;
  e.youtube = e.youtube || { title: '', description: '', tags: [] };
  const yt = e.youtube, cv = e.cover || {};
  $('#tabBody').innerHTML = `
    <div class="grid2">
      <div>
        <div class="card">
          <h2>YouTube title</h2>
          <p class="hint">Formula: <b>main keyword</b> + one hook — emotion, a question, a trend, heart-felt, or a shock. Max 100 characters.</p>
          <label>Title<input id="ytTitle" value="${esc(yt.title)}"></label><div class="counter" id="titleCount"></div>
          <div class="add-row" style="margin-top:-4px;margin-bottom:12px">
            ${[
              ['Emotion', '… không thể tin nổi!'],
              ['Question', 'Tại sao…?'],
              ['Shock', 'Cái kết không ai ngờ!'],
              ['Heart-felt', 'Gánh team trong nước mắt…'],
            ].map(([lbl, tmpl]) => `<button type="button" class="badge clickable" data-hook="${esc(tmpl)}" title="Click to append to title">${esc(lbl)}: “${esc(tmpl)}”</button>`).join('')}
          </div>
          <label>Description<textarea id="ytDesc" rows="7">${esc(yt.description)}</textarea></label><div class="counter" id="descCount"></div>
          <label>Tags <span class="hint">(separate with commas)</span><input id="ytTags" value="${esc((yt.tags || []).join(', '))}"></label><div class="counter" id="tagCount"></div>
        </div>
        <div class="card">
          <h2>Cover text</h2>
          <p class="hint">The thumbnail. Two short lines of huge text read best on a phone.</p>
          <label>Small line on top<input data-cv="kicker" value="${esc(cv.kicker)}"></label>
          <div class="row"><label>Big line 1<input data-cv="line1" value="${esc(cv.line1)}"></label><label>Big line 2<input data-cv="line2" value="${esc(cv.line2)}"></label></div>
          <label style="max-width:240px">Background frame from source time<input id="cvFrame" value="${cv.frameSeconds != null ? clock(cv.frameSeconds) : ''}" placeholder="e.g. 5:12"></label>
          ${renderCoverCropper()}
          <div class="add-row" style="margin-top:12px">
            <button type="button" class="btn primary" id="rebuildCoverBtn" data-run="cover">🖼 Rebuild cover only (fast)</button>
          </div>
        </div>
      </div>
      <div class="sticky">
        <div class="card"><h2>Current cover</h2>
          ${renderCoverPreviewStage(f.cover)}
        </div>
      </div>
    </div>`;
  const counts = () => {
    const c = (id, n, max) => { const el = $(id); el.textContent = `${n} / ${max}`; el.classList.toggle('over', n > max); };
    c('#titleCount', $('#ytTitle').value.length, 100);
    c('#descCount', $('#ytDesc').value.length, 5000);
    c('#tagCount', $('#ytTags').value.length, 500);
  };
  counts();
  $('#ytTitle').oninput = (ev) => { yt.title = ev.target.value; counts(); markDirty(); };
  $$('[data-hook]').forEach((b) => b.onclick = () => {
    const inp = $('#ytTitle');
    const cur = inp.value.trim();
    inp.value = cur ? `${cur} — ${b.dataset.hook}` : b.dataset.hook;
    yt.title = inp.value; counts(); markDirty(); inp.focus();
  });
  $('#ytDesc').oninput = (ev) => { yt.description = ev.target.value; counts(); markDirty(); };
  $('#ytTags').oninput = (ev) => { yt.tags = ev.target.value.split(',').map((t) => t.trim()).filter(Boolean); counts(); markDirty(); };
  $$('[data-cv]').forEach((i) => i.oninput = () => { cv[i.dataset.cv] = i.value; e.cover = cv; markDirty(); });
  $('#cvFrame').onchange = (ev) => { const s = parseClock(ev.target.value); if (!Number.isFinite(s)) { ev.target.value = cv.frameSeconds == null ? '' : clock(cv.frameSeconds); return toast('Use minutes:seconds, e.g. 5:12', 'err'); } cv.frameSeconds = s; e.cover = cv; const v = $('#cvSourceVid'); const sc = $('#cvScrub'); if (v && v.readyState >= 1) { try { v.currentTime = s; } catch {} } if (sc) sc.value = String(s); markDirty(); };
  $('#rebuildCoverBtn').onclick = () => runJob('cover', {});
  bindCoverEditor();
}

// ---------- tab: preview & make ----------
async function refreshYouTube() {
  const hint = $('#youtubeHint');
  if (!hint) return;
  const connect = $('#youtubeConnect');
  const upload = $('#youtubeUpload');
  upload.dataset.ready = 'false';
  connect.disabled = upload.disabled = true;
  try {
    const { hasClientSecret, hasToken, oauthDir } = await api('GET', '/api/youtube/status');
    if (hint !== $('#youtubeHint')) return;
    if (!hasClientSecret) {
      hint.textContent = 'Enable YouTube Data API v3 and save your Desktop OAuth client as client_secret.json in ' + oauthDir;
      connect.textContent = 'Check setup';
      connect.onclick = refreshYouTube;
    } else {
      hint.textContent = !hasToken ? 'Connect your channel to upload from Studio.'
        : !S.data.files.video ? 'YouTube connected. Make the final video first.'
        : 'YouTube connected. Export again to include newer edits.';
      connect.textContent = hasToken ? 'Reconnect' : 'Connect YouTube';
      connect.onclick = () => startYouTubeJob('/api/youtube/auth');
      upload.dataset.ready = String(hasToken && !!S.data.files.video);
    }
  } catch (err) {
    hint.textContent = err.message;
    connect.textContent = 'Retry';
    connect.onclick = refreshYouTube;
  }
  updateJobButtons();
}

async function startYouTubeJob(url, body) {
  try {
    const job = await api('POST', url, body);
    // The live stream may already have delivered newer log lines.
    if (!S.job || S.job.id < job.id) onJobState(job);
    $('#logDrawer').classList.remove('hidden');
    renderLog();
  } catch (err) { toast(err.message, 'err'); }
}

function tabMake() {
  const f = S.data.files, v = S.validation;
  const busy = !S.connected || jobBusy();
  const yt = S.edit.youtube || {};
  $('#tabBody').innerHTML = `
    <div class="grid2">
      <div>
        <div class="steps-list">
          <div class="stepcard ${v.ok ? 'done' : ''}"><div class="n">1</div><div class="txt"><b>Check for problems</b>
            <span>${v.ok ? `Looks good — ${v.clips} clips, ${v.totalSec}s.` : `${v.errors.length} problem(s) to fix first.`}</span></div></div>
          ${v.errors.length || v.warnings.length ? `<ul class="problems">${v.errors.map((m) => `<li class="err">✖ ${esc(m)}</li>`).join('')}${v.warnings.map((m) => `<li class="warn">⚠ ${esc(m)}</li>`).join('')}</ul>` : ''}
          <div class="stepcard ${f.storyboard ? 'done' : ''}"><div class="n">2</div><div class="txt"><b>Preview the storyboard</b>
            <span>One picture per clip with its headline and voice line — check that every line matches the action.</span></div>
            <button class="btn" data-run="storyboard" ${busy ? 'disabled' : ''}>${f.storyboard ? 'Refresh preview' : 'Make preview'}</button></div>
          <div class="stepcard ${f.video ? 'done' : ''}"><div class="n">3</div><div class="txt"><b>Make the final video</b>
            <span>Voice-over → cover → render. Only changed clips are re-rendered.</span>
            <div class="row" style="margin-top:8px"><label class="check"><input type="checkbox" id="optRevoice"> Re-record all voice lines</label>
            <label class="check"><input type="checkbox" id="optNoCache"> Re-render everything</label></div></div>
            <button class="btn primary big" data-run="render" ${busy || !v.ok ? 'disabled' : ''} title="${v.ok ? '' : 'Fix the problems first'}">🎬 Make video</button></div>
          ${isLandscape(S.edit) ? `<div class="stepcard"><div class="n">⚡</div><div class="txt"><b>Fast GPU Long-form (15–30 phút · Cắt đoạn thừa + Intro/Outro W1 Play)</b>
            <span>Không edit nặng, giữ nguyên tiếng game &amp; giọng live thật, tự cắt đoạn chờ không giao tranh và encode bằng GPU NVIDIA NVENC siêu nhanh (~1 phút).</span>
            <div class="row" style="margin-top:8px;align-items:center">
              <label style="display:inline-flex;align-items:center;gap:6px;margin:0">Độ dài mục tiêu (phút): <input type="number" id="optLongMin" min="10" max="45" value="22" style="width:72px"></label>
            </div></div>
            <button class="btn primary" data-run="longform-gpu" ${busy ? 'disabled' : ''}>⚡ Render GPU (NVENC)</button></div>` : ''}
        </div>
        ${renderStoryboardCard()}
      </div>
      <div class="sticky">
        <div class="card"><h2>${isLandscape(S.edit) ? 'Your Video (16:9)' : 'Your Short'}</h2>
          ${f.video ? `<video class="short-video ${isLandscape(S.edit) ? 'is-landscape' : ''}" src="${media(f.video)}" controls preload="metadata"></video>
            <p class="hint" style="text-align:center">${f.video.sizeMb} MB · made ${new Date(f.video.mtime).toLocaleString()}</p>
            <div class="add-row" style="justify-content:center"><button class="btn" id="openOut">Open output folder</button></div>`
            : '<p class="hint">Not made yet. Click “Make video” when the checks pass.</p>'}
        </div>
        ${f.video ? `<div class="card"><h2>YouTube upload text</h2>
          <div class="add-row"><button class="btn small" data-copy="title">Copy title</button><button class="btn small" data-copy="description">Copy description</button><button class="btn small" data-copy="tags">Copy tags</button></div>
          <div class="copybox" style="margin-top:10px"><pre>${esc(f.youtubeTxt || '')}</pre></div></div>` : ''}
      </div>
    </div>`;
  $('.steps-list').append($('#youtubeControls').content.cloneNode(true));
  const staleWarn = $('#youtubeStaleWarn');
  if (f.staleExport && staleWarn) {
    staleWarn.textContent = '⚠ Project đã có chỉnh sửa mới hơn video xuất gần nhất — nên bấm "Make video" lại trước khi upload!';
    staleWarn.classList.remove('hidden');
  }
  const pubBox = $('#youtubePublishedBox');
  const pinBox = $('#youtubePinBox');
  if (f.published?.url && pubBox) {
    const p = f.published;
    pubBox.innerHTML = '<b>✅ Đã upload lên YouTube</b> (' + esc(p.privacy) +
      (p.publishAt ? ' · Hẹn giờ: ' + esc(new Date(p.publishAt).toLocaleString('vi-VN')) : '') + ')<br>' +
      '<div class="add-row" style="margin-top:6px">' +
      '<a class="btn small primary" href="' + esc(p.url) + '" target="_blank" rel="noopener">▶ Mở video</a>' +
      '<a class="btn small ghost" href="' + esc(p.studioUrl) + '" target="_blank" rel="noopener">⚙ YouTube Studio</a>' +
      '<button type="button" class="btn small ghost" id="youtubeCopyUrl">📋 Copy link</button></div>' +
      (p.thumbnailWarning ? '<div class="hint" style="color:var(--warn);margin-top:4px">⚠ Ảnh bìa: ' + esc(p.thumbnailWarning) + '</div>' : '');
    pubBox.classList.remove('hidden');
    $('#youtubeCopyUrl').onclick = () => navigator.clipboard.writeText(p.url).then(() => toast('Đã copy link video ✓', 'ok'));
  }
  if (f.video && pinBox) {
    const titleShort = (yt.title || S.name || '').replace(/#\S+/g, '').trim();
    $('#youtubePinInput').value = 'Pha này mấy ông chấm mấy điểm? 👇 Ai thích xem highlight ' + (titleShort ? 'kiểu này ' : '') + 'nhớ đăng ký kênh ủng hộ W1 Play nha!';
    pinBox.classList.remove('hidden');
    $('#youtubePinCopy').onclick = () => navigator.clipboard.writeText($('#youtubePinInput').value).then(() => toast('Đã copy bình luận ghim ✓', 'ok'));
  }
  $('#youtubeUpload').onclick = () => {
    const privacy = $('#youtubePrivacy').value;
    const rawSchedule = ($('#youtubePublishAt')?.value || '').trim();
    const publishAt = rawSchedule ? new Date(rawSchedule).toISOString() : undefined;
    const noThumbnail = Boolean($('#youtubeNoThumb')?.checked);
    if (f.staleExport && !confirm('Project có chỉnh sửa mới hơn video đã xuất. Vẫn upload bản cũ?')) return;
    if (privacy === 'public' && !publishAt && !confirm('Publish the last export of ' + S.name + ' publicly on YouTube?')) return;
    startYouTubeJob('/api/projects/' + encodeURIComponent(S.name) + '/upload-youtube', { privacy, ...(publishAt ? { publishAt } : {}), noThumbnail });
  };
  refreshYouTube();
  $$('[data-run]').forEach((b) => b.onclick = () => runJob(b.dataset.run, {
    revoice: $('#optRevoice')?.checked,
    noCache: $('#optNoCache')?.checked,
    targetMin: Number($('#optLongMin')?.value) || 22,
  }));
  const oo = $('#openOut'); if (oo) oo.onclick = () => api('POST', '/api/open', { path: f.video.path }).catch((err) => toast(err.message, 'err'));
  $$('[data-copy]').forEach((b) => b.onclick = () => {
    const k = b.dataset.copy; const val = k === 'tags' ? (yt.tags || []).join(', ') : (yt[k] || '');
    navigator.clipboard.writeText(val).then(() => toast('Copied ' + k + ' ✓', 'ok'));
  });
  bindStoryboardCard();
}

// ---------- tab: history ----------
function tabHistory() {
  const snaps = S.data.snapshots || [];
  const tag = (f) => (f.includes('before-save') ? 'before a save' : f.includes('before-restore') ? 'before an undo' : 'at a render');
  $('#tabBody').innerHTML = `
    <div class="card"><h2>History (undo)</h2><p class="hint">A backup is kept every time you save or render. Restore any version — your current version is backed up first, so nothing is lost.</p>
      ${snaps.length ? snaps.map((s) => `<div class="snap"><span class="when">${new Date(s.mtime).toLocaleString()}</span><span class="tag">${tag(s.file)}</span><button class="btn small" data-restore="${esc(s.file)}">Restore</button></div>`).join('') : '<p class="hint">No backups yet.</p>'}
    </div>
    <div class="card"><details class="advanced"><summary>Advanced: edit the raw project file (JSON)</summary>
      <textarea id="rawJson" spellcheck="false">${esc(JSON.stringify(S.edit, null, 2))}</textarea>
      <div class="add-row"><button class="btn" id="applyJson">Apply changes</button></div></details></div>`;
  $$('[data-restore]').forEach((b) => b.onclick = async () => {
    if (!S.connected || S.data.writing || projectBusy()) return;
    if (S.dirty && !confirm('Discard unsaved changes and restore this version?')) return;
    const data = S.data;
    const draft = JSON.stringify(S.edit);
    data.writing = true;
    updateSaveState();
    try {
      const r = await api('POST', '/api/projects/' + encodeURIComponent(S.name) + '/restore', {
        file: b.dataset.restore, expectedRevision: data.revision,
      });
      if (data !== S.data) return;
      data.revision = r.revision;
      data.snapshots = r.snapshots;
      if (JSON.stringify(S.edit) === draft) { S.edit = r.edit; S.validation = r.validation; S.dirty = false; }
      toast('Restored ✓', 'ok');
      renderProject();
      loadStatus().catch(() => {});
    } catch (err) {
      if (data === S.data) toast('Could not restore: ' + err.message, 'err');
    } finally {
      data.writing = false;
      if (data === S.data) updateSaveState();
    }
  });
  $('#applyJson').onclick = () => {
    try { const j = JSON.parse($('#rawJson').value); if (!Array.isArray(j.clips)) throw new Error('missing "clips" list'); S.edit = j; markDirty(); toast('Applied — click Save to keep it.', 'ok'); }
    catch (err) { toast('Invalid JSON: ' + err.message, 'err'); }
  };
}

// ---------- jobs ----------
async function runJob(action, opts = {}) {
  try {
    const data = S.data;
    if (S.dirty && !(await save(true))) return;
    if (data !== S.data || !S.connected) return;
    const j = await api('POST', '/api/job/start', { action, project: S.name, ...opts });
    S.log = []; onJobState(j);
  } catch (e) { toast(e.message, 'err'); }
}
function updateJobButtons() {
  const blocked = !S.connected || jobBusy();
  const upload = $('#youtubeUpload');
  if (upload) {
    upload.disabled = blocked || upload.dataset.ready !== 'true';
    $('#youtubePrivacy').disabled = blocked;
    $('#youtubeConnect').disabled = blocked || !$('#youtubeConnect').onclick;
  }
  $$('[data-run]').forEach((b) => b.disabled = blocked || (b.dataset.run === 'render' && !S.validation?.ok));
  $('#jobCancel').disabled = !S.connected;
  $('#newGo').disabled = blocked || ($('#newForm').dataset.tab === 'file' && !$('#videoSelect').value);
  updateSaveState();
}
function onJobState(j) {
  const prev = S.job;
  if (j && prev?.id === j.id && (j.status === 'running' && prev.status !== 'running' ||
    j.status === 'cancelling' && !jobBusy())) return;
  S.job = j;
  const bar = $('#jobBar');
  if (!j) {
    bar.classList.add('hidden');
    updateJobButtons();
    return;
  }
  bar.classList.remove('hidden', 'done', 'failed', 'cancelled', 'cancelling');
  bar.classList.add(j.status);
  const step = j.steps[j.step];
  const detail = step ? ' — ' + (j.steps.length > 1 ? (j.step + 1) + '/' + j.steps.length + ': ' : '') + step : '';
  const labels = { running: j.title + detail, cancelling: 'Stopping ' + j.title + '…', done: '✓ ' + j.title + ' finished',
    failed: '✖ ' + (j.error || j.title + ' failed'), cancelled: j.title + ' stopped' };
  $('#jobText').textContent = labels[j.status];
  $('#jobCancel').classList.toggle('hidden', !jobBusy());
  $('#jobCancel').textContent = j.status === 'cancelling' ? 'Retry stop' : 'Stop';
  setProgress(jobBusy() ? j.progress : 100);
  if (j.log) { S.log = j.log.slice(); renderLog(); }
  $('#logTitle').textContent = j.title + (j.project ? ' · ' + j.project : '');
  if (prev?.id === j.id && ['running', 'cancelling'].includes(prev.status) && !jobBusy()) {
    jobFinished(j).catch((err) => { if (S.connected) toast(err.message, 'err'); });
  }
  updateJobButtons();
}
function setProgress(p) {
  const el = $('#jobProgress');
  if (p == null) { el.classList.add('indeterminate'); el.style.width = ''; } else { el.classList.remove('indeterminate'); el.style.width = p + '%'; }
}
async function jobFinished(j) {
  if (j.status === 'failed') { toast(j.error || 'Something went wrong — see details.', 'err'); $('#logDrawer').classList.remove('hidden'); }
  if (j.status === 'done') toast(`${j.title} finished ✓`, 'ok');
  if (j.action === 'youtube-auth' || j.action === 'upload-youtube') return refreshYouTube();
  if (j.action === 'daily-news') {
    window.dispatchEvent(new CustomEvent('daily-render-finished', {detail:j}));
    return;
  }
  await loadStatus();
  if (j.status !== 'done') return;
  if (j.action === 'fetch') { toast('Downloaded! Now pick it under “From my input folder” to create a project.', 'ok'); openNewDialog('file'); }
  else if (j.action === 'new' && j.project) await openProject(j.project);
  else if (j.project === S.name) refreshFiles();
}
function renderLog() { const pre = $('#logBody'); pre.textContent = S.log.join('\n'); pre.scrollTop = pre.scrollHeight; }
function updateConnection(online) {
  S.connected = online;
  $('#connectionStatus').classList.toggle('hidden', online);
  updateJobButtons();
}
function connectStream() {
  const es = new EventSource('/api/job/stream');
  es.onopen = async () => {
    updateConnection(true);
    try {
      await loadStatus();
      if (S.name && !S.data.writing) await refreshFiles();
      if (S.dirty) scheduleValidate();
    } catch (error) {
      if (S.connected) toast('Could not refresh Studio: ' + error.message, 'err');
    }
  };
  es.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === 'state') onJobState(d.job);
    else if (d.type === 'log' && d.jobId === S.job?.id) {
      S.log.push(d.line);
      if (S.log.length > 1500) S.log.shift();
      if (!$('#logDrawer').classList.contains('hidden')) renderLog();
      if (jobBusy()) setProgress(d.progress);
    }
  };
  es.onerror = () => {
    updateConnection(false);
    onJobState(null);
  };
}

// ---------- delete project dialog ----------
let delInfo = null;
let delReqSeq = 0;
function updateDelTotal() {
  if (!delInfo) return;
  let total = delInfo.workingMb;
  if (delInfo.hasOutput && $('#delOut').checked) total += delInfo.outputMb;
  if (delInfo.source && !delInfo.source.sharedBy.length && !delInfo.source.unresolved.length && $('#delSrc').checked) total += delInfo.source.sizeMb;
  $('#delTotal').textContent = `Will permanently free ~${total.toFixed(1)} MB`;
}
async function openDeleteDialog() {
  if (!S.name) return;
  const requestedName = S.name;
  const seq = ++delReqSeq;
  try {
    const info = await api('GET', `/api/projects/${encodeURIComponent(requestedName)}/clean-info`);
    if (seq !== delReqSeq || requestedName !== S.name) return;
    delInfo = info;
    $('#delSummary').textContent = `Choose what to delete for "${delInfo.name}". This cannot be undone.`;
    $('#delWorkMb').textContent = delInfo.workingMb + ' MB';
    $('#delOutRow').classList.toggle('hidden', !delInfo.hasOutput);
    $('#delOut').checked = delInfo.hasOutput;
    $('#delOutMb').textContent = delInfo.outputMb + ' MB';
    const src = delInfo.source;
    $('#delSrcRow').classList.toggle('hidden', !src);
    $('#delSrcNote').classList.add('hidden');
    if (src) {
      $('#delSrcName').textContent = src.name;
      $('#delSrcMb').textContent = src.sizeMb + ' MB';
      $('#delSrc').checked = false;
      $('#delSrc').disabled = !!(src.sharedBy.length || src.unresolved.length);
      if (src.unresolved.length) {
        $('#delSrcNote').textContent = "Kept safe. Could not verify source references in: " + src.unresolved.join(', ');
        $('#delSrcNote').classList.remove('hidden');
      } else if (src.sharedBy.length > 0) {
        $('#delSrcNote').textContent = `Kept safe — still used by: ${src.sharedBy.join(', ')}`;
        $('#delSrcNote').classList.remove('hidden');
      }
    }
    updateDelTotal();
    $('#deleteDialog').showModal();
  } catch (e) { toast(e.message, 'err'); }
}

// ---------- new video dialog ----------
function openNewDialog(tab = 'youtube', prefill = null) {
  const sel = $('#videoSelect');
  const inputs = (S.status && S.status.input) || [];
  sel.innerHTML = inputs.length ? inputs.map((v) => `<option value="${esc(v.name)}">${esc(v.name)} (${v.sizeMb} MB)</option>`).join('') : '<option value="">(input folder is empty)</option>';
  setNewTab(tab);
  const f = $('#newForm');
  if (prefill && f) {
    if (prefill.url != null) f.elements.url.value = prefill.url;
    if (prefill.fname != null) f.elements.fname.value = prefill.fname;
    if (prefill.section != null) f.elements.section.value = prefill.section;
  }
  const dialog = $('#newDialog');
  if (!dialog.open) dialog.showModal();
  if (prefill?.focusSection && f?.elements?.section) f.elements.section.focus();
}
window.openNewDialog = openNewDialog;
function setNewTab(tab) {
  $$('#newTabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('#newForm [data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab));
  $('#newGo').textContent = tab === 'youtube' ? 'Download' : 'Create project';
  $('#newForm').dataset.tab = tab;
  updateJobButtons();
}

// ---------- settings / API key dialog ----------
async function openSettingsDialog() {
  try {
    const info = await api('GET', '/api/settings');
    const box = $('#keyStatusBox');
    box.className = 'key-status' + (info.geminiConfigured ? ' ok' : '');
    box.textContent = info.geminiConfigured
      ? `✓ Đã lưu Gemini API Key (${info.geminiKeyMask}) — sẵn sàng chạy AI Vision.`
      : 'Chưa có Gemini API Key. Dán key vào ô bên dưới để mở khóa AI Vision.';
    $('#geminiKeyInput').value = '';
    $('#geminiKeyInput').placeholder = info.geminiConfigured
      ? 'Để trống nếu muốn giữ nguyên key hiện tại, hoặc dán key mới...'
      : 'Dán key dạng AIzaSy... vào đây';
    $('#geminiModelSel').value = info.geminiModel || 'gemini-3.7-flash';
    $('#clearKeyBtn').classList.toggle('hidden', !info.geminiConfigured);
    const dlg = $('#settingsDialog');
    if (!dlg.open) dlg.showModal();
  } catch (e) { toast(e.message, 'err'); }
}

// ---------- boot ----------
window.addEventListener('DOMContentLoaded', async () => {
  $('#newBtn').onclick = () => openNewDialog();
  $('#settingsBtn').onclick = () => openSettingsDialog();
  $('#helpBtn').onclick = () => $('#helpDialog').showModal();
  $('#settingsForm').onsubmit = async (ev) => {
    if (ev.submitter && ev.submitter.value === 'cancel') return;
    ev.preventDefault();
    const rawKey = $('#geminiKeyInput').value.trim();
    const payload = { geminiModel: $('#geminiModelSel').value };
    if (rawKey) payload.geminiApiKey = rawKey;
    try {
      await api('PUT', '/api/settings', payload);
      await loadStatus();
      if (S.name && S.tab === 'clips') renderProject();
      $('#settingsDialog').close();
      toast('Saved Gemini settings ✓', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  };
  $('#clearKeyBtn').onclick = async () => {
    if (!confirm('Remove the saved Gemini API key?')) return;
    try {
      await api('PUT', '/api/settings', { geminiApiKey: '' });
      await loadStatus();
      if (S.name && S.tab === 'clips') renderProject();
      $('#settingsDialog').close();
      toast('Gemini API key removed.', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  };
  $('#openInput').onclick = async () => {
    if (!S.status) return;
    try { await api('POST', '/api/open', { path: S.status.inputDir }); }
    catch (err) { toast(err.message, 'err'); }
  };
  $('#videoSelect').onchange = updateJobButtons;
  $$('#newTabs button').forEach((b) => b.onclick = () => setNewTab(b.dataset.tab));
  $('#newRefresh').onclick = async () => { try { await loadStatus(); openNewDialog($('#newForm').dataset.tab); } catch (err) { toast(err.message, 'err'); } };
  $('#newForm').onsubmit = async (ev) => {
    if (ev.submitter && ev.submitter.value === 'cancel') return;
    ev.preventDefault();
    const fd = new FormData(ev.target), tab = ev.target.dataset.tab;
    try {
      const sec = (fd.get('section') || '').trim();
      const body = tab === 'youtube'
        ? { action: 'fetch', url: fd.get('url').trim(), name: fd.get('fname').trim(), quality: fd.get('quality') || '1080p30', ...(sec ? { section: sec } : {}) }
        : { action: 'new', video: fd.get('video'), name: fd.get('pname').trim(), format: fd.get('format') || 'short' };
      if (tab === 'file' && !body.video) throw new Error('Copy a video into the input folder first.');
      const j = await api('POST', '/api/job/start', body);
      S.log = []; onJobState(j); $('#newDialog').close();
    } catch (e) { toast(e.message, 'err'); }
  };
  $('#delOut').onchange = updateDelTotal;
  $('#delSrc').onchange = updateDelTotal;
  $('#deleteForm').onsubmit = async (ev) => {
    if (ev.submitter && ev.submitter.value === 'cancel') return;
    ev.preventDefault();
    if (!delInfo || !delInfo.name || !delInfo.revision) return;
    const target = delInfo.name;
    const expectedRevision = delInfo.revision;
    try {
      const r = await api('POST', `/api/projects/${encodeURIComponent(target)}/delete`, {
        expectedRevision,
        deleteOutput: !!(delInfo.hasOutput && $('#delOut').checked),
        deleteSource: !!(delInfo.source && !delInfo.source.sharedBy.length && !delInfo.source.unresolved.length && $('#delSrc').checked),
      });
      $('#deleteDialog').close();
      delInfo = null;
      if (S.name === target) {
        S.name = null; S.data = null; S.edit = null; S.dirty = false;
        location.hash = '';
        $('#main').innerHTML = `<div class="empty"><h1>Deleted "${esc(target)}" ✓</h1><p>Freed ${r.freedMb} MB. Pick another project on the left or start a new video.</p><button class="btn primary" onclick="openNewDialog()">Start a new video</button></div>`;
      }
      await loadStatus();
      toast(`Deleted "${target}" — freed ${r.freedMb} MB ✓`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  };
  $('#jobCancel').onclick = async () => {
    const j = S.job;
    if (!j || !confirm('Stop the current task?')) return;
    try { await api('POST', '/api/job/cancel', { jobId: j.id }); }
    catch (err) { toast(err.message, 'err'); }
  };
  $('#jobLogBtn').onclick = () => { $('#logDrawer').classList.toggle('hidden'); renderLog(); };
  $('#logClose').onclick = () => $('#logDrawer').classList.add('hidden');
  $('#logCopy').onclick = () => navigator.clipboard.writeText(S.log.join('\n')).then(() => toast('Log copied', 'ok'));
  document.addEventListener('keydown', (ev) => {
    if (!$('#dailyWorkspace').classList.contains('hidden')) return;
    const mod = ev.ctrlKey || ev.metaKey;
    const k = ev.key.toLowerCase();
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (mod && k === 's') { ev.preventDefault(); if (S.dirty) save(); return; }
    if (mod && !typing && k === 'z' && !ev.shiftKey) { ev.preventDefault(); doUndo(); return; }
    if (mod && !typing && (k === 'y' || (k === 'z' && ev.shiftKey))) { ev.preventDefault(); doRedo(); return; }
    if (S.tab==='timeline' && mod && !typing && ['c','v'].includes(k) && !document.querySelector('dialog[open]')) {
      ev.preventDefault(); $(k==='c'?'#tlCopy':'#tlPaste')?.click(); return;
    }
    if (typing || mod || ev.altKey || !S.name) return;
    if (S.tab==='timeline' && !document.querySelector('dialog[open]')) {
      if (k==='s') $('#tlSplit')?.click();
      if (ev.code==='Space') {ev.preventDefault();$('#tlPlay')?.click();}
      if (k==='delete') $('#tlDelete')?.click();
      return;
    }
    if (S.tab === 'clips') {
      const v = $('#srcVideo');
      if (!v) return;
      if (ev.code === 'Space') { ev.preventDefault(); v.paused ? v.play() : v.pause(); }
      else if (k === 'i') { ev.preventDefault(); $('#btnSetIn')?.click(); }
      else if (k === 'o') { ev.preventDefault(); $('#btnSetOut')?.click(); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); v.currentTime = Math.max(0, v.currentTime - 1); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); v.currentTime = v.currentTime + 1; }
    }
  });
  window.addEventListener('beforeunload', (ev) => { if (S.dirty) { ev.preventDefault(); ev.returnValue = ''; } });
  connectStream();
  try {
    await loadStatus();
    const want = decodeURIComponent(location.hash.slice(1));
    if (want && S.status.projects.some((p) => p.name === want)) openProject(want);
  } catch (e) { toast('Could not reach the Studio server: ' + e.message, 'err'); }
});
