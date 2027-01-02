"""Verify piano attacks against the recording before choosing a lead voice."""
from bisect import bisect_left

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import maximum_filter1d
from scipy.signal import find_peaks
from notes import audio_windows, SR, note_event
from verify_piano import recover_attacks

HOP = 441
DT = HOP/SR


def needs_focus(notes):
    return len(notes)>=40 and sum(n['pitch']<=30 for n in notes)>.075*len(notes)


def spectrum(y):
    # Track peaks separately from broadband drum hits. A short window preserves
    # the hammer attack while zero padding interpolates between semitones.
    width = 2048
    windows = audio_windows(np.pad(y,width//2),width, HOP)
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


def piano_descriptors(y, raw):
    """Relative attack, octave and harmonic evidence, independent of song position."""
    times = np.array([n["startTime"] for n in raw])
    keys = np.array([n["pitch"] for n in raw])
    power = np.array([n["velocity"]**2 for n in raw])
    # Short FFT frames on either side of the attack. Work in small batches.
    offsets = np.arange(-1024,1024)
    window = np.hanning(len(offsets)).astype("f")
    order = times.argsort()
    sorted_times = times[order]
    rows = []
    for base in range(0,len(raw),64):
        stamps = times[base:base+64,None]+np.array([-.055,.028,.069,.12])
        samples = np.rint(stamps*SR).astype(int)[:,:,None]+offsets
        frames = y[np.clip(samples,0,len(y)-1)]*((samples>=0)&(samples<len(y)))
        spectra = abs(rfft(frames*window,4096,axis=-1))
        for j,spectrum in enumerate(spectra):
            i = base+j
            n = raw[i]
            hz = 440*2**((keys[i]-69)/12)
            bins = np.rint(hz*4096/SR*np.arange(1,7)).astype(int)
            partials = spectrum[:,np.clip(bins[:,None]+np.arange(-1,2),0,2048)].max(axis=2)
            partials[:,bins>=2048] = 0
            before,attack,body,tail = partials
            level = np.maximum(attack,body)
            scale = spectrum[1:3].max()+1e-6
            left, right = sorted_times.searchsorted([times[i]-.55,times[i]+.55])
            context = order[left:right]
            near = context[abs(times[context]-times[i])<.048]
            nearby = power[near]
            intervals = keys[near]-keys[i]
            rivals = [nearby[intervals==d].max(initial=0) for d in (-24,-19,-12,12,19,24)]
            peak = power[context].max()+1e-6
            rise = np.maximum(level-before,0)/scale
            rows.append([n["confidence"],power[i]/peak,min(.4,n["duration"]),
                         *[v/peak for v in rivals],*rise,level[0]/scale,
                         np.linalg.norm(level[1::2])/scale,np.linalg.norm(level[2::2])/scale,
                         np.linalg.norm(tail)/scale,np.linalg.norm(before)/scale,
                         min(1.,np.linalg.norm(attack)/(np.linalg.norm(body)+1e-6))])
    return np.asarray(rows)


# Regularized logistic classifier, trained with clean, reverberant and noisy
# attacks. Only relative measurements are inputs, never a pitch or timestamp.
_CLEAN = np.array([
    -8.373715, 9.400059, 9.690244, -4.412780, -3.325624, 1.958074,
    -7.404076, -.949079, -19.376417, 15.134977, .403325, 3.837189,
    13.583996, -2.040829, 2.545135, -3.813095, -4.628657, -5.601260,
    5.305943, -3.140971, .121139, 4.322757])


# Broader fit across three piano timbres with the same augmentations.
_MULTI = np.array([
    -15.507909, 3.941992, 8.781946, -7.399864, -.850618, -1.553857,
    -4.597098, 1.447851, -12.371127, 4.775024, 3.682545, 4.305950,
    16.879311, 9.296030, 4.779823, -9.717400, -5.685268, -7.576717,
    .432986, -.785283, 3.373068, 11.857032])


def clean_attacks(y, raw):
    features = piano_descriptors(y, raw)
    scores = features @ _CLEAN[1:] + _CLEAN[0]
    # A substantial increase over the native confident set can indicate
    # that the narrow fit mistakes bright upper partials for new keys.
    confident = sum(n["confidence"]>=.8 for n in raw)
    if np.count_nonzero(scores > 0) > 1.03*confident:
        scores = features @ _MULTI[1:] + _MULTI[0]
    if np.count_nonzero(scores > 0) < .5*len(raw) or not np.any(features[:,15]):
        # Poor fit: preserve the previous conservative selection.
        return [dict(n) for n in raw if n['confidence']>=.8]
    result = []
    last = {}
    for n, score in sorted(zip(raw, scores), key=lambda pair: pair[0]["startTime"]):
        if score <= 0:
            continue
        # Compensate one native analysis hop without overlapping a reattack.
        onset = max(last.get(n['pitch'],0.), n['startTime']-256/SR)
        if onset >= n['endTime']:
            continue
        result.append(dict(n,startTime=onset,duration=n['endTime']-onset))
        last[n['pitch']] = n['endTime']
    return result


def tone_map(y,times,pitches,width=1600):
    bins=np.rint(440*2**((pitches[:,None]-69)/12)*np.arange(1,6)*4096/SR).astype(int)
    positions=np.rint(times*SR).astype(int)[:,None]+np.arange(-width//2,width//2)
    spec=abs(rfft(y[positions.clip(0,len(y)-1)]*np.hanning(width),4096,axis=1))
    return spec[:,bins]


def refine_phrases(y,notes):
    """Check missing subdivisions and octave images in quick pitched runs."""
    line=[n for n in notes if 60<=n['pitch']<=92]
    if len(line)<10: return notes
    times=np.array([n['startTime'] for n in line])
    keys=np.array([n['pitch'] for n in line])
    periods=np.arange(.072,.166,.0005)
    candidates=[]
    for i in range(1,len(line)):
        gap=times[i]-times[i-1]
        if gap<.12 or gap>.42:continue
        start,stop=times.searchsorted([times[i] - 1.55,times[i]+1.35])
        seq=times[start:stop]
        if len(seq)<12 or np.mean(np.diff(seq)<.046)>.24:continue
        phase=np.exp(2j*np.pi*(seq-seq[0])[:,None]/periods).mean(axis=0)
        best=abs(phase).argmax()
        step=periods[best]
        if abs(phase[best])<.47 or not .68*step<np.median(np.diff(seq))<1.47*step:continue
        anchor=seq[0]+np.angle(phase[best])*step/(2*np.pi)
        local=keys[start:stop]
        if np.percentile(local,90)-np.percentile(local,10)>11:continue
        for t in np.arange(anchor,times[i]-.52*step,step):
            if t<times[i-1]+.52*step:continue
            candidates.append((t,step,i,None))
    for i,n in enumerate(line):
        if i<2 or i+2>=len(line):continue
        if n['pitch']-12<60 or n['confidence']>.85:continue
        prev=keys[i-2:i+3]
        if n['pitch']-np.median(prev)<7:continue
        if times[i+2]-times[i-2]>.6:continue
        candidates.append((times[i],min(.13,times[i+1]-times[i]),i,n))
    result=[]
    skip=set()
    active={}
    for note in line:
        active.setdefault(note['pitch'],[]).append(note)
    for t,step,i,octave in candidates:
        if step<.065:continue
        near=keys[max(0,i-5):i+5]
        center=int(np.median(near))
        pitches=np.arange(max(60,center-7),min(89,center+8))
        frames=t+np.array([-.22,.21,.40,.59,.78])*step
        spectrum=tone_map(y,frames,pitches)
        level=spectrum[1:].mean(axis=0)
        scores=(np.maximum(level-.4*spectrum[0],0)**.75).sum(axis=1)
        k=scores.argmax()
        p=int(pitches[k])
        if scores[k]<1e-4 or level[k,0]<.28*level.max():continue
        if p not in near and abs(p-center)>3:continue
        ratio=scores[k]/(np.partition(scores,-2)[-2]+1e-6)
        if octave:
            if p+12!=octave['pitch'] or ratio<1.12:continue
        elif ratio<1.20:continue
        if p in keys[i-1:i+1] and spectrum[0,k,0]>.42*level[k,0]:continue
        end=min(t+.83*step,times[i+int(octave is not None)])
        if end-t<.045:continue
        if any(n['startTime']<end and n['endTime']>t-.01 for n in active.get(p,())):
            continue
        if octave:skip.add(octave['id'])
        n=note_event(p,float(t),float(end),.71)
        n.update(id="phrase-"+str(len(result)),velocity=.64)
        result.append(n)
        active.setdefault(p,[]).append(n)
    return sorted([n for n in notes if n['id'] not in skip]+result,key=lambda n:(n['startTime'],n['pitch']))


def weak_bass_pair(y,t,p):
    """Test whether the third harmonic stays centered across the new attack."""
    freq=440*2**((p-69)/12)
    centers=t+np.array([-.10,-.065,.03,.055,.08,.115,.15])
    positions=np.rint(centers*SR).astype(int)[:,None]+np.arange(-1800,1800)
    spec=abs(rfft(y[positions.clip(0,len(y)-1)]*np.hanning(3600),8192,axis=1))
    bins=np.arange(1,5)*freq*8192/SR
    v=spec[:,bins.round().astype(int)]
    level=v[2:5].max(axis=0)
    floor=spec.max()*1e-5+1e-8
    strength=(level-v[:2].mean(axis=0))/(level[1]+floor)
    third=round(bins[2])
    peaks=spec[2:5,third-6:third+7].argmax(axis=1)+third-6
    return (strength[0]>.10 and strength[1]>.72 and strength[2]>.15 and strength[3]>.3
            and np.all(abs(peaks-bins[2])<1.6) and v[5:,1].mean()<level[1])


def low_recheck(y, notes):
    """Confirm weak fundamentals only with a stable, rising odd partial."""
    by_pitch={}
    for n in notes:
        by_pitch.setdefault(n['pitch'],[]).append(n)
    for n in notes:
        p=n['pitch']-12
        if not 33<=p<45 or n['confidence']<.69 or n['duration']<.085:continue
        t=n['startTime']
        if any(m['startTime']<n['endTime']+.025 and m['endTime']>t-.04 for m in by_pitch.get(p,[])):continue
        if not any(.3<abs(v['startTime']-t)<1.5 for v in by_pitch[n['pitch']]):continue
        if weak_bass_pair(y,t,p):
            yield t,p,min(n["endTime"],t+.36)


def resolve_clashes(y,notes):
    """Disambiguate nearby keys and repeated detections in the ensemble pass."""
    if not notes:return notes
    result=[]
    last={}
    cache={}
    weights=np.array([1.,.85,.75,.6,.5])
    def evidence(n):
        # Compare the same five partials for both keys. The first harmonic
        # alone cannot separate close bass notes in a short analysis window.
        if n['id'] not in cache:
            width=3600 if n['pitch']<60 else 2200
            levels=tone_map(y,n['startTime']+np.array([-.04,-.015,.03,.055,.08]),
                            np.array([n['pitch']]),width)[:,0]
            body=levels[2:].mean(0)
            before=levels[:2].mean(0)
            gain=np.maximum(body-before,0)
            cache[n['id']]=(float(body@weights/width),float(gain@weights/width))
        return cache[n['id']]
    for src in notes:
        n=dict(src)
        t,p=n['startTime'],n['pitch']
        if p>96:
            result.append(n)
            continue
        prev=last.get(p)
        if prev and t-prev['startTime']<.16 and t-prev['endTime']<.05:
            power,gain=evidence(n)
            old,_=evidence(prev)
            if old>0 and gain<.32*power and power<1.15*old:
                prev['endTime']=max(prev['endTime'],n['endTime'])
                prev['duration']=prev['endTime']-prev['startTime']
                continue
        weaker=[]
        tails=[]
        for k in (p-1,p+1):
            other=last.get(k)
            if not other or other['endTime']<=t:continue
            gap=t-other['startTime']
            if gap<.045:
                a,b=evidence(other)
                c,d=evidence(n)
                # Keep genuine close intervals with independent spectral support.
                if c+d<.58*(a+b):break
                if a+b<.58*(c+d):weaker.append(other)
            elif gap>=.08 and other['endTime']-t>.025:
                old,_=evidence(other)
                power,gain=evidence(n)
                if gain>.30*power and old>0:
                    tail=tone_map(y,t+np.array([.025,.05]),np.array([k]),2600)[:,0]
                    if tail.mean(0)@weights/2600<.48*old:tails.append(other)
        else:
            for other in weaker:
                last.pop(other['pitch'])
                other['discard']=True
            for other in tails:
                other['endTime']=t
                other['duration']=t-other['startTime']
            last[p]=n
            result.append(n)
    return [n for n in result if not n.get('discard')]


def trim_run_tails(y,notes):
    """Separate successive steps in a quick line when the new key takes over."""
    line=[n for n in notes if 55<=n['pitch']<=92]
    times=[n['startTime'] for n in line]
    for i in range(1,len(line)):
        a,b=line[i-1:i+1]
        t=b['startTime']
        gap=t-a['startTime']
        if abs(a['pitch']-b['pitch'])!=1 or not .065<=gap<=.21:continue
        if not .025<a['endTime']-t<=.16 or a['duration']>.33:continue
        if i>1 and a['startTime']-times[i-2]<.045:continue
        if i+1<len(line) and times[i+1]-t<.06:continue
        # A chord or a sustained competing voice is not a legato passage.
        recent=line[bisect_left(times,t-.65):bisect_left(times,t+.65)]
        if len(recent)<5 or sum(v['startTime']-u['startTime']<.045 for u,v in zip(recent,recent[1:]))>1:continue
        if any(v is not a and v is not b and v['startTime']<t and v['endTime']>t+.025
               and abs(v['pitch']-a['pitch'])<=6 for v in recent):continue
        # Use higher partials to tell closely spaced fundamentals apart.
        at=np.array([a['startTime']+.025,a['startTime']+.05,t+.035,t+.055])
        levels=tone_map(y,at,np.array([a['pitch'],b['pitch']]),1500)
        before,after=levels[:2].mean(0),levels[2:].mean(0)
        prior=before[0].sum()
        next_level=after[1].sum()
        if min(prior,next_level)<1e-4:continue
        if after[0].sum()>.82*prior or after[0].sum()>.88*next_level:continue
        if before[1].sum()>.86*next_level:continue
        if before[0,1:].sum()>.12*prior and after[0,1:].sum()>.85*before[0,1:].sum():continue
        a['endTime']=t
        a['duration']=gap
    return notes


def shape_dynamics(notes,energy):
    """Use relative attack strength instead of clipping loud keys to one velocity."""
    if not notes or not len(energy):return notes
    levels=[]
    for n in notes:
        i=max(0,round(n['startTime']/DT))
        levels.append(float(energy[i:i+5,n['pitch']-21].max(initial=0)))
    high=float(np.percentile(levels,95))
    if high>1e-6:
        for n,value in zip(notes,levels):
            scale=.55+.39*min(1.,value/high)**.5
            n['velocity']=float(min(n['velocity'],scale*(.7+.3*n['velocity'])))
    return notes


def piano_events(y, raw):
    # On clean piano takes the native template fit is much more reliable
    # than a second, short-window peak search, particularly below middle C.
    if (len(raw)>=40 and not needs_focus(raw)
            and all(n.get('id','').startswith('native-') for n in raw)
            and sum(n['confidence']>=.9 for n in raw)>=.74*len(raw)):
        return clean_attacks(y, raw)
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
        confident = [n['startTime'] for n in source if n['confidence']>.7]
        cursor = 0
        for i in peaks:
            while cursor<len(source) and source[cursor]['startTime']<i*DT-.115:
                cursor+=1
            detected = source[cursor] if cursor<len(source) and source[cursor]['startTime']<=i*DT+.105 else None
            # Short clips can put a key just above the first-pass threshold
            # while the full mix masks it. Require a nearby modeled occurrence
            # and independent partials before admitting such a bass attack.
            repeated=(not detected and 45<=pitch<55 and
                      bisect_left(confident,i*DT+1.5)-bisect_left(confident,i*DT-1.5)>=2)
            if not detected and not repeated and not 55<=pitch<=88:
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
            if repeated:
                frames=tone_map(y,i*DT+np.array([-.09,-.065,.02,.04,.06,.08]),np.array([pitch]),3500)[:,0]
                rise=frames[2:].max(axis=0)-frames[:2].mean(axis=0)
                if rise[0]<.6*frames[:,0].max() or rise[2]<.065*rise[0] or rise[1]<.14*rise[0]:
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
    if needs_focus(raw):
        # A partial of an ensemble bass can look like a new piano key.
        # Recheck ambiguous lower attacks against both sides of the onset.
        weak = [n for n in result if n["pitch"]<60 and n["confidence"]<.72
                and n["id"].startswith("hammer-")]
        rejected = set()
        if weak:
            for n,row in zip(weak,piano_descriptors(y,weak)):
                fundamental, second = row[9:11]
                if fundamental<.20 or (fundamental<.46 and second<.32):
                    rejected.add(n["id"])
        result = [n for n in result if n["id"] not in rejected]
    result = clarify_runs(y,result)
    result = recover_parts(y,result,raw)
    result = refine_phrases(y,result)
    result = restore_registers(y,result,raw)
    bass_releases(y,result)
    octave_releases(y,result)
    result=verify_motifs(y,result)
    return shape_dynamics(trim_run_tails(y,resolve_clashes(y,result)),energy)


def bass_releases(y, notes):
    """Revisit short bass releases with a longer fundamental-period window."""
    following={}
    attacks={}
    for n in notes:
        attacks.setdefault(n['pitch'],[]).append(n['startTime'])
    window=np.hanning(2048)
    samples=np.arange(-1024,1024)
    for n in reversed(notes):
        key=n['pitch']
        stop=min(following.get(key,len(y)/SR), n['endTime']+.16)
        following[key]=n['startTime']
        if key>=60 or n['duration']>.28 or stop-n['endTime']<.03:
            continue
        times=attacks[key]
        start=n['startTime']
        if bisect_left(times,start+1.)-bisect_left(times,start-1.)<2:
            continue
        hz=440*2**((key-69)/12)
        # Demodulate two partials separately, so broadband percussion cannot
        # keep extending a release in the absence of a sustained pitch.
        phase=np.exp(-2j*np.pi*samples[:,None]*hz*np.array([1,2])/SR)*window[:,None]
        centers=np.arange(round((n['startTime']+.03)*SR),int(stop*SR),220)
        positions=centers[:,None]+samples
        frames=y[positions.clip(0,len(y)-1)]*((positions>=0)&(positions<len(y)))
        z=frames@phase
        levels=abs(z)
        onset=centers.searchsorted(round(n['endTime']*SR))
        if onset<3 or onset>=len(z):continue
        ref=levels[:onset].max(0)
        if ref[0]<1e-4:continue
        residual=np.angle(z[1:]*z[:-1].conj()*np.exp(-2j*np.pi*hz*220/SR*np.array([1,2])))
        for i in range(onset,len(z)):
            if levels[i,0]<.23*ref[0] or abs(residual[i-1,0])>.55:
                break
            if levels[i,1]<.14*ref[1] or abs(residual[i-1,1])>.85:
                break
            if levels[i,0]>1.4*levels[i-1,0]:break
            n['endTime']=float(centers[i]/SR)
            n['duration']=n['endTime']-n['startTime']


def rapid_candidates(y,notes):
    """Inspect empty subdivisions in a regular moving treble part above a bass."""
    line=[n for n in notes if 60<=n['pitch']<=88]
    if len(line)<12:return
    periods=np.arange(.072,.156,.0005)
    times=np.array([n['startTime'] for n in line])
    keys=np.array([n['pitch'] for n in line])
    bass=np.array([n['startTime'] for n in notes if n['pitch']<60])
    if len(bass)<3:return
    # Local phrase blocks overlap for context, each attack has one owner.
    for origin in np.arange(0,times[-1]+.1,3.):
        start,stop=times.searchsorted([origin-1.,origin+4.])
        seq=times[start:stop]
        if len(seq)<14 or np.mean(np.diff(seq)<.045)>.24:continue
        if sum((bass>origin-1)&(bass<origin+4))<2:continue
        phase=np.exp(2j*np.pi*(seq-seq[0])[:,None]/periods).mean(axis=0)
        peak=np.argmax(abs(phase))
        step=periods[peak]
        if abs(phase[peak])<.4 or np.median(np.diff(seq))>1.6*step:continue
        first=seq[0]+np.angle(phase[peak])*step/(2*np.pi)
        for t in np.arange(first,seq[-1],step):
            if not origin<=t<origin+3:continue
            idx=times.searchsorted(t)
            if idx==0 or idx>=len(times):continue
            if min(t-times[idx-1],times[idx]-t)<.54*step or times[idx]-times[idx-1]>4.5*step:continue
            nearby=keys[max(0,idx-4):idx+4]
            center=int(np.median(nearby))
            pitches=np.arange(max(60,center-7),min(89,center+8))
            bins=np.rint(440*2**((pitches[:,None]-69)/12)*np.arange(1,6)*4096/SR).astype(int)
            pos=np.rint((t+step*np.array([-.22,.33,.51]))*SR).astype(int)[:,None]+np.arange(-800,800)
            spectrum=abs(rfft(y[pos.clip(0,len(y)-1)]*np.hanning(1600),4096))
            spec=spectrum[:,bins]
            current=spec[1:].mean(0)
            gain=np.maximum(current-.5*spec[0],0)
            scores=(gain**.72).sum(axis=1)
            k=int(scores.argmax())
            p=int(pitches[k])
            if current.max()<=1e-6:
                continue
            ratio=scores[k]/(np.partition(scores,-2)[-2]+1e-6)
            if ratio<1.5 or current[k,0]<.22*current.max() or current[k,0]<.08*spectrum.max():
                continue
            if p in (keys[idx-1],keys[idx]) and spec[0,k,0]>.5*current[k,0]:
                continue
            if p not in nearby and abs(p-center)>4:
                continue
            yield float(t),p,float(min(times[idx],t+step*.89))


def bass_octave_candidates(y,notes):
    """Check low-key attacks at a longer resolution than the initial piano pass."""
    repeats = {}
    for n in notes:
        repeats.setdefault(n['pitch'],[]).append(n['startTime'])
    for n in notes:
        p=n['pitch']-12
        if not 33<=p<45 or n['confidence']<.72 or n['duration']<.085:
            continue
        t=n['startTime']
        times=repeats[n['pitch']]
        if bisect_left(times,t+2.)-bisect_left(times,t-2.)<2:
            continue
        hz=440*2**((p-69)/12)
        ticks=np.rint((t+np.array([-.09,-.06,.04,.07,.10]))*SR).astype(int)
        pos=ticks[:,None]+np.arange(-1600,1600)
        x=abs(rfft(y[pos.clip(0,len(y)-1)]*np.hanning(3200),8192))
        bins=np.rint(np.arange(1,6)*hz*8192/SR).astype(int)
        power=x[:,bins]
        mag=power[2:].max(0)
        rise=np.maximum(mag-power[:2].mean(0),0)/(mag[1]+1e-5)
        # Require a fresh fundamental and independently rising third partial.
        # A lone octave or the fourth partial is insufficient.
        if mag[1]<1e-5 or rise[0]<.15 or rise[1]<.8 or rise[2]<.16 or mag[1]<.22*x.max():
            continue
        if rise[2]>1 or rise[4]>rise[1]:
            continue
        yield t,p,min(n["endTime"],t+.36)


def restore_bass(y,notes,raw):
    """Confirm masked moving bass when the upper part attacks in sync."""
    times={}
    highs=[n['startTime'] for n in notes if 60<=n['pitch']<=88]
    attacks=[n['startTime'] for n in notes]
    window=np.hanning(4000).astype('f')
    offsets=np.arange(-2000,2000)
    phases=np.array([-.09,-.055,.04,.07,.1,.135,.17,.21,.25,.29,.34,.39,.44])
    candidates=[]
    for n in sorted(raw,key=lambda n:n['startTime']):
        t=n['startTime']
        if n['confidence']<.55 or bisect_left(highs,t-.055)==bisect_left(highs,t+.055):continue
        for p in (n['pitch'],n['pitch']+12):
            if not 36<=p<=48 or t-times.get(p,-1)<.12:continue
            times[p]=t
            freq=440*2**((p-69)/12)*8192/SR
            bins=np.rint(freq*np.arange(1,5)).astype(int)
            # The coarse pass may lock to the octave below the key. Require
            # a centered fundamental in three frames plus rising harmonics.
            frames=t+phases
            pos=np.rint(frames*SR).astype(int)[:,None]+offsets
            mag=abs(rfft(y[pos.clip(0,len(y)-1)]*window,8192))
            v=mag[:,bins]
            power=v[2:5].mean(0)
            rise=(power-v[:2].mean(0))/(power[0]+1e-5)
            strength=power[0]/(mag[2:5].mean(0).max()+1e-5)
            if strength<.4 or rise[0]<.45 or rise[1]<.085:continue
            band=mag[2:5,bins[0]-5:bins[0]+6]
            peak_offsets=band.argmax(1)-5
            if max(abs(peak_offsets+bins[0]-freq))>.026*freq or v[5,0]<.54*power[0]:continue
            if rise[2]<.06 and rise[3]<.15:continue
            stop=6
            while stop<len(v) and v[stop,0]>.4*power[0] and v[stop,0]<v[stop-1,0]*1.55:
                stop+=1
            candidates.append((t,p,float(frames[stop-1]+.018)))
    for i,(t,p,end) in enumerate(candidates):
        local=[(s,k) for s,k,_ in candidates[max(0,i-16):i+17] if abs(s-t)<2.8]
        if len(set(k for s,k in local))<3 or sum(k==p for s,k in local)<2:continue
        if not any(abs(s-t)<1.1 and k!=p for s,k in local):continue
        lo,hi=bisect_left(attacks,t-.1),bisect_left(attacks,t+.1)
        if any(abs(p-n['pitch'])<=1 for n in notes[lo:hi]):continue
        if i+1<len(candidates):end=min(end,candidates[i+1][0])
        yield float(t),p,min(end,len(y)/SR)


def restore_pairs(y,notes):
    """Recheck missing chord tones only in recurring simultaneous attacks."""
    line=[n for n in notes if 55<=n['pitch']<=90]
    if len(line)<6:return
    times=np.array([n['startTime'] for n in line])
    pairs={}
    for i,n in enumerate(line):
        t,p=times[i],n['pitch']
        for m in line[i+1:i+9]:
            if m['startTime']-t>.035:break
            k=m['pitch']
            if not 2<=abs(p-k)<=10:continue
            for a,b in ((p,k),(k,p)):
                pairs.setdefault(a,{}).setdefault(b,[]).append(t)
    for i,n in enumerate(line):
        t,p=times[i],n['pitch']
        if p not in pairs:continue
        for k,hits in pairs[p].items():
            a,b=bisect_left(hits,t-4.),bisect_left(hits,t+4.)
            if b-a<2 or min(abs(s-t) for s in hits[a:b])>1.6:continue
            # Nearby keys can explain the same short-window peak.
            if any(abs(m['pitch']-k)<=1 and m['startTime']<t+.085 and m['endTime']>t-.03
                   for m in line[max(0,i-10):i+10]):continue
            levels=tone_map(y,t+np.array([-.065,-.035,.02,.04,.065]),np.array([p,k-1,k,k+1]),1600)
            before=levels[:2,2].mean(0)
            power=levels[2:].mean(0)
            peak=power[2,0]
            if peak<.2*power.max()+1e-5 or peak<1.6*max(power[1,0],power[3,0]):continue
            if peak<1.55*before[0] or power[2,1]<.08*peak:continue
            yield float(t),k,float(min(t+.16,n['endTime']))


def octave_releases(y,notes):
    """Trace paired bass decays through dips in a single partial."""
    by_key={}
    for n in notes:by_key.setdefault(n['pitch'],[]).append(n)
    for p in range(33,45):
        lower=by_key.get(p,[])
        upper=by_key.get(p+12,[])
        if not lower or not upper:continue
        times=[n['startTime'] for n in upper]
        for i,n in enumerate(lower):
            t=n['startTime']
            j=bisect_left(times,t-.045)
            if j>=len(times) or times[j]>t+.045:continue
            high=upper[j]
            stop=min(len(y)/SR,t+.4,lower[i+1]['startTime'] if i+1<len(lower) else np.inf,
                     times[j+1] if j+1<len(times) else np.inf)
            if stop-min(high['endTime'],n['endTime'])<.02:continue
            grid=np.arange(t+.04,stop,.015)
            if len(grid)<7:continue
            body=tone_map(y,grid,np.array([p]),2800)[:,0,:3]
            reference=body[:6].max(0)
            if np.min(reference)<.03*reference.max()+1e-5:continue
            ratio=body/reference
            for m in (n,high):
                first=grid.searchsorted(m['endTime'])
                if first<4:continue
                for k in range(first,len(grid)):
                    if np.count_nonzero(ratio[k]>.23)<2:break
                    if ratio[k,1]<.15 and ratio[k,0]<.4:break
                    if np.count_nonzero(ratio[k]>.2+ratio[k-1]*1.35)>=2:break
                    m['endTime']=float(grid[k])
                    m['duration']=m['endTime']-m['startTime']


def running_voice(y,notes):
    """Interpolate the beat between close attacks, then check actual pitches."""
    line=[n for n in notes if 60<=n['pitch']<=88]
    times=np.array([n['startTime'] for n in line])
    keys=np.array([n['pitch'] for n in line])
    for i in range(1,len(line)):
        gap=times[i]-times[i-1]
        if not .165<gap<.50:continue
        lo,hi=times.searchsorted([times[i]-1.9,times[i]+1.6])
        local=keys[lo:hi]
        if len(local)<18 or np.percentile(local,90)-np.percentile(local,10)>9:continue
        intervals=np.diff(times[lo:hi])
        steps=intervals[(intervals>.072)&(intervals<.15)]
        if len(steps)<.35*len(local):continue
        steady=len(steps)>.60*len(local)
        step=np.median(steps)
        count=round(gap/step)
        if not 2<=count<=5 or abs(gap-count*step)>.43*step:continue
        center=round(np.median(local))
        pitches=np.arange(max(60,center-7),min(89,center+8))
        for t in np.linspace(times[i-1],times[i],count+1)[1:-1]:
            parts=tone_map(y,t+step*np.array([-.76,-.42,.10,.36,.62]),pitches,1500)
            before=parts[:2].mean(0)
            body=parts[2:].mean(0)
            gain=np.maximum(0,body-.75*before)
            scores=gain@np.array([1.,.8,.5,.4,.3])
            k=scores.argmax()
            p=int(pitches[k])
            if not 0<k<len(scores)-1 or (local==p).sum()<2:continue
            peak=body[k,0]
            if peak<max(.2*body.max(),(1.15 if steady else 1.35)*before[k,0],1e-5):continue
            if peak<1.4*max(body[k-1,0],body[k+1,0]):continue
            if scores[k]<(1.07 if steady else 1.24)*np.partition(scores,-2)[-2]:continue
            if any(n['pitch']==p and n['startTime']<t+.90*step and n['endTime']>t-.025 for n in line[lo:hi]):continue
            yield float(t),p,float(min(t+.82*step,times[i]))


def review_octaves(y,notes):
    """Resolve recurring octave images without moving a genuine high voice."""
    times=[n['startTime'] for n in notes]
    candidates={}
    for i,n in enumerate(notes):
        t,p=times[i],n['pitch']
        if not 58<=p<=92 or n['duration']>.32:continue
        a,b=bisect_left(times,t-.065),bisect_left(times,t+.065)
        doubled=any(m['pitch']==p-12 for m in notes[a:b])
        if not doubled and p<72:continue
        frames=t+np.array([-.055,-.03,.02,.05,.08])
        parts=tone_map(y,frames,np.array([p-12,p]),1800)
        sound=parts[2:].mean(0)
        rise=(sound-parts[:2].mean(0))/(sound.max()+1e-6)
        # Tones with strong separate upper harmonics are not simple images.
        if rise[0,0]<.27 or rise[1,0]<.48 or rise[1,3]>.055:continue
        # A recurring doubled octave with a strong fifth partial of the
        # lower key and no independent upper partials is a single voice.
        if (doubled and rise[0,0]>=.48 and rise[0,4]>=.15 and
                max(rise[1,2:])<=.045 and rise[1,1]<=.25):
            action='image'
        elif doubled and rise[1,1]<.19 and rise[0,2]>.07:
            action='overtone'
        elif p>=72 and rise[1,2]<.035 and rise[0,0]>.30:
            action='line'
        else:continue
        candidates.setdefault((p,action),[]).append((i,t,doubled))
    notes=notes.copy()
    removed=set()
    for (p,action),hits in candidates.items():
        stamps=[s for _,s,_ in hits]
        for i,t,doubled in hits:
            if bisect_left(stamps,t+2.5)-bisect_left(stamps,t-2.5)<3:continue
            a,b=bisect_left(times,t-1.5),bisect_left(times,t+1.5)
            near=notes[a:b]
            if action=='line':
                # Only move an isolated leap back into a fast, narrow run.
                line=[n['pitch'] for n in near if p-18<=n['pitch']<=p+5]
                if len(line)<13 or line.count(p-12)<2:continue
                if np.median(line)>p-(5 if doubled else 6) or sum(k>p-3 for k in line)>.23*len(line):continue
                if not doubled:
                    if any(n['pitch']==p-12 and n['startTime']<notes[i]['endTime'] and
                          n['endTime']>t for n in near):continue
                    n=notes[i]
                    fixed=note_event(p-12,t,n['endTime'],n['confidence'])
                    notes[i]=dict(fixed,id=n['id'],velocity=n['velocity'])
                    continue
            elif action=='overtone' and not any(n['pitch']==p-24 for n in near):continue
            removed.add(i)
    return sorted((n for i,n in enumerate(notes) if i not in removed),key=lambda n:(n['startTime'],n['pitch']))


def recurring_bass(y,notes,raw):
    """Find renewed low strikes between other attacks on the same keys."""
    times=[n['startTime'] for n in notes]
    pairs=[]
    keys={}
    for i,n in enumerate(notes):
        p,t=n['pitch'],times[i]
        if 45<=p<=56:
            keys.setdefault(p,[]).append(t)
            if any(m['pitch']==p-12 for m in notes[bisect_left(times,t-.05):bisect_left(times,t+.05)]):
                pairs.append((t,p))
    runs=[s for s,_ in pairs]
    window=np.hanning(3200).astype('f')
    for n in raw:
        t,p=n['startTime'],n['pitch']
        if not 45<=p<=56 or n['confidence']<.8 or n['duration']<.08:continue
        hits=keys.get(p,())
        recent=hits[bisect_left(hits,t-2.7):bisect_left(hits,t+2.7)]
        if not any(abs(s-t)>.3 for s in recent):continue
        nearby=notes[bisect_left(times,t-.145):bisect_left(times,t+.145)]
        present=any(abs(t-v['startTime'])<.06 and v['pitch']==p for v in nearby)
        if any(v['pitch']==p-12 for v in nearby):continue
        same=pairs[bisect_left(runs,t-2.5):bisect_left(runs,t+2.5)]
        in_run=sum(abs(k-p)<=3 for _,k in same)>=2 or any(k==p and abs(t-s)<.75 for s,k in same)
        if present and not in_run:continue
        # A trough can occur well after the previous attack. Measure the
        # rise from this trough and check pitch over multiple frames.
        f=440*2**((p-69)/12)*8192/SR
        frames=t+np.array([-.085,-.05,-.025,.01,.035,.06,.085])
        pos=np.rint(frames*SR).astype(int)[:,None]+np.arange(-1600,1600)
        spec=abs(rfft(y[pos.clip(0,len(y)-1)]*window,8192))
        v=spec[:,np.rint(f*np.arange(1,7)*.5).astype(int)]
        peak=v[3:].max(0)
        rise=(peak-v[:3].min(0))/(peak[1]+1e-5)
        band=round(f)
        offsets=spec[4:,band-4:band+5].argmax(1)-4
        # The true peak may be half an FFT bin away from its sampled bin.
        if max(abs(offsets+band-f))>.028*f+.5 or peak[1]<.45*spec.max() or rise[1]<.7:continue
        if any(.06<t-s<.29 for s in recent):continue
        if not present and rise[3]>.1 and (rise[2]>.12 or rise[5]>.1 or in_run):
            yield t,p,n['endTime']
        if not in_run or rise[3]<.2:continue
        if (rise[0]>.1 and rise[2]>.16) or (rise[0]>.35 and rise[3]>.22 and any(k==p for s,k in same)):
            yield t,p-12,n['endTime']


def motif_candidates(notes):
    """Vote on local repeat delays without using the key being tested as its own anchor."""
    times=np.array([n['startTime'] for n in notes])
    pitches=np.array([n['pitch'] for n in notes])
    by_key={p:times[pitches==p] for p in set(pitches)}
    bass=times[pitches<60]
    for i in range(len(notes)):
        t,p=times[i],int(pitches[i])
        if not (36<=p<=53 or 60<=p<=88):continue
        a,b=times.searchsorted([t-1.15,t+1.15])
        if b-a<12:continue
        diffs=[]
        for j in range(a,b):
            if j==i:continue
            line=by_key[pitches[j]]
            lo,hi=line.searchsorted([times[j]-5.4,times[j]+5.4])
            diffs.extend(line[lo:hi]-times[j])
        shifts=np.array(diffs)
        shifts=shifts[abs(shifts)>.72]
        if not len(shifts):continue
        for sign in [-1,1]:
            ds=shifts[shifts*sign>0]
            if len(ds)<11:continue
            ds.sort()
            votes=ds.searchsorted(ds+.042)-ds.searchsorted(ds-.042)
            k=votes.argmax()
            if votes[k]<max(11,.39*(b-a)):continue
            same=ds[abs(ds-ds[k])<=.042]
            lag=np.median(same)
            s=t+lag
            if s<.08 or s>=times[-1]-.05:continue
            if bisect_left(by_key[p],s-.078)!=bisect_left(by_key[p],s+.078):continue
            if bisect_left(by_key[p],t+2.8)-bisect_left(by_key[p],t-2.8)<2:continue
            if bisect_left(bass,s+1.6)-bisect_left(bass,s-1.6)<3:continue
            yield s,p,len(same),notes[i]['duration']


def alternating_bass(y,notes):
    """Check for an octave response halfway between recurring low attacks."""
    low=[n for n in notes if 33<=n['pitch']<60]
    for i,(n,m) in enumerate(zip(low,low[1:])):
        p=n['pitch']+12
        gap=m['startTime']-n['startTime']
        if not 45<=p<=58 or not .35<=gap<=.84 or abs(n['pitch']-m['pitch'])>5:continue
        t=n['startTime']+.5*gap
        near=low[max(0,i-10):i+11]
        if sum(v['pitch']==p-12 and abs(v['startTime']-t)<5 for v in near)<2:continue
        if sum(abs(w['startTime']-v['startTime']-gap)<.05 for v,w in zip(near,near[1:]))<3:continue
        parts=tone_map(y,t+np.array([-.09,-.05,-.025,0,.03,.06,.09]),np.arange(p-1,p+2),3200)
        peak=parts[3:].max(0)
        level=peak[1,0]
        rise=(peak[1]-parts[:3,1].min(0))/(level+1e-6)
        if level<max(1e-4,1.15*max(peak[0,0],peak[2,0])):continue
        if rise[0]<.4 or max(rise[1:3])<.06 or max(rise[1:])>1.2:continue
        if any(k['pitch']==p and k['endTime']>t-.05 for k in near if k['startTime']<t):continue
        yield 0,t,p,min(.24,gap*.4)


def voicing_candidates(y,notes):
    """Use a recurring voicing as a hypothesis and check each new hammer locally."""
    upper=[n for n in notes if 55<=n['pitch']<=95]
    times=[n['startTime'] for n in upper]
    stacks=[]
    for n in upper:
        t,q=n['startTime'],n['pitch']
        if q<64 or n['duration']>.32:continue
        attack=upper[bisect_left(times,t-.046):bisect_left(times,t+.046)]
        if not any(q<v['pitch']<=q+5 for v in attack):
            stacks.append((t,q,{v['pitch'] for v in attack if q-10<=v['pitch']<=q},n['duration']))
    stamps=[s for s,_,_,_ in stacks]
    window=np.hanning(1440)
    for t,q,keys,duration in stacks:
        if len(keys)>2:continue
        local=stacks[bisect_left(stamps,t-1.6):bisect_left(stamps,t+1.6)]
        nearby=[(abs(s-t),ks) for s,k,ks,_ in local if k==q and abs(s-t)>.14]
        if len(nearby)<3:continue
        chords=[(lag,ks) for lag,ks in nearby if len(ks)==3 and keys.issubset(ks)]
        if not chords:continue
        lag,pitches=min(chords,key=lambda pair:pair[0])
        if lag>1.05:continue
        near=upper[bisect_left(times,t-1.2):bisect_left(times,t+.09)]
        frames=t+np.array([-.07,-.035,-.01,.02,.045,.07,.095])
        pos=np.rint(frames*SR).astype(int)[:,None]+np.arange(-720,720)
        spec=abs(rfft(y[pos.clip(0,len(y)-1)]*window,4096,axis=1))
        for p in sorted(pitches-keys):
            if not 2<=q-p<=10:continue
            if any(abs(v['pitch']-p)<=1 and v['endTime']>t-.04 and
                   (v['pitch']!=p or v['startTime']>t-.17) for v in near):continue
            bins=np.rint(440*2**((p-69)/12)*4096/SR*np.arange(1,4)).astype(int)
            peak=spec[3:,bins].max(axis=0)
            rise=(peak-spec[:3,bins].min(axis=0))/(spec[3:].max()+1e-6)
            side=spec[3:,bins[0]+np.array([-6,6])].max()
            if peak[0]<max(1e-4,1.35*side) or rise[0]<.15 or rise[1]<.005 or rise[2]<.01:continue
            if rise[1]+rise[2]<.03:continue
            yield t,p,len(nearby),min(duration,.12)


def verify_motifs(y,notes):
    """Let a repeat suggest a time, then require a local attack and harmonic support."""
    times=[n['startTime'] for n in notes]
    candidates=list(alternating_bass(y,notes))
    candidates.extend((votes,t,p,d) for t,p,votes,d in voicing_candidates(y,notes))
    for t,p,votes,duration in motif_candidates(notes):
        left=bisect_left(times,t-1.3)
        right=bisect_left(times,t+.11)
        nearby=notes[left:right]
        if any(abs(n['pitch']-p)==1 and n['startTime']<t+.05 and n['endTime']>t for n in nearby):continue
        if any(abs(n['startTime']-t)<.075 and abs(n['pitch']-p) in (12,19) for n in nearby):continue
        if p>=60 and sum(abs(n['startTime']-t)<.045 and n['pitch']>=60 for n in nearby)==1:continue
        held=next((n for n in reversed(nearby) if n['pitch']==p and n['endTime']>t-.015),None)
        if held and t-held['startTime']<.17:continue
        width=1500 if p>=60 else 3200
        power=tone_map(y,t+np.array([-.085,-.055,-.03,.0,.025,.05,.075]),np.arange(p-1,p+2),width)
        body=power[3:].mean(0)
        peak=body[1,0]
        before=power[:3,1,0].min()
        contrast=1.25 if p<60 else 1.35
        if peak<max(1e-4,1.55*before,contrast*max(body[0,0],body[2,0])):continue
        if power[3:5,1,0].max()<peak*.52:continue
        if body[1,1]<.06*peak or body[1,2]>.7*peak:continue
        if power[:2,1,0].mean()>1.25*peak:continue
        # Compensate for the longer bass window when the rise precedes the anchor.
        if p<60 and power[3,1,0]>=.75*peak:t-=.02
        candidates.append((votes,float(t),p,duration))
    if not candidates:return notes
    result=[]
    by_key={}
    for original in notes:
        n=original.copy()
        by_key.setdefault(n['pitch'],[]).append(n)
        result.append(n)
    for votes,t,p,duration in sorted(candidates,reverse=True):
        same=by_key.setdefault(p,[])
        if any(abs(n['startTime']-t)<.078 for n in same):continue
        if any(abs(n['pitch']-p)<=1 and abs(n['startTime']-t)<.06 for n in result[len(notes):]):continue
        end=min(t+min(duration,.22 if p<60 else .12),len(y)/SR,
                min((n['startTime'] for n in same if n['startTime']>t),default=np.inf))
        if end-t<.05:continue
        held=next((n for n in same if n['startTime']<t<n['endTime']),None)
        if held:
            if t-held['startTime']<.17:continue
            held['endTime']=t
            held['duration']=t-held['startTime']
        n=note_event(p,t,end,.66)
        n.update(id=('motif-' if votes else 'alternating-')+str(len(result)),velocity=.53 if p<60 else .6)
        same.append(n)
        result.append(n)
    return sorted(result,key=lambda n:(n['startTime'],n['pitch']))



def masked_octaves(y,notes):
    """Test missing fundamentals only inside repeated, independently confirmed octave pairs."""
    low=[n for n in notes if 33<=n['pitch']<=56]
    times=[n['startTime'] for n in low]
    pairs=[]
    for n in low:
        t,p=n['startTime'],n['pitch']
        if p>=45 and any(m['pitch']==p-12 for m in low[bisect_left(times,t-.05):bisect_left(times,t+.05)]):
            pairs.append((t,p))
    if len(pairs)<3:return
    stamps=[s for s,_ in pairs]
    window=np.hanning(4000).astype('f')
    for n in low:
        t,p=n['startTime'],n['pitch']
        if p<45 or t<.1 or n['duration']<.08:continue
        near=low[bisect_left(times,t-.4):bisect_left(times,t+.15)]
        if any(abs(m['pitch']-(p-12))<=1 and m['endTime']>t-.06 for m in near):continue
        context=pairs[bisect_left(stamps,t-3):bisect_left(stamps,t+3)]
        if sum(abs(p-k)<=3 for _,k in context)<3 or not any(k==p for _,k in context):continue
        f=440*2**((p-81)/12)*8192/SR
        frames=t+np.array([-.09,-.055,-.025,0,.03,.06,.09])
        pos=np.rint(frames*SR).astype(int)[:,None]+np.arange(-2000,2000)
        spec=abs(rfft(y[pos.clip(0,len(y)-1)]*window,8192))
        bins=np.rint(f*np.arange(1,8)).astype(int)
        parts=spec[:,bins]
        level=parts[3:,1].max()
        if level<max(1e-4,.8*spec.max()):continue
        rise=(parts[3:].max(0)-parts[:3].min(0))/level
        if rise[1]<.55 or rise[2]<.08 or rise[3]<.2 or rise[4]<.03:continue
        # Third and fifth harmonics need separate local peaks on several frames.
        odd=spec[4:,bins[[2,4],None]+np.arange(-4,5)]
        ratios=odd[:,:,4]/(np.maximum(odd[:,:,0],odd[:,:,8])+1e-6)
        if np.any(np.median(ratios,axis=0)<1.25):continue
        if np.any(np.median(abs(odd.argmax(2)-4),axis=0)>1):continue
        yield t,p-12,n['endTime']


def restore_registers(y,notes,raw):
    by_key={}
    for n in notes:
        by_key.setdefault(n['pitch'],[]).append(n)
    extra=[]
    def candidates():
        yield from recurring_bass(y,notes,raw)
        yield from masked_octaves(y,sorted(notes+extra,key=lambda n:n['startTime']))

    for t,p,stop in candidates():
        if stop-t<.05 or any(n['startTime']<stop+.012 and n['endTime']>t-.025
                             for n in by_key.get(p,())):continue
        n=note_event(p,float(t),float(stop),.68)
        n.update(id="rebass-"+str(len(extra)),velocity=.51)
        extra.append(n)
        by_key.setdefault(p,[]).append(n)
    checked=review_octaves(y,sorted(notes+extra,key=lambda n:n['startTime']))
    additions=[]
    for t,p,stop in running_voice(y,checked):
        if stop-t<.05:continue
        n=note_event(p,t,stop,.68)
        n.update(id="pulse-gap-"+str(len(additions)),velocity=.6)
        additions.append(n)
    return sorted(checked+additions,key=lambda n:(n['startTime'],n['pitch']))


def recover_parts(y,notes,raw=()):
    """Insert verified attacks only in free space on the same key."""
    occupied = {}
    for n in notes:
        occupied.setdefault(n['pitch'],[]).append(n)
    extra = []
    for candidates in (rapid_candidates(y,notes),bass_octave_candidates(y,notes),
                       low_recheck(y,notes),restore_bass(y,notes,raw),restore_pairs(y,notes)):
        for t,p,stop in candidates:
            if stop-t<.05 or any(a['startTime']<stop+.012 and a['endTime']>t-.025
                                 for a in occupied.get(p,())):
                continue
            n=note_event(p,t,stop,.68)
            n.update(id="recheck-"+str(len(extra)),velocity=.61 if p>=60 else .49)
            occupied.setdefault(p,[]).append(n)
            extra.append(n)
    return sorted(notes+extra,key=lambda n:(n['startTime'],n['pitch']))


def clarify_runs(y, events):
    """Refit fast, regular single-voice phrases on a local pulse grid."""
    if len(events)<12:
        return events
    result = []
    start = 0
    while start<len(events):
        end = start
        while end<len(events):
            n = events[end]
            if not 51<=n["pitch"]<=88 or (end>start and
                    n["startTime"]-events[end-1]["startTime"]>.23):
                break
            if end>=start+2 and n["startTime"]-events[end-2]["startTime"]<.05:
                break
            end += 1
        end = max(end,start+1)
        line = events[start:end]
        if len(line)>=12:
            limit = events[end]["startTime"] if end<len(events) else len(y)/SR
            revised = pulse_line(y,line,limit)
            if not result or revised[0]["startTime"]>=result[-1]["startTime"]:
                line = revised
        result.extend(line)
        start = end
    return result


def pulse_line(y, line, limit):
    times = np.array([n["startTime"] for n in line])
    pitches = np.array([n["pitch"] for n in line])
    if np.percentile(pitches,95)-np.percentile(pitches,5)>14 or np.mean(np.diff(times)<.035)>.12:
        return line
    periods = np.arange(.068,.151,.00025)
    phase = np.exp(2j*np.pi*(times[:160,None]-times[0])/periods).mean(axis=0)
    peak = abs(phase).argmax()
    step = periods[peak]
    if abs(phase[peak])<.41 or abs(np.median(np.diff(times))-step)>.024:
        return line
    first = times[0]+np.angle(phase[peak])*step/(2*np.pi)
    grid = np.arange(first,min(limit-.035,times[-1]+1.4*step),step)
    if len(grid)<.9*len(line) or len(grid)>1.25*len(line):
        return line
    keys = np.arange(51,89)
    bins = np.rint(440*2**((keys[:,None]-69)/12)*np.arange(1,6)*4096/SR).astype(int)
    def harmonics(lag):
        centers = np.rint((grid+lag*step)*SR).astype(int)
        window = np.hanning(1600).astype('f')
        parts = []
        for i in range(0,len(grid),64):
            pos = centers[i:i+64,None]+np.arange(-800,800)
            frames = y[pos.clip(0,len(y)-1)]*((pos>=0)&(pos<len(y)))
            parts.append(abs(rfft(frames*window,4096,axis=1))[:,bins])
        return np.concatenate(parts)
    prior = harmonics(-.16)
    current = harmonics(.46)
    energy = (np.maximum(current-.2*prior,0)**.75).sum(axis=2)
    predicted = keys[energy.argmax(axis=1)]
    strengths = energy.max(axis=1)
    # Only accept a pulse track corroborated by most original attacks.
    indices = np.clip(np.rint((times-first)/step).astype(int),0,len(grid)-1)
    if np.mean(predicted[indices]==pitches)<.66:
        return line
    floor = np.median(strengths)*.28
    center = np.median(pitches)
    velocity = float(np.median([v["velocity"] for v in line]))
    result = []
    for j,(t,p) in enumerate(zip(grid,predicted)):
        nearby = np.flatnonzero(indices==j)
        if len(nearby)>1 and np.ptp(pitches[nearby])>=7 and min(line[k]["confidence"] for k in nearby)>.72:
            result.extend(line[k] for k in nearby)
            continue
        matches = nearby[pitches[nearby]==p]
        if strengths[j]<=floor or (not len(matches) and
                (abs(p-center)>9 or (j and p==predicted[j-1]))):
            result.extend(line[k] for k in nearby)
            continue
        if len(matches):
            n = line[matches[0]]
            onset = max(0,float(.7*t+.3*n["startTime"]))
            stop = min(limit,onset+min(step,max(.55*step,n["duration"])))
            if stop>onset:
                result.append(dict(n,startTime=onset,endTime=stop,duration=stop-onset))
        else:
            onset = max(0,float(t))
            stop = min(limit,onset+step*.92)
            if stop>onset:
                n = note_event(int(p),onset,stop,.72)
                n.update(id='pulse-'+str(line[0]['id'])+'-'+str(j),velocity=velocity)
                result.append(n)
    if not result or any(a["startTime"]>b["startTime"] for a,b in zip(result,result[1:])):
        return line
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
        frames=audio_windows(y[start:stop],width, hop)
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
