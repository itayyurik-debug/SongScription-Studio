import React from 'react';
import { ChordChartView, SheetMusicView, PianoRollView, InstrumentSelector } from './';

const TABS: Array<{ id: 'chordChart' | 'sheetMusic' | 'pianoRoll'; label: string }> = [
  { id: 'chordChart', label: 'Chord Chart & Structure' },
  { id: 'sheetMusic', label: 'Sheet Music (Grand Staff)' },
  { id: 'pianoRoll', label: 'Piano Roll' },
];

export function TabWorkspace({
  tab, setTab, analysis, audioBuffer, instrumentId, onInstrumentChange,
  onTransposedToggle, transposedView, lazySheetMounted,
}: {
  tab: 'chordChart' | 'sheetMusic' | 'pianoRoll';
  setTab: (t: 'chordChart' | 'sheetMusic' | 'pianoRoll') => void;
  analysis: any;
  audioBuffer: AudioBuffer | null;
  instrumentId: string;
  onInstrumentChange: (id: string) => void;
  onTransposedToggle: () => void;
  transposedView: boolean;
  lazySheetMounted: boolean;
}) {
  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="flex border-b border-[#1e293b] bg-[#090a0f]/50 px-6">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-2 px-6 py-4 text-sm font-medium border-b-2 transition-all ${
              tab === t.id
                ? 'border-[#10b981] text-[#10b981] bg-[#10b981]/10'
                : 'text-[#94a3b8] hover:text-[#f8fafc] border-transparent'
            }`}
          >
            {tab === t.id && <span className="w-1.5 h-1.5 rounded-full bg-[#10b981]"></span>}
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-6 md:p-8">
        {tab === 'chordChart' && <ChordChartView analysis={analysis} />}
        {tab === 'sheetMusic' && lazySheetMounted && (
          <SheetMusicView
            analysis={analysis}
            instrumentId={instrumentId}
            onInstrumentChange={onInstrumentChange}
            transposedView={transposedView}
          />
        )}
        {tab === 'sheetMusic' && !lazySheetMounted && (
          <div className="flex flex-col items-center justify-center h-full text-[#94a3b8]">
            <p className="text-sm">Click "Sheet Music" tab to render notation</p>
          </div>
        )}
        {tab === 'pianoRoll' && <PianoRollView analysis={analysis} audioBuffer={audioBuffer} />}
      </div>

      {(tab === 'sheetMusic' || tab === 'pianoRoll') && (
        <div className="absolute bottom-0 left-0 right-0 bg-[#090a0f]/90 border-t border-[#1e293b] p-4">
          <InstrumentSelector
            instrumentId={instrumentId}
            onInstrumentChange={onInstrumentChange}
            onTransposedToggle={onTransposedToggle}
            transposedView={transposedView}
          />
        </div>
      )}
    </div>
  );
}
