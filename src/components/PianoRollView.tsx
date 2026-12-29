import React, { useEffect, useRef, useCallback } from 'react';
import type { SongAnalysis } from '../types';
import { getCurrentTime } from '../lib/playback';

interface PianoRollViewProps {
  analysis: SongAnalysis | null;
  audioBuffer: AudioBuffer | null;
}

const PianoRollViewComponent = ({ analysis, audioBuffer }: PianoRollViewProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis) return;
    const ctx = canvas.getContext('2d')!;
    const rect = canvas.getBoundingClientRect();
    if (canvas.width !== rect.width * window.devicePixelRatio || canvas.height !== rect.height * window.devicePixelRatio) {
      canvas.width = rect.width * window.devicePixelRatio;
      canvas.height = rect.height * window.devicePixelRatio;
      ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
    }
    const w = rect.width;
    const h = rect.height;

    ctx.fillStyle = '#090a0f';
    ctx.fillRect(0, 0, w, h);

    const notes = analysis.notes;
    if (notes.length === 0) return;

    const duration = analysis.duration;
    const minPitch = 20;
    const maxPitch = 110;
    const pxPerSec = w / Math.max(duration, 1);
    const pxPerPitch = h / (maxPitch - minPitch);

    const now = getCurrentTime();
    const noteNames = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

    ctx.strokeStyle = '#161922';
    ctx.lineWidth = 1;
    for (let p = minPitch; p <= maxPitch; p++) {
      const y = h - (p - minPitch) * pxPerPitch;
      if (p % 12 === 0) {
        ctx.fillStyle = '#161922';
        ctx.fillRect(0, y - 1, w, 2);
        ctx.fillStyle = '#454a59';
        ctx.font = '10px system-ui';
        ctx.fillText(noteNames[p % 12], 4, y - 4);
      }
    }

    if (now > 0) {
      const playheadX = Math.min(now * pxPerSec, w);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(playheadX, 0);
      ctx.lineTo(playheadX, h);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    for (const n of notes) {
      const x = n.startTime * pxPerSec;
      const width = Math.max(n.duration * pxPerSec, 3);
      const y = h - (n.pitch - minPitch) * pxPerPitch;
      const height = Math.max(0.45 * pxPerPitch, 4);
      const hue = (240 + (n.pitch * 15) % 120);
      ctx.fillStyle = `hsl(${hue}, 75%, 60%)`;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x + 1, y + 1, width - 2, height - 2);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 1, y + 1, width - 2, height - 2);
    }
  }, [analysis]);

  useEffect(() => {
    let last = -1;
    const timer = window.setInterval(() => {
      if(last!==getCurrentTime()){last=getCurrentTime();draw()}
    },40);
    const observer=new ResizeObserver(draw);
    if(canvasRef.current)observer.observe(canvasRef.current);
    return ()=>{window.clearInterval(timer);observer.disconnect()};
  },[draw]);

  if (!analysis) return (
    <div className="flex flex-col items-center justify-center h-full text-[#94a3b8]">
      <div className="opacity-30">🎹</div>
      <p className="mt-4 text-sm">Load a track to see the piano roll.</p>
    </div>
  );

  return (
    <div className="studio-card p-4 min-h-[360px] border-[#1e293b] flex flex-col">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg font-bold">Piano Roll</h2>
        <span className="text-xs font-mono text-[#94a3b8]">{analysis.notes.length} notes</span>
      </div>
      <div className="flex-1 relative bg-[#090a0f]/50 rounded-lg overflow-hidden border border-[#1e293b]/50">
        <canvas ref={canvasRef} className="w-full h-[460px] block" />
      </div>
    </div>
  );
};

export default React.memo(PianoRollViewComponent);
