param([Parameter(Mandatory)][string]$WebAssets)
$ErrorActionPreference = 'Stop'
$destination = Join-Path $WebAssets 'studio'
$cache = Join-Path $env:LOCALAPPDATA 'SongScription-Studio/pyodide'
New-Item -ItemType Directory -Force -Path $destination,$cache | Out-Null
# Pin the runtime and its package registry. Only build-time downloads are allowed.
function Copy-EngineDependency([string]$Name,[string]$Digest,[string]$Uri = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/$Name") {
    $path = Join-Path $cache $Name
    if (!(Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path).Hash -ne $Digest) {
        Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $path
    }
    if ((Get-FileHash -LiteralPath $path).Hash -ne $Digest) {throw "Invalid engine asset $Name"}
    Copy-Item -LiteralPath $path -Destination $destination
}
Copy-EngineDependency 'pyodide-LICENSE.txt' '1F256ECAD192880510E84AD60474EAB7589218784B9A50BC7CEEE34C2B91F1D5' 'https://raw.githubusercontent.com/pyodide/pyodide/0.27.7/LICENSE'
Copy-EngineDependency 'pyodide-lock.json' '9C45B916001A750F4102FC287494F3EAB215909C7535C626A20DB80FD6333E2C'
Copy-EngineDependency 'pyodide.js' 'B4CB23A53ABA19C221659B9FB40A2F18281D685691DC06647FB0AFD0681BAF98'
Copy-EngineDependency 'pyodide.asm.js' '6B4C90DE5B7172873F04F21884D0E9D2274E305FE32116558FE3E4FBE3618D51'
Copy-EngineDependency 'pyodide.asm.wasm' 'A50DD1843F805A0B7C45B61037EE0D7B26DFE85EFE0E18EF95A34AD24E401F5F'
Copy-EngineDependency 'python_stdlib.zip' '16611534726E5D8AC2BD8F926410B2DCB8D6F49AA24913463533B457A2115C16'
$packages = (Get-Content "$cache/pyodide-lock.json" -Raw | ConvertFrom-Json).packages
foreach ($dep in $packages.numpy,$packages.scipy,$packages.openblas) {
    Copy-EngineDependency $dep.file_name $dep.sha256
}
$modules = @('notes.py','native_piano.py','piano_spectra.npz','piano_focus.py','verify_piano.py',
    'transcribe_ai.py','transcription_models.py','piano_transcription.py','mix_voices.py',
    'timeline.py','structure.py','arrange.py','ensemble.py','reed_profiles.npy')
foreach ($file in $modules) {
    Copy-Item -LiteralPath "$PSScriptRoot/../scripts/$file" -Destination $destination
}
Copy-Item -LiteralPath "$PSScriptRoot/engine.js" -Destination $destination
[IO.File]::WriteAllText("$destination/modules.json", (ConvertTo-Json -InputObject $modules), [Text.UTF8Encoding]::new($false))
