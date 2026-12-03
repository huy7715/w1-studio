---
name: craft-cli
description: >-
  Connect to and operate FilmCraft (video editing) and PhotoCraft (image/thumbnail
  editing) via their CLIs for YouTube video production, rendering, and image compositing.
  Use whenever asked to edit videos, render frames, export MP4s, edit thumbnails/covers,
  or inspect .fcproj / .pcraft / .psd files.
---

# FilmCraft & PhotoCraft CLI Guide

Both tools are installed locally and can be driven headlessly via CLI (or connected to a running GUI via `--bridge 127.0.0.1:PORT`).

## Binary Paths & Wrappers
- **FilmCraft CLI** (`0.21.0`): `F:\Craft_github\FilmCraft\filmcraft-cli.exe` (wrapper: `bin\filmcraft.cmd`)
- **PhotoCraft CLI** (`0.23.1`): `F:\Craft_github\PhotoCraft\photocraft-cli.exe` (wrapper: `bin\photocraft.cmd`)

## Storage Convention
Always store working files, caches, and exported outputs on `E:` to save `C:` space
(paths in `studio.config.json`):
- Inputs: `E:\CAPCUT export\input`
- Per-video working files: `E:\CAPCUT export\projects\<name>`
- Final exports: `E:\CAPCUT export\output\<name>`

For the end-to-end YouTube Shorts workflow use the `shorts-studio` skill (`yt.ps1`);
use the raw CLIs below for anything the pipeline doesn't cover.

---

## FilmCraft CLI (`filmcraft-cli.exe`)
Used for timeline assembly, cuts, keyframes, text/shapes, audio mixing, frame rendering, and MP4 export.

- **Discover commands**:
  - `filmcraft-cli.exe commands [filter] [--json]`
  - `filmcraft-cli.exe describe <command-id>`
- **Inspect media & projects**:
  - `filmcraft-cli.exe probe "<video_or_audio_path>"`
  - `filmcraft-cli.exe --project "<file.fcproj>" inspect [project|sequence]`
- **Run batch edits**:
  - `filmcraft-cli.exe --compact [--project "<in.fcproj>"] --save-as "<out.fcproj>" run "<script.jsonl>"`
  - Each line in `<script.jsonl>` is `{"id": "...", "params": {...}}`.
  - Time units: `254016000000` ticks/sec (at 30fps, 1 frame = `8467200000` ticks), or pass `frame` / `seconds`.
- **Render & Export**:
  - Single frame preview: `filmcraft-cli.exe --project "<file.fcproj>" render --seconds <S> --out "<frame.png>"`
  - Full video export: `filmcraft-cli.exe --project "<file.fcproj>" export "<out.mp4>"` (use `export --list-presets` to see presets)
- **Live GUI bridge / MCP**:
  - `--bridge 127.0.0.1:<PORT>` (when launched with `filmcraft.exe --control <PORT>`)
  - `filmcraft-cli.exe mcp` (stdio MCP server)

---

## PhotoCraft CLI (`photocraft-cli.exe`)
Used for YouTube thumbnails/covers, layered compositing, typography, gradients, layer styles, and format conversion (`.pcraft`, `.psd`, `.png`, `.jpg`, `.webp`, `.exr`).

- **Discover commands**:
  - `photocraft-cli.exe commands`
- **Inspect document**:
  - `photocraft-cli.exe info "<file.pcraft|file.psd>"`
- **Run edits**:
  - New document: `photocraft-cli.exe run --new '{"width":1080,"height":1920,"mode":"rgb","depth":8}' --cmd <id> --params '<json>' --out "<out.pcraft>"`
  - Existing document: `photocraft-cli.exe run "<in.pcraft>" --cmd <id> --params '<json>' --out "<out.jpg>"`
- **Convert / Batch**:
  - `photocraft-cli.exe convert "<in.pcraft>" "<out.jpg>"`
  - `photocraft-cli.exe batch ...` / `photocraft-cli.exe droplet ...`
- **Live GUI bridge / MCP**:
  - `photocraft-cli.exe mcp` (stdio MCP server, headless or `--control <port>`)
