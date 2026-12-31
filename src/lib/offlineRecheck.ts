import type {Note} from '../types';
import {Spectrum, mixSampleRate as sr} from './offlineMixDsp';
import {midiToFreq, midiToNoteName} from './musicTheory';

// Compare independent harmonics, using longer windows for the left hand.
// Each analysis runs inside the existing offline worker.
function analyzer(samples:Float32Array, width:number, size:number){
  const fft=new Spectrum(size);
  const window=Float64Array.from({length:width},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(width-1)));
  return (time:number)=>{
    fft.re.fill(0);
    fft.im.fill(0);
    const offset=Math.round(time*sr)-width/2;
    for(let i=0;i<width;i++)fft.re[i]=(samples[offset+i]??0)*window[i];
    fft.transform();
    const magnitude=new Float64Array(size/2+1);
    let peak=0;
    for(let j=0;j<magnitude.length;j++){
      magnitude[j]=Math.sqrt(fft.re[j]**2+fft.im[j]**2);
      peak=Math.max(peak,magnitude[j]);
    }
    return {peak,at:(key:number,harmonic:number)=>magnitude[Math.round(midiToFreq(key)*harmonic*size/sr)]};
  };
}

function median(values:number[]){
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}

type Insert=(pitch:number,start:number,end:number)=>void;

function checkTreble(notes:Note[], samples:Float32Array, insert:Insert){
  const line=notes.filter(n=>n.pitch>=60 && n.pitch<=88);
  const bass=notes.filter(n=>n.pitch<60);
  if(line.length<12 || bass.length<3)return;
  const spectrum=analyzer(samples,1600,4096);
  for(let origin=0;origin<line[line.length-1].startTime;origin+=3){
    const inWindow=(n:Note)=>n.startTime>=origin-1 && n.startTime<origin+4;
    const times=line.filter(inWindow).map(n=>n.startTime);
    if(times.length<14 || bass.filter(inWindow).length<2)continue;
    const gaps=times.slice(1).map((t,i)=>t-times[i]);
    if(gaps.filter(d=>d<.045).length>.24*gaps.length)continue;
    let best=0,step=0,first=0;
    for(let k=144;k<312;k++){
      const interval=k/2000;
      let x=0,y=0;
      for(const t of times){
        const phase=2*Math.PI*(t-times[0])/interval;
        x+=Math.cos(phase);
        y+=Math.sin(phase);
      }
      const score=Math.hypot(x,y)/times.length;
      if(score>best){
        best=score;
        step=interval;
        first=times[0]+Math.atan2(y,x)*step/(2*Math.PI);
      }
    }
    if(best<.4 || median(gaps)>1.6*step)continue;
    let i=0;
    for(let t=first;t<Math.min(origin+3,times[times.length-1]);t+=step){
      if(t<origin)continue;
      while(i<line.length && line[i].startTime<t)i++;
      if(!i || i===line.length)continue;
      const a=line[i-1],b=line[i];
      if(Math.min(t-a.startTime,b.startTime-t)<.54*step || b.startTime-a.startTime>4.5*step)continue;
      const nearby=line.slice(Math.max(0,i-4),i+4).map(n=>n.pitch);
      const center=Math.floor(median(nearby));
      const prior=spectrum(t-.22*step),left=spectrum(t+.33*step),right=spectrum(t+.51*step);
      let high=0,other=0,winner=0,peak=0,fundamental=0;
      for(let p=Math.max(60,center-7);p<=Math.min(88,center+7);p++){
        let score=0,root=0;
        for(let h=1;h<=5;h++){
          const level=(left.at(p,h)+right.at(p,h))/2;
          peak=Math.max(peak,level);
          if(h===1)root=level;
          score+=Math.max(0,level-.5*prior.at(p,h))**.72;
        }
        if(score>high){
          other=high;
          high=score;
          winner=p;
          fundamental=root;
        }else other=Math.max(other,score);
      }
      if(peak<=1e-6 || high<1.5*(other+1e-6) || fundamental<.22*peak ||
          fundamental<.08*Math.max(prior.peak,left.peak,right.peak))continue;
      if((winner===a.pitch || winner===b.pitch) && prior.at(winner,1)>.5*fundamental)continue;
      if(!nearby.includes(winner) && Math.abs(winner-center)>4)continue;
      insert(winner,t,Math.min(b.startTime,t+step*.89));
    }
  }
}

export function recheckParts(samples:Float32Array, notes:Note[]){
  const byKey=Array.from({length:128},()=>[] as Note[]);
  for(const n of notes)byKey[n.pitch].push(n);
  const added:Note[]=[];
  const insert:Insert=(pitch,startTime,stop)=>{
    const endTime=Math.min(stop,samples.length/sr);
    if(endTime-startTime<.05 || byKey[pitch].some(n=>n.startTime<endTime+.012 && n.endTime>startTime-.025))return;
    const n={id:'recheck-'+added.length,pitch,startTime,endTime,duration:endTime-startTime,
      frequency:midiToFreq(pitch),name:midiToNoteName(pitch),confidence:.68,velocity:pitch>=60 ? .61 : .49};
    byKey[pitch].push(n);
    added.push(n);
  };
  checkTreble(notes,samples,insert);
  const spectrum=analyzer(samples,3200,8192);
  for(const n of notes){
    const pitch=n.pitch-12,t=n.startTime;
    if(pitch<33 || pitch>=45 || n.confidence<.72 || n.duration<.085)continue;
    if(!byKey[n.pitch].some(v=>v!==n && Math.abs(v.startTime-t)<2))continue;
    const [before,early,a,b,c]=[-.09,-.06,.04,.07,.10].map(dt=>spectrum(t+dt));
    const level=(h:number)=>Math.max(a.at(pitch,h),b.at(pitch,h),c.at(pitch,h));
    const upper=level(2);
    if(upper<1e-5 || upper<.22*Math.max(before.peak,early.peak,a.peak,b.peak,c.peak))continue;
    const rise=(h:number)=>(level(h)-.5*(before.at(pitch,h)+early.at(pitch,h)))/(upper+1e-5);
    if(rise(1)<.15 || rise(2)<.8 || rise(3)<.16 || rise(3)>1 || rise(5)>rise(2))continue;
    insert(pitch,t,Math.min(t+.36,n.endTime));
  }
  return [...notes,...added].sort((a,b)=>a.startTime-b.startTime || a.pitch-b.pitch);
}
