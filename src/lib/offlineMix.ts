import type {Note} from '../types';

const sampleRate = 22_050;

export async function normalizedMono(buffer: AudioBuffer) {
  const length = buffer.length;
  const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  const context = new OfflineAudioContext(1, Math.ceil(buffer.duration * sampleRate), sampleRate);
  const mono = context.createBuffer(1, length, buffer.sampleRate);
  const wave = mono.getChannelData(0);
  const energy = new Float64Array(channels.length);
  let monoEnergy = 0;
  for (let i = 0; i < length; i++) {
    let value = 0;
    for (let channel = 0; channel < channels.length; channel++) {
      const sample = channels[channel][i];
      value += sample;
      energy[channel] += sample * sample;
    }
    wave[i] = value / channels.length;
    monoEnergy += wave[i] ** 2;
  }
  const loudest = Math.max(...energy);
  if (monoEnergy < .08 * loudest) wave.set(channels[energy.indexOf(loudest)]);
  const input = context.createBufferSource();
  input.buffer = mono;
  input.connect(context.destination);
  input.start();
  const samples = (await context.startRendering()).getChannelData(0);
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (samples.length < sampleRate * .2 || peak < 1e-5 || !Number.isFinite(peak)) {
    throw Error('Audio is silent or too short. Choose another recording.');
  }
  for (let i = 0; i < samples.length; i++) samples[i] /= peak;
  return samples;
}

interface WorkerResult {
  harmonic: Float32Array;
  notes: Note[];
  progress: number;
}

function runMixWorker<TKey extends 'harmonic' | 'notes'>(
  kind: 'prepare' | 'follow' | 'verify',
  response: TKey,
  samples: Float32Array,
  onProgress?: (fraction: number) => void,
  piano?: {notes:Note[];raw:Note[]},
): Promise<WorkerResult[TKey]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./offlineMix.worker.ts', import.meta.url), {type:'module'});
    worker.onmessage = (event: MessageEvent<Partial<WorkerResult>>) => {
      const value = event.data[response];
      if (value) {
        worker.terminate();
        resolve(value);
      } else if (event.data.progress !== undefined) {
        onProgress?.(event.data.progress);
      }
    };
    worker.onerror = event => {
      worker.terminate();
      reject(Error(event.message || 'The on-device arrangement engine stopped.'));
    };
    worker.postMessage({kind, samples, piano}, [samples.buffer]);
  });
}

export async function prepareOfflineMix(buffer: AudioBuffer, onProgress: (fraction: number) => void) {
  return runMixWorker('prepare', 'harmonic', await normalizedMono(buffer), onProgress);
}

export function followOfflineMix(harmonic: Float32Array) {
  return runMixWorker('follow', 'notes', harmonic);
}

export function verifyOfflinePiano(samples:Float32Array,notes:Note[],raw:Note[]){
  return runMixWorker('verify','notes',samples,undefined,{notes,raw});
}
