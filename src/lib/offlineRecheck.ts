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
    function centered(key:number,harmonic:number,relative=0,binMargin=0){
      const target=midiToFreq(key)*harmonic*size/sr;
      const bin=Math.round(target);
      let best=bin;
      for(let i=bin-6;i<=bin+6;i++)if(magnitude[i]>magnitude[best])best=i;
      return Math.abs(target-best)<(relative?relative*target:1.6)+binMargin;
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

// A chord partner must recur locally and have its own new spectral peak.
function restorePairs(samples:Float32Array,notes:Note[],insert:Insert){
  const line=notes.filter(n=>n.pitch>=55 && n.pitch<=90);
  if(line.length<6)return;
  const spectrum=analyzer(samples,1600,4096);
  const pairs=new Map<number,Map<number,number[]>>();
  function observe(a:number,b:number,t:number){
    const partners=pairs.get(a)??new Map<number,number[]>();
    const times=partners.get(b)??[];
    times.push(t);
    partners.set(b,times);
    pairs.set(a,partners);
  }
  for(const [i,n] of line.entries()){
    for(let j=i+1;j<Math.min(i+9,line.length);j++){
      const m=line[j];
      if(m.startTime-n.startTime>.035)break;
      const distance=Math.abs(m.pitch-n.pitch);
      if(distance<2 || distance>10)continue;
      observe(n.pitch,m.pitch,n.startTime);
      observe(m.pitch,n.pitch,n.startTime);
    }
  }
  for(const [i,n] of line.entries()){
    const t=n.startTime,partners=pairs.get(n.pitch);
    if(!partners)continue;
    for(const [k,hits] of partners){
      const local=hits.filter(s=>Math.abs(s-t)<4);
      if(local.length<2 || !local.some(s=>Math.abs(s-t)<=1.6))continue;
      if(line.slice(Math.max(0,i-10),i+10).some(m=>Math.abs(m.pitch-k)<=1 &&
          m.startTime<t+.085 && m.endTime>t-.03))continue;
      const [a,b,c,d,e]=[-.065,-.035,.02,.04,.065].map(dt=>spectrum(t+dt));
      const power=(key:number,h=1)=>(c.at(key,h)+d.at(key,h)+e.at(key,h))/3;
      let strongest=0;
      for(const key of [n.pitch,k-1,k,k+1])
        for(let h=1;h<=5;h++)strongest=Math.max(strongest,power(key,h));
      const peak=power(k);
      if(peak<.2*strongest+1e-5 || peak<1.6*Math.max(power(k-1),power(k+1)))continue;
      if(peak<1.55*(a.at(k,1)+b.at(k,1))/2 || power(k,2)<.08*peak)continue;
      insert(k,t,Math.min(t+.16,n.endTime));
    }
  }
}

// Recheck bass candidates that coincide with a treble attack. Never add
// a lone octave from the coarse pass without a moving line in the audio.
function restoreBass(samples:Float32Array,notes:Note[],raw:Note[],insert:Insert){
  const spectrum=analyzer(samples,4000,8192);
  const high=notes.filter(n=>n.pitch>=60 && n.pitch<=88);
  const last=new Map<number,number>();
  const candidates:{t:number,p:number,end:number}[]=[];
  const offsets=[-.09,-.055,.04,.07,.1,.135,.17,.21,.25,.29,.34,.39,.44];
  let cursor=0;
  for(const n of [...raw].sort((a,b)=>a.startTime-b.startTime)){
    const t=n.startTime;
    while(cursor<high.length && high[cursor].startTime<t-.055)cursor++;
    if(n.confidence<.55 || cursor===high.length || high[cursor].startTime>=t+.055)continue;
    for(const p of [n.pitch,n.pitch+12]){
      if(p<36 || p>48 || t-(last.get(p)??-1)<.12)continue;
      last.set(p,t);
      const body=offsets.slice(2,5).map(dt=>spectrum(t+dt));
      if(!body.every(f=>f.centered(p,1,.026)))continue;
      const power=(h:number)=>body.reduce((s,f)=>s+f.at(p,h),0)/3;
      const root=power(1);
      if(root<.4*(body.reduce((s,f)=>s+f.peak,0)/3+1e-5))continue;
      const a=spectrum(t+offsets[0]),b=spectrum(t+offsets[1]);
      const rise=(h:number)=>(power(h)-.5*(a.at(p,h)+b.at(p,h)))/(root+1e-5);
      if(rise(1)<.45 || rise(2)<.085 || (rise(3)<.06 && rise(4)<.15))continue;
      let prev=spectrum(t+offsets[5]).at(p,1);
      if(prev<.54*root)continue;
      let stop=6;
      for(;stop<offsets.length;stop++){
        const current=spectrum(t+offsets[stop]).at(p,1);
        if(current<=.4*root || current>=prev*1.55)break;
        prev=current;
      }
      candidates.push({t,p,end:t+offsets[stop-1]+.018});
    }
  }
  cursor=0;
  for(const [i,{t,p,end}] of candidates.entries()){
    const local=candidates.slice(Math.max(0,i-16),i+17).filter(c=>Math.abs(c.t-t)<2.8);
    if(new Set(local.map(c=>c.p)).size<3 || local.filter(c=>c.p===p).length<2)continue;
    if(!local.some(c=>Math.abs(c.t-t)<1.1 && c.p!==p))continue;
    while(cursor<notes.length && notes[cursor].startTime<t-.1)cursor++;
    let taken=false;
    for(let j=cursor;j<notes.length && notes[j].startTime<t+.1;j++)
      if(Math.abs(notes[j].pitch-p)<=1){taken=true;break}
    if(!taken)insert(p,t,Math.min(end,candidates[i+1]?.t??Infinity));
  }
}

type OctaveHit = {note:Note; doubled:boolean; line:boolean};

// A single octave is never enough evidence to shift a voice. Look for
// repeated images of the same key with no independent high attack.
export function reviewOctaves(samples:Float32Array, notes:Note[]){
  const spectrum=analyzer(samples,1800,4096);
  const hits=new Map<number,OctaveHit[]>();
  for(const [i,n] of notes.entries()){
    const t=n.startTime,p=n.pitch;
    if(p<58 || p>92 || n.duration>.32)continue;
    let left=i,right=i+1;
    while(left>0 && notes[left-1].startTime>=t-.065)left--;
    while(right<notes.length && notes[right].startTime<t+.065)right++;
    const doubled=notes.slice(left,right).some(m=>m.pitch===p-12);
    if(!doubled && p<72)continue;
    const [a,b,c,d,e]=[-.055,-.03,.02,.05,.08].map(lag=>spectrum(t+lag));
    const level=(key:number,h:number)=>(c.at(key,h)+d.at(key,h)+e.at(key,h))/3;
    let strongest=0;
    for(const key of [p-12,p])for(let h=1;h<=5;h++)strongest=Math.max(strongest,level(key,h));
    const rise=(key:number,h:number)=>(level(key,h)-(a.at(key,h)+b.at(key,h))/2)/(strongest+1e-6);
    if(rise(p-12,1)<.27 || rise(p,1)<.48 || rise(p,4)>.055)continue;
    const overtone=doubled && rise(p,2)<.19 && rise(p-12,3)>.07;
    if(!overtone && !(p>=72 && rise(p,3)<.035 && rise(p-12,1)>.30))continue;
    const key=2*p+Number(overtone);
    const group=hits.get(key)??[];
    group.push({note:n,doubled,line:!overtone});
    hits.set(key,group);
  }
  const result=notes.slice(),removed=new Set<Note>();
  for(const group of hits.values()){
    if(group.length<3)continue;
    for(const {note:n,doubled,line} of group){
      const p=n.pitch,t=n.startTime;
      if(group.filter(v=>Math.abs(v.note.startTime-t)<2.5).length<3)continue;
      const near=result.filter(m=>Math.abs(m.startTime-t)<1.5);
      if(line){
        const keys=near.map(m=>m.pitch).filter(k=>k>=p-18 && k<=p+5);
        if(keys.length<13 || keys.filter(k=>k===p-12).length<2 || median(keys)>p-(doubled?5:6) ||
           keys.filter(k=>k>p-3).length>.23*keys.length)continue;
        if(!doubled){
          if(near.some(m=>m.pitch===p-12 && m.startTime<n.endTime && m.endTime>t))continue;
          result[result.indexOf(n)]={...n,pitch:p-12,frequency:midiToFreq(p-12),name:midiToNoteName(p-12)};
          continue;
        }
      }else if(!near.some(m=>m.pitch===p-24))continue;
      removed.add(n);
    }
  }
  return result.filter(n=>!removed.has(n)).sort((a,b)=>a.startTime-b.startTime || a.pitch-b.pitch);
}

function checkRenewedBass(samples:Float32Array, notes:Note[],raw:Note[],insert:Insert){
  const spectrum=analyzer(samples,3200,8192);
  const keys=Array.from({length:128},()=>[] as number[]);
  const pairs:Note[]=[];
  for(const n of notes)keys[n.pitch].push(n.startTime);
  for(const n of notes)if(n.pitch>=45 && n.pitch<=56 &&
      keys[n.pitch-12].some(s=>Math.abs(s-n.startTime)<.05))pairs.push(n);
  for(const n of raw){
    const p=n.pitch,t=n.startTime;
    if(p<45 || p>56 || n.confidence<.8 || n.duration<.08)continue;
    const recent=keys[p].filter(s=>Math.abs(s-t)<2.7);
    if(!recent.some(s=>Math.abs(s-t)>.3) || recent.some(s=>t-s>.06 && t-s<.29))continue;
    if(keys[p-12].some(s=>Math.abs(t-s)<.145))continue;
    const present=recent.some(s=>Math.abs(t-s)<.06);
    const same=pairs.filter(m=>Math.abs(m.startTime-t)<2.5);
    const run=same.filter(m=>Math.abs(m.pitch-p)<=3).length>=2 ||
      same.some(m=>m.pitch===p && Math.abs(t-m.startTime)<.75);
    if(present && !run)continue;
    const frames=[-.085,-.05,-.025,.01,.035,.06,.085].map(dt=>spectrum(t+dt));
    if(!frames.slice(4).every(f=>f.centered(p,1,.028,.5)))continue;
    const peak=(h:number)=>Math.max(...frames.slice(3).map(f=>f.at(p-12,h)));
    const rise=(h:number)=>(peak(h)-Math.min(...frames.slice(0,3).map(f=>f.at(p-12,h))))/(peak(2)+1e-5);
    if(peak(2)<.45*Math.max(...frames.map(f=>f.peak)) || rise(2)<.7)continue;
    if(!present && rise(4)>.1 && (rise(3)>.12 || rise(6)>.1 || run))insert(p,t,n.endTime);
    if(run && rise(4)>=.2 && ((rise(1)>.1 && rise(3)>.16) ||
       (rise(1)>.35 && rise(4)>.22 && same.some(m=>m.pitch===p))))insert(p-12,t,n.endTime);
  }
}

function sustainOctaves(samples:Float32Array,notes:Note[]){
  const spectrum=analyzer(samples,2800,4096);
  const keys=Array.from({length:128},()=>[] as Note[]);
  for(const n of notes)keys[n.pitch].push(n);
  for(let p=33;p<45;p++){
    const upper=keys[p+12],lower=keys[p];
    let j=0;
    for(const [i,n] of lower.entries()){
      const t=n.startTime;
      while(j<upper.length && upper[j].startTime<t-.045)j++;
      const high=upper[j];
      if(!high || high.startTime>t+.045)continue;
      const stop=Math.min(samples.length/sr,t+.4,lower[i+1]?.startTime??Infinity,
        upper[j+1]?.startTime??Infinity);
      if(stop-Math.min(high.endTime,n.endTime)<.02)continue;
      const grid:number[]=[],body:number[][]=[];
      for(let u=t+.04;u<stop;u+=.015){
        grid.push(u);
        const frame=spectrum(u);
        body.push([1,2,3].map(h=>frame.at(p,h)));
      }
      if(grid.length<7)continue;
      const ref=[0,1,2].map(h=>Math.max(...body.slice(0,6).map(row=>row[h])));
      if(Math.min(...ref)<.03*Math.max(...ref)+1e-5)continue;
      const ratio=body.map(row=>row.map((v,h)=>v/ref[h]));
      for(const note of [n,high]){
        const first=grid.findIndex(u=>u>=note.endTime);
        if(first<4)continue;
        for(let k=first;k<grid.length;k++){
          const levels=ratio[k];
          if(levels.filter(v=>v>.23).length<2 || (levels[1]<.15 && levels[0]<.4))break;
          if(levels.filter((v,h)=>v>.2+ratio[k-1][h]*1.35).length>=2)break;
          note.endTime=grid[k];
          note.duration=note.endTime-note.startTime;
        }
      }
    }
  }
}

function recoverRunningVoice(samples:Float32Array,notes:Note[],insert:Insert){
  const line=notes.filter(n=>n.pitch>=60 && n.pitch<=88);
  const spectrum=analyzer(samples,1500,4096);
  for(let i=1;i<line.length;i++){
    const t=line[i].startTime,gap=t-line[i-1].startTime;
    if(gap<=.165 || gap>=.5)continue;
    let lo=i-1,hi=i+1;
    while(lo>0 && line[lo-1].startTime>=t-1.9)lo--;
    while(hi<line.length && line[hi].startTime<t+1.6)hi++;
    const local=line.slice(lo,hi);
    if(local.length<18)continue;
    const keys=local.map(n=>n.pitch).sort((a,b)=>a-b);
    const percentile=(q:number)=>{
      const at=(keys.length-1)*q,lower=Math.floor(at);
      return keys[lower]+(at-lower)*(keys[lower+1]-keys[lower]);
    };
    if(percentile(.9)-percentile(.1)>9)continue;
    const steps=local.slice(1).map((n,j)=>n.startTime-local[j].startTime).filter(d=>d>.072 && d<.15);
    if(steps.length<.35*local.length)continue;
    const steady=steps.length>.6*local.length;
    const step=median(steps),count=Math.round(gap/step);
    if(count<2 || count>5 || Math.abs(gap-count*step)>.43*step)continue;
    const center=Math.round(median(keys)),min=Math.max(60,center-7),max=Math.min(88,center+7);
    for(let slot=1;slot<count;slot++){
      const start=t-gap+slot*gap/count;
      const [a,b,c,d,e]=[-.76,-.42,.10,.36,.62].map(dt=>spectrum(start+dt*step));
      const body=(p:number,h:number)=>(c.at(p,h)+d.at(p,h)+e.at(p,h))/3;
      const before=(p:number,h:number)=>(a.at(p,h)+b.at(p,h))/2;
      let best=0,next=0,pitch=0,high=0;
      for(let p=min;p<=max;p++){
        let score=0;
        for(const [j,w] of [1,.8,.5,.4,.3].entries()){
          const power=body(p,j+1);
          high=Math.max(high,power);
          score+=w*Math.max(0,power-.75*before(p,j+1));
        }
        if(score>best){next=best;best=score;pitch=p}
        else next=Math.max(next,score);
      }
      if(pitch<=min || pitch>=max || keys.filter(k=>k===pitch).length<2)continue;
      const peak=body(pitch,1);
      if(peak<Math.max(.2*high,(steady?1.15:1.35)*before(pitch,1),1e-5))continue;
      if(peak<1.4*Math.max(body(pitch-1,1),body(pitch+1,1)) || best<(steady?1.07:1.24)*next)continue;
      if(local.some(n=>n.pitch===pitch && n.startTime<start+.9*step && n.endTime>start-.025))continue;
      insert(pitch,start,Math.min(start+.82*step,t));
    }
  }
}

type Candidate={votes:number,t:number,p:number,duration:number};

function lowerBound(times:number[],t:number){
  let lo=0,hi=times.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(times[mid]<t)lo=mid+1;
    else hi=mid;
  }
  return lo;
}

