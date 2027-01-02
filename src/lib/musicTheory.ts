/**
 * Music theory helpers: note names, frequencies, chord symbols, key detection.
 */
import type { Note, NoteName, SongAnalysis } from '../types';

const NOTE_NAMES: NoteName[] = [
  'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B',
];

export const A4_FREQ = 440;

/** Convert MIDI pitch number to frequency (Hz). */
export function midiToFreq(midi: number): number {
  return A4_FREQ * Math.pow(2, (midi - 69) / 12);
}

/** Convert frequency (Hz) to MIDI pitch number (float). */
export function freqToMidi(freq: number): number {
  if (freq <= 0) return 0;
  return 69 + 12 * Math.log2(freq / A4_FREQ);
}

/** Convert MIDI pitch number to note name + octave, e.g. 60 -> "C4". */
export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  const index = ((rounded % 12) + 12) % 12;
  return NOTE_NAMES[index] + octave;
}

/** Convert frequency to note name. */
export function freqToNoteName(freq: number): string {
  return midiToNoteName(Math.round(freqToMidi(freq)));
}

/** Parse a note name like "C4" into a MIDI pitch number. */
export function noteNameToMidi(name: string): number {
  const match = name.match(/^([A-G])(#|b)?(-?\d+)$/);
  if (!match) return 60;
  const [, letter, accidental, octave] = match;
  const base = NOTE_NAMES.indexOf(letter as NoteName);
  let semitone = base;
  if (accidental === '#') semitone += 1;
  if (accidental === 'b') semitone -= 1;
  const oct = parseInt(octave, 10);
  return (oct + 1) * 12 + semitone;
}

/** Get the pitch class (0-11) of a MIDI number. */
export function pitchClass(midi: number): number {
  return ((Math.round(midi) % 12) + 12) % 12;
}

/** Common chord qualities mapped to semitone intervals from root. */
export const CHORD_INTERVALS: Record<string, number[]> = {
  maj: [0, 4, 7],
  m: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  '9': [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  add9: [0, 4, 7, 14],
  m11: [0, 3, 7, 10, 14, 17],
  13: [0, 4, 7, 10, 14, 21],
};

export interface ChordCandidate {
  symbol: string;
  root: NoteName;
  quality: string;
  score: number;
  matchedPitches: number[];
}

/**
 * Detect the best chord symbol from a set of pitch classes present in a window.
 * Returns a scored candidate list.
 */
export function detectChordFromPitches(
  pitchClasses: number[], // 0-11 present in window
  rootPreference: NoteName = 'C'
): ChordCandidate[] {
  const pcSet = new Set(pitchClasses.map(p => ((p % 12) + 12) % 12));
  const candidates: ChordCandidate[] = [];

  for (const root of NOTE_NAMES) {
    const rootPc = NOTE_NAMES.indexOf(root);
    for (const [quality, intervals] of Object.entries(CHORD_INTERVALS)) {
      const chordPcs = new Set(intervals.map(i => (rootPc + i) % 12));
      // Count how many chord tones are present
      let matched = 0;
      for (const pc of chordPcs) {
        if (pcSet.has(pc)) matched++;
      }
      const total = chordPcs.size;
      const coverage = matched / total;
      // Use the template itself, including the major third in maj7 and maj9.
      const core = intervals.slice(0, 3);
      if (!core.every(i => pcSet.has((rootPc + i) % 12))) continue;
      if (matched !== total || total > 5) continue;
      const suspended = quality.startsWith('sus');
      if (suspended && [3, 4].some(i => pcSet.has((rootPc + i) % 12))) continue;
      const score = coverage - (suspended ? .13 : quality === 'add9' ? .05 : 0);
      if (matched > 0) {
        candidates.push({
          symbol: root + quality,
          root: root as NoteName,
          quality,
          score,
          matchedPitches: Array.from(pcSet).filter(pc => chordPcs.has(pc)),
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, 5);
}

/** Detect key (tonic + major/minor) from a collection of pitch classes using Krumhansl-like profiles. */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export function detectKey(pitchClasses: number[]): { key: NoteName; scale: 'major' | 'minor'; confidence: number } {
  const chroma = new Array(12).fill(0);
  for (const pc of pitchClasses) chroma[((pc % 12) + 12) % 12]++;

  const total = chroma.reduce((a, b) => a + b, 0) || 1;
  const normalized = chroma.map(c => c / total);

  let bestMajor = { key: 'C' as NoteName, r: -2 };
  let bestMinor = { key: 'C' as NoteName, r: -2 };

  for (let tonic = 0; tonic < 12; tonic++) {
    // correlate profile with normalized chroma rotated by tonic
    let rMajor = 0, rMinor = 0;
    for (let i = 0; i < 12; i++) {
      rMajor += MAJOR_PROFILE[i] * normalized[(tonic + i) % 12];
      rMinor += MINOR_PROFILE[i] * normalized[(tonic + i) % 12];
    }
    if (rMajor > bestMajor.r) bestMajor = { key: NOTE_NAMES[tonic], r: rMajor };
    if (rMinor > bestMinor.r) bestMinor = { key: NOTE_NAMES[tonic], r: rMinor };
  }

  if (bestMajor.r >= bestMinor.r) {
    return { key: bestMajor.key, scale: 'major', confidence: Math.min(bestMajor.r, 1) };
  }
  return { key: bestMinor.key, scale: 'minor', confidence: Math.min(bestMinor.r, 1) };
}

/** Format a chord symbol nicely. */
export function formatChordSymbol(root: string, quality: string): string {
  const qMap: Record<string, string> = {
    maj: '', m: 'm', dim: '°', aug: '+', '7': '7', maj7: 'maj7', m7: 'm7',
    m7b5: 'm7♭5', dim7: '°7', sus2: 'sus2', sus4: 'sus4', '6': '6', m6: 'm6',
    '9': '9', maj9: 'maj9', m9: 'm9', add9: 'add9', m11: 'm11', 13: '13',
  };
  return root + (qMap[quality] ?? quality);
}

/** Transpose a MIDI pitch by semitones. */
export function transposeMidi(midi: number, semitones: number): number {
  return midi + semitones;
}

/** Transpose a note name by semitones, returning new note name. */
export function transposeNoteName(name: string, semitones: number): string {
  const midi = noteNameToMidi(name);
  return midiToNoteName(midi + semitones);
}

/** Instrument definitions with transposition, clef, and synth voice config. */
export interface InstrumentVoice {
  id: string;
  name: string;
  family: string;
  transposition: number; // Semitones added to written pitch to obtain concert pitch
  clef: 'treble' | 'bass' | 'alto' | 'percussion' | 'grand';
  range: { low: number; high: number };
  synthType: 'piano' | 'epiano' | 'organ' | 'harpsichord' | 'clavinet' | 'accordion' | 'celesta' | 'glockenspiel' | 'synth' | 'pad' | 'choir' | 'vocal' | 'brass' | 'sax' | 'woodwind' | 'string' | 'guitar' | 'bass' | 'pluck' | 'drum';
}

export const INSTRUMENTS: InstrumentVoice[] = [
  // Keyboards & Mallet
  { id: 'acoustic-piano', name: 'Acoustic Grand Piano', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 21, high: 108 }, synthType: 'piano' },
  { id: 'upright-piano', name: 'Upright Piano', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 24, high: 96 }, synthType: 'piano' },
  { id: 'electric-piano', name: 'Electric Piano (Rhodes)', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 36, high: 96 }, synthType: 'epiano' },
  { id: 'wurlitzer', name: 'Wurlitzer', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 40, high: 88 }, synthType: 'epiano' },
  { id: 'clavinet', name: 'Clavinet', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 36, high: 84 }, synthType: 'clavinet' },
  { id: 'harpsichord', name: 'Harpsichord', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 36, high: 96 }, synthType: 'harpsichord' },
  { id: 'pipe-organ', name: 'Pipe Organ', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 24, high: 96 }, synthType: 'organ' },
  { id: 'accordion', name: 'Accordion', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 36, high: 84 }, synthType: 'accordion' },
  { id: 'celesta', name: 'Celesta', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 60, high: 108 }, synthType: 'celesta' },
  { id: 'marimba', name: 'Marimba', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 40, high: 96 }, synthType: 'pluck' },
  { id: 'vibraphone', name: 'Vibraphone', family: 'Keyboards & Mallet', transposition: 0, clef: 'grand', range: { low: 54, high: 90 }, synthType: 'pluck' },
  { id: 'xylophone', name: 'Xylophone', family: 'Keyboards & Mallet', transposition: 0, clef: 'treble', range: { low: 67, high: 103 }, synthType: 'pluck' },
  { id: 'glockenspiel', name: 'Glockenspiel', family: 'Keyboards & Mallet', transposition: 0, clef: 'treble', range: { low: 79, high: 115 }, synthType: 'glockenspiel' },

  // Saxophones (transposing)
  { id: 'soprano-sax', name: 'Soprano Sax', family: 'Saxophones', transposition: -2, clef: 'treble', range: { low: 56, high: 88 }, synthType: 'sax' },
  { id: 'alto-sax', name: 'Alto Sax', family: 'Saxophones', transposition: -9, clef: 'treble', range: { low: 49, high: 81 }, synthType: 'sax' },
  { id: 'tenor-sax', name: 'Tenor Sax', family: 'Saxophones', transposition: -14, clef: 'treble', range: { low: 44, high: 76 }, synthType: 'sax' },
  { id: 'baritone-sax', name: 'Baritone Sax', family: 'Saxophones', transposition: -21, clef: 'treble', range: { low: 36, high: 69 }, synthType: 'sax' },
  { id: 'bass-sax', name: 'Bass Sax', family: 'Saxophones', transposition: -26, clef: 'treble', range: { low: 32, high: 63 }, synthType: 'sax' },

  // Brass
  { id: 'trumpet', name: 'Trumpet', family: 'Brass', transposition: -2, clef: 'treble', range: { low: 58, high: 94 }, synthType: 'brass' },
  { id: 'piccolo-trumpet', name: 'Piccolo Trumpet', family: 'Brass', transposition: -2, clef: 'treble', range: { low: 70, high: 106 }, synthType: 'brass' },
  { id: 'cornet', name: 'Cornet', family: 'Brass', transposition: -2, clef: 'treble', range: { low: 58, high: 86 }, synthType: 'brass' },
  { id: 'flugelhorn', name: 'Flugelhorn', family: 'Brass', transposition: -2, clef: 'treble', range: { low: 58, high: 86 }, synthType: 'brass' },
  { id: 'french-horn', name: 'French Horn', family: 'Brass', transposition: -7, clef: 'treble', range: { low: 43, high: 79 }, synthType: 'brass' },
  { id: 'tenor-trombone', name: 'Tenor Trombone', family: 'Brass', transposition: 0, clef: 'bass', range: { low: 40, high: 72 }, synthType: 'brass' },
  { id: 'bass-trombone', name: 'Bass Trombone', family: 'Brass', transposition: 0, clef: 'bass', range: { low: 34, high: 64 }, synthType: 'brass' },
  { id: 'euphonium', name: 'Euphonium', family: 'Brass', transposition: 0, clef: 'bass', range: { low: 39, high: 70 }, synthType: 'brass' },
  { id: 'tuba', name: 'Tuba', family: 'Brass', transposition: 0, clef: 'bass', range: { low: 28, high: 60 }, synthType: 'brass' },

  // Woodwinds
  { id: 'flute', name: 'Flute', family: 'Woodwinds', transposition: 0, clef: 'treble', range: { low: 67, high: 103 }, synthType: 'woodwind' },
  { id: 'piccolo', name: 'Piccolo', family: 'Woodwinds', transposition: 0, clef: 'treble', range: { low: 79, high: 115 }, synthType: 'woodwind' },
  { id: 'alto-flute', name: 'Alto Flute (G)', family: 'Woodwinds', transposition: -7, clef: 'treble', range: { low: 60, high: 96 }, synthType: 'woodwind' },
  { id: 'oboe', name: 'Oboe', family: 'Woodwinds', transposition: 0, clef: 'treble', range: { low: 64, high: 91 }, synthType: 'woodwind' },
  { id: 'english-horn', name: 'English Horn (F)', family: 'Woodwinds', transposition: -7, clef: 'treble', range: { low: 55, high: 83 }, synthType: 'woodwind' },
  { id: 'clarinet', name: 'Clarinet', family: 'Woodwinds', transposition: -2, clef: 'treble', range: { low: 55, high: 91 }, synthType: 'woodwind' },
  { id: 'bass-clarinet', name: 'Bass Clarinet', family: 'Woodwinds', transposition: -9, clef: 'treble', range: { low: 43, high: 75 }, synthType: 'woodwind' },
  { id: 'bassoon', name: 'Bassoon', family: 'Woodwinds', transposition: 0, clef: 'bass', range: { low: 34, high: 66 }, synthType: 'woodwind' },
  { id: 'contrabassoon', name: 'Contrabassoon', family: 'Woodwinds', transposition: 0, clef: 'bass', range: { low: 28, high: 58 }, synthType: 'woodwind' },
  { id: 'recorder', name: 'Recorder', family: 'Woodwinds', transposition: 0, clef: 'treble', range: { low: 60, high: 96 }, synthType: 'woodwind' },

  // Strings
  { id: 'violin', name: 'Violin', family: 'Strings', transposition: 0, clef: 'treble', range: { low: 55, high: 103 }, synthType: 'string' },
  { id: 'viola', name: 'Viola', family: 'Strings', transposition: 0, clef: 'alto', range: { low: 48, high: 86 }, synthType: 'string' },
  { id: 'cello', name: 'Cello', family: 'Strings', transposition: 0, clef: 'bass', range: { low: 36, high: 76 }, synthType: 'string' },
  { id: 'contrabass', name: 'Contrabass', family: 'Strings', transposition: 0, clef: 'bass', range: { low: 24, high: 57 }, synthType: 'string' },
  { id: 'harp', name: 'Concert Harp', family: 'Strings', transposition: 0, clef: 'grand', range: { low: 31, high: 100 }, synthType: 'pluck' },

  // Guitars & Bass
  { id: 'acoustic-guitar', name: 'Acoustic Guitar (Steel)', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 40, high: 88 }, synthType: 'guitar' },
  { id: 'classical-guitar', name: 'Classical Guitar (Nylon)', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 40, high: 84 }, synthType: 'guitar' },
  { id: 'electric-guitar', name: 'Clean Electric Guitar', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 40, high: 96 }, synthType: 'guitar' },
  { id: 'overdriven-guitar', name: 'Overdriven Guitar', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 40, high: 96 }, synthType: 'guitar' },
  { id: 'acoustic-bass', name: 'Acoustic Bass', family: 'Guitars & Bass', transposition: 0, clef: 'bass', range: { low: 28, high: 60 }, synthType: 'bass' },
  { id: 'electric-fingered-bass', name: 'Electric Fingered Bass', family: 'Guitars & Bass', transposition: 0, clef: 'bass', range: { low: 28, high: 64 }, synthType: 'bass' },
  { id: 'slap-bass', name: 'Slap Bass', family: 'Guitars & Bass', transposition: 0, clef: 'bass', range: { low: 28, high: 64 }, synthType: 'bass' },
  { id: 'oud', name: 'Oud', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 43, high: 82 }, synthType: 'pluck' },
  { id: 'bouzouki', name: 'Bouzouki', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 45, high: 84 }, synthType: 'pluck' },
  { id: 'banjo', name: 'Banjo', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 48, high: 90 }, synthType: 'pluck' },
  { id: 'mandolin', name: 'Mandolin', family: 'Guitars & Bass', transposition: 0, clef: 'treble', range: { low: 55, high: 100 }, synthType: 'pluck' },

  // Vocals & Synth
  { id: 'lead-vocal', name: 'Lead Vocal', family: 'Vocals & Synth', transposition: 0, clef: 'treble', range: { low: 48, high: 84 }, synthType: 'vocal' },
  { id: 'choir-pad', name: 'Choir / Pad', family: 'Vocals & Synth', transposition: 0, clef: 'grand', range: { low: 36, high: 84 }, synthType: 'choir' },
  { id: 'analog-synth-lead', name: 'Analog Synth Lead', family: 'Vocals & Synth', transposition: 0, clef: 'treble', range: { low: 48, high: 96 }, synthType: 'synth' },
  { id: 'bass-synth', name: 'Bass Synth', family: 'Vocals & Synth', transposition: 0, clef: 'bass', range: { low: 24, high: 60 }, synthType: 'bass' },

  // Percussion
  { id: 'drum-kit', name: 'Standard Drum Kit', family: 'Percussion & Drums', transposition: 0, clef: 'percussion', range: { low: 35, high: 81 }, synthType: 'drum' },
  { id: 'timpani', name: 'Timpani', family: 'Percussion & Drums', transposition: 0, clef: 'bass', range: { low: 36, high: 60 }, synthType: 'drum' },
] as const;

