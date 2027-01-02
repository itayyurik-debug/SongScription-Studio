"""Select a playable piano reduction from detected source note events."""
from bisect import bisect_left
from itertools import pairwise

from notes import NAMES, note_event


def piano_reduction(voices, source, measures):
    """Recover simultaneous attacks lost by the two monophonic trackers.

    Use the polyphonic detections for evidence, keeping the top line separately
    playable by a single wind instrument. Only quantize brisk, regular bars.
    """
    times=[n['startTime'] for n in source]
    if not measures:return voices
    starts=[m['startTime'] for m in measures]
    regular=[m['bpm']>=180 and not m['partial'] and m['timeSignature']['denominator']==4
             for m in measures]
    if not any(regular):return voices
    groups=[[] for _ in measures]
    for n in voices:
        i=max(0,bisect_left(starts,n['startTime']+1e-7)-1)
        if (i+1<len(starts) and regular[i] and regular[i+1]
                and starts[i+1]-n['startTime']<.048):
            i+=1
        groups[i].append(n)
    result=[]
    for index,(bar,group) in enumerate(zip(measures,groups)):
        a,b=bar['startTime'],bar['endTime']
        count=bar['timeSignature']['numerator']*2
        if not regular[index]:
            result.extend(group)
            continue
        step=(b-a)/count
        def slot(n):
            return max(0,min(count-1,round((n['startTime']-a)/step)))
        raw=source[bisect_left(times,a-.048):bisect_left(times,b-.048)]
        lead={}
        bass={}
        for n in group:
            line=lead if n['part']=='melody' else bass
            k=slot(n)
            if k not in line or n['confidence']>line[k]['confidence']:
                line[k]=n
        if lead:
            # A clear key in the original fit may be missing at a voice change.
            for n in raw:
                k=slot(n)
                if k in lead or n['confidence']<.75 or n['duration']<.07:continue
                if not 58<=n['pitch']<=84:continue
                near=min(lead,key=lambda j:abs(k-j))
                if abs(lead[near]['pitch']-n['pitch'])>8:continue
                if any(abs(j-k)==1 and lead[j]['pitch']==n['pitch'] for j in lead):continue
                if any(j<k and v['endTime']>a+(k+.4)*step for j,v in lead.items()):continue
                lead[k]=dict(n,part='melody')
        # Restore an independently struck lower octave only in a doubled line.
        doubles={}
        for k,n in lead.items():
            for m in raw:
                if slot(m)==k and n['pitch']-m['pitch']==12 and m['confidence']>.58:
                    doubles[k]=dict(m,part='accompaniment')
        if doubles and len(bass)<=1 and len(doubles)*2>=len(lead):
            bass=doubles
        elif len(doubles)==1 and not bass and len(lead)>=3:
            # Sparse doubling, followed by a confirmed octave passage.
            upcoming=source[bisect_left(times,b-.048):bisect_left(times,b+2*(b-a))]
            pairs=sum(any(abs(z['startTime']-m['startTime'])<.05 and
                          z['pitch']==m['pitch']+12 for z in upcoming)
                      for m in upcoming if 45<=m['pitch']<60)
            if pairs>=3:
                for k,n in lead.items():
                    if k in doubles:continue
                    lower=note_event(n['pitch']-12,n['startTime'],n['endTime'],.55)
                    lower.update(part='accompaniment',id='answer-'+n['id'],velocity=n['velocity']*.65)
                    doubles[k]=lower
                bass=doubles
        chord=bar['chords'][0] if len(bar['chords'])==1 else None
        tones=set()
        if bass is not doubles and chord and chord['root'] in NAMES and chord['quality'] in ('','m','7','m7') and bass:
            root=NAMES.index(chord['root'])
            tones={root,(root+(3 if chord['quality'].startswith('m') else 4))%12,(root+7)%12}
            if 0 not in bass and 1 in bass and bass[1]['pitch']%12==root and 0 in lead:
                bass[0]=bass.pop(1)
            last=count-1
            if 0 in bass and last in bass and len(bass)==2:
                interval=(bass[last]['pitch']-bass[0]['pitch'])%12
                if interval==7 and bass[last]['duration']>=step:
                    bass[last-1]=bass.pop(last)
                elif interval in (1,11) and bass[0]['duration']>=(count-1)*step:
                    # A pickup to the following bass note should not interrupt
                    # the sustain already tracked across almost the whole bar.
                    del bass[last]
            if len(bass)>1:
                for k in sorted(bass)[1:]:
                    if k-1 in bass and bass[k]['pitch']==bass[k-1]['pitch']:
                        del bass[k]
            # Stabilize the register when the bass walks down to a fifth.
            if 0 in bass and bass[0]['pitch']%12==root and bass[0]['pitch']>=47:
                n=bass[0]
                if len(bass)==1 or any(z['pitch']==n['pitch']-5 for z in bass.values()):
                    bass[0]=dict(n,**note_event(n['pitch']-12,n['startTime'],n['endTime'],n['confidence']))
                    bass[0]['velocity']=n['velocity']
            # A tracker can hold a single pitch over a repeated arpeggio.
            # Use two earlier statements only when their rhythm, endpoints
            # and intervening chord tone agree and the tone is in this bar.
            if len(lead)>=3 and len({z['pitch'] for z in lead.values()})==1:
                occupied=sorted(lead)
                pitch=lead[occupied[0]]['pitch']
                votes={}
                for prior in groups[max(0,index-16):index]:
                    phrase=tuple(z['pitch'] for z in prior if z['part']=='melody')
                    if len(phrase)==len(lead) and phrase[0]==phrase[-1]==pitch:
                        votes[phrase]=votes.get(phrase,0)+1
                for phrase,frequency in sorted(votes.items(),key=lambda x:-x[1]):
                    if frequency<2:break
                    if any(p%12 not in tones or abs(p-pitch)>7 for p in phrase):continue
                    for k,p in zip(occupied,phrase):
                        if p!=pitch and any(m['pitch']%12==p%12 for m in raw+list(bass.values())):
                            v=lead[k]
                            lead[k]=dict(v,**note_event(p,v['startTime'],v['endTime'],.6))
                    break
        shaped=[]
        for line in (lead,bass):
            order=sorted(line)
            for k,next_k in zip(order,order[1:]+[count]):
                n=line[k]
                start=a+k*step
                span=next_k-k
                length=max(1,round(n['duration']/step))
                if span<=2 or (span<=4 and length>=span-1):
                    length=span
                if (line is bass and bass is not doubles and tones and k==0 and
                        n['pitch']%12 in tones and len(lead)>=2 and length>=2):
                    length=span
                stop=min(b,a+(k+min(span,length))*step)
                v=dict(n,startTime=start,endTime=stop,duration=stop-start,
                       detached=bool(n['duration']<(stop-start)*.73),reduced=True)
                shaped.append(v)
                if line is not lead or bass is doubles:continue
                # The inner voice shares the top note's rhythm and articulation.
                inner=[m for m in raw if slot(m)==k and m['confidence']>=.42
                       and 3<=n['pitch']-m['pitch']<=10 and m['pitch']>=54
                       and all(abs(z['pitch']-m['pitch'])>2 for z in bass.values())]
                candidates=[m['pitch'] for m in inner if not tones or m['pitch']%12 in tones
                            or n['pitch']%12 not in tones]
                if not candidates and tones and n['pitch']%12 in tones and len(lead)>=2 and span>=2:
                    # A compact harmony under a stable melody. Choose only a
                    # chord member heard elsewhere in this phrase.
                    context=source[bisect_left(times,a-4):bisect_left(times,b+4)]
                    heard={m['pitch']%12 for m in context if m['confidence']>=.45}
                    candidates=[n['pitch']-d for d in (9,8,7,5,4,3)
                                if n['pitch']-d>=54 and (n['pitch']-d)%12 in tones
                                and (n['pitch']-d)%12 in heard]
                if not candidates:continue
                p=candidates[0]
                tone=note_event(p,start,stop,.65)
                tone.update(id='voicing-'+str(n['id']),part='accompaniment',upperVoice=True,
                            velocity=.72*n['velocity'],detached=v['detached'],reduced=True)
                shaped.append(tone)
        result.extend(shaped)
    return sorted(result,key=lambda n:n['startTime'])


