// Interactive Cover Plate Editor for W1 Studio (Tab 3).
// 1) Live source-frame cropper (2:1 locked draggable/resizable box -> cover.plateCrop)
// 2) Live cover placement overlay (draggable plate box on 9:16 cover + scale -> cover.plateX/Y/Scale)
function coverDefaults() {
  const e = S.edit;
  e.cover = e.cover || {};
  const cv = e.cover;
  const sw = e._source?.width || 1920;
  const sh = e._source?.height || 1080;
  const crop = Array.isArray(cv.plateCrop) && cv.plateCrop.length === 4
    ? cv.plateCrop.map(Number)
    : [0, Math.round(sh * 0.12), sw, Math.round(sh * 0.12 + sw / 2)];
  const scale = Number.isFinite(Number(cv.plateScale)) ? Math.max(50, Math.min(108, Number(cv.plateScale))) : 100;
  const pw = Math.round(944 * scale / 100);
  const ph = Math.round(472 * scale / 100);
  const px = Number.isFinite(Number(cv.plateX)) ? Math.round(Number(cv.plateX)) : 540;
  const py = Number.isFinite(Number(cv.plateY)) ? Math.round(Number(cv.plateY)) : 1480;
  return { cv, sw, sh, crop, scale, pw, ph, px, py };
}

function renderCoverCropper() {
  const { cv, sw, sh, crop, scale, px, py } = coverDefaults();
  const sec = Number.isFinite(Number(cv.frameSeconds)) ? Number(cv.frameSeconds) : 0;
  const dur = S.edit._source?.seconds || Math.max(sec + 1, 60);
  return `
    <div class="cv-editor">
      <div class="cv-subhead">
        <b>1. Chọn frame &amp; kéo vùng crop cho khung nhỏ (tỉ lệ 2:1)</b>
        <span class="hint" id="cvCropReadout">[${crop.join(', ')}]</span>
      </div>
      <div class="cv-crop-stage" id="cvCropStage">
        <video id="cvSourceVid" src="${media(S.edit.source)}" preload="metadata" muted playsinline></video>
        <div class="cv-crop-box" id="cvCropBox" title="Kéo để di chuyển vùng crop">
          <span class="cv-crop-tag">Vùng cắt gameplay</span>
          <div class="cv-crop-handle" id="cvCropHandle" title="Kéo góc này để phóng to / thu nhỏ"></div>
        </div>
      </div>
      <div class="cv-scrub-row">
        <button type="button" class="btn small ghost" data-cv-step="-5">-5s</button>
        <button type="button" class="btn small ghost" data-cv-step="-1">-1s</button>
        <input type="range" id="cvScrub" min="0" max="${Math.max(1, Math.floor(dur))}" step="0.5" value="${sec}">
        <button type="button" class="btn small ghost" data-cv-step="1">+1s</button>
        <button type="button" class="btn small ghost" data-cv-step="5">+5s</button>
        <button type="button" class="btn small ghost" id="cvCropReset">Reset crop</button>
      </div>

      <div class="cv-subhead" style="margin-top:14px">
        <b>2. Kích thước &amp; vị trí khung nhỏ trên Cover</b>
        <span class="hint" id="cvPosReadout">X ${px} · Y ${py} · ${scale}%</span>
      </div>
      <div class="cv-scrub-row">
        <span class="hint" style="min-width:52px">Cỡ khung</span>
        <input type="range" id="cvScale" min="55" max="108" step="1" value="${scale}">
        <button type="button" class="btn small ghost" id="cvCenterX">Căn giữa X</button>
        <button type="button" class="btn small ghost" id="cvResetPos">Mặc định</button>
      </div>
      <p class="hint" style="margin:6px 0 0">Kéo trực tiếp khung viền xanh bên cột <b>Current cover</b> để di chuyển vị trí, rồi bấm <b>Rebuild cover only</b> để xuất ảnh mới.</p>
    </div>`;
}

