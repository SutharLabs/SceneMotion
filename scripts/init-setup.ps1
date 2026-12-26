<#
.SYNOPSIS
  One-command Scene Motion local setup initializer.

.DESCRIPTION
  Creates the user-local Scene Motion directories (packs, channels, projects),
  optionally extracts a MotionGraphics setup zip, auto-detects local runtime
  binaries (Node 22+, Python, FFmpeg, FFprobe, browser), writes a schema-valid
  version 1 scene-motion.config.json, and optionally seeds a channel profile
  from the workspace's brand/default.json into the user channel store.

  Personal profiles, logos and media stay outside this plugin repository.
#>
[CmdletBinding()]
param(
  [string]$Workspace = '',
  [string]$Zip = '',
  [string]$ProjectsRoot = (Join-Path $HOME 'SceneMotionProjects'),
  [string]$PacksRoot = (Join-Path $HOME '.scene-motion\packs'),
  [string]$ChannelsRoot = (Join-Path $HOME '.scene-motion\channels'),
  [string]$ConfigPath = (Join-Path $HOME '.scene-motion\scene-motion.config.json'),
  [switch]$RunWorkspaceSetup,
  [switch]$SeedChannelFromBrand,
  [string]$ChannelId = '',
  [string]$ChannelName = '',
  [switch]$IncludePrivate,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

function Resolve-FullPath([string]$p) {
  return [System.IO.Path]::GetFullPath($p)
}

function Test-Overlaps([string]$a, [string]$b) {
  $pa = (Resolve-FullPath $a).TrimEnd('\', '/') + '\'
  $pb = (Resolve-FullPath $b).TrimEnd('\', '/') + '\'
  return $pa.StartsWith($pb, [StringComparison]::OrdinalIgnoreCase) -or $pb.StartsWith($pa, [StringComparison]::OrdinalIgnoreCase)
}

function Write-JsonNoBom([string]$path, $obj) {
  $dir = Split-Path $path -Parent
  if ($dir -and -not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  $json = $obj | ConvertTo-Json -Depth 10
  [System.IO.File]::WriteAllText($path, $json + "`n", (New-Object System.Text.UTF8Encoding $false))
}

function Find-Executable([string]$name, [string[]]$candidates = @()) {
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) {
      return (Resolve-FullPath $c)
    }
  }
  $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd -and $cmd.Source) {
    return (Resolve-FullPath $cmd.Source)
  }
  return $null
}

function ConvertTo-KebabId([string]$text) {
  $id = ($text.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
  if ($id.Length -gt 64) { $id = $id.Substring(0, 64).Trim('-') }
  if (-not $id) { return 'default-channel' }
  return $id
}

# 1. Check Node 22+
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Warning 'Node.js was not found on PATH. Scene Motion requires Node 22 or later.'
} else {
  $nodeVer = (& node -v).Trim()
  $major = 0
  if ($nodeVer -match '^v(\d+)\.') { $major = [int]$Matches[1] }
  if ($major -lt 22) {
    Write-Warning "Detected Node $nodeVer. Scene Motion requires Node 22 or later."
  } else {
    Write-Output "[ok] Node $nodeVer ($($nodeCmd.Source))"
  }
}

# 2. Extract workspace zip if requested
if ($Zip) {
  $zipFull = Resolve-FullPath $Zip
  if (-not (Test-Path -LiteralPath $zipFull -PathType Leaf)) {
    throw "Zip file not found: $zipFull"
  }
  if (-not $Workspace) {
    $Workspace = Join-Path $HOME 'MotionGraphics'
  }
  $wsFull = Resolve-FullPath $Workspace
  $parentDir = Split-Path $wsFull -Parent
  if (-not (Test-Path $parentDir)) {
    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
  }
  if ((Test-Path -LiteralPath $wsFull) -and -not $Force) {
    Write-Output "[skip] Workspace already exists at $wsFull (pass -Force to overwrite)."
  } else {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    Write-Output "[..] Extracting $zipFull ..."
    # Detect whether zip wraps everything inside a single top-level folder (e.g. MotionGraphics/)
    $archive = [System.IO.Compression.ZipFile]::OpenRead($zipFull)
    $topNames = @($archive.Entries | ForEach-Object { ($_.FullName -split '[\\/]')[0] } | Where-Object { $_ } | Select-Object -Unique)
    $archive.Dispose()

    $extractTarget = if ($topNames.Count -eq 1 -and $topNames[0] -eq (Split-Path $wsFull -Leaf)) {
      $parentDir
    } else {
      $wsFull
    }
    Expand-Archive -LiteralPath $zipFull -DestinationPath $extractTarget -Force
    Write-Output "[ok] Extracted workspace to $wsFull"
  }
}

# 3. Validate workspace & non-overlapping roots
$ProjectsRoot = Resolve-FullPath $ProjectsRoot
$PacksRoot = Resolve-FullPath $PacksRoot
$ChannelsRoot = Resolve-FullPath $ChannelsRoot
$ConfigPath = Resolve-FullPath $ConfigPath

$resolvedWorkspace = $null
if ($Workspace) {
  $resolvedWorkspace = Resolve-FullPath $Workspace
  if (-not (Test-Path -LiteralPath $resolvedWorkspace -PathType Container)) {
    throw "Workspace directory not found: $resolvedWorkspace"
  }
  foreach ($pair in @(
    @{ Name = 'ProjectsRoot'; Path = $ProjectsRoot },
    @{ Name = 'PacksRoot'; Path = $PacksRoot },
    @{ Name = 'ChannelsRoot'; Path = $ChannelsRoot }
  )) {
    if (Test-Overlaps $pair.Path $resolvedWorkspace) {
      throw "$($pair.Name) ($($pair.Path)) must not overlap sourceWorkspace ($resolvedWorkspace)."
    }
  }
}

if (Test-Overlaps $PacksRoot $ProjectsRoot) {
  throw "PacksRoot ($PacksRoot) must not overlap ProjectsRoot ($ProjectsRoot)."
}

# 4. Create directories
foreach ($dir in @($ProjectsRoot, $PacksRoot, $ChannelsRoot, (Split-Path $ConfigPath -Parent))) {
  if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Write-Output "[ok] Created $dir"
  } else {
    Write-Output "[ok] Ready   $dir"
  }
}

