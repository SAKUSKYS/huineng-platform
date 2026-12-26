# Windows PowerShell 5.1+. Use an existing AVD and local tools only.
[CmdletBinding()]
param(
    [string]$SdkRoot,
    [ValidatePattern('^[A-Za-z0-9_][A-Za-z0-9_.-]*$')][string]$Avd = 'Huineng_15',
    [ValidatePattern('^[A-Za-z0-9_]+$')][string]$Gpu = 'software',
    [switch]$Rebuild,
    [ValidateRange(1,1800)][int]$BootTimeoutSeconds = 300
)
$ErrorActionPreference = 'Stop'
$localAndroid = Join-Path $env:LOCALAPPDATA 'Huineng\Android'
$localAvd = Test-Path -LiteralPath "$localAndroid\avd\$Avd.ini" -PathType Leaf
$candidates = @($SdkRoot, $env:ANDROID_SDK_ROOT, $env:ANDROID_HOME, "$env:LOCALAPPDATA\Android\Sdk", "$localAndroid\Sdk")
if (!$SdkRoot) {
    if ($localAvd) { $candidates = @("$localAndroid\Sdk") + $candidates }
    $SdkRoot = $candidates | Where-Object {
        $_ -and (Test-Path -LiteralPath "$_\platform-tools\adb.exe" -PathType Leaf) -and
            (Test-Path -LiteralPath "$_\emulator\emulator.exe" -PathType Leaf)
    } | Select-Object -First 1
}
if (!$SdkRoot -or !(Test-Path -LiteralPath "$SdkRoot\platform-tools\adb.exe" -PathType Leaf) -or
    !(Test-Path -LiteralPath "$SdkRoot\emulator\emulator.exe" -PathType Leaf)) {
    throw 'Specify -SdkRoot with Android Emulator and Platform-Tools installed.'
}
$SdkRoot = (Get-Item -LiteralPath $SdkRoot).FullName
$adb = Join-Path $SdkRoot 'platform-tools\adb.exe'
$emulator = Join-Path $SdkRoot 'emulator\emulator.exe'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$apk = Join-Path $root '.qa\android\huineng-debug.apk'

if ($Rebuild -or !(Test-Path -LiteralPath $apk -PathType Leaf)) {
    # An emulator-only SDK cannot build APKs. Allow the project's cached standalone tools.
    $buildSdk = $candidates | Where-Object {
        $_ -and (Test-Path -LiteralPath "$_\platforms\android-35\android.jar") -and
            (Get-ChildItem -Directory -LiteralPath "$_\build-tools" -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and [version]$_.Name -ge [version]'35.0.0' })
    } | Select-Object -First 1
    $oldHome = $env:ANDROID_HOME
    try {
        $env:ANDROID_HOME = $null
        & "$PSScriptRoot\build-debug.ps1" -SdkRoot ([string]$buildSdk)
    } finally { $env:ANDROID_HOME = $oldHome }
    if (!(Test-Path -LiteralPath $apk -PathType Leaf)) { throw "Missing APK: $apk" }
}

# Bound individual adb calls as well as boot polling. A timeout stops only this client.
function Invoke-EmulatorAdb([string]$Command, [int]$Seconds = 10, [switch]$Probe) {
    $info = [Diagnostics.ProcessStartInfo]::new($adb, $Command)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($info)
    try {
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit($Seconds * 1000)) {
            $process.Kill()
            if ($Probe) { return }
            throw "Timed out: adb $Command"
        }
        if ($process.ExitCode) {
            if ($Probe) { return }
            throw "adb $Command failed. $($errors.Result) $($output.Result)"
        }
        return $output.Result.Trim()
    } finally { $process.Dispose() }
}

function Test-TargetAvd([string]$Serial) {
    $name = Invoke-EmulatorAdb "-s $Serial emu avd name" -Seconds 5 -Probe
    return ($name -split '\n')[0].Trim() -ceq $Avd
}

function Find-TargetAvd {
    $devices = Invoke-EmulatorAdb 'devices'
    foreach ($line in $devices -split '\r?\n') {
        if ($line -match '^(emulator-\d+)\s+') {
            $candidate = $Matches[1]
            if (Test-TargetAvd $candidate) { return $candidate }
        }
    }
}

$serial = Find-TargetAvd
if (!$serial) {
    $oldHome, $oldSdk, $oldAvd = $env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, $env:ANDROID_AVD_HOME
    try {
        $env:ANDROID_HOME = $env:ANDROID_SDK_ROOT = $SdkRoot
        if ($localAvd) { $env:ANDROID_AVD_HOME = "$localAndroid\avd" }
        $available = & $emulator -list-avds
        if ($LASTEXITCODE -or $available -cnotcontains $Avd) { throw "AVD '$Avd' not found. Specify -Avd with an existing virtual device." }
        Write-Host "Starting $Avd..."
        Start-Process -FilePath $emulator -WindowStyle Normal -ArgumentList @(
            '-avd', $Avd, '-netdelay', 'none', '-netspeed', 'full', '-no-snapshot', '-no-boot-anim', '-gpu', $Gpu
        )
    } finally {
        $env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, $env:ANDROID_AVD_HOME = $oldHome, $oldSdk, $oldAvd
    }
}

Write-Host "Waiting for Android on $Avd..."
$timer = [Diagnostics.Stopwatch]::StartNew()
while ($true) {
    if ($serial -and (Invoke-EmulatorAdb "-s $serial shell getprop sys.boot_completed" -Probe) -eq '1' -and
        (Test-TargetAvd $serial)) { break }
    if ($timer.Elapsed.TotalSeconds -ge $BootTimeoutSeconds) { throw "Timed out waiting for $Avd to boot." }
    Start-Sleep -Seconds 2
    $serial = Find-TargetAvd
}

Write-Host "Installing on $Avd ($serial)..."
$result = Invoke-EmulatorAdb "-s $serial install -r `"$apk`"" -Seconds 120
if ($result -notmatch '(?m)^Success\s*$') { throw "Installation failed. $result" }
if (!(Test-TargetAvd $serial)) { throw "Lost connection to $Avd." }
$result = Invoke-EmulatorAdb "-s $serial shell am start -W -n cn.huinengkj.monitor/.MainActivity" -Seconds 45
if ($result -notmatch '(?m)^Status: ok\s*$') { throw "Launch failed. $result" }
Write-Host "Huineng is open on $Avd ($serial)."
