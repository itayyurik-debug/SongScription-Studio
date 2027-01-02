import type {Note, SongAnalysis} from '../types';
import {chordKeys} from './chordPlayback';
import {midiToFreq, midiToNoteName} from './musicTheory';

// Windowed Goertzel probes at candidate frequencies, using the original recording.
export function probe(audio:AudioBuffer) {
  const x=audio.getChannelData(0), sr=audio.sampleRate;
  const size=Math.round(.086*sr);
  const window=Float32Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size));
  return (time:number,hz:number)=>{
    const start=Math.round(time*sr-size/2);
    const c=2*Math.cos(2*Math.PI*hz/sr);
    let a=0,b=0;
    for(let i=0;i<size;i++){
      const v=(x[start+i]??0)*window[i]+c*a-b;
      b=a; a=v;
    }
    return Math.sqrt(Math.max(0,a*a+b*b-c*a*b))/size;
  };
}

function phrase(line:Note[], limit:number) {
  return line.map((n,i)=>{
    const next=line[i+1];
    if(!next || n.reduced || n.pitch===next.pitch || n.duration<.09)return n;
    const gap=next.startTime-n.endTime;
    if(gap<=0 || gap>Math.min(limit,n.duration*.6))return n;
    const endTime=next.startTime;
    return {...n,endTime,duration:endTime-n.startTime};
  });
}

type Power = ReturnType<typeof probe>;

// A missing attack needs a narrow spectral peak that rises within the gap and
// persists across successive frames. Harmony alone is not evidence for a note.
function recoverLead(line:Note[],bass:Note[],power:Power) {
  const recovered:Note[]=[];
  const hop=.04;
  let bassIndex=0;
  for(let i=1;i<line.length;i++){
    const previous=line[i-1], next=line[i];
    if(previous.reduced || next.reduced)continue;
    const gap=next.startTime-previous.endTime;
    if(gap<.14||gap>1.2)continue;
    while(bassIndex<bass.length&&bass[bassIndex].endTime<=previous.endTime)bassIndex++;
    const nearbyBass=bass[bassIndex];
    const floor=Math.max(.00015,.11*Math.max(
      power(previous.startTime+previous.duration*.65,previous.frequency),
      power(next.startTime+next.duration*.35,next.frequency)));
    const minPitch=Math.max(55,Math.min(previous.pitch,next.pitch)-4);
    const maxPitch=Math.min(96,Math.max(previous.pitch,next.pitch)+4);
    let best:Note|undefined;
    let bestStrength=0;
    for(let pitch=minPitch;pitch<=maxPitch;pitch++){
      if(pitch===previous.pitch||pitch===next.pitch)continue;
      const frequency=midiToFreq(pitch);
      const before=power(previous.endTime-.035,frequency);
      const threshold=Math.max(floor,before*2.4);
      const ratio=nearbyBass?frequency/nearbyBass.frequency:0;
      const nearBassHarmonic=ratio>1.8 && Math.abs(ratio-Math.round(ratio))<.14;
      let first=-1,frames=0,strength=0;
      for(let time=previous.endTime+.035;time<=next.startTime-.035;time+=hop){
        const fundamental=power(time,frequency);
        const shoulders=fundamental>=threshold?Math.max(power(time,frequency*.945),power(time,frequency*1.058)):0;
        const bassHarmonic=nearbyBass && nearBassHarmonic && nearbyBass.startTime<=time && nearbyBass.endTime>=time &&
          power(time,nearbyBass.frequency)>fundamental*.65;
        if(fundamental<threshold||fundamental<1.55*shoulders||
          bassHarmonic||fundamental<.9*power(time,frequency*.5)){
          first=-1; frames=0; strength=0;
          continue;
        }
        if(first<0)first=time;
        frames++;
        strength+=fundamental-shoulders;
        if(frames<3||strength<=bestStrength)continue;
        const startTime=Math.max(previous.endTime,first-hop/2);
        const endTime=Math.min(next.startTime,time+hop/2);
        bestStrength=strength;
        best={id:`recovered-${previous.id}-${next.id}`,pitch,frequency,name:midiToNoteName(pitch),
          startTime,endTime,duration:endTime-startTime,part:'melody',
          velocity:Math.min(previous.velocity,next.velocity),confidence:.6};
      }
    }
    if(best)recovered.push(best);
  }
  return [...line,...recovered].sort((a,b)=>a.startTime-b.startTime);
}

