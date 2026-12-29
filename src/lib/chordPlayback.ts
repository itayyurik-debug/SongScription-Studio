import type {Chord,Note} from '../types';
import {CHORD_INTERVALS,midiToFreq,midiToNoteName} from './musicTheory';
import type {SampleEvent} from './instrumentVoices';

function pc(name:string) {
  const match=/^([A-G])([#b♯♭]?)$/.exec(name);
  if(!match)return -1;
  const base='C D EF G A B'.indexOf(match[1]);
  return (base+(match[2]?('#♯'.includes(match[2])?1:-1):0)+12)%12;
}

export function chordKeys(chord:Chord) {
  const root=pc(chord.root);
  const intervals=CHORD_INTERVALS[chord.quality||'maj'];
  if(root<0 || !Array.isArray(intervals) || chord.symbol==='N.C.')return [];
  const bass=pc(chord.symbol.split('/')[1]||chord.root);
  const keys=intervals.map(i=>55+(root+i+5)%12);
  if(bass>=0)keys.unshift(43+(bass+5)%12);
  return [...new Set(keys)];
}

export function progressionNotes(chords:Chord[]):Note[]{
  return chords.flatMap(c=>chordKeys(c).map(pitch=>({
    id:c.id+'-'+pitch,pitch,name:midiToNoteName(pitch),frequency:midiToFreq(pitch),
    startTime:c.startTime,endTime:c.endTime,duration:c.endTime-c.startTime,
    velocity:.45,confidence:c.confidence,
  })));
}

// Channel 3 is dedicated to the optional piano guide, independent of score notes.
export function chordEvents(chords:Chord[],offset:number,start:number,rate:number,shift:number) {
  const events:SampleEvent[]=[];
  for(let i=0;i<chords.length;i++){
    const c=chords[i];
    const end=Math.min(c.endTime,chords[i+1]?.startTime??Infinity);
    if(end<=Math.max(offset,c.startTime))continue;
    const at=start+Math.max(0,c.startTime-offset)/rate;
    const off=start+(end-offset)/rate;
    for(const pitch of chordKeys(c)){
      const key=pitch+shift;
      events.push({time:at,channel:3,key,velocity:pitch<55?46:54},
        {time:off,channel:3,key,velocity:0});
    }
  }
  return events;
}
