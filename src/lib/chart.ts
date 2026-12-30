import type {Measure, Section, SongAnalysis, Note} from '../types';
import type {ScoreMark} from './engrave';
import {getInstrument} from './musicTheory';

export interface OrderEntry { label: string; visits: Section[] }
export const CHART_METERS = ['recorded','2/4','3/4','4/4','5/4'] as const;
export type ChartMeter = typeof CHART_METERS[number];

export function leadNotes(song:SongAnalysis,instrumentId?:string):Note[]{
  const marked=song.notes.filter(n=>n.part==='melody');
  const middleRegister=song.notes.filter(n=>n.pitch>=59 && n.pitch<=84);
  const notes=song.leadNotes??(marked.length?marked:middleRegister.length?middleRegister:song.notes);
  const instrument=instrumentId?getInstrument(instrumentId):undefined;
  if(song.mode==='arrangement' && instrument)return song.notes;
  if(instrument?.clef==='bass' || instrument?.id.includes('bass') || instrument?.synthType==='sax')return notes;

  // Lift brief low pitches only when nearby melody on both sides agrees on a register.
  const ordered=[...notes].sort((a,b)=>a.startTime-b.startTime);
  const isAnchor=(note:Note)=>note.pitch>=60 && note.pitch<=84 && note.confidence>=.45;
  const following:(Note|undefined)[]=Array(ordered.length);
  let next:Note|undefined;
  for(let i=ordered.length-1;i>=0;i--){
    following[i]=next;
    if(isAnchor(ordered[i]))next=ordered[i];
  }
  let previous:Note|undefined;
  const fitted=ordered.map((note,i)=>{
    if(isAnchor(note))previous=note;
    const after=following[i];
    if(note.pitch>=54 || note.duration>.65 || !previous || !after)return note;
    const extreme=note.pitch<46;
    const window=extreme?1.45:.85;
    const tolerance=extreme?11:8;
    if(note.startTime-previous.endTime>window || after.startTime-note.endTime>window ||
      Math.abs(previous.pitch-after.pitch)>tolerance+1)return note;
    const center=(previous.pitch+after.pitch)/2;
    const octaves=Math.round((center-note.pitch)/12);
    const pitch=note.pitch+12*octaves;
    if(Math.max(Math.abs(pitch-previous.pitch),Math.abs(pitch-after.pitch))>tolerance)return note;
    return {...note,pitch,name:note.name.replace(/-?\d+$/,String(Math.floor(pitch/12)-1)),
      frequency:note.frequency*2**octaves};
  });

  // Close clipped releases on otherwise connected notes before both playback and engraving.
  const quarter=60/(song.bpm>0?song.bpm:120);
  const maxGap=Math.min(.07,quarter*.15);
  const line=fitted.map((note,i)=>{
    const next=fitted[i+1];
    if(!next || note.pitch===next.pitch)return note;
    const gap=next.startTime-note.endTime;
    const duration=next.startTime-note.startTime;
    if(gap<=.001 || gap>maxGap || note.duration<quarter*.18 ||
      note.duration<duration*.72)return note;
    return {...note,endTime:next.startTime,duration};
  });
  if(instrument?.clef!=='grand')return line;
  const used=new Set(line.map(n=>n.id));
  const bass:Note[]=[];
  for(const n of song.notes){
    if(used.has(n.id)||n.pitch<33||n.pitch>55||n.duration<.095||n.confidence<.45)continue;
    const prev=bass[bass.length-1];
    if(prev && n.startTime-prev.startTime<.18)continue;
    if(prev && prev.endTime>n.startTime){
      prev.endTime=n.startTime;
      prev.duration=prev.endTime-prev.startTime;
    }
    bass.push({...n,part:'accompaniment'});
  }
  return [...line,...bass].sort((a,b)=>a.startTime-b.startTime);
}

export function barRange(section:Section){
  const m=section.measures;
  return m.length?'Bars '+(m[0].index+1)+'–'+(m[m.length-1].index+1):'';
}

// A single two-bar echo is easier to read straight through. Keep both
// performances, including any differences, and keep manual markings intact.
function writtenSections(sections:Section[]) {
  const result:Section[]=[];
  for(let i=0;i<sections.length;i++){
    const a=sections[i], b=sections[i+1];
    if(a.repeatId && b?.repeatId===a.repeatId &&
        sections[i-1]?.repeatId!==a.repeatId && sections[i+2]?.repeatId!==a.repeatId &&
        [a,b].every(s=>!s.manualForm && s.measures.length===2 && !s.measures.some(m=>m.ending))){
      const measures=[...a.measures,...b.measures].map(m=>({...m,repeatStart:false,repeatEnd:false}));
      result.push({...a,repeatId:undefined,endTime:b.endTime,measures});
      i++;
    }else result.push(a);
  }
  return result;
}

