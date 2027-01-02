<#
.SYNOPSIS
    Promptbook Windows bootstrap: prepares Node.js, npm and Git, installs the exact released ptbk version globally,
    and opens the optional desktop client. The installer always supplies -SkipProject; standalone diagnostics can
    still exercise the earlier explicit folder handoff.

.DESCRIPTION
    A thin onboarding layer, not a second engine or initializer: project setup, tools, login, Git and the background
    start all stay with `ptbk init`. Existing compatible prerequisites are reused; missing or incompatible Node.js is prepared privately from
    official distributions. Nothing is silently replaced or downgraded. Re-running is safe: satisfied steps are reused,
    a nonempty folder is never treated as a new empty project, and PATH entries are not duplicated.

    Exit codes: 0 handed off (or prepared with -NoLaunch); 2 CLI installed, project skipped; 3 a decision is needed
    (a different installed ptbk version); 4 project folder problem; 5 download or
    installation failure; 6 terminal handoff failure.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $PromptbookVersion,
    [string] $ProjectsRoot = (Join-Path (Join-Path $env:USERPROFILE 'ptbk') 'project'),
    [string] $ProjectName = 'my-first-project',
    [switch] $SkipProject,
    [switch] $AllowPtbkReplacement,
    [switch] $Plan,
    [switch] $NoLaunch,
    [string] $DesktopPath,
    [switch] $DetectOnly,
    [switch] $ValidateProjectsOnly,
    [string] $DetectionFile,
    [string] $ResultFile,
    [string] $PackageSpec,
    # Validation only: see exactly the current process PATH (simulates a machine without the runner's tools).
    [switch] $IsolatedPath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell can otherwise negotiate legacy TLS on clean/older Windows installations.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Set-StrictMode -Version 2
# Windows PowerShell 5.1 reads this file as ANSI unless it has a BOM: it is kept pure ASCII on purpose.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { Write-Verbose 'The console encoding cannot be changed (no console attached).' }

$script:ManagedRoot = Join-Path $env:LOCALAPPDATA 'Promptbook\terminal'
$script:ManagedCliEntry = 'node_modules\ptbk\bin\ptbk.js'
$script:LogDirectory = Join-Path $env:LOCALAPPDATA 'Promptbook\installer'
[System.IO.Directory]::CreateDirectory($script:LogDirectory) | Out-Null
$script:LogFile = Join-Path $script:LogDirectory ("bootstrap-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), [guid]::NewGuid().ToString('N'))
$script:Step = 0
$script:Total = if ($SkipProject) { 4 } else { 6 }
$script:CurrentStage = 'Starting preparation'
$script:AutomaticProjectsRoot = -not $PSBoundParameters.ContainsKey('ProjectsRoot')
$script:DeferProjectsRootCreation = $script:AutomaticProjectsRoot
$script:DefaultProjectsRootReason = ''

# Native programs may write progress to stderr; in Windows PowerShell 5.1 that must not become a terminating error.
function Invoke-Native([scriptblock] $Block) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $Block } finally { $ErrorActionPreference = $previous }
}

# Reports contain setup diagnostics only, never an environment dump or credential-bearing URLs.
function Protect-DiagnosticText([string] $Text) {
    $Text = $Text -replace '(?i)(https?://)[^/\s@]+@', '$1[redacted]@'
    $Text = $Text -replace '(?i)((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]+', '$1[redacted]'
    $Text = $Text -replace '(?i)((?:token|access[_-]?token|api[_-]?key|secret|password|_authToken|authorization)[\s"\x27]*[:=][\s"\x27]*)([^\s"\x27]+)', '$1[redacted]'
    return $Text
}

function Write-Log([string] $Text) {
    Add-Content -LiteralPath $script:LogFile -Value ("{0} {1}" -f (Get-Date -Format o), (Protect-DiagnosticText $Text)) -Encoding UTF8
}

# UTF-16 INI results remain readable by Inno Setup when paths/errors contain Unicode.
function Write-InstallerData([string] $Path, [string] $Section, [hashtable] $Values) {
    if (-not $Path) { return }
    $lines = @("[$Section]")
    foreach ($key in ($Values.Keys | Sort-Object)) {
        $value = ([string] $Values[$key]) -replace '[\r\n\x00]', ' '
        $lines += "$key=$value"
    }
    Set-Content -LiteralPath $Path -Value $lines -Encoding Unicode
}

function Write-InstallerResult([int] $Code, [string] $Stage, [string] $Message, [string] $NextAction) {
    $reportFile = $script:LogFile + '.report.txt'
    $report = @(
        'Promptbook Windows installer report'
        "Version: $PromptbookVersion"
        ("Time: {0}" -f (Get-Date -Format o))
        ("Windows: {0}; process: {1}-bit" -f [Environment]::OSVersion.VersionString, ([IntPtr]::Size * 8))
        "PowerShell: $($PSVersionTable.PSVersion)"
        "Stage: $Stage"
        "Exit code: $Code"
        "Message: $Message"
        "Next action: $NextAction"
        if (-not $SkipProject) {
            "Projects root: $ProjectsRoot"
            "Automatic projects root: $script:AutomaticProjectsRoot"
            "Default location choice: $script:DefaultProjectsRootReason"
            "Project name: $ProjectName"
        }
        "Diagnostics: $script:LogFile"
        ''
        'Recent bootstrap diagnostics:'
    )
    if (Test-Path -LiteralPath $script:LogFile) { $report += @(Get-Content -LiteralPath $script:LogFile -Tail 160) }
    [IO.File]::WriteAllText($reportFile, (Protect-DiagnosticText ($report -join [Environment]::NewLine)), (New-Object Text.UTF8Encoding($true)))
    Write-InstallerData $ResultFile 'Result' @{ Code = $Code; Stage = $Stage; Message = (Protect-DiagnosticText $Message); NextAction = $NextAction; LogFile = $script:LogFile; ReportFile = $reportFile; ProjectsRoot = $ProjectsRoot }
}

function Write-Step([string] $Text) {
    $script:CurrentStage = $Text
    $script:Step++
    $line = "[{0}/{1}] {2}" -f $script:Step, $script:Total, $Text
    Write-Host $line -ForegroundColor Cyan
    Write-Log $line
}

function Write-Detail([string] $Text) {
    $Text = Protect-DiagnosticText $Text
    Write-Host "      $Text"
    Write-Log "      $Text"
}

