export type NoteName = 'C' | 'C#' | 'D' | 'D#' | 'E' | 'F' | 'F#' | 'G' | 'G#' | 'A' | 'A#' | 'B';

export interface Note {
  id: string;
  pitch: number; // MIDI pitch number (60 = C4)
  name: string; // e.g. "C4"
  frequency: number;
  startTime: number; // seconds
  endTime: number; // seconds
  duration: number; // seconds
  velocity: number; // 0-1
  confidence: number; // 0-1
  part?: 'melody' | 'accompaniment';
  upperVoice?: boolean;
  reduced?: boolean;
  detached?: boolean;
}

export interface Chord {
  id: string;
  symbol: string; // e.g. "Am7"
  root: string; // e.g. "A"
  quality: string; // e.g. "m7"
  startTime: number;
  endTime: number;
  duration: number;
  notes: Note[]; // chord tones
  confidence: number;
}

export interface Section {
  manualForm?: boolean;
  repeatId?: string;
  id: string;
  label: string;
  startTime: number;
  endTime: number;
  timeSignature: TimeSignature;
  measures: Measure[];
  confidence: number;
}

export interface Measure {
  solo?: string;
  key?: string;
  scale?: string;
  bpm?: number;
  partial?: boolean;
  beats?: string[];
  beatTimes?: number[];
  ending?: {number: 1 | 2; start: boolean; end: boolean};
  chordLabel?: boolean;
  systemStart?: boolean;
  repeatStart?: boolean;
  repeatEnd?: boolean;
  id: string;
  index: number;
  startTime: number;
  endTime: number;
  timeSignature: TimeSignature;
  grouping: number[]; // e.g. [3,2] for 5/8
  chords: Chord[];
  notes: Note[];
}

export interface TimeSignature {
  numerator: number;
  denominator: number;
  grouping: number[]; // e.g. [3,2] for 5/8
  label: string; // e.g. "5/8"
}

export type Mode = 'exact' | 'arrangement' | 'chords';

export const MODE_LABELS: Record<Mode, string> = {
  exact: 'Exact',
  arrangement: 'Arrangement',
  chords: 'Chord Progression',
};

export const TRANSCRIPTION_ENGINES = {
  ensemble: 'Instrument in ensemble',
  auto: 'Automatic',
  piano: 'High-resolution piano',
  native: 'Studio Piano DSP (experimental)',
  klangio: 'Klangio Piano (cloud)',
  muscriptor: 'MuScriptor Small',
  demucs: 'Demucs stem separation',
  basic: 'Basic Pitch',
} as const;
export type TranscriptionEngine = keyof typeof TRANSCRIPTION_ENGINES;

function isPianoInstrument(instrument: string) {
  return ['piano','acoustic-piano','upright-piano'].includes(instrument);
}

export function isExactPiano(mode: Mode, instrument: string, fullBand: boolean) {
  return mode==='exact' && !fullBand && isPianoInstrument(instrument);
}

export function klangioPianoModel(mode: Mode, instrument: string, fullBand: boolean) {
  if (fullBand || !isPianoInstrument(instrument) || mode==='chords') return undefined;
  return mode==='arrangement'?'piano_arrangement':'piano';
}

export function resolveTranscriptionEngine(
  engine: TranscriptionEngine, mode: Mode, instrument: string, fullBand: boolean,
): Exclude<TranscriptionEngine, 'auto'> {
  if (engine !== 'auto') return engine;
  return isExactPiano(mode,instrument,fullBand)?'piano':'basic';
}

export function transcriptionTimeout(engine: TranscriptionEngine) {
  return (engine === 'basic' ? 15 : 30) * 60_000;
}

export interface SongAnalysis {
  mode?: Mode;
  engine?: string;
  engineWarning?: string;
  id: string;
  title: string;
  bpm: number;
  key: string;
  scale: 'major' | 'minor';
  timeSignature: TimeSignature;
  duration: number;
  notes: Note[];
  chords: Chord[];
  sections: Section[];
  leadNotes?: Note[]; // Lead pitch estimates in concert pitch
  onsets: number[]; // onset times in seconds
  fullBand?: boolean; // true when Full Band / Auto-Detect All Instruments mode is active
}

export type ViewTab = 'leadSheet' | 'chordChart' | 'sheetMusic' | 'pianoRoll';

export interface PlaybackState {
  isPlaying: boolean;
  currentTime: number; // seconds
  duration: number;
  isLooping: boolean;
  tempo: number; // 0.5 to 1.5
  metronomeEnabled: boolean;
  mixPiano: number; // 0-1 piano vs original audio
  volume: number;
}

export interface TimeSignaturePreset {
  value: string; // e.g. "5/8"
  numerator: number;
  denominator: number;
  groupings: number[][]; // possible groupings
  defaultGrouping: number[];
}
