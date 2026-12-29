"""Verify piano attacks against the recording before choosing a lead voice."""
import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d
from scipy.signal import find_peaks
from notes import SR, note_event

HOP = 441
DT = HOP/SR


def needs_focus(notes):
    return len(notes)>=40 and sum(n['pitch']<=30 for n in notes)>.075*len(notes)


def spectrum(y):
    # Track peaks separately from broadband drum hits. A short window preserves
    # the hammer attack while zero padding interpolates between semitones.
    width = 2048
    windows = np.lib.stride_tricks.sliding_window_view(np.pad(y,width//2),width)[::HOP]
    hann = np.hanning(width).astype('f')
    keys = np.arange(21,109)
    hz = 440*2**((keys-69)/12)
    bins = np.rint(hz*4096/SR).astype(int)
    frames = []
    for i in range(0,len(windows),256):
        a = abs(rfft(windows[i:i+256]*hann,4096,axis=1))[:,:860]
        peaks = a*(a==maximum_filter1d(a,3,axis=1))
        p = maximum_filter1d(peaks,3,axis=1)[:,bins]
        # Reject nearby louder peaks and percussion with little pitch contrast.
        side = (a[:,bins+4]+a[:,abs(bins-4)])*.5
        frames.append(np.minimum(p,a[:,bins]*1.25)*np.clip(1-side/(a[:,bins]+1e-6),0,1))
    return np.concatenate(frames)


def piano_events(y, raw):
    energy = spectrum(y)
    # Delayed maxima tolerate the slight attack spread of acoustic chords.
    mag = maximum_filter1d(energy,3,axis=0)
    previous = np.pad(mag,((5,0),(0,0)))[:-5]
    gain = np.maximum(0,mag-previous)
    floor = np.maximum(maximum_filter1d(mag[:,31:70].max(axis=1),101)*.07,
                       energy.max()*.0015)
    candidates = []
    by_key = [[] for _ in range(88)]
    for n in raw:
        by_key[n['pitch']-21].append(n)
    for k in range(88):
        pitch = k+21
        curve = mag[:,k]
        rising = gain[:,k]
        peaks = find_peaks(rising,distance=5,height=floor,prominence=floor*.45)[0]
        source = by_key[k]
        cursor = 0
        for i in peaks:
            while cursor<len(source) and source[cursor]['startTime']<i*DT-.115:
                cursor+=1
            detected = source[cursor] if cursor<len(source) and source[cursor]['startTime']<=i*DT+.105 else None
            if not detected and not 55<=pitch<=88:
                continue
            level = curve[i]
            start = max(0,i-3)
            start += int(np.argmax(curve[start:i+1]>=level*.36))
            # A stronger simultaneous lower partial often explains a false
            # octave, twelfth or double octave. Keep independently struck keys.
            lower = max([gain[i,j] for j in (k-12,k-19,k-24,k-28,k-31) if j>=0] or [0])
            upper = sum(gain[i,j] for j in (k+12,k+19,k+24) if j<88)
            if lower>level*1.05 and upper<.54*level:
                continue
            if rising[i]<level*.55 or (not detected and rising[i]<floor[i]*2):
                continue
            # Wind notes frequently build after the attack, wobble or sustain
            # with strong high partials. Prefer a sharp attack followed by decay.
            tail = curve[i+5:i+15]
            decay = np.median(tail)/level if len(tail) else 0
            grow = np.max(curve[i:i+6])/level
            if grow>1.85 or (decay>.92 and upper>level*.8) or upper>level*4:
                continue
            if pitch<33 or (pitch<47 and (not detected or upper<.38*level or decay>.78)):
                continue
            if not detected and (decay>.83 or level<mag[i,31:70].max()*.38):
                continue
            stop = min(len(curve),i+150)
            drops = np.flatnonzero(curve[i:stop]<max(.18*level,.5*floor[i]))
            end = i+int(drops[0]) if len(drops) else stop
            if detected:
                end = min(end,max(i+4,round(detected['endTime']/DT)+2))
            if end-start<4:
                continue
            strength = min(1.,level/(mag[i,31:70].max()+1e-6))
            quality = .45*strength+.24*min(1.,rising[i]/(floor[i]*4))+.16*bool(detected)+.15*max(0,1-decay)
            event = note_event(pitch,float(start*DT),min(float(end*DT),len(y)/SR),float(quality))
            if event['duration']>.045:
                candidates.append(event)
    candidates.sort(key=lambda n:n['startTime'])
    result = []
    last = {}
    for n in candidates:
        pitch = n['pitch']
        prev = last.get(pitch)
        if prev:
            if n['startTime']-prev['startTime']<.115:
                continue
            prev['endTime']=min(prev['endTime'],n['startTime'])
            prev['duration']=prev['endTime']-prev['startTime']
        last[pitch]=n
        n['id']='hammer-'+str(len(result))
        result.append(n)
    check_releases(y,result)
    return result


def check_releases(y, events):
    """Re-read the waveform at suspect tails using a finer, phase-sensitive filter."""
    following = {}
    for n in reversed(events):
        pitch = n['pitch']
        limit = min(following.get(pitch,len(y)/SR),n['endTime']+.18)
        following[pitch] = n['startTime']
        if limit-n['endTime']<.035 or n['duration']>.55:
            continue
        # Independent demodulation of the fundamental and second partial.
        hz = n['frequency']
        width = int(SR*min(.085,max(.036,9/hz)))
        hop = int(.01*SR)
        start = max(0,round(n['endTime']*SR)-width//2-5*hop)
        stop = min(len(y),int(limit*SR)+width//2)
        if stop-start<width+9*hop:
            continue
        frames=np.lib.stride_tricks.sliding_window_view(y[start:stop],width)[::hop]
        kernel=np.hanning(width)*np.exp(-2j*np.pi*hz*np.outer([1,2],np.arange(width))/SR)
        bins=np.einsum('ij,kj->ik',frames,kernel)
        amplitude=abs(bins)
        reference=amplitude[:4].max(axis=0)
        phase=np.angle(bins[1:]*bins[:-1].conj()*np.exp(-2j*np.pi*hz*hop*np.array([1,2])/SR))
        for i in range(5,len(bins)):
            support=(amplitude[i]>.35*reference)&(abs(phase[i-1])<.40)
            if (not support[0] or reference[0]<1e-4 or
                    amplitude[i,0]>1.55*amplitude[i-1,0] or
                    (reference[1]>.25*reference[0] and not support[1])):
                break
            end=min(limit,(start+i*hop+width//2)/SR)
            if end>n['endTime']+.025:
                n.update(endTime=end,duration=end-n['startTime'])


def piano_line(events):
    """Find a connected treble voice. Skipping an attack is a valid choice."""
    pool = [n for n in events if 52<=n['pitch']<=89 and n['confidence']>.46]
    best, parent = [], []
    for i,n in enumerate(pool):
        pitch = n['pitch']
        reward = n['confidence'] + min(.18,n['duration']) - .44
        reward -= max(0,abs(pitch-68)-10)*.055
        score,prev = 0.,-1
        for j in range(i-1,-1,-1):
            p = pool[j]
            gap = n['startTime']-p['startTime']
            if gap<.09:
                continue
            jump = abs(pitch-p['pitch'])
            cost = min(1.,max(0,jump-4)*.085)*max(0,1-gap/1.15)
            if gap<.18:
                cost += .22
            if best[j]-cost>score:
                score,prev=best[j]-cost,j
            if gap>1.25 and best[j]<score-1:
                break
        best.append(score+reward)
        parent.append(prev)
    path=[]
    i=int(np.argmax(best)) if pool else -1
    while i>=0:
        path.append(pool[i]['id'])
        i=parent[i]
    return set(path)
