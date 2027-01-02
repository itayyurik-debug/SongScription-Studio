# ClefShift

[Windows executable and build instructions](windows/README.md) · [Android app and build instructions](android/README.md)

## Arrangement and local study scores

Fast piano arrangements can retain inner voices and octave doublings. Automatic timing checks for a double pulse in busy triple meter. A specified tempo always takes priority. Exact keeps its own detection path.

An optional private build can set `CLEFSHIFT_SCORES` to an external JSON path containing an array of records with `bytes`, `sha256` and `score` (a SongAnalysis with one opening section). A matching recording enables immediate reference playback. With default timing, a compatible reference can also replace the opening bars while the rest remains automatic. Use **Auto only** for evaluation. The default build has no study scores. Personal builds embed that data into their web assets, so keep those packages private and rebuild without the variable before distribution.

## Desktop modes

- **Exact** defaults to **Instrument in ensemble**. Select a source instrument before analyzing. For saxophones the tracker scores harmonic patterns against isolated reed samples and follows one voice in concert pitch. Other melodic instruments use approximate family and range profiles. Similar sounds can leak through and quiet notes may be missed. Full Band switches to whole-mix analysis.
- **Arrangement** reduces percussion in the analysis signal and adapts the combined musical line to the selected target. Changing instruments in the studio revoices the arrangement. Pitched solo instruments get one line and piano retains backing notes.
- **Chord Progression** opens the chord grid and plays its detected harmony. The Chords switch toggles a separate sampled piano guide. Matching consecutive bars use a repeat symbol while playback retains each visit.

Android and Windows share the local Python analysis engine. To regenerate the saxophone calibration on Windows with the bundled sound bank, run the following from the project root.

```powershell
foreach ($program in 64,65,66,67) { node scripts/calibrate.mjs "$env:TEMP/sax-$program.raw" $program }
python scripts/ensemble.py
```

## Experimental desktop piano engine

Select **Studio Piano DSP (experimental)** in the transcription engine menu for a local solo piano recording. The engine runs independently of pretrained transcription models. Automatic selection and the Android package retain their existing engines.

The NumPy/SciPy front end uses two octave-decimated constant-Q filter banks (25 and 62 cycles), residual phase, nonnegative spectral fitting and acoustic release detection. The included spectra come from isolated keys of the bundled GeneralUser GS piano. Velocity is an amplitude estimate. Pedal prediction, neural training and a dedicated score decoder are future work.

Rebuild the calibration on Windows after installing the project dependencies with `npm ci`.

```powershell
node scripts/calibrate.mjs "$env:TEMP/studio-keys.raw"
python scripts/native_piano.py "$env:TEMP/studio-keys.raw"
python -m unittest discover -s scripts -p "test*.py"
```

Desktop timing edits can reuse local note events for up to 30 minutes. The worker prunes older cache entries on later local runs. Use an aligned piano performance MIDI and Exact analysis JSON files to compare engines.

```powershell
python scripts/benchmark_piano.py performance.mid first_analysis.json second_analysis.json --ms 50
```

The benchmark pairs each reference attack with the nearest unused attack of identical pitch within the given tolerance. It reports onset F1 and median absolute errors on matched notes. Check both missed and extra notes. Renderings with the calibration sound bank are development checks and cannot establish general accuracy on acoustic recordings.

On Windows, open `Start Studio.cmd` to launch the installed app in your browser. You can also run `npm.cmd run dev` in PowerShell and follow the local URL printed by Vite. The API runs in both the Vite development and preview servers. Serving only the files in dist will omit the Python worker.

After transcribing an audio file, open **Lead sheet** and press **Play** to hear the displayed melody on the selected instrument. **Expand all** shows each repeat in playback order. **Print score** and the PDF export use the selected layout.

## Transcribing a recording

1. Choose **Exact** for a continuous score of the detected performance, **Arrangement** for a score with the detected melody and reduced accompaniment, or **Chord Progression** for a compact chord chart. Exact and Arrangement use the same timeline and preserve the order of repeated sections and variations.
2. Choose an audio file. To attach a reference first, paste a YouTube video or Spotify track link and choose **Add link**. You can open the reference in its player and upload the audio file for that recording. The browser decodes the file and sends a WAV to the local worker. Demucs receives stereo when the source has two channels and the encoded file fits the upload limit.
3. Keep **Detect** to estimate tempo, meter and key. For a manual meter, type a time signature such as `13/8`. The field turns blue when it recognizes the meter. Enter grouping as `3+3+3+2+2`. Group sizes count the beat unit in the time signature. Tempo is always in quarter notes per minute.
4. Use **Add change** for a new section. Times are absolute seconds from the beginning of the recording. A change starts a new bar and each row applies until the next point. The **Change map** in the studio also lets you start editing at any bar. Run transcription again to apply edits.
5. Choose the playback instrument and start transcription. For a piano grand staff, use Acoustic Grand Piano. Click a position on the score or a visit time on the chart to seek.
6. Switch between **Original** and **Transcribed** while playing, or use **Both**. Playback speed also changes pitch. Transcribed playback uses recorded instrument samples from the bundled GeneralUser GS SoundFont. The selected instrument determines the sound and notation. Instruments with no dedicated preset use the closest available sound. Full Band groups notes by register and adds attack clicks. It does not isolate instruments from a mix.

