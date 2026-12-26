# Offline only. Example from the project root:
# .\mobile\android\create-station-qr.ps1 -Name 'Solar East' -Origin 'https://solar.example.org:9443' -OutFile .\east.png
[CmdletBinding(PositionalBinding=$false)]
param(
    [Parameter(Mandatory=$true)][string]$Name,
    [Parameter(Mandatory=$true)][string]$Origin,
    [Parameter(Mandatory=$true)][Alias('OutputPath')][string]$OutFile,
    [string]$JavaHome = $env:JAVA_HOME
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Reject URLs with credentials, fragments, paths or parameters before invoking any child process.
if ($Origin.Length -gt 320 -or $Origin -cnotmatch '\Ahttps://(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::[1-9][0-9]{0,4})?\z') {
    throw 'Use a pure HTTPS origin, e.g. https://solar.example.org:9443. No paths, credentials or parameters.'
}
if ($Name.Length -gt 80 -or $Name -notmatch '\A[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()#\u00b7\u2013\u2014\uff08\uff09-]*\z' -or
        $Name -match '(?:^|\s)(?:Bearer|Basic|token|password|access_token)\s|[A-Za-z0-9_-]{32,}') {
    throw 'Use a short public station name (1-80 characters). Never supply credentials.'
}
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
if ($outputPath -notmatch '\A[A-Za-z]:\\[^:]+\.png\z' -or
        !(Test-Path -LiteralPath (Split-Path $outputPath -Parent) -PathType Container)) {
    throw 'Choose a local PNG file in an existing directory.'
}
if (Test-Path -LiteralPath $outputPath) { throw 'Output already exists. Choose another file.' }

$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$tools = Join-Path $root '.qa/android-tools'
$zxing = Join-Path $tools 'zxing-core-3.5.3.jar'
if (!(Test-Path -LiteralPath $zxing -PathType Leaf) -or
        (Get-FileHash -LiteralPath $zxing).Hash -ne '8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82') {
    throw 'Missing or invalid local ZXing Core 3.5.3 cache. No downloads attempted.'
}
$localJdk = Join-Path $tools 'jdk-home.txt'
if (!$JavaHome -and (Test-Path -LiteralPath $localJdk)) { $JavaHome = [IO.File]::ReadAllText($localJdk).Trim() }
if (!$JavaHome) { $JavaHome = Split-Path (Split-Path (Get-Command javac.exe).Source -Parent) -Parent }
$work = Join-Path ([IO.Path]::GetTempPath()) ('hn-qr-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
try {
    $app = Join-Path $PSScriptRoot 'app/src/main/java/cn/huinengkj/monitor'
    $sources = @((Join-Path $PSScriptRoot 'CreateStationQr.java'), (Join-Path $app 'SiteQr.java'), (Join-Path $app 'StationPolicy.java'))
    & (Join-Path $JavaHome 'bin/javac.exe') -encoding UTF-8 --release 8 -Xlint:-options -classpath $zxing -d $work @sources
    if ($LASTEXITCODE) { throw 'Station QR tool compilation failed.' }
    & (Join-Path $JavaHome 'bin/java.exe') '-Djava.awt.headless=true' -cp "$work;$zxing" cn.huinengkj.monitor.CreateStationQr $Origin $Name.Trim() $outputPath
    if ($LASTEXITCODE) { throw 'Could not create the station PNG.' }
    Get-Item -LiteralPath $outputPath
} finally {
    if ((Split-Path $work -Parent) -eq ([IO.Path]::GetTempPath()).TrimEnd('\') -and
            (Split-Path $work -Leaf) -match '^hn-qr-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $work -Force -Recurse
    }
}
