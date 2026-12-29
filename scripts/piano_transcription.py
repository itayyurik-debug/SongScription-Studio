"""Offline high-resolution piano note inference with the Kong CRNN."""
from importlib.util import find_spec
from math import gcd
from pathlib import Path

import numpy as np
from scipy.signal import find_peaks, resample_poly

from notes import SR, note_event


MODEL = Path(__file__).resolve().parent.parent / "models" / "piano_crnn.onnx"
SAMPLE_RATE = 16000
FRAMES_PER_SECOND = 100
HOP = SAMPLE_RATE // FRAMES_PER_SECOND
WINDOW = 10 * SAMPLE_RATE
STRIDE = WINDOW // 2
MARGIN = WINDOW // 4
OUTPUTS = ("reg_onset", "reg_offset", "frame", "velocity")


def piano_weights():
    return MODEL if MODEL.is_file() and find_spec("onnxruntime") else None


def infer(signal, session, progress):
    # Take the center five seconds of every window on the same 10 ms grid.
    # The context on both sides keeps attacks and sustains intact across joins.
    frame_count = (len(signal) + HOP - 1) // HOP
    predictions = np.empty((len(OUTPUTS), frame_count, 88), dtype=np.float32)
    window = np.zeros((1, WINDOW), dtype=np.float32)
    for start in range(0, len(signal), STRIDE):
        left, right = start - MARGIN, min(len(signal), start - MARGIN + WINDOW)
        source_start = max(0, left)
        window.fill(0)
        window[0, source_start - left:right - left] = signal[source_start:right]
        outputs = session.run(list(OUTPUTS), {"audio": window})
        frame_start = start // HOP
        count = min(STRIDE // HOP, frame_count - frame_start)
        center = MARGIN // HOP
        for target, output in zip(predictions, outputs):
            target[frame_start:frame_start + count] = output[0, center:center + count]
        progress(19 + int(48 * (frame_start + count) / frame_count), "Detecting piano notes")
    return predictions


def peaks(values, distance):
    # The regression heads predict a triangular peak around each event.
    # Use the neighboring samples to locate its center between 10 ms frames.
    padded = np.pad(values, 1)
    indices = find_peaks(padded, height=.3, distance=distance)[0]
    before, top, after = padded[indices - 1], padded[indices], padded[indices + 1]
    slope = top - np.minimum(before, after)
    shifts = (after - before) / (2 * np.maximum(slope, 1e-8))
    return indices - 1, shifts


def decode(predictions, duration):
    onset, offset, frame, velocity = predictions
    notes = []
    frame_count = len(frame)
    for key in range(88):
        attacks, attack_shifts = peaks(onset[:, key], distance=3)
        releases, release_shifts = peaks(offset[:, key], distance=5)
        inactive = np.flatnonzero(frame[:, key] <= .1)
        for index, attack in enumerate(attacks):
            limit = frame_count
            if index + 1 < len(attacks):
                limit = attacks[index + 1] + attack_shifts[index + 1]
            start = max(0., (attack + attack_shifts[index]) / FRAMES_PER_SECOND)
            first_inactive = inactive.searchsorted(attack + 1)
            disappearance = inactive[first_inactive] if first_inactive < len(inactive) else frame_count
            end_frame = min(disappearance, limit)
            first_release = releases.searchsorted(attack + 1)
            for release_index in range(first_release, len(releases)):
                peak = releases[release_index]
                release = peak + release_shifts[release_index]
                if release > end_frame:
                    break
                # A sharp drop supports an offset even if low-confidence
                # frame activity persists through a long decay.
                drop = frame[max(attack, peak - 3), key] - frame[min(frame_count - 1, peak + 4), key]
                if (attack + end_frame) / 2 < release or drop >= .25:
                    end_frame = release
                    break
            end = min(duration, end_frame / FRAMES_PER_SECOND)
            if end - start < .02:
                continue
            note = note_event(key + 21, float(start), float(end), float(onset[attack, key]))
            note["velocity"] = float(np.clip(velocity[attack, key], 1 / 127, 1))
            notes.append(note)
    notes.sort(key=lambda note: (note["startTime"], note["pitch"]))
    return [dict(note, id=f"n-{index}") for index, note in enumerate(notes)]


def from_piano(y, weights, progress):
    import onnxruntime as ort

    progress(17, "Loading the piano transcription model")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    session = ort.InferenceSession(str(weights), options, providers=["CPUExecutionProvider"])
    divisor = gcd(SAMPLE_RATE, SR)
    signal = resample_poly(y, SAMPLE_RATE // divisor, SR // divisor).astype(np.float32, copy=False)
    return decode(infer(signal, session, progress), len(y) / SR)
