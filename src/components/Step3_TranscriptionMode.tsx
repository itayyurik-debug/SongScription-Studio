import { ArrowRight, AudioLines, LayoutGrid, Music2 } from 'lucide-react';
import { MODE_LABELS, type Mode } from '../types';

const rollNotes = [
  [5, 62, 11], [11, 42, 7], [18, 53, 14], [24, 33, 7], [31, 24, 10],
  [38, 60, 14], [40, 43, 6], [48, 34, 8], [56, 24, 10], [63, 56, 8],
  [68, 43, 7], [74, 33, 5], [79, 24, 8], [87, 43, 8],
];
const melody = [[12, 49], [26, 39], [41, 34], [57, 44], [72, 38], [86, 28]];
const accompaniment = [[15, 76], [41, 71], [66, 80], [83, 71]];

export function Step3_TranscriptionMode({ onStart }: { onStart: (mode: Mode) => void }) {
  return <div className="mode-page">
    <h1>What do you want to play?</h1>
    <p className="muted">Choose how to transcribe your recording.</p>
    <div className="mode-grid">
      <button className="mode-card" onClick={() => onStart('exact')}>
        <div className="preview roll-preview" aria-hidden="true">
          {rollNotes.map(([left, top, width]) =>
            <i key={left} style={{ left: left + '%', top: top + '%', width: width + '%' }}/>)}
          <b/>
        </div>
        <div className="mode-text">
          <span><AudioLines size={19}/> {MODE_LABELS.exact} <ArrowRight size={18}/></span>
          <p>Follow one instrument in the recording, including its rests, solos and variations.</p>
          <small>Sheet music · Piano roll · MIDI</small>
        </div>
      </button>
      <button className="mode-card arrangement-choice" onClick={() => onStart('arrangement')}>
        <div className="preview arrangement-preview" aria-hidden="true">
          <div className="staff-illustration">
            <div className="staff-chords"><span>Am</span><span>F</span><span>C</span><span>G</span></div>
            <div className="staff-lines melody-staff"/>
            <div className="staff-lines accompaniment-staff"/>
            {melody.map(([left, top]) =>
              <i key={left} className="melody-note" style={{ left: left + '%', top: top + '%' }}/>)}
            {accompaniment.map(([left, top]) =>
              <i key={left} className="accompaniment-note" style={{ left: left + '%', top: top + '%' }}/>)}
          </div>
        </div>
        <div className="mode-text">
          <span><Music2 size={19}/> {MODE_LABELS.arrangement} <ArrowRight size={18}/></span>
          <p>Adapt the whole ensemble for your instrument. Play melody and backing on piano or a single line on a wind instrument.</p>
          <small>Sheet music · Song order · MIDI</small>
        </div>
      </button>
      <button className="mode-card chart-choice" onClick={() => onStart('chords')}>
        <div className="preview chart-preview" aria-hidden="true">
          <div className="chart-preview-order"><b>1–8 <sup>×2</sup></b><b>17–24</b></div>
          <div className="chart-preview-bars">{['Dm', 'G', 'C', 'Am'].map(chord => <i key={chord}>{chord}</i>)}</div>
        </div>
        <div className="mode-text">
          <span><LayoutGrid size={19}/> {MODE_LABELS.chords} <ArrowRight size={18}/></span>
          <p>Follow chord changes in a compact chart that folds repeated sections and shows the play order.</p>
          <small>Chord chart · PDF · ChordPro</small>
        </div>
      </button>
    </div>
  </div>;
}