export function getInstrument(id: string): InstrumentVoice | undefined {
  return INSTRUMENTS.find(i => i.id === id);
}

export function getInstrumentsByFamily(): Record<string, InstrumentVoice[]> {
  const grouped: Record<string, InstrumentVoice[]> = {};
  for (const inst of INSTRUMENTS) {
    if (!grouped[inst.family]) grouped[inst.family] = [];
    grouped[inst.family].push(inst);
  }
  return grouped;
}

/** Convert concert pitch MIDI to written pitch MIDI for a transposing instrument. */
export function concertToWritten(midi: number, instrument: InstrumentVoice): number {
  return midi - instrument.transposition;
}

/** Convert written pitch MIDI to concert pitch MIDI for playback. */
export function writtenToConcert(midi: number, instrument: InstrumentVoice): number {
  return midi + instrument.transposition;
}

/** Get the VexFlow clef string for an instrument. */
export function getVexFlowClef(instrument: InstrumentVoice): string {
  switch (instrument.clef) {
    case 'alto': return 'alto';
    case 'bass': return 'bass';
    case 'percussion': return 'percussion';
    case 'grand': return 'treble'; // grand staff handled separately
    default: return 'treble';
  }
}

const SAX_MIDI_PROGRAMS: Record<string, number> = {
  'soprano-sax': 64,
  'alto-sax': 65,
  'tenor-sax': 66,
  'baritone-sax': 67,
  'bass-sax': 67, // General MIDI has no separate bass saxophone program.
};

