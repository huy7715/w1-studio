# YouTube Shorts studio - FilmCraft + PhotoCraft pipeline
# Usage: .\yt.ps1 <command> [project] [options]    (run .\yt.ps1 help)
param(
  [Parameter(Position = 0)][string]$Command = 'help',
  [Parameter(Position = 1)][string]$Target,
  [string]$Name,
  [string]$At,
  [double]$Every = 0,
  [double]$From = -1,
  [double]$To = -1,
  [switch]$Apply,
  [switch]$Final,
  [switch]$Revoice,
  [switch]$Source,
  [switch]$Output,
  [switch]$All,
  [switch]$Remotion,
  [string]$Section,
  [string]$Cookies,
  [string]$Mode = 'game'
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$conf = Get-Content (Join-Path $here 'studio.config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$root = $conf.root
$dirs = @{ input = "$root\input"; output = "$root\output"; projects = "$root\projects" }
foreach ($d in $dirs.Values) { New-Item -ItemType Directory -Force -Path $d | Out-Null }

function Run-Node([string]$script) {
  & node.exe (Join-Path $here "pipeline\$script") @args
  if ($LASTEXITCODE -ne 0) { throw "$script failed (exit $LASTEXITCODE)" }
}
function Run-Py([string]$script) {
  $env:HF_HOME = $conf.hfCache; $env:PYTHONIOENCODING = 'utf-8'
  & $conf.python (Join-Path $here "pipeline\$script") @args
  if ($LASTEXITCODE -ne 0) { throw "$script failed (exit $LASTEXITCODE)" }
}
function Need-Target {
  if (-not $Target) { throw "Project name required. See: .\yt.ps1 status" }
  Run-Node 'storage-paths.cjs' 'project' $Target
}
function Size($path) { '{0:N1} MB' -f (((Get-ChildItem $path -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB) }

switch ($Command) {
  'status' {
    Write-Host "INPUT    $($dirs.input)" -ForegroundColor Cyan
    Get-ChildItem $dirs.input -File | ForEach-Object { '  {0}  ({1:N1} MB)' -f $_.Name, ($_.Length / 1MB) }
    Write-Host "PROJECTS $($dirs.projects)" -ForegroundColor Cyan
    Get-ChildItem $dirs.projects -Directory | ForEach-Object {
      $state = if (Test-Path "$($dirs.output)\$($_.Name)\$($_.Name).mp4") { 'exported' } elseif (Test-Path "$($_.FullName)\$($_.Name).fcproj") { 'built' } else { 'draft' }
      '  {0}  [{1}]  {2}' -f $_.Name, $state, (Size $_.FullName)
    }
    Write-Host "OUTPUT   $($dirs.output)" -ForegroundColor Cyan
    Get-ChildItem $dirs.output -Directory | ForEach-Object { '  {0}  {1}' -f $_.Name, (Size $_.FullName) }
  }
  'fetch' {
    if (-not $Target) { throw "Usage: .\yt.ps1 fetch <youtube-url> [-Name output-name] [-Section '*10:00-15:00'] [-Cookies path\cookies.txt]" }
    $ytdlp = Join-Path (Split-Path $conf.python) 'yt-dlp.exe'
    $ffDir = Split-Path $conf.ffmpeg
    Run-Node 'storage-paths.cjs' 'input' $Name
    $outTmpl = if ($Name) { "$($dirs.input)\$Name.%(ext)s" } else { "$($dirs.input)\%(title).60s.%(ext)s" }
    $dlArgs = @(
      '-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best',
      '--merge-output-format', 'mp4',
      '--ffmpeg-location', $ffDir,
      '-o', $outTmpl
    )
    if ($Section) { $dlArgs += @('--download-sections', $Section) }
    if ($Cookies) { $dlArgs += @('--cookies', $Cookies) }
    $dlArgs += @('--', $Target)
    Write-Host "Fetching 1080p60 Full HD into $($dirs.input) ..." -ForegroundColor Cyan
    & $ytdlp @dlArgs
    if ($LASTEXITCODE -ne 0) { throw "yt-dlp failed (exit $LASTEXITCODE)" }
  }
  'new' {
    if (-not $Target) { throw "Usage: .\yt.ps1 new <video file in input> [-Name project-name]" }
    if ($Name) { Run-Node 'new-project.cjs' $Target $Name } else { Run-Node 'new-project.cjs' $Target }
  }
  'review' {
    Need-Target
    $a = @($Target)
    if ($Final) { $a += '--final' }
    if ($At) { $a += @('--at', $At) }
    if ($Every -gt 0) { $a += @('--every', $Every) }
    if ($From -ge 0) { $a += @('--from', $From) }
    if ($To -ge 0) { $a += @('--to', $To) }
    Run-Node 'render.cjs' @a
  }
  'sound' { Need-Target; if ($Revoice) { Run-Py 'sound.py' "$($dirs.projects)\$Target" '--revoice' } else { Run-Py 'sound.py' "$($dirs.projects)\$Target" } }
  'takes' { Need-Target; if ($Apply) { Run-Py 'takes.py' "$($dirs.projects)\$Target" '--apply' } else { Run-Py 'takes.py' "$($dirs.projects)\$Target" } }
  'storyboard' { Need-Target; Run-Node 'storyboard.cjs' $Target }
  'highlights' { Need-Target; Run-Py 'highlights.py' "$($dirs.projects)\$Target" '--mode' $Mode }
  'trim-silence' { Need-Target; Run-Py 'trim_silence.py' "$($dirs.projects)\$Target" }
  'analyze' {
    if (-not $Target) { throw "Usage: .\yt.ps1 analyze <video-file-or-url> [-Name slug]" }
    $analysisRoot = "$root\analysis"
    New-Item -ItemType Directory -Force -Path $analysisRoot | Out-Null
    $ffDir = Split-Path $conf.ffmpeg
    $env:PATH = "$ffDir;$env:PATH"
    $env:HF_HOME = $conf.hfCache
    $env:XDG_CACHE_HOME = "$root\tools\rea-cache"
    $env:PYTHONIOENCODING = 'utf-8'
    $rawSlug = if ($Name) { $Name } elseif ($Target -match '^https?://') { 'ref-' + (Get-Date -Format 'yyyyMMdd-HHmmss') } else { [System.IO.Path]::GetFileNameWithoutExtension($Target) }
    $slugName = ($rawSlug -replace '[^A-Za-z0-9_-]+', '-').Trim('-')
    if (-not $slugName) { throw "Invalid analysis name: $rawSlug" }
    $outDir = "$analysisRoot\$slugName"
    $videoFile = $Target
    if ($Target -match '^https?://') {
      New-Item -ItemType Directory -Force -Path $outDir | Out-Null
      $ytdlp = Join-Path (Split-Path $conf.python) 'yt-dlp.exe'
      $videoFile = "$outDir\ref.mp4"
      Write-Host "Downloading reference video -> $videoFile ..." -ForegroundColor Cyan
      & $ytdlp -f 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best' --merge-output-format mp4 --ffmpeg-location $ffDir -o $videoFile -- $Target
      if ($LASTEXITCODE -ne 0) { throw "yt-dlp failed (exit $LASTEXITCODE)" }
    } else {
      if (-not (Test-Path $videoFile)) { $videoFile = "$($dirs.input)\$Target" }
      if (-not (Test-Path $videoFile)) { throw "Video not found: $Target" }
    }
    $rea = Join-Path (Split-Path $conf.python) 'rea-video.exe'
    Write-Host "Reverse-engineering shots, pacing & audio -> $outDir ..." -ForegroundColor Cyan
    & $rea --lang en decompose $videoFile -o $outDir --no-vlm
    if ($LASTEXITCODE -ne 0) { throw "rea-video failed (exit $LASTEXITCODE)" }
    Write-Host "Analysis ready:`n  $outDir\report.html`n  $outDir\VIDEO.md" -ForegroundColor Green
  }
  'validate' { Need-Target; Run-Node 'validate.cjs' $Target }
  'ui' { & node.exe (Join-Path $here 'studio\server.cjs') --open; exit $LASTEXITCODE }
  'captions' { Need-Target; Run-Py 'captions.py' "$($dirs.projects)\$Target" }
  'remotion' { Need-Target; Run-Node 'render-remotion.cjs' $Target }
  'timeline' { Need-Target; Run-Node 'build-timeline.cjs' $Target }
  'cover' { Need-Target; Run-Node 'build-cover.cjs' $Target }
  'export' { Need-Target; Run-Node 'export.cjs' $Target }
  'build' {
    Need-Target
    Write-Host '[1/4] Sound + voice-over' -ForegroundColor Cyan
    if ($Revoice) { Run-Py 'sound.py' "$($dirs.projects)\$Target" '--revoice' } else { Run-Py 'sound.py' "$($dirs.projects)\$Target" }
    if ($Remotion) {
      Write-Host '[2/4] Cover' -ForegroundColor Cyan; Run-Node 'build-cover.cjs' $Target
      Write-Host '[3/4] Captions + Remotion Render' -ForegroundColor Cyan; Run-Node 'render-remotion.cjs' $Target
      Write-Host '[4/4] Output ready' -ForegroundColor Cyan
    } else {
      Write-Host '[2/4] Timeline' -ForegroundColor Cyan;  Run-Node 'build-timeline.cjs' $Target
      Write-Host '[3/4] Cover' -ForegroundColor Cyan;     Run-Node 'build-cover.cjs' $Target
      Write-Host '[4/4] Export' -ForegroundColor Cyan;    Run-Node 'export.cjs' $Target
    }
  }
  'clean' {
    Need-Target
    $options = @()
    if ($Source -or $All) { $options += 'source' }
    if ($Output -or $All) { $options += 'output' }
    Run-Node 'storage-paths.cjs' 'clean' $Target @options
  }
  default {
    @'
YouTube Shorts studio  (data lives in E:\CAPCUT export)

  EASIEST: double-click "W1 Studio.cmd" (or run .\yt.ps1 ui) for the point-and-click Studio.

  .\yt.ps1 ui                             open W1 Studio in the browser (http://localhost:4747)
  .\yt.ps1 status                         list input videos, projects, outputs
  .\yt.ps1 fetch <youtube-url> [-Name x]  download 1080p60 into input\  [-Section '*10:00-15:00'] [-Cookies file]
  .\yt.ps1 new <video.mp4> [-Name x]      create a project from a video in input\
  .\yt.ps1 review <project>               contact sheet of the source (to pick moments)
        [-From 30 -To 60 -Every 0.5]      zoom into a range
        [-Final] [-At "5,12.3"]           frames of the edited video (after build)
  .\yt.ps1 highlights <project> [-Mode game|speech]   auto-find highlight moments locally (0 tokens)
  .\yt.ps1 trim-silence <project>         auto-cut silent pauses for podcasts / talking videos (0 tokens)
  .\yt.ps1 analyze <video-or-url> [-Name x]  reverse-engineer a viral reference video -> analysis\<x>\report.html + VIDEO.md
  .\yt.ps1 validate <project>             plain-language check of edit.json (length, overlaps, title...)
  .\yt.ps1 takes <project> [-Apply]       propose Vietnamese takes or apply reviewed JSON
  .\yt.ps1 storyboard <project>           storyboard.jpg preview to approve BEFORE rendering
  .\yt.ps1 build <project> -Remotion      sound -> cover -> incremental Remotion render -> output\  (recommended)
  .\yt.ps1 build <project> [-Revoice]     legacy FilmCraft path: sound -> timeline -> cover -> export
  .\yt.ps1 sound|captions|cover|remotion|timeline|export <project>   run one step
  .\yt.ps1 clean <project> [-Output] [-Source] [-All]  delete working files (+ output / source / all)

Edit decisions live in projects\<project>\edit.json (see templates\edit.template.json).
'@ | Write-Host
  }
}
