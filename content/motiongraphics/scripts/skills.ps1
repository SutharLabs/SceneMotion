<#
.SYNOPSIS
  Read-only index of the workspace skills in .github/skills: what each one is for, where it came from, how it is built,
  and which style cards, engines and workflows load it. Nothing is modified.
.EXAMPLE
  scripts\skills.ps1                         # every skill: group, origin, use (description), loaded by
  scripts\skills.ps1 -Group house-style      # one group: workflow, house-style, channel, engine-hyperframes, engine-remotion, threejs, style-pack, craft
  scripts\skills.ps1 -Name studio-3d-explainer   # one skill in full: front matter, folder tree, style card, loaded by
  scripts\skills.ps1 -Json > skills.json     # machine-readable, for analysis
#>
param(
  [string]$Name,
  [string]$Group,
  [switch]$Json,
  [switch]$Full
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$skillsDir = Join-Path $root '.github\skills'

# Groups and origins. Synced third-party skills are refreshed by scripts\update-vendor.ps1 (the authority for what is synced);
# house skills (workflow, house-style, channel) are ours and edited in place.
# Channel rules skills come from the `rules` of channels/*/channel.json, so no channel is named here.
$channelRules = @(Get-ChildItem (Join-Path $root 'channels') -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike '_*' } | ForEach-Object {
    $f = Join-Path $_.FullName 'channel.json'
    if (Test-Path $f) { ([IO.File]::ReadAllText($f) | ConvertFrom-Json).rules }
  } | Where-Object { $_ } | Select-Object -Unique)