function Stop-Bootstrap([int] $Code, [string] $Stage, [string] $Message, [string] $NextAction) {
    $Message = Protect-DiagnosticText $Message
    Write-Host ''
    Write-Host "Not completed: $Stage" -ForegroundColor Yellow
    Write-Host "  $Message"
    if ($NextAction) { Write-Host "  Next: $NextAction" }
    Write-Host "  Diagnostics: $script:LogFile"
    Write-Log "STOP $Code [$Stage] $Message | next: $NextAction"
    Write-InstallerResult $Code $Stage $Message $NextAction
    exit $Code
}

# The executables this process can use: its current PATH first (tools the launching environment already selected),
# then the machine and user PATH from the registry (prerequisites installed meanwhile), plus npm's per-user global bin.
# Nothing is written to the persistent PATH here.
function Update-SessionPath {
    if ($IsolatedPath) { return }
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = New-Object System.Collections.Generic.List[string]
    $separator = [System.IO.Path]::PathSeparator
    foreach ($part in (@($env:PATH, $machine, $user, (Join-Path $env:APPDATA 'npm')) -join $separator).Split($separator)) {
        if ($part -and -not $entries.Contains($part)) { $entries.Add($part) }
    }
    $env:PATH = $entries -join $separator
}

function Get-Tool([string] $Command, [string[]] $Arguments) {
    $found = Get-Command $Command -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $found) { return $null }
    $unusable = @{ Path = $found.Source; Version = $null; Usable = $false }
    try {
        # The whole output is collected first: stopping the pipeline early (Select-Object -First) would end the
        # program before its exit code is recorded, and a working tool would look broken.
        $global:LASTEXITCODE = 0
        $lines = @(Invoke-Native { & $found.Source @Arguments 2>$null })
        $code = $global:LASTEXITCODE
    } catch {
        Write-Log "PROBE $($found.Source) $Arguments failed: $($_.Exception.Message)"
        return $unusable
    }
    $output = [string] ($lines | Where-Object { $_ } | Select-Object -First 1)
    Write-Log "PROBE $($found.Source) $Arguments -> exit $code, '$output'"
    if ($code -ne 0 -or -not $output) { return $unusable }
    $match = [regex]::Match($output, '(\d+)\.(\d+)\.(\d+)')
    if (-not $match.Success) { return $unusable }
    return @{ Path = $found.Source; Version = [version] ("{0}.{1}.{2}" -f $match.Groups[1].Value, $match.Groups[2].Value, $match.Groups[3].Value); Usable = $true }
}

# Ask a ptbk command for its version and keep its exit code and both output streams, so a failed check names its cause.
# Version is set only for a successful exit with exactly one line of output.
function Read-PtbkVersion([string] $Command, [string[]] $Arguments) {
    # Cleared first: a program which never started must not pass for a successful exit.
    $global:LASTEXITCODE = $null
    $lines = @()
    $failure = @()
    try { $lines = @(Invoke-Native { & $Command @Arguments 2>&1 }) }
    catch { $failure = @($_.Exception.Message) }
    $code = $global:LASTEXITCODE
    $output = @($lines | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] } | ForEach-Object { ([string] $_).Trim() } | Where-Object { $_ })
    $problem = @($lines | Where-Object { $_ -is [Management.Automation.ErrorRecord] } | ForEach-Object { $_.Exception.Message }) + $failure
    $version = if ($code -eq 0 -and -not $failure.Count -and $output.Count -eq 1) { $output[0] } else { $null }
    return @{ ExitCode = $code; Output = ($output -join ' '); Problem = ($problem -join ' '); Version = $version }
}

# One bounded, credential-free line about a version check.
function Format-PtbkVersionCheck([hashtable] $Check) {
    $texts = foreach ($text in @($Check.Output, $Check.Problem)) {
        $text = (Protect-DiagnosticText ([string] $text)) -replace '\s+', ' '
        if ($text.Length -gt 600) { $text.Substring(0, 600) + '...' } else { $text }
    }
    $exit = if ($null -eq $Check.ExitCode) { 'not started' } else { "exit $($Check.ExitCode)" }
    return "$exit, stdout '$($texts[0])', stderr '$($texts[1])'"
}

# ptbk requires Node.js ^22.13.0 || >=24 and npm >= 10 (package.json "engines").
function Test-NodeCompatible([version] $Version) {
    return ($Version.Major -eq 22 -and $Version -ge [version] '22.13.0') -or ($Version.Major -ge 24)
}

# Resolve a pinned target directory without nesting junctions on subsequent installations.
function Get-ManagedTargetDirectory([string] $Root, [string] $Name) {
    $selector = Join-Path $Root 'bin\ptbk-target'
    if (-not [IO.File]::Exists($selector)) { return }
    $id = [IO.File]::ReadAllText($selector).Trim()
    if ($id -cnotmatch '^[0-9a-f]{64}$') { return }
    $link = Get-Item -LiteralPath (Join-Path $Root "launchers\$id\$Name") -ErrorAction SilentlyContinue
    if ($link -and $link.LinkType -eq 'Junction') { return ([string]($link.Target | Select-Object -First 1)) }
}

# Reuse a compatible Node/npm pair, including a private runtime installed by an earlier attempt
# when the installer was started from a stale PATH. Probes never change persistent settings.
function Get-NodeRuntime {
    $originalPath = $env:PATH
    # The installed launchers pin a native Windows executable; do not capture shell-only Node aliases.
    # Isolated preflight fixtures also model failed launches with command scripts.
    $nodeCommand = if ($env:OS -eq 'Windows_NT' -and -not $IsolatedPath) { 'node.exe' } else { 'node' }
    $node = Get-Tool $nodeCommand @('--version')
    $npm = Get-Tool 'npm.cmd' @('--version')
    $candidates = @()
    if (-not $IsolatedPath) {
        $managedRoot = Join-Path $env:LOCALAPPDATA 'Promptbook\terminal'
        $managedNode = Get-ManagedTargetDirectory $managedRoot 'node'
        if ($managedNode) { $candidates += Join-Path $managedNode 'node.exe' }
    }
    $candidates += @(Get-Command $nodeCommand -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
    $runtimeRoot = Join-Path $env:LOCALAPPDATA 'Promptbook\runtime'
    if (-not $IsolatedPath -and (Test-Path -LiteralPath $runtimeRoot -PathType Container)) {
        $candidates += @(Get-ChildItem -LiteralPath $runtimeRoot -Directory | ForEach-Object { Join-Path $_.FullName 'node.exe' })
    }
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        $candidateNode = Get-Tool $candidate @('--version')
        if (-not $candidateNode -or -not $candidateNode.Usable -or -not (Test-NodeCompatible $candidateNode.Version)) { continue }
        $env:PATH = (Split-Path $candidate) + [System.IO.Path]::PathSeparator + $originalPath
        $candidateNpm = Get-Tool 'npm.cmd' @('--version')
        if ($candidateNpm -and $candidateNpm.Usable -and $candidateNpm.Version.Major -ge 10) {
            return @{ Node = $candidateNode; Npm = $candidateNpm; Ready = $true }
        }
    }
    $env:PATH = $originalPath
    return @{ Node = $node; Npm = $npm; Ready = $false }
}

