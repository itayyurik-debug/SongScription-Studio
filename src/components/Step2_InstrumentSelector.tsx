import React, { useEffect, useState } from 'react';
import { Search, ArrowRight } from 'lucide-react';
import {isAndroidStudio} from '../lib/androidStudio';
import { getInstrumentsByFamily, INSTRUMENTS } from '../lib/musicTheory';
import { isExactPiano, klangioPianoModel, TRANSCRIPTION_ENGINES, type Mode, type TranscriptionEngine } from '../types';

interface Step2_InstrumentSelectorProps {
  onInstrumentSelected: (id: string) => void;
  currentInstrument: string;
  engine: TranscriptionEngine;
  onEngineChange: (engine: TranscriptionEngine) => void;
  onNext: () => void;
  fullBand: boolean;
  onToggleFullBand: (enabled: boolean) => void;
  mode: Mode;
  cloudConsent: boolean;
  onCloudConsentChange: (consent: boolean) => void;
}

const FAMILY_ICONS: Record<string, string> = {
  'Keyboards & Mallet': '🎹',
  Saxophones: '🎷',
  Brass: '🎺',
  Woodwinds: '🎺',
  Strings: '🎻',
  'Guitars & Bass': '🎸',
  'Vocals & Synth': '🎤',
  'Percussion & Drums': '🥁',
};