export function saxMidiProgram(id: string): number | undefined {
  return SAX_MIDI_PROGRAMS[id];
}

export function saxLeadPart(song: SongAnalysis, instrumentId: string): SongAnalysis {
  const instrument = getInstrument(instrumentId);
  if(!instrument || song.mode==='chords')return song;
  const arrange=song.mode==='arrangement';
  if(!arrange && instrument.synthType!=='sax')return song;
  if(arrange && instrument.clef==='percussion')return song;

  const {low, high} = instrument.range;
  // A two-staff reduction already has playable pitches. Running its upper
  // voices through the monophonic wind selector drops notes under a tie.
  if(arrange && instrument.clef==='grand' && song.notes.some(n=>n.reduced) &&
     song.notes.every(n=>n.pitch>=low && n.pitch<=high)){
    return {...song,notes:song.notes.slice()};
  }
  const candidates = (song.leadNotes ?? song.notes.filter(note => note.part !== 'accompaniment'))
    .filter(note => note.endTime > note.startTime);
  const inRange = (pitch: number) => pitch >= low && pitch <= high;
  const weight = (note: Note) => Math.min(.6, note.duration) * (.35 + .65 * note.confidence);
  let octave = 0;
  let best = -1;
  const octaves = song.mode === 'arrangement' ? [0, -12, 12, -24, 24] : [0];
  for (const shift of octaves) {
    const weightInRange = candidates.reduce((sum, note) =>
      sum + (inRange(note.pitch + shift) ? weight(note) : 0), 0);
    // Prefer the detected octave when the gain in playable material is small.
    const score = weightInRange * (1 - .014 * Math.abs(shift));
    if (score > best) {
      octave = shift;
      best = score;
    }
  }

  const notes: Note[] = [];
  const playable = candidates.filter(note => arrange || inRange(note.pitch + octave))
    .sort((a, b) => a.startTime - b.startTime || weight(b) - weight(a));
  for (const note of playable) {
    const previous = notes[notes.length - 1];
    if (previous && note.startTime < previous.endTime) {
      if (note.startTime - previous.startTime < .045) {
        if (weight(note) <= weight(previous)) continue;
        notes.pop();
      } else {
        // Polyphonic fallback notes can ring behind the next attack.
        if (note.endTime <= previous.endTime && weight(note) < weight(previous) * .6) continue;
        previous.endTime = note.startTime;
        previous.duration = previous.endTime - previous.startTime;
      }
    }
    let pitch = note.pitch + octave;
    if(arrange){
      while(pitch<low)pitch+=12;
      while(pitch>high)pitch-=12;
      if(instrument.clef!=='grand' && previous && Math.abs(previous.pitch-pitch)>11){
        const alt=pitch+12*Math.sign(previous.pitch-pitch);
        if(inRange(alt) && Math.abs(alt-previous.pitch)<Math.abs(pitch-previous.pitch))pitch=alt;
      }
    }
    notes.push({...note, pitch, name: midiToNoteName(pitch), frequency: midiToFreq(pitch), part: 'melody'});
  }

  const leadNotes=notes.slice();
  if(arrange && (instrument.clef==='grand'||instrument.synthType==='guitar'||instrument.id==='harp')){
    const used=new Set(notes.map(n=>n.id));
    for(const n of song.notes){
      if(used.has(n.id)||n.part!=='accompaniment'||!inRange(n.pitch))continue;
      notes.push({...n});
    }
    notes.sort((a,b)=>a.startTime-b.startTime);
  }
  let cursor = 0;
  const sections = song.sections.map(section => ({...section, measures: section.measures.map(bar => {
    while (cursor < notes.length && notes[cursor].endTime <= bar.startTime) cursor++;
    let end = cursor;
    while (end < notes.length && notes[end].startTime < bar.endTime) end++;
    return {...bar, notes: notes.slice(cursor, end)};
  })}));
  return {...song, notes, leadNotes, sections, onsets: [], fullBand: false};
}