export function refineArrangement(song:SongAnalysis,audio:AudioBuffer):SongAnalysis {
  if(song.mode!=='arrangement'||song.fullBand||!song.leadNotes?.length)return song;
  const bass=song.notes.filter(n=>n.part==='accompaniment');
  const power=probe(audio);
  const lead=recoverLead(phrase(song.leadNotes,.085),bass,power), low=phrase(bass,.11);
  const voices=[...lead,...low];
  let ci=0,li=0,last=-1;
  for(const n of low){
    if(n.reduced)continue;
    const t=n.startTime;
    if(t-last<.36||n.duration<.16||n.pitch>50)continue;
    while(ci<song.chords.length && song.chords[ci].endTime<=t+.04)ci++;
    const chord=song.chords[ci];
    if(!chord||chord.startTime>t+.04||chord.confidence<.45)continue;
    while(li<lead.length && lead[li].endTime<=t)li++;
    const top=lead[li];
    if(!top||top.startTime>t+.12)continue;
    const endTime=Math.min(n.endTime,chord.endTime,t+.62);
    if(endTime-t<.16)continue;
    const candidates:{pitch:number;score:number;clearAttack:boolean}[]=[];
    for(const k of chordKeys(chord)){
      const p=n.pitch+4+(k-n.pitch-4+24)%12;
      if(p<n.pitch+4||p>n.pitch+12||p>=top.pitch-2||p%12===n.pitch%12)continue;
      const hz=midiToFreq(p);
      const a=power(t+.055,hz), b=power(t+.125,hz);
      const sustained=Math.sqrt(a*b);
      const noise=(power(t+.08,hz*.90)+power(t+.08,hz*1.11))*.5;
      const score=sustained-noise;
      if(score<=0)continue;
      const shoulders=Math.max(power(t+.08,hz*.925),power(t+.08,hz*1.08));
      const clearAttack=sustained>=1.35*shoulders && sustained>=1.6*power(t-.055,hz) &&
        Math.min(a,b)>=.45*Math.max(a,b);
      candidates.push({pitch:p,score,clearAttack});
    }
    candidates.sort((a,b)=>b.score-a.score);
    const [primary,...otherTones]=candidates;
    const minimum=Math.max(.00008,.045*power(t+.08,midiToFreq(n.pitch)));
    if(!primary||primary.score<minimum)continue;
    const secondary=otherTones.find(candidate=>candidate.clearAttack &&
      candidate.score>=Math.max(minimum*1.6,primary.score*.7) &&
      Math.abs(candidate.pitch-primary.pitch)>=3);
    for(const {pitch} of secondary?[primary,secondary]:[primary]){
      voices.push({...n,id:pitch===primary.pitch?`inner-${n.id}`:`inner-${n.id}-${pitch}`,
        pitch,frequency:midiToFreq(pitch),name:midiToNoteName(pitch),
        endTime,duration:endTime-t,velocity:n.velocity*(pitch===primary.pitch?.84:.68)});
    }
    last=t;
  }
  // Require several bars of sustained, harmonically rich lead before labelling a solo.
  const bars=song.sections.flatMap(s=>s.measures);
  let cursor=0;
  const evidence=bars.map(bar=>{
    let total=0,reed=0;
    while(cursor<lead.length && lead[cursor].startTime<bar.endTime){
      const n=lead[cursor++];
      if(n.startTime<bar.startTime||n.duration<.13||n.pitch>81)continue;
      total+=n.duration;
      const hz=midiToFreq(n.pitch),t=n.startTime+n.duration*.65;
      const fundamental=power(t,hz);
      const upper=[2,3,4,5,6].map(i=>power(t,hz*i));
      if(fundamental>.0002 && upper.filter(x=>x>fundamental*.11).length>=3 &&
        Math.max(...upper)>fundamental*.42 && fundamental>power(n.startTime+.04,hz)*.48)reed+=n.duration;
    }
    return {total,reed};
  });
  let until=-1;
  const marked=new Set<string>();
  for(let i=0;i+3<bars.length;i++){
    const group=evidence.slice(i,i+4);
    const total=group.reduce((s,v)=>s+v.total,0), reed=group.reduce((s,v)=>s+v.reed,0);
    if(total<1.6||reed<total*.52||group.filter(v=>v.reed>.14).length<3)continue;
    if(i>until){
      // Trace a confirmed solo back through quieter phrases to its first attack.
      let first=i+group.findIndex(v=>v.reed>.14);
      for(let j=first-1;j>=0 && j>until && first-j<=3;j--){
        const v=evidence[j];
        if(v.reed>=.1 && v.reed>=v.total*.16)first=j;
      }
      marked.add(bars[first].id);
    }
    until=i+6;
  }
  return {...song,leadNotes:lead,notes:voices.sort((a,b)=>a.startTime-b.startTime),
    sections:song.sections.map(s=>({...s,measures:s.measures.map(m=>marked.has(m.id)?{...m,solo:'SAX SOLO'}:m)}))};
}
