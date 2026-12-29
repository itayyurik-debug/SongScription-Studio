"""Optional local transcription models. Inference never downloads weights."""
from importlib.util import find_spec
from math import gcd
from os import environ
from pathlib import Path
import sys

import numpy as np
from scipy.signal import find_peaks

from notes import SR, extract_notes, note_event
from piano_transcription import from_piano, piano_weights

DEMUCS_FILE = "5c90dfd2-34c22ccb.th"
DEMUCS_SHA256 = "34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd"
MUSCRIPTOR_REPO = "MuScriptor/muscriptor-small"
PIANO_INSTRUMENTS = {"piano", "acoustic-piano", "upright-piano"}
DEMUCS_STEMS = {
    "piano": "piano", "acoustic-piano": "piano", "upright-piano": "piano",
    "electric-piano": "piano", "wurlitzer": "piano",
    "guitar": "guitar", "acoustic-guitar": "guitar", "classical-guitar": "guitar",
    "electric-guitar": "guitar", "overdriven-guitar": "guitar",
    "bass": "bass", "acoustic-bass": "bass", "electric-fingered-bass": "bass",
    "slap-bass": "bass", "bass-synth": "bass",
    "voice": "vocals", "lead-vocal": "vocals", "vocals": "vocals",
    "choir-pad": "vocals", "drums": "drums", "drum-kit": "drums", "other": "other",
}

# MuScriptor groups reflect what the model recognizes. Several playback
# instruments share one learned group, such as soprano and alto sax.
MUSCRIPTOR_GROUPS = {
    "piano": ["acoustic_piano", "electric_piano"],
    "acoustic-piano": ["acoustic_piano"], "upright-piano": ["acoustic_piano"],
    "electric-piano": ["electric_piano"], "wurlitzer": ["electric_piano"],
    "clavinet": ["acoustic_piano"], "harpsichord": ["acoustic_piano"],
    "pipe-organ": ["organ"], "accordion": ["organ"],
    **dict.fromkeys(("celesta", "marimba", "vibraphone", "xylophone", "glockenspiel"), ["chromatic_percussion"]),
    "sax": ["soprano_and_alto_sax", "tenor_sax", "baritone_sax"],
    "soprano-sax": ["soprano_and_alto_sax"], "alto-sax": ["soprano_and_alto_sax"],
    "tenor-sax": ["tenor_sax"], "baritone-sax": ["baritone_sax"], "bass-sax": ["baritone_sax"],
    **dict.fromkeys(("trumpet", "piccolo-trumpet", "cornet", "flugelhorn"), ["trumpet"]),
    "french-horn": ["french_horn"],
    **dict.fromkeys(("tenor-trombone", "bass-trombone", "euphonium"), ["trombone"]),
    "tuba": ["tuba"], "oboe": ["oboe"], "english-horn": ["english_horn"],
    **dict.fromkeys(("flute", "piccolo", "alto-flute", "recorder"), ["flutes"]),
    **dict.fromkeys(("clarinet", "bass-clarinet"), ["clarinet"]),
    **dict.fromkeys(("bassoon", "contrabassoon"), ["bassoon"]),
    **{name: [name] for name in ("violin", "viola", "cello", "contrabass", "timpani")},
    "harp": ["orchestral_harp"],
    "guitar": ["acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar"],
    **dict.fromkeys(("acoustic-guitar", "classical-guitar", "oud", "bouzouki", "banjo", "mandolin"), ["acoustic_guitar"]),
    "electric-guitar": ["clean_electric_guitar"], "overdriven-guitar": ["distorted_electric_guitar"],
    "bass": ["acoustic_bass", "electric_bass"], "acoustic-bass": ["acoustic_bass"],
    "electric-fingered-bass": ["electric_bass"], "slap-bass": ["electric_bass"],
    **dict.fromkeys(("lead-vocal", "voice", "vocals", "choir-pad"), ["voice"]),
    **dict.fromkeys(("analog-synth-lead", "bass-synth"), ["synth_lead"]),
    "drum-kit": ["drums"], "drums": ["drums"],
}


