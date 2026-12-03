"""Find highlight moments in a project's source video.
Modes:
  game   — Fast local streaming audio-energy & combat-spike detection (0 tokens, offline).
  speech — Local faster-whisper transcript segmentation in bounded 15-min chunks (0 tokens, offline).
  ai     — Gemini Agentic Vision (processing="agentic") using user's own GEMINI_API_KEY (~88% fewer tokens).
Usage: python highlights.py <project_dir> [--mode game|speech|ai] [--max 15] [--prompt "..."] [--model gemini-3.7-flash]"""
import json
import math
import mimetypes
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding='utf-8')

PROJECT = Path(sys.argv[1])
REPO_ROOT = Path(__file__).resolve().parent.parent
STUDIO_CFG = json.loads((REPO_ROOT / 'studio.config.json').read_text(encoding='utf-8'))
FFMPEG = STUDIO_CFG['ffmpeg']
FFPROBE = STUDIO_CFG['ffprobe']
EDIT = json.loads((PROJECT / 'edit.json').read_text(encoding='utf-8'))
SOURCE = Path(EDIT['source'])
REVIEW = PROJECT / 'review'
REVIEW.mkdir(parents=True, exist_ok=True)
OUT_PATH = REVIEW / 'highlights.json'


def arg_val(flag, default):
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return default


MODE = arg_val('--mode', 'game').lower()
if MODE not in ('game', 'speech', 'ai'):
    raise SystemExit(f'Unknown mode: {MODE} (use game, speech, or ai)')
MAX_ITEMS = max(3, min(30, int(arg_val('--max', '15'))))
USER_PROMPT = arg_val('--prompt', '').strip()
AI_MODEL = arg_val('--model', 'gemini-3.7-flash').strip() or 'gemini-3.7-flash'


