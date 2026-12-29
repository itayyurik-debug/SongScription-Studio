"""Solo line tracking in mixtures, in sounding pitch. No pretrained model."""
import os
from pathlib import Path

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d, median_filter, uniform_filter1d
from scipy.signal import find_peaks
from notes import SR, note_event

HOP = 441
STEP = HOP / SR
SIZE = 4096
SAX = {'soprano-sax': (56,88,64), 'alto-sax': (49,81,65), 'tenor-sax': (44,76,66),
       'baritone-sax': (36,69,67), 'bass-sax': (32,63,67)}
BANK = Path(__file__).with_name('reed_profiles.npy')


def bins(pitches):
    hz = 440 * 2**((pitches-69)/12)
    return np.rint(hz[:,None]*np.arange(1,9)*SIZE/SR).astype(int)


def calibrate():
    profiles = []
    idx = np.minimum(bins(np.arange(21,109)),SIZE//2)
    for program in range(64,68):
        x = np.fromfile(Path(os.environ['TEMP'])/f'sax-{program}.raw','f').reshape(88,-1)
        spec = np.abs(rfft(x[:,4096:8192]*np.hanning(SIZE),axis=1))
        energy = np.take_along_axis(maximum_filter1d(spec,5,axis=1),idx,axis=1)
        profiles.append(energy/np.maximum(energy.max(axis=1,keepdims=True),1e-6))
    np.save(BANK,np.asarray(profiles,np.float32))


def percussion(y,instrument):
    frames=np.lib.stride_tricks.sliding_window_view(np.pad(y,512),1024)[::HOP]
    x=np.abs(rfft(frames*np.hanning(1024).astype('f'),axis=1))
    flux=np.maximum(0,np.diff(np.sqrt(x),axis=0,prepend=0))
    hits=[]
    for start,end,key in [(1,7,36),(7,100,38),(210,470,42)]:
        if instrument=='timpani' and key!=36:
            continue
        values=flux[:,start:end].mean(axis=1)
        threshold=median_filter(values,21)*2+np.percentile(values,98)*.32
        for i in find_peaks(values,height=threshold,distance=4)[0]:
            pitch=key
            if instrument=='timpani':
                hz=(np.argmax(x[i:i+6,3:13].sum(axis=0))+3)*SR/1024
                pitch=int(round(69+12*np.log2(hz/440)))
            hits.append(note_event(pitch,float(i*STEP),min(len(y)/SR,float(i*STEP+.09)),
                                   float(min(1,values[i]/(threshold[i]*2+1e-6)))))
    hits.sort(key=lambda n:n['startTime'])
    for i,n in enumerate(hits):
        n['id']=f'hit-{i}'
    return hits


def track(y, instrument, profile, progress):
    family = profile.get('synthType','sax')
    if family=='drum':
        return percussion(y,instrument)
    limits = profile.get('range',{})
    low,high,program = SAX.get(instrument,(limits.get('low',48),limits.get('high',84),None))
    pitches = np.arange(low,high+1)
    ix = bins(pitches)
    mask = ix < SIZE//2-5
    ix = np.clip(ix,1,SIZE//2-6)
    reed = program is not None
    if reed:
        target = np.load(BANK,allow_pickle=False)[program-64,pitches-21]
    else:
        decay = {'brass':.5,'woodwind':1.45,'string':.7,'bass':1.3,'vocal':.84,
                 'pluck':1.6,'guitar':1.35,'synth':.62,'organ':.9}.get(family,1.1)
        target = np.arange(1,9,dtype=float)**-decay * mask
    target = np.sqrt(target)
    target /= np.maximum(1e-6,np.linalg.norm(target,axis=1,keepdims=True))
    width = 3072 if low<44 else 2048
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(y,width//2),width)[::HOP]
    window = np.hanning(width).astype('f')
    likelihood = []
    for start in range(0,len(frames),192):
        x = abs(rfft(frames[start:start+192]*window,SIZE,axis=1))
        peaks = x*(maximum_filter1d(x,3,axis=1)==x)
        # Allow vibrato but require narrow peaks above the local noise floor.
        strength = maximum_filter1d(peaks,5,axis=1)[:,ix]*mask
        partial = np.maximum(0,strength-.6*x[:,ix+5])
        total = partial.sum(axis=2)
        match = (np.sqrt(partial)*target).sum(axis=2)/np.sqrt(total+1e-6)
        fundamental = partial[:,:,0]
        support = (partial>total[:,:,None]*.038).sum(axis=2)
        score = total**.55 * match**3 * np.minimum(1,7*fundamental/(total+1e-6))
        if reed:
            # Reject single ringing piano partials, and bass overtones lacking
            # the sustained upper partials of a reed.
            high = partial[:,:,2:].sum(axis=2)/(total+1e-6)
            score *= np.minimum(1,high/.22)*np.clip((support-1)/3,0,1)
            # Track fine pitch drift shared by multiple partials. Wind tones
            # sustain a harmonic comb well above the hammer's initial transient.
            center = 440 * 2**((pitches-69)/12)*SIZE/SR
            comb = center[:,None]*np.arange(1,17)
            ridge=[]
            for detune in np.linspace(-.028,.028,13):
                pick=np.rint(comb*(1+detune)).astype(int)
                pick=np.clip(pick,1,1750)
                energy=x[:,pick]
                side=.5*(x[:,pick+6]+x[:,abs(pick-6)])
                clean=np.maximum(0,energy-1.25*side)
                bright=clean*(pick>=340)*(pick<=1300)
                coverage=(bright.sum(axis=2)/(x[:,340:1300].sum(axis=1,keepdims=True)+1e-6))
                harmonic=clean.sum(axis=2)/(energy.sum(axis=2)+1e-6)
                # A few weak piano overtones can occupy an otherwise silent
                # high band. Require energy relative to the whole pitched sound.
                body=bright.sum(axis=2)/(x[:,30:1300].sum(axis=1,keepdims=True)+1e-6)
                ridge.append(coverage*harmonic*np.minimum(1,body/.016))
            ridge=np.stack(ridge)
            peak=ridge.max(axis=0)
            tuning=ridge.argmax(axis=0).astype(float)
            spread=np.sqrt(np.maximum(0,uniform_filter1d(tuning**2,9,axis=0)-
                                      uniform_filter1d(tuning,9,axis=0)**2))
            score *= np.minimum(1,peak/.052)*(.18+.82*np.clip(spread/1.15,0,1))
        relative = score / np.maximum(1e-5,x[:,10:900].sum(axis=1,keepdims=True)**.55)
        likelihood.append(relative)
        progress(21+int(38*start/len(frames)),'Tracking instrument harmonics')
    evidence = median_filter(np.concatenate(likelihood),size=(5,1))
    # A rest competes with every key. Viterbi penalizes a leap without
    # forcing a continuous line over a soloist's silent passages.
    floor = max(.022 if reed else .035, float(np.percentile(evidence.max(axis=1),95))*(.32 if reed else .37))
    score = np.column_stack([evidence/floor-1,np.zeros(len(evidence))])
    distance = np.abs(pitches[:,None]-pitches)
    cost = np.full((len(pitches)+1,)*2,1.25)
    cost[:-1,:-1]=np.minimum(3.8,1.2+distance*.16)
    np.fill_diagonal(cost,0.)
    values = np.zeros(len(cost))
    back = np.empty(score.shape,np.int16)
    for i,row in enumerate(score):
        prev = values[:,None]-cost
        back[i] = prev.argmax(axis=0)
        values = prev.max(axis=0)+row
    path=np.empty(len(score),int)
    state=values.argmax()
    for i in reversed(range(len(score))):
        path[i]=state
        state=back[i,state]
    events=[]
    edges=np.r_[0,np.flatnonzero(np.diff(path))+1,len(path)]
    for a,b in zip(edges,edges[1:]):
        key=path[a]
        if key==len(pitches) or b-a<4:
            continue
        level=evidence[a:b,key]
        cuts=find_peaks(-level,distance=6,prominence=floor*.75)[0]
        marks=[a,*[a+i for i in cuts if 4<=i<=len(level)-4 and level[i]<floor*.8],b]
        for left,right in zip(marks,marks[1:]):
            confidence=min(.99,float(evidence[left:right,key].mean())/(2*floor))
            events.append(note_event(int(pitches[key]),float(left*STEP),
                                     min(len(y)/SR,float(right*STEP)),confidence))
    if reed:
        events=check_phrases(events, evidence, pitches, floor)
    for i,n in enumerate(events):
        n.update(id=f'voice-{i}',part='melody')
    return events


def check_phrases(events, evidence, pitches, floor):
    """Recheck weak releases and short, isolated clusters in long mixes."""
    if not events:
        return []
    kept=[]
    groups=[]
    for n in events:
        if not groups or n['startTime']-groups[-1][-1]['endTime']>2.8:
            groups.append([])
        groups[-1].append(n)
    for group in groups:
        length=sum(n['duration'] for n in group)
        sustained=max(n['duration'] for n in group)
        if (len(evidence)*STEP>20 and len(groups)>1 and
            length<1.05 and sustained<.30 and len(group)<8):
            continue
        kept.extend(group)
    for i,n in enumerate(kept):
        index=n['pitch']-int(pitches[0])
        start=round(n['startTime']/STEP)
        end=round(n['endTime']/STEP)
        bound=round(kept[i+1]['startTime']/STEP) if i+1<len(kept) else len(evidence)
        while end<min(bound,len(evidence)) and evidence[end,index]>.30*floor:
            end+=1
        if end>round(n['endTime']/STEP):
            n.update(endTime=end*STEP,duration=(end-start)*STEP)
    return kept


if __name__=='__main__':
    calibrate()
