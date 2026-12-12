---
name: shorts-studio
description: >-
  Process a new raw video from E:\CAPCUT export\input into a finished YouTube Short
  (edited mp4 + cover + upload text) in E:\CAPCUT export\output using the yt.ps1 pipeline
  (FilmCraft + PhotoCraft). Use when the user says they put/pushed a video into the input
  folder, asks to edit/process/export a video for YouTube, or asks to clean up a project.
---

# Shorts Studio workflow

Entry point: `yt.ps1` in the workspace root. Read `README.md` for the folder layout and the
`edit.json` reference. Template with a complete worked example: `templates/edit.template.json`.
For raw CLI details see the `craft-cli` skill.

## Process a new video

1. `.\yt.ps1 status` - find the new file in `input\`.
2. `.\yt.ps1 new "<file>" -Name <short-slug>` - creates `E:\CAPCUT export\projects\<slug>\`
   with `edit.json` (template values + `_source` info: size, fps, frames).
3. Find the story: `.\yt.ps1 review <slug>` renders a labelled contact sheet
   (`projects\<slug>\review\source_*.jpg`, labels = source frame + seconds). View it, then zoom in
   with `-From a -To b -Every 0.25` around kills / key moments. Read the kill feed and
   announcer banners to locate each event precisely.
4. Rewrite `edit.json` for this video (keep the schema):
   - `clips`: hook clip first (the payoff, ~3 s), then the build-up. `src` = source frame,
     `start` = timeline frame; clips must not overlap and `src + length <= _source.frames`.
   - `layout`: the default crops assume a 720x1280 League stream layout with facecam bottom-left.
     For other layouts render a source frame (`-At`) and adjust, or set `cam.enabled: false`.
   - `headlines`, `counter.steps`, `sfx`, `voiceover.lines` (short Vietnamese lines, `maxSeconds`),
     `markers`, `cover` (`frameSeconds` at the best moment, `plateCrop` in source pixels),
     `youtube` title/description/tags, `labels.top` (champion / mode). Remove `_status`.
   - **Mandatory Champion / Agent Splash Art on Cover**: ALWAYS download/save the featured champion's official splash art (e.g., Riot Data Dragon `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/<ChampId>_<skinId>.jpg` for LoL, or official Agent key art for Valorant) to `projects\<slug>\art.jpg`, set `"art": "art.jpg"` and `"artFocus": [x, y]` in `edit.json -> cover`, and visually inspect `cover.jpg` so the champion's face/upper body sits cleanly in the top half above the headline instead of a blurry gameplay background.
5. **Visual Storyboard Gate (Mandatory before rendering)**: Run `.\yt.ps1 storyboard <slug>` to generate `projects\<slug>\review\storyboard.jpg` + `storyboard.md` (1 frame per clip + exact source timestamps + headlines + VO). Show it to the user for quick approval BEFORE running `build -Remotion`.
6. `.\yt.ps1 build <slug> -Remotion` - sound -> cover -> Whisper captions -> single-bundle segment-cached Remotion render -> export.
7. Verify: check final audio loudness (`ffmpeg -af volumedetect`) and spot-check key sync frames + `cover.jpg`.
8. Report the files in `E:\CAPCUT export\output\<slug>\`.

## Clean up after upload

`.\yt.ps1 clean <slug> -Source` deletes the project working folder and the input video.
Never delete `output\` folders or `tools\` unless the user asks.

## Rules

- **Max 180s (3 Minutes — YouTube Shorts Limit) & Zero Dead Frames for Long VOD Shorts (LoL / Valorant / etc.)**: Keep Shorts from long match VODs **at or under 180 seconds (3 minutes)** — the maximum duration YouTube recognizes as a Short (vertical or square). NEVER include dead walking, recalling, shopping, or off-screen kills unless it's a meaningful power-spike moment (e.g., Kai'Sa item buy + skill evolution) — every clip should advance the story or action.
- **Narrative Scriptwriting First (Hew-Style 4-Act Story Arc — NEVER Dry Kill-Counting)**:
  - Do NOT write robotic play-by-play narration (*"Mạng đầu tiên, mạng thứ tư, áp sát tường..."*). Every long gameplay VOD (Summoner's Rift / Ranked / Valorant) — and any ARAM VOD with a clear conflict — MUST be written as a **first-person story (`tôi` / `anh em`)** targeting **90s–160s** (`<= 180s`):
    1. **Act 1 — Relatable Pain / Personal Rivalry (0–20%)**: Open with a relatable frustration, matchup nightmare (e.g., melee vs ranged top, getting camped, enemy chatting trash), or exciting premise. Give memorable nicknames to yourself and the main "villain" on the enemy team.
    2. **Act 2 — Struggle, Near-Misses & Comedy (20–70%)**: **Include funny fails, 1HP escapes, counter-ganks, or painful laning moments** — not just kills! Use brief `1.5–2s` scoreboard (`TAB`) or shop checks to show item/CS deficits and raise stakes. Use witty metaphors (chess openings like *"Gambit Xe"*, martial arts idioms, everyday humor) while keeping language YouTube-monetization safe (no Demonetization profanity).
    3. **Act 3 — The Turning Point / Power Spike (70–80%)**: Highlight the exact item completion (2–3 core items) or broken ARAM Augment combo (*"Quân tử trả thù 15 phút chưa muộn — có 2 đồ rồi anh em!"*).
    4. **Act 4 — Payback Climax & Mic-Drop Closer (80–100%)**: Show the decisive teamfight/outplay hunting down the main rival, ending on Nexus explosion + a punchy, cheeky closing line.
  - Note: Also convert `clip.src` and `clip.length` using `sequence.fps` (default `30`), NOT `_source.fps` when source is 60fps.
- **Mandatory Frame-by-Frame Script ↔ Visual Sync**: Before finalizing `edit.json`, always inspect every key story beat at **1-second precision** (`-Every 1`). Every spoken event in `voiceover.lines` (e.g., a teammate dying, an enemy chatting, a Double Kill, a Nexus explosion) MUST occur on-screen **simultaneously** with the words describing it — never show unrelated walking/farming footage while narrating a kill or death.
- **Audio Loudness Target (Never Too Loud)**: Keep final exported loudness comfortable for YouTube Shorts (`mean_volume` around `-16 dB` to `-18 dB`, `max_volume` around `-2 dB` to `-4 dB`). Verify with `ffmpeg -af volumedetect` after export. Keep gameplay bed subtle (`~0.28`), VO clear (`~0.62`), and SFX crisp (`~0.45`).
- **Incremental Segment Caching**: `render-remotion.cjs` automatically caches each clip segment by content hash in `projects\<name>\build\cache\` and stitches with `ffmpeg -c copy` so editing 1 segment only re-renders that segment instead of the whole video.
- **Mandatory Champion / Agent Art on Cover**: NEVER leave a cover with only a blurry gameplay frame background when a champion/agent is featured. Always save the featured champion/agent splash art as `projects\<slug>\art.jpg` (matching the exact champion/skin played in the clip), set `cover.art: "art.jpg"` + `cover.artFocus`, and verify `cover.jpg` visually so the character is clearly visible and draws clicks. **For TFT (Đấu Trường Chân Lý) videos, ALWAYS match the exact TFT set/trait skin artwork** that the carry champion uses in that TFT set (e.g., Maestro/Classical Jhin with violin instead of base LoL Jhin) so viewers immediately recognize the trait and comp.
- **Signature ARAM Cover Style (`cover.style: "aram"`, Both 9:16 & 16:9 — Anti-Copycat Rules)**:
  - For LoL ARAM / ARAM: Hỗn Loạn videos, set `"style": "aram"` in `edit.json -> cover` (defaults to exporting **both** vertical `1080x1920` -> `cover.jpg` and horizontal `1280x720` -> `cover-landscape.jpg`, or override via `"formats": ["vertical", "landscape"]` / `.\yt.ps1 cover <slug> -Format both`).
  - **Keep the 4 high-CTR principles, NEVER clone `@kyza.youtube`'s layout** (NO fanned full-height rectangular augment cards on the left, NO pasted `∞` icons on cards, NO heavy cyan-purple foggy smoke around cards):
    1. **Hextech Hexagonal Augment Strip (`cover.augments`)**: Crop or supply 1–3 augment icons (`{ "icon" | "crop", "tier": "silver"|"gold"|"prismatic", "label": "..." }`) rendered as sharp 6-sided Hextech medallions connected by `+` (`[Hex 1] + [Hex 2]`).
    2. **Stat Callout Pill (`cover.stat`)**: Show 1–2 shocking numbers in a dark frosted glass pill (`{ "value": "10.38", "unit": "TỐC ĐÁNH", "sub": "4046 TỐC CHẠY", "tier": "prismatic" }`) instead of `∞` overlays.
    3. **Proof Crop Box (`cover.proof`)**: Optionally crop the in-game stat HUD or 6-item build (`{ "image" | "crop", "tier" }`); in 16:9, it auto-docks bottom-right lifted above YouTube's timestamp badge.
    4. **Short Poster Hook + Editorial Framing**: Champion splash art dominates the right side (16:9, `artFocus16x9`) or top half (9:16, `artFocus`) with crisp editorial contrast; keep headlines ultra-short (2–4 words max). Visually inspect both `cover.jpg` and `cover-landscape.jpg` before final delivery.
- **Minimalist Explainer Style & `explainer` Voice Profile (Tech / Game Mechanics Deep-Dives)**:
  - **Default Explainer Voice (`explainer`)**: Stored in `E:\CAPCUT export\tools\voices\explainer.wav` + `explainer.txt` (timbre-shifted original male voice retaining calm ~255 WPM explainer cadence). To use in any `edit.json`, simply set:
    ```json
    "voiceover": { "engine": "omnivoice", "voice": "explainer", "lines": [...] }
    ```
    (`sound.py` auto-loads `explainer.wav` and `explainer.txt` as `refText` for OmniVoice, and also works with `engine: "vieneu"`.)
  - **5-Beat "Curiosity Ladder" Script Formula (~90–140s, ~250–260 WPM)**:
    1. **Hook bằng sự kiện / nhân vật thật (0–15%)**: Mở thẳng bằng mốc thời gian + sự kiện thật, không chào hỏi → chốt câu hỏi dẫn nhập (*"Tại sao..."*).
    2. **Giải thích cơ chế gốc bằng tương phản nhị phân (15–35%)**: *"Có thể bạn chưa biết..."* → đối lập dễ hiểu (*"không X ❌ → mà là Y ✅"*) → chỉ ra đúng nút thắt/vấn đề.
    3. **Dẫn chứng thực tế (35–45%)**: Nêu 1–2 ví dụ lớn ngoài đời / trong game.
    4. **Tự đặt câu hỏi phản biện thay người xem (45–75%)**: *"Tới đây bạn có thể thắc mắc..."* → 1 nguyên nhân cốt lõi + số liệu thật + cơ chế đối lập.
    5. **Liên hệ xu hướng hiện tại + Chốt gọn 2 vế + CTA nhẹ (75–100%)**: Tóm công bằng 2 vế (*"X dùng cho A, Y dùng cho B"*) + 1 câu hỏi mở kêu gọi bình luận.
  - **Delivery & Visual Rules (Minimalist Dark-Mode Motion Graphics)**:
    - Câu cực ngắn (8–16 từ/nhịp, 1.5–3.5s/ý), điềm tĩnh không gào thét, giữ nguyên thuật ngữ tiếng Anh chuẩn.
    - Nền đen tuyệt đối (`#000000`), mỗi cảnh chỉ **1 sơ đồ duy nhất** (hộp UI bo góc viền mảnh xanh ngọc/vàng/cam, mũi tên & số đếm chạy khớp từng chữ đang đọc, highlight từ khóa trong trích dẫn), phụ đề 1 dòng gọn ở đáy kiểu karaoke (chữ chưa đọc xám mờ, chữ đang đọc sáng trắng).
- **YouTube Title Formula (always apply in `youtube.txt`)**: Use `Từ khóa chính` (chủ thể/tướng/chủ đề) + 1 of 6 viral triggers: (1) Cảm xúc mạnh, (2) Câu hỏi (Tại sao / Làm sao), (3) Xu hướng/Trending, (4) Đánh vào nỗi đau/cảm xúc (Sến/Relatable), (5) Sốc/Bất ngờ, (6) Khuyết/Bỏ lửng tạo tò mò. Keep Shorts titles punchy (< 80 chars) with `#shorts`.
- Keep all media, caches and exports on E: (`studio.config.json`); never write them to C:.
- Don't touch `E:\CAPCUT export\CapCut Drafts`.
