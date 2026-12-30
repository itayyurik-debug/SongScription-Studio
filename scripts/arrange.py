"""Select a playable piano reduction from detected source note events."""
from bisect import bisect_left
from itertools import pairwise

from notes import NAMES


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
