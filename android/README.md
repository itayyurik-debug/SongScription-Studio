# SongScription Studio for Android

## Next APK release checklist

- [ ] Create an original adaptive launcher icon matching the studio interface. Use the dark navy background, mint-to-cyan waveform and the same clean musical styling as the app header. Check round and square launcher masks and legibility at small sizes before shipping the APK.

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