def fmt_clock(sec: float) -> str:
    sec = max(0.0, sec)
    m = int(sec // 60)
    return f'{m}:{sec % 60:04.1f}'


def probe_duration() -> float | None:
    proc = subprocess.run(
        [FFPROBE, '-v', 'error', '-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', str(SOURCE)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        return None
    try:
        data = json.loads(proc.stdout)
        v = next((s for s in data.get('streams', []) if s.get('codec_type') == 'video'), None)
        vd = float(v['duration']) if v and v.get('duration') not in (None, 'N/A') else float('nan')
        if math.isfinite(vd) and vd > 0:
            return vd
        fd = float((data.get('format') or {}).get('duration', 'nan'))
        return fd if math.isfinite(fd) and fd > 0 else None
    except Exception:
        return None


def stream_game_stats(sr: int = 8000, win_sec: float = 0.5):
    """Stream 8kHz mono s16le PCM in 10s chunks and return per-window (rms, peak, total_sec)."""
    if not SOURCE.is_file():
        raise SystemExit(f'Source video not found: {SOURCE}')
    print(f'Streaming audio track ({sr} Hz) from {SOURCE.name}...')
    win_samples = max(1, int(round(sr * win_sec)))
    win_bytes = win_samples * 2
    chunk_bytes = win_bytes * 20  # 10s per read (~160 KB)
    proc = subprocess.Popen(
        [FFMPEG, '-hide_banner', '-loglevel', 'error', '-i', str(SOURCE), '-vn', '-ac', '1', '-ar', str(sr), '-f', 's16le', 'pipe:1'],
        stdout=subprocess.PIPE,
    )
    rms_parts, peak_parts = [], []
    leftover = b''
    total_samples = 0
    try:
        assert proc.stdout is not None
        while True:
            raw = proc.stdout.read(chunk_bytes)
            if not raw:
                break
            buf = leftover + raw
            usable = (len(buf) // win_bytes) * win_bytes
            leftover = buf[usable:]
            if usable:
                pcm = np.frombuffer(buf[:usable], dtype='<i2').astype(np.float32) / 32768.0
                total_samples += len(pcm)
                frames = pcm.reshape(-1, win_samples)
                rms_parts.append(np.sqrt(np.mean(frames * frames, axis=1) + 1e-12))
                peak_parts.append(np.max(np.abs(frames), axis=1))
    finally:
        proc.stdout.close()
        proc.wait()
    if proc.returncode != 0 or not rms_parts:
        raise SystemExit('Could not read source audio. See the FFmpeg diagnostic above.')
    return np.concatenate(rms_parts), np.concatenate(peak_parts), total_samples / sr


def clamp_interval(start: float, length: float, bound_sec: float) -> tuple[float, float] | None:
    s = max(0.0, min(round(start, 1), max(0.0, bound_sec - 0.5)))
    end = min(bound_sec, s + max(1.0, length))
    ln = math.floor((end - s) * 10.0) / 10.0
    if ln < 0.5 or s + ln > bound_sec + 1e-6:
        return None
    return (s, ln)


def detect_game(max_items: int) -> dict:
    win_sec = 0.5
    rms, peak, audio_sec = stream_game_stats(sr=8000, win_sec=win_sec)
    probed = probe_duration()
    meta_sec = (EDIT.get('_source') or {}).get('seconds')
    bound_sec = min(x for x in (audio_sec, probed, meta_sec) if isinstance(x, (int, float)) and math.isfinite(x) and x > 0)
    n_win = len(rms)
    print(f'Analyzing {fmt_clock(bound_sec)} of gameplay audio for combat & action spikes...')
    if n_win < 4:
        return {'mode': 'game', 'source': str(SOURCE), 'duration': round(bound_sec, 2), 'items': []}

    # Cap both smoothing kernels to n_win so short (2.0-2.49s) clips never trigger shape mismatch
    base_w = max(1, min(40, n_win, max(3, n_win // 4)))
    baseline = np.convolve(rms, np.ones(base_w, dtype=np.float32) / base_w, mode='same')
    ratio = rms / (baseline + 1e-4)

    burst_w = max(1, min(5, n_win))
    burst_rms = np.convolve(rms, np.ones(burst_w, dtype=np.float32) / burst_w, mode='same')
    global_p95 = float(np.percentile(burst_rms, 95)) + 1e-6

    score = 0.50 * (burst_rms / global_p95) + 0.35 * np.clip(ratio - 1.0, 0.0, 3.0) / 3.0 + 0.15 * peak

    margin = min(6, n_win // 10)
    if margin > 0:
        score[:margin] = 0.0
        score[-max(1, margin // 2):] = 0.0

    min_gap_sec = 20.0 if bound_sec >= 300 else max(8.0, bound_sec / (max_items * 1.6))
    gap_wins = max(4, int(min_gap_sec / win_sec))

    order = np.argsort(score)[::-1]
    picked = []
    for idx in order:
        if len(picked) >= max_items:
            break
        if score[idx] <= 0.15:
            break
        if any(abs(int(idx) - p) < gap_wins for p in picked):
            continue
        picked.append(int(idx))

    if not picked:
        return {'mode': 'game', 'source': str(SOURCE), 'duration': round(bound_sec, 2), 'items': []}

    max_s = max(float(score[i]) for i in picked) or 1.0
    items = []
    for idx in sorted(picked):
        peak_sec = min(bound_sec, idx * win_sec)
        clamped = clamp_interval(max(0.0, peak_sec - 3.5), 7.0, bound_sec)
        if not clamped:
            continue
        clip_start, clip_len = clamped
        norm = min(99, max(45, int(round((float(score[idx]) / max_s) * 98))))
        r_val = float(ratio[idx])
        b_val = float(burst_rms[idx] / global_p95)
        if b_val >= 0.95 and r_val >= 1.45:
            reason = 'Big fight / climax spike'
        elif r_val >= 1.5:
            reason = 'Sudden action / kill spike'
        elif b_val >= 0.85:
            reason = 'High-intensity combat'
        else:
            reason = 'Active moment'
        items.append({
            'start': clip_start,
            'length': clip_len,
            'peak': round(peak_sec, 1),
            'score': norm,
            'reason': reason,
        })

    print(f'Found {len(items)} gameplay highlight moments.')
    return {'mode': 'game', 'source': str(SOURCE), 'duration': round(bound_sec, 2), 'items': items}


def detect_speech(max_items: int) -> dict:
    if not SOURCE.is_file():
        raise SystemExit(f'Source video not found: {SOURCE}')
    probed = probe_duration()
    meta_sec = (EDIT.get('_source') or {}).get('seconds')
    bound_sec = probed or meta_sec or 0.0
    if not (bound_sec > 0):
        raise SystemExit('Could not determine source video duration.')

    print(f'Transcribing {fmt_clock(bound_sec)} locally in bounded chunks with faster-whisper (0 tokens)...')
    from faster_whisper import WhisperModel
    model = WhisperModel('small', device='cpu', compute_type='int8')

    sr = 16000
    chunk_sec = 900.0  # 15-minute chunks (~57 MB peak float32 per chunk)
    raw_segs = []
    detected_lang = None
    offset = 0.0
    last_pct = -1

    while offset < bound_sec:
        dur = min(chunk_sec, bound_sec - offset)
        proc = subprocess.run(
            [
                FFMPEG, '-hide_banner', '-loglevel', 'error',
                '-ss', f'{offset:.3f}', '-t', f'{dur:.3f}',
                '-i', str(SOURCE), '-vn', '-ac', '1', '-ar', str(sr), '-f', 's16le', 'pipe:1',
            ],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            break
        pcm = np.frombuffer(proc.stdout, dtype='<i2').astype(np.float32) / 32768.0
        split_takes = '--take-pauses' in sys.argv or EDIT.get('style') == 'talking'
        spans = [(0, len(pcm))]
        if split_takes:
            from faster_whisper.vad import VadOptions, get_speech_timestamps
            pauses = VadOptions(min_silence_duration_ms=700, speech_pad_ms=140)
            spans = [(v['start'], v['end']) for v in get_speech_timestamps(pcm, pauses)]
        for first, last in spans:
            segs_iter, info = model.transcribe(pcm[first:last], vad_filter=not split_takes, language="vi" if split_takes else None, word_timestamps=False)
            if detected_lang is None:
                detected_lang = getattr(info, 'language', None)
            for s in segs_iter:
                txt = s.text.strip()
                if not txt:
                    continue
                abs_s = round(offset + first/sr + s.start, 2)
                abs_e = round(min(bound_sec, offset + first/sr + s.end), 2)
                if abs_e > abs_s:
                    raw_segs.append({'start': abs_s, 'end': abs_e, 'text': txt})
                pct = min(99, int(round((abs_e / bound_sec) * 100)))
                if pct >= last_pct + 5:
                    print(f'Transcribing... {pct}%')
                    last_pct = pct
        offset += dur

    (REVIEW / 'transcript.json').write_text(
        json.dumps({'language': detected_lang, 'segments': raw_segs}, ensure_ascii=False, indent=2),
        encoding='utf-8',
    )

    if not raw_segs:
        print('No speech detected in this video — try "Game VOD" mode instead.')
        return {'mode': 'speech', 'source': str(SOURCE), 'duration': round(bound_sec, 2), 'items': []}

    chunks = []
    cur = None
    for seg in raw_segs:
        if cur is None:
            cur = {'start': seg['start'], 'end': seg['end'], 'texts': [seg['text']]}
            continue
        gap = seg['start'] - cur['end']
        new_dur = seg['end'] - cur['start']
        if gap > 2.5 or new_dur > 38.0:
            chunks.append(cur)
            cur = {'start': seg['start'], 'end': seg['end'], 'texts': [seg['text']]}
        else:
            cur['end'] = seg['end']
            cur['texts'].append(seg['text'])
    if cur:
        chunks.append(cur)

    hook_words = (
        'tại sao', 'bí mật', 'quan trọng', 'lưu ý', 'cách', 'vì sao', 'đừng', 'sai lầm',
        'bất ngờ', 'thực ra', 'ví dụ', 'tóm lại', 'why', 'secret', 'mistake', 'how to',
        'important', 'never', 'always', '?', '!',
    )
    scored = []
    for ch in chunks:
        dur = max(1.0, ch['end'] - ch['start'])
        text = ' '.join(ch['texts']).strip()
        words = len(text.split())
        if words < 6:
            continue
        wps = words / dur
        low = text.lower()
        cues = sum(1 for w in hook_words if w in low)
        len_bonus = 1.0 if 12.0 <= dur <= 35.0 else (0.7 if dur >= 6.0 else 0.4)
        sc = (min(wps, 4.0) / 4.0) * 0.45 + min(cues, 4) * 0.12 + len_bonus * 0.35
        scored.append((sc, ch, text, dur))

    scored.sort(key=lambda x: x[0], reverse=True)
    top = scored[:max_items]
    max_sc = top[0][0] if top else 1.0
    items = []
    for sc, ch, text, dur in sorted(top, key=lambda x: x[1]['start']):
        clamped = clamp_interval(ch['start'], min(45.0, max(4.0, dur)), bound_sec)
        if not clamped:
            continue
        clip_start, clip_len = clamped
        snippet = text if len(text) <= 130 else text[:127].rstrip() + '…'
        items.append({
            'start': clip_start,
            'length': clip_len,
            'peak': clip_start,
            'score': min(99, max(50, int(round((sc / max_sc) * 98)))),
            'reason': snippet,
        })

    print(f'Found {len(items)} speech highlight segments.')
    return {'mode': 'speech', 'source': str(SOURCE), 'duration': round(bound_sec, 2), 'items': items}


def load_gemini_key() -> str:
    key = os.environ.get('GEMINI_API_KEY', '').strip()
    if key:
        return key
    secrets_path = Path(STUDIO_CFG['root']) / 'tools' / 'studio-secrets.json'
    if secrets_path.is_file():
        try:
            data = json.loads(secrets_path.read_text(encoding='utf-8'))
            key = str(data.get('geminiApiKey') or '').strip()
            if key:
                return key
        except Exception:
            pass
    env_path = REPO_ROOT / '.env'
    if env_path.is_file():
        for line in env_path.read_text(encoding='utf-8').splitlines():
            line = line.strip()
            if line.startswith('GEMINI_API_KEY='):
                key = line.split('=', 1)[1].strip().strip('"').strip("'")
                if key:
                    return key
    raise SystemExit(
        'Missing GEMINI_API_KEY. Open "⚙ API Key" in the top bar of W1 Studio to paste your key '
        '(free at https://aistudio.google.com/apikey), or add GEMINI_API_KEY=... to .env.'
    )


def parse_ts(val) -> float | None:
    if isinstance(val, (int, float)) and math.isfinite(val):
        return max(0.0, float(val))
    s = str(val or '').strip().replace(',', '.')
    if not s:
        return None
    if re.fullmatch(r'\d+(?:\.\d+)?', s):
        return max(0.0, float(s))
    parts = s.split(':')
    if 2 <= len(parts) <= 3 and all(re.fullmatch(r'\d+(?:\.\d+)?', p) for p in parts):
        total = 0.0
        for p in parts:
            total = total * 60.0 + float(p)
        return total
    return None


def parse_ai_items(raw_text: str, bound_sec: float | None, max_items: int) -> list[dict]:
    candidates = []
    # 1) Try JSON block or raw JSON array
    blocks = re.findall(r'```(?:json)?\s*(\[[\s\S]*?\])\s*```', raw_text)
    if not blocks:
        m = re.search(r'\[[\s\S]*\]', raw_text)
        if m:
            blocks = [m.group(0)]
    for blk in blocks:
        try:
            arr = json.loads(blk)
            if isinstance(arr, list):
                candidates = arr
                break
        except Exception:
            continue

    items = []
    for entry in candidates:
        if not isinstance(entry, dict):
            continue
        start = parse_ts(entry.get('start'))
        end = parse_ts(entry.get('end'))
        length = parse_ts(entry.get('length'))
        if start is None:
            continue
        if length is None:
            length = (end - start) if (end is not None and end > start) else 10.0
        length = min(60.0, max(2.0, length))
        if bound_sec is not None:
            clamped = clamp_interval(start, length, bound_sec)
            if not clamped:
                continue
            start, length = clamped
        else:
            start = round(start, 2)
            length = round(length, 2)
        try:
            score = int(round(float(entry.get('score', 85))))
        except Exception:
            score = 85
        score = min(99, max(50, score))
        reason = str(entry.get('reason') or 'AI-detected highlight').strip()
        items.append({
            'start': start,
            'length': length,
            'peak': start,
            'score': score,
            'reason': reason[:180],
        })

    # 2) Fallback: extract MM:SS - MM:SS ranges from plain text if model didn't return valid JSON
    if not items:
        for m in re.finditer(r'(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—~to]+\s*(\d{1,2}:\d{2}(?::\d{2})?)([^\n]*)', raw_text):
            s = parse_ts(m.group(1))
            e = parse_ts(m.group(2))
            if s is None or e is None or e <= s:
                continue
            length = min(60.0, max(2.0, e - s))
            if bound_sec is not None:
                clamped = clamp_interval(s, length, bound_sec)
                if not clamped:
                    continue
                s, length = clamped
            reason = m.group(3).strip(' :-–—|*[]') or 'AI-detected highlight'
            items.append({'start': round(s, 2), 'length': round(length, 2), 'peak': round(s, 2), 'score': 85, 'reason': reason[:180]})

    items.sort(key=lambda x: x['start'])
    return items[:max_items]


def get_or_upload_video(client, source: Path, mime: str):
    """Reuse an ACTIVE Gemini Files API upload for the same source file (saves re-uploading 700MB+)."""
    st = source.stat()
    sig = {'path': str(source.resolve()), 'size': st.st_size, 'mtime': int(st.st_mtime)}
    cache_file = REVIEW / 'gemini-upload-cache.json'
    if cache_file.is_file():
        try:
            cached = json.loads(cache_file.read_text(encoding='utf-8'))
            if cached.get('sig') == sig and cached.get('name'):
                f = client.files.get(name=cached['name'])
                if getattr(f.state, 'name', str(f.state)) == 'ACTIVE':
                    print(f'Reusing cached Gemini upload for {source.name} (skipped re-upload).', flush=True)
                    return f
        except Exception:
            pass

    size_mb = st.st_size / 1e6
    print(f'Uploading {source.name} ({size_mb:.1f} MB) to Gemini Files API...', flush=True)
    uploaded = client.files.upload(file=str(source))
    print('Waiting for Gemini to process video...', flush=True)
    while getattr(uploaded.state, 'name', str(uploaded.state)) == 'PROCESSING':
        time.sleep(3)
        uploaded = client.files.get(name=uploaded.name)
    state_name = getattr(uploaded.state, 'name', str(uploaded.state))
    if state_name != 'ACTIVE':
        raise SystemExit(f'Gemini could not process the video (state: {state_name}).')
    try:
        cache_file.write_text(json.dumps({'sig': sig, 'name': uploaded.name, 'uri': uploaded.uri}, indent=2), encoding='utf-8')
    except Exception:
        pass
    return uploaded


def detect_ai(max_items: int) -> dict:
    if not SOURCE.is_file():
        raise SystemExit(f'Source video not found: {SOURCE}')
    key = load_gemini_key()
    try:
        from google import genai
    except ImportError as exc:
        raise SystemExit(f'google-genai is not installed in the Studio Python env: {exc}')

    bound_sec = probe_duration()
    mime = mimetypes.guess_type(SOURCE.name)[0] or 'video/mp4'
    client = genai.Client(api_key=key)
    uploaded = get_or_upload_video(client, SOURCE, mime)

    extra = f'\nƯu tiên đặc biệt theo yêu cầu người dùng: {USER_PROMPT}\n' if USER_PROMPT else ''
    prompt = (
        f'Hãy xem video này và chọn tối đa {max_items} khoảnh khắc highlight hấp dẫn nhất để cắt thành YouTube Shorts '
        f'(mỗi đoạn thường dài 4 đến 30 giây, mở đầu ngay trước pha hành động/câu nói hay và kết thúc gọn).{extra}\n'
        'CHỈ trả về một mảng JSON hợp lệ (không thêm giải thích ngoài JSON) theo đúng cấu trúc:\n'
        '[\n'
        '  {"start": "MM:SS", "end": "MM:SS", "score": 95, "reason": "Mô tả ngắn gọn hấp dẫn bằng tiếng Việt (<= 120 ký tự)"}\n'
        ']\n'
        'Sắp xếp theo thứ tự thời gian tăng dần. Dùng mốc thời gian chính xác của video.'
    )

    fallback_models = ['gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']
    ordered = [AI_MODEL] + [m for m in fallback_models if m != AI_MODEL]
    attempts = [(ordered[0], 'agentic')] + [(m, 'agentic') for m in ordered[1:]]

    resp = None
    used_model = AI_MODEL
    used_mode = 'agentic'
    last_err = None
    t0 = time.time()
    for idx, (mdl, proc_mode) in enumerate(attempts):
        if idx > 0:
            wait_s = 3
            print(f'Model busy/unavailable — switching to {mdl} ({proc_mode}) in {wait_s}s...', flush=True)
            time.sleep(wait_s)
        video_part = {
            'type': 'video',
            'uri': uploaded.uri,
            'mime_type': uploaded.mime_type or mime,
            'processing': proc_mode,
        }
        print(f'Analyzing with {mdl} (processing: {proc_mode})...', flush=True)
        try:
            t0 = time.time()
            resp = client.interactions.create(
                model=mdl,
                input=[video_part, {'type': 'text', 'text': prompt}],
            )
            used_model, used_mode = mdl, proc_mode
            break
        except Exception as exc:
            last_err = exc
            msg = str(exc)
            if any(tok in msg for tok in ('500', '503', '429', 'Internal', 'UNAVAILABLE', 'high demand', 'RESOURCE_EXHAUSTED')):
                continue
            raise SystemExit(f'Gemini API error: {msg}')

    if resp is None:
        raise SystemExit(f'Gemini server returned temporary error after retries: {last_err}')

    elapsed = round(time.time() - t0, 1)
    raw_text = getattr(resp, 'output_text', '') or ''
    u = getattr(resp, 'usage', None)
    tokens_total = getattr(u, 'total_tokens', None) if u else None
    rewatches = sum(1 for s in (getattr(resp, 'steps', None) or []) if getattr(s, 'type', '') == 'processing_call')
    print(f'Agentic Vision done in {elapsed}s (model: {used_model}, tokens: {tokens_total}, re-watches: {rewatches}).', flush=True)

    items = parse_ai_items(raw_text, bound_sec, max_items)
    print(f'Found {len(items)} AI Vision highlight moments.', flush=True)
    if not items and raw_text:
        (REVIEW / 'ai-highlights-raw.txt').write_text(raw_text, encoding='utf-8')
        print(f'Raw AI response saved to {REVIEW / "ai-highlights-raw.txt"} for inspection.', flush=True)

    return {
        'mode': 'ai',
        'model': used_model,
        'prompt': USER_PROMPT,
        'source': str(SOURCE),
        'duration': round(bound_sec, 2) if bound_sec else None,
        'usage': {'seconds': elapsed, 'tokens': tokens_total, 'rewatches': rewatches},
        'items': items,
    }


def main():
    if MODE == 'game':
        result = detect_game(MAX_ITEMS)
    elif MODE == 'speech':
        result = detect_speech(MAX_ITEMS)
    else:
        result = detect_ai(MAX_ITEMS)
    OUT_PATH.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'Saved highlights -> {OUT_PATH}')


if __name__ == '__main__':
    main()
