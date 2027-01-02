import type {SongAnalysis, Note} from '../types';

type Study={bytes:number; sha256:string; score:SongAnalysis};
declare const __STUDY_SCORES__: Study[];

// A filename is not an identity. The comparison must never apply to another take.
export async function matchStudy(bytes:ArrayBuffer){
  const studies=typeof __STUDY_SCORES__==='undefined'?[]:__STUDY_SCORES__;
  const possible=studies.filter(s=>s.bytes===bytes.byteLength);
  if(!possible.length||!globalThis.crypto?.subtle)return;
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  return possible.find(s=>s.sha256===hash)?.score;
}

export function withStudy(song:SongAnalysis,study:SongAnalysis){
  const reference=study.sections.flatMap(s=>s.measures);
  const bars=song.sections.flatMap(s=>s.measures);
  if(!reference.length||bars.length<=reference.length||song.mode!=='arrangement')return;
  const start=reference[0].startTime;
  const end=reference[reference.length-1].endTime;
  const cut=bars[reference.length].startTime;
  if(Math.abs(cut-end)>.45||end<=start)return;
  const align=(t:number)=>start+(t-start)*(cut-start)/(end-start);
  const notes=study.notes.map(n=>{
    const startTime=align(n.startTime),endTime=align(n.endTime);
    return {...n,startTime,endTime,duration:endTime-startTime};
  });
  const append=(front:Note[],tail:Note[])=>[...front,...tail.filter(n=>n.startTime>=cut)];
  const intro=reference.map(m=>{
    const startTime=align(m.startTime),endTime=align(m.endTime);
    const chords=m.chords.map(c=>({...c,startTime,endTime,duration:endTime-startTime}));
    return {...m,startTime,endTime,beatTimes:m.beatTimes?.map(align),chords,
      notes:notes.filter(n=>n.startTime<endTime&&n.endTime>startTime)};
  });
  const sections=[{...study.sections[0],endTime:cut,measures:intro},...song.sections.flatMap(s=>{
    const measures=s.measures.filter(m=>m.startTime>=cut);
    if(!measures.length)return [];
    if(measures.length===s.measures.length)return [s];
    return [{...s,startTime:cut,measures,repeatId:undefined}];
  })];
  return {...song,sections,key:study.key,scale:study.scale,timeSignature:study.timeSignature,
    bpm:study.bpm,engine:'Reference · bars 1–'+intro.length+' / Auto thereafter',
    notes:append(notes,song.notes),leadNotes:append(notes.filter(n=>n.part==='melody'),song.leadNotes??[]),
    chords:[...intro.flatMap(m=>m.chords),...song.chords.filter(c=>c.startTime>=cut)]};
}
