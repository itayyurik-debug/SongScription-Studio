import {arrangeMix, harmonicAudio} from './offlineMixDsp';
import {verifyAttacks} from './offlineVerify';
import type {Note} from '../types';

self.onmessage = (event: MessageEvent<{kind: 'prepare' | 'follow' | 'verify'; samples: Float32Array; piano?:{notes:Note[];raw:Note[]}}>) => {
  const {kind, samples} = event.data;
  if (kind==='verify' && event.data.piano){
    const {notes,raw}=event.data.piano;
    self.postMessage({notes:verifyAttacks(samples,notes,raw)});
  } else if (kind === 'prepare') {
    const harmonic = harmonicAudio(samples, fraction => self.postMessage({progress: fraction}));
    (self as unknown as Worker).postMessage({harmonic}, [harmonic.buffer]);
  } else {
    self.postMessage({notes: arrangeMix(samples)});
  }
};
