"""Prepare a mono studio take. Publish the WAV only after all processing succeeds."""
import argparse
import json
import re
import subprocess
import tempfile
import wave
from array import array
from pathlib import Path


def polish(source, target, tighten=True, pace=1.06):
    cfg = json.loads((Path(__file__).resolve().parents[1] / "studio.config.json").read_text("utf-8"))
    rate = 48000
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        pcm = Path(tmp) / "polished.wav"
        # Crisp Shorts News Voice chain:
        # 1) Cut rumble (<105Hz) & room mud (280Hz -3.5dB)
        # 2) Gentle denoise (nr=8, nf=-30 so highs stay intact)
        # 3) Boost vocal authority (850Hz +2dB), presence (3.8kHz +4.5dB), air (7.5kHz +3dB)
        # 4) Broadcast compressor (4:1) + slight energetic pace (1.06x) + YouTube Shorts loudnorm (-13 LUFS)
        filter_parts = [
            "highpass=f=105",
            "afftdn=nr=8:nf=-30",
            "equalizer=f=280:t=q:w=1.2:g=-3.5",
            "equalizer=f=850:t=q:w=1.0:g=2.0",
            "equalizer=f=3800:t=q:w=1.1:g=4.5",
            "treble=g=3:f=7500",
            "acompressor=threshold=-20dB:ratio=4:attack=5:release=90:makeup=3",
        ]
        if pace and abs(pace - 1.0) > 0.005:
            filter_parts.append(f"atempo={max(0.8, min(1.25, float(pace))):.3f}")
        filter_parts.append("loudnorm=I=-13:TP=-1.0:LRA=7")
        if tighten:
            filter_parts.append("silencedetect=noise=-38dB:d=0.24")
        filters = ",".join(filter_parts)
        result = subprocess.run([cfg["ffmpeg"], "-nostdin", "-hide_banner", "-i", str(source),
                                 "-vn", "-t", "601", "-af", filters, "-ar", str(rate), "-ac", "1",
                                 "-c:a", "pcm_s16le", str(pcm)], capture_output=True, check=True)
        with wave.open(str(pcm), "rb") as reader:
            frames = reader.getnframes()
            if not 0 < frames <= rate * 600:
                raise ValueError("Use a recording under ten minutes.")
            samples = array("h", reader.readframes(frames))
        log = result.stderr.decode(errors="replace")
        spans = re.findall(r"silence_end: ([\d.e+-]+) \| silence_duration: ([\d.e+-]+)", log)
        fade = round(rate * 0.014)
        keep = round((rate * 0.14 + fade) / 2)
        cursor = count = 0
        edited = array("h")
        for end, duration in spans:
            if float(duration) <= 0.24:
                continue
            left = max(0, round((float(end) - float(duration)) * rate)) + keep
            right = min(frames, round(float(end) * rate)) - keep
            if left - fade < cursor or right + fade > frames or right <= left:
                continue
            edited.extend(samples[cursor:left - fade])
            for i in range(fade):
                edited.append(round((samples[left - fade + i] * (fade - i)
                                     + samples[right + i] * i) / fade))
            cursor = right + fade
            count += 1
        edited.extend(samples[cursor:])
        dest = Path(tmp) / "tight.wav"
        with wave.open(str(dest), "wb") as writer:
            writer.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            writer.writeframes(edited.tobytes())
        dest.replace(target)
        return dict(originalSeconds=frames / rate, polishedSeconds=len(edited) / rate, trimmedPauses=count)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--keep-pauses", action="store_true")
    args = parser.parse_args()
    print(json.dumps(polish(args.source, args.target, not args.keep_pauses)))
