"""Generate 6 original, 100% copyright-free (zero Content ID) stereo BGM loops
in E:/CAPCUT export/tools/bgm/ tailored to trending gaming YouTube Shorts genres.

Every note, drum transient, bassline, and synth voice is synthesized from scratch
using NumPy + SciPy resonant filters and mastered via FFmpeg (-16 LUFS, true-peak safe).
"""
import json
from pathlib import Path
import subprocess
import tempfile
import wave

import numpy as np
from scipy.signal import butter, sosfilt

SR = 48000


def midi_hz(note):
    return 440.0 * (2.0 ** ((np.asarray(note, dtype=float) - 69.0) / 12.0))


def lp(sig, cutoff, order=4):
    sos = butter(order, min(cutoff, SR * 0.45) / (SR * 0.5), btype='low', output='sos')
    return sosfilt(sos, sig)


def hp(sig, cutoff, order=2):
    sos = butter(order, max(20.0, cutoff) / (SR * 0.5), btype='high', output='sos')
    return sosfilt(sos, sig)


def bp(sig, low, high, order=2):
    sos = butter(order, [max(20.0, low) / (SR * 0.5), min(high, SR * 0.45) / (SR * 0.5)], btype='band', output='sos')
    return sosfilt(sos, sig)


def adsr(n, a=0.005, d=0.08, s=0.5, r=0.06):
    env = np.ones(n, dtype=float) * s
    na = min(n, max(1, int(a * SR)))
    nd = min(n - na, max(1, int(d * SR)))
    nr = min(n, max(1, int(r * SR)))
    env[:na] = np.linspace(0.0, 1.0, na)
    if nd > 0:
        env[na:na + nd] = np.linspace(1.0, s, nd)
    if nr > 0:
        env[-nr:] *= np.linspace(1.0, 0.0, nr)
    return env


def place(mix, pos, clip, pan=0.0):
    """Mix mono or stereo clip into stereo buffer (N, 2) with loop wraparound for seamless looping."""
    total = mix.shape[0]
    start = int(round(pos * SR)) % total
    if clip.ndim == 1:
        theta = (pan + 1.0) * (np.pi / 4.0)
        stereo = np.column_stack([clip * np.cos(theta), clip * np.sin(theta)])
    else:
        stereo = clip
    length = stereo.shape[0]
    end = start + length
    if end <= total:
        mix[start:end] += stereo
    else:
        first = total - start
        mix[start:] += stereo[:first]
        rem = length - first
        if rem <= total:
            mix[:rem] += stereo[first:]


def kick(dur=0.28, f_start=155.0, f_end=44.0, punch=1.8):
    t = np.arange(int(dur * SR)) / SR
    freq = f_end + (f_start - f_end) * np.exp(-t / 0.028)
    phase = 2 * np.pi * np.cumsum(freq) / SR
    click = np.sin(2 * np.pi * 1400 * t) * np.exp(-t / 0.004) * 0.25
    body = np.sin(phase) * np.exp(-t / 0.13)
    return np.tanh((body + click) * punch) * adsr(len(t), 0.001, 0.04, 0.85, 0.05)


def snare(rng, dur=0.20, tone_hz=195.0, bright=5500.0):
    t = np.arange(int(dur * SR)) / SR
    body = np.sin(2 * np.pi * (tone_hz + 90 * np.exp(-t / 0.015)) * t) * np.exp(-t / 0.055)
    noise = bp(rng.normal(0, 1, len(t)), 900, bright) * np.exp(-t / 0.085)
    return np.tanh((0.65 * body + 0.85 * noise) * 1.4)


def hat(rng, dur=0.055, open_hat=False):
    d = 0.22 if open_hat else dur
    t = np.arange(int(d * SR)) / SR
    metallic = sum(np.sign(np.sin(2 * np.pi * f * t)) for f in (3170, 4410, 5980, 7630)) * 0.12
    noise = hp(rng.normal(0, 1, len(t)) + metallic, 6800)
    decay = 0.095 if open_hat else 0.020
    return noise * np.exp(-t / decay) * 0.45