function renderCoverPreviewStage(coverFile) {
  const land = typeof window.isLandscape === 'function' && window.isLandscape(S.edit);
  return `
    <div class="cv-stage ${land ? 'is-landscape' : ''}" id="cvPreviewStage">
      ${coverFile ? `<img class="preview-img" src="${media(coverFile)}" alt="Current cover" draggable="false">` : '<div class="cv-stage-empty">Chưa có ảnh cover — bấm Rebuild cover only</div>'}
      ${land ? '' : `<div class="cv-guide-x" id="cvGuideX"></div>
      <div class="cv-plate-drag" id="cvPlateDrag" title="Kéo để đặt lại vị trí khung nhỏ trên cover">
        <span class="cv-plate-label" id="cvPlateLabel">Kéo đổi vị trí</span>
      </div>`}
    </div>
    ${coverFile ? `<div class="add-row" style="margin-top:8px"><button type="button" class="btn small ghost" id="cvOpenFull">Mở ảnh gốc kích thước đầy đủ</button></div>` : ''}`;
}

function bindCoverEditor() {
  const stage = $('#cvCropStage');
  const vid = $('#cvSourceVid');
  const box = $('#cvCropBox');
  const handle = $('#cvCropHandle');
  const scrub = $('#cvScrub');
  const previewStage = $('#cvPreviewStage');
  const plateDrag = $('#cvPlateDrag');
  if (!stage || !vid || !box || !previewStage) return;

  const { cv, sw, sh } = coverDefaults();

  const clampCrop = (x1, y1, w) => {
    const minW = Math.round(sw * 0.2);
    const maxW = Math.min(sw, sh * 2);
    w = Math.max(minW, Math.min(maxW, Math.round(w)));
    const h = Math.round(w / 2);
    x1 = Math.max(0, Math.min(sw - w, Math.round(x1)));
    y1 = Math.max(0, Math.min(sh - h, Math.round(y1)));
    return [x1, y1, x1 + w, y1 + h];
  };

  const syncCropBox = () => {
    const { crop } = coverDefaults();
    const [x1, y1, x2, y2] = crop;
    box.style.left = `${(x1 / sw) * 100}%`;
    box.style.top = `${(y1 / sh) * 100}%`;
    box.style.width = `${((x2 - x1) / sw) * 100}%`;
    box.style.height = `${((y2 - y1) / sh) * 100}%`;
    const ro = $('#cvCropReadout');
    if (ro) ro.textContent = `[${x1}, ${y1}, ${x2}, ${y2}]`;
  };

  const syncPlateOverlay = () => {
    const { scale, pw, ph, px, py } = coverDefaults();
    const pl = px - pw / 2;
    const pt = py - ph / 2;
    plateDrag.style.left = `${(pl / 1080) * 100}%`;
    plateDrag.style.top = `${(pt / 1920) * 100}%`;
    plateDrag.style.width = `${(pw / 1080) * 100}%`;
    plateDrag.style.height = `${(ph / 1920) * 100}%`;
    const lbl = $('#cvPlateLabel');
    if (lbl) lbl.textContent = `X ${px} · Y ${py} · ${scale}%`;
    const ro = $('#cvPosReadout');
    if (ro) ro.textContent = `X ${px} · Y ${py} · ${scale}%`;
    const sl = $('#cvScale');
    if (sl) sl.value = String(scale);
  };

  const seekSource = (sec) => {
    const dur = S.edit._source?.seconds || vid.duration || 99999;
    sec = Math.max(0, Math.min(dur - 0.1, Number(sec) || 0));
    cv.frameSeconds = +sec.toFixed(1);
    S.edit.cover = cv;
    const inp = $('#cvFrame');
    if (inp) inp.value = clock(cv.frameSeconds);
    if (scrub) scrub.value = String(cv.frameSeconds);
    if (vid.readyState >= 1) { try { vid.currentTime = cv.frameSeconds; } catch {} }
    markDirty();
  };

  vid.addEventListener('loadedmetadata', () => {
    const s = Number.isFinite(Number(cv.frameSeconds)) ? Number(cv.frameSeconds) : 0;
    try { vid.currentTime = s; } catch {}
  });
  if (vid.readyState >= 1 && Number.isFinite(Number(cv.frameSeconds))) {
    try { vid.currentTime = Number(cv.frameSeconds); } catch {}
  }

  scrub.oninput = () => seekSource(scrub.value);
  $$('[data-cv-step]').forEach((b) => b.onclick = () => seekSource((Number(cv.frameSeconds) || 0) + Number(b.dataset.cvStep)));
  $('#cvCropReset').onclick = () => {
    const w = Math.min(sw, sh * 2);
    const h = Math.round(w / 2);
    cv.plateCrop = [Math.round((sw - w) / 2), Math.round((sh - h) / 2), Math.round((sw + w) / 2), Math.round((sh + h) / 2)];
    S.edit.cover = cv;
    syncCropBox();
    markDirty();
  };

  // Drag / resize crop box on source video
  let cropDrag = null;
  box.onpointerdown = (ev) => {
    ev.preventDefault();
    const isResize = ev.target === handle;
    const rect = stage.getBoundingClientRect();
    const { crop } = coverDefaults();
    cropDrag = { isResize, rect, startX: ev.clientX, startY: ev.clientY, orig: [...crop] };
    box.setPointerCapture(ev.pointerId);
  };
  box.onpointermove = (ev) => {
    if (!cropDrag) return;
    const dx = ((ev.clientX - cropDrag.startX) / cropDrag.rect.width) * sw;
    const dy = ((ev.clientY - cropDrag.startY) / cropDrag.rect.height) * sh;
    const [ox1, oy1, ox2] = cropDrag.orig;
    const ow = ox2 - ox1;
    cv.plateCrop = cropDrag.isResize
      ? clampCrop(ox1, oy1, ow + dx)
      : clampCrop(ox1 + dx, oy1 + dy, ow);
    S.edit.cover = cv;
    syncCropBox();
  };
  box.onpointerup = () => { if (cropDrag) { cropDrag = null; markDirty(); } };
  box.onpointercancel = () => { cropDrag = null; };

  const openFull = $('#cvOpenFull');
  if (openFull && S.data?.files?.cover) openFull.onclick = () => window.open(media(S.data.files.cover));
  syncCropBox();
  if (!plateDrag) return;

  // Drag gameplay plate position on 9:16 cover preview
  const guideX = $('#cvGuideX');
  let plateMove = null;
  plateDrag.onpointerdown = (ev) => {
    ev.preventDefault();
    const rect = previewStage.getBoundingClientRect();
    const { px, py } = coverDefaults();
    plateMove = { rect, startX: ev.clientX, startY: ev.clientY, origX: px, origY: py };
    plateDrag.classList.add('dragging');
    plateDrag.setPointerCapture(ev.pointerId);
  };
  plateDrag.onpointermove = (ev) => {
    if (!plateMove) return;
    const { pw, ph } = coverDefaults();
    const dx = ((ev.clientX - plateMove.startX) / plateMove.rect.width) * 1080;
    const dy = ((ev.clientY - plateMove.startY) / plateMove.rect.height) * 1920;
    let nx = Math.round(plateMove.origX + dx);
    let ny = Math.round(plateMove.origY + dy);
    const snapped = Math.abs(nx - 540) <= 18;
    if (snapped) nx = 540;
    if (guideX) guideX.classList.toggle('show', snapped);
    cv.plateX = Math.max(Math.round(pw / 2), Math.min(1080 - Math.round(pw / 2), nx));
    cv.plateY = Math.max(Math.round(ph / 2), Math.min(1920 - Math.round(ph / 2), ny));
    S.edit.cover = cv;
    syncPlateOverlay();
  };
  const endPlateMove = () => {
    if (!plateMove) return;
    plateMove = null;
    plateDrag.classList.remove('dragging');
    if (guideX) guideX.classList.remove('show');
    markDirty();
  };
  plateDrag.onpointerup = endPlateMove;
  plateDrag.onpointercancel = endPlateMove;

  $('#cvScale').oninput = (ev) => {
    cv.plateScale = Number(ev.target.value);
    const { pw, ph, px, py } = coverDefaults();
    cv.plateX = Math.max(Math.round(pw / 2), Math.min(1080 - Math.round(pw / 2), px));
    cv.plateY = Math.max(Math.round(ph / 2), Math.min(1920 - Math.round(ph / 2), py));
    S.edit.cover = cv;
    syncPlateOverlay();
    markDirty();
  };
  $('#cvCenterX').onclick = () => { cv.plateX = 540; S.edit.cover = cv; syncPlateOverlay(); markDirty(); };
  $('#cvResetPos').onclick = () => { cv.plateX = 540; cv.plateY = 1480; cv.plateScale = 100; S.edit.cover = cv; syncPlateOverlay(); markDirty(); };

  syncPlateOverlay();
}
