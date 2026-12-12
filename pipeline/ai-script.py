"""Suggest a reviewable script from W1 Studio cuts using FCC and free vision."""

import argparse
import base64
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request


MODEL = "open_router/nvidia/nemotron-3.5-super-vl:free"
FCC_URL = "http://127.0.0.1:8082/v1/chat/completions"


def inside(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def extract_frame(ffmpeg: Path, source: Path, seconds: float, dest: Path):
    command = [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y",
               "-ss", f"{seconds:.3f}", "-i", str(source), "-frames:v", "1",
               "-vf", "scale=640:-2", "-q:v", "5", str(dest)]
    result = subprocess.run(command, capture_output=True, text=True, timeout=60)
    if result.returncode or not dest.is_file() or dest.stat().st_size == 0:
        raise RuntimeError(f"Could not extract frame at {seconds:.2f}s: {result.stderr[-500:]}")


def parse_reply(raw: str):
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        first, last = raw.find("{"), raw.rfind("}")
        if first < 0 or last <= first:
            raise RuntimeError("The free model returned no JSON draft.")
        return json.loads(raw[first:last + 1])


def clean_text(value, limit):
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:limit]


def request_draft(content):
    payload = {
        "model": MODEL,
        "temperature": 0.3,
        "max_tokens": 6500,
        "messages": [
            {"role": "system", "content": (
                "Bạn là biên kịch Shorts gameplay tiếng Việt. Chỉ dùng sự kiện nhìn thấy ở frame "
                "hoặc được ghi rõ trong skeleton của người dùng. Một ảnh tĩnh không xác nhận "
                "chuyển động, thắng thua, hội thoại, ý định hay diễn biến trước/sau. Không bịa. "
                "Viết ngắn, tự nhiên, góc nhìn người chơi nếu có đủ dữ kiện. Có thể để trống "
                "voiceover/headline cho cut không cần chữ. Nếu cần xem video để xác minh, "
                "ghi review_question. Trả về JSON duy nhất gồm suggestions (đủ một phần tử "
                "cho MỖI cut, theo thứ tự, với clip_index, voiceover, headline, "
                "visual_evidence, review_question), title_options, cover_options. "
                "Mỗi lời dẫn tối đa 22 từ; headline tối đa 7 từ. "
                "Không đưa hướng dẫn kỹ thuật hay nội dung ngoài JSON.")},
            {"role": "user", "content": content},
        ],
    }
    headers = {"Content-Type": "application/json"}
    token = os.environ.get("FCC_PROXY_TOKEN", "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(FCC_URL, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers=headers)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=240) as response:
                data = json.load(response)
            break
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:700]
            if exc.code == 429 and attempt < 2:
                time.sleep(8 * (attempt + 1))
                continue
            raise RuntimeError(f"FCC/OpenRouter returned HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise RuntimeError("FCC is not running on 127.0.0.1:8082. Open FCC Desktop first.") from exc
    try:
        message = data["choices"][0]["message"]["content"]
        if isinstance(message, list):
            message = "".join(item.get("text", "") for item in message if isinstance(item, dict))
        return parse_reply(message)
    except (KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
        raise RuntimeError("The free model did not return a usable JSON draft; retry the job.") from exc


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("project_dir", type=Path)
    parser.add_argument("--notes", default="")
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[1]
    config = read_json(repo / "studio.config.json")
    root = Path(config["root"]).resolve()
    projects = (root / "projects").resolve()
    project = args.project_dir.resolve()
    if not inside(project, projects) or not (project / "edit.json").is_file():
        raise ValueError("Expected an existing project under the configured projects directory.")
    edit = read_json(project / "edit.json")
    source = Path(edit["source"]).resolve()
    if not inside(source, root) or not source.is_file():
        raise ValueError("Source video must exist under the configured media root.")
    ffmpeg = Path(config["ffmpeg"]).resolve()
    if not ffmpeg.is_file():
        raise ValueError("Configured FFmpeg is unavailable.")
    fps = float(edit["sequence"]["fps"])
    clips = edit.get("clips", [])
    if not 1 <= len(clips) <= 40 or fps <= 0:
        raise ValueError("Choose 1 to 40 valid cuts before generating a script.")
    if sum(float(c["length"]) for c in clips) / fps > 180:
        raise ValueError("The selected cuts exceed the 180-second Shorts limit.")
    notes = args.notes.strip()[:5000]
    review = project / "review"
    review.mkdir(parents=True, exist_ok=True)
    (review / "ai-script-notes.txt").write_text(notes, encoding="utf-8")
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    run_dir = review / f"ai-script-{stamp}"
    run_dir.mkdir(exist_ok=False)
    intro = {"type": "text", "text": (
        f"Tiêu đề project: {clean_text(edit.get('title', ''), 180)}\n"
        f"Skeleton/ghi chú đã xác minh của người dùng:\n{notes or '(chưa có)'}\n"
        "Mỗi hình sau đây là một frame giữa cut, không đại diện toàn bộ hành động. "
        "Giữ clip_index như được ghi bên dưới."
    )}
    entries = []
    rows = []
    for index, clip in enumerate(clips, 1):
        src, start, length = (int(clip[k]) for k in ("src", "start", "length"))
        if src < 0 or start < 0 or length <= 0:
            raise ValueError(f"Invalid timing in cut {index}.")
        frame_second = (src + length / 2) / fps
        frame = run_dir / f"cut-{index:02d}.jpg"
        extract_frame(ffmpeg, source, frame_second, frame)
        rows.append({"clip_index": index, "src": src, "start": start,
                     "length": length, "frame": frame.as_posix()})
        caption = {"type": "text", "text": (
            f"CUT {index}: source {src / fps:.1f}–{(src + length) / fps:.1f}s; "
            f"trên Short {start / fps:.1f}–{(start + length) / fps:.1f}s; "
            f"độ dài {length / fps:.1f}s. Frame tại {frame_second:.1f}s:"
        )}
        encoded = base64.b64encode(frame.read_bytes()).decode("ascii")
        entries.append((caption, {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{encoded}"}}))
        print(f"Frame {index}/{len(clips)}", flush=True)

    answers = []
    def review_group(group):
        content = [intro]
        for caption, frame in group:
            content.extend((caption, frame))
        try:
            answer = request_draft(content)
            answers.append(answer)
            print(f"Reviewed {len(group)} cut frame(s)", flush=True)
        except RuntimeError as exc:
            if "HTTP 422" not in str(exc):
                raise
            if len(group) == 1:
                print("One frame was rejected by the free provider; marked for manual review.", flush=True)
                return
            midpoint = len(group) // 2
            review_group(group[:midpoint])
            review_group(group[midpoint:])

    for offset in range(0, len(entries), 4):
        review_group(entries[offset:offset + 4])
    suggestions = []
    for answer in answers:
        items = answer.get("suggestions", []) if isinstance(answer, dict) else []
        if isinstance(items, list):
            suggestions.extend(items)
    by_index = {}
    for item in suggestions:
        if isinstance(item, dict):
            try:
                key = int(item.get("clip_index"))
            except (ValueError, TypeError):
                continue
            by_index.setdefault(key, item)
    if not by_index:
        raise RuntimeError("The free model returned no cut suggestions; retry the job.")
    for row in rows:
        item = by_index.get(row["clip_index"], {})
        for key, limit in (("voiceover", 250), ("headline", 100),
                           ("visual_evidence", 300), ("review_question", 300)):
            row[key] = clean_text(item.get(key), limit)
        if not item:
            row["review_question"] = "Model chưa trả gợi ý cho cut này; kiểm tra thủ công."
        elif not row["review_question"]:
            row["review_question"] = "Xem toàn bộ cut và nghe audio trước khi dùng lời dẫn hoặc headline."
    def options(key):
        values = []
        for answer in answers:
            if isinstance(answer, dict) and isinstance(answer.get(key), list):
                values.extend(answer[key])
        unique = list(dict.fromkeys(clean_text(value, 130) for value in values if clean_text(value, 130)))
        return unique[:3]
    result = {"model": MODEL, "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
              "notes": notes, "suggestions": rows, "title_options": options("title_options"),
              "cover_options": options("cover_options")}
    draft_file = run_dir / "draft.json"
    draft_file.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    latest = review / "ai-script-latest.json"
    temp = review / "ai-script-latest.tmp"
    temp.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(latest)
    print(f"Script suggestions ready: {latest} ({len(rows)} cuts)", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"AI script failed: {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