def cowbell(note, dur=0.22):
    """Classic Memphis / Drift Phonk pitched 808 cowbell (dual bandpass square oscillators)."""
    t = np.arange(int(dur * SR)) / SR
    f1 = midi_hz(note)
    f2 = f1 * 1.504  # Classic TR-808 cowbell ratio (540Hz / 800Hz style)
    sq = 0.55 * np.tanh(3.5 * np.sin(2 * np.pi * f1 * t)) + 0.45 * np.tanh(3.5 * np.sin(2 * np.pi * f2 * t))
    sig = bp(sq, f1 * 0.75, min(9500.0, f2 * 2.8), order=2)
    env = (0.65 * np.exp(-t / 0.055) + 0.35 * np.exp(-t / 0.18)) * adsr(len(t), 0.0015, 0.03, 0.8, 0.03)
    return np.tanh(sig * env * 2.4)


def supersaw(note, dur, cutoff=3800.0, detune_cents=14.0):
    t = np.arange(int(dur * SR)) / SR
    f0 = midi_hz(note)
    offsets = [-1.5, -0.7, 0.0, 0.7, 1.5]
    left = np.zeros_like(t)
    right = np.zeros_like(t)
    for idx, off in enumerate(offsets):
        ratio = 2.0 ** ((off * detune_cents) / 1200.0)
        phase = (t * f0 * ratio + idx * 0.19) % 1.0
        saw = 2.0 * phase - 1.0
        w_l = 0.75 - 0.22 * off
        w_r = 0.75 + 0.22 * off
        left += saw * w_l
        right += saw * w_r
    env = adsr(len(t), 0.012, 0.12, 0.68, 0.08)
    l_out = lp(left * 0.22, cutoff) * env
    r_out = lp(right * 0.22, cutoff) * env
    return np.column_stack([l_out, r_out])


def bass_808(note, dur, drive=2.2, cutoff=420.0):
    t = np.arange(int(dur * SR)) / SR
    f0 = midi_hz(note)
    freq = f0 * (1.0 + 0.65 * np.exp(-t / 0.022))
    phase = 2 * np.pi * np.cumsum(freq) / SR
    raw = np.sin(phase) + 0.42 * np.sin(2 * phase) + 0.18 * (2.0 * ((t * f0) % 1.0) - 1.0)
    filt = lp(np.tanh(raw * drive), cutoff)
    return filt * adsr(len(t), 0.004, 0.09, 0.72, 0.06)


def epiano_chord(notes, dur):
    t = np.arange(int(dur * SR)) / SR
    left = np.zeros_like(t)
    right = np.zeros_like(t)
    for i, n in enumerate(notes):
        f = midi_hz(n)
        mod = np.sin(2 * np.pi * f * 2.0 * t) * np.exp(-t / 0.18) * 1.4
        voice = np.sin(2 * np.pi * f * t + mod) * (0.75 * np.exp(-t / 0.9) + 0.25)
        trem_l = 1.0 + 0.14 * np.sin(2 * np.pi * 4.2 * t + i * 0.4)
        trem_r = 1.0 + 0.14 * np.cos(2 * np.pi * 4.2 * t + i * 0.4)
        left += voice * trem_l * 0.24
        right += voice * trem_r * 0.24
    env = adsr(len(t), 0.015, 0.20, 0.65, 0.18)
    return np.column_stack([lp(left, 2800) * env, lp(right, 2800) * env])


def sidechain(stereo_bus, kick_times, beat_sec, depth=0.62):
    n = stereo_bus.shape[0]
    duck = np.ones(n, dtype=float)
    rel = int(beat_sec * 0.72 * SR)
    atk = max(1, int(0.006 * SR))
    curve = np.ones(rel, dtype=float)
    curve[:atk] = np.linspace(1.0, 1.0 - depth, atk)
    curve[atk:] = (1.0 - depth) + depth * (1.0 - np.exp(-np.linspace(0, 3.6, rel - atk)))
    for kt in kick_times:
        s = int(round(kt * SR)) % n
        end = min(n, s + rel)
        duck[s:end] = np.minimum(duck[s:end], curve[:end - s])
    return stereo_bus * duck[:, None]


