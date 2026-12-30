import type {Note} from '../types';
import {probe} from './arrangement';
import {midiToNoteName} from './musicTheory';

// Verify candidate key attacks against the waveform before adding a lower
// octave. An upper key alone cannot generate odd partials of the lower key.
export function focusPiano(audio:AudioBuffer,notes:Note[]){
  const amplitude=probe(audio);
  const keys=Array.from({length:128},()=>[] as Note[]);
  for(const n of notes)keys[n.pitch].push(n);
  const result:Note[]=[];
  for(const n of notes){
    const t=n.startTime, f=n.frequency;
    const peak=(hz:number)=>Math.max(amplitude(t+.02,hz),amplitude(t+.055,hz));
    const upper=peak(f);
    // Exclude weak, slowly swelling reed tones with no percussive onset.
    if(n.duration>.26 && n.confidence<.58 && upper<amplitude(t+.18,f)*.55 &&
       [2,3,4].every(i=>amplitude(t+.18,i*f)>upper*.35))continue;
    result.push(n);
    const pitch=n.pitch-12;
    if(pitch<45||n.confidence<.6||n.duration<.075||upper<.0002)continue;
    if(keys[pitch].some(m=>m.startTime<t+.095 && m.endTime>t-.055))continue;
    const low=f/2;
    const fundamental=peak(low);
    if(fundamental<Math.max(upper*.16,2.5*amplitude(t-.07,low),
        1.35*peak(low*.94),1.35*peak(low*1.06)))continue;
    if(![3,5].every(i=>{
      const attack=peak(low*i);
      return attack>Math.max(fundamental*.07,2.1*amplitude(t-.07,low*i)) &&
        amplitude(t+.135,low*i)<attack*.78;
    }))continue;
    const next=keys[pitch].find(m=>m.startTime>t);
    const endTime=Math.min(n.endTime,next?.startTime??Infinity,t+.55);
    result.push({...n,id:'oct-'+n.id,pitch,name:midiToNoteName(pitch),frequency:low,
      velocity:n.velocity*.84,endTime,duration:endTime-t});
  }
  return result.sort((a,b)=>a.startTime-b.startTime||a.pitch-b.pitch);
}
