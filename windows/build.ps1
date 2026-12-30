param([string]$Python='python',[string]$Output="$env:USERPROFILE\Downloads",[switch]$SkipWebBuild)
$ErrorActionPreference='Stop'
$work=Join-Path $env:TEMP 'studio-win/build'
if (Test-Path -LiteralPath "$work/web/assets") {
    Get-ChildItem -LiteralPath "$work/web/assets" -File | Remove-Item
}
New-Item -ItemType Directory -Force -Path "$work/web/assets" | Out-Null
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    if (!$SkipWebBuild) {
        npm.cmd run build
        if ($LASTEXITCODE) { throw "Web build failed" }
    }
    Copy-Item dist/index.html "$work/web"
    Get-ChildItem dist/assets -File | Where-Object Extension -ne '.map' | Copy-Item -Destination "$work/web/assets"
    $env:STUDIO_BUILD=$work
    node -e "require('esbuild').buildSync({entryPoints:['src/lib/musicTheory.ts'],bundle:true,platform:'node',outfile:process.env.STUDIO_BUILD+'/profiles.cjs'}); const list=require(process.env.STUDIO_BUILD+'/profiles.cjs').INSTRUMENTS;require('fs').writeFileSync(process.env.STUDIO_BUILD+'/instruments.json',JSON.stringify(Object.fromEntries(list.map(i=>[i.id,i]))))"
    if ($LASTEXITCODE) {throw "Instrument index failed"}
    & $Python windows/icon.py
    if ($LASTEXITCODE) {throw "Icon failed"}
    Copy-Item "$work/studio.ico" "$work/web/studio.ico"
    $html=(Get-Content "$work/web/index.html" -Raw -Encoding utf8).Replace('href="data:,"','href="/studio.ico"')
    [IO.File]::WriteAllText("$work/web/index.html",$html,[Text.UTF8Encoding]::new($false))
    & $Python -m PyInstaller --noconfirm --windowed --onefile --noupx --name SongScription-Studio --paths scripts `
      --distpath $Output --workpath "$work/temp" --specpath $work --icon "$work/studio.ico" `
      --add-data "$work/instruments.json:." --add-data "$work/web:dist" --add-data "$PWD/dist/sounds:dist/sounds" `
      --add-data "$PWD/scripts/piano_spectra.npz:." --add-data "$PWD/scripts/reed_profiles.npy:." `
      --add-data "$PWD/scripts/notes.py:." --add-data "$PWD/scripts/transcription_models.py:." `
      --add-data "$PWD/scripts/native_piano.py:." --hidden-import mido.midifiles.midifiles windows/studio.py
    if ($LASTEXITCODE) {throw "Packaging failed"}
} finally {Pop-Location}
