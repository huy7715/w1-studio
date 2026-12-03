"""Auto-trim silent pauses from a talking/podcast/livestream video (like auto-editor, 0 tokens).
- Streams audio in bounded chunks (low RAM even on 4-hour VODs)
- Preserves fractional FPS (e.g. 29.97) and caps cuts to probed video duration
- Rejects digital silence instead of treating all-zero audio as speech
- Remaps headlines, voiceover.lines, sfx, chatZooms, and cta onto retained clips
- Verifies edit.json revision before committing so a concurrent save is never overwritten
Usage: python trim_silence.py <project_dir> [--threshold -32] [--min-silence 0.55] [--pad 0.15]"""
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding='utf-8')


def arg_float(flag: str, default: float) -> float:
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return float(sys.argv[i + 1])
    return default


def probe_video_duration(ffprobe: str, source: Path) -> float | None:
    proc = subprocess.run(
        [ffprobe, '-v', 'error', '-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', str(source)],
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


def stream_rms_db(ffmpeg: str, source: Path, sr: int = 8000, win_sec: float = 0.05):
    """Stream 8kHz mono s16le PCM in 10s chunks and compute 50ms RMS dBFS with tiny constant RAM."""
    win_samples = max(1, int(round(sr * win_sec)))
    win_bytes = win_samples * 2
    chunk_bytes = win_bytes * 200  # 10 seconds per read (~160 KB)
    proc = subprocess.Popen(
        [ffmpeg, '-hide_banner', '-loglevel', 'error', '-i', str(source), '-vn', '-ac', '1', '-ar', str(sr), '-f', 's16le', 'pipe:1'],
        stdout=subprocess.PIPE,
    )
    db_chunks = []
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
                rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
                db_chunks.append(20.0 * np.log10(rms))
    finally:
        proc.stdout.close()
        proc.wait()
    if proc.returncode != 0 or not db_chunks:
        raise SystemExit('Could not read source audio. See the FFmpeg diagnostic above.')
    return np.concatenate(db_chunks), total_samples / sr


def detect_speech_intervals(db: np.ndarray, total_sec: float, win_sec: float, threshold_db: float, min_silence: float, pad: float):
    n_win = len(db)
    if n_win == 0:
        return []

    # Reject digital silence (e.g., all-zero audio ~ -120 dB) before adapting threshold
    p95_db = float(np.percentile(db, 95))
    if not math.isfinite(p95_db) or (p95_db < -65.0 and not np.any(db >= threshold_db)):
        return []

    eff_thresh = threshold_db if p95_db < -65.0 else min(threshold_db, p95_db - 22.0)
    active = db >= eff_thresh

    raw = []
    in_seg = False
    seg_start = 0
    for i, flag in enumerate(active):
        if flag and not in_seg:
            seg_start = i
            in_seg = True
        elif not flag and in_seg:
            raw.append([seg_start * win_sec, i * win_sec])
            in_seg = False
    if in_seg:
        raw.append([seg_start * win_sec, n_win * win_sec])

    raw = [r for r in raw if (r[1] - r[0]) >= 0.15]
    if not raw:
        return []

    padded = [[max(0.0, s - pad), min(total_sec, e + pad)] for s, e in raw]
    merged = [padded[0]]
    for s, e in padded[1:]:
        if s - merged[-1][1] < min_silence:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    return merged


def remap_cues(edit: dict, old_clips: list, new_clips: list, new_total: int, fps: float) -> None:
    """Map old timeline cues -> source frames -> new timeline frames so cues stay synced to their scenes."""
    def old_tl_to_src(frame: int) -> int | None:
        for c in old_clips:
            s = c.get('start', 0)
            ln = c.get('length', 0)
            if s <= frame < s + ln:
                return c.get('src', 0) + (frame - s)
        return None

    def src_to_new_tl(src_frame: int) -> int | None:
        for c in new_clips:
            s = c['src']
            ln = c['length']
            if s <= src_frame < s + ln:
                return c['start'] + (src_frame - s)
        return None

    def map_point(frame: int) -> int | None:
        if not old_clips:
            return frame if 0 <= frame < new_total else None
        sf = old_tl_to_src(frame)
        return src_to_new_tl(sf) if sf is not None else None

    def map_ranges(start_f: int, end_f: int) -> list[tuple[int, int, int]]:
        if not old_clips:
            s = max(0, start_f)
            e = min(new_total, end_f)
            return [(s, e, s - start_f)] if e > s else []
        # Collect new timeline frames covered by surviving source slices
        hits = []
        for oc in old_clips:
            os_f, ol = oc.get('start', 0), oc.get('length', 0)
            b = max(os_f, start_f)
            e = min(os_f + ol, end_f)
            if b >= e:
                continue
            src_b = oc.get('src', 0) + (b - os_f)
            src_e = oc.get('src', 0) + (e - os_f)
            for nc in new_clips:
                nb = max(nc['src'], src_b)
                ne = min(nc['src'] + nc['length'], src_e)
                if nb < ne:
                    start = nc['start'] + nb - nc['src']
                    offset = b - start_f + nb - src_b
                    hits.append((start, start + ne - nb, offset))
        return sorted(hits)

    if isinstance(edit.get('headlines'), list):
        kept = []
        for h in edit['headlines']:
            if not isinstance(h, dict):
                continue
            for start, end, _ in map_ranges(h.get('from', 0), h.get('to', 0)):
                kept.append({**h, 'from': start, 'to': end})
        edit['headlines'] = kept

    if isinstance(edit.get('voiceover'), dict) and isinstance(edit['voiceover'].get('lines'), list):
        kept_vo = []
        for l in edit['voiceover']['lines']:
            if not isinstance(l, dict):
                continue
            nf = map_point(l.get('at', 0))
            if nf is not None:
                kept_vo.append({**l, 'at': nf})
        edit['voiceover']['lines'] = kept_vo

    if isinstance(edit.get('sfx'), list):
        kept_sfx = []
        for x in edit['sfx']:
            if not isinstance(x, dict):
                continue
            nf = map_point(x.get('at', 0))
            if nf is not None:
                kept_sfx.append({**x, 'at': nf})
        edit['sfx'] = kept_sfx

    if isinstance(edit.get('chatZooms'), list):
        kept_cz = []
        for z in edit['chatZooms']:
            if not isinstance(z, dict):
                continue
            for start, end, offset in map_ranges(z['start'], z['start'] + z['length']):
                kept_cz.append({**z, 'start': start, 'src': z['src'] + offset, 'length': end - start})
        edit['chatZooms'] = kept_cz

    if isinstance(edit.get('cta'), dict):
        old_total = max((c.get('start', 0) + c.get('length', 0) for c in old_clips), default=0)
        tail = max(0, old_total - edit['cta'].get('from', 0)) if old_total > 0 else int(round(3 * fps))
        edit['cta']['from'] = max(0, min(new_total - 1, new_total - tail)) if new_total > 0 else 0


def main():
    project = Path(sys.argv[1])
    edit_path = project / 'edit.json'
    raw_bytes = edit_path.read_bytes()
    start_rev = hashlib.sha256(raw_bytes).hexdigest()
    edit = json.loads(raw_bytes.decode('utf-8-sig'))
    source = Path(edit['source'])
    if not source.is_file():
        raise SystemExit(f'Source video not found: {source}')

    studio_cfg = json.loads((Path(__file__).resolve().parent.parent / 'studio.config.json').read_text(encoding='utf-8'))
    ffmpeg = studio_cfg['ffmpeg']
    ffprobe = studio_cfg['ffprobe']
    fps = float((edit.get('sequence') or {}).get('fps', 30))
    if not (math.isfinite(fps) and fps > 0):
        raise SystemExit(f'Invalid FPS in edit.json: {fps}')

    threshold_db = arg_float('--threshold', -32.0)
    min_silence = max(0.2, arg_float('--min-silence', 0.55))
    pad = max(0.05, arg_float('--pad', 0.15))

    print(f'Scanning {source.name} for silent pauses (threshold {threshold_db:.0f} dB, min pause {min_silence:.2f}s)...')
    win_sec = 0.05
    db, audio_sec = stream_rms_db(ffmpeg, source, sr=8000, win_sec=win_sec)
    probed_sec = probe_video_duration(ffprobe, source)
    meta_sec = (edit.get('_source') or {}).get('seconds')
    bound_sec = min(x for x in (audio_sec, probed_sec, meta_sec) if isinstance(x, (int, float)) and math.isfinite(x) and x > 0)

    intervals = detect_speech_intervals(db, bound_sec, win_sec, threshold_db, min_silence, pad)
    if not intervals:
        raise SystemExit('No speech detected above silence threshold — edit.json was left unchanged.')

    clips = []
    cursor = 0
    max_src_frame = math.floor(bound_sec * fps)
    min_clip_frames = max(4, math.floor(0.2 * fps))
    for s, e in intervals:
        src = max(0, math.floor(s * fps))
        end = min(max_src_frame, math.floor(e * fps))
        length = end - src
        if length < min_clip_frames:
            continue
        clips.append({'start': cursor, 'src': src, 'length': length, 'gainDb': 0})
        cursor += length

    if not clips:
        raise SystemExit('All detected segments were too short — edit.json was left unchanged.')

    old_clips = list(edit.get('clips') or [])
    edit['clips'] = clips
    edit.pop('_status', None)
    remap_cues(edit, old_clips, clips, cursor, fps)

    result = subprocess.run(
        ['node', str(Path(__file__).with_name('project-edit.cjs')), str(edit_path), start_rev],
        input=json.dumps(edit, ensure_ascii=False).encode('utf-8'),
    )
    if result.returncode:
        raise SystemExit(result.returncode)
    kept_sec = cursor / fps
    saved_sec = max(0.0, bound_sec - kept_sec)
    print(f'Trimmed silent pauses: {bound_sec:.1f}s -> {kept_sec:.1f}s (saved {saved_sec:.1f}s across {len(clips)} tight clips).')
    print('Backup saved in History — you can undo anytime.')


if __name__ == '__main__':
    main()