export function chart(song:SongAnalysis,compact=true) {
  const groups=new Map<string, Section[]>();
  const order:OrderEntry[]=[];
  let previousKey:string|undefined;
  for(const section of writtenSections(song.sections)){
    const key=compact?(section.repeatId??section.id):section.id;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(section);
    const last=order[order.length-1];
    if(compact && last && previousKey===key)last.visits.push(section);
    else order.push({label:barRange(section), visits:[section]});
    previousKey=key;
  }
  return {groups:[...groups.values()],order};
}

export function foldedMeasures(visits:Section[]) {
  const first=visits[0].measures;
  if(visits.length<2 || !visits.some(visit=>visit.measures.some(bar=>bar.ending)))return first;
  const groupings=visits.map(visit=>measureParts(visit.measures));
  return groupings[0][0].concat(
    groupings.find(parts=>parts[1].length)?.[1]??[],
    groupings.find(parts=>parts[2].length)?.[2]??[],
  );
}

function measureParts(measures:Measure[]) {
  const parts:Measure[][]=[[],[],[]];
  for(const measure of measures)parts[measure.ending?.number??0].push(measure);
  return parts;
}

export function leadLayout(song:SongAnalysis,expanded=false) {
  const {groups,order}=chart(song,!expanded);
  const adjacent=new Map(order.map(entry=>[entry.visits[0].id,entry.visits.length]));
  const bars:Measure[]=[];
  const marks=new Map<string,ScoreMark>();
  const displayBySource=new Map<string,Measure>();
  const sourcesByDisplay=new Map<string,Map<string,Measure>>();
  for(const visits of groups){
    const source=foldedMeasures(visits);
    const count=!expanded && adjacent.get(visits[0].id)===visits.length?visits.length:1;
    const hasEndings=source.some(bar=>bar.ending);
    const displayed=source.map((bar,i)=>{
      const display={...bar,index:bars.length+i};
      marks.set(display.id,{
        label:'',visits:count,first:i===0,last:i===source.length-1,
        ending:expanded?undefined:bar.ending,
        repeatStart:!expanded && (hasEndings?!!bar.repeatStart:i===0 && count>1),
        repeatEnd:!expanded && (hasEndings?!!bar.repeatEnd:i===source.length-1 && count>1),
      });
      return display;
    });
    bars.push(...displayed);
    const displayParts=measureParts(displayed);
    for(const visit of visits){
      measureParts(visit.measures).forEach((part,number)=>part.forEach((bar,i)=>{
        const display=displayParts[number][i];
        if(!display)return;
        displayBySource.set(bar.id,display);
        const sources=sourcesByDisplay.get(display.id)??new Map<string,Measure>();
        sources.set(visit.id,bar);
        sourcesByDisplay.set(display.id,sources);
      }));
    }
  }
  return {bars,marks,order,displayBySource,sourcesByDisplay};
}

export function leadPlaybackNotes(song:SongAnalysis,expanded:boolean,instrumentId?:string):Note[] {
  const notes=leadNotes(song,instrumentId);
  // Folding a page must not replace the performance on later visits.
  if(song.mode==='exact'||song.mode==='arrangement')return notes;
  const {displayBySource}=leadLayout(song,expanded);
  if([...displayBySource].every(([id,bar])=>id===bar.id))return notes;

  // Use the same lead line as the folded score, placed on each visit's timeline.
  const byStart=[...notes].sort((a,b)=>a.startTime-b.startTime);
  const sourceNotes=new Map<string,Note[]>();
  const performance=song.sections.flatMap(section=>section.measures);
  let remaining=0;
  let active:Note[]=[];
  for(const bar of performance){
    active=active.filter(note=>note.endTime>bar.startTime);
    while(remaining<byStart.length && byStart[remaining].startTime<bar.endTime){
      const note=byStart[remaining++];
      if(note.endTime>bar.startTime)active.push(note);
    }
    sourceNotes.set(bar.id,[...active]);
  }

  const playback:Note[]=[];
  const sustained=new Map<string,Note>();
  for(const bar of performance){
    const source=displayBySource.get(bar.id)??bar;
    const scale=(bar.endTime-bar.startTime)/(source.endTime-source.startTime);
    for(const note of sourceNotes.get(source.id)??[]){
      const startTime=bar.startTime+(Math.max(source.startTime,note.startTime)-source.startTime)*scale;
      const endTime=bar.startTime+(Math.min(source.endTime,note.endTime)-source.startTime)*scale;
      if(endTime<=startTime)continue;
      const previous=sustained.get(note.id);
      if(previous && Math.abs(previous.endTime-startTime)<.001){
        previous.endTime=endTime;
        previous.duration=endTime-previous.startTime;
      }else{
        const event={...note,id:note.id+'/'+note.startTime+'/'+bar.id,startTime,endTime,duration:endTime-startTime};
        sustained.set(note.id,event);
        playback.push(event);
      }
    }
  }
  return playback;
}

