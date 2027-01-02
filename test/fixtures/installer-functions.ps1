# Exercise the actual bootstrap helpers without installing a CLI or touching the user's persistent PATH.
param(
    [Parameter(Mandatory = $true)][string] $Bootstrap,
    [Parameter(Mandatory = $true)][string] $WorkDirectory,
    [ValidateSet('downloads', 'archive', 'reuse', 'live-node', 'permissions', 'launcher', 'shortcuts', 'verification')][string] $Mode,
    [string] $NodePath
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2
# An isolated PATH/profile must not leave Windows PowerShell 5.1's script-based Get-FileHash export undiscovered.
# Load the shell's own utility module before importing bootstrap helpers and overriding download commands.
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($Bootstrap, [ref] $tokens, [ref] $parseErrors)
if ($parseErrors) { throw ($parseErrors | Out-String) }
foreach ($definition in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
    . ([scriptblock]::Create($definition.Extent.Text))
}
$script:LogFile = Join-Path $WorkDirectory 'functions.log'
$IsolatedPath = $false
$script:ManagedCliEntry = 'node_modules\ptbk\bin\ptbk.js'

if ($Mode -eq 'shortcuts') {
    $script:LogDirectory = Join-Path $WorkDirectory 'installer'
    [IO.Directory]::CreateDirectory($script:LogDirectory) | Out-Null
    $programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs, [Environment+SpecialFolderOption]::DoNotVerify)
    if (-not $programs -or -not $programs.StartsWith($WorkDirectory, [StringComparison]::OrdinalIgnoreCase)) { throw "The fixture must own its known folder: $programs" }
    if ([IO.Directory]::Exists($programs)) { throw 'The fixture must begin without a Start menu Programs directory.' }
    $prefix = Join-Path $WorkDirectory 'npm'
    $ptbk = Join-Path $prefix 'ptbk.cmd'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($attempt in 1..2) {
        Install-PtbkStartMenuShortcuts $NodePath $prefix $ptbk
        $menu = Join-Path $programs 'Promptbook'
        if (@(Get-ChildItem -LiteralPath $menu).Count -ne 2) { throw 'Repeated setup must keep exactly two CLI shortcuts.' }
        foreach ($name in @('Promptbook terminal', 'ptbk')) {
            $shortcut = $shell.CreateShortcut((Join-Path $menu ($name + '.lnk')))
            if ($shortcut.TargetPath -ne (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')) { throw 'The shortcut must launch Windows PowerShell.' }
            if ($shortcut.WorkingDirectory -ne $env:USERPROFILE) { throw 'The shortcut must keep the literal user home.' }
            if ($shortcut.Arguments -notlike '*launch.ps1"') { throw 'The shortcut must use the prepared launcher.' }
        }
    }
    $launcher = Get-Content -LiteralPath (Join-Path $script:LogDirectory 'launch.ps1') -Raw
    if (-not $launcher.Contains((ConvertTo-PowerShellLiteral $ptbk))) { throw 'The launcher must invoke the verified CLI through a literal path.' }
    Write-Output 'Fresh profile Start menu shortcuts created and reused'
    exit 0
}

if ($Mode -eq 'verification') {
    $command = Join-Path $WorkDirectory 'command.cmd'
    $read = {
        param([string] $Body)
        [IO.File]::WriteAllText($command, "@echo off`r`n$Body`r`n")
        Read-PtbkVersion $command @('--version')
    }
    # Warnings on stderr do not hide the version.
    $check = & $read ">&2 echo a warning`r`necho 1.2.3-4"
    if ($check.Version -cne '1.2.3-4' -or $check.Problem -notlike '*a warning*') { throw "A warning must be kept next to the version: $($check | Out-String)" }

    # The right text with a failing exit code, several lines and no output at all are not a version.
    foreach ($body in @("echo 1.2.3-4`r`nexit /b 1", "echo 1.2.3-4`r`necho more", 'rem silent')) {
        $check = & $read $body
        if ($null -ne $check.Version) { throw "An unclear answer must be refused ($body): $($check | Out-String)" }
    }

    # The cause of a failure is readable in one bounded line, without credentials.
    $line = Format-PtbkVersionCheck (& $read ">&2 echo fixture is broken token=fixture-secret`r`nexit /b 448")
    if ($line -notlike "exit 448, stdout '', stderr 'fixture is broken token=*" -or $line -like '*fixture-secret*') { throw "The failure is not diagnosed safely: $line" }
    $line = Format-PtbkVersionCheck @{ ExitCode = 1; Output = 'x' * 5000; Problem = "first`r`nsecond" }
    if ($line.Length -gt 700 -or $line -notlike '*first second*') { throw "The diagnosis must stay one bounded line: $line" }

    # A program which cannot start has no exit code, even after an earlier successful one.
    $check = Read-PtbkVersion (Join-Path $WorkDirectory 'missing.cmd') @('--version')
    if ($null -ne $check.Version -or $null -ne $check.ExitCode -or -not $check.Problem) { throw "A missing command must be diagnosed: $($check | Out-String)" }
    Write-Output 'Version checks are diagnosed'
    exit 0
}

if ($Mode -eq 'launcher') {
    $root = Join-Path $WorkDirectory 'Promptbook terminal'
    $bin = Join-Path $root 'bin'
    $cmd = Join-Path $bin 'ptbk.cmd'
    $selector = Join-Path $bin 'ptbk-target'
    $bash = Join-Path $env:ProgramFiles 'Git\bin\bash.exe'
    if (-not [IO.File]::Exists($bash)) { throw 'The Windows installer check requires Git for Windows.' }
    $env:PTBK_TEST_BIN = $bin
    $env:PATH = $bin + ';' + $env:PATH
    $env:MSYS2_ARG_CONV_EXCL = '*'
    $bashCheck = Join-Path $WorkDirectory 'check.sh'
    $shellScript = @'
export PATH="$(cygpath -u "$PTBK_TEST_BIN"):$PATH"
ptbk --version "first & program"
'@
    [IO.File]::WriteAllText($bashCheck, ($shellScript -replace '\r?\n', "`n") + "`n", [Text.Encoding]::ASCII)
    $first = $null
    foreach ($number in 1..2) {
        $prefix = Join-Path $WorkDirectory "cli $number [literal] %PTBK_UNDEFINED_TEST% & ! ^"
        $entry = Join-Path $prefix 'node_modules\ptbk\bin\ptbk.js'
        [IO.Directory]::CreateDirectory((Split-Path -LiteralPath $entry)) | Out-Null
        [IO.File]::WriteAllText($entry, "console.log(JSON.stringify(['fixture-$number', ...process.argv.slice(2)]));")
        Publish-ManagedPtbkLauncher $root $NodePath $prefix
        $id = [IO.File]::ReadAllText($selector)
        if ($first -and $id -ceq $first) { throw 'Changing CLI versions kept the old selection.' }
        Publish-ManagedPtbkLauncher $root $NodePath $prefix
        if ([IO.File]::ReadAllText($selector) -cne $id) { throw 'The same installation should reuse its launcher and target.' }
        $windows = @(& $cmd --version 'first & program')
        if ($LASTEXITCODE -ne 0) { throw "PowerShell could not invoke the pinned CLI: $windows" }
        $gitBash = @(& $bash --noprofile --norc $bashCheck)
        if ($LASTEXITCODE -ne 0) { throw "Git Bash could not invoke the pinned CLI: $gitBash" }
        $expected = '["fixture-' + $number + '","--version","first & program"]'
        if ($windows.Count -ne 1 -or $windows[0] -cne $expected -or $gitBash.Count -ne 1 -or $gitBash[0] -cne $expected) {
            throw "Both shells must reach the same CLI with literal arguments: PowerShell=$windows; Git Bash=$gitBash"
        }
        $first = $id
    }
    if (@(Get-ChildItem -LiteralPath (Join-Path $root 'launchers') -Directory).Count -ne 2) { throw 'The older selection should stay available to existing projects.' }

    # A target which cannot be followed any more is kept and replaced by a working one, which repeated setups reuse.
    $unusable = [IO.File]::ReadAllText($selector)
    $link = Join-Path $root "launchers\$($unusable.Trim())\cli"
    [IO.Directory]::Delete($link)
    New-ManagedLauncherJunction (Split-Path $link) 'cli' (Join-Path $WorkDirectory 'missing cli')
    foreach ($attempt in 1..2) {
        Publish-ManagedPtbkLauncher $root $NodePath $prefix
        $windows = @(& $cmd --version 'first & program')
        if ($LASTEXITCODE -ne 0 -or $windows.Count -ne 1 -or $windows[0] -cne $expected) { throw "An unusable target was not replaced: $windows" }
    }
    if ([IO.File]::ReadAllText($selector) -ceq $unusable) { throw 'The unusable target is still selected.' }
    if (@(Get-ChildItem -LiteralPath (Join-Path $root 'launchers') -Directory).Count -ne 3) { throw 'The unusable target must be kept and replaced exactly once.' }
    Write-Output 'PowerShell and Git Bash use the same verified installer target'
    exit 0
}

if ($Mode -eq 'permissions') {
    # Resolve this shell's own security module explicitly under the fixture's isolated PATH/profile.
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
    $root = Join-Path $WorkDirectory 'write-denied'
    [IO.Directory]::CreateDirectory($root) | Out-Null
    $originalAcl = Get-Acl -LiteralPath $root
    $acl = Get-Acl -LiteralPath $root
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $deny = New-Object Security.AccessControl.FileSystemAccessRule($identity, [Security.AccessControl.FileSystemRights]::Write, [Security.AccessControl.AccessControlType]::Deny)
    $acl.AddAccessRule($deny)
    $result = Join-Path $WorkDirectory 'permission-result.ini'
    try {
        Set-Acl -LiteralPath $root -AclObject $acl
        $shell = (Get-Process -Id $PID).Path
        & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $Bootstrap -PromptbookVersion '0.0.0-test' -ProjectsRoot $root -ValidateProjectsOnly -ResultFile $result
        if ($LASTEXITCODE -ne 4) { throw "A denied write must be a project-folder failure, got $LASTEXITCODE." }
        $global:LASTEXITCODE = 0
    } finally {
        Set-Acl -LiteralPath $root -AclObject $originalAcl
    }
    if (Get-ChildItem -LiteralPath $root -Force) { throw 'A denied write left project or probe files behind.' }
    if (-not (Test-Path -LiteralPath $result)) { throw 'A denied write lost the installer result.' }
    Write-Output 'Denied folder writes produce actionable diagnostics without changing permissions or user content.'
    exit 0
}

if ($Mode -eq 'archive') {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $script:ArchiveName = 'node-v22.13.0-win-x64.zip'
    $script:ArchiveFixture = Join-Path $WorkDirectory $script:ArchiveName
    $source = Join-Path $WorkDirectory 'source'
    $runtimeName = [IO.Path]::GetFileNameWithoutExtension($script:ArchiveName)
    $payload = Join-Path $source $runtimeName
    [IO.Directory]::CreateDirectory($payload) | Out-Null
    [IO.File]::WriteAllText((Join-Path $payload 'node.exe'), 'fixture executable')
    [IO.File]::WriteAllText((Join-Path $payload 'npm.cmd'), 'fixture npm')
    [IO.Compression.ZipFile]::CreateFromDirectory($source, $script:ArchiveFixture)
    $script:ArchiveHash = (Get-FileHash -LiteralPath $script:ArchiveFixture -Algorithm SHA256).Hash
    $script:SelectedRuntime = ''
    function Invoke-WebRequest([switch] $UseBasicParsing, [string] $Uri, [string] $OutFile, [int] $TimeoutSec) {
        if (-not $OutFile) { return @{ Content = $script:ArchiveHash + '  ' + $script:ArchiveName } }
        [IO.File]::Copy($script:ArchiveFixture, $OutFile, $true)
    }
    function Add-UserPath([string] $Directory) { $script:SelectedRuntime = $Directory }
    Install-NodeFromNodejsOrg
    $first = $script:SelectedRuntime
    $sentinel = Join-Path $first 'keep.txt'
    [IO.File]::WriteAllText($sentinel, 'preserved')
    Install-NodeFromNodejsOrg
    if ($script:SelectedRuntime -eq $first) { throw 'An existing runtime must not be overwritten during repair.' }
    if ([IO.File]::ReadAllText($sentinel) -ne 'preserved') { throw 'Existing runtime content was changed.' }
    if (-not (Test-Path -LiteralPath (Join-Path $script:SelectedRuntime 'npm.cmd'))) { throw 'The archive was not extracted.' }
    if (Get-ChildItem -LiteralPath (Split-Path $first) -Directory -Force | Where-Object { $_.Name.StartsWith('.extract-') }) { throw 'An extraction directory was left behind.' }
    Write-Output 'Literal-path extraction and repair verified'
    exit 0
}

if ($Mode -eq 'downloads') {
    $script:Requests = 0
    $script:LastDownload = ''
    function Invoke-WebRequest([switch] $UseBasicParsing, [string] $Uri, [string] $OutFile, [int] $TimeoutSec) {
        $script:Requests++
        $script:LastDownload = $OutFile
        if ($script:Requests -eq 1) { throw 'Transient fixture connection error' }
        [IO.File]::WriteAllText($OutFile, 'verified fixture payload')
    }
    function Start-Sleep([int] $Seconds) { }
    $payload = Join-Path $WorkDirectory 'payload.txt'
    [IO.File]::WriteAllText($payload, 'verified fixture payload')
    $hash = (Get-FileHash -LiteralPath $payload -Algorithm SHA256).Hash
    $download = Get-VerifiedDownload 'https://example.invalid/runtime.zip' $hash 'runtime.zip'
    if ($script:Requests -ne 2 -or -not (Test-Path -LiteralPath $download)) { throw 'The transient download was not retried.' }
    $refused = $false
    try { Get-VerifiedDownload 'https://example.invalid/runtime.zip' ('0' * 64) 'runtime.zip' | Out-Null }
    catch { $refused = $_.Exception.Message -match 'SHA-256 verification' }
    if (-not $refused -or (Test-Path -LiteralPath $script:LastDownload)) { throw 'Corrupt content must be refused and removed.' }
    Write-Output 'Retry and checksum verified'
    exit 0
}

if ($Mode -eq 'live-node') {
    # Clean-machine coverage: download the official runtime without relying on the runner's Node/npm.
    # All installation files are private to the fixture; registry PATH writes are disabled.
    $env:LOCALAPPDATA = Join-Path $WorkDirectory 'local'
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
    function Add-UserPath([string] $Directory) { }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Install-NodeFromNodejsOrg
    # Simulate restarting setup from its original environment, before the PATH broadcast has arrived.
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
}

$runtime = Get-NodeRuntime
if (-not $runtime.Ready) { throw 'The private Node/npm runtime was not usable.' }
$expectedRoot = Join-Path $env:LOCALAPPDATA 'Promptbook\runtime'
if (-not $runtime.Node.Path.StartsWith($expectedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'The private runtime was not selected.' }
Write-Output 'Private runtime reused'
