"""Generate word-level Vietnamese captions from VO WAVs using faster-whisper,
aligned to the exact script text in edit.json so Whisper never introduces spelling typos.
Also writes media/captions.srt for YouTube Studio upload.
usage: python captions.py <project_dir> [--force]"""
import difflib
import json
import re
import sys
import unicodedata
import wave
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

ALGO_VERSION = 'v3-script-aligned'


def load_wav_16k(path: Path) -> np.ndarray:
    with wave.open(str(path), 'rb') as wf:
        ch = wf.getnchannels()
        sr = wf.getframerate()
        pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype='<i2').astype(np.float32) / 32768.0
    if ch > 1:
        pcm = pcm.reshape(-1, ch).mean(axis=1)
    if sr != 16000:
        pcm = resample_poly(pcm, 16000, sr).astype(np.float32)
    return pcm


def norm_word(w: str) -> str:
    w = unicodedata.normalize('NFC', w.lower())
    return re.sub(r'[^\w]+', '', w, flags=re.UNICODE)


def tokenize_script(script_text: str) -> list[str]:
    """Split script into display tokens, attaching standalone punctuation (e.g. '—') to an adjacent spoken word."""
    raw = [t for t in script_text.strip().split() if t]
    merged: list[str] = []
    pending_prefix = ''
    for tok in raw:
        if not norm_word(tok):
            if merged:
                merged[-1] = merged[-1] + ' ' + tok
            else:
                pending_prefix = (pending_prefix + ' ' + tok).strip()
        else:
            if pending_prefix:
                merged.append(pending_prefix + ' ' + tok)
                pending_prefix = ''
            else:
                merged.append(tok)
    return merged


def align_script_words(script_text: str, whisper_words: list, at_frame: int, wav_frames: int, fps: int) -> list:
    """Map exact Vietnamese tokens from script_text onto Whisper word timestamps."""
    script_tokens = tokenize_script(script_text)
    if not script_tokens:
        return [] if script_text.strip() else whisper_words

    if not whisper_words:
        # Fallback: evenly distribute across the WAV duration
        span = max(len(script_tokens), wav_frames)
        step = span / len(script_tokens)
        return [
            {
                'word': tok,
                'startFrame': at_frame + int(round(i * step)),
                'endFrame': at_frame + max(int(round(i * step)) + 1, int(round((i + 1) * step))),
            }
            for i, tok in enumerate(script_tokens)
        ]

    # Match normalized tokens using SequenceMatcher so matched words keep exact Whisper timing
    # and any misheard/merged/split spans interpolate smoothly across their matched neighbors.
    s_norm = [norm_word(t) for t in script_tokens]
    w_norm = [norm_word(w['word']) for w in whisper_words]
    matcher = difflib.SequenceMatcher(None, s_norm, w_norm, autojunk=False)

    aligned = []
    line_start = whisper_words[0]['startFrame']
    line_end = max(whisper_words[-1]['endFrame'], line_start + 1)

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if i1 == i2:
            continue
        if tag == 'equal':
            for k in range(i2 - i1):
                ww = whisper_words[j1 + k]
                aligned.append({
                    'word': script_tokens[i1 + k],
                    'startFrame': ww['startFrame'],
                    'endFrame': max(ww['startFrame'] + 1, ww['endFrame']),
                })
        else:
            # Determine time span covered by this replaced/inserted slice
            if j1 < j2:
                span_start = whisper_words[j1]['startFrame']
                span_end = max(span_start + 1, whisper_words[j2 - 1]['endFrame'])
            else:
                prev_end = aligned[-1]['endFrame'] if aligned else line_start
                next_start = whisper_words[j1]['startFrame'] if j1 < len(whisper_words) else line_end
                span_start = prev_end
                span_end = max(span_start + 1, next_start)

            count = i2 - i1
            weights = [max(1, len(norm_word(script_tokens[i1 + k]))) for k in range(count)]
            total_w = sum(weights)
            cur = float(span_start)
            total_dur = max(1.0, float(span_end - span_start))
            for k in range(count):
                seg_dur = total_dur * (weights[k] / total_w)
                sf = int(round(cur))
                ef = int(round(cur + seg_dur))
                if ef <= sf:
                    ef = sf + 1
                aligned.append({
                    'word': script_tokens[i1 + k],
                    'startFrame': sf,
                    'endFrame': ef,
                })
                cur += seg_dur

    # Enforce monotonic non-overlapping frame boundaries
    for idx in range(1, len(aligned)):
        if aligned[idx]['startFrame'] < aligned[idx - 1]['startFrame']:
            aligned[idx]['startFrame'] = aligned[idx - 1]['endFrame']
        if aligned[idx]['endFrame'] <= aligned[idx]['startFrame']:
            aligned[idx]['endFrame'] = aligned[idx]['startFrame'] + 1

    return aligned