## Results and limitations

- The chart matches chord changes and their beat positions. Letters identify matching material, and the song order preserves every visit. Expand the chart to inspect variations.
- Reference links accept YouTube watch, share, Shorts and live links, and Spotify track links, track URIs and short share links. Track and video titles appear when the platform supplies them. If lookup fails, you can still open the reference and continue with the audio file.
- Automatic meter compares local accents. Some interpretations, such as 3/4 and 6/8, are ambiguous. All 192 manual meters are available regardless of what Detect can infer.
- MIDI preserves note times and the map of key, tempo and meter. MusicXML contains a quantized concert-pitch part. Chart PDF and ChordPro follow the initial mode. A dense mix or noisy recording may create incorrect notes or chords.
- The local engines process audio on your computer. The temporary WAV is removed when the worker closes. The server schedules removal of MIDI and analysis files after a day while running. Download files you need before closing the session.

## Development

Use `npm.cmd ci` on a clean checkout. The worker uses Python on PATH or the interpreter selected by the STUDIO_PYTHON environment variable. The tested configuration uses Python 3.13, NumPy, SciPy, SoundFile, mido and ONNX Runtime with the ICASSP 2022 model from basic-pitch 0.3.3. It reads the ONNX model directly. Librosa supplies the optional spectral fallback when the model or runtime is missing.

Run `python scripts/test_studio.py` for synthetic rhythm, key and structure checks. Run `npm.cmd run build` for TypeScript checking and the frontend build.

### Optional model setup

Use the same Python interpreter as the studio worker. Model setup is a one-time download. Transcription reads the models locally.

- **High-resolution piano** uses the [Kong CRNN ONNX export](https://huggingface.co/stelee/piano-transcription-onnx). Ensure `onnxruntime` is installed with `python -m pip install onnxruntime`. Save [piano_crnn.onnx](https://huggingface.co/stelee/piano-transcription-onnx/resolve/main/piano_crnn.onnx) in the app's `models` directory. Its SHA-256 is `743cf9fc88d1c24e5d4cc7a47ba55abd5c52c8623274355d79a981955fbbea99`. Auto selects it for Exact with Acoustic Grand Piano or Upright Piano and falls back to the whole-mix detector if the model is unavailable or produces no notes. You can also select the piano engine explicitly when working with a piano recording in other modes.
- **Demucs** uses the six-stem `htdemucs_6s` checkpoint. Run `python -m pip install "demucs>=4.1,<5"`, then cache the [official 6-stem checkpoint](https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/5c90dfd2-34c22ccb.th) as `5c90dfd2-34c22ccb.th` under the worker's Torch cache at `~/.cache/torch/hub/checkpoints` by default, or `$env:TORCH_HOME/hub/checkpoints` when set.
- **MuScriptor Small** uses gated weights. Request access on the [MuScriptor Small model page](https://huggingface.co/MuScriptor/muscriptor-small), then run `python -m pip install "muscriptor>=0.3,<0.4"`, `hf auth login`, and `hf download MuScriptor/muscriptor-small config.json model.safetensors`. Reopen the upload setup to make the model available. The studio reads the weights and configuration from the Hugging Face cache of the account running the worker.

### Optional cloud transcription

1. Get an API key from your Klangio account. [Klangio API dashboard](https://api-dashboard.klang.io/)
2. Run `python -m pip install requests` with the worker's Python interpreter. Set `KLANGIO_API_KEY` to your key and `KLANGIO_ENABLE=true` in the server process environment, then restart the studio. Keep the key in the server environment.
3. Open the studio on localhost and select **Klangio Piano (cloud)** in **Exact** or **Arrangement** with Acoustic Grand Piano or Upright Piano. Turn off Full Band and check the consent box for each submission. Exact uses Klangio's piano transcription model. Arrangement uses its piano arrangement model and keeps the returned notes. Klangio receives the selected audio and returns unquantized MIDI. Automatic transcription uses local engines. [Klangio model guide](https://api-docs.klang.io/docs/advanced-usage/transcription-model-selection)

Submissions may use paid quota. Klangio's documentation says transcription results remain available for 14 days. [Job workflow](https://api-docs.klang.io/docs/getting-started/basic-job-workflow) · [Transcription requests](https://api-docs.klang.io/docs/jobs/transcription-requests)

To ask about access to a SongScription API, contact [SongScription](mailto:hello@songscription.ai?subject=Transcription%20API%20access).

