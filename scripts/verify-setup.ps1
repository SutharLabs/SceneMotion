#Requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Recipe', 'Plan', 'Render')]
    [string]$Mode = 'Plan',
    [string]$ConfigPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $repoRoot 'packages/cli/dist/main.js'
if (-not $ConfigPath) { $ConfigPath = Join-Path $repoRoot 'scene-motion.config.json' }
$ConfigPath = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ConfigPath))

if (-not (Test-Path -LiteralPath $cli -PathType Leaf) -or -not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw 'The built CLI and local configuration are required. Run scripts/setup.ps1 first.'
}
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) { throw 'Node.js 22 or later is required on PATH.' }
$nodeMajor = & $node.Source -p "process.versions.node.split('.')[0]"
if ($LASTEXITCODE -ne 0 -or $nodeMajor -notmatch '^\d+$' -or [int]$nodeMajor -lt 22) { throw 'Node.js 22 or later is required on PATH.' }

function Invoke-SceneMotion([string[]]$Arguments, [string]$Configuration = $ConfigPath) {
    $result = & $node.Source $cli @Arguments --config $Configuration --json
    if ($LASTEXITCODE -ne 0) { throw "Scene Motion $($Arguments[0]) failed (exit $LASTEXITCODE)." }
    return (($result -join "`n") | ConvertFrom-Json)
}

function Test-RecipeSetup {
    Invoke-SceneMotion @('packs') | Out-Null
    $scratch = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath
    $probeRoot = Join-Path $scratch ('scene-motion-recipe-check-' + [Guid]::NewGuid().ToString('N'))
    New-Item -Path $probeRoot -ItemType Directory | Out-Null
    try {
        $probeConfig = Join-Path $probeRoot 'probe.json'
        [IO.File]::WriteAllText($probeConfig, '{"version":1,"projectsRoot":"./projects","packsRoot":"./packs"}')
        Invoke-SceneMotion @('pack-starter') $probeConfig | Out-Null
        $comparison = Invoke-SceneMotion @('compare', '--pack', 'scene-motion-starter', '--topic', 'Setup verification', '--format', '16:9') $probeConfig
        if (@($comparison.cards).Count -ne 3) { throw 'Recipe setup did not produce all three starter previews.' }
    } finally {
        $separators = [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        $probe = Get-Item -LiteralPath $probeRoot
        $resolved = (Resolve-Path -LiteralPath $probe.FullName).ProviderPath
        if ($probe.Parent.FullName.TrimEnd($separators) -ne $scratch.TrimEnd($separators) -or $resolved -ne $probeRoot -or ($probe.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Temporary directory no longer matches the verified path '$probeRoot'."
        }
        Remove-Item -LiteralPath $probe.FullName -Recurse
    }
    Write-Host 'Recipe setup ready. All three starter previews passed in an isolated temporary store.'
}

# Select the supplied file consistently even if the caller has another Scene Motion profile loaded.
$profileVariables = @('SCENE_MOTION_WORKSPACE', 'SCENE_MOTION_PROJECTS', 'SCENE_MOTION_PACKS', 'SCENE_MOTION_CHANNELS', 'SCENE_MOTION_HYPERFRAMES')
$previousValues = @{}
try {
    foreach ($name in $profileVariables) {
        $previousValues[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    if ($Mode -eq 'Recipe') {
        Test-RecipeSetup
        return
    }

    $doctor = Invoke-SceneMotion @('doctor')
    $bundledSource = Join-Path $repoRoot 'standalone-content'
    foreach ($check in $doctor.checks) {
        if ($check.ok) { continue }
        if ($check.name -eq 'workflows/workflows.json') {
            # A missing catalogue returns an empty list. An invalid catalogue fails this command.
            Invoke-SceneMotion @('workflows') | Out-Null
        }
        if ($doctor.sourceWorkspace -eq $bundledSource -and $check.name -eq '.github/skills/humanizer/SKILL.md') {
            Write-Host 'Bundled content supports silent production. Choose the full MotionGraphics source for narration.'
        } else {
            Write-Warning "$($check.name) - $($check.detail)"
        }
    }
    $styles = @(Invoke-SceneMotion @('styles'))
    if (-not $styles.Count) { throw 'No visible styles. Supply the bundled content source or a complete MotionGraphics source.' }
    $style = $styles | Where-Object id -eq 'tile-explainer' | Select-Object -First 1
    if (-not $style) {
        if ($Mode -eq 'Render') { throw 'The configured source does not expose the tile-explainer style required for rendering.' }
        $style = $styles[0]
    }
    Invoke-SceneMotion @('plan', 'setup-check', '--style', $style.id, '--format', $style.formats[0], '--topic', 'Setup verification') | Out-Null
    if ($doctor.counts.workflows -gt 0) {
        foreach ($workflow in @(Invoke-SceneMotion @('workflows'))) {
            $planArgs = @('plan', 'setup-workflow-check', '--workflow', $workflow.id, '--topic', 'Setup verification')
            if ($workflow.scaffold -eq 'style') {
                $candidates = $styles
                if ($workflow.defaultStyle) {
                    $candidates = $styles | Where-Object id -eq $workflow.defaultStyle
                } elseif ($workflow.styles.Count -gt 0) {
                    $candidates = $styles | Where-Object { $_.id -in $workflow.styles }
                }
                $compatibleStyle = $candidates | Where-Object {
                    @($_.formats | Where-Object { $_ -in $workflow.formats }).Count -gt 0
                } | Select-Object -First 1
                if (-not $compatibleStyle) { continue }
                if (-not $workflow.defaultStyle) { $planArgs += @('--style', $compatibleStyle.id) }
            }
            Invoke-SceneMotion $planArgs | Out-Null
            Write-Host "Named workflow plan passed for '$($workflow.id)'."
            break
        }
    }
    Write-Host "Planning ready. Source: $($doctor.sourceWorkspace)"
    Write-Host "Catalogue: $($doctor.counts.visible) visible style(s), $($doctor.counts.workflows) workflow(s)."
    if ($Mode -eq 'Render') {
        $probe = Invoke-SceneMotion @('runtime')
        if (-not $probe.ready) {
            foreach ($missing in $probe.missing) {
                $tool = $probe.tools.PSObject.Properties[$missing].Value
                Write-Warning "$missing - $($tool.detail)"
            }
            Write-Warning 'Use -InstallHyperFrames with setup.ps1 -Mode Render to install the pinned npm package and browser locally, or set the installed paths under runtime in the config JSON.'
            throw 'Tile Explainer runtime prerequisites are incomplete. Install Python and FFmpeg/FFprobe or set their configured paths as needed.'
        }
        Write-Host "Render prerequisites ready. $($probe.adapter) $($probe.version)."
        Write-Host 'The probe checks installed tools. Project authoring, narration prerequisites and review approvals are separate.'
    }
} finally {
    foreach ($name in $previousValues.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousValues[$name], 'Process')
    }
}
