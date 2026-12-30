"""Follow treble and bass independently in a dense, percussion-reduced mix."""
import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d, median_filter
from scipy.signal import find_peaks
from notes import SR, note_event

HOP = 441
STEP = HOP / SR


def salience(y, low, high, bass):
    keys = np.arange(low,high+1)
    freq = 440*2**((keys-69)/12)
    width = 4096 if bass else 2048
    size = width*2
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(y,width//2),width)[::HOP]
    window = np.hanning(width).astype('f')
    idx = np.rint(freq[:,None]*np.arange(1,7)*size/SR).astype(int)
    strength=[]
    for start in range(0,len(frames),192):
        x=abs(rfft(frames[start:start+192]*window,size,axis=1))
        peaks=x*(x==maximum_filter1d(x,3,axis=1))
        partial=maximum_filter1d(peaks,3,axis=1)[:,idx]
        partial=np.minimum(partial,x[:,idx]*1.4)
        # A bright overtone with a strong lower fundamental is weak evidence
        # for an independent voice unless its own upper partials also sound.
        root=partial[:,:,0]
        upper=np.sqrt(np.sum(partial[:,:,1:]**2,axis=2))
        score=np.sqrt(root*(root+.85*upper))
        if bass:
            score*=np.clip(upper/(root+.0001),.2,1.)
        else:
            parent=maximum_filter1d(peaks,3,axis=1)[:,np.rint(idx[:,0]/2).astype(int)]
            score*=np.clip((root+upper)/(parent+.0001),.24,1.)
            score*=np.clip(freq/350,.5,1.4)
            score*=np.clip((upper+.005)/(root+.005),.6,1.3)
        # Stop percussive noise from driving the melody in a musical rest.
        noise=np.median(x[:,idx[0,0]:idx[-1,0]],axis=1)
        strength.append(np.maximum(0,score-noise[:,None]*1.6))
    return keys,median_filter(np.concatenate(strength),size=(3,1))


def follow(keys, energy, duration, bass):
    top=energy.max(axis=1)
    local=maximum_filter1d(top,51)
    scale=max(float(np.percentile(top,95)),1e-5)
    norm=energy/np.maximum(.06*scale,local[:,None]*.32+top[:,None]*.68)
    scores=np.column_stack([norm,np.full(len(top),.34 if bass else .29)])
    k=len(keys)
    costs=np.full((k+1,k+1),.65)
    costs[:k,:k]=.83+np.minimum(1.15,abs(keys[:,None]-keys)*.065)
    np.fill_diagonal(costs,0)
    best=np.zeros(k+1)
    back=np.empty(scores.shape,np.int16)
    for i,row in enumerate(scores):
        transition=best[:,None]-costs
        back[i]=transition.argmax(axis=0)
        best=transition.max(axis=0)+row
    states=np.empty(len(scores),int)
    state=int(best.argmax())
    for i in reversed(range(len(scores))):
        states[i]=state
        state=back[i,state]
    edges=np.r_[0,np.flatnonzero(np.diff(states))+1,len(states)]
    notes=[]
    for a,b in zip(edges,edges[1:]):
        key=states[a]
        if key==k or b-a<(5 if bass else 3):
            continue
        strength=energy[a:b,key]
        peaks=find_peaks(strength,prominence=max(.015*scale,.18*strength.max()),distance=5)[0]
        cuts=[a]
        for peak in peaks:
            if a+peak-cuts[-1]<6 or peak>=len(strength)-1:
                continue
            valley=int(np.argmin(strength[peak-4:peak]))+peak-4
            if strength[valley]<strength[peak]*.4 and a+valley-cuts[-1]>=4:
                cuts.append(a+valley+1)
        for left,right in zip(cuts,cuts[1:]+[b]):
            if right-left<3:
                continue
            level=float(energy[left:right,key].max())
            confidence=float(np.clip(norm[left:right,key].mean(),0,1))
            if level<.018*scale or confidence<.33:
                continue
            at=float(left*STEP)
            stop=min(float(right*STEP),duration)
            note=note_event(int(keys[key]),at,stop,confidence)
            velocity=min(1.,np.sqrt(level/scale))
            note.update(part='accompaniment' if bass else 'melody',
                        velocity=float((.32+.24*velocity) if bass else (.43+.37*velocity)),
                        id=('bass-' if bass else 'lead-')+str(len(notes)))
            notes.append(note)
    # Close only short dropouts with evidence for the same sustained key.
    for first, second in zip(notes,notes[1:]):
        gap=second['startTime']-first['endTime']
        if not 0<gap<=(.14 if bass else .18) or abs(first['pitch']-second['pitch'])>7:
            continue
        a,b=round(first['endTime']/STEP),round(second['startTime']/STEP)
        support=norm[a:b,first['pitch']-keys[0]]
        if len(support) and np.mean(support)>.12:
            first.update(endTime=second['startTime'],duration=second['startTime']-first['startTime'])
    return notes


def bass_line(keys, energy, duration):
    """Keep ensemble bass in a playable left-hand register in Arrangement."""
    # Combine competing octave hypotheses before tracking, so a changing
    # harmonic balance on one sustained key cannot generate octave jumps.
    start = 36 - int(keys[0])
    pooled = energy[:,start:].copy()
    for i in range(start):
        j = i + 12 - start
        lo,hi = energy[:,i],pooled[:,j].copy()
        pooled[:,j] = np.maximum(lo,hi) + .65*np.minimum(lo,hi)
    return follow(keys[start:],pooled,duration,True)


def arrange_mix(y):
    voices=[]
    for low,high,bass in [(53,88,False),(28,50,True)]:
        keys,energy=salience(y,low,high,bass)
        duration = len(y)/SR
        voices.extend(bass_line(keys,energy,duration) if bass else follow(keys,energy,duration,False))
    return sorted(voices,key=lambda n:n['startTime'])