$groups = [ordered]@{
  'workflow'           = @('video-launcher', 'video-thumbnail', 'remote-render', 'video-reference', 'asset-sourcing', 'footage-editor', '3d-asset-production', 'production-handoff', 'cinematic-assembly-short')
  'house-style'        = @('explainer-kit', 'toon-dialogue', 'studio-3d-explainer', 'earth-3d-explainer', '3d-cartoon-whatif', '3d-toy', 'papercut-explainer', 'canvas-story-kit', 'documentary-story')
  'channel'            = $channelRules
  'engine-hyperframes' = @('hyperframes', 'hyperframes-cli', 'hyperframes-registry', 'media-use', 'remotion-to-hyperframes', 'slideshow', 'figma')
  'style-pack'         = @('stickman-video', 'pixelfx', 'video-shotcraft', 'motionmaxxing', '3d-toy-character', 'system-diagram-animation', 'hand-drawn-cartoon', 'kinetic-typography', 'data-story-charts', 'vox-explainer', 'camera-3d-captions')
  'craft'              = @('animation-principles', 'shot-composition', 'color-motion', 'motion-art-direction', 'shader-glsl', 'humanizer', 'grounds')
}
$origins = [ordered]@{
  'video-launcher' = 'house'; 'video-thumbnail' = 'house'; 'remote-render' = 'house'; 'video-reference' = 'house'; 'asset-sourcing' = 'house'; 'footage-editor' = 'house'; '3d-asset-production' = 'house'; 'production-handoff' = 'house'; 'cinematic-assembly-short' = 'house'; 'grounds' = 'house'
  'hyperframes' = 'heygen-com/hyperframes (Apache-2.0)'; 'hyperframes-cli' = 'heygen-com/hyperframes (Apache-2.0)'; 'hyperframes-registry' = 'heygen-com/hyperframes (Apache-2.0)'
  'media-use' = 'heygen-com/hyperframes (Apache-2.0)'; 'remotion-to-hyperframes' = 'heygen-com/hyperframes (Apache-2.0)'; 'slideshow' = 'heygen-com/hyperframes (Apache-2.0)'; 'figma' = 'heygen-com/hyperframes (Apache-2.0)'
  'remotion-motion-graphics' = 'haidrrrry (MIT, installed once)'
  'stickman-video' = 'nispa/stickman-video'; 'pixelfx' = 'patch-gg/pixelfx'; 'video-shotcraft' = 'Vincentwei1021/video-shotcraft (Apache-2.0)'
  'motionmaxxing' = 'Tejashmakwana/motionmaxxing (Apache-2.0)'
  '3d-toy-character' = 'PHANTOMTONYT/motion-design-skills (MIT)'; 'system-diagram-animation' = 'PHANTOMTONYT/motion-design-skills (MIT)'; 'hand-drawn-cartoon' = 'PHANTOMTONYT/motion-design-skills (MIT)'
  'kinetic-typography' = 'PHANTOMTONYT/motion-design-skills (MIT)'; 'data-story-charts' = 'PHANTOMTONYT/motion-design-skills (MIT)'
  'vox-explainer' = 'heygen-com/hyperframes-community-skills (Apache-2.0)'; 'camera-3d-captions' = 'heygen-com/hyperframes-community-skills (Apache-2.0)'
  'animation-principles' = 'iart-ai/motion-design-skills (MIT)'; 'shot-composition' = 'iart-ai/motion-design-skills (MIT)'; 'color-motion' = 'iart-ai/motion-design-skills (MIT)'
  'motion-art-direction' = 'iart-ai/motion-design-skills (MIT)'; 'shader-glsl' = 'iart-ai/webgl-animation-skills (MIT)'
  'humanizer' = 'blader/humanizer (MIT)'
}
function GroupOf([string]$n) {
  foreach ($g in $groups.Keys) { if ($groups[$g] -contains $n) { return $g } }
  if ($n -like 'remotion-*') { return 'engine-remotion' }
  if ($n -like 'threejs-*') { return 'threejs' }
  return 'other'
}
function OriginOf([string]$n, [string]$g) {
  if ($origins.Contains($n)) { return $origins[$n] }
  if ($g -in 'house-style', 'channel') { return 'house' }
  if ($g -eq 'engine-remotion') { return 'remotion-dev/skills' }
  if ($g -eq 'threejs') { return 'CloudAI-X/threejs-skills (MIT, installed once)' }
  return 'unknown'
}
function FrontMatter([string]$file) {
  $fm = @{}; $lines = Get-Content $file -Encoding UTF8
  if ($lines.Count -lt 2 -or $lines[0].Trim() -ne '---') { return $fm }
  $key = $null
  for ($i = 1; $i -lt $lines.Count; $i++) {
    $l = $lines[$i]
    if ($l.Trim() -eq '---') { break }
    if ($l -match '^([A-Za-z0-9_-]+):\s*(.*)$') {
      $key = $Matches[1]; $v = $Matches[2].Trim()
      $fm[$key] = if ($v -in '>', '|', '>-', '|-') { '' } else { $v.Trim('"', "'") }
    } elseif ($key -and $l -match '^\s+\S') {
      $fm[$key] = ($fm[$key] + ' ' + $l.Trim()).Trim()
    }
  }
  return $fm
}

# Who loads each skill: style cards (`skills:` / `alt-skills:`), engines and workflows.
$usedBy = @{}
function AddUse([string]$skill, [string]$by) { if (-not $usedBy.ContainsKey($skill)) { $usedBy[$skill] = New-Object System.Collections.Generic.List[string] }; $usedBy[$skill].Add($by) }
$cards = @(Get-ChildItem (Join-Path $root 'styles') -Filter *.md | Where-Object { $_.Name -ne 'README.md' }) + @(Get-ChildItem $skillsDir -Directory | ForEach-Object { Get-Item (Join-Path $_.FullName 'style.md') -ErrorAction SilentlyContinue })
foreach ($c in $cards) {
  $fm = FrontMatter $c.FullName
  if (-not $fm['style']) { continue }
  foreach ($k in 'skills', 'alt-skills') {
    if ($fm[$k]) { foreach ($s in ($fm[$k].Trim('[', ']') -split ',')) { if ($s.Trim()) { AddUse $s.Trim() "style:$($fm['style'])" } } }
  }
}
$engines = (Get-Content (Join-Path $skillsDir 'video-launcher\engines.json') -Raw | ConvertFrom-Json).engines
foreach ($e in $engines.PSObject.Properties) { foreach ($s in @($e.Value.skills)) { if ($s) { AddUse $s "engine:$($e.Name)" } } }
$workflows = (Get-Content (Join-Path $root 'workflows\workflows.json') -Raw | ConvertFrom-Json).workflows
foreach ($w in $workflows.PSObject.Properties) { foreach ($s in @($w.Value.skills)) { if ($s) { AddUse $s "workflow:$($w.Name)" } } }

