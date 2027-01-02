# Run the compiled installer as a real Windows user without administrator rights. Junctions made by an administrator are
# trusted by Windows, so the other installer checks of an elevated CI runner cannot notice a launcher which fails for
# ordinary users (the published 0.121.1-1). Creates and removes its own local user; only for disposable CI machines.
param(
    [Parameter(Mandatory = $true)][string] $Installer,
    [Parameter(Mandatory = $true)][string] $Bootstrap,
    [Parameter(Mandatory = $true)][string] $Package,
    [Parameter(Mandatory = $true)][string] $Version,
    [switch] $AsUser
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2

$principal = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdministrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $AsUser) {
    if (-not $isAdministrator) { throw 'Creating the fixture user requires an elevated, disposable machine.' }
    $name = 'ptbk-fixture'
    $password = ConvertTo-SecureString ('Aa1!' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
    $work = Join-Path $env:SystemDrive ('ptbk-fixture-' + [guid]::NewGuid().ToString('N'))
    New-LocalUser -Name $name -Password $password -AccountNeverExpires | Out-Null
    try {
        # The built-in Users group; its name is localized.
        Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name
        [IO.Directory]::CreateDirectory($work) | Out-Null
        $files = @{}
        foreach ($entry in @{ Installer = $Installer; Bootstrap = $Bootstrap; Package = $Package; Script = $PSCommandPath }.GetEnumerator()) {
            $files[$entry.Key] = Join-Path $work ([IO.Path]::GetFileName($entry.Value))
            [IO.File]::Copy($entry.Value, $files[$entry.Key])
        }
        & icacls.exe $work /grant "${name}:(OI)(CI)M" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'The fixture user could not get access to its files.' }
        $output = Join-Path $work 'output.txt'
        $problem = Join-Path $work 'problem.txt'
        $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Installer "{1}" -Bootstrap "{2}" -Package "{3}" -Version "{4}" -AsUser' -f $files.Script, $files.Installer, $files.Bootstrap, $files.Package, $Version
        $credential = New-Object Management.Automation.PSCredential ("$env:COMPUTERNAME\$name", $password)
        $process = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList $arguments -Credential $credential -LoadUserProfile -WorkingDirectory $work -RedirectStandardOutput $output -RedirectStandardError $problem -PassThru
        # Without the opened handle Windows PowerShell 5.1 loses the exit code.
        $process.Handle | Out-Null
        $finished = $process.WaitForExit(15 * 60 * 1000)
        if (-not $finished) { $process.Kill() }
        foreach ($file in @($output, $problem)) { if (Test-Path -LiteralPath $file) { Get-Content -LiteralPath $file } }
        if (-not $finished) { throw 'The installation as an ordinary user did not finish in time.' }
        if ($process.ExitCode -ne 0) { throw "The installation as an ordinary user failed with exit code $($process.ExitCode)." }
    } finally {
        Remove-LocalUser -Name $name
    }
    exit 0
}

# From here on everything runs as the ordinary user, in that user's own new profile.
if ($isAdministrator) { throw 'The fixture user must not have administrator rights.' }
$env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
$env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
$env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
$env:TEMP = Join-Path $env:LOCALAPPDATA 'Temp'
$env:TMP = $env:TEMP
$env:PATH = [Environment]::GetEnvironmentVariable('Path', 'Machine')
[IO.Directory]::CreateDirectory($env:TEMP) | Out-Null
if (-not $env:LOCALAPPDATA.StartsWith($env:USERPROFILE, [StringComparison]::OrdinalIgnoreCase)) { throw "The fixture user has no own profile: $env:LOCALAPPDATA" }
Write-Output "Ordinary user $([Environment]::UserName): $env:LOCALAPPDATA"

$product = Join-Path $env:LOCALAPPDATA 'Promptbook'
$launcher = Join-Path $product 'terminal\bin\ptbk.cmd'

function Invoke-Setup([string] $Name, [string[]] $Options = @()) {
    $log = Join-Path $PSScriptRoot "$Name.log"
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/COMPONENTS=core,desktop', '/PrepareOnly=yes', ('/LOG="' + $log + '"')) + $Options
    $setup = Start-Process -FilePath $Installer -ArgumentList $arguments -PassThru
    $setup.Handle | Out-Null
    if (-not $setup.WaitForExit(5 * 60 * 1000)) { $setup.Kill(); Get-Content -LiteralPath $log; throw "$Name did not finish in time." }
    return @{ ExitCode = $setup.ExitCode; Log = [IO.File]::ReadAllText($log) }
}

# The candidate is not on npm yet: put it into this user's store, where Setup finds and reuses it.
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $Bootstrap -PromptbookVersion $Version -PackageSpec $Package -SkipProject -NoLaunch
if ($LASTEXITCODE -ne 2) { throw "Preparing the candidate exited with $LASTEXITCODE." }

# Control: with the mitigation this user's launcher must fail, otherwise a passing Setup below would prove nothing.
$guarded = Invoke-Setup 'guarded' @('/REDIRECTIONGUARD')
if ($guarded.ExitCode -eq 0) { throw 'This Windows follows the junctions of an ordinary user even with RedirectionGuard: the check has lost its meaning.' }
if ($guarded.Log -notmatch 'exit 448|untrusted mount point') { Write-Output $guarded.Log; throw 'The guarded Setup failed for another reason than the junctions.' }
Write-Output 'Control: RedirectionGuard blocks the junctions of this user.'

# The same Setup as a double click runs it. The second run repeats it over the finished installation.
foreach ($attempt in 1..2) {
    $setup = Invoke-Setup "setup-$attempt"
    if ($setup.ExitCode -ne 0) { Write-Output $setup.Log; throw "Setup $attempt exited with $($setup.ExitCode) for a user without administrator rights." }
    if ($setup.Log -notmatch 'Promptbook RedirectionGuard: not needed without administrator rights') { throw 'Setup did not decide about RedirectionGuard.' }
    $reported = @(& $launcher --version)
    if ($LASTEXITCODE -ne 0 -or $reported.Count -ne 1 -or $reported[0] -cne $Version) { throw "The managed launcher reported '$reported' (exit $LASTEXITCODE) instead of $Version." }
}
$runtime = [IO.File]::ReadAllText((Join-Path $product 'desktop\runtime.json')) | ConvertFrom-Json
$manifest = [IO.File]::ReadAllText((Join-Path $runtime.installation 'package.json')) | ConvertFrom-Json
if ($manifest.version -cne $Version) { throw "The desktop runtime is $($manifest.version) instead of $Version." }
if (-not (Test-Path -LiteralPath (Join-Path $product 'Installer\desktop\promptbook.exe') -PathType Leaf)) { throw 'The desktop was not installed.' }
Write-Output "An ordinary user installed Promptbook $Version, its launcher and its desktop."
exit 0
