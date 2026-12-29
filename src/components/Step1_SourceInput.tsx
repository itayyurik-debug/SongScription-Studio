import { useState } from 'react';
import { ExternalLink, Link, Upload } from 'lucide-react';
import './source-link.css';
import {isAndroidStudio} from '../lib/androidStudio';

export type LinkReference = {
  platform: 'Spotify' | 'YouTube';
  url: string;
  embedUrl?: string;
  title?: string;
  author?: string;
};

export function Step1_SourceInput({onFile,onAudioLink,onLinkPaste,reference,onRemoveLink,isProcessing,isResolvingLink}:{
  onFile:(file:File)=>void;
  onAudioLink:(link:string)=>void;
  onLinkPaste:(link:string)=>void;
  reference?:LinkReference;
  onRemoveLink:()=>void;
  isProcessing:boolean;
  isResolvingLink:boolean;
}) {
  const [audioUrl,setAudioUrl]=useState('');
  const [url,setUrl]=useState(reference?.url ?? '');
  const [playerUrl,setPlayerUrl]=useState<string>();
  const locked = isProcessing || isResolvingLink;
  return <div className="source-page">
    <div className="eyebrow">02 / RECORDING</div>
    <h1>Add your audio</h1>
    <label className="drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{
      e.preventDefault();
      if(!locked && e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
    }}>
      <Upload size={30}/>
      <strong>{isProcessing?'Loading audio…':reference?'Upload the matching recording':isAndroidStudio?'Browse audio files':'Drop a recording or browse files'}</strong>
      <small>MP3 · WAV · M4A · OGG · FLAC</small>
      <input type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac" className="sr-only" disabled={locked} onChange={e=>{
        if(e.target.files?.[0]) onFile(e.target.files[0]);
        e.target.value='';
      }}/>
    </label>
    {!isAndroidStudio && <>
    <section className="source-link" aria-label="Direct audio link">
      <label className="source-link-label" htmlFor="audio-url"><Link size={16} aria-hidden="true"/> Direct audio link</label>
      <form className="source-link-form" onSubmit={e=>{
        e.preventDefault();
        if(audioUrl.trim() && !locked) onAudioLink(audioUrl.trim());
      }}>
        <input id="audio-url" type="url" autoCapitalize="none" spellCheck={false}
          className="studio-input" placeholder="https://example.com/recording.wav" value={audioUrl}
          aria-describedby="audio-link-help" disabled={locked} onChange={e=>setAudioUrl(e.target.value)}/>
        <button className="secondary" disabled={!audioUrl.trim() || locked}>Load audio</button>
      </form>
      <p id="audio-link-help" className="muted">Load an audio file from a direct HTTPS link to a recording you’re authorized to use.</p>
    </section>
    <section className="source-link" aria-label="Reference recording">
      <label className="source-link-label" htmlFor="source-url"><Link size={16} aria-hidden="true"/> YouTube or Spotify reference</label>
      <form className="source-link-form" onSubmit={e=>{
        e.preventDefault();
        if(url.trim() && !locked) {
          setPlayerUrl(undefined);
          onLinkPaste(url.trim());
        }
      }}>
        <input id="source-url" type="text" inputMode="url" autoCapitalize="none" spellCheck={false}
          className="studio-input" placeholder="Paste a video or track link" value={url}
          aria-describedby="source-link-help" disabled={locked} onChange={e=>setUrl(e.target.value)}/>
        <button className="secondary" disabled={!url.trim() || locked}>{isResolvingLink?'Adding…':'Add link'}</button>
      </form>
      <p id="source-link-help" className="muted">Open the reference here, then upload its audio file or load its direct audio link to transcribe it.</p>
      {reference && <div className="source-link-details" key={reference.url}>
        <div className="source-link-summary">
          <div role="status" className="source-link-info">
            <strong>{reference.title || `${reference.platform} reference`}</strong>
            {reference.author && <small>{reference.author}</small>}
            {!reference.title && <small>Title unavailable.</small>}
          </div>
          <div className="source-link-actions">
            <a className="secondary" href={reference.url} target="_blank" rel="noreferrer">
              Open in {reference.platform} <ExternalLink size={13} aria-hidden="true"/>
            </a>
            <button type="button" className="secondary" disabled={locked} onClick={()=>{
              setUrl('');
              setPlayerUrl(undefined);
              onRemoveLink();
            }}>Remove link</button>
          </div>
        </div>
        {reference.embedUrl && <button type="button" className="source-player-toggle"
          aria-expanded={playerUrl === reference.embedUrl} disabled={locked}
          onClick={()=>setPlayerUrl(playerUrl === reference.embedUrl ? undefined : reference.embedUrl)}>
          {playerUrl === reference.embedUrl ? 'Hide player' : 'Show player'}
        </button>}
        {playerUrl && playerUrl === reference.embedUrl && <iframe
          className={reference.platform === 'Spotify' ? 'source-player spotify' : 'source-player'}
          title={`${reference.platform} player for ${reference.title || 'the reference recording'}`}
          src={playerUrl} allow="encrypted-media; fullscreen; picture-in-picture" allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"/>}
      </div>}
    </section>
    </>}
  </div>
}
