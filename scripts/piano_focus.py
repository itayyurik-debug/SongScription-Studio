"""Verify piano attacks against the recording before choosing a lead voice."""
from bisect import bisect_left

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d
from scipy.signal import find_peaks
from notes import SR, note_event
from verify_piano import recover_attacks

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
    # On clean piano takes the native template fit is much more reliable
    # than a second, short-window peak search, particularly below middle C.
    if (len(raw)>=40 and not needs_focus(raw)
            and all(n.get('id','').startswith('native-') for n in raw)
            and sum(n['confidence']>=.9 for n in raw)>=.74*len(raw)):
        return [dict(n) for n in raw if n['confidence']>=.8]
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
        if 21 <= n['pitch'] <= 108:
            by_key[n['pitch']-21].append(n)
    for key in by_key:
        key.sort(key=lambda n: n['startTime'])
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
    recover_bass(y, result, raw)
    recover_lower_octaves(y, result, by_key)
    check_releases(y,result)
    recover_attacks(energy, result, raw, len(y)/SR)
    recover_runs(energy,result)
    return result


def recover_runs(energy,events):
    """Recheck single holes in quick, locally regular runs against the spectrum."""
    line=[n for n in events if 54<=n['pitch']<=88]
    for i in range(2,len(line)-2):
        group=line[i-2:i+3]
        a,b=group[2:4]
        pitches=np.array([n['pitch'] for n in group])
        if np.ptp(pitches)>12:
            continue
        steps=np.diff([n['startTime'] for n in group])
        beat=np.median(steps[[0,1,3]])
        if not .065<=beat<=.16 or not 1.65*beat<=steps[2]<=2.45*beat:
            continue
        if min(steps)<.55*beat:
            continue
        center=round((a['startTime']+b['startTime'])/(2*DT))
        if center<5 or center+3>=len(energy):
            continue
        region=energy[center-1:center+4]
        level=region.max(axis=0)
        rise=level-energy[center-4:center].min(axis=0)
        keys=np.arange(88)+21
        valid=(abs(keys-a['pitch'])<=5)&(abs(keys-b['pitch'])<=5)
        valid&=(keys!=a['pitch'])&(keys!=b['pitch'])&(rise>.48*level)
        if not valid.any():
            continue
        key=int(np.argmax(rise*valid))
        if rise[key]<=0 or level[key]<.42*level[30:72].max() or np.sum(region[:,key]>.4*level[key])<2:
            continue
        t=center*DT
        left,right=t,b['startTime']
        if right-left<.055:
            continue
        if any(n['pitch']==key+21 and n['endTime']>left and n['startTime']<right for n in events):
            continue
        note=note_event(key+21,left,right,.64)
        events.append(dict(note,id='run-'+str(i)))
    events.sort(key=lambda n:(n['startTime'],n['pitch']))


def recover_bass(y, events, raw):
    """Recheck model-backed bass attacks with a longer window and odd partials."""
    times = [[] for _ in range(88)]
    for n in events:
        times[n['pitch']-21].append(n['startTime'])
    for n in raw:
        p,t = n['pitch'],n['startTime']
        if not 29 <= p <= 53 or n['confidence'] < .56 or n['duration'] < .10:
            continue
        hits = times[p-21]
        i = bisect_left(hits,t-.115)
        if i<len(hits) and hits[i]<=t+.115:
            continue
        if not octave_attack(y,t,p,False):
            continue
        end = min(n['endTime'],len(y)/SR,hits[i] if i<len(hits) else np.inf)
        if end-t < .075:
            continue
        events.append(dict(n,id='bass-check-'+str(len(events)),endTime=end,duration=end-t))
        hits.insert(i,t)
    events.sort(key=lambda v:v['startTime'])


def octave_attack(y, onset, pitch, model_support):
    """Check energy below the upper key and at partials that key cannot produce."""
    width = 3072
    fft_size = 8192
    offsets = np.array([-.10, -.07, -.04, 0, .02, .04, .06, .10, .12, .14])
    centers = np.rint((onset + offsets) * SR).astype(int)
    samples = centers[:, None] + np.arange(-width // 2, width // 2)
    valid = (samples >= 0) & (samples < len(y))
    frames = y[np.clip(samples, 0, len(y) - 1)] * valid
    spectra = abs(rfft(frames * np.hanning(width), fft_size, axis=1))
    hz = 440 * 2 ** ((pitch - 69) / 12)
    partials = []
    for harmonic in (1, 2, 3, 5):
        frequency = hz * harmonic
        tolerance = max(5, frequency * .015)
        left = max(1, int(np.ceil((frequency - tolerance) * fft_size / SR)))
        right = int(np.floor((frequency + tolerance) * fft_size / SR)) + 1
        partials.append(spectra[:, left:right].max(axis=1))
    partials = np.array(partials)
    before = np.median(partials[:, :3], axis=1)
    attack = partials[:, 3:7].max(axis=1)
    rise = attack - before
    fundamental, upper = rise[:2]
    if upper <= 0 or fundamental < .16 * upper or attack[0] < 2.5 * before[0]:
        return False
    if not model_support:
        # A broad low-frequency peak can cover several keys in the short
        # attack analysis. Verify the center in more than one frame.
        k = hz * fft_size / SR
        radius = max(3, int(np.ceil(k * .08)))
        first = max(1, round(k) - radius)
        low_band = spectra[4:7, first:round(k) + radius + 1]
        peaks = low_band.argmax(axis=1) + first
        if np.count_nonzero(abs(peaks - k) <= k * .032) < 2:
            return False
    # Requiring two rising odd partials without agreement from the piano model
    # avoids promoting coincident bass or drum energy to a lower piano key.
    tail = np.median(partials[2:, 7:], axis=1)
    odd = ((rise[2:] > .07 * fundamental) & (attack[2:] > 2.1 * before[2:])
           & (tail < .78 * attack[2:]))
    return bool(odd.sum() >= (1 if model_support else 2))


def recover_lower_octaves(y, events, by_key):
    times = [[] for _ in by_key]
    for n in events:
        times[n['pitch'] - 21].append(n['startTime'])
    raw_times = [[n['startTime'] for n in key] for key in by_key]
    added = []
    for upper in events:
        pitch = upper['pitch'] - 12
        if pitch < 45 or upper['confidence'] < .70:
            continue
        onset = upper['startTime']
        key = pitch - 21
        near = bisect_left(times[key], onset - .095)
        if near < len(times[key]) and times[key][near] <= onset + .095:
            continue
        modeled = bisect_left(raw_times[key], onset - .07)
        source = by_key[key][modeled] if modeled < len(by_key[key]) else None
        if source and (source['startTime'] > onset + .085 or source['confidence'] < .55):
            source = None
        if not octave_attack(y, onset, pitch, bool(source)):
            continue
        end = min(len(y) / SR, source['endTime'] if source else upper['endTime'])
        if near < len(times[key]):
            end = min(end, times[key][near])
        if end - onset <= .045:
            continue
        event = note_event(pitch, onset, end, min(.78, upper['confidence']))
        event['id'] = 'hammer-' + str(len(events) + len(added))
        times[key].insert(near, onset)
        added.append(event)
    events.extend(added)
    events.sort(key=lambda n: (n['startTime'], n['pitch']))
    ends = {}
    for n in reversed(events):
        pitch = n['pitch']
        if pitch in ends and n['endTime'] > ends[pitch]:
            n['endTime'] = ends[pitch]
            n['duration'] = n['endTime'] - n['startTime']
        ends[pitch] = n['startTime']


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
