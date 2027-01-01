import {recheckParts,resolveClashes} from './offlineRecheck';
import type {Note} from '../types';
import {Spectrum,mixSampleRate as sr} from './offlineMixDsp';
import {midiToFreq,midiToNoteName} from './musicTheory';

// Feature order and logistic weights follow scripts/verify_piano.py.
const weights=[-3.283474,-.394516,-.823054,-.129140,-2.039294,.387714,
  .302924,1.128223,1.541727,-.483221,1.653702,1.661929,
  .249946,.247267,-.553673,.042102];

function keyEnergy(samples:Float32Array){
  const fft=new Spectrum(4096), bins=Array.from({length:88},(_,k)=>Math.round(midiToFreq(k+21)*4096/sr));
  const window=Float32Array.from({length:2048},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/2047));
  const count=Math.floor(samples.length/441)+1;
  const energy=new Float32Array(count*88), mag=new Float32Array(860);
  for(let i=0;i<count;i++){
    fft.re.fill(0);fft.im.fill(0);
    for(let j=0;j<2048;j++)fft.re[j]=(samples[i*441+j-1024]??0)*window[j];
    fft.transform();
    for(let j=0;j<mag.length;j++)mag[j]=Math.sqrt(fft.re[j]**2+fft.im[j]**2);
    for(let k=0;k<88;k++){
      const b=bins[k];
      let peak=0;
      for(let j=b-1;j<=b+1;j++){
        if(mag[j]>=mag[j-1] && mag[j]>=mag[j+1])peak=Math.max(peak,mag[j]);
      }
      const side=(mag[b+4]+mag[Math.abs(b-4)])*.5;
      energy[i*88+k]=Math.min(peak,mag[b]*1.25)*Math.max(0,1-side/(mag[b]+1e-6));
    }
  }
  return energy;
}

export function verifyAttacks(samples:Float32Array,notes:Note[],raw:Note[]){
  if(notes.length<3)return notes;
  const energy=keyEnergy(samples), count=energy.length/88;
  const e=(i:number,k:number)=>energy[i*88+k];
  const flux=(i:number,k:number)=>Math.max(0,e(i,k)-(i<3?0:e(i-3,k)));
  const level=new Float32Array(count),maxFlux=new Float32Array(count);
  for(let i=0;i<count;i++)for(let k=0;k<88;k++){
    if(k>=23 && k<72)level[i]=Math.max(level[i],e(i,k));
    maxFlux[i]=Math.max(maxFlux[i],flux(i,k));
  }
  const scale=level.map((_,i)=>Math.max(1e-6,...level.subarray(Math.max(0,i-17),i+18)));
  const added:Note[]=[];
  for(let k=15;k<65;k++){
    const pitch=k+21, same=notes.filter(n=>n.pitch===pitch), source=raw.filter(n=>n.pitch===pitch);
    let cursor=0;
    for(let i=3;i+4<count;i++){
      const rise=flux(i,k), amplitude=e(i,k);
      if(rise<scale[i]*.09 || rise<=flux(i-1,k) || rise<flux(i+1,k))continue;
      let left=rise,right=rise;
      for(let j=1;j<4;j++){
        left=Math.min(left,flux(i-j,k));right=Math.min(right,flux(i+j,k));
      }
      if(rise-Math.max(left,right)<scale[i]*.045)continue;
      const t=(i-1)*.02;
      while(cursor<notes.length && notes[cursor].startTime<=t-.38)cursor++;
      let near=Infinity,interval=Infinity,close=0,total=0,duplicate=false;
      for(let j=cursor;j<notes.length && notes[j].startTime<t+.38;j++){
        const delta=Math.abs(notes[j].startTime-t), diff=Math.abs(notes[j].pitch-pitch);
        if(!diff && delta<.09){duplicate=true;break}
        near=Math.min(near,delta);interval=Math.min(interval,diff);
        if(diff<=5)close++;
        total++;
      }
      if(duplicate || total<3)continue;
      const supported=source.some(n=>Math.abs(n.startTime-t)<.065);
      const strength=amplitude/scale[i];
      const features=[1,strength,rise/amplitude,e(i+4,k)/amplitude,
        Math.max(flux(i,k-12),k>=19?flux(i,k-19):0)/amplitude,
        flux(i,k+12)/amplitude,flux(i,k+19)/amplitude,
        Math.max(e(i+1,k),e(i+2,k),e(i+3,k))/amplitude,
        (e(i-2,k)+e(i-1,k)+amplitude+e(i+1,k)+e(i+2,k))/(5*amplitude),
        interval/5,close/total,Number(supported),near/.1,Number(near<.04),
        Math.max(e(i,k-1),e(i,k+1))/amplitude,rise/Math.max(1e-6,maxFlux[i])];
      const score=features.reduce((sum,f,j)=>sum+weights[j]*Math.min(2,f),0);
      if(score<.619)continue;
      const held=same.find(n=>n.startTime<=t&&n.endTime>t);
      if(held && (features[2]<.4 || (!supported && score<1.4)))continue;
      let end=Math.min(samples.length/sr,t+.36,same.find(n=>n.startTime>t)?.startTime??Infinity);
      for(let j=i+1;j<Math.min(i+18,count);j++){
        if(e(j,k)<amplitude*.26){end=Math.min(end,j*.02);break}
      }
      if(end-t<.055)continue;
      if(held){held.endTime=t;held.duration=t-held.startTime}
      added.push({id:'verified-'+added.length,pitch,name:midiToNoteName(pitch),frequency:midiToFreq(pitch),
        startTime:t,endTime:end,duration:end-t,velocity:Math.min(.76,.38+.4*strength),confidence:1/(1+Math.exp(-score))});
      i+=3;
    }
  }
  const combined=[...notes,...added].sort((a,b)=>a.startTime-b.startTime||a.pitch-b.pitch);
  const prev=new Map<number,Note>();
  for(const n of combined){
    const last=prev.get(n.pitch);
    if(last?.id.startsWith('verified-') && last.endTime>n.startTime){
      last.endTime=n.startTime;last.duration=last.endTime-last.startTime;
    }
    prev.set(n.pitch,n);
  }
  const resolved=resolveClashes(samples,recheckParts(samples,combined,raw));
  const peaks=resolved.map(n=>{
    const start=Math.max(0,Math.round(n.startTime/.02));
    let peak=0;
    if(n.pitch>=21 && n.pitch<=108)
      for(let i=start;i<Math.min(start+5,count);i++)peak=Math.max(peak,e(i,n.pitch-21));
    return peak;
  });
  const high=[...peaks].sort((a,b)=>a-b)[Math.floor(.95*peaks.length)];
  if(high>1e-6)resolved.forEach((n,i)=>{
    const scale=.55+.39*Math.sqrt(Math.min(1,peaks[i]/high));
    n.velocity=Math.min(n.velocity,scale*(.7+.3*n.velocity));
  });
  return resolved;
}
