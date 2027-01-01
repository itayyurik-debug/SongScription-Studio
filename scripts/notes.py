"""Local polyphonic note detection on 22.05 kHz mono audio."""
from importlib.util import find_spec
from pathlib import Path

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d, binary_closing, median_filter
from scipy.signal import find_peaks

NAMES = "C C# D D# E F F# G G# A A# B".split()
SR = 22050
HOP = 256


def audio_windows(samples, width, hop):
    """Create only the requested frames. A stride-one view can exceed wasm32 limits."""
    if samples.ndim != 1 or not 0 < width <= len(samples) or hop < 1:
        raise ValueError("Invalid audio frame dimensions")
    count = 1 + (len(samples) - width) // hop
    stride = samples.strides[0]
    return np.lib.stride_tricks.as_strided(samples, shape=(count, width),
        strides=(hop*stride, stride), writeable=False)


def activations(y, progress):
    # The Basic Pitch ICASSP 2022 model is distributed with the Python package.
    # Use its ONNX graph without importing the training/evaluation dependencies.
    import onnxruntime as ort
    spec = find_spec("basic_pitch")
    if not spec:
        raise ImportError("basic-pitch not installed")
    model = Path(spec.origin).parent / "saved_models/icassp_2022/nmp.onnx"
    if not model.is_file():
        raise FileNotFoundError(model)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    # Discard both edges of each prediction. Advance an integral number
    # of hops so note times remain aligned through long recordings.
    margin, frames = 15, 142
    window = session.get_inputs()[0].shape[1]
    padded = np.pad(y, (margin * HOP, window))
    predictions = []
    for i in range(0, len(y), frames * HOP):
        segment = padded[None, i:i+window, None]
        output = session.run(["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"],
                             {session.get_inputs()[0].name: segment})
        predictions.append(np.stack(output)[:, 0, margin:margin+frames])
        progress(20 + int(47 * i / len(y)), "Detecting notes with Basic Pitch")
    return np.concatenate(predictions, axis=1)[:, :(len(y)+HOP-1)//HOP]


def spectral_frames(y):
    import librosa
    cqt = np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=27.5, n_bins=88)).T
    peaks = maximum_filter1d(cqt, 3, axis=1) == cqt
    level = np.maximum(cqt.max(axis=1, keepdims=True), cqt.max() * .08)
    frames = peaks * cqt / np.maximum(level, 1e-7)
    return frames, np.maximum(0, np.diff(frames, axis=0, prepend=0))


def note_event(pitch, start, end, strength):
    return dict(pitch=pitch, name=NAMES[pitch % 12] + str(pitch // 12 - 1),
                frequency=round(440 * 2 ** ((pitch - 69) / 12), 4),
                startTime=start, endTime=end, duration=end-start,
                velocity=min(1., strength*1.2), confidence=strength)


def release_frame(harmonics, activation, left, right):
    """Find where the tail starts decaying faster than the sounding note."""
    if right - left < 12:
        return right
    candidates = np.arange(max(left + 8, right - 28), min(len(harmonics) - 9, right - 3))
    if not len(candidates):
        return right
    before = harmonics[candidates - 6] - harmonics[candidates]
    after = harmonics[candidates] - harmonics[candidates + 8]
    drop = np.median(after, axis=1)
    change = np.median(after - 1.7 * before, axis=1)
    falling = ((drop > .60) & (change > .23) & (np.median(before, axis=1) > -.35)
               & (activation[candidates + 8] < activation[candidates] + .06))
    if not np.any(falling):
        return right
    score = change + .15 * drop - .007 * (right - candidates)
    return int(candidates[np.argmax(np.where(falling, score, -np.inf))])


def refine_releases(y, activations, notes):
    """Check the acoustic tail of each note, in bounded batches of audio."""
    if not notes:
        return
    size, batch = 2048, 256
    seconds_per_frame = HOP / SR
    padded = np.pad(y, size // 2)
    windows = audio_windows(padded, size, HOP)
    window = np.hanning(size).astype(np.float32)
    fundamentals = 440 * 2 ** ((np.arange(21, 109) - 69) / 12)
    positions = np.minimum(fundamentals[:, None] * np.arange(1, 5) * size / SR, size // 2 - 1)
    bins = positions.astype(int)
    fractions = (positions - bins).astype(np.float32)
    ordered = sorted(notes, key=lambda note: note["endTime"])
    cursor = 0
    while cursor < len(ordered):
        first_end = round(ordered[cursor]["endTime"] / seconds_per_frame)
        start = max(0, first_end - 36)
        stop = min(len(windows), len(activations), first_end + batch + 10)
        spectra = np.abs(rfft(windows[start:stop] * window, axis=1))
        energy = spectra[:, bins] * (1 - fractions) + spectra[:, bins + 1] * fractions
        harmonics = np.log(np.maximum(median_filter(energy, size=(3, 1, 1)), 1e-4))
        while cursor < len(ordered):
            note = ordered[cursor]
            right = round(note["endTime"] / seconds_per_frame)
            if right >= first_end + batch:
                break
            left = round(note["startTime"] / seconds_per_frame)
            key = note["pitch"] - 21
            release = release_frame(harmonics[:, key], activations[start:stop, key],
                                    left - start, right - start) + start
            if release < right:
                note["endTime"] = release * seconds_per_frame
                note["duration"] = note["endTime"] - note["startTime"]
            cursor += 1


def extract_notes(y, progress):
    try:
        frames, attacks = activations(y, progress)
        engine = "Basic Pitch"
    except (ImportError, FileNotFoundError):
        frames, attacks = spectral_frames(y)
        engine = "Spectral"
    notes = []
    # Track each pitch independently, bridging short dips while keeping
    # distinct attacks on the same key.
    active = binary_closing(np.pad(frames >= .23, ((2, 2), (0, 0))),
                            structure=np.ones((3, 1)))[2:-2]
    for key, mask in enumerate(active.T):
        changes = np.diff(mask.astype(int), prepend=0, append=0)
        peaks = find_peaks(attacks[:, key], height=.5, prominence=.18, distance=6)[0]
        for start, end in zip(np.where(changes == 1)[0], np.where(changes == -1)[0]):
            cuts = [start, *peaks[(peaks >= start+6) & (peaks <= end-5)], end]
            for left, right in zip(cuts, cuts[1:]):
                if right-left < 5:
                    continue
                level = frames[left:right, key]
                if level.max() < .38 and attacks[left:right, key].max() < .46:
                    continue
                notes.append(note_event(key+21, int(left)*HOP/SR,
                                        min(len(y), int(right)*HOP)/SR, float(level.mean())))
    if engine == "Basic Pitch":
        refine_releases(y, frames, notes)
    notes.sort(key=lambda n: (n["startTime"], n["pitch"]))
    for i, n in enumerate(notes):
        n["id"] = f"n-{i}"
    return notes, engine