def export_mp3(ffmpeg_bin, out_mp3: Path, mix: np.ndarray, extra_af=''):
    peak = max(1e-6, float(np.max(np.abs(mix))))
    norm = np.clip(mix / peak * 0.88, -1.0, 1.0)
    pcm = np.rint(norm * 32767).astype('<i2')
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=str(out_mp3.parent), prefix='.bgm-') as tmp:
        raw_wav = Path(tmp) / 'raw.wav'
        with wave.open(str(raw_wav), 'wb') as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(pcm.tobytes())
        af_parts = [p for p in [extra_af, 'loudnorm=I=-16:TP=-1.5:LRA=9'] if p]
        subprocess.run([
            ffmpeg_bin, '-y', '-hide_banner', '-loglevel', 'error',
            '-i', str(raw_wav),
            '-af', ','.join(af_parts),
            '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', str(SR),
            str(out_mp3),
        ], check=True)
    print(f'  ✔ {out_mp3.name} ({round(mix.shape[0] / SR, 1)}s)')


def make_drift_phonk(rng):
    """160 BPM Aggressive Drift Phonk (16 bars = 24.0s -> x2 = 36.0s)."""
    bpm = 160.0
    b = 60.0 / bpm
    bars = 24
    total_s = bars * 4 * b
    n = int(round(total_s * SR))
    drums = np.zeros((n, 2))
    tonal = np.zeros((n, 2))
    k_wav = kick(0.26, 170, 42, 2.3)
    s_wav = snare(rng, 0.19, 205, 6500)
    kicks = []
    # Minor Phonk cowbell hook in D# minor (Eb minor: 63, 66, 68, 69, 70, 73, 75)
    hook_a = [(0.0, 63, 0.5), (0.5, 63, 0.5), (1.0, 66, 0.5), (1.5, 70, 0.5),
              (2.0, 69, 0.5), (2.5, 68, 0.5), (3.0, 66, 0.75), (3.75, 63, 0.25)]
    hook_b = [(0.0, 70, 0.5), (0.5, 73, 0.5), (1.0, 70, 0.5), (1.5, 69, 0.5),
              (2.0, 68, 0.5), (2.5, 66, 0.5), (3.0, 63, 1.0)]
    bass_roots = [39, 39, 35, 37]  # Eb2, Eb2, B1, Db2

    for bar in range(bars):
        t0 = bar * 4 * b
        root = bass_roots[bar % 4]
        for step in (0.0, 1.5, 2.5):
            kt = t0 + step * b
            kicks.append(kt)
            place(drums, kt, k_wav * 0.92)
            place(tonal, kt, bass_808(root, 1.35 * b, drive=2.8, cutoff=380) * 0.72)
        for sn in (1.0, 3.0):
            place(drums, t0 + sn * b, s_wav * 0.78)
        for h in range(8):
            place(drums, t0 + h * 0.5 * b, hat(rng, open_hat=(h == 7)) * 0.55, pan=(h % 2 - 0.5) * 0.25)
        if bar % 2 == 1:
            for r in range(3):
                place(drums, t0 + (3.5 + r / 6.0) * b, hat(rng) * 0.45, pan=0.2)
        mel = hook_a if (bar % 2 == 0) else hook_b
        octave = 12 if (bar >= 8 and bar < 20) else 0
        for st, note, dur in mel:
            cb = cowbell(note + octave, dur * b * 0.92) * (0.52 if octave else 0.46)
            place(tonal, t0 + st * b, cb, pan=0.08 * np.sin(st * 2))

    tonal = sidechain(tonal, kicks, b, depth=0.68)
    return drums + tonal, 'aecho=0.8:0.85:35:0.18,extrastereo=m=1.25'


