"""Local Beat This! inference. Librosa measures attack strength around each beat."""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch
import librosa
from beat_this.inference import Audio2Beats

def analyze(ffmpeg, source):
    rate = 22050
    raw = subprocess.check_output([ffmpeg, "-v", "error", "-nostdin", "-i", source,
        "-map", "0:a:0", "-t", "601", "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"], timeout=90)
    y = np.frombuffer(raw, dtype="<f4").copy()
    if len(y) > 600 * rate or len(y) < rate:
        return {"error": "AI hỗ trợ nhạc từ 1 giây đến 10 phút."}
    if np.max(np.abs(y)) < 1e-5:
        return {"beats": [], "downbeats": [], "strong": [], "bpm": None}
    torch.set_num_threads(4)
    path = Path(sys.prefix) / "cache/torch/hub/checkpoints/beat_this-final0.ckpt"
    if not path.is_file():
        raise FileNotFoundError(path)
    model = Audio2Beats(checkpoint_path=str(path), device="cpu")
    with torch.inference_mode():
        beats, downbeats = model(y, rate)
    def clean(ts):
        return sorted({round(float(t), 3) for t in ts if 0 <= t < len(y)/rate})
    beats, downbeats = clean(beats), clean(downbeats)
    hop = 220
    env = librosa.onset.onset_strength(y=y, sr=rate, hop_length=hop, n_mels=64)
    def strength(t):
        i = round(t*rate/hop)
        return float(np.max(env[max(0,i-4):i+6], initial=0))
    scores = [strength(t) for t in beats]
    threshold = np.percentile(scores, 75) if scores else 0
    strong = [t for t,s in zip(beats,scores) if s>0 and s>=threshold]
    # Average over eight intervals to reduce the 20 ms frame quantization error.
    span = min(8, len(beats)-1)
    bpm = None
    if span >= 2:
        periods = np.subtract(beats[span:], beats[:-span]) / span
        bpm = round(60/float(np.median(periods)),1)
    return dict(beats=beats, downbeats=downbeats, strong=strong, bpm=bpm)

if __name__ == "__main__":
    print(json.dumps(analyze(*sys.argv[1:]), allow_nan=False))