$rows = foreach ($d in Get-ChildItem $skillsDir -Directory | Sort-Object Name) {
  $sk = Join-Path $d.FullName 'SKILL.md'
  if (-not (Test-Path $sk)) { continue }
  $fm = FrontMatter $sk
  $g = GroupOf $d.Name
  [pscustomobject]@{
    name        = $d.Name
    group       = $g
    origin      = OriginOf $d.Name $g
    styleCard   = if (Test-Path (Join-Path $d.FullName 'style.md')) { ".github/skills/$($d.Name)/style.md" } else { '' }
    folders     = (Get-ChildItem $d.FullName -Directory | ForEach-Object Name) -join ', '
    usedBy      = if ($usedBy.ContainsKey($d.Name)) { ($usedBy[$d.Name] | Sort-Object -Unique) -join ', ' } else { '' }
    description = $fm['description']
  }
}
if ($Group) { $rows = @($rows | Where-Object group -eq $Group) }

if ($Name) {
  $r = $rows | Where-Object name -eq $Name
  if (-not $r) { throw "No skill '$Name' in .github/skills (scripts\skills.ps1 lists them)" }
  if ($Json) { $r | ConvertTo-Json -Depth 4; return }
  $dir = Join-Path $skillsDir $Name
  "$($r.name)  [$($r.group)]  origin: $($r.origin)"
  "  use        $($r.description)"
  "  entry      .github/skills/$Name/SKILL.md"
  if ($r.styleCard) { "  style card $($r.styleCard)   (resolve: scripts\style.ps1 $((FrontMatter (Join-Path $dir 'style.md'))['style']))" }
  "  loaded by  $(if ($r.usedBy) { $r.usedBy } else { 'loaded on demand from its description' })"
  "  structure"
  foreach ($f in Get-ChildItem $dir -Force | Sort-Object { -not $_.PSIsContainer }, Name) {
    if ($f.PSIsContainer) {
      $files = @(Get-ChildItem $f.FullName -Recurse -File -Force)
      $kb = [math]::Round((($files | Measure-Object Length -Sum).Sum) / 1KB)
      $top = (Get-ChildItem $f.FullName -Force | Select-Object -First 8 | ForEach-Object Name) -join ', '
      "    $($f.Name)/  ($($files.Count) files, $kb KB): $top$(if ((Get-ChildItem $f.FullName -Force).Count -gt 8) { ', ...' })"
    } else { "    $($f.Name)" }
  }
  return
}
if ($Json) { $rows | ConvertTo-Json -Depth 4; return }
$width = if ($Full) { 100000 } else { 110 }
foreach ($g in ($rows | Group-Object group | Sort-Object { @('workflow', 'house-style', 'channel', 'engine-hyperframes', 'engine-remotion', 'threejs', 'style-pack', 'craft', 'other').IndexOf($_.Name) })) {
  "== $($g.Name) ($($g.Count))"
  foreach ($r in $g.Group) {
    $desc = if ($r.description.Length -gt $width) { $r.description.Substring(0, $width - 3) + '...' } else { $r.description }
    "  {0,-26} {1}" -f $r.name, $desc
    "  {0,-26} origin: {1}{2}{3}" -f '', $r.origin, $(if ($r.styleCard) { ' | style card' } else { '' }), $(if ($r.usedBy) { " | loaded by: $($r.usedBy)" } else { '' })
  }
}
"$(@($rows).Count) skills. Details: scripts\skills.ps1 -Name <skill>. Styles: scripts\style.ps1."