def make_liquid_dnb(rng):
    """174 BPM Liquid Drum & Bass (24 bars = 33.1s) — fast ARAM / highlight energy."""
    bpm = 174.0
    b = 60.0 / bpm
    bars = 24
    n = int(round(bars * 4 * b * SR))
    drums = np.zeros((n, 2))
    tonal = np.zeros((n, 2))
    k_wav = kick(0.19, 150, 48, 1.7)
    s_wav = snare(rng, 0.16, 225, 7500)
    kicks = []
    chords = [
        (41, [60, 65, 68, 72]),  # Fm7
        (37, [61, 65, 68, 72]),  # Dbmaj7
        (39, [63, 67, 70, 75]),  # Eb6
        (36, [60, 64, 67, 72]),  # C7/E vibe -> C
    ]
    arp_offsets = [0, 2, 3, 1, 2, 3, 2, 1]

    for bar in range(bars):
        t0 = bar * 4 * b
        bass_n, pad_notes = chords[bar % 4]
        # Classic two-step DnB break: Kick on 0 and 2.5, Snare on 1 and 3
        for kt in (0.0, 2.5):
            kicks.append(t0 + kt * b)
            place(drums, t0 + kt * b, k_wav * 0.88)
        for st in (1.0, 3.0):
            place(drums, t0 + st * b, s_wav * 0.72)
        if bar % 2 == 1:
            place(drums, t0 + 1.75 * b, s_wav * 0.28, pan=-0.15)
        for h in range(8):
            place(drums, t0 + h * 0.5 * b, hat(rng, dur=0.04, open_hat=(h == 5)) * 0.42, pan=((h % 3) - 1) * 0.2)
        # Warm Reese sub-bass + stereo lush pad
        place(tonal, t0, bass_808(bass_n, 3.95 * b, drive=1.8, cutoff=260) * 0.68)
        for pn in pad_notes:
            place(tonal, t0, supersaw(pn, 3.98 * b, cutoff=2100, detune_cents=16) * 0.26)
        if bar >= 4:
            for step in range(8):
                an = pad_notes[arp_offsets[step]] + 12
                t_arp = np.arange(int(0.42 * b * SR)) / SR
                pluck = np.sin(2 * np.pi * midi_hz(an) * t_arp) * np.exp(-t_arp / 0.09) * 0.22
                place(tonal, t0 + step * 0.5 * b, pluck, pan=(step % 2 - 0.5) * 0.45)

    tonal = sidechain(tonal, kicks, b, depth=0.50)
    return drums + tonal, 'aecho=0.8:0.88:55:0.22,extrastereo=m=1.3'


def make_cyber_synthwave(rng):
    """128 BPM Cyber Synthwave / Outrun (16 bars = 30.0s)."""
    bpm = 128.0
    b = 60.0 / bpm
    bars = 16
    n = int(round(bars * 4 * b * SR))
    drums = np.zeros((n, 2))
    tonal = np.zeros((n, 2))
    k_wav = kick(0.26, 145, 45, 1.9)
    s_wav = snare(rng, 0.24, 185, 5200)
    kicks = []
    prog = [
        (33, [57, 60, 64, 69], [76, 74, 72, 69]),  # Am
        (29, [53, 57, 60, 65], [77, 76, 72, 69]),  # F
        (36, [55, 60, 64, 67], [79, 76, 72, 74]),  # C
        (31, [55, 59, 62, 67], [76, 74, 71, 67]),  # G
    ]
    for bar in range(bars):
        t0 = bar * 4 * b
        root, pad, lead = prog[bar % 4]
        for beat in range(4):
            kt = t0 + beat * b
            kicks.append(kt)
            place(drums, kt, k_wav * 0.90)
            if beat in (1, 3):
                place(drums, kt, s_wav * 0.76)
            place(drums, kt + 0.5 * b, hat(rng, open_hat=(beat == 3)) * 0.44, pan=0.18)
        # Rolling 16th-note analog bassline
        for s16 in range(16):
            octv = 12 if (s16 % 4 == 2) else 0
            place(tonal, t0 + s16 * 0.25 * b, bass_808(root + octv, 0.24 * b, drive=2.1, cutoff=780) * 0.55)
        for pn in pad:
            place(tonal, t0, supersaw(pn, 3.95 * b, cutoff=2600, detune_cents=18) * 0.24)
        if bar >= 4:
            for li, ln in enumerate(lead):
                place(tonal, t0 + li * b, supersaw(ln, 0.92 * b, cutoff=4200, detune_cents=10) * 0.30)

    tonal = sidechain(tonal, kicks, b, depth=0.62)
    return drums + tonal, 'aecho=0.8:0.86:70:0.20,extrastereo=m=1.35'


