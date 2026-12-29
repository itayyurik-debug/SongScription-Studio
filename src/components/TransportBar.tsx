import React from 'react';
import {
  Play, Pause, StopCircle as Stop, Mic2, Volume2, VolumeX,
} from 'lucide-react';
import type { TimeSignature } from '../types';

interface TransportBarProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  tempo: number;
  metronomeEnabled: boolean;
  mixInstrument: number;
  volume: number;
  hasExports: boolean;
  onPlayPause: () => void;
  onStop: () => void;
  onSeek: (seconds: number) => void;
  onTempoChange: (val: number) => void;
  onMetronomeToggle: () => void;
  onMixChange: (val: number) => void;
  onVolumeChange: (val: number) => void;
  onExportMidi: () => void;
  onExportPdf: () => void;
  onExportMusicXML: () => void;
  onExportChordPro: () => void;
  instrumentId: string;
  onInstrumentChange: (id: string) => void;
  onTransposedToggle: () => void;
  transposedView: boolean;
}

function fmt(sec: number): string {
  if (!isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function TransportBar({
  isPlaying, currentTime, duration, metronomeEnabled, mixInstrument, volume,
  hasExports,
  onPlayPause, onStop, onSeek, onTempoChange, onMetronomeToggle,
  onMixChange, onVolumeChange, onExportMidi, onExportPdf,
  onExportMusicXML, onExportChordPro, instrumentId, onInstrumentChange,
  onTransposedToggle, transposedView,
}: TransportBarProps) {
  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <footer className="sticky bottom-0 z-50 bg-[#090a0f]/95 backdrop-blur-xl border-t border-white/10">
      <div className="px-6 py-4">
        {/* Transport row */}
        <div className="flex items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-3">
            <button
              onClick={onStop}
              className="w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-textMuted hover:text-white transition"
              title="Stop"
            >
              <Stop size={18} />
            </button>
            <button
              onClick={onPlayPause}
              className="w-12 h-12 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 flex items-center justify-center shadow-[0_0_25px_rgba(16,185,129,0.5)] hover:shadow-[0_0_35px_rgba(16,185,129,0.7)] transition"
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause size={20} strokeWidth={2.5} /> : <Play size={20} strokeWidth={2.5} />}
            </button>
            <button
              onClick={onMetronomeToggle}
              className={`w-10 h-10 rounded-xl flex items-center justify-center text-sm font-medium border transition-all ${metronomeEnabled
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.3)]'
                : 'bg-white/5 border-white/10 text-textMuted'}`}
              title="Metronome"
            >
              <Mic2 size={18} strokeWidth={2} />
            </button>
          </div>

          <div className="flex-1 max-w-2xl">
            <input
              type="range"
              min="0"
              max={Math.max(duration, 1)}
              step="0.1"
              value={currentTime}
              onChange={(e) => onSeek(parseFloat(e.target.value))}
              className="w-full h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-emerald-500"
            />
            <div className="flex justify-between text-[10px] text-textMuted mt-1.5 font-mono">
              <span>{fmt(currentTime)}</span>
              <span>-{fmt(Math.max(0, duration - currentTime))}</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs font-mono text-textMuted">Tempo</span>
            <input
              type="range"
              min="0.5"
              max="1.5"
              step="0.1"
              value={1}
              onChange={(e) => onTempoChange(parseFloat(e.target.value))}
              className="w-32 h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-cyan-500"
            />
            <span className="text-xs font-mono text-emerald-400">1×</span>
          </div>
        </div>

        {/* Mix + volume + instrument + export */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <div className="flex items-center gap-3">
              <span className="text-xs text-textMuted">Instrument</span>
              <select
                value={instrumentId}
                onChange={(e) => onInstrumentChange(e.target.value)}
                className="bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none transition"
              >
                <option value="acoustic-piano">Acoustic Piano</option>
                <option value="electric-piano">Electric Piano</option>
                <option value="synth-lead">Synth Lead</option>
                <option value="alto-sax">Alto Sax</option>
                <option value="tenor-sax">Tenor Sax</option>
                <option value="trumpet">Trumpet</option>
                <option value="violin">Violin</option>
                <option value="cello">Cello</option>
                <option value="acoustic-guitar">Acoustic Guitar</option>
                <option value="electric-fingered-bass">Electric Bass</option>
                <option value="drum-kit">Drum Kit</option>
              </select>
            </div>
            <div className="w-px h-5 bg-white/10 mx-2"></div>
            <div className="flex items-center gap-3">
              <span className="text-xs text-textMuted">Mix</span>
              <input
                type="range" min="0" max="1" step="0.05" value={mixInstrument}
                onChange={(e) => onMixChange(parseFloat(e.target.value))}
                className="w-28 h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-cyan-500"
              />
              <button
                onClick={onTransposedToggle}
                className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold border transition-all ${transposedView
                  ? 'bg-emerald-500 text-white border-emerald-500'
                  : 'bg-white/5 border-white/10 text-textMuted'}`}
                title={transposedView ? 'Concert Pitch' : 'Transposed Written'}
              >
                {transposedView ? 'C' : 'T'}
              </button>
            </div>
          </div>

          <div className="w-px h-6 bg-white/10 mx-2"></div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-textMuted">Volume</span>
            <button
              onClick={() => onVolumeChange(0)}
              className="w-7 h-7 rounded flex items-center justify-center text-textMuted hover:text-white transition"
            >
              {volume === 0 ? <VolumeX size={14} strokeWidth={2} /> : <Volume2 size={14} strokeWidth={2} />}
            </button>
            <input
              type="range" min="0" max="1" step="0.05" value={volume}
              onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
              className="w-24 h-1.5 bg-white/10 rounded-lg appearance-none cursor-pointer accent-cyan-500"
            />
          </div>

          <div className="w-px h-6 bg-white/10 mx-2"></div>

          {/* Export buttons - only shown when a track is transcribed */}
          {hasExports ? (
            <div className="flex gap-2">
              <button onClick={onExportMidi} className="studio-btn-ghost text-xs px-3 py-2" title="Export MIDI">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg> .mid
              </button>
              <button onClick={onExportPdf} className="studio-btn-ghost text-xs px-3 py-2" title="Export PDF">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg> PDF
              </button>
              <button onClick={onExportMusicXML} className="studio-btn-ghost text-xs px-3 py-2" title="Export MusicXML">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg> XML
              </button>
              <button onClick={onExportChordPro} className="studio-btn-primary text-xs px-4 py-2" title="Export ChordPro">
                ChordPro
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </footer>
  );
}
