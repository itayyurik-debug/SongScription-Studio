/**
 * Client-side audio analysis engine using the Web Audio API.
 * Provides:
 *  - Fundamental frequency (monophonic pitch) detection via autocorrelation
 *  - Polyphonic note detection via FFT spectral peaks + harmonic grouping
 *  - Onset detection via spectral flux
 *  - Tempo estimation via onset autocorrelation
 */

import type { Note } from '../types';
import { freqToMidi, midiToFreq, midiToNoteName, pitchClass } from './musicTheory';

const AUDIOContextConstructor = window.AudioContext || (window as any).webkitAudioContext;

/** Resample/download-free audio buffer loader. */
export async function loadAudioFile(file: File): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer();
  const ctx = new AUDIOContextConstructor();
  const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
  return audioBuffer;
}

/** Get mono Float32Array from an AudioBuffer. */
export function bufferToMono(buffer: AudioBuffer): Float32Array {
  const channelData = buffer.getChannelData(0);
  return new Float32Array(channelData);
}

/** Detect fundamental frequency using autocorrelation. Returns Hz or null. */
export function detectFundamentalFreq(
  samples: Float32Array,
  sampleRate: number,
  minFreq = 50,
  maxFreq = 2000
): number | null {
  const size = samples.length;
  const minPeriod = Math.floor(sampleRate / maxFreq);
  const maxPeriod = Math.floor(sampleRate / minFreq);

  // autocorrelation
  const best = { lag: 0, corr: 0 };
  for (let lag = minPeriod; lag <= maxPeriod; lag++) {
    let sum = 0;
    for (let i = 0; i < size - lag; i++) {
      sum += samples[i] * samples[i + lag];
    }
    if (sum > best.corr) {
      best.corr = sum;
      best.lag = lag;
    }
  }

  if (best.lag === 0) return null;
  return sampleRate / best.lag;
}

/** Spectral peak picking from an FFT magnitude array.
 * Returns array of {frequency, magnitude} sorted by magnitude desc.
 */
export function spectralPeaks(
  magnitudes: Float32Array,
  freqs: Float32Array,
  minFreq = 40,
  maxFreq = 2000,
  maxPeaks = 40
): Array<{ frequency: number; magnitude: number }> {
  const peaks: Array<{ frequency: number; magnitude: number }> = [];
  const half = magnitudes.length;

  for (let i = 2; i < half - 2; i++) {
    const f = freqs[i];
    if (f < minFreq || f > maxFreq) continue;
    if (
      magnitudes[i] > magnitudes[i - 1] &&
      magnitudes[i] > magnitudes[i + 1] &&
      magnitudes[i] > magnitudes[i - 2] &&
      magnitudes[i] > magnitudes[i + 2]
    ) {
      peaks.push({ frequency: f, magnitude: magnitudes[i] });
    }
  }

  peaks.sort((a, b) => b.magnitude - a.magnitude);
  return peaks.slice(0, maxPeaks);
}

/** Group spectral peaks into note candidates by harmonic matching.
 * Returns detected notes with midi pitch and confidence.
 */
export function groupPeaksIntoNotes(
  peaks: Array<{ frequency: number; magnitude: number }>,
  sampleRate: number
): Note[] {
  const notes: Note[] = [];
  const used = new Array(peaks.length).fill(false);

  const minNoteMidi = 21; // A0
  const maxNoteMidi = 108; // C8

  for (let i = 0; i < peaks.length; i++) {
    if (used[i]) continue;
    const fundamental = peaks[i].frequency;
    const midi = freqToMidi(fundamental);
    if (midi < minNoteMidi || midi > maxNoteMidi) continue;

    // Build harmonic template: check 2nd, 3rd, 4th harmonics
    let harmonicScore = 0;
    let harmonicCount = 0;
    for (let h = 2; h <= 4; h++) {
      const target = fundamental * h;
      const best = peaks.reduce((best, p) => {
        const err = Math.abs(p.frequency - target) / target;
        return err < 0.02 && p.magnitude > best.magnitude ? p : best;
      }, { frequency: 0, magnitude: 0 });
      if (best.magnitude > 0) {
        harmonicScore += best.magnitude;
        harmonicCount++;
      }
    }

    const confidence = Math.min(0.5 + 0.5 * (harmonicCount / 3) * (peaks[i].magnitude / (peaks[0]?.magnitude || 1)), 1);

    notes.push({
      id: `note-${Date.now()}-${i}`,
      pitch: Math.round(midi),
      name: midiToNoteName(Math.round(midi)),
      frequency: fundamental,
      startTime: 0, // filled by transcription
      endTime: 0,
      duration: 0,
      velocity: Math.min(peaks[i].magnitude, 1),
      confidence,
    });
    used[i] = true;
  }

  notes.sort((a, b) => b.confidence - a.confidence);
  return notes.slice(0, 24);
}

