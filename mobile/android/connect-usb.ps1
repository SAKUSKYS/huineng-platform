# Requires Android SDK Platform-Tools. Only operate on one explicitly selected USB device.
[CmdletBinding()]
param(
    [string]$Adb,
    [ValidateSet('power-room', 'solar-station', 'storage-station')]
    [string]$Project = 'power-room',
    [switch]$AllProjects,
    [switch]$Install,
    [switch]$Disconnect
)
$ErrorActionPreference = 'Stop'
if ($Install -and $Disconnect) { throw 'Choose -Install or -Disconnect.' }
if (!$Adb) {
    $exe = Get-Command adb.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($exe) { $Adb = $exe.Source }
    foreach ($sdk in @($env:ANDROID_SDK_ROOT, $env:ANDROID_HOME, "$env:LOCALAPPDATA\Android\Sdk", "$env:LOCALAPPDATA\Huineng\Android\Sdk")) {
        if (!$Adb -and $sdk -and (Test-Path -LiteralPath "$sdk\platform-tools\adb.exe" -PathType Leaf)) {
            $Adb = Join-Path $sdk 'platform-tools\adb.exe'
        }
    }
}
if (!$Adb -or !(Test-Path -LiteralPath $Adb -PathType Leaf)) {
    throw 'Provide -Adb with the path to adb.exe from https://developer.android.com/tools/releases/platform-tools'
}
function Invoke-UsbDevice([string[]]$Commands) {
    $result = & $Adb -d @Commands
    if ($LASTEXITCODE -ne 0) { throw 'ADB failed. Connect one Android device by USB and authorize this computer.' }
    return $result
}
if ((Invoke-UsbDevice @('get-state')) -ne 'device') { throw 'The USB device is not ready.' }
$stations = [ordered]@{ 'power-room'=18741; 'solar-station'=18751; 'storage-station'=18761 }
if ($AllProjects) {
    if ($Install -or $PSBoundParameters.ContainsKey('Project')) {
        throw 'Use -AllProjects without -Project or -Install.'
    }
    $ready = 0
    foreach ($name in $stations.Keys) {
        try {
            & $PSCommandPath -Adb $Adb -Project $name -Disconnect:$Disconnect
            $ready++
        } catch {
            Write-Warning ("{0} skipped. {1}" -f $name, $_.Exception.Message)
        }
    }
    if (!$ready) { throw 'No USB station processed. Check the local project services and USB debugging.' }
    Write-Output "USB stations processed $ready/$($stations.Count)"
    return
}
$number = $stations[$Project]
$port = "tcp:$number"
$existing = @(Invoke-UsbDevice @('reverse','--list')) | Where-Object { $_ -match "(?:^|\s)$port\s+" }
if ($existing -and ($existing -notmatch "(?:^|\s)$port\s+$port\s*$")) {
    throw 'The device port already has a different mapping.'
}
if ($Disconnect) {
    if ($existing) { Invoke-UsbDevice @('reverse','--remove',$port) }
    Write-Output "Disconnected $Project ($port)."
    return
}
$station = "http://127.0.0.1:$number"
$session = Invoke-RestMethod -Uri "$station/api/session" -TimeoutSec 4 -MaximumRedirection 0
if ($session.mode -ne 'demo') { throw 'USB preview requires a simulated project in demo mode.' }
$snapshot = Invoke-RestMethod -Uri "$station/api/telemetry" -TimeoutSec 4 -MaximumRedirection 0
if ($snapshot.site.projectId -ne $Project -or $snapshot.source -ne 'simulation') {
    throw "Local port $number does not serve the simulated $Project project."
}
if ($Install) {
    $root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
    $apk = Join-Path $root '.qa\android\huineng-debug.apk'
    if (!(Test-Path -LiteralPath $apk -PathType Leaf)) { throw 'Build the debug APK first.' }
    Invoke-UsbDevice @('install','-r',$apk)
}
if (!$existing) {
    Invoke-UsbDevice @('reverse','--no-rebind',$port,$port)
}
Write-Output "Select $Project in the app ($station). Disconnect with -Project $Project -Disconnect."
