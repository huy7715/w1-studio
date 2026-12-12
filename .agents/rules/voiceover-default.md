---
trigger: always_on
---
# Default Voiceover Rule (W1 PLAY)

For ALL voiceovers in this workspace (Daily News Shorts, Gameplay Shorts, or any video narration), **ALWAYS** use the user's custom cloned voice **`w1play_main`**:

- **Reference audio:** `E:\CAPCUT export\tools\voices\w1play_main.wav`
- **Reference transcript:** `E:\CAPCUT export\tools\voices\w1play_main.txt`
- **Default TTS engine:** `omnivoice` (CUDA zero-shot voice cloning using `refAudio` + `refText`). Fallback to `vieneu` (`--speaker w1play_main`) only if CUDA is unavailable.
- **Default speaker name:** `w1play_main`
- **Daily News render command:**
  `node pipeline/daily-news.cjs "<project_dir>" --voice ai --engine omnivoice --speaker w1play_main`
- **Do NOT** use ElevenLabs (`Liam`), `Minh Quân`, or any other voice unless the user explicitly requests switching voices for that specific video.
