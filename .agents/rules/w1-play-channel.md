# W1 Play — YouTube Channel & Content Input Rules

## Channel Identity (Public Info Only — Never Store Credentials)
- **Channel Name:** W1 Play
- **Channel ID:** `UC3JaNewvAImC6D1LRSsv7Bw`
- **YouTube Studio URL:** `https://studio.youtube.com/channel/UC3JaNewvAImC6D1LRSsv7Bw`
- **Core Audience:** 97% Male, 78% age 25–34 (+19% age 18–24), 70% Vietnam.
- **Peak Online Window:** `18:00 – 23:00` GMT+7 daily → **Target Publish Time: `18:30`**.

## YPP Monetization Target
- Primary path: **1,000 Subscribers + 4,000 Public Watch Hours** (Shorts views do NOT count toward 4,000 watch hours).
- **Shorts** = Discovery & Subscriber funnel (link Related Video to long-form/Live VOD).
- **Live + Long-form (10–15 min edited matches)** = Watch-hour engine.

## Content Input Rules (Apply to Every New Video)
1. **Strict Riot Games Niche:** Focus 100% on **TFT (~60%)**, **LoL ARAM (~25%)**, and **Valorant (~15%)**. Avoid non-Riot gaming news (GTA 6, Epic, Steam, TGA) which lowers channel retention.
2. **Shorts Duration Sweet Spot:** Keep Shorts between **`50s – 90s`** (never exceed `1:40`).
3. **First 3 Seconds Hook (`Stayed to watch` target ≥ 60–70%):** Open immediately with personal drama/conflict (*gáy bẩn bị vả, bị chat chê, lật kèo 1 máu*) or shocking TFT/ARAM combo + punchy headline (≤ 5 words).
4. **Audio Cleanliness (Zero Voice Overlap):** When narrating with OmniVoice (`w1play_main`), keep game/Discord bed quiet (`gainDb: -10`). Isolate standout friend-coaching or raw reaction moments into dedicated VO-free clips (`gainDb: +5` to `+7`).
5. **Final 5 Seconds Comment & Sub Hook:** Always end with 1 specific, debatable question tied to the match (to break 0-comment pattern) + a natural reason to subscribe.
6. **TFT Cover Art Rule:** Always match the exact **TFT set/trait skin** of the carry champion (upscaled/HD, never blurry or base LoL skin when TFT uses a themed skin).
7. **Live Titles & Thumbnails:** Use challenge/goal-driven titles (never generic diary titles) + dedicated high-contrast Live thumbnails to lift Live CTR from `0.5%` to `2%+`.

## Mandatory 2-Gate Human Approval (NEVER Auto-Publish)
1. **Gate 1 — Storyboard & Script Approval (Before Render):** Always run `.\yt.ps1 storyboard <slug>` and present `storyboard.jpg`, clip plan, audio/coaching isolation plan, and cover concept for user approval BEFORE running `build -Remotion`.
2. **Gate 2 — Final QA Approval (Before YouTube Upload):** NEVER run `.\yt.ps1 upload` automatically after rendering. Always deliver a concise QA pack first:
   - Clickable links to `<slug>.mp4`, `<slug> - cover.jpg`, and `youtube.txt`
   - Verified metrics: duration (`50–90s` for Shorts), `volumedetect` loudness (`mean_volume`, `max_volume`), zero VO/Discord overlap check, and exact title/tags preview.
   - Wait for explicit user approval (`"OK"` / `"duyệt"` / `"upload đi"`) before uploading.
3. **Always Upload as `private` by Default:** Even after approval, upload with `-Privacy private` unless the user explicitly asks for `unlisted`/`public`/`-PublishAt`, so the user can do a final 15-second check in YouTube Studio, attach a **Related Video**, and schedule for `18:30`.
