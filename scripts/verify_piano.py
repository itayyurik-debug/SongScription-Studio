"""Candidate-level piano verification with no absolute pitch or song position features."""
import numpy as np
from scipy.signal import find_peaks
from scipy.ndimage import maximum_filter1d
from notes import note_event


def proposals(energy, notes, raw):
    # At 20 ms per frame, a separate 60 ms scan catches rapid missing attacks.
    times = np.array([n['startTime'] for n in notes])
    pitches = np.array([n['pitch'] for n in notes])
    frames = {}
    for n in raw:
        frames.setdefault(n['pitch'], []).append(n['startTime'])
    scale = np.maximum(maximum_filter1d(energy[:, 23:72].max(axis=1), 35), 1e-6)
    flux = np.maximum(0, energy - np.pad(energy, ((3,0),(0,0)))[:-3])
    for k in range(15, 65):
        f = flux[:, k]
        for i in find_peaks(f, distance=4, height=scale*.09, prominence=scale*.045)[0]:
            pitch = k+21
            t = (i-1)*.02
            if i<3 or i+4>=len(f):
                continue
            near = abs(times-t)
            if np.any((pitches==pitch)&(near<.09)):
                continue
            context = near<.38
            if context.sum()<3:
                continue
            melodic = abs(pitches[context]-pitch)
            level = energy[i,k]
            if level <= 0:
                continue
            strength = level/scale[i]
            drop = energy[i+4,k]/level
            source = any(abs(s-t)<.065 for s in frames.get(pitch,()))
            features = [1,strength,f[i]/level,drop,
                        max(flux[i,k-12],flux[i,k-19] if k>=19 else 0)/level,
                        flux[i,k+12]/level,flux[i,k+19]/level,
                        np.max(energy[i+1:i+4,k])/level,
                        np.mean(energy[i-2:i+3,k])/level,
                        min(melodic)/5,np.mean(melodic<=5),float(source),
                        min(near)/.1,float(np.any(near<.04)),
                        max(energy[i,k-1],energy[i,k+1])/level,
                        f[i]/max(1e-6,flux[i].max())]
            yield t,pitch,np.minimum(2,features),float(strength)

# Logistic onset verifier. Input features are local energy ratios, temporal
# contrast, neighboring-key support and agreement with the first pass.
_WEIGHTS = np.array([-3.283474,-.394516,-.823054,-.129140,-2.039294,.387714,
                     .302924,1.128223,1.541727,-.483221,1.653702,1.661929,
                     .249946,.247267,-.553673,.042102])


def recover_attacks(energy, notes, raw, duration):
    if len(notes)<3 or len(energy)<8:
        return
    candidates=[]
    for t,pitch,features,strength in proposals(energy,notes,raw):
        score=float(features@_WEIGHTS)
        if score<.619:  # log odds for 65% model support
            continue
        same=[n for n in notes if n['pitch']==pitch]
        held=[n for n in same if n['startTime']<=t<n['endTime']]
        if held and (features[2]<.4 or (not features[11] and score<1.4)):
            continue
        end=min(duration,t+.36)
        index=round(t/.02)+1
        curve=energy[index:index+18,pitch-21]
        drop=np.flatnonzero(curve<curve[0]*.26)
        if len(drop):
            end=min(end,(index+int(drop[0]))*.02)
        for n in same:
            if n['startTime']>t:
                end=min(end,n['startTime'])
        if end-t>=.055:
            n=note_event(pitch,t,end,1/(1+np.exp(-score)))
            n.update(id='verified-'+str(len(candidates)),velocity=min(.76,.38+.4*strength))
            candidates.append(n)
    # A verified reattack ends the previous key stroke, even under pedal.
    for n in sorted(candidates,key=lambda v:v['startTime']):
        for held in notes:
            if held['pitch']==n['pitch'] and held['startTime']<n['startTime']<held['endTime']:
                held['endTime']=n['startTime']
                held['duration']=held['endTime']-held['startTime']
        notes.append(n)
    notes.sort(key=lambda n:(n['startTime'],n['pitch']))
