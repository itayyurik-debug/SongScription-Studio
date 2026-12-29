/**
 * VexFlow sheet music rendering utilities.
 * Supports standard grand staff (treble + bass) and asymmetric time signatures
 * with custom beam grouping (5/8 as 3+2, 13/8 as 3+3+3+2+2, etc.).
 * 
 * Note: VexFlow v4 types are loose here; we cast to any where the type
 * declarations don't match the runtime API.
 */

import * as VF from 'vexflow';
import type { Note, TimeSignature } from '../types';
import { tsEighths } from './rhythm';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function getClefAndKey(midi: number): { clef: 'treble' | 'bass'; noteStr: string } {
  const pc = midi % 12;
  const octave = Math.floor(midi / 12) - 1;
  const name = NOTE_NAMES[((pc % 12) + 12) % 12];
  const accidental = name.includes('#') ? '#' : '';
  const noteStr = `${name}/${octave}${accidental}`;
  const clef = midi < 60 ? 'bass' : 'treble';
  return { clef, noteStr };
}

export function renderMeasureOnStave(
  stave: any,
  notes: Note[],
  timeSig: TimeSignature,
  ctx: any,
  options: { x: number; width: number }
): any[] {
  const staveNotes: any[] = [];
  for (const n of notes) {
    const { clef, noteStr } = getClefAndKey(n.pitch);
    const barDuration = tsEighths(timeSig) * (60 / 120 / 2);
    const dur = Math.min(n.duration / barDuration, 1);
    let vfDur = 'q';
    if (dur >= 0.9) vfDur = 'h';
    else if (dur >= 0.45) vfDur = 'q';
    else if (dur >= 0.22) vfDur = '8';
    else vfDur = '16';

    const sn = new VF.StaveNote({ clef, keys: [noteStr], duration: vfDur });
    staveNotes.push(sn);
  }

  if (staveNotes.length === 0) return [];

  VF.Formatter.FormatAndDraw(ctx, stave, staveNotes);

  // Draw beams per grouping (best-effort)
  try {
    const groups: any[][] = [];
    let cur: any[] = [];
    let eighthsUsed = 0;
    const groupEighths = timeSig.grouping;
    let gi = 0;
    let target = groupEighths[gi] ?? 1;

    for (const sn of staveNotes) {
      cur.push(sn);
      eighthsUsed += 1;
      if (eighthsUsed >= target && cur.length > 0) {
        groups.push(cur);
        cur = [];
        eighthsUsed = 0;
        gi++;
        target = groupEighths[gi] ?? 1;
      }
    }
    if (cur.length > 0) groups.push(cur);

    for (const group of groups) {
      if (group.length > 1) {
        const beam = new VF.Beam(group);
        beam.setContext(ctx).draw();
      }
    }
  } catch (e) {
    // best-effort
  }

  return staveNotes;
}

export function renderGrandStaff(
  container: HTMLElement,
  timeSig: TimeSignature,
  bpm: number,
  keySignature: string
): { trebleStave: any; bassStave: any; width: number } | null {
  const renderer = new VF.Renderer(container as any, VF.Renderer.Backends.SVG);
  const rect = container.getBoundingClientRect();
  renderer.resize(rect.width || 600, 400);
  const ctx = renderer.getContext();

  const topStave = new VF.Stave(50, 0, rect.width - 100);
  topStave.addClef('treble').addTimeSignature(`${timeSig.numerator}/${timeSig.denominator}`).setContext(ctx).draw();

  const bottomStave = new VF.Stave(50, 200, rect.width - 100);
  bottomStave.addClef('bass').addTimeSignature(`${timeSig.numerator}/${timeSig.denominator}`).setContext(ctx).draw();

  return { trebleStave: topStave, bassStave: bottomStave, width: rect.width };
}

export function drawTimeSignatureChange(
  ctx: any,
  x: number,
  y: number,
  timeSig: TimeSignature
): void {
  const tmpStave = new VF.Stave(x, y, 100);
  tmpStave.addTimeSignature(`${timeSig.numerator}/${timeSig.denominator}`).setContext(ctx).draw();
}
