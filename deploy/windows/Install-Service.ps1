# Windows PowerShell 5.1+, run from a trusted checkout/package in an elevated console.
# The project must already be initialized and stopped under its dedicated service account.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)][string]$ProjectPath,
    [ValidateSet('Install', 'Remove')][string]$Action = 'Install',
    [System.Management.Automation.PSCredential]$Credential
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this installer as an administrator. The service itself must run as a separate non-administrator account.'
}

$root = (Resolve-Path -LiteralPath $ProjectPath).ProviderPath.TrimEnd('\')
if ($root -notmatch '^[A-Za-z]:\\' -or -not (Test-Path -LiteralPath (Join-Path $root 'ptbk.json') -PathType Leaf)) {
    throw 'Select an initialized project on a local disk (not a mapped or UNC drive).'
}
$runtime = Join-Path $root '.ptbk\service'
$launchFile = Join-Path $runtime 'launch.json'
$marker = Join-Path $runtime 'windows-service.txt'
$launch = Get-Content -LiteralPath $launchFile -Raw | ConvertFrom-Json
if ($launch.projectRoot -ine $root) { throw 'Saved project path differs. Use its canonical initialized path.' }
# Match Node's stable SHA-256 over the canonical, case-preserving project root.
$hash = [Security.Cryptography.SHA256]::Create()
try { $suffix = ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$launch.projectRoot)))).Replace('-', '').Substring(0, 12).ToLowerInvariant() }
finally { $hash.Dispose() }
$name = "ptbk-service-$suffix"
$directory = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) "Promptbook-$name"
$exe = Join-Path $directory 'PromptbookService.exe'
$existing = Get-Service -Name $name -ErrorAction SilentlyContinue
$installedMarker = if (Test-Path -LiteralPath $marker) { (Get-Content -LiteralPath $marker -Raw).Trim() } else { $null }
if ($installedMarker -and $installedMarker -cne $name) { throw 'Unexpected Windows Service marker; investigate before changing anything.' }

if ($Action -eq 'Remove') {
    if (-not $installedMarker -or -not $existing) { throw 'No matching complete service registration. Investigate partial registration manually.' }
    if ($existing.Status -ne 'Stopped') { throw "Stop-Service -Name '$name' first; removal never stops a running engine." }
    $registered = Get-CimInstance Win32_Service -Filter "Name='$name'"
    if (-not $registered.PathName.StartsWith(('"' + $exe + '" '), [StringComparison]::OrdinalIgnoreCase)) { throw 'Service executable does not match this installer.' }
    if (-not $PSCmdlet.ShouldProcess($name, 'Remove stopped service and project registration')) { return }
    $existing.Dispose()
    & "$env:SystemRoot\System32\sc.exe" delete $name
    if ($LASTEXITCODE -ne 0) { throw 'SCM deletion failed; marker preserved.' }
    if (Get-Service -Name $name -ErrorAction SilentlyContinue) { throw 'Service is pending deletion; close Services consoles and verify removal before manually removing the marker.' }
    Remove-Item -LiteralPath $marker
    Remove-Item -LiteralPath $exe
    Remove-Item -LiteralPath $directory
    Write-Output "Removed $name. Project and Wallet data are unchanged."
    return
}

if ($existing -or $installedMarker -or (Test-Path -LiteralPath $directory)) {
    throw 'Registration or service installation directory already exists. Do not overwrite or create a duplicate.'
}
if ($launch.persistent -ne $true -or $launch.intentionallyStopped -ne $true) {
    throw 'First start this persistent project and deliberately stop it under the intended service account.'
}
if (Test-Path -LiteralPath (Join-Path $runtime 'process.json')) {
    throw 'A process record remains. Verify the project is fully stopped before installation.'
}
if (-not $Credential) { throw 'Supply -Credential (Get-Credential) for the dedicated non-administrator project account.' }

# Disallow built-in/system/service accounts and the current elevated installer identity.
$account = New-Object Security.Principal.NTAccount($Credential.UserName)
$sid = $account.Translate([Security.Principal.SecurityIdentifier])
if ($sid.Value -eq $identity.User.Value -or $sid.Value -notmatch '^S-1-5-21-' -or $sid.Value -match '-500$') {
    throw 'Use an explicitly provisioned dedicated, non-administrator local or domain user.'
}
$admins = Get-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]'S-1-5-32-544')
if ($admins | Where-Object { $_.SID.Value -eq $sid.Value }) { throw 'The service account is a local administrator.' }

# The initialization must have happened under this same user, not under the administrator.
$profile = Get-CimInstance Win32_UserProfile -Filter "SID='$($sid.Value)'"
if (-not $profile -or -not $launch.env.USERPROFILE -or $profile.LocalPath -ine $launch.env.USERPROFILE) {
    throw 'Saved launch profile does not match the service account. Initialize and stop as that account first.'
}

$node = [string]$launch.nodePath
$entry = Join-Path ([string]$launch.installation) 'bin\ptbk.js'
foreach ($file in @($node, $entry)) {
    if ($file -notmatch '^[A-Za-z]:\\' -or -not (Test-Path -LiteralPath $file -PathType Leaf) -or $file.Contains('"')) { throw 'Pinned local Node or engine path is unavailable.' }
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'PromptbookService.cs'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw '64-bit .NET Framework 4.x C# compiler is required.' }
if (-not $PSCmdlet.ShouldProcess($name, 'Install automatic Windows Service')) { return }

# Program Files inherits its administrator-controlled ACL. Never execute a service
# binary from a writable project folder or put a password on an sc.exe command line.
$created = $false
New-Item -ItemType Directory -Path $directory | Out-Null
try {
    & $compiler /nologo /target:exe /platform:anycpu /reference:System.ServiceProcess.dll "/out:$exe" $source
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Windows Service compilation failed.' }
    $binaryPath = '"' + $exe + '" "' + $name + '" "' + $node + '" "' + $entry + '" "' + $root + '"'
    New-Service -Name $name -BinaryPathName $binaryPath -DisplayName "Promptbook ($suffix)" -Description 'Promptbook project engine (explicit Windows Server mode)' -StartupType Manual -Credential $Credential | Out-Null
    $created = $true
    Set-Content -LiteralPath $marker -Value $name -Encoding Ascii -NoNewline
    Set-Service -Name $name -StartupType Automatic
} catch {
    # Never leave automatic startup enabled for a partially installed service.
    if ($created) {
        Set-Service -Name $name -StartupType Disabled -ErrorAction SilentlyContinue
        & "$env:SystemRoot\System32\sc.exe" delete $name | Out-Null
    }
    if (-not (Get-Service -Name $name -ErrorAction SilentlyContinue)) {
        if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker }
        if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe }
        Remove-Item -LiteralPath $directory
    }
    throw
}
Write-Output "Installed $name (Automatic; not started). Verify its account and permissions, then Start-Service -Name '$name'."
