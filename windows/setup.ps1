param([string]$Output="$env:USERPROFILE\Downloads")
$ErrorActionPreference='Stop'
$base=Join-Path $env:TEMP 'studio-win'
$nsis=Join-Path $base ('nsis-'+[guid]::NewGuid().ToString('N'))
$archive=Join-Path $base 'nsis.7z'
if (!(Test-Path $archive)) {
    Invoke-WebRequest 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z' -OutFile $archive
}
if ((Get-FileHash $archive).Hash -ne '9877DF902530F96357D13A7A31AE2B9DF67F48B11FFC9A1700A7C961574EC5FA') {throw 'Unexpected NSIS package'}
New-Item -ItemType Directory -Force $nsis,$Output | Out-Null
tar.exe -xf $archive -C $nsis
if ($LASTEXITCODE) {throw 'NSIS extraction failed'}
$modules=Join-Path $base 'build/installer/SongScription Studio/_internal/scripts'
New-Item -ItemType Directory -Force $modules | Out-Null
Copy-Item "$PSScriptRoot/../scripts/piano_focus.py","$PSScriptRoot/../scripts/verify_piano.py" -Destination $modules
& "$nsis/makensis.exe" /V2 "/DSTAGE=$base\build" "/DOUTPUT=$Output" "$PSScriptRoot\studio.nsi"
if ($LASTEXITCODE) {throw 'Installer build failed'}
