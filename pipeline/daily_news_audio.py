"""Audio + Word-Level Captions builder for Daily Gaming News Shorts.
Supports BOTH:
  - AI Voice mode (--voice ai): Vieneu TTS (fast, supports Minh Quân or w1play clone) or OmniVoice (CUDA)
  - Mic Voice mode (--voice mic --audio <file>): User's own mic recording + Faster-Whisper script alignment

Usage:
  python daily_news_audio.py <project_dir> [--voice ai|mic] [--engine vieneu|omnivoice] [--speaker "Minh Quân"] [--audio path]
"""
import argparse
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from captions import align_script_words, load_wav_16k, tokenize_script
from sound import RATE, save_voice_line, sound_effects

FPS = 30


def wav_duration_sec(path: Path) -> float:
    with wave.open(str(path), 'rb') as wf:
        return wf.getnframes() / float(wf.getframerate())


def write_srt(words_all: list, out_path: Path):
    chunks = [words_all[i:i + 6] for i in range(0, len(words_all), 6)]
    lines = []
    def fmt(sec: float) -> str:
        ms = int(round(max(0.0, sec) * 1000))
        h, ms = divmod(ms, 3600000)
        m, ms = divmod(ms, 60000)
        s, ms = divmod(ms, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    for idx, ch in enumerate(chunks, 1):
        if not ch:
            continue
        t0 = ch[0]['startFrame'] / FPS
        t1 = max(t0 + 0.1, ch[-1]['endFrame'] / FPS)
        lines.append(f"{idx}\n{fmt(t0)} --> {fmt(t1)}\n{' '.join(w['word'] for w in ch)}\n")
    out_path.write_text('\n'.join(lines), encoding='utf-8')


def load_whisper(cfg):
    from faster_whisper import WhisperModel
    cache = Path(cfg['hfCache'])
    os.environ.setdefault('HF_HOME', str(cache))
    os.environ.setdefault('HF_HUB_CACHE', str(cache / 'hub'))
    try:
        import torch
        use_cuda = torch.cuda.is_available()
    except Exception:
        use_cuda = False
    device = 'cuda' if use_cuda else 'cpu'
    compute = 'float16' if use_cuda else 'int8'
    print(f"  Loading Faster-Whisper (small, {device}/{compute})...", flush=True)
    return WhisperModel('small', device=device, compute_type=compute, download_root=str(cache / 'hub'))


def transcribe_words(model, wav_path: Path, at_frame: int) -> list:
    pcm = load_wav_16k(wav_path)
    segments, _ = model.transcribe(pcm, language='vi', word_timestamps=True, vad_filter=True)
    out = []
    for seg in segments:
        for w in (seg.words or []):
            sf = at_frame + int(round(w.start * FPS))
            ef = at_frame + max(int(round(w.start * FPS)) + 1, int(round(w.end * FPS)))
            txt = (w.word or '').strip()
            if txt:
                out.append({'word': txt, 'startFrame': sf, 'endFrame': ef})
    return out


def split_sentences(text: str) -> list[str]:
    import re
    parts = [p.strip() for p in re.split(r'(?<=[.!?…])\s+', text.strip()) if p.strip()]
    return parts or [text.strip()]


def get_elevenlabs_key() -> str:
    key = (os.environ.get('ELEVENLABS_API_KEY') or '').strip()
    if not key and sys.platform == 'win32':
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Environment') as k:
                key, _ = winreg.QueryValueEx(k, 'ELEVENLABS_API_KEY')
                key = str(key or '').strip()
        except Exception:
            key = ''
    if not key:
        raise RuntimeError("Missing ELEVENLABS_API_KEY environment variable.")
    return key


def resolve_elevenlabs_voice(api_key: str, speaker: str) -> tuple[str, str]:
    import urllib.request
    DEFAULT_ID = 'TX3LPaxmHKxFdv7VOQHJ'  # Liam - Energetic, Social Media Creator
    sp = (speaker or '').strip()
    if not sp or sp.lower() in ('minh quân', 'default', 'auto'):
        return DEFAULT_ID, 'Liam (default)'
    # Looks like a raw ElevenLabs voice_id (20 alphanumeric chars)
    if len(sp) >= 16 and sp.replace('_', '').replace('-', '').isalnum() and ' ' not in sp:
        return sp, sp
    req = urllib.request.Request('https://api.elevenlabs.io/v1/voices', headers={'xi-api-key': api_key})
    with urllib.request.urlopen(req, timeout=20) as r:
        voices = json.loads(r.read().decode('utf-8')).get('voices', [])
    low = sp.lower()
    for v in voices:
        name = (v.get('name') or '')
        if name.lower() == low or name.lower().startswith(low):
            return v['voice_id'], name
    return DEFAULT_ID, f'Liam (fallback for {sp})'


def synth_elevenlabs_segments(news: dict, media_dir: Path, cfg: dict, speaker: str, model_id: str):
    import hashlib
    import urllib.error
    import urllib.request

    api_key = get_elevenlabs_key()
    voice_id, voice_label = resolve_elevenlabs_voice(api_key, speaker)
    model_id = (model_id or 'eleven_flash_v2_5').strip()
    cache_path = media_dir / 'elevenlabs-cache.json'
    cache = json.loads(cache_path.read_text(encoding='utf-8')) if cache_path.is_file() else {}

    print(f"  Synthesizing via ElevenLabs (model={model_id}, voice={voice_label} [{voice_id}])...", flush=True)
    supports_lang_code = model_id in ('eleven_flash_v2_5', 'eleven_turbo_v2_5')

    for s in news['segments']:
        out_wav = media_dir / f"VO {s['id']}.wav"
        key_hash = hashlib.sha256(
            json.dumps({'t': s['text'], 'v': voice_id, 'm': model_id}, ensure_ascii=False, sort_keys=True).encode('utf-8')
        ).hexdigest()[:16]
        if out_wav.is_file() and cache.get(s['id']) == key_hash:
            print(f"    [cache hit] VO {s['id']}.wav (0 credits used)", flush=True)
            continue

        body = {
            'text': s['text'],
            'model_id': model_id,
            'voice_settings': {
                'stability': 0.45,
                'similarity_boost': 0.78,
                'style': 0.25,
                'use_speaker_boost': True,
            },
        }
        if supports_lang_code:
            body['language_code'] = 'vi'

        url = f'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128'
        req = urllib.request.Request(
            url,
            data=json.dumps(body).encode('utf-8'),
            headers={
                'xi-api-key': api_key,
                'Content-Type': 'application/json',
                'Accept': 'audio/mpeg',
            },
            method='POST',
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                mp3_bytes = resp.read()
        except urllib.error.HTTPError as e:
            err_txt = e.read().decode('utf-8', errors='replace')[:300]
            raise RuntimeError(f"ElevenLabs TTS HTTP {e.code} on segment {s['id']}: {err_txt}") from e

        tmp_mp3 = media_dir / f"VO {s['id']}.tmp.mp3"
        tmp_mp3.write_bytes(mp3_bytes)
        try:
            subprocess.run([
                cfg['ffmpeg'], '-y', '-hide_banner', '-loglevel', 'error',
                '-i', str(tmp_mp3),
                '-af', 'loudnorm=I=-15:TP=-1.2:LRA=9',
                '-ar', str(RATE), '-ac', '2', '-c:a', 'pcm_s16le',
                str(out_wav),
            ], check=True)
        finally:
            tmp_mp3.unlink(missing_ok=True)
        cache[s['id']] = key_hash
        cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f"    [generated] VO {s['id']}.wav ({len(s['text'])} chars)", flush=True)


def synth_ai_segments(news: dict, media_dir: Path, cfg: dict, engine: str, speaker: str, speed: float = 1.0, model_id: str = 'eleven_flash_v2_5'):
    import numpy as np
    from scipy.signal import resample_poly
    from sound import wav

    segments = news['segments']
    tool_root = Path(cfg['root']) / 'tools'
    custom_ref = tool_root / 'voices' / f'{speaker}.wav'
    ref_audio = str(custom_ref) if custom_ref.is_file() else None
    custom_txt = custom_ref.with_suffix('.txt')
    ref_text = custom_txt.read_text(encoding='utf-8').strip() if custom_txt.is_file() else None

    if engine == 'elevenlabs':
        synth_elevenlabs_segments(news, media_dir, cfg, speaker, model_id)
    elif engine == 'omnivoice':
        lines = [{'name': s['id'], 'text': s['text'], 'instruct': 'energetic', 'refText': ref_text} for s in segments]
        payload = {
            'model': 'k2-fsa/OmniVoice',
            'refAudio': ref_audio,
            'directory': str(media_dir),
            'lines': lines,
        }
        subprocess.run(
            [cfg['omnivoicePython'], str(Path(__file__).with_name('omnivoice_worker.py'))],
            input=json.dumps(payload),
            encoding='utf-8',
            check=True,
        )
    else:
        from vieneu import Vieneu
        print(f"  Synthesizing natural sentence-paced AI voice via Vieneu (speaker={speaker}, ref={bool(ref_audio)})...", flush=True)
        tts = Vieneu(mode='v3nano')
        breath_gap = np.zeros(int((0.24 / max(1.0, speed)) * RATE), dtype=float)
        for s in segments:
            opts = {'ref_audio': ref_audio, 'denoise': True} if ref_audio else {'voice': speaker}
            pieces = []
            for sent in split_sentences(s['text']):
                raw = np.asarray(tts.infer(sent, **opts), dtype=float).reshape(-1)
                active = np.flatnonzero(np.abs(raw) > 0.008)
                if len(active):
                    raw = raw[max(0, active[0] - int(0.03 * tts.sample_rate)):min(len(raw), active[-1] + int(0.12 * tts.sample_rate))]
                rs = resample_poly(raw, RATE, tts.sample_rate)
                pieces.append(rs)
                pieces.append(breath_gap)
            joined = np.concatenate(pieces[:-1]) if len(pieces) > 1 else pieces[0]
            joined = 0.78 * joined + 0.22 * np.tanh(1.8 * joined)
            wav(f"VO {s['id']}", joined, 0.54, media_dir)

    wav_paths = [media_dir / f"VO {s['id']}.wav" for s in segments]
    if abs(speed - 1.0) > 0.01:
        clamped = max(0.5, min(2.0, float(speed)))
        print(f"  Adjusting AI voice speed to {clamped:.2f}x (pitch-preserved)...", flush=True)
        for wf in wav_paths:
            tmp = wf.with_suffix('.speed.wav')
            subprocess.run([
                cfg['ffmpeg'], '-y', '-hide_banner', '-loglevel', 'error',
                '-i', str(wf),
                '-af', f'atempo={clamped:.4f}',
                '-ar', str(RATE), '-ac', '2', '-c:a', 'pcm_s16le',
                str(tmp),
            ], check=True)
            tmp.replace(wf)
    return wav_paths


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('project_dir')
    ap.add_argument('--voice', choices=['ai', 'mic'], default='ai')
    ap.add_argument('--engine', choices=['vieneu', 'omnivoice', 'elevenlabs'], default='omnivoice')
    ap.add_argument('--speaker', default='w1play_main')
    ap.add_argument('--model', default='eleven_flash_v2_5')
    ap.add_argument('--speed', type=float, default=1.0)
    ap.add_argument('--audio', default='')
    args = ap.parse_args()

    proj = Path(args.project_dir).resolve()
    media_dir = proj / 'media'
    media_dir.mkdir(parents=True, exist_ok=True)
    news = json.loads((proj / 'news.json').read_text(encoding='utf-8'))
    cfg = json.loads((Path(__file__).resolve().parents[1] / 'studio.config.json').read_text(encoding='utf-8'))

    # Ensure FX whoosh exists
    whoosh_path = Path(cfg['root']) / 'tools' / 'sfx' / 'FX whoosh.wav'
    if not whoosh_path.is_file():
        sound_effects(media_dir)
        whoosh_path = media_dir / 'FX whoosh.wav'

    whisper_model = load_whisper(cfg)
    result_segments = []
    all_words = []
    mic_wav_out = None

    if args.voice == 'ai':
        wav_files = synth_ai_segments(news, media_dir, cfg, args.engine, args.speaker, args.speed, args.model)
        cursor = 0
        gap_frames = max(6, int(round(11 / max(1.0, args.speed))))  # brisk natural pause between news items
        for seg, wf in zip(news['segments'], wav_files):
            dur_sec = wav_duration_sec(wf)
            wav_frames = max(15, int(round(dur_sec * FPS)))
            raw_words = transcribe_words(whisper_model, wf, cursor)
            aligned = align_script_words(seg['text'], raw_words, cursor, wav_frames, FPS)
            seg_dur = wav_frames + gap_frames
            result_segments.append({
                **seg,
                'startFrame': cursor,
                'durationFrames': seg_dur,
                'audioPath': str(wf),
                'words': aligned,
            })
            all_words.extend(aligned)
            cursor += seg_dur
    else:
        src_audio = Path(args.audio).resolve()
        if not src_audio.is_file():
            raise FileNotFoundError(f"Mic audio file not found: {src_audio}")
        mic_wav_out = media_dir / 'mic_full.wav'
        if src_audio.name.endswith('_tight.wav'):
            import shutil
            if src_audio.resolve() != mic_wav_out.resolve():
                shutil.copy2(src_audio, mic_wav_out)
            print("  Using pre-polished tight mic audio directly...", flush=True)
        else:
            polish_af = ','.join([
                'highpass=f=80',
                'afftdn=nf=-25',
                'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-42dB:stop_periods=-1:stop_duration=0.5:stop_threshold=-42dB',
                'acompressor=threshold=-18dB:ratio=3:attack=8:release=120:makeup=2',
                'loudnorm=I=-15:TP=-1.2:LRA=9',
            ])
            print(f"  Polishing mic audio (denoise + trim pauses + compress + loudnorm)...", flush=True)
            subprocess.run([
                cfg['ffmpeg'], '-y', '-hide_banner', '-loglevel', 'error',
                '-i', str(src_audio),
                '-af', polish_af,
                '-ar', str(RATE), '-ac', '2', '-c:a', 'pcm_s16le',
                str(mic_wav_out),
            ], check=True)
        total_frames = max(30, int(round(wav_duration_sec(mic_wav_out) * FPS)))
        raw_words = transcribe_words(whisper_model, mic_wav_out, 0)
        full_text = ' '.join(s['text'] for s in news['segments'])
        aligned_all = align_script_words(full_text, raw_words, 0, total_frames, FPS)

        # Slice aligned words back into each segment by token count
        offset = 0
        for idx, seg in enumerate(news['segments']):
            tok_count = len(tokenize_script(seg['text']))
            seg_words = aligned_all[offset:offset + tok_count]
            offset += tok_count
            sf = 0 if idx == 0 else (seg_words[0]['startFrame'] if seg_words else result_segments[-1]['startFrame'] + result_segments[-1]['durationFrames'])
            result_segments.append({
                **seg,
                'startFrame': sf,
                'durationFrames': 30,  # filled below
                'words': seg_words,
            })
            all_words.extend(seg_words)
        for idx, rs in enumerate(result_segments):
            next_start = result_segments[idx + 1]['startFrame'] if idx + 1 < len(result_segments) else total_frames
            rs['durationFrames'] = max(15, next_start - rs['startFrame'])

    write_srt(all_words, proj / 'captions.srt')
    timeline = {
        'voiceMode': args.voice,
        'micAudioPath': str(mic_wav_out) if mic_wav_out else None,
        'whooshPath': str(whoosh_path) if whoosh_path.is_file() else None,
        'segments': result_segments,
    }
    (proj / 'timeline.json').write_text(json.dumps(timeline, ensure_ascii=False, indent=2), encoding='utf-8')
    total_sec = sum(s['durationFrames'] for s in result_segments) / FPS
    print(f"  Built timeline ({len(result_segments)} segments, {total_sec:.1f}s, {len(all_words)} words)", flush=True)


if __name__ == '__main__':
    main()