function Install-WithWinget([string] $Id, [string] $Name) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) { return $false }
    Write-Detail "Installing $Name with winget (official package $Id)..."
    Invoke-Native { & $winget.Source install --id $Id --exact --silent --accept-package-agreements --accept-source-agreements 2>&1 } | ForEach-Object { Write-Log "winget: $_" }
    return ($LASTEXITCODE -eq 0)
}

function Get-VerifiedDownload([string] $Url, [string] $ExpectedSha256, [string] $FileName) {
    $directory = Join-Path $env:TEMP ('ptbk-download-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    $target = Join-Path $directory $FileName
    Write-Log "Download source: $Url"
    foreach ($attempt in 1..3) {
        Write-Detail "Downloading $FileName (attempt $attempt of 3)..."
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $target -TimeoutSec 300
            break
        } catch {
            Write-Log "Download attempt $attempt failed: $($_.Exception.Message)"
            if ($attempt -eq 3) { throw }
            Start-Sleep -Seconds $attempt
        }
    }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant()
    if ($actual -ne $ExpectedSha256.ToLowerInvariant()) {
        Remove-Item -LiteralPath $target -Force
        throw "The download of $FileName failed its SHA-256 verification."
    }
    return $target
}

# Keep existing Node installations intact; use a verified per-user runtime when needed.
function Install-NodeFromNodejsOrg {
    $base = 'https://nodejs.org/dist/latest-v22.x/'
    $sums = (Invoke-WebRequest -UseBasicParsing -Uri ($base + 'SHASUMS256.txt')).Content
    $line = ($sums -split "`n") | Where-Object { $_ -match 'node-v22\.\d+\.\d+-win-x64\.zip$' } | Select-Object -First 1
    if (-not $line) { throw 'The Node.js release index has no Windows x64 archive.' }
    $parts = $line.Trim() -split '\s+'
    $archive = Get-VerifiedDownload ($base + $parts[1]) $parts[0] $parts[1]
    $runtimeRoot = Join-Path $env:LOCALAPPDATA 'Promptbook\runtime'
    [System.IO.Directory]::CreateDirectory($runtimeRoot) | Out-Null
    $staging = Join-Path $runtimeRoot ('.extract-' + [guid]::NewGuid().ToString('N'))
    $runtimeName = [System.IO.Path]::GetFileNameWithoutExtension($parts[1])
    $runtime = Join-Path $runtimeRoot $runtimeName
    # Preserve a previous incomplete runtime until its replacement has been extracted and verified.
    if (Test-Path -LiteralPath $runtime) { $runtime += '-' + [guid]::NewGuid().ToString('N') }
    Write-Detail 'Unpacking the verified Node.js runtime...'
    try {
        # Expand-Archive treats brackets in its destination as wildcards, even with -LiteralPath
        # on the source. ZipFile uses literal Unicode paths on Windows PowerShell 5.1 as well.
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($archive, $staging)
        $extracted = Join-Path $staging $runtimeName
        foreach ($required in @('node.exe', 'npm.cmd')) {
            if (-not (Test-Path -LiteralPath (Join-Path $extracted $required) -PathType Leaf)) { throw "The Node.js archive is missing $required." }
        }
        [System.IO.Directory]::Move($extracted, $runtime)
    } finally {
        if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
        Remove-Item -LiteralPath $archive -Force
    }
    $env:PATH = $runtime + [System.IO.Path]::PathSeparator + $env:PATH
    Add-UserPath $runtime
}

# Windows PowerShell interprets brackets in New-Item's junction target as wildcards.
# Give cmd.exe a literal working directory and expand a quoted target from its own environment.
function New-ManagedLauncherJunction([string] $Directory, [string] $Name, [string] $Target) {
    if ($Name -cnotin @('node', 'cli')) { throw 'Unknown Promptbook launcher junction name.' }
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $start.Arguments = '/d /v:off /s /c "mklink /J "' + $Name + '" "%PTBK_LAUNCHER_JUNCTION_TARGET%""'
    $start.WorkingDirectory = $Directory
    $start.EnvironmentVariables['PTBK_LAUNCHER_JUNCTION_TARGET'] = $Target
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($start)
    try {
        $output = $process.StandardOutput.ReadToEnd()
        $problem = $process.StandardError.ReadToEnd()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) {
            $detail = if ($problem.Trim()) { $problem.Trim() } else { $output.Trim() }
            throw "Could not link the managed Promptbook $Name directory (exit $($process.ExitCode)): $detail"
        }
    } finally { $process.Dispose() }
}

# An elevated Setup must not follow junctions made without administrator rights (RedirectionGuard, error 448), and a
# junction may also have lost its directory. Both look like a missing file here.
function Test-ManagedLauncherTarget([string] $Target) {
    return [IO.File]::Exists((Join-Path $Target 'node\node.exe')) -and [IO.File]::Exists((Join-Path (Join-Path $Target 'cli') $script:ManagedCliEntry))
}

