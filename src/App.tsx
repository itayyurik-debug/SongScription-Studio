import { useState } from 'react';
import {refineArrangement} from './lib/arrangement';
import {matchStudy,withStudy} from './lib/studyScore';
import { AudioLines, ArrowLeft } from 'lucide-react';
import {Step1_SourceInput, Step2_InstrumentSelector, Step3_TranscriptionMode, Step4_StudioWorkspace} from './components';
import { Timeline, detect, type Change } from './components/Timeline';
import { klangioPianoModel, MODE_LABELS, resolveTranscriptionEngine, transcriptionTimeout, type Mode, type SongAnalysis, type TranscriptionEngine } from './types';
import type { LinkReference } from './components/Step1_SourceInput';
import { waveFile } from './lib/upload';
import { normalizeMeter } from './lib/meter';
import { isAndroidStudio } from './lib/androidStudio';

async function audioFileFromLink(link:string):Promise<File>{
  const httpsError='Enter a direct HTTPS link to an audio file.';
  if(!URL.canParse(link)) throw Error(httpsError);
  const url=new URL(link);
  if(url.protocol!=='https:' || url.username || url.password) throw Error(httpsError);
  if(/(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com|spotify\.com|spotify\.link|spoti\.fi|scdn\.co)$/i.test(url.hostname.replace(/\.$/,''))){
    throw Error('Use the YouTube or Spotify reference field for this link.');
  }
  const response=await fetch(url,{
    mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(60000),
  }).catch(()=>{throw Error('The browser could not read the audio link. Use a direct link that allows browser access or upload the file.')});
  if(!response.ok) throw Error('The audio file is unavailable. Check the link or upload the file.');
  const type=response.headers.get('content-type')?.split(';')[0].toLowerCase();
  if(type && !type.startsWith('audio/') && type!=='application/octet-stream' && type!=='application/ogg'){
    throw Error('This link did not return an audio file.');
  }
  const limit=128*1024**2;
  if(Number(response.headers.get('content-length'))>limit) throw Error('Choose an audio file under 128 MB.');
  const blob=await response.blob();
  if(blob.size>limit) throw Error('Choose an audio file under 128 MB.');
  return new File([blob],url.pathname.split('/').pop() || 'Linked recording',{type:blob.type});
}