def attack_groups(notes):
    groups = []
    for note in notes:
        if not groups or note["startTime"] > groups[-1][0]["startTime"] + .035:
            groups.append([])
        groups[-1].append(note)
    return groups


def melody_transition(previous, note):
    if previous["id"] == note["id"]:
        return .44
    gap = max(0, note["startTime"] - previous["endTime"])
    distance = abs(note["pitch"] - previous["pitch"])
    return -min(1.8, max(0, distance - 4) * .10) * max(0, 1 - gap / .45)


def reject_octave_artifacts(groups):
    """Drop weak octave copies that start during a stronger lower note."""
    recent = {}
    rejected = {}
    for group in groups:
        attacks = []
        for note in group:
            pitch, start, end = note["pitch"], note["startTime"], note["endTime"]
            lower = recent.get(pitch - 12)
            previous = rejected.get(pitch)
            delay = start - lower["startTime"] if lower else 0
            retrigger = previous is not None and abs(start - previous["endTime"]) < .035
            if (lower and 0 <= delay < .20 and (delay > .022 or retrigger)
                    and lower["endTime"] > start + .015
                    and abs(lower["endTime"] - end) < .25
                    and note["confidence"] < lower["confidence"] * .65):
                rejected[pitch] = note
            else:
                attacks.append(note)
            recent[pitch] = note
        if attacks:
            yield attacks


