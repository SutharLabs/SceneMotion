#Requires -Version 5.1
<#
.SYNOPSIS
Mirror the shareable MotionGraphics library into content/motiongraphics and record a snapshot manifest.
.DESCRIPTION
Copies every shared skill, style card, workflow, brand token, engine starter, audio script, setup file
and research note that MotionGraphics uses. Leaves out work in progress, private material and anything
that must not be versioned:
- projects, vendor mirrors, working and maintenance artifacts, scratch/temp folders,
  third-party YouTube extractions (docs/references),
  personal voice recordings, held kit archives, logs and every dependency or render cache;
- every channel-owned path, derived from channels/*/channel.json: the profile folder, its rules skill,
  and any file or folder whose path names a channel id (scaffolds, checks, Codex skill links);
- per-user config (*.local.json, e.g. remote-render nodes and logins) and planning notes (plugin/).

A privacy gate then scans every copied text file and path for channel ids and names, project folder
names, render-node names and hosts, this machine's user name, user-profile paths, private IP and MAC
addresses. Any hit stops the sync before staging. Generic upstream hits are listed in
scripts/privacy-allow.json (path glob + regex + reason); never allowlist real private data.

The mirror is exact: files deleted in MotionGraphics are deleted here. Skills carry their own
.gitignore files, so the snapshot is staged with `git add -f` to keep the copy complete.
#>
[CmdletBinding()]
param(
    [string]$Source,
    [switch]$NoStage,
    [string]$AllowFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Source) { $Source = Join-Path (Split-Path -Parent $repoRoot) 'MotionGraphics' }
if (-not $AllowFile) { $AllowFile = Join-Path $PSScriptRoot 'privacy-allow.json' }
$Source = [IO.Path]::GetFullPath($Source).TrimEnd('\')
foreach ($required in 'styles', 'workflows', 'channels', '.github\skills', 'scripts\skills.ps1') {
    if (-not (Test-Path -LiteralPath (Join-Path $Source $required))) {
        throw "'$Source' is not a MotionGraphics workspace (missing $required). Pass -Source <path>."
    }
}

function Get-RelativePath([string]$From, [string]$To) {
    $fromUri = New-Object Uri (([IO.Path]::GetFullPath($From).TrimEnd('\')) + '\')
    $toUri = New-Object Uri (([IO.Path]::GetFullPath($To).TrimEnd('\')) + '\')
    $rel = [Uri]::UnescapeDataString($fromUri.MakeRelativeUri($toUri).ToString()).TrimEnd('/')
    if (-not $rel) { '.' } else { $rel }
}

function Assert-RegularPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing to sync through a reparse point.' }
        $item = if ($item -is [IO.DirectoryInfo]) { $item.Parent } else { $item.Directory }
    }
}

$content = Join-Path $repoRoot 'content'
$target = [IO.Path]::GetFullPath((Join-Path $content 'motiongraphics'))
if ($target -eq $Source -or $target.StartsWith($Source + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $Source.StartsWith($target + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Source and snapshot must be separate directories.'
}
Assert-RegularPath $Source
Assert-RegularPath $content
[void][IO.Directory]::CreateDirectory($target)
Assert-RegularPath $target

function Remove-SnapshotEntry([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if (-not $full.StartsWith($target + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Refusing to remove a path outside the snapshot.' }
    if (Test-Path -LiteralPath $full) {
        Assert-RegularPath $full
        Remove-Item -LiteralPath $full -Recurse -Force
    }
}

# ---- private material derived from the source workspace (never written into the manifest) ----
$channelIds = New-Object System.Collections.Generic.List[string]
$privateTerms = New-Object System.Collections.Generic.List[string]
function Add-Term([string]$t) { if ($t -and $t.Trim().Length -ge 4 -and -not $privateTerms.Contains($t.Trim())) { $privateTerms.Add($t.Trim()) } }
function Add-ChannelId([string]$id) {
    if ($id -notmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$' -or $id.Length -gt 64) { throw 'Invalid channel folder, id or rules skill name.' }
    $channelIds.Add($id)
    Add-Term $id
}
foreach ($dir in Get-ChildItem -LiteralPath (Join-Path $Source 'channels') -Directory) {
    if ($dir.Name -eq '_template') { continue }
    Add-ChannelId $dir.Name
    $file = Join-Path $dir.FullName 'channel.json'
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $p = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($key in 'id', 'rules') { if ($p.PSObject.Properties[$key] -and $p.$key) { Add-ChannelId ([string]$p.$key) } }
    foreach ($name in @($p.name, $(if ($p.PSObject.Properties['identity'] -and $p.identity -and $p.identity.PSObject.Properties['name']) { $p.identity.name }))) {
        if ($name) { Add-Term ([string]$name); Add-Term (([string]$name) -replace '\s', '') }
    }
    # handles and channel URLs anywhere in the profile
    foreach ($m in [regex]::Matches((Get-Content -LiteralPath $file -Raw -Encoding UTF8), '"(@[A-Za-z0-9._-]{3,}|https?://(www\.)?youtube\.com/[^"]+)"')) { Add-Term $m.Groups[1].Value }
}
$channelIds = @($channelIds | Sort-Object -Unique)
# project folder names: projects/<name> and projects/<channel>/<name>
foreach ($d in Get-ChildItem -LiteralPath (Join-Path $Source 'projects') -Directory -ErrorAction SilentlyContinue) {
    $isProject = (Test-Path -LiteralPath (Join-Path $d.FullName 'package.json')) -or (Test-Path -LiteralPath (Join-Path $d.FullName 'tools'))
    if ($isProject -or $channelIds -notcontains $d.Name) { if ($d.Name -match '-') { Add-Term $d.Name } }
    if (-not $isProject) { Get-ChildItem -LiteralPath $d.FullName -Directory | Where-Object Name -Match '-' | ForEach-Object { Add-Term $_.Name } }
}
# render nodes from the private remote-render config
foreach ($local in Get-ChildItem -LiteralPath $Source -Recurse -File -Filter '*.local.json' -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '\\(node_modules|projects|vendor|\.venv)\\' }) {
    $cfg = Get-Content -LiteralPath $local.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($cfg.PSObject.Properties['nodes']) { foreach ($n in @($cfg.nodes)) { Add-Term ([string]$n.name); Add-Term ([string]$n.host) } }
}
foreach ($v in $env:USERNAME, $env:COMPUTERNAME, $env:USERDOMAIN) { if ($v -and $v -notmatch '^(user|admin|administrator|root)$') { Add-Term $v } }
Add-Term $env:USERPROFILE

# Excluded anywhere in the tree (dependency installs and caches).
$excludeDirNames = @('node_modules', '.venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.git', '.hyperframes', '.remotion', '.cache')
# Excluded at a fixed place, relative to the MotionGraphics root.
$excludeDirs = @(
    'projects',            # user films (several GB), private to the user
    'vendor',              # upstream mirrors, restored from setup/vendor.lock.json; never shipped
    'temp', '.scratch',    # throwaway work
    'work',                # local skill checks, evidence and other transient work
    'docs\references',     # third-party YouTube extractions: study only, not redistributable
    'docs\maintenance',    # local recovery reports and remote-node maintenance logs
    'audio\my-voice',      # personal voice recordings (biometric data)
    'audio\voice-samples', # generated voice samples
    'assets\channel',      # installed channel identity copies
    'assets\dental',       # one channel's topic models and equipment studies
    'plugin',              # the owner's planning notes (machine paths, channel plans)
    'engines\remotion\out'
)
# Held kit archives whose licences are unresolved.
$excludeFiles = @('faceless-shorts-skill.zip', 'shadow-puppet-kit.zip')
$excludeFileTypes = @('*.pyc', 'Thumbs.db', '.DS_Store', '*.local.json', '*.log')
# Channel-owned folders: the profile and its rules skill.
$channelDirs = @($channelIds | ForEach-Object { "channels\$_"; ".github\skills\$_"; ".agents\skills\$_" })
# Runtime state that scripts/setup.ps1 creates inside the snapshot (vendor clones at their pins, Python envs,
# Node packages, caches). The sync keeps it, never scans or counts it, and never stages it.
$runtimeDirs = @('vendor')
function Get-SnapshotItems([switch]$FilesOnly) {
    $stack = New-Object System.Collections.Generic.Stack[IO.DirectoryInfo]
    $stack.Push((Get-Item -LiteralPath $target -Force))
    while ($stack.Count) {
        foreach ($item in $stack.Pop().EnumerateFileSystemInfos()) {
            if ($item -is [IO.DirectoryInfo]) {
                $rel = $item.FullName.Substring($target.Length + 1)
                if ($excludeDirNames -contains $item.Name -or $runtimeDirs -contains $rel) { continue }
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) { $stack.Push($item) }
                if (-not $FilesOnly) { $item }
            } else { $item }
        }
    }
}

$xd = @($excludeDirNames) + @(($excludeDirs + $channelDirs) | ForEach-Object { Join-Path $Source $_ }) + @($runtimeDirs | ForEach-Object { Join-Path $target $_ })
$xf = @($excludeFiles | ForEach-Object { Join-Path $Source $_ }) + $excludeFileTypes
$robocopyArgs = @($Source, $target, '/MIR', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/XJ', '/XD') + $xd + @('/XF') + $xf
& robocopy.exe @robocopyArgs | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed (exit $LASTEXITCODE)." }
# robocopy keeps excluded files that already sit in the target; remove channel-owned and excluded leftovers.
foreach ($rel in @($excludeDirs | Where-Object { $runtimeDirs -notcontains $_ }) + $channelDirs + $excludeFiles) {
    Remove-SnapshotEntry (Join-Path $target $rel)
}
# -Include is ignored with -LiteralPath on Windows PowerShell 5.1, so match names explicitly.
@(Get-SnapshotItems -FilesOnly) | Where-Object { $name = $_.Name; @($excludeFileTypes | Where-Object { $name -like $_ }).Count } | Remove-Item -Force
# Anything else whose path names a channel (new-<id>.ps1 scaffolds, <id>-checks, skill-checks/<id>).
$idPattern = if ($channelIds.Count) { '(?i)(' + (($channelIds | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')' } else { '(?!)' }
if ($channelIds.Count) {
    Get-SnapshotItems | Where-Object { $_.FullName.Substring($target.Length) -match $idPattern } |
        Sort-Object { $_.FullName.Length } -Descending | ForEach-Object { Remove-SnapshotEntry $_.FullName }
}
# setup/restore-manifest.json lists project media: keep only shared entries.
$restore = Join-Path $target 'setup\restore-manifest.json'
if (Test-Path -LiteralPath $restore) {
    Assert-RegularPath $restore
    $entries = @((Get-Content -LiteralPath $restore -Raw -Encoding UTF8 | ConvertFrom-Json) | ForEach-Object { $_ })
    $excludedPrefix = '^(' + (($excludeDirs | ForEach-Object { [regex]::Escape($_.Replace('\', '/')) }) -join '|') + ')/'
    $kept = @($entries | Where-Object { $_.path -notmatch $excludedPrefix -and $_.path -notmatch $idPattern -and $_.source.PSObject.Properties['url'] })
    $json = if ($kept.Count) { ConvertTo-Json -InputObject $kept -Depth 6 } else { '[]' }
    [IO.File]::WriteAllText($restore, $json + "`n", (New-Object Text.UTF8Encoding $false))
}

# setup/bundle-exclude.txt lists the owner's project media; keep its comments only.
$bundleExclude = Join-Path $target 'setup\bundle-exclude.txt'
if (Test-Path -LiteralPath $bundleExclude) {
    Assert-RegularPath $bundleExclude
    $lines = @(Get-Content -LiteralPath $bundleExclude -Encoding UTF8 | Where-Object { $_ -match '^\s*(#|$)' })
    [IO.File]::WriteAllText($bundleExclude, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
}

# Project the source's channel examples and restricted-node deployment into the shared contract.
# Only these known locations are rewritten. The privacy gate still checks the projected tree.
function Update-SnapshotText([string]$RelativePath, [hashtable[]]$Replacements) {
    $file = Join-Path $target $RelativePath
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return }
    Assert-RegularPath $file
    $original = [IO.File]::ReadAllText($file)
    $text = $original
    foreach ($item in $Replacements) { $text = [regex]::Replace($text, $item.pattern, $item.value) }
    if ($text -cne $original) { [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $false)) }
}

foreach ($doc in 'AGENTS.md', '.github/copilot-instructions.md', '.github/skills/remote-render/SKILL.md') {
    Update-SnapshotText $doc @(
        @{ pattern = '(?i)\b[a-z]:\\(?:[a-z0-9 ._-]+\\)*MotionGraphics\b'; value = 'the MotionGraphics workspace' },
        @{ pattern = '(?i)/nobackup/[a-z0-9._-]+/MotionGraphics'; value = '/nobackup/<ssh-user>/MotionGraphics' },
        @{ pattern = '(?i)\bbgl-ads-\d+\b'; value = '<restricted-node>' }
    )
}
Update-SnapshotText 'workflows/README.md' @(
    @{ pattern = '(-Channel )[a-z0-9-]+( -Name )[a-z0-9-]+( -Workflow cinematic-assembly-short)'; value = '${1}<channel-id>${2}<project-id>${3}' }
)
Update-SnapshotText 'workflows/workflows.json' @(
    @{ pattern = '(?m)^(\s*"(?:reference-plan|reference-motion-review|reference-export-review)"[^\r\n]*?\. )For [^,\r\n"]+,'; value = '${1}Where the channel requires independent motion review,' },
    @{ pattern = '(?m)^(\s*"upload-pack"[^\r\n]*?\. )For [^,\r\n"]+, run'; value = '${1}Where the channel has a verified packaging step, run' }
)
Update-SnapshotText '.github/skills/video-launcher/references/reference-remake.md' @(
    @{ pattern = '(?m)^For [^,\r\n]+, fill the \[shotlist'; value = 'Where the channel requires independent motion review, fill the [shotlist' },
    @{ pattern = '(?m)^### Independent review for [^\r\n]+'; value = '### Independent review for channel workflows' }
)
Update-SnapshotText '.github/skills/cinematic-assembly-short/SKILL.md' @(
    @{ pattern = 'including [^,\r\n]+?(?:\u2019|\x27)s independent motion review\.'; value = 'including any required independent motion review.' }
)
Update-SnapshotText '.github/skills/cinematic-assembly-short/references/release-record.md' @(
    @{ pattern = ' \[[^\]\r\n]+\]\([^\r\n)]*projects/[^\r\n)]+\)\.'; value = '' },
    @{ pattern = 'a Square-to-Saw render stage'; value = 'an assembly project render stage' },
    @{ pattern = 'Square-to-Saw'; value = 'the approved assembly project' },
    @{ pattern = '(?m)^For a loose [^\r\n]+ upload package, run from the MotionGraphics root:\r?\n\r?\n```powershell\r?\n[^\r\n]*package_delivery\.py[^\r\n]*\r?\n```'; value = 'For a loose upload package, use the selected channel packager in the live MotionGraphics workspace with the approved release record.' }
)
Update-SnapshotText 'docs/MR-MAK-SKILLS-REVIEW.md' @(
    @{ pattern = '(?m)^In the separate [^\r\n]+ checkout, open'; value = 'In the separate game checkout, open' },
    @{ pattern = '(?m)^- \*\*[^\r\n]+ gameplay change\.\*\*'; value = '- **Gameplay change.**' }
)

# Keep the restricted HyperFrames routing without embedding a specific machine or login.
# The remote configuration already supplies the SSH login and workspace environment path.
Update-SnapshotText '.github/skills/remote-render/scripts/motion_remote.py' @(
    @{ pattern = '(?m)^BGL_ROOT = "[^"]+"\r?\n'; value = '' },
    @{ pattern = '    if is_bgl\(n\) and str\(path\) != BGL_ROOT:\r?\n        raise RuntimeError\([^\r\n]+\)'; value = @'
    if is_bgl(n):
        login = ssh_user(n)
        workspace = f"/nobackup/{login}/MotionGraphics"
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", login) or str(path) != workspace:
            raise RuntimeError(f"Restricted HyperFrames node requires the exact workspace {workspace}/")
'@ },
    @{ pattern = '\.lower\(\) == "bgl-ads-\d+"'; value = '.lower().startswith("bgl-ads-")' },
    @{ pattern = '        env = n\.get\("workspaceEnv", "[^"\r\n]+"\)'; value = @'
        env = n.get("workspaceEnv")
        if not isinstance(env, str) or not env:
            raise RuntimeError("Restricted HyperFrames node requires a configured workspaceEnv path")
'@ }
)
Update-SnapshotText '.github/skills/remote-render/tests/test_motion_remote.py' @(
    @{ pattern = '/nobackup/[a-z0-9._-]+/'; value = '/nobackup/bgl-render-user/' },
    @{ pattern = '\bbgl-ads-\d+\b'; value = 'bgl-ads-fixture' },
    @{ pattern = '(?m)^(    "root": BGL_ROOT,\r?\n)'; value = "`$1    `"workspaceEnv`": `".tools/render-env.sh`",`n" }
)

# ---- privacy gate ----
$textExt = '.md', '.txt', '.json', '.jsonl', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.ps1', '.psm1', '.psd1', '.sh', '.bat', '.cmd',
    '.html', '.htm', '.css', '.yml', '.yaml', '.toml', '.xml', '.svg', '.glsl', '.frag', '.vert', '.ini', '.cfg', '.csv', '.srt', '.vtt', '.env', '.gitignore', ''
$allow = @()
if (Test-Path -LiteralPath $AllowFile) { $allow = @((Get-Content -LiteralPath $AllowFile -Raw -Encoding UTF8 | ConvertFrom-Json) | ForEach-Object { $_ }) }
$checks = @(
    @{ name = 'private name'; rx = [regex]::new($(if ($privateTerms.Count) { '(?i)(' + (($privateTerms | Sort-Object Length -Descending | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')' } else { '(?!)' })) }
    @{ name = 'private IP'; rx = [regex]::new('(?<![\d.])(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?![\d.])') }
    @{ name = 'MAC address'; rx = [regex]::new('(?i)(?<![0-9a-f:-])([0-9a-f]{2}([:-])[0-9a-f]{2}(\2[0-9a-f]{2}){4})(?![0-9a-f:-])') }
    @{ name = 'user path'; rx = [regex]::new('(?i)\b[a-z]:[\\/]{1,2}(users|documents and settings)[\\/]{1,2}(?!(public|default|you|your|user|username|me|name|<|\{|%|\$))[a-z0-9._ -]+') }
    @{ name = 'home path'; rx = [regex]::new('(?i)(?<![\w.])/(home|Users)/(?!(you|your|user|username|me|name|runner|<|\{|\$|\*))[a-z][a-z0-9._-]{2,}/') }
)
$hits = New-Object System.Collections.Generic.List[string]
function Test-PrivacyText([string]$RelativePath, [string]$Text, [switch]$FileName) {
    foreach ($c in $checks) {
        foreach ($m in $c.rx.Matches($Text)) {
            $ok = $false
            foreach ($a in $allow) { if ($RelativePath -like $a.path -and $m.Value -match $a.match) { $ok = $true; break } }
            if (-not $ok) {
                $displayPath = $RelativePath
                foreach ($check in $checks) { $displayPath = $check.rx.Replace($displayPath, '[redacted]') }
                $line = if ($FileName) { 0 } else { 1 + [regex]::Matches($Text.Substring(0, $m.Index), "`n").Count }
                $hits.Add(("{0}:{1}: {2}" -f $displayPath, $line, $c.name))
            }
        }
    }
}
foreach ($f in Get-SnapshotItems -FilesOnly) {
    $rel = $f.FullName.Substring($target.Length + 1).Replace('\', '/')
    Test-PrivacyText $rel $rel -FileName
    if ($textExt -contains $f.Extension.ToLowerInvariant() -and $f.Length -lt 20MB) {
        Test-PrivacyText $rel ([IO.File]::ReadAllText($f.FullName))
    }
}
if ($hits.Count) {
    $hits | Select-Object -First 200 | ForEach-Object { Write-Host "  $_" }
    throw "Privacy gate: $($hits.Count) hit(s) in content/motiongraphics. Make the source files generic, exclude channel-owned material, or (generic upstream text only) add an entry to $(Split-Path -Leaf $AllowFile). Nothing was staged."
}
Write-Host "Privacy gate passed ($($privateTerms.Count) private terms, 0 hits)."
# Licence decisions the repository owner made for upstreams that state none (keyed by origin).
$licenceOverrides = @{}
$overrideFile = Join-Path $PSScriptRoot 'licence-overrides.json'
if (Test-Path -LiteralPath $overrideFile) {
    (Get-Content -LiteralPath $overrideFile -Raw -Encoding UTF8 | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $licenceOverrides[$_.Name] = $_.Value.licence }
}
function Get-SkillLicence($skill) {
    if ($licenceOverrides.ContainsKey([string]$skill.origin)) { return $licenceOverrides[[string]$skill.origin] }
    if ($skill.origin -eq 'house') { return 'house' }
    if ($skill.origin -match '\(([^,)]+)') { return $Matches[1].Trim() }
    $file = Get-ChildItem -LiteralPath (Join-Path $target ".github\skills\$($skill.name)") -File -Force |
        Where-Object Name -Match '^(licen[cs]e|copying)' | Select-Object -First 1
    if ($file) {
        $line = Get-Content -LiteralPath $file.FullName | Where-Object { $_.Trim() } | Select-Object -First 1
        if ($line -match '\bMIT\b') { return 'MIT' }
        if ($line -match 'Apache') { return 'Apache-2.0' }
        return $line.Trim()
    }
    return 'UNSTATED - review before publishing'
}

$skillsJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Source 'scripts\skills.ps1') -Json | Out-String
if ($LASTEXITCODE -ne 0) { throw 'scripts\skills.ps1 -Json failed in the source workspace.' }
$skills = @($skillsJson | ConvertFrom-Json | ForEach-Object { $_ }) |
    Where-Object { Test-Path -LiteralPath (Join-Path $target ".github\skills\$($_.name)") } | Sort-Object name | ForEach-Object {
    $licence = Get-SkillLicence $_
    [ordered]@{
        name = $_.name
        group = $_.group
        origin = $_.origin
        licence = $licence
        thirdParty = ($_.origin -ne 'house')
        needsReview = ($licence -like 'UNSTATED*')
    }
}

$files = @(Get-SnapshotItems -FilesOnly)
$totalBytes = [int64]0; foreach ($file in $files) { $totalBytes += $file.Length }
$manifest = [ordered]@{
    schemaVersion = 1
    source = (Get-RelativePath $repoRoot $Source)
    syncedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    files = $files.Count
    bytes = [int64]$totalBytes
    excluded = [ordered]@{
        directoryNamesAnywhere = $excludeDirNames
        paths = $excludeDirs
        files = $excludeFiles + $excludeFileTypes
        channelOwned = 'channels/<id>/, .github/skills/<rules>/ and any path naming a channel id (from channels/*/channel.json)'
        runtime = 'vendor/ clones and dependency folders that scripts/setup.ps1 creates here are kept by the sync, never scanned, counted or staged'
        privacyGate = 'channel ids and names, project folder names, render nodes, user name, user-profile paths, private IP and MAC addresses'
    }
    skills = [ordered]@{
        total = @($skills).Count
        house = @($skills | Where-Object { -not $_.thirdParty }).Count
        thirdParty = @($skills | Where-Object { $_.thirdParty }).Count
        needsReview = @($skills | Where-Object { $_.needsReview } | ForEach-Object { $_.name })
        list = @($skills)
    }
}
$manifestPath = Join-Path $repoRoot 'content\motiongraphics.snapshot.json'
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6) + "`n", (New-Object Text.UTF8Encoding $false))

if (-not $NoStage) {
    $runtimeSpecs = @($runtimeDirs | ForEach-Object { ":(exclude)content/motiongraphics/$($_.Replace('\', '/'))" }) +
        @($excludeDirNames | ForEach-Object { ":(exclude,glob)content/**/$_/**" })
    & git -C $repoRoot add -A -f -- content/motiongraphics content/motiongraphics.snapshot.json @runtimeSpecs
    if ($LASTEXITCODE -ne 0) { throw 'git add failed.' }
}

$mb = [math]::Round($manifest.bytes / 1MB, 1)
Write-Host "Synced $($manifest.files) files ($mb MB) from $($manifest.source)"
Write-Host "Skills: $($manifest.skills.total) ($($manifest.skills.house) house, $($manifest.skills.thirdParty) third-party)"
if ($manifest.skills.needsReview.Count) { Write-Warning "Licence not stated: $($manifest.skills.needsReview -join ', ')" }
Write-Host 'Read content/NOTICE.md before publishing this repository.'
