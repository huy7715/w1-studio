"""Generate the sound-effect library and Vietnamese voice-over for a project.
usage: python sound.py <project_dir> [--revoice]
FX files are always regenerated (fast, deterministic). VO lines are only re-synthesised
when their text/voice/limit changed (tracked in media/vo-manifest.json) or with --revoice."""
from fractions import Fraction
import json
from pathlib import Path
import shutil
import sys
import subprocess
import tempfile
import wave

import numpy as np

sys.stdout.reconfigure(encoding='utf-8')
RATE = 48000
RNG = np.random.default_rng(121)


def tempo(duration):
    return np.arange(round(duration * RATE)) / RATE


def sweep(t, freq):
    return 2 * np.pi * np.cumsum(freq) / RATE


def fade(x, a=0.008, b=0.028):
    result = np.asarray(x, dtype=float).copy()
    n = result.shape[0]
    left = min(n // 2, round(a * RATE))
    right = min(n // 2, round(b * RATE))
    w_in = np.linspace(0, 1, left)[:, None] if result.ndim == 2 else np.linspace(0, 1, left)
    w_out = np.linspace(1, 0, right)[:, None] if result.ndim == 2 else np.linspace(1, 0, right)
    if left > 0:
        result[:left] *= w_in
    if right > 0:
        result[-right:] *= w_out
    return result


def wav(name, x, peak, directory=None):
    directory = directory or MEDIA
    directory.mkdir(parents=True, exist_ok=True)
    x = fade(x)
    x = x * (peak / max(1e-6, np.max(np.abs(x))))
    pcm = np.rint(np.clip(x, -1.0, 1.0) * 32767).astype('<i2')
    stereo = pcm if pcm.ndim == 2 else np.repeat(pcm[:, None], 2, axis=1)
    with wave.open(str(directory / (name + '.wav')), 'wb') as target:
        target.setnchannels(2)
        target.setsampwidth(2)
        target.setframerate(RATE)
        target.writeframes(stereo.tobytes())
    print(' ', name, round(stereo.shape[0] / RATE, 3), 's', flush=True)


def sound_effects(directory=None):
    """Trending Gaming Shorts SFX Library (14 original copyright-free sounds):
    hit, boom, whoosh, pop, ding, chime, finisher, riser, glitch, coin, shutter, horn, bonk, rewind."""
    from scipy.signal import butter, sosfilt
    out_dir = directory or MEDIA
    rng = np.random.default_rng(121)

    # 1. hit — Crisp punch impact
    t = tempo(.36)
    punch = np.sin(sweep(t, 64 + 120 * np.exp(-t / .03))) * np.exp(-t / .073)
    punch += rng.normal(0, .22, len(t)) * np.exp(-t / .042)
    wav('FX hit', punch, .29, out_dir)

    # 2. boom — 808 Sub-bass Vine-style dramatic boom
    t = tempo(.92)
    f_boom = 36 + 92 * np.exp(-t / .055)
    boom = np.tanh((np.sin(sweep(t, f_boom)) + .35 * np.sin(2 * sweep(t, f_boom))) * 2.1) * np.exp(-t / .28)
    boom += rng.normal(0, .14, len(t)) * np.exp(-t / .022)
    wav('FX boom', boom, .36, out_dir)

    # 3. whoosh — Fast stereo whip / transition swipe (pans L -> R)
    t = tempo(.36)
    n_raw = rng.normal(0, 1.0, len(t))
    chunks = 18
    step = len(t) // chunks
    whoosh_m = np.zeros_like(t)
    freqs = np.concatenate([np.geomspace(260, 3200, chunks // 2), np.geomspace(3200, 380, chunks - chunks // 2)])
    for idx, fc in enumerate(freqs):
        s0 = idx * step
        s1 = len(t) if idx == chunks - 1 else (idx + 1) * step
        sos = butter(2, [max(60, fc * 0.6) / (RATE * 0.5), min(RATE * 0.45, fc * 1.5) / (RATE * 0.5)], btype='band', output='sos')
        whoosh_m[s0:s1] = sosfilt(sos, n_raw[max(0, s0 - 200):s1])[- (s1 - s0):]
    env_w = np.maximum(0.0, np.sin(np.pi * t / t[-1])) ** 1.6
    pan = np.linspace(0.2, 0.8, len(t))
    whoosh = np.column_stack([whoosh_m * env_w * np.cos(pan * np.pi / 2), whoosh_m * env_w * np.sin(pan * np.pi / 2)])
    wav('FX whoosh', whoosh, .27, out_dir)

    # 4. pop — Clean bubble / UI / card pop
    t = tempo(.11)
    pop_f = 220 + 520 * (t / t[-1]) ** 1.3
    pop = np.sin(sweep(t, pop_f)) * np.sin(np.pi * t / t[-1]) * np.exp(-t / .055)
    wav('FX pop', pop, .25, out_dir)

    # 5. ding — Crystal bell / headshot / augment pick
    t = tempo(.58)
    ding = (np.sin(2 * np.pi * 1567.98 * t) * np.exp(-t / .16)
            + .38 * np.sin(2 * np.pi * 3135.96 * t) * np.exp(-t / .075)
            + .16 * np.sin(2 * np.pi * 4703.94 * t) * np.exp(-t / .035))
    wav('FX ding', ding, .22, out_dir)

    # 6. chime — Ascending level-up triad
    t = tempo(.43)
    chime = np.zeros_like(t)
    for when, hz in [(0, 659.25), (.065, 987.77), (.13, 1318.51)]:
        start = round(when * RATE)
        s = t[:len(t) - start]
        chime[start:] += (np.sin(2 * np.pi * hz * s) + .14 * np.sin(4 * np.pi * hz * s)) * np.exp(-s / .057)
    wav('FX chime', chime, .18, out_dir)

    # 7. finisher — Heavy climax / Penta / Nexus impact
    t = tempo(.68)
    finish = np.sin(sweep(t, 56 + 155 * np.exp(-t / .033))) * np.exp(-t / .15)
    finish += rng.normal(0, .10, len(t)) * np.exp(-t / .105)
    finish += .17 * np.sin(2 * np.pi * 880 * t) * np.exp(-t / .15)
    wav('FX finisher', finish, .31, out_dir)

    # 8. riser — 1.1s dramatic build-up sweep before big play
    t = tempo(1.10)
    f_rise = 140 * (8.5 ** (t / t[-1]) ** 1.5)
    ph1 = sweep(t, f_rise)
    ph2 = sweep(t, f_rise * 1.012)
    sos_hp = butter(2, 500 / (RATE * 0.5), btype='high', output='sos')
    shimmer = sosfilt(sos_hp, rng.normal(0, .28, len(t))) * (t / t[-1]) ** 2.2
    gain = (t / t[-1]) ** 1.8
    riser = np.column_stack([(np.sin(ph1) * .6 + shimmer) * gain, (np.sin(ph2) * .6 + np.roll(shimmer, 29)) * gain])
    wav('FX riser', riser, .26, out_dir)

    # 9. glitch — Digital stutter / outplay / brain-freeze
    t = tempo(.34)
    glitch = np.zeros_like(t)
    slice_n = round(.028 * RATE)
    hz_choices = [280, 620, 1480, 2340, 410, 1920, 880, 3120, 520, 2650, 340, 1250]
    for i, hz in enumerate(hz_choices):
        s0 = i * slice_n
        s1 = min(len(t), s0 + slice_n)
        if s0 >= len(t):
            break
        st = t[:s1 - s0]
        wave_g = np.sign(np.sin(2 * np.pi * hz * st + .8 * np.sin(2 * np.pi * 95 * st)))
        glitch[s0:s1] = np.round(wave_g * 3) / 3 * (1.0 if i % 3 != 1 else .35)
    wav('FX glitch', glitch, .21, out_dir)

    # 10. coin — Arcade gold bounty / item spike cling (B5 -> E6)
    t = tempo(.42)
    split = round(.075 * RATE)
    coin = np.zeros_like(t)
    coin[:split] = np.sin(2 * np.pi * 987.77 * t[:split]) * np.exp(-t[:split] / .06)
    s2 = t[:len(t) - split]
    coin[split:] = (np.sin(2 * np.pi * 1318.51 * s2) + .22 * np.sin(2 * np.pi * 2637.02 * s2)) * np.exp(-s2 / .13)
    wav('FX coin', coin, .22, out_dir)

    # 11. shutter — Camera click / freeze-frame / chat zoom
    t = tempo(.22)
    click1 = sosfilt(butter(2, 1800 / (RATE * 0.5), btype='high', output='sos'), rng.normal(0, 1, len(t))) * np.exp(-t / .008)
    s_off = round(.055 * RATE)
    click2 = np.zeros_like(t)
    t2 = t[:len(t) - s_off]
    click2[s_off:] = sosfilt(butter(2, 1200 / (RATE * 0.5), btype='high', output='sos'), rng.normal(0, .8, len(t2))) * np.exp(-t2 / .012)
    wav('FX shutter', click1 + click2, .27, out_dir)

    # 12. horn — Hype brassy victory / clutch stab
    t = tempo(.58)
    horn = np.zeros_like(t)
    for hz in (220.0, 277.18, 329.63, 440.0, 443.5):
        saw = 2.0 * ((t * hz) % 1.0) - 1.0
        horn += saw * .22
    horn = sosfilt(butter(3, 2400 / (RATE * 0.5), btype='low', output='sos'), np.tanh(horn * 1.9)) * np.exp(-t / .24)
    wav('FX horn', horn, .26, out_dir)

    # 13. bonk — Funny fail / whiff
    t = tempo(.32)
    pitch = 365 + 360 * np.exp(-t / .037)
    bonk = (.68 * np.sin(sweep(t, pitch)) * np.exp(-t / .077)
            + .27 * np.sin(2 * np.pi * 1031 * t) * np.exp(-t / .022))
    wav('FX bonk', bonk, .24, out_dir)

    # 14. rewind — Tape scrub / flashback
    t = tempo(.51)
    scrape = np.zeros_like(t)
    for start, duration, f0, f1 in [(.005, .18, 430, 1090), (.19, .29, 1030, 180)]:
        sl = slice(round(start * RATE), round((start + duration) * RATE))
        clock = t[sl] - start
        phase = sweep(clock, np.linspace(f0, f1, len(clock)) + 74 * np.sin(2 * np.pi * 31 * clock))
        grit = rng.normal(0, .32, len(clock))
        sound = (np.sin(phase) + .42 * np.sin(phase * 2.91) + grit)
        scrape[sl] = sound * np.sin(np.pi * clock / duration) ** 2
    wav('FX rewind', scrape, .31, out_dir)

    # Override built-in synthesized SFX with real curated files from tools/sfx/ (and tools/sfx/trending/)
    if directory is None:
        cfg_file = Path(__file__).resolve().parents[1] / 'studio.config.json'
        if cfg_file.is_file():
            cfg = json.loads(cfg_file.read_text(encoding='utf-8'))
            sfx_lib = Path(cfg['root']) / 'tools' / 'sfx'
            scan_dirs = [d for d in (sfx_lib, sfx_lib / 'trending') if d.is_dir()]
            for folder in scan_dirs:
                for item in sorted(folder.iterdir()):
                    if not item.is_file() or item.suffix.lower() not in ('.wav', '.mp3', '.ogg', '.m4a'):
                        continue
                    stem = item.stem[3:] if item.stem.startswith('FX ') else item.stem
                    dest = out_dir / f'FX {stem}.wav'
                    if item.suffix.lower() == '.wav':
                        shutil.copy2(item, dest)
                    else:
                        subprocess.run([
                            cfg['ffmpeg'], '-y', '-hide_banner', '-loglevel', 'error',
                            '-i', str(item), '-ar', str(RATE), '-ac', '2', '-c:a', 'pcm_s16le', str(dest)
                        ], check=True)
                    tag = 'trending' if folder.name == 'trending' else 'real'
                    print('  FX', stem, f'({tag})', flush=True)


def time_stretch(x, speed):
    """Pitch-preserving time-stretch via FFmpeg atempo (avoids chipmunk pitch shift)."""
    config = json.loads((Path(__file__).resolve().parents[1] / 'studio.config.json').read_text(encoding='utf-8'))
    ffmpeg_bin = config['ffmpeg']
    # Chain atempo filters if speed > 2.0 (atempo supports 0.5..2.0 per stage)
    stages = []
    rem = float(speed)
    while rem > 2.0:
        stages.append('atempo=2.0')
        rem /= 2.0
    stages.append(f'atempo={max(0.5, min(2.0, rem)):.5f}')
    pcm = np.rint(np.clip(x, -1.0, 1.0) * 32767).astype('<i2').tobytes()
    proc = subprocess.run(
        [ffmpeg_bin, '-hide_banner', '-loglevel', 'error',
         '-f', 's16le', '-ar', str(RATE), '-ac', '1', '-i', 'pipe:0',
         '-af', ','.join(stages),
         '-f', 's16le', '-ar', str(RATE), '-ac', '1', 'pipe:1'],
        input=pcm, stdout=subprocess.PIPE, check=True,
    )
    return np.frombuffer(proc.stdout, dtype='<i2').astype(float) / 32767.0


def save_voice_line(line, samples, sr, directory):
    from scipy.signal import resample_poly

    x = np.asarray(samples, dtype=float).reshape(-1)
    active = np.flatnonzero(np.abs(x) > .009)
    if not len(active):
        raise RuntimeError(f"Silent narration: {line['name']}")
    x = x[max(0, active[0] - int(.035 * sr)):min(len(x), active[-1] + int(.15 * sr))]
    x = resample_poly(x, RATE, sr)
    limit = line.get('maxSeconds')
    if limit and len(x) / RATE > limit:
        speed = (len(x) / RATE) / float(limit)
        x = time_stretch(x, speed)
    x = .75 * x + .25 * np.tanh(2.0 * x)
    wav(f"VO {line['name']}", x, .51, directory)


def voiceover(force):
    vo = EDIT.get('voiceover') or {}
    engine = vo.get('engine', 'omnivoice')
    if engine not in ('vieneu', 'omnivoice'):
        raise ValueError(f'Unknown voiceover engine: {engine}')
    config = json.loads((Path(__file__).resolve().parents[1] / 'studio.config.json').read_text(encoding='utf-8'))
    tool_root = Path(config['root']) / 'tools'
    model = vo.get('model', 'k2-fsa/OmniVoice') if engine == 'omnivoice' else vo.get('mode', 'v3nano')
    voice = vo.get('voice', 'w1play_main')
    ref = vo.get('refAudio')
    default_ref_text = vo.get('refText')
    custom = tool_root / 'voices' / f'{voice}.wav'
    if not ref and custom.is_file():
        ref = str(custom)
        custom_txt = custom.with_suffix('.txt')
        if not default_ref_text and custom_txt.is_file():
            default_ref_text = custom_txt.read_text(encoding='utf-8').strip() or None
    if ref and engine == 'omnivoice':
        ref = str((PROJECT / ref).resolve(strict=True))

    lines = vo.get('lines') or []
    manifest_path = MEDIA / 'vo-manifest.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8')) if manifest_path.exists() else {}
    keys = {}
    todo = []
    for line in lines:
        name = line['name']
        text_limit = [line['text'], line.get('maxSeconds')]
        transcript = line.get('refText', default_ref_text) if engine == 'omnivoice' else None
        instruct = line.get('instruct', vo.get('instruct')) if engine == 'omnivoice' else None
        key = json.dumps([engine, model, voice, ref, transcript, instruct, *text_limit], ensure_ascii=False)
        keys[name] = key
        old = manifest.get(name)
        legacy = json.dumps([voice, ref, *text_limit], ensure_ascii=False)
        legacy_hit = engine == 'vieneu' and model == 'v3nano' and old == legacy
        if force or not (MEDIA / f'VO {name}.wav').is_file() or (old != key and not legacy_hit):
            todo.append({**line, 'refText': transcript, 'instruct': instruct})
    if not todo:
        print('  voice-over up to date' if lines else '  no voice-over lines')
    if not todo and all(manifest.get(k) == v for k, v in keys.items()):
        return

    MEDIA.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MEDIA, prefix='vo-') as tmp:
        stage = Path(tmp).resolve()
        if todo and engine == 'omnivoice':
            payload = dict(model=model, refAudio=ref, directory=str(stage), lines=todo)
            subprocess.run([config['omnivoicePython'], str(Path(__file__).with_name('omnivoice_worker.py'))],
                           input=json.dumps(payload), encoding='utf-8', check=True)
        elif todo:
            from vieneu import Vieneu
            tts = Vieneu(mode=model)
            for line in todo:
                options = dict(ref_audio=ref, denoise=True) if ref else dict(voice=voice)
                save_voice_line(line, tts.infer(line['text'], **options), tts.sample_rate, stage)

        def commit_manifest(data):
            temp = stage / 'manifest.json'
            temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
            temp.replace(manifest_path)

        # If publication is interrupted, the next build must regenerate affected lines.
        if todo:
            for line in todo:
                manifest.pop(line['name'], None)
            commit_manifest(manifest)
            for line in todo:
                file = f"VO {line['name']}.wav"
                (stage / file).replace(MEDIA / file)
        commit_manifest({**manifest, **keys})


if __name__ == '__main__':
    if '--init-library' in sys.argv:
        cfg = json.loads((Path(__file__).resolve().parents[1] / 'studio.config.json').read_text(encoding='utf-8'))
        sfx_dir = Path(cfg['root']) / 'tools' / 'sfx'
        sfx_dir.mkdir(parents=True, exist_ok=True)
        sound_effects(sfx_dir)
        (sfx_dir / 'README.txt').write_text(
            "W1 Studio — Sound Effects (SFX) Library\n"
            "=======================================\n"
            "Built-in FX *.wav files are 100% original synthesized sounds (zero copyright).\n"
            "You can also drop custom .wav, .mp3, .m4a, or .ogg sound effects into this folder\n"
            "and they will automatically appear in W1 Studio's Sound Effects dropdown!\n",
            encoding='utf-8',
        )
    else:
        PROJECT = Path(sys.argv[1])
        EDIT = json.loads((PROJECT / 'edit.json').read_text(encoding='utf-8'))
        MEDIA = PROJECT / 'media'
        sound_effects()
        voiceover('--revoice' in sys.argv)