def fmt_srt_time(seconds: float) -> str:
    ms = max(0, int(round(seconds * 1000)))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def write_srt(chunks: list, fps: int, path: Path) -> None:
    lines = []
    for idx, ch in enumerate(chunks, 1):
        lines.append(str(idx))
        lines.append(f"{fmt_srt_time(ch['startFrame'] / fps)} --> {fmt_srt_time(ch['endFrame'] / fps)}")
        lines.append(ch['text'])
        lines.append('')
    path.write_text('\n'.join(lines), encoding='utf-8')


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    project = Path(sys.argv[1])
    edit = json.loads((project / 'edit.json').read_text(encoding='utf-8'))
    media = project / 'media'
    fps = (edit.get('sequence') or {}).get('fps', 30)
    out_path = media / 'captions.json'
    srt_path = media / 'captions.srt'
    force = '--force' in sys.argv

    vo_lines = (edit.get('voiceover') or {}).get('lines') or []
    sig_path = media / 'captions-sig.txt'
    if not vo_lines:
        chunks = []
        if edit.get('style') == 'talking':
            for clip in edit['clips']:
                # Speech review supplies segment timestamps only. Spread the words across the clip.
                words = align_script_words(clip.get('caption', ''), [], clip['start'], clip['length'], fps)
                for i in range(0, len(words), 4):
                    group = words[i:i+4]
                    chunks.append(dict(text=' '.join(w['word'] for w in group), words=group,
                                       startFrame=group[0]['startFrame'], endFrame=group[-1]['endFrame']))
        out_path.write_text(json.dumps(chunks, ensure_ascii=False, indent=2), encoding='utf-8')
        write_srt(chunks, fps, srt_path)
        sig_path.unlink(missing_ok=True)
        print(f'  source speech captions: {len(chunks)} chunks')
        return

    # Include WAV mtime/size + algorithm version so re-recorded VO or upgraded aligner invalidates cache
    wav_stats = []
    for line in vo_lines:
        wp = media / f"VO {line['name']}.wav"
        if wp.exists():
            st = wp.stat()
            wav_stats.append([line['name'], st.st_size, int(st.st_mtime_ns)])
    sig = json.dumps({'v': ALGO_VERSION, 'fps': fps, 'lines': vo_lines, 'wavs': wav_stats}, ensure_ascii=False)
    if not force and out_path.exists() and srt_path.exists() and sig_path.exists() and sig_path.read_text(encoding='utf-8') == sig:
        print('  captions up to date')
        return

    from faster_whisper import WhisperModel
    device, compute = 'cpu', 'int8'
    print(f'  transcribing & script-aligning {len(vo_lines)} VO lines ({device})...')
    model = WhisperModel('small', device=device, compute_type=compute)

    segments_out = []
    for line in vo_lines:
        wav_path = media / f"VO {line['name']}.wav"
        if not wav_path.exists():
            continue
        at_frame = line['at']
        audio_16k = load_wav_16k(wav_path)
        wav_frames = max(1, int(round((len(audio_16k) / 16000.0) * fps)))
        segs, _ = model.transcribe(
            audio_16k,
            language='vi',
            word_timestamps=True,
            initial_prompt=line['text'],
        )
        raw_words = []
        for s in segs:
            for w in (s.words or []):
                txt = w.word.strip()
                if not txt:
                    continue
                raw_words.append({
                    'word': txt,
                    'startFrame': at_frame + max(0, round(w.start * fps)),
                    'endFrame': at_frame + max(1, round(w.end * fps)),
                })

        words = align_script_words(line['text'], raw_words, at_frame, wav_frames, fps)

        # Group into chunks of 4 words for punchy Shorts captions
        chunk_size = 4
        for i in range(0, len(words), chunk_size):
            chunk = words[i:i + chunk_size]
            segments_out.append({
                'text': ' '.join(w['word'] for w in chunk),
                'startFrame': chunk[0]['startFrame'],
                'endFrame': chunk[-1]['endFrame'],
                'words': chunk,
            })

    out_path.write_text(json.dumps(segments_out, ensure_ascii=False, indent=2), encoding='utf-8')
    write_srt(segments_out, fps, srt_path)
    sig_path.write_text(sig, encoding='utf-8')
    print(f'  captions.json + captions.srt: {len(segments_out)} chunks (script-aligned)')


if __name__ == '__main__':
    main()