# The App pairing installer publishes the same target layout under terminal/install.lock.
# One ASCII target id selects immutable junctions, so both launchers resolve exactly the same CLI and Node.
# Relative launcher paths preserve Unicode profiles, independently of cmd.exe's current code page.
function Publish-ManagedPtbkLauncher([string] $Root, [string] $NodePath, [string] $Prefix) {
    $bin = Join-Path $Root 'bin'
    $launchers = Join-Path $Root 'launchers'
    [IO.Directory]::CreateDirectory($bin) | Out-Null
    [IO.Directory]::CreateDirectory($launchers) | Out-Null
    $nodeDirectory = [IO.Path]::GetDirectoryName($NodePath)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        # An existing target stays untouched, because running projects may use it. An unusable one gets a numbered sibling.
        foreach ($attempt in 0..99) {
            $key = "$nodeDirectory`n$Prefix"
            if ($attempt) { $key += "`n$attempt" }
            $id = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($key))).Replace('-', '').ToLowerInvariant()
            $target = Join-Path $launchers $id
            if (-not [IO.Directory]::Exists($target) -or (Test-ManagedLauncherTarget $target)) { break }
        }
    } finally { $sha.Dispose() }
    if (-not [IO.Directory]::Exists($target)) {
        $staging = Join-Path $launchers ('.' + [IO.Path]::GetRandomFileName())
        [IO.Directory]::CreateDirectory($staging) | Out-Null
        try {
            New-ManagedLauncherJunction $staging 'node' $nodeDirectory
            New-ManagedLauncherJunction $staging 'cli' $Prefix
            [IO.Directory]::Move($staging, $target)
        } finally {
            if ([IO.Directory]::Exists($staging)) {
                foreach ($name in @('node', 'cli')) {
                    $link = Join-Path $staging $name
                    if ([IO.Directory]::Exists($link)) { [IO.Directory]::Delete($link) }
                }
                [IO.Directory]::Delete($staging)
            }
        }
    }
    $cmd = @'
@echo off
setlocal DisableDelayedExpansion
set "selection="
set /p "selection=" < "%~dp0ptbk-target"
if not defined selection goto unavailable
setlocal EnableDelayedExpansion
rem Keep a non-hex sentinel so substitution never expands an undefined variable.
set "other=#!selection!"
for %%H in (0 1 2 3 4 5 6 7 8 9 a b c d e f) do set "other=!other:%%H=!"
if not "!other!"=="#" goto unavailable
if "!selection:~63,1!"=="" goto unavailable
if not "!selection:~64,1!"=="" goto unavailable
endlocal
set "target=%~dp0..\launchers\%selection%"
set "PATH=%target%\node;%PATH%"
"%target%\node\node.exe" "%target%\cli\node_modules\ptbk\bin\ptbk.js" %*
exit /b %ERRORLEVEL%
:unavailable
>&2 echo Promptbook's Windows launcher selection is unavailable. Run the Promptbook installer again.
exit /b 1
'@
    $bash = @'
#!/usr/bin/env bash
basedir=$(cd -- "$(dirname -- "$0")" && pwd) || exit 1
if ! IFS= read -r selection < "$basedir/ptbk-target" || [[ ! $selection =~ ^[0-9a-f]{64}$ ]]; then
    printf '%s\n' "Promptbook's Windows launcher selection is unavailable. Run the Promptbook installer again." >&2
    exit 1
fi
target="$basedir/../launchers/$selection"
export PATH="$target/node:$PATH"
entry="$target/cli/node_modules/ptbk/bin/ptbk.js"
# Git Bash can disable MSYS argument conversion. Node still needs a native Windows entry path.
if command -v cygpath >/dev/null 2>&1; then
    entry=$(cygpath -aw -- "$entry") || exit 1
fi
exec "$target/node/node.exe" "$entry" "$@"
'@
    $files = [ordered]@{
        'ptbk.cmd' = ($cmd -replace '\r?\n', "`r`n") + "`r`n"
        'ptbk' = ($bash -replace '\r?\n', "`n") + "`n"
        'ptbk-target' = "$id`n"
    }
    # The target pointer is last: the launchers can keep reading the old selection until the new one is complete.
    foreach ($name in $files.Keys) {
        $path = Join-Path $bin $name
        if ([IO.File]::Exists($path) -and [IO.File]::ReadAllText($path) -ceq $files[$name]) { continue }
        $candidate = Join-Path $bin ('.' + [IO.Path]::GetRandomFileName())
        $backup = $candidate + '.previous'
        [IO.File]::WriteAllText($candidate, $files[$name], [Text.Encoding]::ASCII)
        try {
            if ([IO.File]::Exists($path)) { [IO.File]::Replace($candidate, $path, $backup) }
            else { [IO.File]::Move($candidate, $path) }
        } finally {
            if ([IO.File]::Exists($candidate)) { [IO.File]::Delete($candidate) }
            if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
        }
    }
}