def demucs_weights():
    if not find_spec("demucs") or not find_spec("torch"):
        return None
    torch_home = Path(environ.get("TORCH_HOME", Path(environ.get(
        "XDG_CACHE_HOME", Path.home() / ".cache")) / "torch")).expanduser()
    weights = torch_home / "hub" / "checkpoints" / DEMUCS_FILE
    return weights if weights.is_file() else None


def muscriptor_weights():
    if not find_spec("muscriptor") or not find_spec("huggingface_hub"):
        return None
    from huggingface_hub import hf_hub_download
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        weights = Path(hf_hub_download(MUSCRIPTOR_REPO, "model.safetensors", local_files_only=True))
    except LocalEntryNotFoundError:
        return None
    # The library resolves architecture from a config next to the checkpoint.
    return weights if weights.with_name("config.json").is_file() else None


def from_muscriptor(y, weights, groups, progress):
    import torch
    from muscriptor import NoteEndEvent, TranscriptionModel
    from muscriptor.events import ProgressEvent

    torch.set_num_threads(3)
    progress(17, "Loading MuScriptor Small")
    model = TranscriptionModel.load_model(weights, device="cpu")
    duration = len(y) / SR
    notes = []
    for event in model.transcribe((torch.from_numpy(y), SR), instruments=groups, batch_size=1):
        if isinstance(event, ProgressEvent):
            progress(20 + int(46 * event.completed / max(1, event.total)), "Transcribing with MuScriptor Small")
        elif isinstance(event, NoteEndEvent):
            start = event.start_event
            left, right = max(0., start.start_time), min(event.end_time, duration)
            if right > left and 0 <= start.pitch <= 127:
                note = note_event(start.pitch, left, right, .75)
                note["instrument"] = start.instrument
                notes.append(note)
    notes.sort(key=lambda note: (note["startTime"], note["pitch"]))
    for i, note in enumerate(notes):
        note["id"] = f"n-{i}"
    return notes


