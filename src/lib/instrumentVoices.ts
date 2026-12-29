import {isAndroidStudio} from './androidStudio';
import { saxMidiProgram } from './musicTheory';
import workletUrl from './samplePlayer.worklet?worker&url';

const programs: Record<string, number> = {
  'acoustic-piano': 0, 'upright-piano': 1, 'electric-piano': 4, wurlitzer: 5,
  clavinet: 7, harpsichord: 6, 'pipe-organ': 19, accordion: 21, celesta: 8,
  marimba: 12, vibraphone: 11, xylophone: 13, glockenspiel: 9,
  trumpet: 56, 'piccolo-trumpet': 56, cornet: 56, flugelhorn: 56,
  'french-horn': 60, 'tenor-trombone': 57, 'bass-trombone': 57, euphonium: 58, tuba: 58,
  flute: 73, piccolo: 72, 'alto-flute': 73, oboe: 68, 'english-horn': 69,
  clarinet: 71, 'bass-clarinet': 71, bassoon: 70, contrabassoon: 70, recorder: 74,
  violin: 40, viola: 41, cello: 42, contrabass: 43, harp: 46,
  'acoustic-guitar': 25, 'classical-guitar': 24, 'electric-guitar': 27,
  'overdriven-guitar': 29, 'acoustic-bass': 32, 'electric-fingered-bass': 33, 'slap-bass': 36,
  oud: 24, bouzouki: 25, banjo: 105, mandolin: 25,
  'lead-vocal': 53, 'choir-pad': 52, 'analog-synth-lead': 81, 'bass-synth': 38,
  'drum-kit': 0, timpani: 47,
};

// The bank includes these GS variants alongside the standard GM programs.
const banks: Record<string, number> = {
  'piccolo-trumpet': 1, cornet: 1, 'french-horn': 1, 'bass-trombone': 1,
  bouzouki: 8, mandolin: 16,
};

export type SampleEvent = {
  time: number;
  channel: number;
  key: number;
  velocity: number;
};

export type SampleCommand =
  | { type: 'mix'; score: number; chords: boolean }
  | { type: 'load'; bank: ArrayBuffer }
  | { type: 'play'; program: number; bank: number; bend: number; events: SampleEvent[] }
  | { type: 'stop' };

export function samplePreset(id: string) {
  return { program: saxMidiProgram(id) ?? programs[id] ?? 0, bank: banks[id] ?? 0 };
}

async function addSampleWorklet(ctx: AudioContext, signal: AbortSignal) {
  if (!isAndroidStudio || !import.meta.env.PROD) {
    await ctx.audioWorklet.addModule(workletUrl);
    return;
  }

  // Load the self-contained bundle through the page's asset request path.
  const response = await fetch(workletUrl, {signal});
  if (!response.ok) throw new Error('The instrument sample player could not be loaded.');
  const bundle = new Blob([await response.arrayBuffer()], {type: 'application/javascript'});
  const url = URL.createObjectURL(bundle);
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadSamplePlayer(ctx: AudioContext, signal: AbortSignal) {
  const [response] = await Promise.all([
    fetch(import.meta.env.BASE_URL + 'sounds/GeneralUser-GS.sf2', {signal}),
    addSampleWorklet(ctx, signal),
  ]);
  if (!response.ok) throw new Error('The instrument sample bank could not be downloaded.');
  const bank = await response.arrayBuffer();
  const node = new AudioWorkletNode(ctx, 'studio-sample-player', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  await new Promise<void>((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener('abort', abort);
      node.port.onmessage = null;
      node.onprocessorerror = null;
    }
    function abort() {
      cleanup();
      node.port.close();
      reject(new DOMException('Instrument loading was cancelled.', 'AbortError'));
    }
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, {once: true});
    node.onprocessorerror = () => {
      cleanup();
      node.port.close();
      reject(new Error('The instrument sample player could not start.'));
    };
    node.port.onmessage = ({data}: MessageEvent<{error?: string}>) => {
      cleanup();
      if (data.error) {
        node.port.close();
        reject(new Error(data.error));
      } else {
        resolve();
      }
    };
    node.port.postMessage({type: 'load', bank} satisfies SampleCommand, [bank]);
  });
  return node;
}

export function scheduleClick(ctx: AudioContext, output: AudioNode, hz: number, volume: number, at: number, end: number) {
  const oscillator = ctx.createOscillator();
  const envelope = ctx.createGain();
  oscillator.frequency.value = hz;
  envelope.gain.setValueAtTime(.0001, at);
  envelope.gain.linearRampToValueAtTime(volume, at + .008);
  envelope.gain.exponentialRampToValueAtTime(.0001, end + .025);
  oscillator.connect(envelope).connect(output);
  oscillator.start(at);
  oscillator.stop(end + .03);
}