def make_hyper_trap(rng):
    """148 BPM Hard-Hitting Hyper Trap (18 bars = 29.2s) — FPS / Clutch / Valorant."""
    bpm = 148.0
    b = 60.0 / bpm
    bars = 18
    n = int(round(bars * 4 * b * SR))
    drums = np.zeros((n, 2))
    tonal = np.zeros((n, 2))
    k_wav = kick(0.30, 160, 40, 2.2)
    s_wav = snare(rng, 0.17, 220, 7200)
    kicks = []
    # Dark Phrygian bell riff in C minor / C Phrygian (60, 61, 67, 68)
    riff = [(0.0, 72), (0.75, 73), (1.5, 67), (2.0, 68), (2.75, 67), (3.5, 60)]
    roots = [36, 36, 37, 34]

    for bar in range(bars):
        t0 = bar * 4 * b
        r_note = roots[bar % 4]
        for st in (0.0, 1.75, 2.5):
            kt = t0 + st * b
            kicks.append(kt)
            place(drums, kt, k_wav * 0.92)
            place(tonal, kt, bass_808(r_note, 1.45 * b, drive=2.5, cutoff=340) * 0.76)
        place(drums, t0 + 2.0 * b, s_wav * 0.82)
        if bar % 2 == 1:
            place(drums, t0 + 3.5 * b, s_wav * 0.55)
        for h in range(8):
            place(drums, t0 + h * 0.5 * b, hat(rng, dur=0.04) * 0.48, pan=-0.2 + 0.4 * (h % 2))
        # Trap triplet hat roll on beat 3
        for tr in range(4):
            place(drums, t0 + (3.0 + tr * 0.125) * b, hat(rng, dur=0.03) * 0.42, pan=0.3)
        for st, note in riff:
            t_b = np.arange(int(0.65 * b * SR)) / SR
            f = midi_hz(note)
            bell = (np.sin(2 * np.pi * f * t_b) + 0.35 * np.sin(2 * np.pi * f * 2.99 * t_b) * np.exp(-t_b / 0.08))
            bell *= np.exp(-t_b / 0.24) * 0.34
            place(tonal, t0 + st * b, bell, pan=0.15 * np.cos(st * 3))

    tonal = sidechain(tonal, kicks, b, depth=0.55)
    return drums + tonal, 'aecho=0.8:0.85:48:0.22,extrastereo=m=1.2'


def make_arcade_rush(rng):
    """168 BPM Upbeat Arcade Electro-Chiptune (22 bars = 31.4s) — Fun ARAM Mayhem / Meme Builds."""
    bpm = 168.0
    b = 60.0 / bpm
    bars = 22
    n = int(round(bars * 4 * b * SR))
    drums = np.zeros((n, 2))
    tonal = np.zeros((n, 2))
    k_wav = kick(0.20, 165, 50, 1.8)
    s_wav = snare(rng, 0.15, 240, 6800)
    kicks = []
    # F major energetic progression ( matching 185/168 BPM F-major vibe of viral ARAM Shorts! )
    prog = [
        (41, [65, 69, 72], [77, 81, 84, 81, 79, 77, 74, 72]),  # F
        (36, [60, 64, 67], [76, 79, 84, 79, 76, 74, 72, 67]),  # C
        (38, [62, 65, 69], [74, 77, 81, 84, 81, 77, 74, 69]),  # Dm
        (34, [58, 62, 65], [74, 77, 82, 81, 79, 77, 76, 79]),  # Bb
    ]
    for bar in range(bars):
        t0 = bar * 4 * b
        root, chord, mel = prog[bar % 4]
        for beat in range(4):
            kt = t0 + beat * b
            kicks.append(kt)
            place(drums, kt, k_wav * 0.85)
            if beat in (1, 3):
                place(drums, kt, s_wav * 0.68)
            place(drums, kt + 0.5 * b, hat(rng, dur=0.045) * 0.42, pan=0.2 * (beat % 2 - 0.5))
        # Bouncy octave bass
        for step in range(8):
            bn = root + (12 if step % 2 == 1 else 0)
            place(tonal, t0 + step * 0.5 * b, bass_808(bn, 0.45 * b, drive=1.6, cutoff=680) * 0.50)
        # Chiptune pulse lead + fast chord arp
        for step, mn in enumerate(mel):
            t_m = np.arange(int(0.46 * b * SR)) / SR
            f = midi_hz(mn)
            pulse = np.where(((t_m * f) % 1.0) < 0.25, 1.0, -1.0)
            sig = lp(pulse, 4600) * adsr(len(t_m), 0.004, 0.06, 0.55, 0.04) * 0.24
            place(tonal, t0 + step * 0.5 * b, sig, pan=0.22 * np.sin(step))
        for cn in chord:
            place(tonal, t0, supersaw(cn, 3.9 * b, cutoff=2000, detune_cents=12) * 0.16)

    tonal = sidechain(tonal, kicks, b, depth=0.45)
    return drums + tonal, 'aecho=0.8:0.86:42:0.16,extrastereo=m=1.25'


