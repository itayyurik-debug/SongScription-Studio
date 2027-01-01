import type {Mode, SongAnalysis} from '../types';
import type {Change} from '../components/Timeline';
import {INSTRUMENTS} from './musicTheory';
import {waveFile} from './upload';

// Match the desktop upload's channel policy, quantization and sample rate.
export async function transcribeOffline(buffer:AudioBuffer,title:string,mode:Mode,fullBand:boolean,
  timeline:Change[],progress:(percent:number,step:string)=>void,instrument:string):Promise<SongAnalysis>{
  const audio=await (await waveFile(buffer,true)).arrayBuffer();
  const profile=INSTRUMENTS.find(item=>item.id===instrument);
  const engine=mode==='exact' && !fullBand ? 'ensemble' : 'native';
  progress(2,'Starting the on-device Studio engine');
  const worker=new Worker('/studio/engine.js');
  try{
    return await new Promise<SongAnalysis>((resolve,reject)=>{
      worker.onerror=e=>reject(new Error(e.message || 'Unable to load the on-device Studio engine.'));
      worker.onmessageerror=()=>reject(new Error('Unable to read the Studio result.'));
      worker.onmessage=({data})=>{
        if(data.error)reject(new Error(data.error));
        else if(data.song)resolve({...data.song,title});
        else progress(data.percent,data.step);
      };
      worker.postMessage({audio,mode,band:String(fullBand),timeline,settings:{engine,instrument,profile}},[audio]);
    });
  }finally{
    worker.terminate();
  }
}
