// Interactive Storyboard viewer for W1 Studio (Tab 4).
// Renders individual 640px in/mid/out frames per clip with instant switching,
// filters, a keyboard-navigable lightbox, and quick jumps back to Clips / Text tabs.
const SB = { project: null, filter: 'all', mode: {}, lb: null };
const SB_MODES = ['in', 'mid', 'out'];

function sbRows() {
  const rows = S.data?.storyboardMeta?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.filter((r) => Number.isSafeInteger(r?.index) && r.index > 0);
}

function renderStoryboardCard() {
  if (SB.project !== S.name) { SB.project = S.name; SB.filter = 'all'; SB.mode = {}; SB.lb = null; }
  const f = S.data?.files || {};
  const meta = S.data?.storyboardMeta;
  const rows = sbRows();
  if (!rows.length) {
    if (!f.storyboard) return '';
    return `<div class="card" style="margin-top:16px"><h2>Storyboard</h2>
      <p class="hint">Bấm <b>Refresh preview</b> để bật chế độ xem từng clip tương tác (in / mid / out).</p>
      <img class="preview-img" src="${media(f.storyboard)}" onclick="window.open(this.src)"></div>`;
  }
  const warnCount = rows.filter((r) => r.warnings).length;
  const chatCount = rows.filter((r) => r.chatZoom).length;
  const filtered = rows.filter((r) => {
    if (SB.filter === 'warn') return Boolean(r.warnings);
    if (SB.filter === 'chat') return Boolean(r.chatZoom);
    return true;
  });
  return `<div class="card sb-card" style="margin-top:16px">
    <div class="sb-header">
      <div>
        <h2 style="margin:0">Storyboard tương tác</h2>
        <p class="hint" style="margin:4px 0 0">${rows.length} clip · ${esc(meta.totalSec)}s · Bấm <b>In / Mid / Out</b> để đổi khung hình hoặc bấm vào ảnh để phóng to.</p>
      </div>
      ${f.storyboard ? `<button class="btn small ghost" id="sbOpenSheet">Mở ảnh tổng</button>` : ''}
    </div>
    <div class="sb-filters">
      <button class="btn small ${SB.filter === 'all' ? 'primary' : 'ghost'}" data-sb-filter="all">Tất cả (${rows.length})</button>
      <button class="btn small ${SB.filter === 'warn' ? 'primary' : 'ghost'}" data-sb-filter="warn">⚠ Cảnh báo (${warnCount})</button>
      <button class="btn small ${SB.filter === 'chat' ? 'primary' : 'ghost'}" data-sb-filter="chat">💬 Chat Zoom (${chatCount})</button>
    </div>
    <div class="sb-list">
      ${filtered.length ? filtered.map((r) => {
        const mode = SB.mode[r.index];
        const cur = SB_MODES.includes(mode) ? mode : 'mid';
        const src = r.images?.[cur] || r.images?.mid || '';
        const talkingCls = r.talking ? ' talking' : '';
        return `<div class="sb-item${r.warnings ? ' has-warn' : ''}" data-sb-row="${r.index}">
          <div class="sb-media${talkingCls}">
            <div class="sb-thumb-wrap" data-sb-zoom="${r.index}" title="Bấm để phóng to (phím ← / → để lướt)">
              <img class="sb-thumb" src="${media(src)}" alt="Clip ${r.index} (${cur})" loading="lazy">
              <span class="sb-badge">${cur.toUpperCase()}</span>
            </div>
            <div class="sb-seg">
              ${SB_MODES.map((m) => `<button type="button" class="sb-seg-btn${m === cur ? ' active' : ''}" data-sb-mode="${r.index}:${m}">${m.toUpperCase()}</button>`).join('')}
            </div>
          </div>
          <div class="sb-info">
            <div class="sb-meta">
              <b>#${r.index}</b>
              <span>TL ${esc(r.tlRange)}</span>
              <span class="sb-dot">·</span>
              <span>SRC ${esc(r.srcRange)}</span>
              ${r.chatZoom ? '<span class="sb-pill chat">CHAT ZOOM</span>' : ''}
            </div>
            <div class="sb-headline">${esc(r.headline || '(không có headline)')}</div>
            <p class="sb-line"><b>VO:</b> ${esc(r.vo || '—')}</p>
            ${r.overlays ? `<p class="sb-line muted"><b>Overlays:</b> ${esc(r.overlays)}</p>` : ''}
            ${r.warnings ? `<p class="sb-warn">⚠ ${esc(r.warnings)}</p>` : ''}
            <div class="sb-actions">
              <button type="button" class="btn small" data-sb-zoom="${r.index}">🔍 Phóng to</button>
              <button type="button" class="btn small ghost" data-sb-jump-clip="${r.index - 1}">✂ Sửa clip</button>
              <button type="button" class="btn small ghost" data-sb-jump-text="${r.index - 1}">🎙 Sửa text/VO</button>
            </div>
          </div>
        </div>`;
      }).join('') : '<p class="hint" style="padding:12px 0">Không có clip nào khớp bộ lọc này.</p>'}
    </div>
  </div>`;
}

