# Windows, PowerShell 5.1+, JDK 17+. No Gradle daemon, adb or global installation.
# Use -FetchTools once for ZXing and, without Android SDK 35+, standalone tools.
[CmdletBinding()]
param(
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$SdkRoot = $env:ANDROID_SDK_ROOT,
    [switch]$FetchTools,
    [switch]$VerifyOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$mobile = Split-Path $PSScriptRoot -Parent
$qa = Join-Path (Split-Path $mobile -Parent) '.qa'
$tools = Join-Path $qa 'android-tools'
$apk = Join-Path $qa 'android/huineng-debug.apk'
$main = Join-Path $PSScriptRoot 'app/src/main'
$www = Join-Path $mobile 'www'
$localJdk = Join-Path $tools 'jdk-home.txt'
if (!$JavaHome -and (Test-Path -LiteralPath $localJdk)) { $JavaHome = [IO.File]::ReadAllText($localJdk).Trim() }
if (!$JavaHome) { $JavaHome = Split-Path (Split-Path (Get-Command javac.exe).Source -Parent) -Parent }
$java = Join-Path $JavaHome 'bin/java.exe'
$helper = Join-Path $PSScriptRoot 'DebugSigner.java'
if (!$SdkRoot) { $SdkRoot = $env:ANDROID_HOME }
if ($VerifyOnly -and $FetchTools) { throw 'Verification does not install tools.' }

function Invoke-AndroidCommand([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE) { throw "$Exe failed with exit code $LASTEXITCODE" }
}
function Confirm-ToolFile([string]$Name, [string]$Hash, [string]$Uri) {
    $path = Join-Path $tools $Name
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        if (!$FetchTools -or !$Uri) { throw "Missing $Name. Use -FetchTools or supply -SdkRoot." }
        $null = New-Item -ItemType Directory -Force -Path $tools
        Write-Host "Fetching $Name"
        $download = Join-Path $tools ([guid]::NewGuid().ToString('N') + '.partial')
        try {
            $ProgressPreference = 'SilentlyContinue'
            Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $download
            if ((Get-FileHash -LiteralPath $download).Hash -ne $Hash) { throw "Checksum mismatch for $Name" }
            [IO.File]::Move($download, $path)
        } finally {
            if (Test-Path -LiteralPath $download) { Remove-Item -LiteralPath $download }
        }
    }
    if ((Get-FileHash -LiteralPath $path).Hash -ne $Hash) { throw "Checksum mismatch for $Name" }
}

$zxing = Join-Path $tools 'zxing-core-3.5.3.jar'
if (!$VerifyOnly) {
    Confirm-ToolFile zxing-core-3.5.3.jar '8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82' 'https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar'
}
if ($SdkRoot) {
    $platform = Join-Path $SdkRoot 'platforms/android-35/android.jar'
    $buildTools = Get-ChildItem -Directory -LiteralPath (Join-Path $SdkRoot 'build-tools') |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and [version]$_.Name -ge [version]'35.0.0' } |
        Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
    if (!$buildTools) { throw 'Android SDK Build Tools 35+ required.' }
    $aapt = Join-Path $buildTools.FullName 'aapt2.exe'
    $dexer = Join-Path $buildTools.FullName 'lib/d8.jar'
    $signer = Join-Path $buildTools.FullName 'lib/apksigner.jar'
    $align = Join-Path $buildTools.FullName 'zipalign.exe'
} else {
    $google = 'https://dl.google.com/dl/android/maven2/com/android/tools'
    $central = 'https://repo.maven.apache.org/maven2/org/robolectric/android-all'
    $aapt = Join-Path $tools 'aapt2.exe'
    $dexer = Join-Path $tools 'r8.jar'
    $signer = Join-Path $tools 'apksig.jar'
    $platform = Join-Path $tools 'android.jar'
    if (!(Test-Path -LiteralPath $aapt) -and $FetchTools) {
        Confirm-ToolFile aapt2.jar '9406af8e4742da01e4ce65773e23bda40ed5f599917b38cacc261c9ba0952331' "$google/build/aapt2/8.7.3-12006047/aapt2-8.7.3-12006047-windows.jar"
        $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $tools 'aapt2.jar'))
        try { [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('aapt2.exe'), $aapt) }
        finally { $zip.Dispose() }
    }
    Confirm-ToolFile aapt2.exe 'f50f50225413b5cbef6cd0e662c91b0023eb9e0063656c9970ff8f63fe4100e7' ''
    Confirm-ToolFile apksig.jar 'c070ed1394629d74641aa0906f60b2ffa1ee77e6366a1f93437f59717b1aeb89' "$google/build/apksig/8.7.3/apksig-8.7.3.jar"
    if (!$VerifyOnly) {
        Confirm-ToolFile r8.jar '58366f77067207c39a17d469de7b05701d2877212a9c55201bcb0af43e59e903' "$google/r8/8.7.18/r8-8.7.18.jar"
        # Android 15 framework classes and resources, used only on the build host.
        Confirm-ToolFile android.jar '6c0670454f6fcee9f1b17aa393e81d71bf26e7e6ae7c5777ed3924b062191d5b' "$central/15-robolectric-12650502/android-all-15-robolectric-12650502.jar"
    }
}