def select_melody(groups):
    active = {}
    previous = []
    trail = []
    for attacks in reject_octave_artifacts(groups):
        start = attacks[0]["startTime"]
        highest = max(note["pitch"] for note in attacks)
        active = {key: note for key, note in active.items() if note["endTime"] > start}
        held = [note for note in active.values()
                if note["pitch"] >= highest + 3 and note["endTime"] > start + .045]
        candidates = attacks + held
        top = max(note["pitch"] for note in candidates)
        layer = []
        for note in candidates:
            register = min(1.8, (top - note["pitch"]) * .075)
            octave_double = len(attacks) == 2 and any(
                0 < note["pitch"] - lower["pitch"] <= 24
                and (note["pitch"] - lower["pitch"]) % 12 == 0
                and lower["confidence"] > note["confidence"] * .75
                for lower in attacks
            )
            score = (note["confidence"] + min(note["duration"], .30) * 1.1 - register
                     - 1.05 * octave_double
                     + (.5 if note["startTime"] >= start else 0))
            if previous:
                advance, parent = max((value + melody_transition(prior, note), index)
                                      for index, (prior, value, _) in enumerate(previous))
                score += advance
            else:
                parent = None
            layer.append((note, score, parent))
        trail.append(layer)
        previous = layer
        active.update((note["id"], note) for note in attacks)
    if not trail:
        return set()

    index = max(range(len(previous)), key=lambda i: previous[i][1])
    path = []
    for layer in reversed(trail):
        note, _, index = layer[index]
        path.append(note)
    path.reverse()

    # Short, low attacks between closely spaced lead notes can occur in the
    # lead's rests. Only remove them where both surrounding attacks are polyphonic.
    polyphonic = {note["id"] for group in groups if len(group) > 1 for note in group}
    anchors = [i for i, note in enumerate(path) if note["id"] in polyphonic]
    fills = set()
    for left, right in pairwise(anchors):
        first, last = path[left], path[right]
        if last["startTime"] - first["startTime"] > .75:
            continue
        lowest_lead = min(first["pitch"], last["pitch"])
        for note in path[left+1:right]:
            if note["pitch"] <= lowest_lead - 8 and note["duration"] <= .14:
                fills.add(note["id"])
    if anchors:
        final_anchor = anchors[-1]
        last = path[final_anchor]
        for note, following in pairwise(path[final_anchor + 1:]):
            if note["startTime"] > last["endTime"] + .08:
                break
            if (note["pitch"] <= last["pitch"] - 8 and note["duration"] <= .14
                    and following["startTime"] > note["endTime"] + .20):
                fills.add(note["id"])
    return {note["id"] for note in path} - fills


def overlaps(first, second):
    return (first["startTime"] < second["endTime"]
            and second["startTime"] < first["endTime"])


def select_support(notes, melody, measures):
    support = set()
    active_lead, active_bass, active_inner = [], [], []
    cursor = 0
    for measure in measures:
        chords = iter(measure["chords"])
        chord = next(chords, None)
        for left, right in pairwise(measure["beatTimes"]):
            while chord and chord["endTime"] <= left:
                chord = next(chords, None)
            color = None
            if chord and chord["root"]:
                quality = chord["quality"]
                third = 5 if quality == "sus4" else 3 if quality in ("m", "m7", "m9", "dim") else 4
                color = (NAMES.index(chord["root"]) + third) % 12

            beat = []
            while cursor < len(notes) and notes[cursor]["startTime"] < right:
                beat.append(notes[cursor])
                cursor += 1
            active_lead = [note for note in active_lead if note["endTime"] > left]
            active_lead.extend(note for note in beat if note["id"] in melody)
            active_bass = [note for note in active_bass if note["endTime"] > left]
            active_inner = [note for note in active_inner if note["endTime"] > left]
            span = right - left
            candidates = []
            for note in beat:
                if note["id"] in melody:
                    continue
                concurrent = [lead for lead in active_lead if overlaps(lead, note)]
                # Keep a supported bass line through rests in the right hand.
                ceiling = min((lead["pitch"] for lead in (concurrent or active_lead)), default=58)
                if not active_lead and (note["pitch"]>53 or note["confidence"]<.55):
                    continue
                distance = max(0, note["startTime"] - left) / span
                length = note["duration"] / span
                score = note["confidence"] + min(length, 1) * .7 - distance * .65
                candidates.append((note, ceiling, length, distance, score))

            basses = [(score - (note["pitch"] - 21) * .027, note)
                      for note, ceiling, length, distance, score in candidates
                      if note["pitch"] <= ceiling - 5 and (distance <= .35 or length >= .5)
                      and not any(overlaps(note, bass) for bass in active_bass)
                      and not any(overlaps(note, inner) and note["pitch"] >= inner["pitch"] - 2
                                  for inner in active_inner)]
            if basses:
                _, bass = max(basses, key=lambda item: item[0])
                support.add(bass["id"])
                active_bass.append(bass)

            inner_tones = []
            for note, ceiling, _, _, score in candidates:
                if (note["id"] in support or note["pitch"] > ceiling - 2
                        or note["duration"] < min(.14, span * .35)
                        or any(overlaps(note, inner) for inner in active_inner)):
                    continue
                pitch_class = note["pitch"] % 12
                if any(overlaps(note, bass) and (note["pitch"] <= bass["pitch"] + 2
                                                or pitch_class == bass["pitch"] % 12)
                       for bass in active_bass):
                    continue
                if any(overlaps(note, lead) and pitch_class == lead["pitch"] % 12
                       for lead in active_lead):
                    continue
                inner_tones.append((score + .30 * (pitch_class == color), note))
            if inner_tones:
                _, inner = max(inner_tones, key=lambda item: item[0])
                support.add(inner["id"])
                active_inner.append(inner)
    return support


