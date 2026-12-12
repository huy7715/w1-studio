# YouTube Shorts Studio

W1 Studio (`.\yt.ps1 ui`) and the CLI share each project's `edit.json`. Build via `.\yt.ps1 build <slug> -Remotion` for the Remotion + GSAP segmented renderer and PhotoCraft cover. The default build also supports the FilmCraft workflow.

### Free OpenRouter script suggestions in W1 Studio

1. Start FCC Desktop with the configured OpenRouter key, then open W1 Studio at `http://127.0.0.1:4747` (or run `W1 Studio.cmd`). The **⚙ API Key** button configures Gemini for a separate feature; AI script uses FCC on `127.0.0.1:8082`.
2. Save your chosen cuts in **1 Clips**. Open **2 Text & voice**, add verified events to **Skeleton / ghi chú đã xác minh** (cut numbers help), then click **Gợi ý script**. The job samples one actual source frame per cut and asks the free vision model for short Vietnamese voice lines, headlines, title ideas and cover text.
3. Inspect each frame and the whole cut, then choose **Dùng lời dẫn** or **Dùng headline** for useful lines. These buttons change the editor only; press **Save** to write `edit.json`. If cuts change, generate again. Drafts and frames stay under `E:\CAPCUT export\projects\<slug>\review\ai-script-*`.
4. Refresh the storyboard in **4 Preview & make video** and check timing, audio and on-screen facts before rendering. Cover images continue through the existing PhotoCraft workflow. OpenRouter free image-generation availability may change; this feature does not create image assets.

The model sees still frames, not the full action or audio. It can misread a scene; your verified skeleton and review decide which lines belong in the video. Free model availability and rate limits depend on OpenRouter.

### Vietnamese speech and motion overlays

1. Run `.\yt.ps1 takes <slug>`. With no review/transcript.json it transcribes Vietnamese speech between pauses. To refresh a talking project transcript, use `.\yt.ps1 highlights <slug> -Mode speech` first. Review `review/takes.md` and edit boolean `keep` flags in `review/takes.json`. Regenerating takes replaces these suggestions.
2. Run `.\yt.ps1 takes <slug> -Apply` to rebuild clips with 0.12s padding and a snapshot under `build/snapshots`. Review existing headline, VO and effect timings after changing cuts.
3. Set `style` to `talking` for full-frame vertical footage. Optional `overlays` use timeline frames with inclusive `from` and exclusive `to`. Choose `lowerThird` (title/subtitle), `statCard` (label/value/note, x/y), `callout` (text, box [x,y,w,h], target [x,y]) or `kinetic` (lines, highlightWord, y).
4. Run `.\yt.ps1 validate <slug>` and `.\yt.ps1 storyboard <slug>`. Review the in/mid/out source strip, caption and overlay details and UI risk guides under `review/`. The guide approximates framing; inspect final rendered frames for pixel-level placement. Run the captions command before storyboard. Talking clips created by takes carry editable caption text. With source speech alone, word timing is estimated within each clip.
5. Build with `-Remotion`. Editing one overlay invalidates the clips it intersects. Changes to renderer source invalidate the renderer cache globally.

Code lives here (C:, tiny). All media, caches and exports live on **E:\CAPCUT export** to save C: space.

## Folder layout

```
E:\CAPCUT export\
  input\        <- drop your raw videos here
  output\       <- finished results, one folder per video:
     <project>\<project>.mp4          final video (YouTube Shorts 1080x1920)
     <project>\<project> - cover.jpg  cover / thumbnail
     <project>\youtube.txt            title, description, tags
  projects\     working files per video (edit.json, audio, timeline, review frames)
  tools\        python env (TTS + image tools) and voice model cache
  CapCut Drafts (untouched)

C:\...\t\  (this folder)
  yt.ps1                    the one command you run
  studio.config.json        paths to E:, FilmCraft, PhotoCraft, python
  pipeline\                 build scripts
  templates\edit.template.json   example edit (Kalista ARAM pentakill)
  bin\filmcraft.cmd, bin\photocraft.cmd   raw CLI shortcuts
```

## Workflow

1. Copy the video into `E:\CAPCUT export\input\`.
2. Ask the agent: *"process the new video in input"* - or do it yourself:

```powershell
.\yt.ps1 new my-clip.mp4 -Name kaisa-penta     # create project
.\yt.ps1 review kaisa-penta                     # contact sheet to find the moments
#   edit E:\CAPCUT export\projects\kaisa-penta\edit.json  (cuts, headlines, sfx, voice-over, cover text)
.\yt.ps1 build kaisa-penta                      # sound -> timeline -> cover -> export
.\yt.ps1 review kaisa-penta -Final -At 1,12,30  # check frames of the result
```

3. Upload from `E:\CAPCUT export\output\kaisa-penta\`.
4. After uploading: `.\yt.ps1 clean kaisa-penta -Source` deletes the working files and the input video (output is kept; delete it yourself when you no longer need it).

`.\yt.ps1 status` shows everything at a glance. `.\yt.ps1 help` lists all commands.

## edit.json in short

Times are **frames** (30 fps): `clips[].src` = frame in the source video, everything else = frame on the final timeline.

| Section | What it controls |
|---|---|
| `clips` | which parts of the source to use (`start`, `src`, `length`), horizontal framing `x`, `gainDb`, keyframes (`scale`, `position`, `anchor`, `volume`) |
| `layout` | crop/scale of gameplay (`game`) and facecam (`cam`, set `enabled: false` if no cam) |
| `headlines` | big text on top: `from`, `to`, `text`, `size`, `color` (`text`/`accent`/`highlight`/hex), `pop` (`soft`/`big`) |
| `counter` | kill counter steps `[from, to, count]` |
| `sfx` | `hit`, `rewind`, `bonk`, `chime`, `finisher` at a frame |
| `voiceover` | Vietnamese TTS lines (VieNeu, voice "Minh Quân"); only re-generated when the text changes |
| `cover` | `frameSeconds` + `plateCrop` (source pixels) for the gameplay plate, optional `art` image in the project folder, `kicker`/`line1`/`line2` |
| `youtube` | title / description / tags written to `youtube.txt` |

## Notes

- The python env in `tools\python` was created by uv and uses the Codex app's Python runtime. If a Codex update breaks it, recreate it with `uv venv` + `uv pip install numpy scipy pillow vieneu`.
- The old Kalista project was moved to the **Recycle Bin** - empty it to reclaim the space for good.