def make_lofi_chill(rng):
    """86 BPM Warm Lo-Fi Chill Hop (12 bars = 33.5s) — Storytelling / Commentary."""
    bpm = 86.0
    b = 60.0 / bpm
    bars = 12
    n = int(round(bars * 4 * b * SR))
    drums = np.zeros((n, 2))
    tonal = np.zeros((n, 2))
    k_wav = lp(kick(0.24, 118, 44, 1.4), 900)
    s_wav = lp(snare(rng, 0.16, 175, 3400), 3600)
    chords = [
        (38, [57, 60, 64, 67]),  # Dm9 vibe
        (31, [55, 59, 62, 65]),  # G13/7
        (36, [55, 59, 60, 64]),  # Cmaj7
        (33, [55, 57, 60, 64]),  # Am7
    ]
    # Subtle warm vinyl crackle bed
    crackle = bp(rng.normal(0, 1, n), 1800, 5200) * (rng.random(n) > 0.9965).astype(float) * 0.06
    tonal[:, 0] += crackle
    tonal[:, 1] += np.roll(crackle, 37)

    for bar in range(bars):
        t0 = bar * 4 * b
        root, ch = chords[bar % 4]
        for kt in (0.0, 2.58):  # swung kick
            place(drums, t0 + kt * b, k_wav * 0.78)
        for st in (1.0, 3.0):
            place(drums, t0 + st * b, s_wav * 0.58)
        for h in range(8):
            swing = 0.06 if (h % 2 == 1) else 0.0
            place(drums, t0 + (h * 0.5 + swing) * b, lp(hat(rng, dur=0.05), 5500) * 0.30, pan=0.15)
        place(tonal, t0, epiano_chord(ch, 3.95 * b) * 0.85)
        place(tonal, t0, bass_808(root, 2.4 * b, drive=1.2, cutoff=240) * 0.62)
        place(tonal, t0 + 2.58 * b, bass_808(root + 7 if bar % 2 else root, 1.35 * b, drive=1.2, cutoff=240) * 0.54)

    return drums + tonal, 'lowpass=f=9500,aecho=0.8:0.86:65:0.18'


def main():
    cfg_path = Path(__file__).resolve().parents[1] / 'studio.config.json'
    cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
    bgm_dir = Path(cfg['root']) / 'tools' / 'bgm'
    ffmpeg_bin = cfg['ffmpeg']
    rng = np.random.default_rng(20261202)

    tracks = [
        ('01 Drift Phonk 160BPM (Clutch & Multi-Kill).mp3', make_drift_phonk),
        ('02 Liquid DnB 174BPM (Fast ARAM & Highlights).mp3', make_liquid_dnb),
        ('03 Cyber Synthwave 128BPM (Hype Montage).mp3', make_cyber_synthwave),
        ('04 Hyper Trap 148BPM (FPS & Outplays).mp3', make_hyper_trap),
        ('05 Arcade Rush 168BPM (Fun Builds & Mayhem).mp3', make_arcade_rush),
        ('06 Lo-Fi Chill 86BPM (Storytelling & Talk).mp3', make_lofi_chill),
    ]
    print(f'Generating {len(tracks)} copyright-free BGM tracks -> {bgm_dir}')
    for filename, builder in tracks:
        mix, af = builder(rng)
        export_mp3(ffmpeg_bin, bgm_dir / filename, mix, af)


if __name__ == '__main__':
    main()