def simplify_line(line, measures):
    """Collapse likely detector retriggers and weak interruptions of sustained notes."""
    beat_times = sorted({time for bar in measures for time in bar["beatTimes"]})
    if len(beat_times) < 2:
        return line
    simplified = []
    index = 0
    while index < len(line):
        note = line[index]
        at = note["startTime"]
        beat = min(len(beat_times) - 1, max(1, bisect_left(beat_times, at)))
        left, right = beat_times[beat - 1:beat + 1]
        span = right - left
        phase = (at - left) / span
        off_grid = abs(phase * 2 - round(phase * 2)) > .18
        prior = simplified[-1] if simplified else None
        following = line[index + 1] if index + 1 < len(line) else None
        if prior:
            gap = at - prior["endTime"]
            weak = note["confidence"] < prior["confidence"] * .85
            close = gap < .12 * span
            interruption = (prior["endTime"] >= note["endTime"] and off_grid and weak
                            and note["duration"] < span * .22)
            isolated_jump = (following and off_grid and weak and close
                             and note["duration"] < span * .24
                             and following["startTime"] - note["endTime"] < span * .18
                             and note["confidence"] < following["confidence"] * .85
                             and min(prior["duration"], following["duration"]) > note["duration"] * 2.25
                             and abs(prior["pitch"] - following["pitch"]) <= 4
                             and min(abs(note["pitch"] - neighbor["pitch"])
                                     for neighbor in (prior, following)) >= 7)
            if interruption or isolated_jump:
                index += 1
                continue
            retrigger = (note["pitch"] == prior["pitch"] and close and weak
                         and (gap < -.045 or off_grid))
            returns = (following and note["duration"] < span * .24
                       and following["pitch"] == prior["pitch"]
                       and following["startTime"] - note["endTime"] < span * .14
                       and (prior["endTime"] >= following["startTime"]
                            or prior["duration"] > span * .50)
                       and abs(prior["pitch"] - note["pitch"]) <= 3
                       and (off_grid or prior["endTime"] > at + note["duration"])
                       and weak and close)
            if retrigger or returns:
                final = following if returns else note
                end = max(prior["endTime"], final["endTime"])
                simplified[-1] = dict(prior, endTime=end, duration=end - prior["startTime"])
                index += 2 if returns else 1
                continue
        simplified.append(note)
        index += 1
    return simplified


def lead_notes(notes, selected=None, measures=None):
    """Return a monophonic preview of the selected melody."""
    if selected is None:
        selected = select_melody(attack_groups(notes))
    line = [note for note in notes if note["id"] in selected]
    if measures:
        line = simplify_line(line, measures)
    result = []
    for index, note in enumerate(line):
        end = note["endTime"]
        if index+1 < len(line):
            end = min(end, line[index+1]["startTime"])
        if end > note["startTime"]:
            result.append(dict(note, part="melody", endTime=end, duration=end-note["startTime"]))
    return result


def arrange_notes(notes, measures, melody=None):
    """Return the playable lead and a thin accompaniment in onset order."""
    if melody is None:
        melody = select_melody(attack_groups(notes))
    lead = {note["id"]: note for note in lead_notes(notes, melody, measures)}
    candidates = [lead.get(note["id"], note) for note in notes
                  if note["id"] in lead or note["id"] not in melody]
    support = select_support(candidates, lead, measures)
    return [lead[note["id"]] if note["id"] in lead else dict(note, part="accompaniment")
            for note in candidates if note["id"] in lead or note["id"] in support]