export function rebarChart(song:SongAnalysis, meter:ChartMeter):SongAnalysis {
  if(meter==='recorded')return song;
  const original=song.sections.flatMap(section=>section.measures).sort((a,b)=>a.startTime-b.startTime);
  if(!original.length || original.every(bar=>bar.timeSignature.label===meter))return song;
  const numerator=Number(meter.split('/')[0]);
  const timeSignature={numerator,denominator:4,label:meter,grouping:[numerator]};
  const ticks:number[]=[];
  for(const bar of original){
    const beatTimes=bar.beatTimes && bar.beatTimes.length>1 ? bar.beatTimes :
      Array.from({length:bar.timeSignature.numerator+1},(_,i)=>
        bar.startTime+(bar.endTime-bar.startTime)*i/bar.timeSignature.numerator);
    for(const t of beatTimes){
      if(ticks.length===0 || t>ticks[ticks.length-1]+1e-6)ticks.push(t);
    }
  }
  if(ticks.length<2)return song;

  const sourceChords=[...new Map([
    ...song.chords,...original.flatMap(bar=>bar.chords),
  ].map(chord=>[chord.id,chord])).values()].sort((a,b)=>a.startTime-b.startTime);
  const sourceNotes=[...song.notes].sort((a,b)=>a.startTime-b.startTime);
  const measures:Measure[]=[];
  let priorBar=0, chordIndex=0, noteIndex=0;
  for(let offset=0;offset<ticks.length-1;offset+=numerator){
    const beatTimes=ticks.slice(offset,offset+numerator+1);
    const startTime=beatTimes[0], endTime=beatTimes[beatTimes.length-1];
    while(priorBar+1<original.length && original[priorBar+1].startTime<=startTime+1e-6)priorBar++;
    while(chordIndex<sourceChords.length && sourceChords[chordIndex].endTime<=startTime+1e-6)chordIndex++;
    const chords:Measure['chords']=[];
    for(let i=chordIndex;i<sourceChords.length && sourceChords[i].startTime<endTime-1e-6;i++) {
      if(sourceChords[i].endTime>startTime+1e-6)chords.push(sourceChords[i]);
    }
    while(noteIndex<sourceNotes.length && sourceNotes[noteIndex].startTime<startTime-1e-6)noteIndex++;
    const notes:Note[]=[];
    while(noteIndex<sourceNotes.length && sourceNotes[noteIndex].startTime<endTime-1e-6)notes.push(sourceNotes[noteIndex++]);
    const beats=beatTimes.slice(0,-1).map((t,i)=> {
      const at=(t+beatTimes[i+1])/2;
      return chords.find(chord=>chord.startTime<=at && chord.endTime>at)?.symbol??'N.C.';
    });
    const {key,scale,bpm}=original[priorBar];
    measures.push({
      id:'chart-m-'+measures.length,index:measures.length,startTime,endTime,beatTimes,beats,
      partial:beatTimes.length!==numerator+1,timeSignature,grouping:timeSignature.grouping,
      notes,chords,key,scale,bpm,
    });
  }
  const sections:Section[]=[];
  for(let offset=0;offset<measures.length;offset+=16){
    const group=measures.slice(offset,offset+16);
    const n=sections.length;
    const letter=String.fromCharCode(65+n%26);
    sections.push({
      id:'chart-s-'+n,label:n<26?letter:letter+(Math.floor(n/26)+1),confidence:0,
      startTime:group[0].startTime,endTime:group[group.length-1].endTime,timeSignature,measures:group,
    });
  }
  return {...song,timeSignature,sections};
}
export function timing(bar:Measure){
  return [
    bar.timeSignature.label,
    bar.grouping.length>1 ? bar.grouping.join('+') : '',
    bar.key ? [bar.key,bar.scale].filter(Boolean).join(' ') : '',
    bar.bpm ? bar.bpm+' BPM' : '',
  ].filter(Boolean).join(' · ');
}

export function changePoints(bars:Measure[]){
  const changes:Measure[]=[];
  for(const bar of bars){
    const previous=changes[changes.length-1];
    if(!previous || bar.timeSignature.label!==previous.timeSignature.label ||
      bar.grouping.join(',')!==previous.grouping.join(',') ||
      bar.key!==previous.key || bar.scale!==previous.scale ||
      (bar.bpm && previous.bpm && Math.abs(bar.bpm-previous.bpm)>=Math.max(5,previous.bpm*.05))){
      changes.push(bar);
    }
  }
  return changes;
}
export function symbols(bar:Measure){
  return bar.chords.map(c=>c.symbol).join('  ')||'N.C.';
}
export function fmt(sec:number){
  return Math.floor(sec/60)+':'+String(Math.floor(sec%60)).padStart(2,'0');
}