function Test-StationList {
    $config = ConvertFrom-Json ([IO.File]::ReadAllText((Join-Path $www 'stations.json')))
    if ($config.PSObject.Properties.Name | Where-Object { $_ -notin 'stations','debugStations' }) {
        throw 'Unexpected stations.json field.'
    }
    foreach ($list in 'stations','debugStations') {
        if ($list -eq 'debugStations' -and !$config.PSObject.Properties[$list]) { continue }
        if ($config.$list -isnot [array]) { throw "Expected $list array in stations.json." }
        foreach ($site in $config.$list) {
            if ($site.PSObject.Properties.Name | Where-Object { $_ -notin 'name','origin','id' }) {
                throw "Unexpected field in $list. Keep credentials out of the APK."
            }
            if ($site.name -isnot [string] -or !$site.name.Trim() -or $site.name.Length -gt 80 -or
                $site.name -match '[\p{Cc}\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]') { throw "Invalid $list display name." }
            if ($site.origin -isnot [string] -or $site.origin.Length -gt 320 -or
                $site.origin -notmatch '^https?://[^\s/@?#%\\]+$' -or $site.origin.EndsWith(':') -or
                ![Uri]::IsWellFormedUriString($site.origin, [UriKind]::Absolute)) { throw "Expected an origin in $list." }
            $uri = [Uri]$site.origin
            if ($uri.Port -lt 1 -or $uri.Host -eq 'appassets.androidplatform.net') { throw "Invalid $list host or port." }
            if ($uri.Scheme -eq 'http' -and ($list -ne 'debugStations' -or
                $uri.Host -notmatch '^(?:localhost|\[::1\]|(?:10|127)\.\d+\.\d+\.\d+|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+)$')) {
                throw 'Only local or private-network debug stations may use HTTP.'
            }
        }
    }
}