# Serialize desktop and App pairing installers without holding a lock during project setup.
function Open-ManagedInstallLock([string] $Root) {
    [IO.Directory]::CreateDirectory($Root) | Out-Null
    $path = Join-Path $Root 'install.lock'
    $deadline = [DateTime]::UtcNow.AddMinutes(10)
    while ($true) {
        try { return [IO.File]::Open($path, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
        catch [IO.IOException] {
            if ([DateTime]::UtcNow -ge $deadline) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
}

# An existing package may have been updated in place by an engine. Check actual versions and leave those paths intact.
function Get-ManagedCliVersion([string] $NodePath, [string] $Directory) {
    $entry = Join-Path $Directory $script:ManagedCliEntry
    if (-not [IO.File]::Exists($entry)) { return }
    $check = Read-PtbkVersion $NodePath @($entry, '--version')
    if ($check.Version) { return $check.Version }
    Write-Log "The installation $Directory does not report its version: $(Format-PtbkVersionCheck $check)"
}

function Install-ManagedPtbk([string] $Root, [string] $NodePath, [string] $NpmPath, [string] $Spec, [string] $Version) {
    $cliRoot = Join-Path $Root 'cli'
    [IO.Directory]::CreateDirectory($cliRoot) | Out-Null
    $selected = Get-ManagedTargetDirectory $Root 'cli'
    if ($selected -and (Get-ManagedCliVersion $NodePath $selected) -ceq $Version) {
        Write-Detail "ptbk $Version is already installed (reused)."
        return $selected
    }
    $prefix = $null
    foreach ($attempt in 0..99) {
        $name = if ($attempt -eq 0) { $Version } elseif ($attempt -eq 1) { "$Version.retry" } else { "$Version.retry$attempt" }
        $candidate = Join-Path $cliRoot $name
        if (-not [IO.Directory]::Exists($candidate)) {
            if (-not $prefix) { $prefix = $candidate }
        } elseif ((Get-ManagedCliVersion $NodePath $candidate) -ceq $Version) {
            Write-Detail "ptbk $Version is already installed (reused)."
            return $candidate
        }
    }
    if (-not $prefix) { throw "No free managed Promptbook installation directory for $Version." }
    $stage = Join-Path $Root ('.' + [IO.Path]::GetRandomFileName())
    try {
        [IO.Directory]::CreateDirectory($stage) | Out-Null
        [IO.File]::WriteAllText((Join-Path $stage 'package.json'), '{"private":true}')
        $npmEntry = Join-Path ([IO.Path]::GetDirectoryName($NpmPath)) 'node_modules\npm\bin\npm-cli.js'
        $arguments = @('install', '--global=false', '--save-exact', '--prefix', $stage, '--no-fund', '--no-audit', $Spec)
        $global:LASTEXITCODE = 0
        Invoke-Native {
            if ([IO.File]::Exists($npmEntry)) { & $NodePath $npmEntry @arguments 2>&1 }
            else { & $NpmPath @arguments 2>&1 }
        } | ForEach-Object { Write-Log "npm: $_" }
        if ($LASTEXITCODE -ne 0) { throw "npm could not install $Spec (see the diagnostics)." }
        if ((Get-ManagedCliVersion $NodePath $stage) -cne $Version) { throw "The prepared package did not report ptbk $Version." }
        [IO.Directory]::Move($stage, $prefix)
        return $prefix
    } finally {
        if ([IO.Directory]::Exists($stage)) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

# Persist each required command directory once, without replacing the user's other tools.
function Add-UserPath([string] $Directory, [switch] $First) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not $First -and $Directory -in ($userPath -split ';')) { return }
    $others = @($userPath -split ';' | Where-Object { $_ -and $_ -ne $Directory })
    $next = (@($Directory) + $others) -join ';'
    if ($userPath -cne $next) { [Environment]::SetEnvironmentVariable('Path', $next, 'User') }
}

# Resolve the per-user known folder even before Windows has created it (new and redirected profiles).
function Install-PtbkStartMenuShortcuts([string] $NodePath, [string] $Prefix, [string] $Ptbk) {
    $programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs, [Environment+SpecialFolderOption]::DoNotVerify)
    if (-not $programs) { throw 'Windows could not resolve the current user Start menu Programs folder.' }
    $menu = Join-Path $programs 'Promptbook'
    [IO.Directory]::CreateDirectory($menu) | Out-Null
    $launcher = Join-Path $script:LogDirectory 'launch.ps1'
    $launchLines = @(
        ('$env:PATH = ' + (ConvertTo-PowerShellLiteral ((Split-Path $NodePath) + ';' + $Prefix + ';')) + ' + $env:PATH'),
        'Set-Location -LiteralPath $env:USERPROFILE',
        ('& ' + (ConvertTo-PowerShellLiteral $Ptbk))
    )
    Set-Content -LiteralPath $launcher -Value $launchLines -Encoding UTF8
    $shell = New-Object -ComObject WScript.Shell
    foreach ($name in @('Promptbook terminal', 'ptbk')) {
        $shortcut = $shell.CreateShortcut((Join-Path $menu ($name + '.lnk')))
        $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $shortcut.Arguments = '-NoExit -NoProfile -ExecutionPolicy Bypass -File "' + $launcher + '"'
        $shortcut.WorkingDirectory = $env:USERPROFILE
        $shortcut.IconLocation = (Join-Path $script:LogDirectory 'promptbook.ico')
        $shortcut.Save()
    }
}

# The desktop belongs to the signed-in user. An elevated Setup lets Explorer open it, so neither the administrator rights
# nor the restrictions of Setup reach the client and the programs started in it.
function Start-DesktopClient([string] $Path) {
    $principal = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"' + $Path + '"') | Out-Null
    } else { Start-Process -FilePath $Path | Out-Null }
}

function Install-GitFromGitForWindows {
    # The official Git for Windows installer, verified against the checksum table of its GitHub release.
    $release = Invoke-RestMethod -UseBasicParsing -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers @{ 'User-Agent' = 'promptbook-installer' }
    $asset = $release.assets | Where-Object { $_.name -match '^Git-[\d.]+-64-bit\.exe$' } | Select-Object -First 1
    if (-not $asset) { throw 'The Git for Windows release has no 64-bit installer.' }
    $match = [regex]::Match([string] $release.body, [regex]::Escape($asset.name) + '\s*\|\s*([0-9a-fA-F]{64})')
    if (-not $match.Success) { throw 'The Git for Windows release does not publish a checksum for its installer.' }
    $installer = Get-VerifiedDownload $asset.browser_download_url $match.Groups[1].Value $asset.name
    Write-Detail 'Installing Git (Windows may ask for permission)...'
    $process = Start-Process -FilePath $installer -ArgumentList @('/VERYSILENT', '/NORESTART', '/SP-', '/SUPPRESSMSGBOXES') -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "The Git installer exited with $($process.ExitCode)." }
}

function Test-ValidFolderName([string] $Name) {
    if (-not $Name -or $Name.Trim() -ne $Name -or $Name.EndsWith('.')) { return $false }
    if ($Name -eq '.' -or $Name -eq '..') { return $false }
    if ($Name.IndexOfAny([System.IO.Path]::GetInvalidFileNameChars()) -ge 0) { return $false }
    if ($Name -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$') { return $false }
    return $true
}

function ConvertTo-PowerShellLiteral([string] $Text) {
    return "'" + $Text.Replace("'", "''") + "'"
}

# Read-only discovery: a file or unavailable link cannot be a directory ancestor. Never remove it.
function Get-DirectoryBlocker([string] $Path) {
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
        try {
            $attributes = [IO.File]::GetAttributes($current)
            if (($attributes -band [IO.FileAttributes]::Directory) -eq 0 -or -not [IO.Directory]::Exists($current)) { return $current }
            return ''
        } catch {
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [IO.FileNotFoundException] -and $cause -isnot [IO.DirectoryNotFoundException]) { throw }
        }
        $parent = [IO.Path]::GetDirectoryName($current)
        if ($parent -eq $current) { break }
        $current = $parent
    }
    return ''
}

