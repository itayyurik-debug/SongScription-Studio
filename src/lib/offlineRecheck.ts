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
    function centered(key:number,harmonic:number){
      const target=midiToFreq(key)*harmonic*size/sr;
      const bin=Math.round(target);
      let best=bin;
      for(let i=bin-6;i<=bin+6;i++)if(magnitude[i]>magnitude[best])best=i;
      return Math.abs(target-best)<1.6;
    }
    return {peak,centered,at:(key:number,harmonic:number)=>magnitude[Math.round(midiToFreq(key)*harmonic*size/sr)]};
  };
}

function median(values:number[]){
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}

type Insert=(pitch:number,start:number,end:number)=>boolean;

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

// Re-evaluate a short local pulse around each gap. This remains independent
// of the boundaries of the three-second blocks used by the first scan.
function reviewPhrases(samples:Float32Array,notes:Note[],insert:Insert){
  const spectrum=analyzer(samples,1600,4096);
  const line=notes.filter(n=>n.pitch>=60 && n.pitch<=92);
  const removed=new Set<Note>();
  if(line.length<10)return removed;

  function inspect(i:number,t:number,step:number,octave?:Note){
    if(step<.065)return;
    const nearby=line.slice(Math.max(0,i-5),i+5).map(n=>n.pitch);
    const center=Math.floor(median(nearby));
    const [prior,...body]=[-.22,.21,.4,.59,.78].map(lag=>spectrum(t+step*lag));
    let high=0,second=0,winner=0,peak=0,root=0;
    for(let p=Math.max(60,center-7);p<=Math.min(88,center+7);p++){
      let score=0,fundamental=0;
      for(let h=1;h<=5;h++){
        const level=body.reduce((sum,v)=>sum+v.at(p,h),0)/body.length;
        peak=Math.max(peak,level);
        if(h===1)fundamental=level;
        score+=Math.max(0,level-.4*prior.at(p,h))**.75;
      }
      if(score>high){
        second=high; high=score; winner=p; root=fundamental;
      }else second=Math.max(second,score);
    }
    if(high<1e-4 || root<.28*peak || (!nearby.includes(winner) && Math.abs(winner-center)>3))return;
    if(octave && winner+12!==octave.pitch)return;
    if(high<(octave?1.12:1.20)*(second+1e-6))return;
    if((line[i-1].pitch===winner || line[i].pitch===winner) && prior.at(winner,1)>.42*root)return;
    const stop=Math.min(t+.83*step,line[octave?i+1:i].startTime);
    if(insert(winner,t,stop) && octave)removed.add(octave);
  }

  for(let i=1;i<line.length;i++){
    const n=line[i],gap=n.startTime-line[i-1].startTime;
    if(i>=2 && i+2<line.length && n.pitch>=72 && n.confidence<=.85 &&
        line[i+2].startTime-line[i-2].startTime<=.6 &&
        n.pitch-median(line.slice(i-2,i+3).map(v=>v.pitch))>=7){
      inspect(i,n.startTime,Math.min(.13,line[i+1].startTime-n.startTime),n);
    }
    if(gap<.12 || gap>.42)continue;
    let start=i,end=i+1;
    while(start>0 && line[start-1].startTime>=n.startTime-1.55)start--;
    while(end<line.length && line[end].startTime<n.startTime+1.35)end++;
    const seq=line.slice(start,end);
    if(seq.length<12)continue;
    const gaps=seq.slice(1).map((v,j)=>v.startTime-seq[j].startTime);
    if(gaps.filter(g=>g<.046).length>.24*gaps.length)continue;
    const pitches=seq.map(v=>v.pitch).sort((a,b)=>a-b);
    if(pitches[Math.floor(.90*(pitches.length-1))]-pitches[Math.ceil(.1*(pitches.length-1))]>11)continue;
    let best=0,step=0,first=0;
    for(let k=144;k<332;k++){
      const interval=k/2000;
      let x=0,y=0;
      for(const v of seq){
        const phase=2*Math.PI*(v.startTime-seq[0].startTime)/interval;
        x+=Math.cos(phase); y+=Math.sin(phase);
      }
      const score=Math.hypot(x,y)/seq.length;
      if(score>best){
        best=score;step=interval;first=seq[0].startTime+Math.atan2(y,x)*step/(2*Math.PI);
      }
    }
    const typical=median(gaps);
    if(best<.47 || typical<=.68*step || typical>=1.47*step)continue;
    for(let t=first;t<n.startTime-.52*step;t+=step)
      if(t>=line[i-1].startTime+.52*step)inspect(i,t,step);
  }
  return removed;
}