export function Step2_InstrumentSelector({
  onInstrumentSelected,currentInstrument,engine,onEngineChange,onNext,fullBand,onToggleFullBand,
  mode,cloudConsent,onCloudConsentChange,
}: Step2_InstrumentSelectorProps) {
  const [search, setSearch] = useState<string>('');
  const [selectedId, setSelectedId] = useState<string>(currentInstrument);
  const [muscriptorReady, setMuscriptorReady] = useState(false);
  const [klangioReady, setKlangioReady] = useState(false);
  const klangioEligible = klangioReady && !!klangioPianoModel(mode,currentInstrument,fullBand);
  const families = getInstrumentsByFamily();
  const canFocus=isExactPiano(mode,currentInstrument,fullBand);
  useEffect(()=>{
    if(engine==='ensemble' && !canFocus)onEngineChange('auto');
  },[engine,canFocus,onEngineChange]);

  useEffect(()=>{
    if (isAndroidStudio) return;
    const request = new AbortController();
    void fetch('/api/transcription-models',{signal:request.signal})
      .then(response=>response.ok?response.json():null)
      .then(models=>{
        if(request.signal.aborted)return;
        setMuscriptorReady(models?.muscriptor===true);
        setKlangioReady(models?.klangio===true);
      })
      .catch(()=>{});
    return ()=>request.abort();
  },[]);

  // Filter instruments by search
  const filteredFamilies: Record<string, typeof INSTRUMENTS[number][]> = {};
  for (const [family, instruments] of Object.entries(families)) {
    const filtered = instruments.filter((inst) =>
      inst.name.toLowerCase().includes(search.toLowerCase()) ||
      inst.family.toLowerCase().includes(search.toLowerCase())
    );
    if (filtered.length > 0) {
      filteredFamilies[family] = filtered;
    }
  }

  const handleSelect = (id: string) => {
    setSelectedId(id);
    onInstrumentSelected(id);
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-[500px]">
      <div className="max-w-4xl w-full">
        <div className="flex flex-col gap-6 mb-8">
          <div className="text-center">
            <h2 className="text-2xl font-bold mb-2">Choose Your Instrument</h2>
            <p className="text-[#94a3b8] text-sm">
              Choose the playback sound and notation.{!isAndroidStudio && ' Some models also use this selection to focus detection.'}
            </p>
          </div>

          {/* Full Band featured card */}
          <div className="rounded-xl border-2 border-[#10b981] bg-[#10b981]/10 p-4 flex flex-wrap items-center gap-4">
            <div className="w-12 h-12 rounded-full bg-[#10b981] flex items-center justify-center text-[#090a0f] font-bold text-lg">
              🎵
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#10b981]">Full Band Mode</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-[#10b981]/20 text-[#10b981]">Playback mixer</span>
              </div>
              <p className="text-sm text-[#f8fafc]">
                Listen to high, middle and bass registers separately, with onset clicks.
              </p>
            </div>
            <button
              onClick={() => onToggleFullBand(!fullBand)}
              className={`px-5 py-2 rounded-lg font-bold transition-all ${
                fullBand
                  ? 'bg-[#10b981] text-[#090a0f] hover:bg-[#059669]'
                  : 'bg-[#11141c] border border-[#1e293b] text-[#94a3b8] hover:border-[#10b981]/50 hover:text-[#f8fafc]'
              }`}
            >
              {fullBand ? 'Enabled' : 'Enable'}
            </button>
          </div>

          {/* Search */}
          <div className="relative">
            <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748b]" />
            <input
              type="text"
              placeholder="Search instruments…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#0f172a] border border-[#1e293b] text-[#f8fafc] focus:border-[#10b981] focus:outline-none transition"
            />
          </div>

          {/* Category tabs */}
          <div className="flex gap-2 flex-wrap pb-2">
            {Object.keys(filteredFamilies).map((family) => (
              <button
                key={family}
                onClick={() => setSearch(search === family ? "" : family)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all border ${
                  Object.values(filteredFamilies).flat().some(i => i.family === family)
                    ? 'border-[#1e293b] bg-[#11141c] text-[#94a3b8] hover:text-[#f8fafc]'
                    : 'hidden'
                }`}
              >
                {FAMILY_ICONS[family] || '🎵'} {family}
              </button>
            ))}
          </div>

          {/* Instrument grid */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3 max-h-[300px] overflow-y-auto pr-2">
            {Object.entries(filteredFamilies).map(([family, instruments]) => (
              <React.Fragment key={family}>
                <div className="col-span-full px-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748b]/70 mb-1 block">
                    {FAMILY_ICONS[family] || '🎵'} {family}
                  </span>
                </div>
                {instruments.map((inst) => {
                  const isSelected = selectedId === inst.id;
                  return (
                    <button
                      key={inst.id}
                      onClick={() => handleSelect(inst.id)}
                      className={`flex flex-col items-center gap-1 px-3 py-3 rounded-xl border transition-all ${
                        isSelected
                          ? 'border-[#10b981] bg-[#10b981]/20 text-[#10b981] shadow-[0_0_15px_rgba(16,185,129,0.3)]'
                          : 'border-[#1e293b] bg-[#11141c] text-[#94a3b8] hover:border-[#10b981]/50 hover:text-[#f8fafc] hover:bg-[#111827]'
                      }`}
                    >
                      <span className="text-xs font-semibold">{inst.name.split(' (')[0]}</span>
                      <span className="text-[9px] text-[#64748b]/60">{inst.clef}</span>
                    </button>
                  );
                })}
              </React.Fragment>
            ))}
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-start justify-between gap-4">
          {isAndroidStudio ? <p className="muted text-sm">Basic Pitch analyzes the recording on this device.</p> : <div className="flex max-w-lg flex-col items-start gap-2">
            <label htmlFor="transcription-engine" className="text-sm font-semibold">Transcription model</label>
            <select id="transcription-engine" aria-describedby="transcription-engine-help" value={engine}
              onChange={e => onEngineChange(e.target.value as TranscriptionEngine)}>
              {Object.entries(TRANSCRIPTION_ENGINES).map(([id, label])=>{
                if(id==='ensemble' && !canFocus)return null;
                const unavailable=id==='muscriptor' && !muscriptorReady || id==='klangio' && !klangioReady;
                const pianoOnly=id==='klangio' && !unavailable && !klangioEligible;
                return <option key={id} value={id} disabled={unavailable||pianoOnly}>
                  {label}{unavailable?' (setup required)':pianoOnly?' (Exact or Arrangement piano only)':''}
                </option>;
              })}
            </select>
            <p id="transcription-engine-help" className="muted text-sm">
              {engine === 'auto' && 'Uses High-resolution piano for Exact with an acoustic or upright piano. Other settings use Basic Pitch on the full mix.'}
              {engine === 'piano' && 'Detects individual notes and their timing in piano recordings.'}
              {engine === 'native' && 'Local 88-key analysis. Exact piano checks for strong bass interference automatically.'}
              {engine === 'ensemble' && 'Rechecks piano attacks and decay against the mix. Some other instruments may remain. Very low or sustained piano notes may be missed.'}
              {engine === 'demucs' && 'Uses locally available Demucs weights to separate parts before note detection. Demucs has no dedicated saxophone track.'}
              {engine === 'basic' && 'Detects notes from the full recording without separating instruments.'}
              {engine === 'muscriptor' && 'Uses locally cached MuScriptor Small weights.'}
              {engine === 'klangio' && 'Available in Exact and Arrangement with Acoustic Grand Piano or Upright Piano and Full Band off.'}
            </p>
            {engine==='klangio' && klangioEligible && <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={cloudConsent} onChange={e=>onCloudConsentChange(e.target.checked)}/>
              <span>I agree to send this recording to Klangio for transcription. This may incur charges on the configured account.</span>
            </label>}
            {!muscriptorReady && <details className="muted text-sm">
              <summary>MuScriptor Small setup</summary>
              <p>Request access on <a href="https://huggingface.co/MuScriptor/muscriptor-small"
                target="_blank" rel="noreferrer" className="underline">Hugging Face</a> and follow the local model setup in the project README. Reopen setup after installing the model.</p>
            </details>}
            <details className="muted text-sm">
              <summary>Optional services</summary>
              <ul className="list-disc pl-5">
                <li><a href="https://api-dashboard.klang.io/" target="_blank" rel="noreferrer" className="underline">Klangio API dashboard</a></li>
                <li><a href="mailto:hello@songscription.ai?subject=Transcription%20API%20access" className="underline">Ask SongScription about API access</a></li>
              </ul>
            </details>
          </div>}
          <button
            onClick={onNext}
            disabled={engine==='muscriptor' && !muscriptorReady || engine==='klangio' && (!klangioEligible || !cloudConsent)}
            className="inline-flex items-center px-8 py-3 rounded-xl bg-gradient-to-r from-[#10b981] to-[#06b6d4] text-[#090a0f] font-bold hover:shadow-[0_0_25px_rgba(16,185,129,0.5)] transition"
          >
            Start transcription <ArrowRight size={18} className="ml-2" />
          </button>
        </div>
      </div>
    </div>
  );
}
