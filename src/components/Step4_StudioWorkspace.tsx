import {useMemo, useState} from 'react';
import {Play, Pause, Square, Timer, Volume2, Music2, AudioLines, LoaderCircle} from 'lucide-react';
import {usePlayer} from '../lib/playback';
import {progressionNotes} from '../lib/chordPlayback';
import {CHART_METERS,changePoints,chart,fmt,leadPlaybackNotes,rebarChart,timing,type ChartMeter} from '../lib/chart';
import {applyLeadForm} from '../lib/leadForm';
import {getInstrument, INSTRUMENTS, saxLeadPart} from '../lib/musicTheory';
import {generateMidiBytes} from '../lib/midiExport';
import {samplePreset} from '../lib/instrumentVoices';
import type {SongAnalysis, ViewTab} from '../types';
import {isAndroidStudio} from '../lib/androidStudio';
import {downloadBlob,exportPDF,exportChordPro,exportLeadPDF,exportMusicXML} from '../lib/export';
import ChordChartView,{SongOrder} from './ChordChartView';
import PianoRollView from './PianoRollView';
import SheetMusicView from './SheetMusicView';

export default function Studio({analysis:song,audioBuffer,instrumentId,onInstrumentChange,editAt}:{
  analysis:SongAnalysis;audioBuffer:AudioBuffer; instrumentId:string;
  onInstrumentChange:(id:string)=>void;editAt?:(at:number)=>void;
}){
  const progression=song.mode==='chords';
  const [tab,setTab]=useState<ViewTab>(progression?'chordChart':'leadSheet');
  const [written,setWritten]=useState(true);
  const [allBars,setAllBars]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const [chartMeter,setChartMeter]=useState<ChartMeter>('recorded');
  const [formDraft,setFormDraft]=useState('');
  const [formText,setFormText]=useState('');
  const [formError,setFormError]=useState('');
  const [pdfStatus,setPdfStatus]=useState('');
  const score=useMemo(()=>progression?{...song,notes:progressionNotes(song.chords)}:
    saxLeadPart(song,instrumentId),[song,progression,instrumentId]);
  const adapted=score!==song;
  const leadSheet=score;
  const chartMeters=useMemo(()=>rebarChart(leadSheet,chartMeter),[leadSheet,chartMeter]);
  const chartScore=useMemo(()=>applyLeadForm(chartMeters,formText),[chartMeters,formText]);
  const leadPlayback=useMemo(()=>({
    ...chartScore,notes:leadPlaybackNotes(chartScore,expanded,instrumentId),fullBand:false,
  }),[chartScore,expanded,instrumentId]);
  const chordTrack=useMemo(()=>({...chartScore,notes:[],fullBand:false}),[chartScore]);
  const p=usePlayer(progression?chordTrack:tab==='leadSheet'?leadPlayback:score,audioBuffer,instrumentId);
  const bars=useMemo(()=>song.sections.flatMap(s=>s.measures),[song]);
  const changes=useMemo(()=>changePoints(bars),[bars]);
  const form=useMemo(()=>chart(chartScore,!expanded).order,[chartScore,expanded]);
  const bar=bars.find(b=>b.endTime>p.time) || bars[bars.length-1];
  const name=song.title;
  const downloadScore=()=>{
    const bytes=generateMidiBytes(score.notes,[],score.bpm,score.timeSignature,
      {program:samplePreset(instrumentId).program});
    downloadBlob(new Blob([Uint8Array.from(bytes)],{type:'audio/midi'}),name+(adapted?' - '+instrumentId:'')+'.mid');
  };
  return <div className="studio">
    <div className="line">
      <div><h2>{name}</h2><small>{progression?'Chord Progression · '+song.chords.filter(c=>c.root).length+' chords':(song.engine?song.engine+' · ':'')+score.notes.length+' notes'} · {bars.length} bars</small></div>
      <div className="exports">
        {(adapted || isAndroidStudio)?<button onClick={downloadScore}>MIDI</button>:
          <a href={'/api/midi/'+song.id} download={name+'.mid'}>MIDI</a>}
        <button onClick={()=>exportMusicXML(score,name+'.musicxml',written?-Number(getInstrument(instrumentId)?.transposition||0):0)}>MusicXML</button>
        {tab==='leadSheet'?<button disabled={pdfStatus==='Preparing PDF…'} onClick={async()=>{
          setPdfStatus('Preparing PDF…');
          try{
            await exportLeadPDF(chartScore,instrumentId,written,expanded,name+' - Lead sheet.pdf');
            setPdfStatus('');
          }catch{
            setPdfStatus('Could not export PDF. Try Print score.');
          }
        }}>Lead sheet PDF</button>:<button onClick={()=>exportPDF(chartScore,name+'.pdf')}>Chart PDF</button>}
        <button onClick={()=>exportChordPro(chartScore,name+'.cho')}>ChordPro</button>
      </div>
    </div>
    {pdfStatus && <small role="status">{pdfStatus}</small>}
    {song.engineWarning && <p className="muted" role="status">{song.engineWarning}</p>}
    {!score.notes.length && <p role="alert">{progression?'No clear chords detected.':'No clear pitched notes detected. Try a cleaner recording or a single instrument.'}</p>}
    {bar && <details className="settings">
      <summary>Bar {bar.index+1} · {timing(bar)} <span>Change map · {changes.length} {changes.length===1?'point':'points'}</span></summary>
      <p className="muted">{editAt?'Select a row to listen or edit the settings from that point.':'Select a bar to jump to that point.'}</p>
      <div className="map">{(allBars?bars:changes).map(b=><div key={b.id} className="line">
        <button className="map-listen" onClick={()=>p.seek(b.startTime)}>Bar {b.index+1} &nbsp; {fmt(b.startTime)} &nbsp; {timing(b)}</button>
        {editAt && <button className="secondary" onClick={()=>editAt(b.index?b.startTime:0)}>Edit from here</button>}
      </div>)}</div>
      {changes.length<bars.length && <button className="secondary map-toggle" onClick={()=>setAllBars(!allBars)}>
        {allBars?'Show change points':'Show all bars'}
      </button>}
    </details>}
    {!progression && <div className="line">
      <div className="tabs">{(['leadSheet','sheetMusic','pianoRoll','chordChart'] as const).map((t,i)=>
        <button key={t} className={tab===t?'active':''} aria-pressed={tab===t} onClick={()=>setTab(t)}>{['Lead sheet','Sheet music','Piano roll','Chord grid'][i]}</button>)}</div>
      <select aria-label="Instrument" value={instrumentId} onChange={e=>onInstrumentChange(e.target.value)}>
        {INSTRUMENTS.filter(inst=>song.mode!=='arrangement'||inst.synthType!=='drum').map(inst=><option key={inst.id} value={inst.id}>{inst.name}</option>)}
      </select>
      {!!getInstrument(instrumentId)?.transposition && <button className="secondary" onClick={()=>setWritten(!written)}>{written?'Written pitch':'Concert pitch'}</button>}
    </div>}
    {(tab==='leadSheet'||tab==='chordChart') && <>
      <section className="form-overview" aria-label="Chart layout">
        <div className="line">
          <label className="chart-meter">Chart meter
            <select value={chartMeter} onChange={e=>{
              const meter=e.target.value as ChartMeter;
              try {
                applyLeadForm(rebarChart(leadSheet,meter),formText);
                setFormError('');
              } catch {
                setFormText('');
                setFormError('The marked bars are outside this chart. Adjust the form and apply it again.');
              }
              setChartMeter(meter);
            }}>
              {CHART_METERS.map(meter=><option key={meter} value={meter}>{meter==='recorded'?'Recorded':meter}</option>)}
            </select>
          </label>
          {tab==='leadSheet' && <button className="secondary" onClick={()=>setExpanded(value=>!value)}>{expanded?'Fold repeats':'Expand all'}</button>}
        </div>
        <details className="chart-form">
          <summary>Edit repeats</summary>
          <form onSubmit={e=>{
            e.preventDefault();
            try {
              applyLeadForm(chartMeters,formDraft);
              setFormText(formDraft);
              setFormError('');
            } catch (error) {
              setFormError(error instanceof Error?error.message:'Check the form and try again.');
            }
          }}>
            <label htmlFor="chart-form-input">Bars and total passes</label>
            <div className="line">
              <input id="chart-form-input" value={formDraft} onChange={e=>setFormDraft(e.target.value)}
                aria-describedby="chart-form-help" placeholder="1–8 ×2, 21–24 ×3"/>
              <button className="secondary" type="submit">Apply</button>
            </div>
            <small id="chart-form-help">1–8 ×2 folds bars 9–16 into the first pass and continues at bar 17. Use the original bar numbers. Clear and apply to restore detection.</small>
            {formError && <small className="chart-form-error" role="status">{formError}</small>}
          </form>
        </details>
        {tab==='leadSheet' && <SongOrder order={form} now={p.time} seek={p.seek}/>}
      </section>
      {tab==='chordChart'?<ChordChartView analysis={chartScore} now={p.time} seek={p.seek}/>:
        <SheetMusicView key="lead" analysis={chartScore} instrumentId={instrumentId} onInstrumentChange={onInstrumentChange} transposedView={written} now={p.time} running={p.running} onSeek={p.seek} expanded={expanded} lead/>}
    </>}
    {tab==='sheetMusic' && <SheetMusicView key="performance" analysis={score} instrumentId={instrumentId} onInstrumentChange={onInstrumentChange} transposedView={written} now={p.time} running={p.running} onSeek={p.seek}/>}
    {tab==='pianoRoll' && <PianoRollView analysis={score} audioBuffer={audioBuffer}/>}
    <footer aria-label="Playback controls">
      <div className="player-controls">
        <button className="play" title={p.loading?'Cancel loading':p.running?'Pause':'Play'}
          aria-label={p.loading?'Cancel loading':p.running?'Pause':'Play'} onClick={p.toggle}>
          {p.loading?<LoaderCircle size={18} className="animate-spin motion-reduce:animate-none"/>:
            p.running?<Pause size={18}/>:<Play size={18}/>}
        </button>
        <button className="player-icon" aria-label="Stop" onClick={p.stop}><Square size={16}/></button>
        <button className={p.click?'player-icon active':'player-icon'} aria-label="Metronome" aria-pressed={p.click} onClick={()=>p.setClick(!p.click)}><Timer size={18}/></button>
        <small>{fmt(p.time)}</small>
        <input type="range" aria-label="Position" className="flex-1 min-w-16" min={0} max={audioBuffer.duration} step=".01" value={p.time} onChange={e=>p.seek(+e.target.value)}/>
        <small>{fmt(song.duration)}</small>
        <select title="Playback speed changes pitch on both tracks" aria-label="Playback speed" value={p.rate} onChange={e=>p.setRate(+e.target.value)}>
          {[.5,.65,.75,.85,1,1.15,1.25,1.5].map(x=><option key={x} value={x}>{x}×</option>)}
        </select>
      </div>
      <div className="player-mix">
        <div className="compare" role="group" aria-label="Compare recording">
          <button aria-pressed={p.mix===1} onClick={()=>p.setMix(1)}><Music2 size={16}/>Transcribed</button>
          <button aria-pressed={p.mix===0} onClick={()=>p.setMix(0)}><AudioLines size={16}/>Original</button>
        </div>
        <button className={p.mix===.5?'active secondary':'secondary'} aria-pressed={p.mix===.5} onClick={()=>p.setMix(.5)}>Both</button>
        <button className={p.chords?'active secondary':'secondary'} aria-pressed={p.chords}
          title={p.chords?'Mute detected chords':'Play detected chords on piano'}
          disabled={!song.chords.some(c=>!!c.root && c.symbol!=='N.C.')}
          onClick={p.toggleChords}>Chords</button>
        <label>Mix <input type="range" min={0} max={1} step=".05" value={p.mix} onChange={e=>p.setMix(+e.target.value)}/></label>
        <label><Volume2 size={16}/><input aria-label="Volume" type="range" min={0} max={1} step=".05" value={p.volume} onChange={e=>p.setVolume(+e.target.value)}/></label>
      </div>
      {song.fullBand && tab!=='leadSheet' && <div className="tabs">{['High','Middle','Bass','Attacks'].map(t=><div className="flex items-center" key={t}>
        {t}<button className={p.solo===t?'active':''} onClick={()=>p.setSolo(p.solo===t?'':t)}>Solo</button>
        <button className={p.muted.includes(t)?'active':''} onClick={()=>p.setMuted(p.muted.includes(t)?p.muted.filter(x=>x!==t):[...p.muted,t])}>Mute</button>
      </div>)}</div>}
      {(p.loading || p.playbackError) && <small className="player-status" role="status">
        {p.loading?'Loading instrument sound…':p.playbackError}
      </small>}
    </footer>
  </div>
}