// Let other attacks in a phrase vote on the time of a possible repeat.
// Only the original detections vote, so additions can't propagate.
function* motifCandidates(notes:Note[],times:number[]):Generator<Candidate>{
  const keys=Array.from({length:128},()=>[] as number[]);
  const bass:number[]=[];
  for(const n of notes){
    keys[n.pitch].push(n.startTime);
    if(n.pitch<60)bass.push(n.startTime);
  }
  if(bass.length<3)return;
  for(const [i,n] of notes.entries()){
    const p=n.pitch,t=times[i],line=keys[p];
    if(!((p>=36 && p<=53) || (p>=60 && p<=88)))continue;
    if(lowerBound(line,t+2.8)-lowerBound(line,t-2.8)<2)continue;
    const a=lowerBound(times,t-1.15),b=lowerBound(times,t+1.15);
    if(b-a<12)continue;
    const past:number[]=[],future:number[]=[];
    for(let j=a;j<b;j++){
      if(i===j)continue;
      const other=keys[notes[j].pitch],start=times[j];
      for(let k=lowerBound(other,start-5.4);k<other.length && other[k]<start+5.4;k++){
        const lag=other[k]-start;
        if(lag<-.72)past.push(lag);
        else if(lag>.72)future.push(lag);
      }
    }
    for(const lags of [past,future]){
      if(lags.length<11)continue;
      lags.sort((x,y)=>x-y);
      let votes=0,center=0;
      for(const lag of lags){
        const count=lowerBound(lags,lag+.042)-lowerBound(lags,lag-.042);
        if(count>votes){votes=count;center=lag;}
      }
      if(votes<Math.max(11,.39*(b-a)))continue;
      const cluster=lags.filter(x=>Math.abs(x-center)<=.042);
      const s=t+median(cluster);
      if(s<.08 || s>=times[times.length-1]-.05)continue;
      if(lowerBound(line,s-.078)!==lowerBound(line,s+.078))continue;
      if(lowerBound(bass,s+1.6)-lowerBound(bass,s-1.6)<3)continue;
      yield {t:s,p,votes:cluster.length,duration:n.duration};
    }
  }
}

