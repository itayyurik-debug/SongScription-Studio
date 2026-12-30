# SongScription Studio for Windows

Open `SongScription-Studio.exe` on 64-bit Windows with Edge or Chrome installed. The program opens a dedicated browser window and serves the app on a randomly assigned loopback port. The window uses a temporary profile. Save exports before closing it. Audio transcription runs locally with the bundled Python runtime and Studio DSP. The development server, Node and a separate Python installation are unnecessary for playback or transcription.

Exact opens the complete score. Choose **Instrument in ensemble** and the source instrument before analysis. Piano focus tests independent attacks and decaying partials for octave pairs. Reed detection compares the recording with instrument profiles. Overlapping harmonics and short clips can still cause missed or extra notes. The instrument selector in the results changes playback and written pitch. Return to the setup screen to analyze a different source.

The Windows build uses the local engine for Automatic. Optional cloud and externally installed models are excluded. Streaming references require internet access and do not supply transcription audio.

## Build

From the repository root, install the web dependencies and create a separate build environment with 64-bit Python 3.13.

```powershell
npm.cmd ci
$envDir = Join-Path $env:TEMP 'studio-win/venv'
python -m venv $envDir
$py = Join-Path $envDir 'Scripts/python.exe'
& $py -m pip install -r windows/requirements.txt
powershell -NoProfile -ExecutionPolicy Bypass -File windows/build.ps1 -Python $py
```

The default output folder is Downloads. Use `-Output` to select a different folder. The resulting executable has no publisher signature.

To verify the packaged API with a local WAV, run `python windows/smoke.py path/to/SongScription-Studio.exe path/to/clip.wav`. This starts a temporary test session and exercises Exact piano, Arrangement, Chord Progression, tenor sax and MIDI download.
