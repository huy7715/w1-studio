// Livestream workspace — Auto YouTube Live setup + always-available Manual Fallback.
(() => {
  const panel = $('#livestreamWorkspace');
  const btn = $('#livestreamBtn');
  if (!panel || !btn) return;

  const DRAFT_KEY = 'w1_livestream_draft_v1';
  let info = null;
  let streams = [];
  let streamsErr = '';
  let broadcasts = [];
  let broadcastsErr = '';
  let hasDraft = false;
  let busyOp = '';
  let lastError = '';
  let form = {
    game: 'valorant',
    title: '',
    description: '',
    tags: '',
    thumbnail: '',
    privacy: 'public',
    latency: 'ultraLow',
    streamId: '',
    broadcastId: '',
    autoStart: true,
    autoStop: true,
  };

  const visible = () => !panel.classList.contains('hidden');

  function loadDraft() {
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        Object.assign(form, saved, { broadcastId: '' });
        hasDraft = true;
      }
    } catch {}
  }

  function saveDraft() {
    hasDraft = true;
    // A saved draft should never silently choose a room in a later session.
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...form, broadcastId: undefined })); } catch {}
  }

  function presetOf(gameId) {
    return info?.presets?.find(p => p.id === gameId) || info?.presets?.[0] || null;
  }

  function applyPreset(gameId) {
    const p = presetOf(gameId);
    if (!p) return;
    form.game = p.id;
    form.title = p.titles?.[0] || p.defaultTitle || '';
    form.description = p.description || '';
    form.tags = (p.tags || []).join(', ');
    form.thumbnail = info.thumbnails?.some(t => t.name === p.thumbnail) ? p.thumbnail : '';
    saveDraft();
  }

  async function refreshInfo(loadLists = false) {
    if (loadLists) draw(true);
    try {
      info = await api('GET', '/api/livestream/info');
      if (!hasDraft) applyPreset(form.game || 'valorant');
      if (form.thumbnail && !info.thumbnails?.some(t => t.name === form.thumbnail)) form.thumbnail = '';
      if (loadLists && info.youtube?.hasToken && info.youtube?.hasLiveScope) {
        await Promise.all([refreshStreams(), refreshBroadcasts()]);
      }
    } finally {
      draw();
    }
  }

  async function refreshStreams() {
    const res = await api('GET', '/api/livestream/streams').catch(err => ({ error: err.message }));
    streams = res.ok ? res.streams || [] : [];
    streamsErr = res.ok ? '' : res.error || 'Không lấy được danh sách Stream Key.';
    if (!streams.some(s => s.id === form.streamId)) form.streamId = streams[0]?.id || '';
  }

  async function refreshBroadcasts() {
    const res = await api('GET', '/api/livestream/broadcasts').catch(err => ({ error: err.message }));
    const selected = broadcasts.length > 1 ? form.broadcastId : '';
    broadcasts = res.ok ? res.broadcasts || [] : [];
    broadcastsErr = res.ok ? '' : res.error || 'Không lấy được danh sách phòng Live.';
    form.broadcastId = broadcasts.length === 1 ? broadcasts[0].id
      : broadcasts.some(b => b.id === selected) ? selected : '';
  }

  function showLiveResult(res, message) {
    info.lastLive = res;
    if (res.warnings?.length) {
      toast('⚠ ' + res.warnings.join(' '), 'warn');
    } else {
      toast(message);
    }
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text || '');
      toast('Đã copy ' + label + '!');
    } catch {
      toast('Không copy được — hãy bôi đen copy thủ công.', 'err');
    }
  }

  async function openFolder(target) {
    try {
      await api('POST', '/api/livestream/open-folder', { target });
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function connectYouTube() {
    try {
      const job = await api('POST', '/api/youtube/auth', {});
      toast('Đã mở trình duyệt — hãy xác nhận quyền YouTube trong 5 phút.');
      if (typeof window.openJobDrawer === 'function') window.openJobDrawer(job);
      // Poll status briefly after auth completes
      const started = Date.now();
      const poll = setInterval(async () => {
        if (Date.now() - started > 300000) return clearInterval(poll);
        try {
          const st = await api('GET', '/api/youtube/status');
          if (st.hasToken && st.hasLiveScope) {
            clearInterval(poll);
            toast('Đã kết nối YouTube Live thành công!');
            await refreshInfo(true);
          }
        } catch {}
      }, 2500);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function createLiveNow() {
    if (busyOp) return;
    if (!form.title.trim()) return toast('Hãy nhập tiêu đề livestream trước.', 'err');
    busyOp = 'create';
    lastError = '';
    draw();
    try {
      const res = await api('POST', '/api/livestream/create', {
        game: form.game,
        title: form.title.trim(),
        description: form.description,
        tags: form.tags,
        thumbnail: form.thumbnail || '',
        noThumbnail: !form.thumbnail,
        privacy: form.privacy,
        latency: form.latency,
        streamId: form.streamId || '',
        autoStart: Boolean(form.autoStart),
        autoStop: Boolean(form.autoStop),
      });
      showLiveResult(res, 'Đã tạo phiên Livestream!');
    } catch (e) {
      lastError = 'Lỗi tạo tự động: ' + (e.message || 'Không tạo được phiên livestream tự động.');
      toast('Auto Setup lỗi — hãy dùng khung Manual Fallback bên dưới!', 'err');
    } finally {
      busyOp = '';
      draw();
    }
  }

  async function syncDualFormatLive() {
    if (busyOp) return;
    if (broadcasts.length > 1 && !form.broadcastId) return toast('Hãy chọn đúng phòng Live cần đồng bộ.', 'err');
    if (!form.title.trim()) return toast('Hãy nhập tiêu đề livestream trước.', 'err');
    busyOp = 'sync';
    lastError = '';
    draw();
    try {
      const res = await api('POST', '/api/livestream/update-active', {
        broadcastId: form.broadcastId || '',
        game: form.game,
        title: form.title.trim(),
        description: form.description,
        tags: form.tags,
        thumbnail: form.thumbnail || '',
        noThumbnail: !form.thumbnail,
      });
      const room = broadcasts.find(b => b.id === res.id);
      if (room) room.title = res.title;
      showLiveResult(res, 'Đã đồng bộ nội dung phòng Dual-Format.');
    } catch (e) {
      lastError = 'Lỗi đồng bộ Dual-Format: ' + (e.message || 'Không tìm thấy phòng Live trên YouTube Studio.');
      toast(lastError, 'err');
    } finally {
      busyOp = '';
      draw();
    }
  }

  function renderAuthBanner() {
    const yt = info?.youtube || {};
    if (!yt.hasClientSecret) {
      return '<div class="live-status warn"><b>Chưa có client_secret.json</b><br>' +
        'Đặt file OAuth tại <code>' + esc(yt.oauthDir || '') + '</code> để dùng Auto Setup, hoặc dùng khung <b>Thủ công</b> bên dưới.</div>';
    }
    if (!yt.hasToken) {
      return '<div class="live-status warn"><b>Chưa kết nối YouTube</b> — bấm nút bên dưới để đăng nhập 1 lần.</div>';
    }
    if (!yt.hasLiveScope) {
      return '<div class="live-status warn"><b>Cần cấp thêm quyền Livestream (1 lần duy nhất)</b><br>' +
        'Token cũ chỉ có quyền Upload Shorts. Bấm <b>Cấp quyền lại YouTube</b> để bật Auto Live.</div>';
    }
    if (streamsErr) {
      return '<div class="live-status err"><b>YouTube API đang lỗi / hết hạn token:</b> ' + esc(streamsErr) +
        '<br>Bạn có thể bấm <b>Cấp quyền lại YouTube</b> hoặc dùng ngay khung <b>Thủ công (Manual Fallback)</b> bên dưới.</div>';
    }
    return '<div class="live-status ok"><b>YouTube Live đã sẵn sàng!</b></div>';
  }

  function renderLastLive() {
    const ll = info?.lastLive;
    if (!ll?.id) return '';
    const warns = (ll.warnings || []).map(w => '<li>' + esc(w) + '</li>').join('');
    const boundOk = Boolean(ll.boundStream?.id);
    const synced = ll.mode === 'dual-format-sync';
    const autoStart = ll.autoStart == null ? 'Chưa rõ' : ll.autoStart ? 'Bật' : 'Tắt';
    let hint = '';
    if (synced) {
      hint = 'Đã đồng bộ nội dung. Cài đặt phát và OBS Key được giữ nguyên trên YouTube Studio.';
    } else if (!boundOk) {
      hint = '⚠ Hãy thử gắn lại OBS Key hoặc chọn key trong Live Control Room trước khi phát.';
    } else if (ll.autoStart) {
      hint = '⚡ Bấm <b>Start Streaming</b> trong OBS để tự động lên sóng.';
    }
    return '<section class="card live-result">' +
      '<h2>✅ ' + (synced ? 'Đã đồng bộ Dual-Format' : 'Phiên Live gần nhất') + '</h2>' +
      '<p class="live-res-title">' + esc(ll.title) + '</p>' +
      '<div class="hint">' + (synced ? 'Đồng bộ lúc: ' : 'Tạo lúc: ') + esc(new Date(ll.createdAt).toLocaleString('vi-VN')) +
      ' · Hiển thị: ' + esc(ll.privacy || 'Chưa rõ') + ' · Auto-Start: ' + autoStart +
      (boundOk ? ' · OBS Key: <b>' + esc(ll.boundStream.title) + '</b>' : ' · <b style="color:var(--warn)">Chưa gắn OBS Key</b>') +
      (ll.thumbnailUploaded ? ' · Ảnh bìa: ✅' : '') + '</div>' +
      (warns ? '<ul class="live-warns">' + warns + '</ul>' : '') +
      '<div class="dn-bar">' +
        '<a class="btn primary small" href="' + esc(ll.studioUrl) + '" target="_blank" rel="noopener">📺 Mở Live Control Room</a>' +
        '<a class="btn small" href="' + esc(ll.watchUrl) + '" target="_blank" rel="noopener">▶ Xem trang Live</a>' +
        '<button type="button" class="btn small ghost" data-copy-url="' + esc(ll.watchUrl) + '">📋 Copy link</button>' +
        '<button type="button" class="btn small ghost" data-clip-url="' + esc(ll.watchUrl) + '">✂ Cắt highlight Shorts</button>' +
        (!synced && !boundOk ? '<button type="button" class="btn small" data-retry-bind="' + esc(ll.id) + '">🔗 Thử gắn lại OBS Key</button>' : '') +
      '</div>' +
      (hint ? '<p class="hint" style="margin:4px 0 0">' + hint + '</p>' : '') +
    '</section>';
  }

  function draw(loading = false) {
    if (loading || !info) {
      panel.innerHTML = '<div class="dn-wrap"><p class="hint">Đang tải Livestream Kit…</p></div>';
      return;
    }
    const preset = presetOf(form.game);
    const yt = info.youtube || {};
    const canAuto = Boolean(yt.hasClientSecret && yt.hasToken && yt.hasLiveScope && !busyOp);
    const titleLen = (form.title || '').length;
    const thumbPreview = form.thumbnail
      ? '<img class="live-thumb-preview" src="/api/livestream/thumbnail/' + encodeURIComponent(form.thumbnail) + '" alt="Thumbnail preview">'
      : '<div class="live-thumb-empty">Không gắn ảnh bìa</div>';

    const gamePills = (info.presets || []).map(p =>
      '<button type="button" class="btn small ' + (form.game === p.id ? 'primary' : 'ghost') + '" data-game="' + esc(p.id) + '">' + esc(p.label) + '</button>'
    ).join('');

    const titleChoices = (preset?.titles || []).map(t =>
      '<option value="' + esc(t) + '"' + (form.title === t ? ' selected' : '') + '>' + esc(t) + '</option>'
    ).join('');

    const thumbOptions = '<option value="">(Không dùng ảnh bìa)</option>' +
      (info.thumbnails || []).map(t =>
        '<option value="' + esc(t.name) + '"' + (form.thumbnail === t.name ? ' selected' : '') + '>' + esc(t.name) + '</option>'
      ).join('');

    const streamOptions = '<option value="">Tự động chọn Stream Key mặc định của OBS</option>' +
      streams.map(s =>
        '<option value="' + esc(s.id) + '"' + (form.streamId === s.id ? ' selected' : '') + '>' +
        esc(s.title) + (s.isDefaultStream ? ' (Mặc định)' : '') + '</option>'
      ).join('');

    const broadcastOptions = broadcasts.map(b =>
      '<option value="' + esc(b.id) + '"' + (form.broadcastId === b.id ? ' selected' : '') + '>' +
      esc('[' + b.lifeCycleStatus + '] ' + b.title + ' · ' + b.id) + '</option>'
    ).join('');

    panel.innerHTML =
      '<div class="dn-wrap live-wrap">' +
        '<header class="dn-bar">' +
          '<h1>🔴 Livestream Studio</h1>' +
          '<button type="button" class="btn ghost" data-do="back">← Quay lại Shorts</button>' +
          '<span class="spacer"></span>' +
          '<button type="button" class="btn ghost small" data-do="refresh"' + (busyOp ? ' disabled' : '') + '>↻ Tải lại</button>' +
          '<button type="button" class="btn ghost small" data-open="root">📁 Mở folder Livestream</button>' +
        '</header>' +

        '<div class="dn-columns">' +
          // Left column: Broadcast setup form
          '<div>' +
            '<section class="card">' +
              '<h2>1. Chọn game &amp; nội dung phiên Live</h2>' +
              '<div class="dn-bar">' + gamePills + '</div>' +
              '<label>Gợi ý tiêu đề High-CTR (từ cheat-sheet)' +
                '<div class="add-row">' +
                  '<select data-pick-title style="flex:1"><option value="">-- Chọn nhanh một mẫu tiêu đề --</option>' + titleChoices + '</select>' +
                  '<button type="button" class="btn small ghost" data-do="edit-sheet">✏ Sửa mẫu</button>' +
                '</div>' +
              '</label>' +
              '<label>Tiêu đề Livestream <span class="hint">(' + titleLen + '/100 ký tự)</span>' +
                '<input data-field="title" maxlength="100" value="' + esc(form.title) + '" placeholder="🔴 LIVE | ...">' +
              '</label>' +
              '<label>Mô tả (Description)' +
                '<textarea data-field="description" rows="5">' + esc(form.description) + '</textarea>' +
              '</label>' +
              '<label>Tags <span class="hint">(cách nhau bằng dấu phẩy)</span>' +
                '<input data-field="tags" value="' + esc(form.tags) + '">' +
              '</label>' +
            '</section>' +

            '<section class="card">' +
              '<h2>2. Ảnh bìa &amp; Cài đặt luồng OBS</h2>' +
              '<div class="live-thumb-row">' +
                '<div class="live-thumb-box">' + thumbPreview + '</div>' +
                '<div class="live-thumb-controls">' +
                  '<label>Chọn ảnh bìa (trong <code>01-thumbnails</code>)' +
                    '<select data-field="thumbnail">' + thumbOptions + '</select>' +
                  '</label>' +
                  '<div class="dn-bar" style="margin:8px 0 0">' +
                    '<label class="btn small" style="margin:0;cursor:pointer">' +
                      (busyOp === 'upload' ? '⏳ Đang tải ảnh bìa…' : '⬆ Tải ảnh bìa mới') +
                      '<input type="file" data-upload-thumb accept="image/jpeg,image/png" style="display:none"' + (busyOp ? ' disabled' : '') + '></label>' +
                    '<button type="button" class="btn small ghost" data-open="thumbnails">📂 Mở thư mục</button>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="dn-fields">' +
                '<label>Chế độ hiển thị' +
                  '<select data-field="privacy">' +
                    '<option value="public"' + (form.privacy === 'public' ? ' selected' : '') + '>Public (Công khai)</option>' +
                    '<option value="unlisted"' + (form.privacy === 'unlisted' ? ' selected' : '') + '>Unlisted (Không công khai — test trước)</option>' +
                    '<option value="private"' + (form.privacy === 'private' ? ' selected' : '') + '>Private (Riêng tư)</option>' +
                  '</select>' +
                '</label>' +
                '<label>Độ trễ (Latency)' +
                  '<select data-field="latency">' +
                    '<option value="ultraLow"' + (form.latency === 'ultraLow' ? ' selected' : '') + '>Ultra-low (Đọc chat mượt nhất)</option>' +
                    '<option value="low"' + (form.latency === 'low' ? ' selected' : '') + '>Low</option>' +
                    '<option value="normal"' + (form.latency === 'normal' ? ' selected' : '') + '>Normal</option>' +
                  '</select>' +
                '</label>' +
              '</div>' +
              '<label>Stream Key OBS' +
                '<div class="add-row">' +
                  '<select data-field="streamId" style="flex:1">' + streamOptions + '</select>' +
                  '<button type="button" class="btn small ghost" data-do="streams" ' + (canAuto ? '' : 'disabled') + '>↻ Quét Key</button>' +
                '</div>' +
              '</label>' +
              '<label class="dn-check"><input type="checkbox" data-check="autoStart"' + (form.autoStart ? ' checked' : '') + '> Tự động lên sóng (Auto-Start) khi bấm Start Streaming trên OBS</label>' +
              '<label class="dn-check"><input type="checkbox" data-check="autoStop"' + (form.autoStop ? ' checked' : '') + '> Tự động kết thúc (Auto-Stop) khi bấm Stop Streaming trên OBS</label>' +
            '</section>' +
          '</div>' +

          // Right column: Auto setup + Manual fallback
          '<aside>' +
            '<section class="card">' +
              '<h2>⚡ Auto Setup (YouTube API)</h2>' +
              renderAuthBanner() +
              (broadcastsErr ? '<div class="live-status err">Lỗi quét phòng: ' + esc(broadcastsErr) + '</div>' : '') +
              '<div class="add-row" style="margin:8px 0">' +
                (broadcasts.length ? '<label style="flex:1;min-width:0;margin:0">Phòng Live đang mở trên YouTube Studio' +
                  '<select data-field="broadcastId" style="width:100%"' + (busyOp ? ' disabled' : '') + '>' +
                    (broadcasts.length > 1 ? '<option value="">-- Chọn đúng phòng cần đồng bộ --</option>' : '') +
                    broadcastOptions + '</select></label>' : '') +
                '<button type="button" class="btn small ghost" data-do="broadcasts" ' + (canAuto ? '' : 'disabled') + '>↻ Quét phòng</button>' +
              '</div>' +
              (lastError ? '<div class="live-status err">' + esc(lastError) + '</div>' : '') +
              '<div class="dn-bar">' +
                '<button type="button" class="btn primary" data-do="sync-dual" ' + (canAuto ? '' : 'disabled') + '>' +
                  (busyOp === 'sync' ? '⏳ Đang đồng bộ…' : '🔄 Đẩy vào phòng Dual-Format đang mở (Khuyên dùng)') +
                '</button>' +
              '</div>' +
              '<div class="dn-bar" style="margin-top:8px">' +
                '<button type="button" class="btn small" data-do="create" ' + (canAuto ? '' : 'disabled') + '>' +
                  (busyOp === 'create' ? '⏳ Đang tạo…' : '🔴 Tạo phiên Live API mới (1 luồng)') +
                '</button>' +
                '<button type="button" class="btn ghost small" data-do="auth" ' + (!yt.hasClientSecret || busyOp ? 'disabled' : '') + '>' +
                  (yt.hasToken ? '🔄 Cấp quyền lại YouTube' : '🔗 Kết nối YouTube') +
                '</button>' +
              '</div>' +
              '<p class="hint" style="margin:6px 0 0">Mở phòng Dual-Format trên YouTube Studio, quét và chọn đúng phòng. Đồng bộ chỉ cập nhật tiêu đề, mô tả, tags và ảnh bìa đã chọn.</p>' +
            '</section>' +

            renderLastLive() +

            '<section class="card live-manual">' +
              '<h2>🛠 Chế độ Thủ công (Manual Fallback)</h2>' +
              '<p class="hint" style="margin-top:0">Luôn hoạt động kể cả khi hết quota API, hết hạn token hoặc lỗi OAuth. Copy 1-click rồi dán thẳng vào YouTube Studio:</p>' +
              '<div class="live-manual-grid">' +
                '<button type="button" class="btn small" data-copy="title">📋 Copy Tiêu đề</button>' +
                '<button type="button" class="btn small" data-copy="description">📋 Copy Mô tả</button>' +
                '<button type="button" class="btn small" data-copy="tags">📋 Copy Tags</button>' +
                '<a class="btn small primary" href="https://studio.youtube.com/live_dashboard" target="_blank" rel="noopener">🌐 Mở YouTube Go Live</a>' +
              '</div>' +
              '<hr class="live-hr">' +
              '<div class="hint" style="margin-bottom:8px">Mở nhanh thư mục tài sản Livestream (<code>E:\\CAPCUT export\\livestream</code>):</div>' +
              '<div class="live-manual-grid">' +
                '<button type="button" class="btn small ghost" data-open="thumbnails">🖼 01-thumbnails</button>' +
                '<button type="button" class="btn small ghost" data-open="overlays">🎨 02-obs-overlays</button>' +
                '<button type="button" class="btn small ghost" data-open="audio">🎵 03-audio-alerts</button>' +
                '<button type="button" class="btn small ghost" data-open="branding">✨ 04-branding-intro</button>' +
              '</div>' +
            '</section>' +
          '</aside>' +
        '</div>' +
      '</div>';
  }

  panel.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.game) {
      applyPreset(t.dataset.game);
      draw();
      return;
    }
    if (t.dataset.open) return openFolder(t.dataset.open);
    if (t.dataset.copy === 'title') return copyText(form.title, 'Tiêu đề');
    if (t.dataset.copy === 'description') return copyText(form.description, 'Mô tả');
    if (t.dataset.copy === 'tags') return copyText(form.tags, 'Tags');
    if (t.dataset.copyUrl) return copyText(t.dataset.copyUrl, 'link Livestream');
    if (t.dataset.clipUrl) {
      if (typeof window.openNewDialog === 'function') {
        window.openNewDialog('youtube', { url: t.dataset.clipUrl, fname: 'live-clip', focusSection: true });
      }
      return;
    }
    if (t.dataset.retryBind) {
      const broadcastId = t.dataset.retryBind;
      api('POST', '/api/livestream/bind', { broadcastId, streamId: form.streamId || '' })
        .then(r => {
          if (info?.lastLive && info.lastLive.id === broadcastId) {
            info.lastLive.boundStream = r.boundStream;
            info.lastLive.warnings = (info.lastLive.warnings || []).filter(w => !/Stream Key/i.test(w));
          }
          toast('Đã gắn OBS Stream Key: ' + (r.boundStream?.title || 'OK') + ' ✓');
          draw();
        })
        .catch(err => toast(err.message, 'err'));
      return;
    }
    if (t.dataset.do === 'edit-sheet') {
      api('GET', '/api/livestream/cheat-sheet').then(({ text }) => {
        const dlg = document.createElement('dialog');
        dlg.className = 'dialog wide';
        dlg.innerHTML = '<form method="dialog"><h2>✏ Sửa bộ mẫu tiêu đề Livestream</h2>' +
          '<p class="hint">Giữ định dạng dòng bắt đầu bằng <code>- </code> dưới mỗi mục TFT / ARAM / VALORANT để dropdown tự nhận.</p>' +
          '<textarea rows="16" style="width:100%;font-family:Consolas,monospace;font-size:13px">' + esc(text) + '</textarea>' +
          '<div class="dialog-actions"><span class="spacer"></span><button value="cancel" class="btn ghost">Hủy</button><button value="save" class="btn primary">Lưu mẫu</button></div></form>';
        document.body.append(dlg);
        dlg.showModal();
        dlg.onclose = async () => {
          const val = dlg.returnValue === 'save' ? $('textarea', dlg).value : null;
          dlg.remove();
          if (val == null) return;
          try {
            await api('PUT', '/api/livestream/cheat-sheet', { text: val });
            toast('Đã lưu bộ mẫu tiêu đề ✓');
            await refreshInfo(false);
          } catch (err) { toast(err.message, 'err'); }
        };
      }).catch(err => toast(err.message, 'err'));
      return;
    }
    if (t.dataset.do === 'back') return window.livestreamLeave();
    if (t.dataset.do === 'refresh') return refreshInfo(true).catch(err => toast(err.message, 'err'));
    if (t.dataset.do === 'streams') return refreshStreams().then(draw).catch(err => toast(err.message, 'err'));
    if (t.dataset.do === 'broadcasts') return refreshBroadcasts().then(draw).catch(err => toast(err.message, 'err'));
    if (t.dataset.do === 'auth') return connectYouTube();
    if (t.dataset.do === 'sync-dual') return syncDualFormatLive();
    if (t.dataset.do === 'create') return createLiveNow();
  });

  panel.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches('[data-upload-thumb]')) {
      const file = el.files?.[0];
      if (!file || busyOp) return;
      busyOp = 'upload';
      draw();
      fetch('/api/livestream/upload-thumbnail?filename=' + encodeURIComponent(file.name), { method: 'POST', body: file })
        .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Upload lỗi'); return d; })
        .then(async d => {
          form.thumbnail = d.name;
          saveDraft();
          toast('Đã thêm ảnh bìa: ' + d.name + ' ✓');
          await refreshInfo(false);
        })
        .catch(err => toast(err.message, 'err'))
        .finally(() => { busyOp = ''; draw(); });
      return;
    }
    if (el.matches('[data-pick-title]') && el.value) {
      form.title = el.value;
      saveDraft();
      draw();
      return;
    }
    if (el.dataset.field) {
      form[el.dataset.field] = el.value;
      saveDraft();
      if (el.dataset.field === 'thumbnail') draw();
      return;
    }
    if (el.dataset.check) {
      form[el.dataset.check] = el.checked;
      saveDraft();
    }
  });

  panel.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.field === 'title') {
      form.title = el.value;
      saveDraft();
      const counter = el.closest('label')?.querySelector('.hint');
      if (counter) counter.textContent = '(' + form.title.length + '/100 ký tự)';
    } else if (el.dataset.field === 'description' || el.dataset.field === 'tags') {
      form[el.dataset.field] = el.value;
      saveDraft();
    }
  });

  window.livestreamLeave = () => {
    if (!visible()) return true;
    if (busyOp) { toast('Vui lòng đợi thao tác hiện tại hoàn tất.'); return false; }
    panel.classList.add('hidden');
    $('#main').classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'false');
    return true;
  };

  btn.onclick = () => {
    if (window.dailyNewsLeave && !window.dailyNewsLeave()) return;
    $('#main').classList.add('hidden');
    panel.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
    loadDraft();
    refreshInfo(true).catch(err => toast(err.message, 'err'));
  };
})();