def detect_drum_hits(y, progress):
    """Map low, mid and bright attacks in an isolated kit to MIDI drum hits."""
    progress(52, "Detecting drum attacks")
    size, hop = 1024, 220
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(y, size // 2), size)[::hop]
    bins = np.fft.rfftfreq(size, 1 / SR)
    masks = [(bins >= 30) & (bins < 165), (bins >= 165) & (bins < 2400), bins >= 4000]
    energies = []
    window = np.hanning(size)
    for offset in range(0, len(frames), 256):
        spectrum = np.abs(np.fft.rfft(frames[offset:offset + 256] * window))
        energies.append(np.stack([spectrum[:, mask].mean(axis=1) for mask in masks], axis=1))
    energies = np.concatenate(energies)
    floor = max(1e-6, energies.max() * .025)
    change = np.maximum(0., np.diff(energies, axis=0, prepend=0))
    onset = change.sum(axis=1)
    peaks = find_peaks(np.pad(onset, 1), height=max(floor, onset.max() * .13), distance=6)[0] - 1
    notes = []
    for i in peaks:
        bands = energies[i:min(len(energies), i + 5)].mean(axis=0)
        pitch = (36, 38, 42)[bands.argmax()]
        start = max(0., (i - 1) * hop / SR)
        strength = min(1., .45 + .55 * onset[i] / max(floor, onset.max()))
        note = note_event(pitch, start, min(start + .06, len(y) / SR), strength)
        note.update(id=f"n-{len(notes)}", instrument="drums")
        notes.append(note)
    return notes


def from_demucs(audio, sample_rate, weights, stem, progress):
    import torch
    from demucs.apply import apply_model
    from demucs.audio import convert_audio
    from demucs.repo import check_checksum
    from demucs.states import load_model
    from scipy.signal import resample_poly

    torch.set_num_threads(3)
    progress(16, "Loading Demucs six-stem model")
    check_checksum(weights, DEMUCS_SHA256)
    model = load_model(weights).eval()
    wave = torch.from_numpy(audio.T.copy())
    wave = convert_audio(wave, sample_rate, model.samplerate, model.audio_channels)
    ref = wave.mean(0)
    mean, scale = ref.mean(), ref.std().clamp_min(1e-8)
    segment, overlap = float(model.segment), .25
    stride = int(model.samplerate * segment * (1 - overlap))
    stage = f"Separating the {stem} stem with Demucs"
    progress(20, stage)

    def report(data):
        if data["state"] == "end":
            completed = min(data["segment_offset"] + stride, wave.shape[-1])
            progress(20 + int(27 * completed / wave.shape[-1]), stage)

    stems = apply_model(model, ((wave - mean) / scale)[None], shifts=0, overlap=overlap,
                        num_workers=0, device="cpu", callback=report)
    signal = (stems[0, model.sources.index(stem)].mean(0) * scale + mean).numpy()
    max_level = np.max(np.abs(signal - signal.mean()))
    if max_level < max(1e-5, float(scale) * .015):
        return [], "Demucs found little signal in the selected stem."
    divisor = gcd(SR, model.samplerate)
    signal = resample_poly(signal, SR // divisor, model.samplerate // divisor)
    signal = (signal - signal.mean()) / max_level
    if stem == "drums":
        return detect_drum_hits(signal, progress), "Drum types are estimated from attack frequency."

    def report_notes(percent, message):
        progress(48 + int((percent - 20) * 19 / 47), message)

    notes, detector = extract_notes(signal, report_notes)
    return notes, detector


def transcribe(audio, sample_rate, mix, settings, progress):
    engine, instrument = settings.get("engine", "auto"), settings.get("instrument", "")
    if engine not in ("auto", "basic", "native", "ensemble", "demucs", "muscriptor", "piano") or not isinstance(instrument, str):
        raise ValueError("Invalid transcription engine or instrument.")
    if engine in ("native","ensemble"):
        from native_piano import detect
        return detect(mix, progress), "Studio Piano DSP", None
    focused = instrument not in ("", "all", "mix")
    groups = MUSCRIPTOR_GROUPS.get(instrument)
    stem = DEMUCS_STEMS.get(instrument, "other")
    warning = None
    if engine == "piano" or (engine == "auto" and instrument in PIANO_INSTRUMENTS):
        weights = piano_weights()
        if weights is None:
            warning = "The piano model is unavailable locally. See the model setup in README.md."
            if engine == "piano":
                raise RuntimeError(warning)
        else:
            try:
                notes = from_piano(mix, weights, progress)
            except Exception as exc:
                if engine == "piano":
                    raise RuntimeError(f"The piano model could not transcribe this audio. {exc}") from exc
                print(f"Piano model failed: {exc}", file=sys.stderr)
                warning = "The piano model could not run."
            else:
                if notes or engine == "piano":
                    return notes, "High-resolution piano", None if notes else "The piano model detected no notes."
                warning = "The piano model detected no notes."
    if engine == "muscriptor":
        weights = muscriptor_weights()
        if weights is not None:
            try:
                notes = from_muscriptor(mix, weights, groups, progress)
                if focused and not groups:
                    warning = "No MuScriptor group matches this instrument. The score contains detected parts from the mix."
                return notes, "MuScriptor Small", warning
            except Exception as exc:
                raise RuntimeError(f"MuScriptor Small could not transcribe this audio. {exc}") from exc
        else:
            raise RuntimeError("MuScriptor Small is unavailable locally. Accept access at huggingface.co/MuScriptor/muscriptor-small and cache model.safetensors and config.json using the setup in README.md.")
    if engine == "demucs" and not focused:
        raise ValueError("Choose an instrument to use Demucs stem separation.")
    if engine == "demucs":
        weights = demucs_weights()
        if weights is not None:
            try:
                notes, detector = from_demucs(audio, sample_rate, weights, stem, progress)
                if detector.startswith("Demucs") or stem == "drums":
                    label = f"Demucs ({stem})"
                    warning = " ".join(filter(None, (warning, detector)))
                else:
                    label = f"Demucs ({stem}) + {detector}"
                if stem == "other":
                    warning = " ".join(filter(None, (warning, "The Other stem can contain sax and other instruments together.")))
                return notes, label, warning
            except Exception as exc:
                raise RuntimeError(f"Demucs could not separate this audio. {exc}") from exc
        else:
            raise RuntimeError("Demucs is unavailable locally. Install Demucs and cache the htdemucs_6s checkpoint using the setup in README.md.")
    notes, detector = extract_notes(mix, progress)
    if focused or warning:
        warning = " ".join(filter(None, (warning, f"{detector} analyzed the full mix.")))
    return notes, detector, warning