# 5. Optionally run workspace setup/setup.ps1
if ($RunWorkspaceSetup) {
  if (-not $resolvedWorkspace) {
    throw '-RunWorkspaceSetup requires -Workspace or -Zip.'
  }
  $wsSetup = Join-Path $resolvedWorkspace 'setup\setup.ps1'
  if (-not (Test-Path -LiteralPath $wsSetup -PathType Leaf)) {
    Write-Warning "Workspace setup script not found: $wsSetup"
  } else {
    Write-Output "[..] Running $wsSetup ..."
    Push-Location $resolvedWorkspace
    try {
      & powershell -ExecutionPolicy Bypass -File $wsSetup
    } finally {
      Pop-Location
    }
  }
}

# 6. Auto-detect runtime executables
$pythonCandidates = @()
if ($resolvedWorkspace) {
  $pythonCandidates += (Join-Path $resolvedWorkspace 'audio\.venv\Scripts\python.exe')
}
$pythonPath = Find-Executable 'python' $pythonCandidates
$ffmpegPath = Find-Executable 'ffmpeg'
$ffprobePath = Find-Executable 'ffprobe'
$browserPath = Find-Executable 'chrome' @(
  'C:\Program Files\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
  'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
)

$runtime = [ordered]@{}
if ($pythonPath)  { $runtime.python  = $pythonPath;  Write-Output "[ok] python:  $pythonPath" }  else { Write-Warning 'python not found on PATH.' }
if ($ffmpegPath)  { $runtime.ffmpeg  = $ffmpegPath;  Write-Output "[ok] ffmpeg:  $ffmpegPath" }  else { Write-Warning 'ffmpeg not found on PATH.' }
if ($ffprobePath) { $runtime.ffprobe = $ffprobePath; Write-Output "[ok] ffprobe: $ffprobePath" } else { Write-Warning 'ffprobe not found on PATH.' }
if ($browserPath) { $runtime.browser = $browserPath; Write-Output "[ok] browser: $browserPath" } else { Write-Warning 'Chrome/Edge not found.' }

