// FCC/OpenRouter script suggestions are proposals. Each accepted line enters the
// normal editor and requires an explicit Save before it reaches edit.json.
function renderAiScriptCard() {
  const draft = S.data?.aiDraft;
  const rows = Array.isArray(draft?.suggestions) ? draft.suggestions : [];
  const clips = S.edit?.clips || [];
  const current = rows.length && rows.length === clips.length && rows.every((row, index) => {
    const clip = clips[index];
    return row.clip_index === index + 1 && row.src === clip.src && row.start === clip.start && row.length === clip.length;
  });
  const stale = rows.length && !current;
  return `<div class="card" id="aiScriptCard">
    <h2>✨ AI script từ các cut</h2>
    <p class="hint">FCC dùng model vision miễn phí của OpenRouter để xem một frame giữa mỗi cut. Ghi thêm sự kiện thật vào skeleton để lời dẫn khớp video. AI chỉ gợi ý; bạn chọn từng câu trước khi lưu.</p>
    <label>Skeleton / ghi chú đã xác minh
      <textarea id="aiNotes" rows="4" placeholder="VD: 1: còn 7 máu, cần chờ trứng nở. 2–4: thua giao tranh. 5: xoay bài...">${esc(S.aiNotes)}</textarea>
    </label>
    <div class="add-row">
      <button class="btn primary" id="aiGenerate" data-run="script" ${clips.length ? '' : 'disabled'}>✨ Gợi ý script từ ${clips.length} cut</button>
      <span class="hint">Model: Nemotron 3.5 Super VL (free) · 1 frame/cut</span>
    </div>
    ${stale ? '<p class="ai-review">Các cut đã thay đổi từ lần tạo nháp. Hãy tạo lại trước khi dùng gợi ý.</p>' : ''}
    ${rows.length ? `<div class="ai-draft-list">${rows.map((row, index) => {
      const clip = clips[index];
      const cut = Number.isSafeInteger(row.clip_index) && row.clip_index > 0 ? row.clip_index : '?';
      const long = clip && row.voiceover && estimateVoSec(row.voiceover) > f2s(clip.length) - 0.2;
      return `<div class="ai-draft-item" data-ai-index="${index}">
        <div class="ai-draft-head"><b>Cut ${cut}</b><span>${clock(f2s(row.start))}–${clock(f2s(row.start + row.length))} trong Short</span></div>
        <div class="ai-draft-body">
          ${row.frame ? `<img src="${media(row.frame)}" alt="Frame đại diện cut ${cut}" loading="lazy">` : ''}
          <div class="ai-draft-copy">
            <p><b>Lời dẫn:</b> ${esc(row.voiceover || '(không cần)')}${long ? ' <span class="ai-review">⚠ dài hơn cut</span>' : ''}</p>
            <p><b>Headline:</b> ${esc(row.headline || '(không cần)')}</p>
            <p class="hint"><b>Thấy trên frame:</b> ${esc(row.visual_evidence || 'Chưa xác định')}</p>
            ${row.review_question ? `<p class="ai-review">Cần kiểm tra: ${esc(row.review_question)}</p>` : ''}
            <div class="ai-draft-actions">
              <button class="btn small" data-ai-vo="${index}" ${stale || !row.voiceover ? 'disabled' : ''}>Dùng lời dẫn</button>
              <button class="btn small" data-ai-head="${index}" ${stale || !row.headline ? 'disabled' : ''}>Dùng headline</button>
            </div>
          </div>
        </div>
      </div>`;
    }).join('')}</div>` : '<p class="hint" style="margin-top:12px">Chưa có bản nháp. Sau khi lưu các cut ở Tab 1, bấm Gợi ý script.</p>'}
    ${draft?.title_options?.length ? `<details style="margin-top:12px"><summary>Gợi ý tiêu đề và cover text</summary><p class="hint">Tiêu đề: ${draft.title_options.map(esc).join(' · ')}</p><p class="hint">Cover: ${(draft.cover_options || []).map(esc).join(' · ')}</p></details>` : ''}
  </div>`;
}

function bindAiScriptCard() {
  const notes = $('#aiNotes');
  if (!notes) return;
  notes.oninput = () => { S.aiNotes = notes.value; editGeneration++; };
  $('#aiGenerate').onclick = () => runJob('script', { notes: S.aiNotes });
  $$('[data-ai-vo]').forEach((button) => button.onclick = () => {
    const row = S.data.aiDraft?.suggestions?.[Number(button.dataset.aiVo)];
    const clip = S.edit.clips[Number(button.dataset.aiVo)];
    if (!row || !clip || row.src !== clip.src || row.start !== clip.start || row.length !== clip.length) return toast('Cuts changed. Generate a new draft.', 'err');
    const name = `AI clip ${String(row.clip_index).padStart(2, '0')}`;
    const lines = S.edit.voiceover.lines;
    if (lines.some((line) => line.name === name)) return toast('Line already added. Edit it in Voice-over.', 'err');
    const offset = Math.min(s2f(0.3), Math.max(0, clip.length - 1));
    lines.push({ name, text: row.voiceover, at: clip.start + offset, maxSeconds: +Math.max(0.5, f2s(clip.length) - 0.5).toFixed(1) });
    lines.sort((a, b) => a.at - b.at);
    markDirty(); renderProject(); toast(`Added VO for cut ${row.clip_index}. Review timing, then Save.`, 'ok');
  });
  $$('[data-ai-head]').forEach((button) => button.onclick = () => {
    const row = S.data.aiDraft?.suggestions?.[Number(button.dataset.aiHead)];
    const clip = S.edit.clips[Number(button.dataset.aiHead)];
    if (!row || !clip || row.src !== clip.src || row.start !== clip.start || row.length !== clip.length) return toast('Cuts changed. Generate a new draft.', 'err');
    const from = clip.start;
    const to = Math.min(clip.start + clip.length, from + s2f(3.5));
    const text = row.headline.trim().toUpperCase();
    if (S.edit.headlines.some((h) => h.from === from && h.to === to && h.text === text)) return toast('Headline already added.', 'err');
    S.edit.headlines.push({ from, to, text, size: 74, color: 'highlight', pop: 'soft' });
    S.edit.headlines.sort((a, b) => a.from - b.from);
    markDirty(); renderProject(); toast(`Added headline for cut ${row.clip_index}. Review placement, then Save.`, 'ok');
  });
  updateJobButtons();
}
