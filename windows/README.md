# SongScription Studio for Windows

## Version 1.6

The piano focus pass checks gaps in fast upper lines against local harmonic energy and a recurring pulse. Lower octaves require a repeated upper key and evidence from the fundamental and odd harmonics. A second pass verifies release times for short repeated bass notes. These are estimates, particularly when several instruments play the same pitches.

## Version 1.4

Exact piano keeps high-confidence native timings on clean recordings and checks the waveform for missing bass attacks and gaps in fast runs on mixed recordings. Arrangement can retain bass during a rest in the lead. Chord detection checks seventh and ninth evidence and rejects ambiguous suspensions. Staff assignment follows simultaneous notes near middle C and is shared with MusicXML.

## Windows installer

Run `SongScription-Studio-Setup.exe` to install Studio for your Windows account. Close a running Studio window before upgrading. Setup creates a Start menu entry and offers a desktop shortcut. Remove the application from Windows Settings under Installed apps. The installer does not replace standalone EXE copies.

For an installer build add `-Installer` to the build command below. The build uses a checksum-pinned NSIS archive, and embeds the local engine, web UI and desktop runtime in the installer.

Open `SongScription Studio.exe` on 64-bit Windows. The executable includes an Electron desktop window, a Python runtime, Studio DSP and the sound bank. No separately installed browser or development tools are required. The engine listens only on a randomly assigned loopback port during the session. Save exports before closing the window.

The standalone file can take a few seconds to unpack at startup. It does not check GitHub or replace itself automatically. A newly built executable includes the changes present at build time. Keep your previous working version until the new one has been tested.

Exact opens the complete score. Choose **Instrument in ensemble** and the source instrument before analysis. Piano focus tests independent attacks and decaying partials for octave pairs. Reed detection compares the recording with instrument profiles. Overlapping harmonics and short clips can still cause missed or extra notes. The instrument selector in the results changes playback and written pitch. Return to the setup screen to analyze a different source.

The Windows build uses the local engine for Automatic. Optional cloud and externally installed models are excluded. Streaming references require internet access and do not supply transcription audio.

## Build

From the repository root, install the web dependencies with Node.js 22.12 or later and create a separate build environment with 64-bit Python 3.13. The build downloads Electron 45.8.3 to the temporary build folder on first use.

```powershell
npm.cmd ci
$envDir = Join-Path $env:TEMP 'studio-win/venv'
python -m venv $envDir
$py = Join-Path $envDir 'Scripts/python.exe'
& $py -m pip install -r windows/requirements.txt
powershell -NoProfile -ExecutionPolicy Bypass -File windows/build.ps1 -Python $py
```

The default output folder is Downloads. Use `-Output` to select a different folder. The resulting executable has no publisher signature.

To verify the packaged API with a local WAV, run `python windows/smoke.py "path/to/SongScription Studio.exe" path/to/clip.wav`. This starts a temporary test session and exercises Exact piano, Arrangement, Chord Progression, tenor sax and MIDI download.

For a hidden desktop integration check, pass `--check-window` and a short local MP3 under 2 MB to the executable. Read the new `%APPDATA%\SongScription Studio\window-check.json` after the app exits. This checks real audio decoding, full-score rendering and playback transport.