function setSbMode(index, mode) {
  const row = sbRows().find((r) => r.index === index);
  if (!row || !row.images?.[mode]) return;
  SB.mode[index] = mode;
  const item = $(`[data-sb-row="${index}"]`);
  if (!item) return;
  const img = item.querySelector('.sb-thumb');
  const badge = item.querySelector('.sb-badge');
  if (img) { img.src = media(row.images[mode]); img.alt = `Clip ${index} (${mode})`; }
  if (badge) badge.textContent = mode.toUpperCase();
  item.querySelectorAll('.sb-seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.sbMode === `${index}:${mode}`);
  });
}

function renderSbLightbox() {
  const dlg = $('#sbLightbox');
  if (!dlg || !SB.lb) return;
  const rows = sbRows();
  const row = rows.find((r) => r.index === SB.lb.index);
  if (!row) { dlg.close(); return; }
  const mode = SB_MODES.includes(SB.lb.mode) ? SB.lb.mode : 'mid';
  const src = row.images?.[mode] || row.images?.mid || '';
  const pos = rows.indexOf(row);
  dlg.innerHTML = `
    <div class="sb-lb-head">
      <div>
        <b>Clip #${row.index} / ${rows.length}</b>
        <span class="hint" style="margin-left:8px">TL ${esc(row.tlRange)} · SRC ${esc(row.srcRange)}</span>
      </div>
      <div class="sb-lb-modes">
        ${SB_MODES.map((m, i) => `<button type="button" class="btn small ${m === mode ? 'primary' : 'ghost'}" data-lb-mode="${m}">${i + 1}: ${m.toUpperCase()}</button>`).join('')}
        <button type="button" class="btn small ghost" id="sbLbClose">✕ Đóng</button>
      </div>
    </div>
    <div class="sb-lb-stage">
      <img src="${media(src)}" alt="Clip ${row.index} ${mode}">
    </div>
    <div class="sb-lb-copy">
      <div class="sb-headline">${esc(row.headline || '(không có headline)')}</div>
      <p class="sb-line"><b>VO:</b> ${esc(row.vo || '—')}</p>
      ${row.captions ? `<p class="sb-line muted"><b>Captions:</b> ${esc(row.captions)}</p>` : ''}
      ${row.overlays ? `<p class="sb-line muted"><b>Overlays:</b> ${esc(row.overlays)}</p>` : ''}
      ${row.warnings ? `<p class="sb-warn">⚠ ${esc(row.warnings)}</p>` : ''}
    </div>
    <div class="dialog-actions" style="margin-top:12px">
      <button type="button" class="btn small" id="sbLbPrev" ${pos <= 0 && mode === 'in' ? 'disabled' : ''}>← Trước</button>
      <button type="button" class="btn small" id="sbLbNext" ${pos >= rows.length - 1 && mode === 'out' ? 'disabled' : ''}>Sau →</button>
      <span class="hint" style="margin-left:6px">Phím ←/→ lướt frame · 1/2/3 chọn In/Mid/Out · Esc đóng</span>
      <span class="spacer"></span>
      <button type="button" class="btn small ghost" id="sbLbEditClip">✂ Sửa clip này</button>
    </div>`;
  dlg.querySelectorAll('[data-lb-mode]').forEach((b) => b.onclick = () => {
    SB.lb.mode = b.dataset.lbMode;
    setSbMode(row.index, SB.lb.mode);
    renderSbLightbox();
  });
  $('#sbLbClose').onclick = () => dlg.close();
  $('#sbLbPrev').onclick = () => stepSbLightbox(-1);
  $('#sbLbNext').onclick = () => stepSbLightbox(1);
  $('#sbLbEditClip').onclick = () => { dlg.close(); jumpToClipFromStoryboard(row.index - 1, 'clips'); };
}

