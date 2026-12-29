import React from 'react';
import { getInstrumentsByFamily, getInstrument } from '../lib/musicTheory';

interface InstrumentSelectorProps {
  instrumentId: string;
  onInstrumentChange: (id: string) => void;
  onTransposedToggle: () => void;
  transposedView: boolean;
}

export function InstrumentSelector({ instrumentId, onInstrumentChange, onTransposedToggle, transposedView }: InstrumentSelectorProps) {
  const families = getInstrumentsByFamily();
  const currentInst = getInstrument(instrumentId);

  return (
    <div className="studio-card p-3 border-[#1e293b]">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748b]">Instrument & Voice</span>
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono text-[#64748b]">Concert / Written</span>
          <button
            onClick={onTransposedToggle}
            className={`w-14 h-6 rounded-full relative transition-all ${transposedView
              ? 'bg-[#10b981]'
              : 'bg-[#11141c] border border-[#1e293b]'}`}
          >
            <div className={`w-4 h-4 rounded-full bg-[#f8fafc] transition-all absolute ${
              transposedView ? 'right-1' : 'left-1'
            } top-0.5`} />
          </button>
          <span className="text-[10px] font-mono text-[#64748b]">{transposedView ? 'Written' : 'Concert'}</span>
        </div>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-2">
        {Object.entries(families).map(([family, instruments]) => (
          <div key={family} className="flex flex-col gap-1 min-w-[120px]">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748b]/70 mb-1">
              {family}
            </span>
            <div className="flex gap-1">
              {instruments.map((inst) => (
                <button
                  key={inst.id}
                  onClick={() => onInstrumentChange(inst.id)}
                  className={`flex flex-col items-center gap-1 px-2 py-1.5 rounded-lg text-[10px] font-medium transition-all ${
                    instrumentId === inst.id
                      ? 'bg-[#10b981]/20 border border-[#10b981]/40 text-[#f8fafc] shadow-[0_0_15px_rgba(16,185,129,0.2)]'
                      : 'bg-[#11141c] border border-[#1e293b] text-[#94a3b8] hover:bg-[#111827] hover:border-[#1e293b] hover:text-[#f8fafc]'
                  }`}
                  title={`${inst.name} (${inst.clef} clef)`}
                >
                  <span className="font-semibold">{inst.name.split(' ')[0]}</span>
                  <span className="text-[9px] text-[#64748b]/80">{inst.clef}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {currentInst && (
        <div className="mt-3 pt-3 border-t border-[#1e293b] flex items-center gap-3">
          <span className="text-[10px] text-[#94a3b8]">Range:</span>
          <span className="text-[10px] font-mono text-[#10b981]">{currentInst.range.low}–{currentInst.range.high}</span>
          <span className="text-[10px] text-[#94a3b8]">Clef:</span>
          <span className="text-[10px] font-mono text-[#06b6d4]">{currentInst.clef}</span>
          <span className="text-[10px] text-[#94a3b8]">Transpose:</span>
          <span className={`text-[10px] font-mono ${currentInst.transposition >= 0 ? 'text-[#10b981]' : 'text-[#f43f5e]'}`}>
            {currentInst.transposition >= 0 ? '+' : ''}{currentInst.transposition}st
          </span>
        </div>
      )}
    </div>
  );
}
