"""Fit the clean-piano verifier on aligned user-provided 22.05 kHz WAV/MIDI pairs."""
import argparse

import numpy as np
import soundfile as sf
from scipy.optimize import minimize
from scipy.signal import lfilter

from benchmark_piano import reference
from native_piano import detect, RATE
from piano_focus import piano_descriptors


def augment(y):
    yield y
    room = y.copy()
    room[820:] += .18*y[:-820]
    yield lfilter([.55,.45],[1],room).astype('f')
    noise = np.random.default_rng(3).normal(0,.002,len(y)).astype('f')
    yield np.tanh(y*1.65)+noise


def fit(pairs):
    rows, labels = [], []
    for events, signal in pairs:
        for y in augment(signal):
            raw = detect(y, lambda *_: None)
            if not raw:
                continue
            rows.extend(piano_descriptors(y,raw))
            labels.extend(int(any(n["pitch"]==p and abs(n["startTime"]-s)<=.05
                                  for s,_,p in events)) for n in raw)
    if len(set(labels))<2:
        raise ValueError("Need both true and false detections.")
    x = np.column_stack([np.ones(len(rows)),rows])
    target = np.asarray(labels)
    scale = x.std(axis=0).clip(.08)

    def loss(w):
        z = x@(w/scale)
        error = np.logaddexp(0,z).sum()-z@target+.5*w@w
        gradient = (1/(1+np.exp(-z))-target)@x/scale+w
        return error, gradient

    result = minimize(loss,np.zeros(len(scale)),jac=True,method="BFGS")
    if not result.success:
        raise RuntimeError(result.message)
    return result.x/scale


def load_pairs(paths):
    for wav,midi in paths:
        audio,rate = sf.read(wav,dtype="float32")
        if rate != RATE or audio.ndim != 1:
            raise ValueError("Expected mono 22050 Hz WAV")
        yield reference(midi),audio


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pair",nargs=2,metavar=("WAV","MIDI"),action="append",required=True)
    print(fit(load_pairs(parser.parse_args().pair)).round(6).tolist())
