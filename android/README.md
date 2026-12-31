# SongScription Studio for Android

## Version 1.5

Offline Exact piano checks for missing notes above a bass part and tests lower octaves against the recording. The short bass release refinement is available on Windows only. The offline Android worker uses a different initial detector, so desktop accuracy figures do not apply.

## Version 1.3

Enter a meter such as 13/8 or clear the field to restore automatic detection. Offline Exact piano runs an additional attack verifier after Basic Pitch and piano focus. It uses the bundled waveform analysis worker. The Windows native detector and clean piano routing remain Windows features. The score and MusicXML share the same staff assignment.

## Version 1.2

Exact opens the full score. For piano, the offline detector now checks additional octave candidates using the original waveform and screens some slow, sustained attacks. Android still uses Basic Pitch for initial detection and does not include the Windows instrument separation engine. The playback controls adapt to short screens, bottom navigation and keyboard insets.

## Version 1.1

Arrangement runs the two-voice analysis locally in a Web Worker. The TypeScript implementation follows the same melody and bass scoring as `scripts/mix_voices.py`. Both interfaces use `src/lib/arrangement.ts` for phrasing, inner voices and estimated sax solo cues. The Android app still uses the bundled Basic Pitch model for harmony evidence, fallback transcription and Exact. Timing, chord detection and instrument separation can differ from the desktop backend.

Open a recording in Arrangement to regenerate its score. Use **Chords** in the player to switch the timed piano guide on or off. This guide does not add notes to the printed staves.

## Next APK release checklist

- [x] Add an adaptive launcher icon with the studio's dark navy background and mint-to-cyan waveform.
- [ ] Check the icon on a device with round and square launcher masks and at small sizes before shipping the APK.

The APK bundles the web build, including the app's offline assets. Android System WebView serves the files through an app-local HTTPS origin. The launcher requires Android 8.0 or later with an up-to-date System WebView. Android's document picker opens local audio and chooses where to save exported files.

## Build on Windows

From the project root, use Node.js with the project dependencies installed, JDK 17, Android SDK Platform 35, and Android SDK Build Tools 34.0.0 or later.

```powershell
powershell -ExecutionPolicy Bypass -File android/build-apk.ps1 `
  -BuildTools "$env:LOCALAPPDATA/Android/Sdk/build-tools/34.0.0" `
  -AndroidJar "$env:LOCALAPPDATA/Android/Sdk/platforms/android-35/android.jar" `
  -JavaHome "$env:JAVA_HOME"
```

The script builds the web app, compiles and packages the Android wrapper, aligns the archive, signs it with the local Android debug key, and verifies the signature. It writes `SongScription-Studio.apk` at the project root by default. Use `-OutputApk` to change the path or `-SkipWebBuild` to package a web build already present in `dist`.

Copy the APK to the Android device and open it to install it. Android may ask you to allow installs from the app used to open the file.
