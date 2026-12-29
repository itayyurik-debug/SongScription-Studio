// Isolated key calibration only. No song data or transcription library.
import {SoundBankLoader, SpessaSynthProcessor} from 'spessasynth_core';
import {readFileSync, writeFileSync} from 'node:fs';
const sr=22050;
const bytes=readFileSync(new URL('../public/sounds/GeneralUser-GS.sf2',import.meta.url));
const bank=SoundBankLoader.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
const synth=new SpessaSynthProcessor(sr,{effectsEnabled:false,eventsEnabled:false});
synth.soundBankManager.addSoundBank(bank,'calibration');
synth.programChange(0,Number(process.argv[3]||0));
const frames=128*120;
const out=new Float32Array(88*frames);
for(let key=21;key<=108;key++){
  synth.stopAll(true);
  synth.noteOn(0,key,90);
  for(let i=0;i<frames;i+=128){
    const l=new Float32Array(128),r=new Float32Array(128);
    synth.process(l,r,0,128);
    out.set(l,(key-21)*frames+i);
  }
}
writeFileSync(process.argv[2],new Uint8Array(out.buffer));
