param(
    [Parameter(Mandatory)] [string] $BuildTools,
    [Parameter(Mandatory)] [string] $AndroidJar,
    [string] $JavaHome = $env:JAVA_HOME,
    [string] $OutputApk = (Join-Path $PSScriptRoot '..\SongScription-Studio.apk'),
    [switch] $SkipWebBuild
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$manifest = Join-Path $PSScriptRoot 'AndroidManifest.xml'
$activity = Join-Path $PSScriptRoot 'src/studio/songscription/StudioActivity.java'
$resources = Join-Path $PSScriptRoot 'res'
$dist = Join-Path $root 'dist'
$BuildTools = (Resolve-Path -LiteralPath $BuildTools).Path
$AndroidJar = (Resolve-Path -LiteralPath $AndroidJar).Path
$OutputApk = [IO.Path]::GetFullPath($OutputApk)
if ($JavaHome) {
    $env:JAVA_HOME = (Resolve-Path -LiteralPath $JavaHome).Path
    $env:Path = (Join-Path $env:JAVA_HOME 'bin') + [IO.Path]::PathSeparator + $env:Path
}

function Invoke-Checked([string] $Program, [string[]] $Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Program failed with exit code $LASTEXITCODE."
    }
}

if (!$SkipWebBuild) {
    Push-Location $root
    try {
        Invoke-Checked 'npm.cmd' @('run', 'build')
    } finally {
        Pop-Location
    }
}
if (!(Test-Path -LiteralPath (Join-Path $dist 'index.html'))) {
    throw 'The Vite build is missing dist/index.html.'
}

$build = Join-Path ([IO.Path]::GetTempPath()) ("songstudio-apk-" + [guid]::NewGuid())
$assetRoot = Join-Path $build 'assets'
$webAssets = Join-Path $assetRoot 'web'
$classDir = Join-Path $build 'classes'
$dexDir = Join-Path $build 'dex'
$compiledResources = Join-Path $build 'resources.zip'
$unsigned = Join-Path $build 'unsigned.apk'
$aligned = Join-Path $build 'aligned.apk'
$signed = Join-Path $build 'signed.apk'
try {
    New-Item -ItemType Directory -Path $webAssets, $classDir, $dexDir -Force | Out-Null
    foreach ($file in Get-ChildItem -LiteralPath $dist -Recurse -File) {
        if ($file.Extension -eq '.map' -or $file.DirectoryName -in @((Join-Path $dist 'offline'),(Join-Path $dist 'studio'))) {
            continue
        }
        $relative = $file.FullName.Substring($dist.Length + 1)
        $target = Join-Path $webAssets $relative
        New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $target
    }

    & "$PSScriptRoot/package-engine.ps1" -WebAssets $webAssets
    Invoke-Checked 'javac.exe' @('--release', '8', '-classpath', $AndroidJar, '-d', $classDir, $activity)
    $classes = @(Get-ChildItem -LiteralPath $classDir -Recurse -Filter '*.class' |
        ForEach-Object { $_.FullName })
    Invoke-Checked (Join-Path $BuildTools 'd8.bat') (@('--release', '--min-api', '26', '--lib',
        $AndroidJar, '--output', $dexDir) + $classes)
    $resourceTool = Join-Path $BuildTools 'aapt2.exe'
    Invoke-Checked $resourceTool @('compile', '--dir', $resources, '-o', $compiledResources)
    Invoke-Checked $resourceTool @('link', '-o', $unsigned,
        '--manifest', $manifest, '-I', $AndroidJar, $compiledResources)
    Push-Location $dexDir
    try {
        Invoke-Checked 'jar.exe' @('uf', $unsigned, 'classes.dex', '-C', $build, 'assets')
    } finally {
        Pop-Location
    }
    Invoke-Checked (Join-Path $BuildTools 'zipalign.exe') @('-f', '4', $unsigned, $aligned)

    $key = Join-Path $env:USERPROFILE '.android\debug.keystore'
    if (!(Test-Path -LiteralPath $key)) {
        New-Item -ItemType Directory -Path (Split-Path $key -Parent) -Force | Out-Null
        Invoke-Checked 'keytool.exe' @('-genkeypair', '-keystore', $key, '-storepass', 'android',
            '-keypass', 'android', '-alias', 'androiddebugkey', '-keyalg', 'RSA',
            '-keysize', '2048', '-validity', '10000',
            '-dname', 'CN=Android Debug,O=Android,C=US')
    }
    $signer = Join-Path $BuildTools 'apksigner.bat'
    Invoke-Checked $signer @('sign', '--ks', $key, '--ks-key-alias', 'androiddebugkey',
        '--ks-pass', 'pass:android', '--key-pass', 'pass:android',
        '--v4-signing-enabled', 'false', '--out', $signed, $aligned)
    Invoke-Checked $signer @('verify', '--verbose', $signed)
    Copy-Item -LiteralPath $signed -Destination $OutputApk -Force
    Write-Output $OutputApk
} finally {
    if (Test-Path -LiteralPath $build) {
        $resolvedBuild = (Resolve-Path -LiteralPath $build).Path
        if ($resolvedBuild -eq $build) {
            Remove-Item -LiteralPath $resolvedBuild -Recurse -Force
        }
    }
}

