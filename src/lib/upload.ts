// Preserve stereo for models that can use it, within the local upload limit.
export async function waveFile(source: AudioBuffer, preserveChannels = false) {
  const maxBytes = 128 * 1024 ** 2;
  const stereo = preserveChannels && source.numberOfChannels > 1;
  const channels = stereo && 44 + Math.ceil(source.duration * 22050) * 4 <= maxBytes ? 2 : 1;
  const bytesPerFrame = channels * 2;
  const highRateBytes = 44 + Math.ceil(source.duration * 44100) * bytesPerFrame;
  const rate = preserveChannels && highRateBytes <= maxBytes ? 44100 : 22050;
  const offline = new OfflineAudioContext(channels,Math.ceil(source.duration * rate),rate);
  const input = offline.createBufferSource();
  input.buffer=source;
  input.connect(offline.destination);
  input.start();
  const rendered = await offline.startRendering();
  const pcmBytes = rendered.length * bytesPerFrame;
  const data=new DataView(new ArrayBuffer(44+pcmBytes));
  function write(offset:number, text:string) {
    for(let i=0;i<text.length;i++) data.setUint8(offset+i,text.charCodeAt(i));
  }
  write(0,'RIFF'); data.setUint32(4,data.byteLength-8,true); write(8,'WAVEfmt ');
  data.setUint32(16,16,true); data.setUint16(20,1,true); data.setUint16(22,channels,true);
  data.setUint32(24,rate,true); data.setUint32(28,rate*bytesPerFrame,true);
  data.setUint16(32,bytesPerFrame,true); data.setUint16(34,16,true); write(36,'data');
  data.setUint32(40,pcmBytes,true);
  for (let channel = 0; channel < channels; channel++) {
    const samples = rendered.getChannelData(channel);
    for (let frame = 0; frame < samples.length; frame++) {
      const offset = 44 + frame * bytesPerFrame + channel * 2;
      data.setInt16(offset, Math.round(32767 * Math.max(-1, Math.min(1, samples[frame]))), true);
    }
  }
  return new Blob([data],{type:'audio/wav'});
}