# Match the CLI's home-based default policy. Only an implicit default may use another safe sibling.
# Reserve npm's extensionless ptbk launcher even before npm creates it (a custom global prefix may be home).
function Get-DefaultProjectsRoot([string] $HomeDirectory, [string] $NpmPrefix = '') {
    $preferred = [IO.Path]::Combine([IO.Path]::Combine($HomeDirectory, 'ptbk'), 'project')
    $reserved = if ($NpmPrefix) { [IO.Path]::GetFullPath([IO.Path]::Combine($NpmPrefix, 'ptbk')) } else { '' }
    $reason = ''
    foreach ($index in 0..99) {
        $candidate = if ($index -eq 0) { $preferred } elseif ($index -eq 1) { [IO.Path]::Combine($HomeDirectory, 'ptbk-projects') } else { [IO.Path]::Combine($HomeDirectory, "ptbk-projects-$index") }
        $blocker = Get-DirectoryBlocker $candidate
        if (-not $blocker -and $reserved -and ($candidate.Equals($reserved, [StringComparison]::OrdinalIgnoreCase) -or $candidate.StartsWith($reserved + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase))) { $blocker = $reserved }
        if (-not $blocker) { return @{ Root = $candidate; Reason = $reason } }
        if ($index -eq 0) { $reason = "The usual projects location is blocked or reserved by a file at $blocker. Existing files are kept." }
    }
    throw 'No available home-based projects location was found. Choose a projects folder explicitly.'
}

# npm itself resolves its configuration; do not parse credential-bearing .npmrc files.
function Get-GlobalNpmPrefix($NpmTool) {
    if (-not $NpmTool -or -not $NpmTool.Usable) { return '' }
    $global:LASTEXITCODE = 0
    $prefix = ([string] (Invoke-Native { & $NpmTool.Path prefix --global 2>$null })).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $prefix) { throw 'The npm global installation folder could not be determined.' }
    return [IO.Path]::GetFullPath($prefix)
}

