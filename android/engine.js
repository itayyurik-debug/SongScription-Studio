// Classic worker, served only from the packaged local origin. No CDN at runtime.
importScripts('pyodide.js');

self.onmessage=async ({data})=>{
  try{
    const report=(percent,step)=>self.postMessage({percent,step});
    const base=new URL('./',self.location.href).href;
    const runtime=await loadPyodide({indexURL:base});
    report(3,'Loading local audio analysis');
    await runtime.loadPackage(['numpy','scipy']);
    const files=await (await fetch(base+'modules.json')).json();
    for(const file of files){
      const response=await fetch(base+file);
      if(!response.ok)throw new Error('Missing local engine asset: '+file);
      runtime.FS.writeFile(file,new Uint8Array(await response.arrayBuffer()));
    }
    runtime.globals.set('pcm',new Uint8Array(data.audio));
    runtime.globals.set('progress',report);
    runtime.globals.set('mode',data.mode);
    runtime.globals.set('band',data.band);
    runtime.globals.set('options',JSON.stringify(data.timeline));
    runtime.globals.set('settings',JSON.stringify(data.settings));
    const result=runtime.runPython(`
import json, struct, numpy as np
from transcribe_ai import analyze_pcm, numpy_scalar
data = pcm.to_py()
channels, sr = struct.unpack_from('<HI', data, 22)
original = np.frombuffer(data, dtype='<i2', offset=44).reshape(-1, channels).astype('f')
original /= 32768
del data, pcm
progress(5, 'Reading audio')
song = analyze_pcm(original, sr, 'offline.wav', 'offline', None, band,
                   mode, options, settings, progress)
json.dumps(song, allow_nan=False, default=numpy_scalar, separators=(',', ':'))
`);
    self.postMessage({song:JSON.parse(result)});
  }catch(e){
    const message=String(e.message || e).trim().split('\n').pop();
    self.postMessage({error:message || 'On-device analysis failed.'});
  }
};
