"""Suggest nearby repeated speech takes, or apply manually reviewed choices."""
import argparse
import hashlib
import json
import math
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("project", type=Path)
parser.add_argument("--apply", action="store_true")
args = parser.parse_args()
review = args.project / "review"
takes_path = review / "takes.json"

def tokens(text):
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFC", text).lower())

def similar(a, b):
    shared = set(a) & set(b)
    return (len(shared) >= 2 and len(shared) / len(set(a) | set(b)) >= .45
            or len(a) >= 3 and a[:3] == b[:3])

def suggest():
    transcript = review / "transcript.json"
    if not transcript.exists():
        subprocess.run([sys.executable, str(Path(__file__).with_name("highlights.py")),
                        str(args.project), "--mode", "speech", "--take-pauses"], check=True)
    rows, words = [], []
    for seg in json.loads(transcript.read_text(encoding="utf-8-sig"))["segments"]:
        w = tokens(seg["text"])
        if not w:
            continue
        group = len(rows) + 1
        for j in range(len(rows)-1, max(-1, len(rows)-6), -1):
            if abs(seg["start"] - rows[j]["endSec"]) < 45 and similar(w, words[j]):
                group = rows[j]["group"]
                break
        rows.append(dict(id=len(rows)+1, group=group, startSec=seg["start"], endSec=seg["end"],
                         text=seg["text"], keep=True, reason="unique"))
        words.append(w)
    for group in {r["group"] for r in rows}:
        members = [r for r in rows if r["group"] == group]
        if len(members) < 2:
            continue
        def quality(r):
            w = tokens(r["text"])
            return len(w) - 2*sum(t in {"ừm", "ờ", "à"} for t in w) - 3*r["text"].rstrip().endswith(("…", "...", "-"))
        best = max(map(quality, members))
        chosen = next(r for r in reversed(members) if quality(r) >= max(best-1, best*.8))
        for r in members:
            r["keep"] = r is chosen
            r["reason"] = "selected" if r is chosen else ("false_start" if quality(r) < best*.65 else "repeated_take")
    if not rows:
        raise SystemExit("No speech segments in transcript.")
    takes_path.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = ["# Takes — edit keep in takes.json", "", "| Group | ID | Seconds | Text | Keep | Reason |", "|---|---|---|---|---|---|"]
    for r in sorted(rows, key=lambda r: (r["group"], r["id"])):
        text = r["text"].replace("|", "\\|").replace("\n", " ")
        lines.append(f'| {r["group"]} | {r["id"]} | {r["startSec"]:.2f}–{r["endSec"]:.2f} | {text} | {r["keep"]} | {r["reason"]} |')
    (review / "takes.md").write_text("\n".join(lines), encoding="utf-8")
    print(takes_path)

def apply():
    file = args.project / "edit.json"
    raw = file.read_bytes()
    e = json.loads(raw.decode("utf-8-sig"))
    fps = e["sequence"]["fps"]
    limit = math.floor(e["_source"]["seconds"] * fps)
    rows = json.loads(takes_path.read_text(encoding="utf-8-sig"))
    if any(type(r.get("keep")) is not bool for r in rows):
        raise SystemExit("Each keep flag must be true or false.")
    clips, cursor, previous = [], 0, 0
    for r in sorted((r for r in rows if r["keep"]), key=lambda r: r["startSec"]):
        a,b = r["startSec"], r["endSec"]
        if not 0 <= a < b <= e["_source"]["seconds"]+.01:
            raise SystemExit("Take outside source range.")
        start = max(previous, round((a-.12)*fps), 0)
        end = min(limit, round((b+.12)*fps))
        if end <= start:
            raise SystemExit("Overlapping or empty takes: review takes.json.")
        clips.append(dict(src=start, start=cursor, length=end-start, caption=r["text"]))
        cursor += end-start
        previous = end
    if not clips:
        raise SystemExit("Select at least one take.")
    if clips == e["clips"]:
        return
    e["clips"] = clips
    subprocess.run(["node", str(Path(__file__).with_name("project-edit.cjs")), str(file),
                    hashlib.sha256(raw).hexdigest(), "takes"], input=json.dumps(e).encode(), check=True)

apply() if args.apply else suggest()
