import {arrangeMix, harmonicAudio} from './offlineMixDsp';

self.onmessage = (event: MessageEvent<{kind: 'prepare' | 'follow'; samples: Float32Array}>) => {
  const {kind, samples} = event.data;
  if (kind === 'prepare') {
    const harmonic = harmonicAudio(samples, fraction => self.postMessage({progress: fraction}));
    (self as unknown as Worker).postMessage({harmonic}, [harmonic.buffer]);
  } else {
    self.postMessage({notes: arrangeMix(samples)});
  }
};
