/**
 * Rhythm / meter engine: comprehensive time signatures, asymmetric groupings,
 * metronome accents, and smart auto-detection with musical priors.
 */

import type { TimeSignature } from '../types';

export interface TimeSignaturePreset {
  value: string;
  category: 'simple' | 'compound' | 'odd' | 'custom';
  numerator: number;
  denominator: number;
  groupings: number[][];
  defaultGrouping: number[];
  label: string;
}

export const TIME_SIGNATURE_LIBRARY: TimeSignaturePreset[] = [
  // Simple (strong musical prior)
  { value: '2/4', category: 'simple', numerator: 2, denominator: 4, groupings: [[2], [1,1]], defaultGrouping: [2], label: '2/4' },
  { value: '3/4', category: 'simple', numerator: 3, denominator: 4, groupings: [[3], [1,1,1]], defaultGrouping: [3], label: '3/4' },
  { value: '4/4', category: 'simple', numerator: 4, denominator: 4, groupings: [[4], [2,2], [1,1,1,1]], defaultGrouping: [4], label: '4/4' },
  { value: '2/2', category: 'simple', numerator: 2, denominator: 2, groupings: [[4], [2,2]], defaultGrouping: [4], label: '2/2 (Cut Time)' },
  { value: '3/2', category: 'simple', numerator: 3, denominator: 2, groupings: [[6], [3,3]], defaultGrouping: [6], label: '3/2' },
  { value: '4/2', category: 'simple', numerator: 4, denominator: 2, groupings: [[8], [4,4]], defaultGrouping: [8], label: '4/2' },
  { value: '6/4', category: 'simple', numerator: 6, denominator: 4, groupings: [[6], [3,3]], defaultGrouping: [6], label: '6/4' },

  // Compound
  { value: '3/8', category: 'compound', numerator: 3, denominator: 8, groupings: [[3], [1,1,1]], defaultGrouping: [3], label: '3/8' },
  { value: '6/8', category: 'compound', numerator: 6, denominator: 8, groupings: [[3,3],[2,2,2],[6]], defaultGrouping: [3,3], label: '6/8 (3+3)' },
  { value: '9/8', category: 'compound', numerator: 9, denominator: 8, groupings: [[3,3,3],[2,2,2,3],[2,3,2,2],[9]], defaultGrouping: [3,3,3], label: '9/8 (3+3+3)' },
  { value: '12/8', category: 'compound', numerator: 12, denominator: 8, groupings: [[3,3,3,3],[2,2,2,2,2,2],[12]], defaultGrouping: [3,3,3,3], label: '12/8 (3+3+3+3)' },

  // Odd & Asymmetric (eighth-based)
  { value: '5/8', category: 'odd', numerator: 5, denominator: 8, groupings: [[3,2],[2,3],[5]], defaultGrouping: [3,2], label: '5/8 (3+2)' },
  { value: '5/4', category: 'odd', numerator: 5, denominator: 4, groupings: [[6,4],[4,6],[10]], defaultGrouping: [6,4], label: '5/4 (3+2 quarters)' },
  { value: '7/8', category: 'odd', numerator: 7, denominator: 8, groupings: [[2,2,3],[3,2,2],[2,3,2],[7]], defaultGrouping: [2,2,3], label: '7/8 (2+2+3)' },
  { value: '7/4', category: 'odd', numerator: 7, denominator: 4, groupings: [[8,6],[6,8],[14]], defaultGrouping: [8,6], label: '7/4 (4+3 quarters)' },
  { value: '8/8', category: 'odd', numerator: 8, denominator: 8, groupings: [[3,3,2],[3,2,3],[2,3,3],[8]], defaultGrouping: [3,3,2], label: '8/8 (3+3+2)' },
  { value: '9/8', category: 'odd', numerator: 9, denominator: 8, groupings: [[2,2,2,3],[2,3,2,2],[3,2,2,2],[9]], defaultGrouping: [2,2,2,3], label: '9/8 Aksak (2+2+2+3)' },
  { value: '10/8', category: 'odd', numerator: 10, denominator: 8, groupings: [[3,3,2,2],[2,2,3,3],[5,5],[10]], defaultGrouping: [3,3,2,2], label: '10/8 (3+3+2+2)' },
  { value: '11/8', category: 'odd', numerator: 11, denominator: 8, groupings: [[3,3,3,2],[2,2,3,2,2],[3,2,3,3],[11]], defaultGrouping: [3,3,3,2], label: '11/8 (3+3+3+2)' },
  { value: '13/8', category: 'odd', numerator: 13, denominator: 8, groupings: [[3,3,3,2,2],[2,2,3,2,2,2],[3,2,3,2,3],[13]], defaultGrouping: [3,3,3,2,2], label: '13/8 (3+3+3+2+2)' },
  { value: '14/8', category: 'odd', numerator: 14, denominator: 8, groupings: [[3,3,3,3,2],[2,2,2,2,3,3],[14]], defaultGrouping: [3,3,3,3,2], label: '14/8 (3+3+3+3+2)' },
  { value: '15/8', category: 'odd', numerator: 15, denominator: 8, groupings: [[4,4,4,3],[3,3,3,3,3],[15]], defaultGrouping: [4,4,4,3], label: '15/8 (4+4+4+3)' },
  { value: '16/8', category: 'odd', numerator: 16, denominator: 8, groupings: [[4,4,4,4],[3,3,3,3,4],[16]], defaultGrouping: [4,4,4,4], label: '16/8 (4+4+4+4)' },
  { value: '17/8', category: 'odd', numerator: 17, denominator: 8, groupings: [[4,4,4,3,2],[3,3,3,3,3,2],[17]], defaultGrouping: [4,4,4,3,2], label: '17/8 (4+4+4+3+2)' },
  { value: '19/8', category: 'odd', numerator: 19, denominator: 8, groupings: [[4,4,4,4,3],[3,3,3,3,3,4],[19]], defaultGrouping: [4,4,4,4,3], label: '19/8 (4+4+4+4+3)' },
  { value: '21/8', category: 'odd', numerator: 21, denominator: 8, groupings: [[4,4,4,4,4,3],[3,3,3,3,3,3,3],[21]], defaultGrouping: [4,4,4,4,4,3], label: '21/8 (4+4+4+4+4+3)' },
  { value: 'custom', category: 'custom', numerator: 8, denominator: 8, groupings: [[3,3,2]], defaultGrouping: [3,3,2], label: 'Custom' },
] as const;