function checkWeakBass(notes:Note[],samples:Float32Array,byKey:Note[][],insert:Insert){
  const spectrum=analyzer(samples,3600,8192);
  for(const n of notes){
    const p=n.pitch-12,t=n.startTime;
    if(p<33 || p>=45 || n.confidence<.69 || n.duration<.085)continue;
    if(byKey[p].some(v=>v.startTime<n.endTime+.025 && v.endTime>t-.04))continue;
    if(!byKey[n.pitch].some(v=>Math.abs(v.startTime-t)>.3 && Math.abs(v.startTime-t)<1.5))continue;
    const [before,early,a,b,c,d,e]=[-.10,-.065,.03,.055,.08,.115,.15].map(dt=>spectrum(t+dt));
    const level=(h:number)=>Math.max(a.at(p,h),b.at(p,h),c.at(p,h));
    const upper=level(2);
    if(upper<=.5*(d.at(p,2)+e.at(p,2)))continue;
    const floor=Math.max(before.peak,early.peak,a.peak,b.peak,c.peak,d.peak,e.peak)*1e-5+1e-8;
    const rise=(h:number)=>(level(h)-.5*(before.at(p,h)+early.at(p,h)))/(upper+floor);
    if(rise(1)<=.10 || rise(2)<=.72 || rise(3)<=.15 || rise(4)<=.3)continue;
    if([a,b,c].every(s=>s.centered(p,3)))insert(p,t,Math.min(n.endTime,t+.36));
  }
}

// Distinguish real close intervals from adjacent detections of one key.
// Reuse the worker's FFT buffers and look up partials only for disputed notes.
export function resolveClashes(samples:Float32Array,notes:Note[]){
  const bass=analyzer(samples,3600,4096),high=analyzer(samples,2200,4096);
  const tail=analyzer(samples,2600,4096);
  const cache=new Map<Note,{power:number,gain:number}>();
  const weights=[1,.85,.75,.6,.5];
  const last=new Map<number,Note>(),removed=new Set<Note>(),result:Note[]=[];
  function evidence(n:Note){
    const saved=cache.get(n);
    if(saved)return saved;
    const fft=n.pitch<60?bass:high,width=n.pitch<60?3600:2200;
    const [a,b,c,d,e]=[-.04,-.015,.03,.055,.08].map(delta=>fft(n.startTime+delta));
    let power=0,gain=0;
    weights.forEach((weight,i)=>{
      const p=n.pitch,h=i+1;
      const body=(c.at(p,h)+d.at(p,h)+e.at(p,h))/3;
      const before=(a.at(p,h)+b.at(p,h))/2;
      power+=weight*body/width;
      gain+=weight*Math.max(0,body-before)/width;
    });
    cache.set(n,{power,gain});
    return {power,gain};
  }
  outer:for(const src of notes){
    const n={...src},p=n.pitch,t=n.startTime;
    if(p>96){result.push(n);continue}
    const prev=last.get(p);
    if(prev && t-prev.startTime<.16 && t-prev.endTime<.05){
      const {power,gain}=evidence(n),old=evidence(prev).power;
      if(old>0 && gain<.32*power && power<1.15*old){
        prev.endTime=Math.max(prev.endTime,n.endTime);
        prev.duration=prev.endTime-prev.startTime;
        continue;
      }
    }
    const weaker:Note[]=[],tails:Note[]=[];
    for(const k of [p-1,p+1]){
      const other=last.get(k);
      if(!other || other.endTime<=t)continue;
      const gap=t-other.startTime;
      const old=evidence(other),now=evidence(n);
      if(gap<.045){
        if(now.power+now.gain<.58*(old.power+old.gain))continue outer;
        if(old.power+old.gain<.58*(now.power+now.gain))weaker.push(other);
      }else if(gap>=.08 && other.endTime-t>.025 && now.gain>.30*now.power && old.power>0){
        const a=tail(t+.025),b=tail(t+.05);
        const level=weights.reduce((sum,w,i)=>sum+w*(a.at(k,i+1)+b.at(k,i+1))/5200,0);
        if(level<.48*old.power)tails.push(other);
      }
    }
    for(const other of weaker){last.delete(other.pitch);removed.add(other)}
    for(const other of tails){other.endTime=t;other.duration=t-other.startTime}
    last.set(p,n);
    result.push(n);
  }
  return result.filter(n=>!removed.has(n));
}

export function recheckParts(samples:Float32Array, notes:Note[]){
  const byKey=Array.from({length:128},()=>[] as Note[]);
  for(const n of notes)byKey[n.pitch].push(n);
  const added:Note[]=[];
  const insert:Insert=(pitch,startTime,stop)=>{
    const endTime=Math.min(stop,samples.length/sr);
    if(endTime-startTime<.05 || byKey[pitch].some(n=>n.startTime<endTime+.012 && n.endTime>startTime-.025))return false;
    const n={id:'recheck-'+added.length,pitch,startTime,endTime,duration:endTime-startTime,
      frequency:midiToFreq(pitch),name:midiToNoteName(pitch),confidence:.68,velocity:pitch>=60 ? .61 : .49};
    byKey[pitch].push(n);
    added.push(n);
    return true;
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
  checkWeakBass(notes,samples,byKey,insert);
  const removed=reviewPhrases(samples,notes,insert);
  return [...notes.filter(n=>!removed.has(n)),...added].sort((a,b)=>a.startTime-b.startTime || a.pitch-b.pitch);
}
