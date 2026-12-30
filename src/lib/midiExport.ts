/**
 * MIDI file export (SMF Format 1). Pure client-side generation.
 * Supports single-instrument and Full Band multi-track export with separate MIDI channels.
 */

import type { Note, Chord } from '../types';

function writeString(view: DataView, offset: number, str: string): number {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  return offset + str.length;
}

function writeUInt16(view: DataView, offset: number, value: number): number {
  view.setUint16(offset, value, false);
  return offset + 2;
}

function writeUInt32(view: DataView, offset: number, value: number): number {
  view.setUint32(offset, value, false);
  return offset + 4;
}

/** Variable-length quantity (MIDI delta-time). */
function writeVLQ(view: DataView, offset: number, value: number): number {
  let buffer = value & 0x7f;
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= ((value & 0x7f) | 0x80);
  }
  while (true) {
    view.setUint8(offset, buffer & 0xff);
    offset++;
    if (buffer & 0x80) {
      buffer >>= 8;
    } else {
      break;
    }
  }
  return offset;
}

interface MidiNoteEvent {
  tick: number;
  type: 'on' | 'off';
  pitch: number;
  velocity: number;
  channel: number;
}

export function generateMidiBytes(
  notes: Note[],
  chords: Chord[],
  bpm: number,
  timeSignature: { numerator: number; denominator: number },
  options: { fullBand?: boolean; onsets?: number[]; program?: number } = {}
): Uint8Array {
  const { fullBand = false, onsets = [] } = options;
  const PPQ = 480; // pulses per quarter
  const ticksPerSecond = PPQ * (bpm / 60);

  const events: MidiNoteEvent[] = [];

  const addNote = (startSec: number, durSec: number, pitch: number, vel: number, ch: number) => {
    const startTick = Math.round(startSec * ticksPerSecond);
    const endTick = Math.max(startTick + 1, Math.round((startSec + durSec) * ticksPerSecond));
    events.push({ tick: startTick, type: 'on', pitch, velocity: vel, channel: ch });
    events.push({ tick: endTick, type: 'off', pitch, velocity: 0, channel: ch });
  };

  if (fullBand) {
    // Multi-track: separate channels per instrument
    // Channel 0: Lead / Melody (high-mid)
    // Channel 1: Harmony / Chords (mid)
    // Channel 2: Bass (low)
    // Channel 9: Drums (percussion channel)

    for (const n of notes) {
      let channel = 1; // harmony default
      if (n.pitch < 45) channel = 2; // bass
      else if (n.pitch >= 84) channel = 0; // lead
      addNote(n.startTime, n.duration, n.pitch, Math.round(n.velocity * 100) + 20, channel);
    }

    for (const c of chords) {
      const vel = 70;
      for (const n of c.notes) {
        addNote(c.startTime, c.duration, n.pitch, vel, 1); // harmony
      }
    }

    // Drum track from onsets
    const kickTimes = onsets.filter((o) => o % 1 < 0.05);
    const snareTimes = onsets.filter((o) => o % 1 >= 0.45 && o % 1 < 0.55);
    for (const ot of kickTimes) {
      addNote(ot, 0.1, 36, 90, 9); // Kick drum (MIDI note 36)
    }
    for (const ot of snareTimes) {
      addNote(ot, 0.05, 38, 70, 9); // Snare drum (MIDI note 38)
    }
  } else {
    // Single instrument: melody on channel 0, chords on channel 1
    for (const n of notes) {
      const gain = n.part === 'accompaniment' ? .8 : 1;
      addNote(n.startTime, n.duration, n.pitch, Math.max(1, Math.min(127, Math.round(n.velocity * 127 * gain))), 0);
    }
    for (const c of chords) {
      const vel = 70;
      for (const n of c.notes) {
        addNote(c.startTime, c.duration, n.pitch, vel, 1);
      }
    }
  }

  events.sort((a, b) => a.tick - b.tick || (a.type === 'on' ? 1 : -1) - (b.type === 'on' ? 1 : -1));

  // Build track data (tempo map + time signature)
  const trackEvents: number[] = [];

  const mpqn = Math.round(60000000 / bpm);
  trackEvents.push(0xFF, 0x51, 0x03);
  trackEvents.push((mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff);

  const denomPower = Math.log2(timeSignature.denominator);
  trackEvents.push(0xFF, 0x58, 0x04);
  trackEvents.push(timeSignature.numerator, denomPower, 24, 8);

  // Serialize track 0 (tempo map) with VLQ deltas
  const track0Serialized: number[] = [];
  let lt = 0;
  for (let i = 0; i < trackEvents.length; ) {
    // Each meta event has its own delta (0 for sequential meta events at same tick)
    const delta = 0; // meta events at tick 0
    lt = 0;
    // Write delta VLQ
    let val = delta;
    const bytes: number[] = [];
    bytes.push(val & 0x7f);
    val >>= 7;
    while (val > 0) {
      bytes.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    for (const b of bytes) track0Serialized.push(b);
    // Push the event bytes
    track0Serialized.push(trackEvents[i], trackEvents[i + 1], trackEvents[i + 2]);
    if (trackEvents[i] === 0xFF && trackEvents[i + 1] === 0x51) {
      track0Serialized.push(trackEvents[i + 3], trackEvents[i + 4], trackEvents[i + 5]);
      i += 6;
    } else if (trackEvents[i] === 0xFF && trackEvents[i + 1] === 0x58) {
      track0Serialized.push(trackEvents[i + 3], trackEvents[i + 4], trackEvents[i + 5], trackEvents[i + 6]);
      i += 7;
    } else {
      i++;
    }
  }
  // End of track
  track0Serialized.push(0x00, 0xFF, 0x2F, 0x00);

  // Serialize note events track with VLQ deltas
  const noteSerialized: number[] = [];
  if (options.program !== undefined) noteSerialized.push(0x00, 0xc0, options.program & 0x7f);
  lt = 0;
  for (const ev of events) {
    const delta = ev.tick - lt;
    lt = ev.tick;
    let val = delta;
    const bytes: number[] = [];
    bytes.push(val & 0x7f);
    val >>= 7;
    while (val > 0) {
      bytes.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    for (const b of bytes) noteSerialized.push(b);
    const status = ev.type === 'on' ? (0x90 | ev.channel) : (0x80 | ev.channel);
    noteSerialized.push(status, ev.pitch & 0x7f, ev.velocity & 0x7f);
  }
  noteSerialized.push(0x00, 0xFF, 0x2F, 0x00);

  // Build header chunk: MThd + size(6) + format(1) + ntracks(2) + division
  const header: number[] = [];
  header.push(...'MThd'.split('').map((c) => c.charCodeAt(0)));
  header.push(0, 0, 0, 6); // size
  header.push(0, 1); // format 1
  header.push(0, fullBand ? 3 : 2); // ntracks (tempo + notes [+ drums])
  header.push(PPQ >>> 8, PPQ & 0xff); // division

  // Build track chunks
  const buildTrackChunk = (data: number[]): number[] => {
    const chunk: number[] = [];
    chunk.push(...'MTrk'.split('').map((c) => c.charCodeAt(0)));
    chunk.push(0, 0, 0, 0); // size placeholder
    for (const byte of data) chunk.push(byte);
    const size = data.length;
    chunk[4] = (size >>> 24) & 0xff;
    chunk[5] = (size >>> 16) & 0xff;
    chunk[6] = (size >>> 8) & 0xff;
    chunk[7] = size & 0xff;
    return chunk;
  };

  const allChunks: number[] = [];
  for (const byte of buildTrackChunk(track0Serialized)) allChunks.push(byte);
  for (const byte of buildTrackChunk(noteSerialized)) allChunks.push(byte);

  if (fullBand) {
    // Drum track
    const drumEvents: number[] = [];
    const drumOnsets = onsets.filter((o) => o % 1 < 0.05 || (o % 1 >= 0.45 && o % 1 < 0.55));
    let lastTick = 0;
    for (const ot of drumOnsets) {
      const tick = Math.round(ot * ticksPerSecond);
      const delta = tick - lastTick;
      lastTick = tick;
      const isKick = ot % 1 < 0.05;
      // Write delta VLQ
      let val = delta;
      const dbytes: number[] = [];
      dbytes.push(val & 0x7f);
      val >>= 7;
      while (val > 0) {
        dbytes.unshift((val & 0x7f) | 0x80);
        val >>= 7;
      }
      for (const b of dbytes) drumEvents.push(b);
      drumEvents.push(0x99, isKick ? 36 : 38, isKick ? 90 : 70); // channel 9 (0x99)
      drumEvents.push(0x89, isKick ? 36 : 38, 0);
    }
    drumEvents.push(0x00, 0xFF, 0x2F, 0x00);
    for (const byte of buildTrackChunk(drumEvents)) allChunks.push(byte);
  }

  return new Uint8Array([...header, ...allChunks] as unknown as number[]);
}

export function downloadMidi(
  bytes: Uint8Array,
  filename: string = 'transcription.mid'
): void {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'audio/midi' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
