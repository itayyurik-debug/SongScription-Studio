import { SoundBankLoader, SpessaSynthProcessor } from 'spessasynth_core';
import type { SampleCommand, SampleEvent } from './instrumentVoices';

declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class StudioSamplePlayer extends AudioWorkletProcessor {
  private readonly synth = new SpessaSynthProcessor(sampleRate, {
    decodedSampleBudget: 24 * 1024 * 1024,
    effectsEnabled: false,
    eventsEnabled: false,
  });
  private events: SampleEvent[] = [];
  private cursor = 0;
  private chords = false;
  private held = new Map<number,number>();

  constructor() {
    super();
    this.port.onmessage = ({data}: MessageEvent<SampleCommand>) => {
      if (data.type === 'load') {
        try {
          this.synth.soundBankManager.addSoundBank(SoundBankLoader.fromArrayBuffer(data.bank), 'studio');
          this.port.postMessage({});
        } catch {
          this.port.postMessage({error: 'The instrument sample bank could not be read.'});
        }
        return;
      }

      if(data.type==='mix'){
        for(const ch of [0,1,2,9])this.synth.controllerChange(ch,11,Math.round(data.score*127));
        if(this.chords!==data.chords){
          this.chords=data.chords;
          for(const [key,velocity] of this.held){
            if(this.chords)this.synth.noteOn(3,key,velocity);
            else this.synth.noteOff(3,key);
          }
        }
        return;
      }
      this.held.clear();
      this.synth.stopAll(true);
      this.cursor = 0;
      this.events = data.type === 'play' ? data.events : [];
      if (data.type === 'play') {
        for (const channel of [0, 1, 2]) {
          this.synth.controllerChange(channel, 0, data.bank);
          this.synth.programChange(channel, data.program);
          this.synth.pitchWheel(channel, data.bend);
        }
        this.synth.programChange(9, 0);
        this.synth.programChange(3,0);
        this.synth.pitchWheel(3,data.bend);
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.cursor >= this.events.length && !this.synth.voiceCount) return true;
    const [left, right] = outputs[0];
    let rendered = 0;
    while (this.cursor < this.events.length) {
      const event = this.events[this.cursor];
      const frame = Math.max(0, Math.round(event.time * sampleRate) - currentFrame);
      if (frame >= left.length) break;
      if (frame > rendered) {
        this.synth.process(left, right, rendered, frame - rendered);
      }
      rendered = frame;
      this.cursor++;
      if(event.channel===3){
        if(event.velocity)this.held.set(event.key,event.velocity);
        else this.held.delete(event.key);
        if(!this.chords)continue;
      }
      if (event.velocity) this.synth.noteOn(event.channel, event.key, event.velocity);
      else this.synth.noteOff(event.channel, event.key);
    }
    // voiceCount is refreshed during rendering. Render the rest of the block
    // even if a newly started voice has yet to appear in the count.
    this.synth.process(left, right, rendered, left.length - rendered);
    return true;
  }
}

registerProcessor('studio-sample-player', StudioSamplePlayer);

