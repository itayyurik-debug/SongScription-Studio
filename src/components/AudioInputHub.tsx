import React, { useRef, useCallback } from 'react';
import { Upload, Mic2, Play, Waves, Speaker } from 'lucide-react';

interface AudioInputHubProps {
  onFile: (file: File) => void;
  onDemo: (tsValue?: string, presetLabel?: string) => void;
  isProcessing: boolean;
  audioBuffer: AudioBuffer | null;
  audioCtxStarted: boolean;
  onLinkPaste: (e: React.FormEvent) => void;
  linkInput: string;
  setLinkInput: (v: string) => void;
  linkMetadata: { title: string; artist: string; thumbnail: string } | null;
}

const DEMO_PRESETS: Array<{ label: string; ts: string; desc: string }> = [
  { label: '4/4 Pop Ballad', ts: '4/4', desc: 'Classic pop chord progression' },
  { label: '5/8 Jazz Waltz', ts: '5/8', desc: 'Asymmetric 3+2 grouping' },
  { label: '7/8 Progressive', ts: '7/8', desc: 'Odd-meter prog feel (2+2+3)' },
  { label: '13/8 Complex', ts: '13/8', desc: 'Complex asymmetric (3+3+3+2+2)' },
];

export function AudioInputHub({ onFile, onDemo, isProcessing, audioBuffer, audioCtxStarted, onLinkPaste, linkInput, setLinkInput, linkMetadata }: AudioInputHubProps) {
  const fileInput = useRef<HTMLInputElement>(null);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) onFile(file);
  }, [onFile]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  return (
    <div className="inset-0 bg-[#090a0f] z-10 flex flex-col items-center justify-center p-4">
      <div className="studio-card p-8 md:p-12 max-w-4xl w-full relative overflow-hidden">
        <div className="flex flex-col items-center gap-6 mb-8">
          <div className="w-20 h-20 rounded-2xl bg-[#10b981] flex items-center justify-center shadow-[0_0_25px_rgba(16,185,129,0.3)]">
            <Upload size={32} strokeWidth={2} />
          </div>
          <h2 className="text-3xl font-bold tracking-tight text-balance">
            Any song, any way you want it.
          </h2>
          <p className="text-[#94a3b8] text-sm max-w-md text-center leading-relaxed">
            Upload audio, paste a link, record live, or load a demo. Get chord charts, sheet music, and piano roll — all in one studio.
          </p>
        </div>

        {/* Link input bar */}
        <div className="link-bar mb-6">
          <div className="flex items-center gap-2 mb-3">
            <svg width="16" height="16" viewBox="0 0 24 24" className="text-[#ff0000]" fill="currentColor"><path d="M23.498 6.467C23.183 4.656 22 3.02 22 3.02s-5.006.015-7.173 1.237c-2.173 1.228-3.533 3.032-3.533 5.022v6c0 2.035 1.472 3.884 3.699 5.072 2.205 1.182 5.175 1.212 7.307.137 2.129-1.073 3.437-2.737 3.437-4.769v-5.998c.002-2.144-1.293-3.965-3.437-4.767zm-7.784 3.735L12 9.031l-3.714 2.237V6.729l3.714-2.237z"/></svg>
            <svg width="16" height="16" viewBox="0 0 24 24" className="text-[#1db954]" fill="currentColor"><path d="M12 2.6875L12 2.6875A9.066 9.066 0 002.934 11.75C2.934 11.75 2.934 12.25 2.934 12.25c0 4.998 6.132 4.998 9.066 4.998 2.934 0 9.066 0 9.066-4.998 0 0 2.933-.499 2.933-1.25 0-4.998-6.131-4.998-9.065-4.998zM12 10.4375c0-.347-.282-.625-.625-.625s-.625.278-.625.625v1.874h-1.25v-1.874c0-.347-.282-.625-.625-.625s-.625.278-.625.625V14c0 .347.282.625.625.625s.625-.278.625-.625v-1.875h1.25v1.875c0 .347.282.625.625.625s.625-.278.625-.625v-3.563z"/></svg>
            <span className="text-xs font-bold uppercase tracking-wider text-[#64748b]">Paste a YouTube or Spotify link</span>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="https://youtube.com/watch?v=... or https://open.spotify.com/track/..."
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && onLinkPaste(e)}
              className="studio-input flex-1"
            />
            <button
              onClick={onLinkPaste}
              disabled={!linkInput.trim()}
              className="studio-btn studio-btn-accent text-xs px-4 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Transcribe Link
            </button>
          </div>
          {linkMetadata && (
            <div className="mt-3 flex items-center gap-3 pt-3 border-t border-[#1e293b]">
              {linkMetadata.thumbnail && (
                <img src={linkMetadata.thumbnail} alt="thumb" className="w-12 h-12 rounded-lg" />
              )}
              <div className="flex-1">
                <div className="text-xs font-medium text-[#f8fafc]">{linkMetadata.title}</div>
                <div className="text-[10px] text-[#94a3b8]">{linkMetadata.artist}</div>
              </div>
            </div>
          )}
        </div>

        {/* File upload dropzone */}
        <div
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={(e) => { e.preventDefault(); }}
          className="relative p-8 rounded-xl border-2 border-dashed border-[#1e293b] bg-[#0f172a]/50 hover:border-[#10b981]/50 hover:bg-[#10b981]/10 transition-all duration-300 cursor-pointer"
        >
          <input
            ref={fileInput}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onFile(file);
            }}
          />
          <div className="flex flex-col items-center gap-3">
            <div className="flex items-center gap-2 text-[#10b981] group-hover:text-[#059669] transition-colors">
              <Waves size={24} strokeWidth={2} />
              <span className="font-semibold">Drop your audio file here</span>
            </div>
            <p className="text-xs text-[#94a3b8] max-w-sm text-center">
              MP3 · WAV · OGG · M4A — or click to browse
            </p>
          </div>
        </div>

        {/* Demo presets + Record */}
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="studio-card p-5 border-[#1e293b] hover:border-[#10b981]/50 transition-all cursor-pointer group">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold uppercase tracking-wider text-[#64748b]">Instant Demo</span>
              <Play size={16} className="text-[#10b981]" />
            </div>
            <div className="space-y-2">
              {DEMO_PRESETS.map((p) => (
                <button
                  key={p.label}
                  onClick={() => onDemo(p.ts, p.label)}
                  disabled={isProcessing}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-all ${
                    isProcessing
                      ? 'bg-[#11141c] text-[#64748b] cursor-not-allowed'
                      : 'bg-[#11141c] text-[#f8fafc] hover:bg-[#10b981]/20 hover:text-[#10b981]'
                  }`}
                >
                  <span className="font-medium">{p.label}</span>
                  <span className="text-[10px] text-[#64748b]">{p.ts}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="studio-card p-5 border-[#1e293b] hover:border-[#06b6d4]/50 transition-all cursor-pointer group">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold uppercase tracking-wider text-[#64748b]">Live Mic</span>
              <Mic2 size={16} className="text-[#06b6d4]" />
            </div>
            <p className="text-xs text-[#94a3b8] mb-4">Record and transcribe live audio</p>
            <button
              disabled={!audioCtxStarted || isProcessing}
              className={`w-full py-3 rounded-xl text-sm font-semibold transition-all ${
                !audioCtxStarted || isProcessing
                  ? 'bg-[#11141c] border border-[#1e293b] text-[#64748b] cursor-not-allowed'
                  : 'bg-[#06b6d4]/20 border border-[#06b6d4]/40 text-[#06b6d4] hover:bg-[#06b6d4]/40'
              }`}
            >
              {isProcessing ? 'Processing…' : 'Start Recording'}
            </button>
          </div>
        </div>

        {/* Audio preview if loaded */}
        {audioBuffer && (
          <div className="mt-8 studio-card p-5 border-[#1e293b]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Speaker size={18} className="text-[#10b981]" />
                <span className="font-semibold">Track Loaded</span>
              </div>
              <button
                className="px-4 py-2 rounded-lg bg-[#10b981]/20 border border-[#10b981]/40 text-[#10b981] text-sm font-medium hover:bg-[#10b981]/40 transition"
              >
                Play from Transport
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