/** Onset detection via spectral flux between consecutive FFT frames.
 * Returns onset times in seconds relative to buffer start.
 */
export function detectOnsets(
  buffer: AudioBuffer,
  sampleRate: number,
  fftSize = 2048,
  hop = 512
): number[] {
  const channel = buffer.getChannelData(0);
  const frameCount = Math.floor((channel.length - fftSize) / hop) + 1;

  // Simple magnitude spectrum approximation using Goertzel-ish energy per band
  // We compute spectral flux: sum of sqrt(magnitude) differences
  const spectrum: Float32Array[] = [];
  for (let f = 0; f < frameCount; f++) {
    const start = f * hop;
    const frame = channel.subarray(start, start + fftSize);
    // Apply a simple Hann window
    const mags = new Float32Array(fftSize / 2);
    for (let k = 1; k < fftSize / 2; k++) {
      let real = 0;
      let imag = 0;
      for (let n = 0; n < fftSize; n++) {
        const ang = (2 * Math.PI * k * n) / fftSize;
        real += frame[n] * Math.cos(ang);
        imag -= frame[n] * Math.sin(ang);
      }
      mags[k] = Math.sqrt(real * real + imag * imag) / fftSize;
    }
    spectrum.push(mags);
  }

  const flux: number[] = [];
  for (let f = 1; f < frameCount; f++) {
    let sum = 0;
    for (let k = 0; k < fftSize / 2; k++) {
      const d = spectrum[f][k] - spectrum[f - 1][k];
      if (d > 0) sum += d;
    }
    flux.push(sum);
  }

  // Adaptive threshold
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  const std = Math.sqrt(flux.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / flux.length);
  const threshold = mean + 1.5 * std;

  const onsets: number[] = [];
  for (let f = 1; f < flux.length; f++) {
    if (flux[f] > threshold && flux[f] > flux[f - 1]) {
      onsets.push((f * hop) / sampleRate);
    }
  }

  // Minimum spacing between onsets (50ms)
  const spaced: number[] = [];
  let last = -1;
  for (const o of onsets) {
    if (o - last > 0.05) {
      spaced.push(o);
      last = o;
    }
  }
  return spaced;
}

/** Estimate tempo (BPM) from onset times via autocorrelation of inter-onset intervals. */
export function estimateTempoFromOnsets(onsets: number[]): number {
  if (onsets.length < 4) return 120;
  const iois: number[] = [];
  for (let i = 1; i < onsets.length; i++) {
    const ioi = onsets[i] - onsets[i - 1];
    if (ioi > 0.1 && ioi < 2.0) iois.push(ioi);
  }
  if (iois.length === 0) return 120;

  // Candidate period range: 30-220 BPM -> 0.27s to 2.0s per beat
  let bestBpm = 120;
  let bestScore = 0;
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const spb = 60 / bpm;
    let score = 0;
    for (const ioi of iois) {
      const ratio = ioi / spb;
      // score if ioi is close to an integer multiple of spb (1, 1.5, 2, 3, 4)
      const nearestInt = Math.round(ratio);
      if (nearestInt >= 1 && nearestInt <= 4) {
        const err = Math.abs(ratio - nearestInt) / nearestInt;
        score += Math.exp(-err * 4);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }
  return Math.round(bestBpm * 2) / 2;
}