# 7. Write version 1 scene-motion.config.json (strict schema)
$config = [ordered]@{
  version      = 1
  projectsRoot = $ProjectsRoot
  packsRoot    = $PacksRoot
  channelsRoot = $ChannelsRoot
}
if ($resolvedWorkspace) {
  $config.sourceWorkspace = $resolvedWorkspace
}
if ($IncludePrivate) {
  $config.includePrivate = $true
}
if ($runtime.Count -gt 0) {
  $config.runtime = $runtime
}

if ((Test-Path -LiteralPath $ConfigPath) -and -not $Force) {
  Write-Output "[skip] Config already exists at $ConfigPath (pass -Force to overwrite)."
} else {
  Write-JsonNoBom $ConfigPath $config
  Write-Output "[ok] Wrote config: $ConfigPath"
}

# 8. Optionally seed a user-store channel profile from brand/default.json
if ($SeedChannelFromBrand -and $resolvedWorkspace) {
  $brandFile = Join-Path $resolvedWorkspace 'brand\default.json'
  if (-not (Test-Path -LiteralPath $brandFile -PathType Leaf)) {
    Write-Warning "Cannot seed channel: $brandFile not found."
  } else {
    $brand = Get-Content -LiteralPath $brandFile -Raw | ConvertFrom-Json
    $rawName = if ($ChannelName) { $ChannelName } elseif ($brand.channel -and $brand.channel.name) { [string]$brand.channel.name } else { 'Default Channel' }
    $cid = if ($ChannelId) { ConvertTo-KebabId $ChannelId } else { ConvertTo-KebabId $rawName }
    $chFile = Join-Path $ChannelsRoot "$cid\channel.json"
    if ((Test-Path -LiteralPath $chFile) -and -not $Force) {
      Write-Output "[skip] Channel profile already exists at $chFile (pass -Force to overwrite)."
    } else {
      $fps = if ($brand.fps) { [int]$brand.fps } else { 30 }
      $longSize = if ($brand.formats -and $brand.formats.landscape) { @($brand.formats.landscape) } else { @(1920, 1080) }
      $shortSize = if ($brand.formats -and $brand.formats.vertical) { @($brand.formats.vertical) } else { @(1080, 1920) }
      $voiceName = if ($brand.voice -and $brand.voice.default) { [string]$brand.voice.default } else { 'af_heart' }
      $identity = [ordered]@{ name = $rawName }
      if ($brand.channel) {
        if ($brand.channel.logo)     { $identity.logo     = (Resolve-FullPath (Join-Path $resolvedWorkspace $brand.channel.logo)) }
        if ($brand.channel.logoMark) { $identity.logoMark = (Resolve-FullPath (Join-Path $resolvedWorkspace $brand.channel.logoMark)) }
      }
      $profile = [ordered]@{
        schemaVersion = 1
        id            = $cid
        name          = $rawName
        style         = 'tile-explainer'
        defaultFormat = 'short'
        identity      = $identity
        voice         = [ordered]@{
          name  = $voiceName
          lang  = 'a'
          speed = 1.05
          pause = 0.6
        }
        formats       = [ordered]@{
          long  = [ordered]@{ design = $longSize;  export = $longSize;  fps = $fps }
          short = [ordered]@{ design = $shortSize; export = $shortSize; fps = $fps }
        }
        upload        = [ordered]@{}
        private       = $true
      }
      Write-JsonNoBom $chFile $profile
      Write-Output "[ok] Seeded channel profile: $chFile"
    }
  }
}

# 9. Summary
Write-Output ''
Write-Output 'Scene Motion setup ready. Add this to your MCP server env:'
Write-Output "  SCENE_MOTION_CONFIG=$ConfigPath"
Write-Output ''
if ($resolvedWorkspace) {
  Write-Output 'Workspace status:'
  foreach ($rel in @('brand\default.json', '.github\skills\video-launcher\engines.json', 'workflows\workflows.json', '.github\skills\humanizer\SKILL.md')) {
    $exists = Test-Path -LiteralPath (Join-Path $resolvedWorkspace $rel)
    $tag = if ($exists) { '[ok]' } else { '[optional/missing]' }
    Write-Output "  $tag $rel"
  }
}
