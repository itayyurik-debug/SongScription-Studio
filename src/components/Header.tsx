import React from 'react';
import { Music } from 'lucide-react';
import type { SongAnalysis } from '../types';

interface HeaderProps {
  analysis: SongAnalysis | null;
  fileName: string;
  trackTitle: string;
  trackArtist: string;
  thumbnailUrl?: string;
}

const HeaderComponent = ({ analysis, fileName, trackTitle, trackArtist, thumbnailUrl }: HeaderProps) => {
  const hasTrack = !!trackTitle;

  return (
    <header className="sticky top-0 z-40 bg-[#090a0f]/95 border-b border-[#1e293b]">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 px-6 py-3">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-[#10b981] flex items-center justify-center">
            <Music size={20} strokeWidth={2} />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight bg-gradient-to-r from-[#10b981] via-[#06b6d4] to-[#8b5cf6] bg-clip-text text-transparent">
              SongScription Studio
            </h1>
            {hasTrack && (
              <div className="flex items-center gap-3 mt-1 min-w-0">
                {thumbnailUrl ? (
                  <img src={thumbnailUrl} alt="Cover" className="w-9 h-9 rounded-lg object-cover border border-[#1e293b]" />
                ) : (
                  <div className="w-9 h-9 rounded-lg bg-[#11141c] border border-[#1e293b] flex items-center justify-center">
                    <Music size={16} className="text-[#10b981]" />
                  </div>
                )}
                <div className="flex flex-col leading-tight min-w-0">
                  <h3 className="text-sm font-bold text-[#f8fafc] truncate">{trackTitle}</h3>
                </div>
              </div>
            )}
            {!hasTrack && (
              <p className="text-xs text-[#64748b]">{fileName || 'No track loaded'}</p>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};

export default React.memo(HeaderComponent);