# Shared allowlist for packaging and verification. Never package test classes, tool jars or signing materials.
$payload = [ordered]@{}
foreach ($file in Get-ChildItem -LiteralPath $www -File -Recurse) {
    $name = 'assets/www/' + $file.FullName.Substring($www.Length + 1).Replace('\','/')
    $payload[$name] = $file.FullName
}
$buildTwin = Join-Path $mobile 'build-twin.mjs'
Invoke-AndroidCommand 'node' @($buildTwin)
$payload['assets/www/tablet-twin.js'] = Join-Path $tools 'tablet-twin.js'
$webCount = $payload.Count
$payload['assets/licenses/three-LICENSE.txt'] = Join-Path (Split-Path $mobile -Parent) 'node_modules/three/LICENSE'
foreach ($file in 'ZXing-LICENSE.txt','ZXing-NOTICE.txt','THIRD_PARTY_NOTICES.md') {
    $payload["assets/licenses/$file"] = Join-Path $PSScriptRoot "licenses/$file"
}
foreach ($file in 'LICENSE','LICENSES/HSL-NC-1.0.md','LICENSES/HSL-Commercial-1.0.md') {
    $payload["assets/licenses/$file"] = Join-Path (Split-Path $mobile -Parent) $file
}
Test-StationList

function Test-AndroidPackage([string]$Path) {
    if ($SdkRoot) {
        Invoke-AndroidCommand $java @('-jar',$signer,'verify','--verbose','--print-certs',$Path)
        Invoke-AndroidCommand $align @('-c','4',$Path)
    } elseif ($VerifyOnly) {
        # Portable builds are already verified by DebugSigner when signing.
        Invoke-AndroidCommand $java @('-cp',$signer,$helper,'--verify',$Path)
    }
    Push-Location -LiteralPath (Split-Path $Path -Parent)
    try {
        $leaf = Split-Path $Path -Leaf
        $summary = (Invoke-AndroidCommand $aapt @('dump','badging',$leaf)) -join [Environment]::NewLine
        $tree = (Invoke-AndroidCommand $aapt @('dump','xmltree',$leaf,'--file','AndroidManifest.xml')) -join [Environment]::NewLine
    }
    finally { Pop-Location }
    if ($tree -notmatch 'usesCleartextTraffic\([^)]*\)=true') { throw 'Missing debug HTTP flag.' }
    if (!$tree.Contains('android.permission.CAMERA') -or !$tree.Contains('.ScanActivity')) { throw 'Missing camera or scanner activity.' }
    if ($summary -notmatch "(?m)^(?:minSdkVersion|sdkVersion):'26'") { throw 'Expected min SDK 26.' }
    foreach ($flag in "package: name='cn.huinengkj.monitor'", "targetSdkVersion:'35'",
        "launchable-activity: name='cn.huinengkj.monitor.MainActivity'", 'application-debuggable') {
        if (!$summary.Contains($flag)) { throw "Unexpected manifest, missing $flag. Found: $summary" }
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        foreach ($item in 'AndroidManifest.xml','resources.arsc','classes.dex','assets/www/index.html','assets/www/stations.json') {
            if (!$zip.GetEntry($item) -or $zip.GetEntry($item).Length -eq 0) { throw "Missing $item. Found $($zip.Entries.FullName)" }
        }
        $table = $zip.GetEntry('resources.arsc')
        if ($table.CompressedLength -ne $table.Length) { throw 'Compressed Android resources.arsc.' }
        $dex = [IO.StreamReader]::new($zip.GetEntry('classes.dex').Open(), [Text.Encoding]::ASCII)
        try { $classesText = $dex.ReadToEnd() } finally { $dex.Dispose() }
        foreach ($className in 'MainActivity','StationPolicy','StationBridge','ScanActivity','SiteQr') {
            if (!$classesText.Contains("Lcn/huinengkj/monitor/$className;")) { throw "Missing class $className" }
        }
        if (!$classesText.Contains('Lcom/google/zxing/qrcode/QRCodeReader;')) { throw 'Missing ZXing.' }
        if ($classesText.Contains('Lcn/huinengkj/monitor/SiteQrTest;')) { throw 'Test leaked into APK.' }
        foreach ($name in $payload.Keys) {
            $entry = $zip.GetEntry($name)
            if (!$entry) { throw "Missing $name" }
            $stream = $entry.Open()
            try { $hash = (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
            if ($hash -ne (Get-FileHash -LiteralPath $payload[$name]).Hash) { throw "Stale asset $name" }
        }
        if (@($zip.Entries | Where-Object FullName -like 'assets/*').Count -ne $payload.Count) { throw 'Unexpected assets.' }
    } finally { $zip.Dispose() }
    Write-Host "Verified cn.huinengkj.monitor, min 26 / target 35, launcher, ZXing, $webCount web assets and licenses."
}

if ($VerifyOnly) {
    Test-AndroidPackage $apk
    return
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('hn-apk-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$oldPassword = $env:HN_APK_TEMP_PASSWORD
try {
    $classes = Join-Path $work 'classes'
    $gen = Join-Path $work 'gen'
    $jar = Join-Path $work 'app.jar'
    $manifest = Join-Path $work 'AndroidManifest.xml'
    $unsigned = Join-Path $work 'unsigned.apk'
    $signed = Join-Path $work 'signed.apk'
    $null = New-Item -ItemType Directory -Path $classes,$gen
    [xml]$doc = [IO.File]::ReadAllText((Join-Path $main 'AndroidManifest.xml'))
    $ns = 'http://schemas.android.com/apk/res/android'
    foreach ($attr in 'debuggable','usesCleartextTraffic') {
        if ($doc.manifest.application.GetAttribute($attr, $ns) -ne 'false') { throw "Expected $attr=false in source." }
        $null = $doc.manifest.application.SetAttribute($attr, $ns, 'true')
    }
    $doc.Save($manifest)
    # Native Windows aapt2 cannot always enumerate non-ASCII absolute paths.
    Copy-Item -LiteralPath (Join-Path $main 'res') -Destination $work -Recurse
    Copy-Item -LiteralPath $platform -Destination (Join-Path $work 'android.jar')
    Push-Location -LiteralPath $work
    try {
        Invoke-AndroidCommand $aapt @('compile','--dir','res','-o','resources.zip')
        Invoke-AndroidCommand $aapt @('link','-I','android.jar','--manifest','AndroidManifest.xml','--java','gen','-o','unsigned.apk','resources.zip')
    } finally { Pop-Location }
    $sources = @(Get-ChildItem -LiteralPath (Join-Path $main 'java'),$gen -Filter '*.java' -File -Recurse | ForEach-Object FullName)
    $javac = Join-Path $JavaHome 'bin/javac.exe'
    $options = @('-J-Duser.language=en','-encoding','UTF-8','--release','8','-Xlint:-options')
    Invoke-AndroidCommand $javac ($options + @('-classpath',"$platform;$zxing",'-d',$classes) + $sources)
    $tests = Join-Path $work 'tests'
    $null = New-Item -ItemType Directory -Path $tests
    Invoke-AndroidCommand $javac ($options + @('-cp',"$classes;$zxing",'-d',$tests,(Join-Path $PSScriptRoot 'tests/SiteQrTest.java')))
    Invoke-AndroidCommand $java @('-cp',"$tests;$classes;$zxing",'cn.huinengkj.monitor.SiteQrTest')
    Invoke-AndroidCommand (Join-Path $JavaHome 'bin/jar.exe') @('cf',$jar,'-C',$classes,'.')
    Invoke-AndroidCommand $java @('-cp',$dexer,'com.android.tools.r8.D8','--debug','--min-api','26','--lib',$platform,'--output',$work,$jar,$zxing)
    $zip = [IO.Compression.ZipFile]::Open($unsigned, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $work 'classes.dex'),'classes.dex')
        # Force APK path separators even on Windows. Some aapt2 releases preserve backslashes.
        foreach ($name in $payload.Keys) {
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$payload[$name],$name)
        }
    }
    finally { $zip.Dispose() }

    # Persist a per-user debug identity outside the source tree for adb install -r.
    $null = New-Item -ItemType Directory -Force -Path $tools
    $key = Join-Path $tools 'debug.p12'
    $protected = Join-Path $tools 'debug-password.dpapi'
    if (Test-Path -LiteralPath $key) {
        $secret = ConvertTo-SecureString ([IO.File]::ReadAllText($protected))
    } else {
        if (Test-Path -LiteralPath $protected) { throw 'Debug key missing. Restore the original key before building.' }
        $secret = ConvertTo-SecureString ([guid]::NewGuid().ToString('N')) -AsPlainText -Force
    }
    $env:HN_APK_TEMP_PASSWORD = [Net.NetworkCredential]::new('', $secret).Password
    if (!(Test-Path -LiteralPath $key)) {
        $newKey = Join-Path $work 'debug.p12'
        Invoke-AndroidCommand (Join-Path $JavaHome 'bin/keytool.exe') @('-genkeypair','-alias','debug','-keyalg','RSA',
            '-keysize','3072','-validity','10000','-dname','CN=Android Debug,O=Huineng,C=CN',
            '-storetype','PKCS12','-keystore',$newKey,'-storepass:env','HN_APK_TEMP_PASSWORD','-noprompt')
        [IO.File]::Copy($newKey, $key)
        [IO.File]::WriteAllText($protected, (ConvertFrom-SecureString $secret))
    }
    if ($SdkRoot) {
        $aligned = Join-Path $work 'aligned.apk'
        Invoke-AndroidCommand $align @('4',$unsigned,$aligned)
        Invoke-AndroidCommand $java @('-jar',$signer,'sign','--ks',$key,'--ks-pass','env:HN_APK_TEMP_PASSWORD',
            '--ks-key-alias','debug','--out',$signed,$aligned)
    } else {
        Invoke-AndroidCommand $java @('-cp',$signer,$helper,$key,$unsigned,$signed)
    }
    $env:HN_APK_TEMP_PASSWORD = $oldPassword
    Test-AndroidPackage $signed
    $null = New-Item -ItemType Directory -Force -Path (Split-Path $apk -Parent)
    [IO.File]::Copy($signed, $apk, $true)
    Write-Host "Debug APK: $apk"
    Write-Host "SHA-256: $((Get-FileHash -LiteralPath $apk).Hash)"
} finally {
    $env:HN_APK_TEMP_PASSWORD = $oldPassword
    if ((Split-Path $work -Parent) -eq ([IO.Path]::GetTempPath()).TrimEnd('\') -and
            (Split-Path $work -Leaf) -match '^hn-apk-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $work -Force -Recurse
    }
}