function alternatingBass(notes:Note[],fft:ReturnType<typeof analyzer>){
  const low=notes.filter(n=>n.pitch>=33 && n.pitch<60);
  const candidates:Candidate[]=[];
  for(let i=0;i+1<low.length;i++){
    const n=low[i],m=low[i+1],p=n.pitch+12,gap=m.startTime-n.startTime;
    if(p>58 || gap<.35 || gap>.84 || Math.abs(n.pitch-m.pitch)>5)continue;
    const t=n.startTime+.5*gap;
    const near=low.slice(Math.max(0,i-10),i+11);
    if(near.filter(k=>k.pitch===p-12 && Math.abs(k.startTime-t)<5).length<2)continue;
    if(near.filter((k,j)=>j && Math.abs(k.startTime-near[j-1].startTime-gap)<.05).length<3)continue;
    if(near.some(k=>k.pitch===p && k.startTime<t && k.endTime>t-.05))continue;
    const frames=[-.09,-.05,-.025,0,.03,.06,.09].map(dt=>fft(t+dt));
    const peak=(key:number,h:number)=>Math.max(...frames.slice(3).map(f=>f.at(key,h)));
    const level=peak(p,1);
    if(level<Math.max(1e-4,1.15*Math.max(peak(p-1,1),peak(p+1,1))))continue;
    const rise=[1,2,3,4,5].map(h=>(peak(p,h)-Math.min(...frames.slice(0,3).map(f=>f.at(p,h))))/(level+1e-6));
    if(rise[0]<.4 || Math.max(rise[1],rise[2])<.06 || Math.max(...rise.slice(1))>1.2)continue;
    candidates.push({votes:0,t,p,duration:Math.min(.24,.4*gap)});
  }
  return candidates;
}