# Record every existing ancestor's type so a file, inaccessible directory or broken link is diagnosable.
function Write-ProjectPathDiagnostics([string] $Path) {
    $current = $Path
    while ($current) {
        try {
            $attributes = [IO.File]::GetAttributes($current)
            Write-Log "PATH $current | $attributes"
        } catch {
            Write-Log "PATH $current | $($_.Exception.GetBaseException().Message)"
        }
        $parent = [IO.Path]::GetDirectoryName($current)
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

# Use .NET filesystem operations throughout: literal Unicode paths and all missing parents, independent of
# PowerShell provider wildcard handling. CreateNew never replaces a file, including the writability probe.
function Assert-WritableDirectory([string] $Path) {
    Write-ProjectPathDiagnostics $Path
    [IO.Directory]::CreateDirectory($Path) | Out-Null
    $probe = [IO.Path]::Combine($Path, ('.ptbk-write-test-' + [guid]::NewGuid().ToString('N')))
    $stream = $null
    $created = $false
    try {
        $stream = [IO.File]::Open($probe, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $created = $true
        $stream.WriteByte(0)
        $stream.Flush()
    } finally {
        if ($null -ne $stream) { $stream.Dispose() }
        if ($created) { [IO.File]::Delete($probe) }
    }
}

# The same preflight is used by Setup before installation and by unattended/repeated bootstrap runs.
# It creates only the ordinary root; the first project is created after required software is verified.
function Get-ProjectDestination {
    $script:CurrentStage = 'Projects folder'
    if ([string]::IsNullOrWhiteSpace($ProjectsRoot)) { throw 'Choose a projects folder.' }
    $root = [IO.Path]::GetFullPath($ProjectsRoot)
    $script:CurrentStage = 'Project name'
    if (-not (Test-ValidFolderName $ProjectName)) { throw "'$ProjectName' is not a valid Windows folder name. Choose a plain folder name without reserved names or a trailing dot." }
    $target = [IO.Path]::Combine($root, $ProjectName)
    $rootPrefix = $root.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not [IO.Path]::GetFullPath($target).StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) { throw "'$ProjectName' points outside $root." }
    $script:CurrentStage = 'Projects folder'
    if (-not $Plan) {
        $blocker = Get-DirectoryBlocker $root
        if ($blocker) { Write-ProjectPathDiagnostics $root; throw "$blocker is a file or unavailable link, not a projects directory. Nothing in it was changed." }
        $probeRoot = $root
        # Before npm's prefix is known, do not create a directory where npm may need its ptbk launcher.
        if ($script:DeferProjectsRootCreation) {
            while (-not [IO.Directory]::Exists($probeRoot)) {
                $parent = [IO.Path]::GetDirectoryName($probeRoot)
                if (-not $parent -or $parent -eq $probeRoot) { throw "The parent drive or share of $root is unavailable. Choose another projects folder." }
                $probeRoot = $parent
            }
        }
        Assert-WritableDirectory $probeRoot
    }
    $script:CurrentStage = 'Project folder'
    if ([IO.File]::Exists($target)) { throw "$target is a file. Choose another project name; the file was kept." }
    if ([IO.Directory]::Exists($target)) {
        if (([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "$target is a directory link. Choose an ordinary project folder inside the projects root." }
        if (@([IO.Directory]::EnumerateFileSystemEntries($target)).Count -gt 0) { throw "$target already exists and is not empty; nothing in it was changed. Choose another project name, or resume it with ptbk init." }
        if (-not $Plan) { Assert-WritableDirectory $target }
    }
    return @{ Root = $root; Target = $target }
}

# Preserve unexpected PowerShell/.NET failures as actionable installer results, too.
trap {
    Write-Log "Unexpected error at line $($_.InvocationInfo.ScriptLineNumber): $($_.Exception.Message)"
    Stop-Bootstrap 5 $script:CurrentStage $_.Exception.Message 'Review the diagnostics and click Retry.'
}

# Folder problems are found before downloading or changing any software. Skipping a project needs no root.
Update-SessionPath
$defaultRuntime = $null
if ($script:AutomaticProjectsRoot -and -not $SkipProject) {
    $defaultRuntime = Get-NodeRuntime
    $choice = Get-DefaultProjectsRoot $env:USERPROFILE (Get-GlobalNpmPrefix $defaultRuntime.Npm)
    $ProjectsRoot = $choice.Root
    $script:DefaultProjectsRootReason = $choice.Reason
}
$destination = $null
if (-not $DetectOnly -and -not $SkipProject) {
    try { $destination = Get-ProjectDestination }
    catch {
        Write-Log $_.Exception.ToString()
        Stop-Bootstrap 4 $script:CurrentStage ($_.Exception.GetBaseException().Message) 'Choose a writable projects folder or another project name, then retry.'
    }
}
if ($ValidateProjectsOnly) {
    Write-InstallerResult 0 'Project destination checked' 'The selected destination is available.' ''
    if ($destination) { Write-InstallerData $DetectionFile 'Destination' @{ Root = $destination.Root; Target = $destination.Target } }
    exit 0
}

if ($DetectOnly) {
    $script:CurrentStage = 'Checking required software'
    if (-not $DetectionFile) { throw 'Detection requires -DetectionFile.' }
    $runtime = if ($defaultRuntime) { $defaultRuntime } else { Get-NodeRuntime }
    $gitTool = Get-Tool 'git' @('--version')
    $choice = if ($SkipProject) { @{ Root = ''; Reason = '' } } else { Get-DefaultProjectsRoot $env:USERPROFILE (Get-GlobalNpmPrefix $runtime.Npm) }
    Write-InstallerData $DetectionFile 'Prerequisites' @{
        NodeReady = [int] $runtime.Ready
        NodeVersion = if ($runtime.Node) { [string] $runtime.Node.Version } else { '' }
        NpmVersion = if ($runtime.Npm) { [string] $runtime.Npm.Version } else { '' }
        GitReady = [int] [bool] ($gitTool -and $gitTool.Usable)
        GitVersion = if ($gitTool) { [string] $gitTool.Version } else { '' }
        GitNeedsRepair = [int] [bool] ($gitTool -and -not $gitTool.Usable)
        DefaultProjectsRoot = $choice.Root
        DefaultProjectsRootReason = $choice.Reason
    }
    Write-InstallerResult 0 'Checking required software' 'Required software checked.' ''
    exit 0
}

Write-Log "Promptbook bootstrap for ptbk $PromptbookVersion (plan: $Plan, skip project: $SkipProject)"
Write-Host "Promptbook $PromptbookVersion - preparing your computer" -ForegroundColor White
if ($SkipProject) { Write-Host 'This installs Promptbook and its required software.' }
else { Write-Host 'This installs what ptbk needs, then opens the setup assistant (ptbk init) in a terminal.' }
Write-Host ''

# 1. Reuse compatible Node and npm, otherwise prepare a private runtime.
Write-Step 'Node.js and npm'
$runtime = Get-NodeRuntime
$node = $runtime.Node
$npm = $runtime.Npm
if (-not $runtime.Ready) {
    if ($Plan) { Write-Detail 'PLAN: prepare a verified per-user Node.js 22 runtime including npm; existing Node.js stays unchanged.' }
    else {
        try { Install-NodeFromNodejsOrg } catch { Stop-Bootstrap 5 'Node.js installation' $_.Exception.Message 'Check the network connection and click Retry.' }
        $node = Get-Tool 'node.exe' @('--version')
        $npm = Get-Tool 'npm.cmd' @('--version')
        if (-not $node -or -not $node.Usable -or -not (Test-NodeCompatible $node.Version) -or -not $npm -or -not $npm.Usable -or $npm.Version.Major -lt 10) {
            Stop-Bootstrap 5 'Node.js installation' 'The prepared Node.js and npm could not be verified.' 'Click Retry.'
        }
    }
}
if ($node) { Write-Detail "Node.js $($node.Version) at $($node.Path)" }
if ($npm) { Write-Detail "npm $($npm.Version)" }

# 2. Git (reused when present; the installer never configures a Git identity or requires a GitHub account).
Write-Step 'Git'
$gitTool = Get-Tool 'git' @('--version')
if ($gitTool -and -not $gitTool.Usable) { Stop-Bootstrap 5 'Git verification' "Git at $($gitTool.Path) does not run." 'Repair or reinstall Git, then click Retry.' }
if (-not $gitTool) {
    if ($Plan) { Write-Detail 'PLAN: Git is missing and would be installed (winget Git.Git, else the verified Git for Windows installer).' }
    else {
        try {
            if (-not (Install-WithWinget 'Git.Git' 'Git')) { Install-GitFromGitForWindows }
        } catch { Stop-Bootstrap 5 'Git installation' $_.Exception.Message 'Check the network connection and click Retry (installed tools are reused).' }
        Update-SessionPath
        $gitTool = Get-Tool 'git' @('--version')
        if (-not $gitTool -or -not $gitTool.Usable) { Stop-Bootstrap 5 'Git installation' 'Git is still not available after its installation.' 'Click Retry.' }
    }
}
if ($gitTool) { Write-Detail "Git $($gitTool.Version) at $($gitTool.Path)" }

# 3. Make the exact advertised package available to both Windows shells through one managed launcher.
if ($script:AutomaticProjectsRoot -and -not $SkipProject) {
    $choice = Get-DefaultProjectsRoot $env:USERPROFILE (Get-GlobalNpmPrefix $npm)
    $ProjectsRoot = $choice.Root
    $script:DefaultProjectsRootReason = $choice.Reason
    if ($choice.Reason) { Write-Detail "$($choice.Reason) Using $ProjectsRoot" }
}
Write-Step "Promptbook CLI ptbk $PromptbookVersion"
$spec = if ($PackageSpec) { $PackageSpec } else { "ptbk@$PromptbookVersion" }
$launcherDirectory = Join-Path $script:ManagedRoot 'bin'
$ptbk = Join-Path $launcherDirectory 'ptbk.cmd'
if ($Plan) { Write-Detail "PLAN: install $spec in the shared Windows CLI store" }
else {
    if ($PromptbookVersion -cnotmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') { throw 'The installer requires a released version number.' }
    $lock = Open-ManagedInstallLock $script:ManagedRoot
    try {
        $installed = $null
        if ([IO.File]::Exists($ptbk)) {
            $current = Read-PtbkVersion $ptbk @('--version')
            $installed = $current.Version
            if (-not $installed) { Write-Log "The existing launcher does not report its version: $(Format-PtbkVersionCheck $current)" }
        }
        if ($installed -and $installed -ne $PromptbookVersion -and -not $AllowPtbkReplacement) {
            Stop-Bootstrap 3 'ptbk version' "The Windows launcher selects ptbk $installed; this installer provides ptbk $PromptbookVersion." 'Confirm the launcher change in the installer (or run it with -AllowPtbkReplacement). Existing projects keep their installations.'
        }
        $prefix = Install-ManagedPtbk $script:ManagedRoot $node.Path $npm.Path $spec $PromptbookVersion
        Publish-ManagedPtbkLauncher $script:ManagedRoot $node.Path $prefix
        $check = Read-PtbkVersion $ptbk @('--version')
        if ($check.Version -cne $PromptbookVersion) {
            # Tell a failing launcher from a failing Node.js or CLI behind it. Option values are never logged.
            $direct = Read-PtbkVersion $node.Path @((Join-Path $prefix $script:ManagedCliEntry), '--version')
            Write-Log "Direct check of the same CLI with $($node.Path): $(Format-PtbkVersionCheck $direct)"
            Write-Log "NODE_OPTIONS is set: $([bool] $env:NODE_OPTIONS)"
            Stop-Bootstrap 5 'ptbk verification' "$ptbk did not report ptbk $PromptbookVersion ($(Format-PtbkVersionCheck $check))." 'Click Retry.'
        }
        Write-Detail "Verified $ptbk ($PromptbookVersion)"
    } finally { $lock.Dispose() }
    Add-UserPath $launcherDirectory -First
    $env:PATH = $launcherDirectory + [IO.Path]::PathSeparator + $env:PATH
    $script:CurrentStage = 'Start menu shortcuts'
    Install-PtbkStartMenuShortcuts $node.Path $launcherDirectory $ptbk
}

# The desktop is a separate client of this verified system Node/CLI, never an embedded engine.
if ($DesktopPath) {
    if ($Plan) { Write-Detail "PLAN: configure the desktop client at $DesktopPath" }
    else {
        if (-not (Test-Path -LiteralPath $DesktopPath -PathType Leaf)) { Stop-Bootstrap 5 'Desktop installation' "The selected desktop executable is missing: $DesktopPath" 'Retry the installer with the desktop component selected.' }
        $installation = Join-Path $prefix 'node_modules\ptbk'
        if (-not (Test-Path -LiteralPath (Join-Path $installation 'bin\ptbk.js'))) { Stop-Bootstrap 5 'Desktop runtime' 'The verified CLI installation could not be located.' 'Retry the installer.' }
        $desktopDirectory = Join-Path $env:LOCALAPPDATA 'Promptbook\desktop'
        New-Item -ItemType Directory -Force -Path $desktopDirectory | Out-Null
        @{ installation = $installation; nodePath = $node.Path; env = @{ Path = $env:PATH } } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $desktopDirectory 'runtime.json') -Encoding UTF8
    }
}

if ($SkipProject) {
    if ($DesktopPath -and -not $Plan -and -not $NoLaunch) {
        try { Start-DesktopClient $DesktopPath }
        catch { Stop-Bootstrap 6 'Desktop handoff' $_.Exception.Message 'Open Promptbook from the Start menu, or retry.' }
    }
    Write-Host ''
    Write-Host 'Promptbook is installed. No project was created.' -ForegroundColor Green
    if ($DesktopPath) { Write-Host 'Open the Promptbook app to create or manage projects.' }
    else { Write-Host 'Open Promptbook terminal from the Start menu and run: ptbk init' }
    Write-Log 'Done: project skipped.'
    Write-InstallerResult 2 'Complete' 'Promptbook is installed. No project was created.' ''
    exit 2
}

# 4/5. Recheck after preparation; never hand off a missing, unwritable or newly nonempty destination.
Write-Step 'Projects folder'
try {
    $script:DeferProjectsRootCreation = $false
    $destination = Get-ProjectDestination
    $root = $destination.Root
    $target = $destination.Target
    if ($Plan) { Write-Detail "PLAN: use $root" } else { Write-Detail $root }
    Write-Step 'First project folder'
    if ($Plan) { Write-Detail "PLAN: create or reuse the empty folder $target" }
    else {
        $script:CurrentStage = 'Project folder'
        Assert-WritableDirectory $target
        if (@([IO.Directory]::EnumerateFileSystemEntries($target)).Count -gt 0) { throw "$target is no longer empty; nothing in it was changed." }
        Write-Detail "Prepared the empty folder $target"
    }
} catch {
    Write-Log $_.Exception.ToString()
    Stop-Bootstrap 4 $script:CurrentStage ($_.Exception.GetBaseException().Message) 'Choose a writable projects folder or another project name, then retry.'
}

# 6. Hand off to the ordinary interactive initializer in a visible terminal that stays open.
if ($DesktopPath) {
    Write-Step 'Opening the Promptbook desktop setup assistant'
    if ($Plan -or $NoLaunch) { Write-Detail "Desktop handoff prepared (not launched): $DesktopPath --init `"$target`""; Write-InstallerResult 0 'Complete' 'Desktop handoff prepared.' ''; exit 0 }
    try { Start-Process -FilePath $DesktopPath -ArgumentList @('--init', ('"' + $target + '"')) -WorkingDirectory $target | Out-Null }
    catch { Stop-Bootstrap 6 'Desktop handoff' $_.Exception.Message 'Open Promptbook from the Start menu, or retry.' }
    Write-Host 'Done. Promptbook is opening the same initializer in the desktop application.' -ForegroundColor Green
    Write-InstallerResult 0 'Complete' 'Promptbook is opening the setup assistant.' ''
    exit 0
}
Write-Step 'Opening the setup assistant (ptbk init)'
$display = "ptbk init --path ""$target"""
$command = "Set-Location -LiteralPath $(ConvertTo-PowerShellLiteral $target); Write-Host '> $($display.Replace("'", "''"))'; & $(ConvertTo-PowerShellLiteral $ptbk) init --path $(ConvertTo-PowerShellLiteral $target)"
if ($Plan -or $NoLaunch) {
    Write-Detail "Handoff command: $display"
    Write-Log "Handoff prepared (not launched): $command"
    Write-InstallerResult 0 'Complete' 'CLI handoff prepared.' ''
    exit 0
}
try {
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($command))
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-NoProfile', '-EncodedCommand', $encoded) -WorkingDirectory $target | Out-Null
} catch {
    Stop-Bootstrap 6 'Terminal handoff' "The terminal could not be opened: $($_.Exception.Message)" "Open a terminal in ""$target"" and run: ""$ptbk"" init --path ""$target"""
}
Write-Host ''
Write-Host 'Done. The setup assistant is running in the new terminal window.' -ForegroundColor Green
Write-Host "Project folder: $target"
Write-Log 'Done: handed off to ptbk init.'
Write-InstallerResult 0 'Complete' 'The setup assistant is running in the new terminal window.' ''
exit 0