export default function App(){
  const [step,setStep]=useState(1);
  const [mode,setMode]=useState<Mode>('exact');
  const [buffer,setBuffer]=useState<AudioBuffer>();
  const [title,setTitle]=useState('');
  const [targets,setTargets]=useState<Record<Mode,string>>({exact:'acoustic-piano',arrangement:'acoustic-piano',chords:'acoustic-piano'});
  const instrument=targets[mode];
  function setInstrument(id:string){setTargets(previous=>({...previous,[mode]:id}))}
  const [preferredEngine,setEngine]=useState<TranscriptionEngine>(isAndroidStudio?'auto':'ensemble');
  const [cloudConsent,setCloudConsent]=useState(false);
  const [bandPreference,setBand]=useState(false);
  const band=mode==='exact' && bandPreference;
  const engine=mode==='arrangement'?'native':mode==='chords'?'auto':
    preferredEngine==='ensemble' && band?'auto':preferredEngine;
  const [changes,setChanges]=useState<Change[]>([detect()]);
  const [editingAt,setEditingAt]=useState<number>();
  const [song,setSong]=useState<SongAnalysis>();
  const [study,setStudy]=useState<SongAnalysis>();
  const [comparison,setComparison]=useState<SongAnalysis>();
  const [useReference,setUseReference]=useState(true);
  const [preview,setPreview]=useState<AudioBuffer>();
  function finish(analysis:SongAnalysis){
    const automatic=refineArrangement(analysis,buffer!);
    const defaults=changes.length===1&&!changes[0].bpm&&changes[0].key==='auto'&&changes[0].meter==='auto';
    setComparison(study&&defaults?withStudy(automatic,study):undefined);
    setUseReference(true);
    setPreview(undefined);
    setSong(automatic);
    go(4);
  }
  const [reference,setReference]=useState<LinkReference>();
  const [resolvingLink,setResolvingLink]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [progress,setProgress]=useState({percent:0,currentStep:''});
  function go(n:number){setError('');setStep(n);window.scrollTo(0,0)}

  async function loadLink(url:string){
    if(busy || resolvingLink) return;
    setResolvingLink(true); setError('');
    try {
      const resp=await fetch('/api/link-metadata',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url}),
        signal:AbortSignal.timeout(7500),
      });
      const info=await resp.json();
      if(!resp.ok) {
        setError(info.error || 'Unable to open this link.');
        return;
      }
      setReference(info);
    } catch {
      setError('Unable to load the link right now. Try again or choose an audio file.');
    } finally {setResolvingLink(false)}
  }

  async function load(source:File|string){
    if(busy || resolvingLink) return;
    setBusy(true); setError('');
    try {
      const file=typeof source==='string' ? await audioFileFromLink(source) : source;
      const ctx=new AudioContext();
      try {
        const bytes=await file.arrayBuffer();
        const matched=mode==='arrangement'?await matchStudy(bytes):undefined;
        const data=await ctx.decodeAudioData(bytes);
        if(data.duration>3000) throw Error('Choose a recording under 50 minutes.');
        setBuffer(data); setTitle(reference?.title || file.name.replace(/\.[^.]+$/,'') || file.name);
        setStudy(matched);setComparison(undefined);setPreview(undefined);
        setSong(undefined); setChanges([detect()]); setEditingAt(undefined); setCloudConsent(false); go(3);
      } finally {await ctx.close()}
    } catch(e){ setError(e instanceof Error? e.message:'Unable to decode audio.') }
    finally {setBusy(false)}
  }

  async function transcribe(){
    if(!buffer || busy) return;
    setError('');
    if(engine==='klangio' && (!cloudConsent || !klangioPianoModel(mode,instrument,band))){
      setError('Klangio requires Exact or Arrangement with a piano selected, Full Band off, and consent to send this recording.');return;
    }
    const sortedChanges=[...changes].sort((a,b)=>a.at-b.at);
    const timeline:Change[]=[];
    for(const [i,c] of sortedChanges.entries()){
      const meter=normalizeMeter(c.meter);
      if(!meter){
        setError('Check the time signature at '+c.at+'s. Enter a meter such as 5/8 or leave it blank to detect.');return;
      }
      if(isAndroidStudio && c.bpm && (c.bpm<20 || c.bpm>400)){
        setError('Use a tempo between 20 and 400 BPM.');return;
      }
      if(c.at<0 || c.at>=buffer.duration || (i>0 && c.at===sortedChanges[i-1].at)){
        setError('Each change needs a different time inside the recording.');return;
      }
      if(c.grouping.length && (!c.grouping.every(x=>Number.isInteger(x)&&x>0) ||
        c.grouping.reduce((a,b)=>a+b,0)!==Number(meter.split('/')[0]))){
        setError('Check grouping at '+c.at+'s. Use positive numbers that add up to the beats per bar.');return;
      }
      timeline.push({...c,meter});
    }
    if(isAndroidStudio){
      setBusy(true); setProgress({percent:0,currentStep:'Preparing the recording'});
      try {
        const {transcribeOffline}=await import('./lib/studioOffline');
        finish(await transcribeOffline(buffer,title,mode,band,timeline,
          (percent,currentStep)=>setProgress({percent,currentStep}),instrument));
      } catch(e) {
        setError(e instanceof Error?e.message:'Analysis failed.');
      } finally {setBusy(false)}
      return;
    }
    const activeEngine=resolveTranscriptionEngine(engine,mode,instrument,band);
    const signal=AbortSignal.timeout(transcriptionTimeout(activeEngine)+20_000);
    const headers:Record<string,string>={'X-Mode':mode,'X-Band':String(band),'X-Timeline':JSON.stringify(timeline),
      'X-Engine':engine,'X-Instrument':instrument};
    if(engine==='klangio'){
      headers['X-Klangio-Consent']='true';
      setCloudConsent(false);
    }
    setBusy(true); setProgress({percent:0,currentStep:'Preparing the recording'});
    try {
      const resp=await fetch('/api/transcribe',{method:'POST',signal,headers,body:await waveFile(buffer,['demucs','ensemble','native'].includes(activeEngine))});
      const job=await resp.json();
      if(!resp.ok || !job.jobId) throw Error(job.error || 'Unable to start transcription.');
      while(!signal.aborted){
        const status=await fetch('/api/transcribe-status/'+job.jobId,{signal,cache:'no-store'});
        const data=await status.json();
        if(!status.ok || data.error) throw Error(data.error || 'Unable to check progress.');
        if(data.analysis){
          finish({...data.analysis,title}); return;
        }
        setProgress(data);
        await new Promise(resolve=>setTimeout(resolve,650));
      }
      throw Error('Analysis timed out.');
    } catch(e) {
      setError(signal.aborted?'Analysis timed out. Try a shorter recording.':e instanceof Error?e.message:'Analysis failed.');
    } finally {setBusy(false)}
  }
  return <div className="app-shell">
    <header className="mast">
      <div className="brand"><AudioLines size={25}/><div>Clef<span>Shift</span></div></div>
      <nav>{['Style','Audio','Setup','Studio'].map((item,i)=><span key={item} className={step>=i+1?'done':''}>{item}</span>)}</nav>
    </header>
    <main className={step===4?'workspace':'wizard'}>
      {step>1 && <div className="back-row">
        <button disabled={busy || resolvingLink} onClick={()=>go(step-1)}><ArrowLeft size={16}/>{step===4?'Edit settings':'Back'}</button>
        <span>
          {step>2 && (reference
            ? <a className="source-breadcrumb" href={reference.url} target="_blank" rel="noreferrer"
                title={reference.author ? `${reference.platform} · ${reference.author}` : reference.platform}>{title}</a>
            : title)}
          {step>2 && '  /  '}{MODE_LABELS[mode]}
        </span>
        {step===3 && song && !busy && <button onClick={()=>{setPreview(undefined);go(4)}}>Return to score</button>}
        {step===4 && <button onClick={()=>{setSong(undefined);setBuffer(undefined);setReference(undefined);go(1)}}>New song</button>}
      </div>}
      {error && <div role="alert">{error}</div>}
      {step===1 && <Step3_TranscriptionMode onStart={m=>{setMode(m);go(2)}}/>}
      {step===2 && <Step1_SourceInput onFile={load} onAudioLink={load} onLinkPaste={loadLink} reference={reference}
        onRemoveLink={()=>{setReference(undefined);setError('')}} isProcessing={busy} isResolvingLink={resolvingLink}/>}
      {step===3 && buffer && <div className="setup">
        {study&&mode==='arrangement'&&!busy&&<div className="line">
          <button className="secondary" onClick={()=>{
            const sample=new AudioBuffer({length:Math.min(buffer.length,Math.ceil(study.duration*buffer.sampleRate)),
              sampleRate:buffer.sampleRate,numberOfChannels:buffer.numberOfChannels});
            for(let i=0;i<buffer.numberOfChannels;i++)sample.copyToChannel(buffer.getChannelData(i).subarray(0,sample.length),i);
            setPreview(sample);go(4);
          }}>Play reference · bars 1–{study.sections[0].measures.length}</button>
          <small>From your sheet · Start transcription for the full recording.</small>
        </div>}
        <Timeline changes={changes} setChanges={setChanges} duration={buffer.duration} editingAt={editingAt}/>
        <Step2_InstrumentSelector onInstrumentSelected={id=>{setInstrument(id);setCloudConsent(false)}} currentInstrument={instrument}
          engine={engine} onEngineChange={id=>{
            if(id==='ensemble'){
              setMode('exact');
              setBand(false);
            }
            setEngine(id);
            setCloudConsent(false);
          }} fullBand={band}
          onToggleFullBand={enabled=>{setBand(enabled);setCloudConsent(false)}} onNext={transcribe} mode={mode}
          cloudConsent={cloudConsent} onCloudConsentChange={setCloudConsent}/>
      </div>}
      {step===3 && busy && <div className="overlay"><div role="status">
        <span className="eyebrow">LOCAL TRANSCRIPTION</span>
        <h2>{progress.currentStep}</h2>
        <progress max={100} value={progress.percent}/> {progress.percent}%
        <p className="muted">{isAndroidStudio?'Keep the app open while the recording is analyzed.':'Keep this tab open while the recording is analyzed.'}</p>
      </div></div>}
      {step===4 && preview && study && <Step4_StudioWorkspace analysis={study} audioBuffer={preview}
        instrumentId={instrument} onInstrumentChange={setInstrument}/>}
      {step===4 && !preview && comparison && <div className="tabs" aria-label="Arrangement source">
        <button className={useReference?'active':''} aria-pressed={useReference} onClick={()=>setUseReference(true)}>Reference + auto</button>
        <button className={!useReference?'active':''} aria-pressed={!useReference} onClick={()=>setUseReference(false)}>Auto only</button>
      </div>}
      {step===4 && !preview && song && buffer && <Step4_StudioWorkspace analysis={useReference&&comparison?comparison:song} audioBuffer={buffer}
        instrumentId={instrument} onInstrumentChange={setInstrument}
        editAt={at=>{
          const time=Math.round(at*100)/100;
          const existing=changes.find(c=>Math.abs(c.at-time)<.01);
          if(!existing)setChanges([...changes,detect(time)].sort((a,b)=>a.at-b.at));
          setEditingAt(existing?.at ?? time);
          go(3);
        }}/>}
    </main>
  </div>
}