function openSbLightbox(index) {
  const dlg = $('#sbLightbox');
  if (!dlg) return;
  SB.lb = { index, mode: SB.mode[index] || 'mid' };
  renderSbLightbox();
  if (!dlg.open) dlg.showModal();
}

function stepSbLightbox(delta) {
  if (!SB.lb) return;
  const rows = sbRows();
  const pos = rows.findIndex((r) => r.index === SB.lb.index);
  if (pos < 0) return;
  const mIdx = SB_MODES.indexOf(SB.lb.mode);
  const nextFlat = pos * 3 + mIdx + delta;
  if (nextFlat < 0 || nextFlat >= rows.length * 3) return;
  const nextRow = rows[Math.floor(nextFlat / 3)];
  const nextMode = SB_MODES[nextFlat % 3];
  SB.lb = { index: nextRow.index, mode: nextMode };
  setSbMode(nextRow.index, nextMode);
  renderSbLightbox();
}

function jumpToClipFromStoryboard(clipIdx, targetTab) {
  const clip = S.edit?.clips?.[clipIdx];
  S.tab = targetTab;
  renderProject();
  if (targetTab === 'clips' && clip) {
    const v = $('#srcVideo');
    if (v) {
      const seek = () => { try { v.currentTime = f2s(clip.src); } catch {} };
      if (v.readyState >= 1) seek(); else v.addEventListener('loadedmetadata', seek, { once: true });
    }
    const rowEl = $(`.clip-item[data-i="${clipIdx}"]`);
    if (rowEl) { rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); rowEl.classList.add('sb-flash'); setTimeout(() => rowEl.classList.remove('sb-flash'), 1400); }
  }
}

function bindStoryboardCard() {
  const openSheet = $('#sbOpenSheet');
  if (openSheet && S.data?.files?.storyboard) {
    openSheet.onclick = () => window.open(media(S.data.files.storyboard));
  }
  $$('[data-sb-filter]').forEach((b) => b.onclick = () => {
    SB.filter = b.dataset.sbFilter;
    tabMake();
  });
  $$('[data-sb-mode]').forEach((b) => b.onclick = () => {
    const [idx, mode] = b.dataset.sbMode.split(':');
    setSbMode(Number(idx), mode);
  });
  $$('[data-sb-zoom]').forEach((el) => el.onclick = () => openSbLightbox(Number(el.dataset.sbZoom)));
  $$('[data-sb-jump-clip]').forEach((b) => b.onclick = () => jumpToClipFromStoryboard(Number(b.dataset.sbJumpClip), 'clips'));
  $$('[data-sb-jump-text]').forEach((b) => b.onclick = () => jumpToClipFromStoryboard(Number(b.dataset.sbJumpText), 'text'));
}

window.addEventListener('keydown', (e) => {
  const dlg = $('#sbLightbox');
  if (!dlg || !dlg.open) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); stepSbLightbox(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepSbLightbox(1); }
  else if (e.key === '1' || e.key === '2' || e.key === '3') {
    e.preventDefault();
    const m = SB_MODES[Number(e.key) - 1];
    SB.lb.mode = m;
    setSbMode(SB.lb.index, m);
    renderSbLightbox();
  }
});
