import type {Note} from '../types';
import {midiToFreq,midiToNoteName} from './musicTheory';

const sampleRate=22_050;
const hop=256;
const pitches=88;
const margin=15;
const framesPerWindow=142;
const windowSize=43_844;
const outputs=['StatefulPartitionedCall:1','StatefulPartitionedCall:2'];

interface Tensor {
  data:Float32Array;
  dispose():void;
}

interface Session {
  inputNames:readonly string[];
  run(feeds:Record<string,Tensor>,outputs:string[]):Promise<Record<string,Tensor>>;
  release():Promise<void>;
}

interface Onnx {
  env:{wasm:{numThreads:number;wasmPaths:string}};
  Tensor:new (type:'float32',data:Float32Array,shape:number[])=>Tensor;
  InferenceSession:{create(model:string,options:{executionProviders:string[]}):Promise<Session>};
}

function decodeFrames(levels:Float32Array,attacks:Float32Array,count:number,duration:number):Note[] {
  const notes:Note[]=[];
  for(let key=0;key<pitches;key++){
    const level=(frame:number)=>levels[frame*pitches+key];
    const attack=(frame:number)=>attacks[frame*pitches+key];
    let start=-1;
    function add(left:number,right:number) {
      if(right-left<5)return;
      let peak=0, strength=0, onset=0;
      for(let i=left;i<right;i++){
        peak=Math.max(peak,level(i));
        onset=Math.max(onset,attack(i));
        strength+=level(i);
      }
      if(peak<.38 && onset<.46)return;
      const pitch=key+21;
      const startTime=left*hop/sampleRate;
      const endTime=Math.min(duration,right*hop/sampleRate);
      const confidence=strength/(right-left);
      notes.push({
        id:'',pitch,name:midiToNoteName(pitch),frequency:midiToFreq(pitch),startTime,endTime,
        duration:endTime-startTime,velocity:Math.min(1,confidence*1.2),confidence,
      });
    }
    for(let i=0;i<=count;i++){
      const active=i<count && (level(i)>=.23 || (start>=0 &&
        (i+1<count && level(i+1)>=.23 || i+2<count && level(i+2)>=.23)));
      if(active){
        if(start<0)start=i;
        else if(i-start>=6 && i+5<count && attack(i)>=.50 &&
          attack(i)>attack(i-1) && attack(i)>=attack(i+1)){
          add(start,i);
          start=i;
        }
      }else if(start>=0){
        add(start,i);
        start=-1;
      }
    }
  }
  notes.sort((a,b)=>a.startTime-b.startTime || a.pitch-b.pitch);
  notes.forEach((note,i)=>{note.id='n-'+i});
  return notes;
}

export async function offlineNotes(buffer:AudioBuffer,progress:(percent:number,step:string)=>void,
    samples?:Float32Array) {
  const root=new URL(import.meta.env.BASE_URL+'offline/',document.location.href);
  progress(5,'Loading the on-device model');
  const ort:Onnx=await import(/* @vite-ignore */ new URL('ort.wasm.min.mjs',root).href);
  ort.env.wasm.numThreads=1;
  ort.env.wasm.wasmPaths=root.href;
  const session=await ort.InferenceSession.create(new URL('nmp.onnx',root).href,{executionProviders:['wasm']});
  try{
    let data=samples;
    if (!data) {
      const context=new OfflineAudioContext(1,Math.ceil(buffer.duration*sampleRate),sampleRate);
      const input=context.createBufferSource();
      input.buffer=buffer;
      input.connect(context.destination);
      input.start();
      data=(await context.startRendering()).getChannelData(0);
    }
    const count=Math.ceil(data.length/hop);
    const levels=new Float32Array(count*pitches);
    const attacks=new Float32Array(count*pitches);
    const audio=new Float32Array(windowSize);
    for(let frame=0;frame<count;frame+=framesPerWindow){
      const offset=(frame-margin)*hop;
      audio.fill(0);
      audio.set(data.subarray(Math.max(0,offset),offset+windowSize),Math.max(0,-offset));
      const tensor=new ort.Tensor('float32',audio,[1,windowSize,1]);
      try{
        const prediction=await session.run({[session.inputNames[0]]:tensor},outputs);
        try{
          const start=margin*pitches;
          const end=start+Math.min(framesPerWindow,count-frame)*pitches;
          levels.set(prediction[outputs[0]].data.subarray(start,end),frame*pitches);
          attacks.set(prediction[outputs[1]].data.subarray(start,end),frame*pitches);
        }finally{
          for(const output of Object.values(prediction))output.dispose();
        }
      }finally{
        tensor.dispose();
      }
      progress(10+Math.floor(75*(frame+1)/count),'Detecting notes on this device');
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    return decodeFrames(levels,attacks,count,buffer.duration);
  }finally{
    await session.release();
  }
}
