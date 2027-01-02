"""Build a variable pulse grid. Tempo always denotes quarter notes per minute."""
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import correlate, find_peaks
from notes import audio_windows, SR

GROUPS = {"5/4":[3,2], "7/4":[4,3], "5/8":[3,2], "6/8":[3,3], "7/8":[2,2,3],
          "8/8":[3,3,2], "9/8":[3,3,3], "10/8":[3,3,2,2], "11/8":[3,3,3,2],
          "12/8":[3,3,3,3], "13/8":[3,3,3,2,2], "15/8":[3]*5}


def signature(label, grouping=None):
    n, d = map(int, label.split("/"))
    groups = grouping or GROUPS.get(label, [n])
    if not (1 <= n <= 64 and d in (1,2,4,8,16,32) and sum(groups) == n and min(groups) > 0):
        raise ValueError("Invalid meter or grouping")
    return dict(numerator=n, denominator=d, grouping=groups, label=label)


def attacks(y, include_flux=False):
    hop, size = 220, 1024
    frames = audio_windows(np.pad(y, size//2), size, hop)
    prev = np.zeros(size//2+1)
    flux = []
    low_flux = []
    for i in range(0, len(frames), 256):
        mag = np.abs(np.fft.rfft(frames[i:i+256]*np.hanning(size), axis=1))**.6
        change = np.maximum(0, np.diff(mag, axis=0, prepend=prev[None]))
        flux.extend(change.sum(axis=1))
        if include_flux:
            low_flux.extend(change[:, :16].sum(axis=1))
        prev = mag[-1]
    flux = np.array(flux)
    peaks = find_peaks(flux, distance=7, prominence=max(np.percentile(flux, 95)*.24, flux.max()*.055))[0]
    times = peaks * hop / SR
    # A quiet introduction can be far below the loudest single sample.
    # Require sustained frame energy so background noise or a stray click
    # does not become the starting point.
    frame_count = len(y) // hop
    frames = y[:frame_count * hop].reshape(-1, hop)
    energy = np.einsum("ij,ij->i", frames, frames)
    audible = energy > energy.max(initial=0) * .018 ** 2
    sustained = np.flatnonzero(audible[:-2] & audible[1:-1] & audible[2:])
    first = int(np.argmax(np.abs(y) > np.max(np.abs(y)) * .045))
    if len(sustained):
        first = min(first, int(sustained[0]) * hop)
    first /= SR
    mask = times > first+.07
    result = (np.r_[first, times[mask]], np.r_[max(flux[:4].max(), np.max(flux)*.5), flux[peaks[mask]]])
    if include_flux:
        return (*result, np.array([low_flux, flux - low_flux]), hop / SR)
    return result


def opening_meter(period, flux, hop):
    """Compare recurring accents before committing to an ambiguous opening bar."""
    widths = np.arange(4, 17)
    votes = []
    for at in (0, 4, 8, 12):
        sample = flux[:, round(at / hop):round((at + 10) / hop)]
        if sample.shape[1] * hop < 7:
            continue
        centered = sample - gaussian_filter1d(sample, .20 / hop, axis=1)
        rhythm = []
        for band in centered:
            corr = correlate(band, band, method="fft")[len(band) - 1:]
            corr = gaussian_filter1d(corr, .02 / hop) / max(1e-8, corr[0])
            rhythm.append([corr[round(.95 * width * period / (2 * hop)):
                                round(1.05 * width * period / (2 * hop)) + 1].max(initial=0)
                           for width in widths])
        scores = .55 * np.array(rhythm[0]) + .45 * np.array(rhythm[1])
        winner = int(np.argmax(scores))
        score = scores[winner]
        if score >= .14 and score - scores[widths == 8][0] >= .065:
            votes.append(int(widths[winner]))
    if len(votes) >= 3 and all(vote == votes[0] for vote in votes):
        width = votes[0]
        return f"{width // 2}/4" if width % 2 == 0 else f"{width}/8"
    return "4/4"


def pulse(times, prev):
    # Vote for a pulse using pairwise attack distances including subdivisions.
    if len(times) < 4:
        return prev
    periods = 60 / np.arange(55, 201, .5)
    dist = np.concatenate([times[k:]-times[:-k] for k in range(1,min(6,len(times)))])
    ratio = dist[:,None]/periods
    error = np.abs(ratio - np.rint(ratio))
    votes = np.exp(-.5*(error/.064)**2) * np.where(np.rint(ratio)==1, 1.6, 1)
    scores = votes.mean(axis=0) + .10*np.exp(-((periods-prev)/.075)**2)
    best = np.argmax(scores)
    return float(periods[best]) if scores[best] > .32 else prev


def regular_pulse(times):
    gaps = np.diff(times)
    if len(gaps) < 3:
        return None
    period = float(np.median(gaps))
    if .305 <= period <= 1.1 and np.max(np.abs(gaps-period)) < min(.045, period*.09):
        # End-to-end spacing averages the onset detector's frame quantization.
        return float((times[-1]-times[0])/len(gaps))
    return None


def stable_pulse(times, previous, initial):
    first = regular_pulse(times[:5])
    second = regular_pulse(times[4:9])
    if first is not None and second is not None and abs(first-second) < first*.045:
        candidate = (first+second)/2
    elif initial:
        candidate = first if first is not None else pulse(times, previous)
    else:
        if len(times) < 16:
            return previous
        windows = (times[:6], times[5:11], times[10:16], times[:24])
        proposals = np.array([pulse(window, previous) for window in windows])
        candidate = float(np.median(proposals))
        if np.max(np.abs(proposals-candidate)) > candidate*.04:
            return previous
    # A busier subdivision can briefly become more prominent than the beat.
    ratio = max(candidate, previous) / min(candidate, previous)
    if not initial and ratio > 1.25:
        return previous
    threshold = .045 if first is None or second is None else .035
    return candidate if initial or abs(candidate-previous) > previous*threshold else previous


def shifted_pulse(t, times, previous):
    """Confirm a new subdivision grid against the current bar's first attacks."""
    if len(times) < 12:
        return previous
    proposal = pulse(times, previous)
    proposal = min((proposal / 2, proposal, proposal * 2),
                   key=lambda value: abs(np.log(value / previous)))
    if not .055 < abs(proposal / previous - 1) < .24:
        return previous
    phase = (times[:16] - t) * 2
    candidates = np.r_[previous, proposal * np.linspace(.985, 1.015, 13)]
    positions = phase[:, None] / candidates
    fit = np.exp(-.5 * ((positions - np.rint(positions)) / .14) ** 2)
    first, following = fit[:6].mean(axis=0), fit[6:].mean(axis=0)
    joint = np.minimum(first, following)
    best = int(np.argmax(joint))
    if best and joint[best] > .68 and min(first[best] - first[0], following[best] - following[0]) > .24:
        return float(candidates[best])
    return previous


def regular_accent_meter(accents, previous):
    """Compare phase-consistent triple and quadruple accents across several bars."""
    evidence = {}
    for width, label in ((6, "3/4"), (8, "4/4")):
        rows = accents[:len(accents) // width * width].reshape(-1, width)
        # The first attack is seeded for silence detection and the last row
        # can be incomplete. Neither should vote for a downbeat.
        rows = rows[1:-1, ::2]
        if len(rows) < 4:
            continue
        downs = rows[:, 0]
        others = rows[:, 1:].max(axis=1)
        advantage = (downs - others) / np.maximum(np.maximum(downs, others), 1e-6)
        if np.count_nonzero(advantage > .08) < len(rows) * .75:
            continue
        evidence[label] = np.median(advantage)
    if evidence:
        label = max(evidence, key=evidence.get)
        if evidence[label] >= .14 and evidence[label] > evidence.get(previous, 0) + .10:
            return label
    return previous


def infer_meter(t, period, times, levels, prev):
    # Compare repeated downbeat accents on a local eighth-note grid.
    if len(times) < 6:
        return prev
    indices = np.rint((times-t)*2/period).astype(int)
    valid = np.abs((times-t)*2/period - indices) < .22
    if valid.sum() < 6:
        return prev
    accents = np.zeros(max(1, indices.max()+1))
    np.maximum.at(accents, indices[valid], levels[valid])
    if len(accents) < 16:
        return prev
    # Strong, regularly spaced accents take precedence over a multiple
    # of their period (e.g. three 5/8 bars also fit one 15/8).
    strong = np.flatnonzero(accents > 1.62*np.median(accents[accents>0]))
    if len(strong)>=3 and strong[0]==0 and 4<=strong[1]<=32:
        width = int(strong[1])
        if strong[2] == 2*width:
            return meter_label(width, accents)
    scores = {}
    for width in range(4, 33):
        down = accents[::width]
        if len(down) < 3 or np.count_nonzero(down) < len(down)*.8:
            continue
        others = accents[(np.arange(len(accents)) % width != 0) & (accents > 0)]
        if not len(others):
            continue
        contrast = (np.percentile(down, 20)-np.percentile(others, 80)) / max(1e-6, accents.max())
        scores[width] = contrast - .006 * width + (.07 if meter_label(width, accents)==prev else 0)
    if not scores or max(scores.values()) < .14:
        return regular_accent_meter(accents, prev)
    return meter_label(max(scores, key=scores.get), accents)


def meter_label(width, accents):
    if width == 6:
        middle = accents[3::6]
        simple = np.r_[accents[2::6], accents[4::6]]
        if len(middle) and len(simple) and np.median(middle) > np.median(simple)*1.22:
            return "6/8"
    return f"{width//2}/4" if width % 2 == 0 else f"{width}/8"


def infer_grouping(meter, t, period, times, levels):
    n, d = map(int, meter.split("/"))
    if d < 8 or n < 5:
        return None
    unit = period*4/d
    phase = (times-t)/unit
    usable = np.abs(phase-np.rint(phase)) < .22
    if usable.sum() < n*2:
        return None
    bins = np.rint(phase[usable]).astype(int) % n
    accents = np.bincount(bins, weights=levels[usable], minlength=n)/np.maximum(1,np.bincount(bins,minlength=n))
    # Compare rotations of the customary two- and three-beat groupings.
    default = GROUPS.get(meter, [n])
    variants = [default[i:]+default[:i] for i in range(len(default))]
    if not (accents.max() > 1.2*np.median(accents)):
        return default
    return max(variants, key=lambda g:sum(accents[np.cumsum([0]+g[:-1])]))


def arranged_pulse(bars, onsets, changes):
    """Prefer two fast triple bars to one busy bar only for a sustained pulse.

    Preserve the detected downbeats and segment boundaries. Never reinterpret
    a user-specified tempo, including a tempo inherited by later changes.
    """
    if any(c.get('bpm') for c in changes):
        return bars
    result=[]
    i=0
    times=np.asarray(onsets)
    while i<len(bars):
        first=bars[i]
        if first['ts']['label']!='3/4' or not 90<=first['bpm']<=125:
            result.append(first)
            i+=1
            continue
        j=i+1
        while (j<len(bars) and bars[j]['ts']==first['ts'] and
               abs(bars[j]['bpm']/first['bpm']-1)<.045):
            j+=1
        dense=syncopated=0
        for bar in bars[i:min(j,i+10)]:
            a,b=bar['ticks'][0],bar['ticks'][-1]
            if bar['partial']:continue
            lo,hi=times.searchsorted([a-.04,b-.04])
            position=(times[lo:hi]-a)*12/(b-a)
            slots=set(np.rint(position[abs(position-np.rint(position))<.28]).astype(int))
            dense+=len(slots)>=5 and len(slots & {2,6,10})>=2
            syncopated+=len(slots & {1,3,5,7,9,11})>=2
        double=dense>=3 and syncopated>=2
        for bar in bars[i:j]:
            if not double:
                result.append(bar)
                continue
            a,b=bar['ticks'][0],bar['ticks'][-1]
            half=(b-a)/2 if not bar['partial'] else 90/bar['bpm']
            for start in (a,a+half):
                if b-start<1e-6:continue
                stop=min(start+half,b)
                ticks=[float(x) for x in np.linspace(start,start+half,4)[:-1] if x<stop-1e-6]+[stop]
                result.append(dict(bar,ticks=ticks,bpm=2*bar['bpm'],partial=stop-start<half-.001))
        i=j
    return result


def timeline(y, changes):
    times, levels, flux, flux_hop = attacks(y, include_flux=True)
    duration = len(y) / SR
    start = times[0] if times[0] > .06 else 0.
    period, meter = .5, "4/4"
    bars = []
    settings = dict(bpm=0, meter="auto", grouping=[], key="auto")
    for change, following in zip(changes, changes[1:]+[dict(at=duration)]):
        settings.update(change)
        t, end = float(change["at"]), min(following["at"], duration)
        if t == 0 and start < end:
            t = float(start)
        if t >= end:
            raise ValueError("Place each change inside the recording, in chronological order.")
        initial = True
        while t < end-1e-6:
            left, right = times.searchsorted([t-.06, min(end, t+max(7,period*22))])
            window = slice(left,right)
            local = times[window]
            if settings["bpm"]:
                period = 60/settings["bpm"]
            else:
                previous_period = period
                period = stable_pulse(local, previous_period, initial)
                if not initial and period == previous_period:
                    period = shifted_pulse(t, local, previous_period)
            meter = settings["meter"]
            if meter == "auto":
                previous = bars[-1]["ts"]["label"] if bars else "4/4"
                meter = infer_meter(t, period, local, levels[window], previous)
                if initial and meter == "4/4":
                    origin = round(t / flux_hop)
                    limit = round(end / flux_hop)
                    meter = opening_meter(period, flux[:, origin:limit], flux_hop)
                if not initial and meter != previous:
                    candidate = signature(meter)
                    next_bar = t + period*4*candidate["numerator"]/candidate["denominator"]
                    remaining = local >= next_bar-.06
                    if infer_meter(next_bar, period, local[remaining], levels[window][remaining], previous) != meter:
                        meter = previous
            ts = signature(meter, settings["grouping"] or infer_grouping(meter,t,period,local,levels[window]))
            unit = period*4/ts["denominator"]
            stop = min(end, t + unit*ts["numerator"])
            if not settings["bpm"] and stop < end and len(local) and stop-t > .1:
                nearest = local[np.argmin(np.abs(local-stop))]
                if abs(nearest-stop) < min(.08, unit*.19):
                    stop = float(nearest)
            if end-stop < min(.08, unit*.24):
                stop = end
            span = unit*ts["numerator"]
            if abs(stop-t-span) < unit*.25:
                grid = np.linspace(t, stop, ts["numerator"]+1).tolist()
            else:
                grid = [*map(float, np.arange(t,stop-.001,unit)),stop]
                if len(grid)<2:
                    grid = [t, stop]
            bars.append(dict(ts=ts, ticks=grid, bpm=settings["bpm"] or round(60/period,1),
                             key=settings["key"], partial=bool(abs(stop-t-span) >= unit*.25)))
            t = stop
            initial = False
    return bars, times.tolist()
