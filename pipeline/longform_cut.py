# Detect active gameplay segments (combat + commentary) and trim dead buy-phase / idle time.
import json
import math
import os
import struct
import subprocess
import sys


def analyze_segments(source, ffmpeg, target_sec=1320, must_keep=None):
    sr = 8000
    must_keep = must_keep or []
    proc = subprocess.Popen(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", source, "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"],
        stdout=subprocess.PIPE,
    )
    raw = proc.stdout.read()
    proc.wait()
    if proc.returncode != 0 or not raw:
        raise RuntimeError("Failed to read audio stream from " + source)

    total_sec = (len(raw) // 2) // sr
    rms = []
    for s in range(total_sec):
        chunk = raw[s * sr * 2 : (s + 1) * sr * 2]
        vals = struct.unpack(f"<{sr}h", chunk)
        rms.append(math.sqrt(sum(v * v for v in vals) / sr))

    sorted_r = sorted(rms)

    def build(percentile):
        thresh = sorted_r[min(len(sorted_r) - 1, int(len(sorted_r) * percentile))]
        active = [r >= thresh for r in rms]
        for a, b in must_keep:
            for i in range(max(0, int(a)), min(total_sec, int(b))):
                active[i] = True
        # Pad active seconds by 2s before and 2s after so kills/speech never clip abruptly
        padded = list(active)
        for i in range(total_sec):
            if active[i]:
                for j in range(max(0, i - 2), min(total_sec, i + 3)):
                    padded[j] = True
        segs = []
        i = 0
        while i < total_sec:
            if padded[i]:
                j = i
                while j < total_sec and padded[j]:
                    j += 1
                segs.append([i, j])
                i = j
            else:
                i += 1
        # Merge gaps <= 4s for natural pacing
        merged = []
        for a, b in segs:
            if merged and a - merged[-1][1] <= 4:
                merged[-1][1] = b
            else:
                merged.append([a, b])
        # Drop tiny isolated blips < 4s unless covered by must_keep
        clean = []
        for a, b in merged:
            if b - a >= 4 or any(not (b <= ma or a >= mb) for ma, mb in must_keep):
                clean.append([a, b])
        return clean, sum(b - a for a, b in clean)

    best = None
    for step in range(45, 96, 2):
        p = step / 100.0
        segs, dur = build(p)
        if best is None or abs(dur - target_sec) < abs(best[1] - target_sec):
            best = (segs, dur, p)
    return best[0], best[1], best[2], total_sec


if __name__ == "__main__":
    src = sys.argv[1]
    out_json = sys.argv[2]
    target = int(sys.argv[3]) if len(sys.argv) > 3 else 1320
    ffmpeg = sys.argv[4] if len(sys.argv) > 4 else r"E:\CAPCUT export\tools\ffmpeg\bin\ffmpeg.exe"
    must_keep = json.loads(sys.argv[5]) if len(sys.argv) > 5 else []

    segs, dur, p, total = analyze_segments(src, ffmpeg, target_sec=target, must_keep=must_keep)
    os.makedirs(os.path.dirname(out_json), exist_ok=True)
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump({"source": src, "sourceSeconds": total, "totalSeconds": dur, "percentile": p, "segments": segs}, f, indent=2)
    print(f"Analyzed {total/60:.1f} min -> kept {len(segs)} active segments = {dur/60:.1f} min ({dur}s, p={p:.2f})")