export function verifyMotifs(samples:Float32Array,notes:Note[]){
  const times=notes.map(n=>n.startTime);
  const bass=analyzer(samples,3200,4096),treble=analyzer(samples,1500,4096);
  const candidates=alternatingBass(notes,bass);
  for(const candidate of motifCandidates(notes,times)){
    const {t,p}=candidate;
    const near=notes.slice(lowerBound(times,t-1.3),lowerBound(times,t+.11));
    if(near.some(n=>Math.abs(n.pitch-p)===1 && n.startTime<t+.05 && n.endTime>t))continue;
    if(near.some(n=>Math.abs(n.startTime-t)<.075 && [12,19].includes(Math.abs(n.pitch-p))))continue;
    if(p>=60 && near.filter(n=>Math.abs(n.startTime-t)<.045 && n.pitch>=60).length===1)continue;
    if(near.some(n=>n.pitch===p && n.endTime>t-.015 && t-n.startTime<.17))continue;
    const fft=p<60?bass:treble;
    const [a,b,c,d,e,f,g]=[-.085,-.055,-.03,0,.025,.05,.075].map(dt=>fft(t+dt));
    const level=(key:number,h:number)=>(d.at(key,h)+e.at(key,h)+f.at(key,h)+g.at(key,h))/4;
    const peak=level(p,1),before=Math.min(a.at(p,1),b.at(p,1),c.at(p,1));
    const contrast=p<60?1.25:1.35;
    if(peak<Math.max(1e-4,1.55*before,contrast*Math.max(level(p-1,1),level(p+1,1))))continue;
    if(Math.max(d.at(p,1),e.at(p,1))<peak*.52)continue;
    if(level(p,2)<.06*peak || level(p,3)>.7*peak)continue;
    if((a.at(p,1)+b.at(p,1))/2>1.25*peak)continue;
    if(p<60 && d.at(p,1)>=.75*peak)candidate.t-=.02;
    candidates.push(candidate);
  }
  if(!candidates.length)return notes;
  const result=notes.map(n=>({...n}));
  const byKey=Array.from({length:128},()=>[] as Note[]);
  for(const n of result)byKey[n.pitch].push(n);
  candidates.sort((a,b)=>b.votes-a.votes || b.t-a.t || b.p-a.p || b.duration-a.duration);
  for(const {t,p,duration,votes} of candidates){
    const same=byKey[p];
    if(same.some(n=>Math.abs(n.startTime-t)<.078))continue;
    if(result.slice(notes.length).some(n=>Math.abs(n.pitch-p)<=1 && Math.abs(n.startTime-t)<.06))continue;
    let end=Math.min(t+Math.min(duration,p<60 ? .22 : .12),samples.length/sr);
    for(const n of same)if(n.startTime>t)end=Math.min(end,n.startTime);
    if(end-t<.05)continue;
    const held=same.find(n=>n.startTime<t && t<n.endTime);
    if(held){
      if(t-held.startTime<.17)continue;
      held.endTime=t;
      held.duration=t-held.startTime;
    }
    const n={id:(votes?'motif-':'alternating-')+result.length,pitch:p,startTime:t,endTime:end,
      duration:end-t,frequency:midiToFreq(p),name:midiToNoteName(p),confidence:.66,velocity:p<60 ? .53 : .6};
    same.push(n);
    result.push(n);
  }
  return result.sort((a,b)=>a.startTime-b.startTime || a.pitch-b.pitch);
}

export function recheckParts(samples:Float32Array, notes:Note[], raw:Note[]=[]){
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
  if(raw.length)restoreBass(samples,notes,raw,insert);
  restorePairs(samples,notes,insert);
  const removed=reviewPhrases(samples,notes,insert);
  const byTime=(a:Note,b:Note)=>a.startTime-b.startTime || a.pitch-b.pitch;
  const combined=[...notes.filter(n=>!removed.has(n)),...added].sort(byTime);
  const firstBass=added.length;
  if(raw.length)checkRenewedBass(samples,combined,raw,insert);
  if(added.length>firstBass)combined.push(...added.slice(firstBass));
  const checked=reviewOctaves(samples,combined.sort(byTime));
  const firstNew=added.length;
  recoverRunningVoice(samples,checked,insert);
  const finished=[...checked,...added.slice(firstNew)].sort(byTime).map(n=>({...n}));
  sustainOctaves(samples,finished);
  return verifyMotifs(samples,finished);
}