export function getPresetByValue(value: string): TimeSignaturePreset | undefined {
  return TIME_SIGNATURE_LIBRARY.find((p) => p.value === value);
}

export function getPresetsByCategory(): Record<string, TimeSignaturePreset[]> {
  const grouped: Record<string, TimeSignaturePreset[]> = {};
  for (const p of TIME_SIGNATURE_LIBRARY) {
    if (!grouped[p.category]) grouped[p.category] = [];
    grouped[p.category].push(p);
  }
  return grouped;
}

export function tsEighths(ts: { numerator: number; denominator: number }): number {
  const eighthsPerBeat = ts.denominator === 4 ? 2 : ts.denominator === 8 ? 1 : ts.denominator === 2 ? 4 : 1;
  return ts.numerator * eighthsPerBeat;
}

export function groupingValid(ts: TimeSignature, grouping: number[]): boolean {
  const total = tsEighths(ts);
  return grouping.reduce((a, b) => a + b, 0) === total;
}

export function groupingToVexFlowGroups(ts: TimeSignature, grouping: number[]): Array<{ numerator: number; denominator: number }> {
  return grouping.map((g) => ({ numerator: g, denominator: ts.denominator }));
}

export function metronomePattern(ts: TimeSignature, grouping: number[]): Array<{ eighth: number; level: number }> {
  const pattern: Array<{ eighth: number; level: number }> = [];
  let pos = 0;
  grouping.forEach((g, gi) => {
    for (let i = 0; i < g; i++) {
      let level = 0;
      if (i === 0) level = gi === 0 ? 2 : 1;
      pattern.push({ eighth: pos, level });
      pos++;
    }
  });
  return pattern;
}

/** Smart meter detection with musical priors favoring standard meters. */
export interface MeterCandidate {
  ts: TimeSignature;
  grouping: number[];
  confidence: number;
}

/** Score how well onsets fit a given meter. Returns 0-1. */
function scoreMeterFit(
  onsets: number[],
  duration: number,
  bpm: number,
  numerator: number,
  denominator: number
): number {
  const eighths = tsEighths({ numerator, denominator });
  const secPerEighth = 60 / bpm / 2;
  const barDuration = eighths * secPerEighth;
  const numBars = Math.floor(duration / barDuration);
  if (numBars < 1) return 0;

  let onGrid = 0;
  let total = 0;
  for (const onset of onsets) {
    const phase = (onset % barDuration) / barDuration;
    const nearestEighth = Math.round(phase * eighths);
    const expected = nearestEighth / eighths;
    const err = Math.abs(phase - expected);
    total++;
    if (err < 0.15) onGrid++;
  }
  return total > 0 ? onGrid / total : 0;
}

export function detectTimeSignatureFromOnsets(
  onsets: number[],
  duration: number,
  bpm: number
): MeterCandidate[] {
  // Musical priors: standard meters get a confidence boost
  const PRIOR: Record<string, number> = {
    '4/4': 1.15, '3/4': 1.1, '6/8': 1.1, '2/4': 1.05, '12/8': 1.05,
    '3/8': 1.05, '9/8': 1.0, '2/2': 1.05,
  };

  const presets = TIME_SIGNATURE_LIBRARY.filter((p) => p.category !== 'custom');
  const secPerEighth = 60 / bpm / 2;

  const candidates: MeterCandidate[] = [];

  for (const p of presets) {
    const eighths = tsEighths({ numerator: p.numerator, denominator: p.denominator });
    const barDuration = eighths * secPerEighth;
    const numBars = Math.floor(duration / barDuration);
    if (numBars < 1) continue;

    let onGrid = 0;
    let total = 0;
    for (const onset of onsets) {
      const phase = (onset % barDuration) / barDuration;
      const nearestEighth = Math.round(phase * eighths);
      const expected = nearestEighth / eighths;
      const err = Math.abs(phase - expected);
      total++;
      if (err < 0.15) onGrid++;
    }
    let confidence = total > 0 ? onGrid / total : 0;
    if (confidence === 0) continue;

    // Apply musical prior (boost standard meters, slightly penalize exotic)
    const prior = PRIOR[`${p.numerator}/${p.denominator}`] ?? 0.9;
    confidence = Math.min(confidence * prior, 0.99);

    if (confidence > 0.2) {
      candidates.push({
        ts: {
          numerator: p.numerator,
          denominator: p.denominator,
          grouping: p.defaultGrouping,
          label: p.label,
        } as TimeSignature,
        grouping: p.defaultGrouping,
        confidence,
      });
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  return candidates.slice(0, 3);
}

export function formatGrouping(grouping: number[]): string {
  return grouping.join('+');
}
