"""Find reusable phrases while retaining every bar and its performance data."""
from collections import defaultdict
from itertools import groupby

import numpy as np


def section_name(index):
    result = ""
    while index >= 0:
        result = chr(65 + index % 26) + result
        index = index // 26 - 1
    return result


def bar_keys(measures):
    tempos = []
    keys = []
    for bar in measures:
        bpm = bar["bpm"]
        tempo = next((value for value in tempos if abs(value-bpm) <= value*.04), None)
        if tempo is None:
            tempo = bpm
            tempos.append(tempo)
        beats = [symbol.split("/")[0] for symbol in bar["beats"]]
        for i in range(1, len(beats)-1):
            if beats[i] == "N.C." and beats[i-1] == beats[i+1]:
                beats[i] = beats[i-1]
        harmony = tuple(symbol for symbol, _ in groupby(beats) if symbol != "N.C.")
        unique = bar["index"] if bar["partial"] else None
        keys.append((bar["timeSignature"]["label"], tuple(bar["grouping"]),
                     bar["key"], bar["scale"], tempo, harmony, unique))
    return keys


def melody_grid(measures, lead):
    """Sample sounding notes and onset positions within each bar."""
    resolution = 16
    pitches = np.full((len(measures), resolution), -1, dtype=np.int16)
    attacks = np.zeros_like(pitches, dtype=bool)
    cursor = 0
    for index, bar in enumerate(measures):
        start, end = bar["startTime"], bar["endTime"]
        step = (end - start) / resolution
        while cursor < len(lead) and lead[cursor]["endTime"] <= start:
            cursor += 1
        j = cursor
        while j < len(lead) and lead[j]["startTime"] < end:
            note = lead[j]
            left = round((note["startTime"] - start) / step)
            right = round((note["endTime"] - start) / step)
            if 0 <= left < resolution:
                attacks[index, left] = True
            pitches[index, max(0, left):min(resolution, max(left + 1, right))] = note["pitch"]
            j += 1
    return pitches, attacks


def bar_similarity(measures, lead, keys):
    pitches, attacks = melody_grid(measures, lead)
    count = len(measures)
    # Separate pitch identity, pitch motion and attack timing. Alignment
    # allows small offsets, but the rest of the phrase must still match.
    melody = np.zeros((count, count), dtype=np.float32)
    covered = pitches >= 0
    for shift in (-2, -1, 0, 1, 2):
        length = pitches.shape[1]
        left = slice(max(shift, 0), length + min(shift, 0))
        right = slice(max(-shift, 0), length + min(-shift, 0))
        a = pitches[:, None, left]
        b = pitches[None, :, right]
        audible = covered[:, None, left] & covered[None, :, right]
        union = covered[:, None, left] | covered[None, :, right]
        distance = np.abs(a - b)
        pitch = ((np.where(distance % 12 == 0, 1, np.maximum(0, 1 - distance / 3.5))
                  * audible).sum(axis=-1) / np.maximum(1, union.sum(axis=-1)))
        motion = audible[..., 1:] & audible[..., :-1]
        da, db = np.diff(a, axis=-1), np.diff(b, axis=-1)
        movement = motion & ((da != 0) | (db != 0))
        contour = ((np.sign(da) == np.sign(db)) & movement).sum(axis=-1)
        contour = contour / np.maximum(1, movement.sum(axis=-1))
        x, y = attacks[:, None, left], attacks[None, :, right]
        rhythm = (x & y).sum(axis=-1) / np.maximum(1, (x | y).sum(axis=-1))
        melody = np.maximum(melody, (.73 * pitch + .16 * contour + .11 * rhythm)
                            * (1 - .045 * abs(shift)))
    harmony = np.zeros_like(melody)
    compatible = np.zeros_like(melody, dtype=bool)
    for i, first in enumerate(keys):
        for j in range(i + 1, count):
            second = keys[j]
            if first[-1] is not None or second[-1] is not None:
                continue
            a, b = first[-2], second[-2]
            if first[:2] != second[:2] or abs(first[4] - second[4]) > first[4] * .08:
                continue
            compatible[i, j] = True
            if not a or not b:
                harmony[i, j] = -1
            elif a == b:
                harmony[i, j] = 1
            else:
                # Chord inference may disagree on quality or add a passing chord.
                roots_a = {symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1] for symbol in a}
                roots_b = {symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1] for symbol in b}
                harmony[i, j] = .7 * len(roots_a & roots_b) / len(roots_a | roots_b)
    return melody, harmony, compatible, pitches


def repeated_phrases(measures, lead, keys):
    count = len(keys)
    candidates = {}
    melody, harmony, compatible, sounding = bar_similarity(measures, lead or [], keys)
    if lead:
        combined = np.where(harmony < 0, melody, .77 * melody + .23 * harmony)
        # Detect stretch of corroborating bars at a fixed lag. A contrasting
        # ending fails the edge test and remains its own timeline visit.
        for lag in range(2, count - 1):
            scores = combined.diagonal(lag)
            tunes = melody.diagonal(lag)
            valid = compatible.diagonal(lag)
            for size in range(2, min(32, lag, len(scores)) + 1):
                windows = np.lib.stride_tricks.sliding_window_view(scores, size)
                tune_windows = np.lib.stride_tricks.sliding_window_view(tunes, size)
                eligibility = ((windows.mean(axis=1) >= (.65 if size < 4 else .515))
                               & (tune_windows.mean(axis=1) >= (.65 if size < 4 else .48))
                               & ((tune_windows >= .48).sum(axis=1) >= min(size, max(3, size * .70)))
                               & (tune_windows[:, 0] >= .45) & (tune_windows[:, -1] >= .45)
                               & np.lib.stride_tricks.sliding_window_view(valid, size).all(axis=1))
                if size == 2 and lag > size:
                    eligibility &= (windows.min(axis=1) >= .83)
                for start in np.flatnonzero(eligibility):
                    # Sustaining or re-attacking one pitch over static harmony
                    # supplies no evidence for a phrase boundary.
                    phrase = sounding[start:start + size]
                    if len(set(phrase[phrase >= 0] % 12)) < 2:
                        continue
                    candidates.setdefault((int(start), size), {})[int(start) + lag] = float(windows[start].mean())

    # With no comparable melody, exact ordered harmony remains evidence for a
    # multi-bar repeat. Exclude unpitched bars and static harmony as evidence.
    for size in range(2, min(32, count // 2) + 1):
        matches = defaultdict(list)
        for start in range(count - size + 1):
            pattern = tuple(keys[start:start + size])
            if any(key[-1] is not None or not key[-2] for key in pattern):
                continue
            distinct = len({symbol for key in pattern for symbol in key[-2]})
            if distinct < 2:
                continue
            matches[pattern].append(start)
        for positions in matches.values():
            for i, start in enumerate(positions):
                for other in positions[i + 1:]:
                    lag = other - start
                    if lag < size:
                        continue
                    score = .98
                    if lead:
                        first_voice = (sounding[start:start + size] >= 0).any()
                        second_voice = (sounding[other:other + size] >= 0).any()
                        if first_voice != second_voice:
                            continue
                        if first_voice:
                            phrase = melody.diagonal(lag)[start:start + size]
                            melodic_score = float(phrase.mean())
                            if melodic_score < .55 or min(phrase[0], phrase[-1]) < .40:
                                continue
                            score = .77 * melodic_score + .23
                    candidates.setdefault((start, size), {})[other] = score
    return candidates, melody, harmony, sounding


def mark_adjacent_repeats(visits, assigned, measures, keys, melody, harmony, sounding,
                          candidates, offset):
    """Mark verified adjacent passes and reserve their distinct ending bars."""
    grouped = defaultdict(list)
    metadata = {}
    for start, (_, first) in sorted(visits.items()):
        grouped[first].append(start)
    for first, positions in grouped.items():
        size = visits[first][0]
        if size < 2:
            continue
        run = []
        for start in positions:
            if run:
                previous = run[-1]
                score = candidates.get((previous, size), {}).get(start, 0)
                if start != previous + size or score < .64:
                    run = []
            run.append(start)
            if len(run) == 2:
                canonical = run[0]
                repeat_id = f"r-{offset + canonical}"
                metadata[canonical] = (repeat_id, 0, 0)
            if len(run) >= 2:
                metadata[start] = (repeat_id, 0, 0)
        if len(positions) != 2 or first in metadata or size < 3:
            continue
        other = positions[1]
        ending_size = other - first - size
        if not 1 <= ending_size <= 2:
            continue
        a, b = first + size, other + size
        score = candidates[(first, size)][other]
        if score < .64 or any(assigned[a:other]):
            continue
        for second_size in (ending_size, 3 - ending_size):
            stop = b + second_size
            if stop > len(measures) or any(assigned[b:stop]):
                continue
            edge_keys = keys[a:other] + keys[b:stop]
            if any(key[-1] is not None or key[:2] != keys[first][:2] for key in edge_keys):
                continue
            ending_bars = (*range(a, other), *range(b, stop))
            if not all((sounding[i] >= 0).any() or keys[i][-2] for i in ending_bars):
                continue
            # Single-bar melodic endings can use the same cadence. An
            # independently contrasting next bar corroborates the boundary.
            melodic_endings = (
                ending_size == second_size == 1 and (size + 1) % 4 == 0
                and score >= .80 and melody[a, b] < .25
                and (sounding[a] >= 0).any() and (sounding[b] >= 0).any()
                and stop < len(measures) and melody[other, stop] < .50
                and 0 <= harmony[b, stop] < .40
            )
            # A rest before a fresh downbeat also supplies a boundary when
            # the recording continues into a unique phrase.
            if (not melodic_endings and stop < len(measures) and stop not in visits
                    and keys[stop][:2] == keys[stop - 1][:2]
                    and not all(bar["partial"] for bar in measures[stop:])
                    and ((sounding[stop - 1, -4:] >= 0).any()
                         or not (sounding[stop, :2] >= 0).any())):
                continue
            different_music = any(
                melody[x, y] < .40 and harmony[x, y] < .78
                for x, y in zip(range(a, other), range(b, stop))
            )
            if not (different_music or melodic_endings) and ending_size == second_size:
                continue
            repeat_id = f"r-{offset + first}"
            for number, start, ending, length in ((1, first, a, ending_size), (2, other, b, second_size)):
                visits[start] = (size + length, first)
                assigned[ending:ending + length] = [True] * length
                metadata[start] = (repeat_id, number, length)
            break
    return metadata


def repeat_measures(bars, ending, ending_size, first_visit):
    result = [dict(bar) for bar in bars]
    if first_visit:
        result[0]["repeatStart"] = True
        result[-1]["repeatEnd"] = True
    if ending:
        for i in range(len(result) - ending_size, len(result)):
            result[i]["ending"] = dict(number=ending, start=i == len(result) - ending_size,
                                       end=i == len(result) - 1)
    return result


def sound_similarity(measures, audio):
    """Compare time-normalized spectral envelopes across entire bars."""
    from scipy.fft import rfft
    from notes import SR
    frames = []
    window = np.hanning(2048).astype('f')
    edges = np.unique(np.geomspace(4,800,42).astype(int))
    for bar in measures:
        signal = audio[round(bar["startTime"]*SR):round(bar["endTime"]*SR)]
        padded = np.pad(signal,(1024,1024))
        starts = np.linspace(0,len(signal),48,endpoint=False).astype(int)
        samples = np.lib.stride_tricks.sliding_window_view(padded,2048)[starts]
        magnitude = abs(rfft(samples*window,axis=1))
        bands = np.add.reduceat(magnitude,edges,axis=1)[:,:-1]
        frames.append(np.log1p(bands.reshape(12,4,-1).mean(axis=1)))
    x = np.asarray(frames)
    x -= x.mean(axis=2,keepdims=True)
    x -= x.mean(axis=(0,1),keepdims=True)
    x = x.reshape(len(x),-1)
    x /= np.maximum(np.linalg.norm(x,axis=1,keepdims=True),1e-6)
    return x @ x.T


def segment_block(measures, lead, start_index, names, audio=None):
    keys = bar_keys(measures)
    candidates, melody, harmony, sounding = repeated_phrases(measures, lead, keys)
    count = len(keys)
    if audio is not None and count>=4:
        sim = sound_similarity(measures,audio)
        # Only consecutive runs can be represented by ordinary repeat signs.
        # Require corroborating sound in each pass and melodic agreement.
        for size in range(2,min(32,count//2)+1):
            for i in range(count-2*size+1):
                j=i+size
                acoustic=sim.diagonal(size)[i:j]
                tune=melody.diagonal(size)[i:j]
                if (acoustic.mean()<.48 or acoustic.min()<.20 or tune.mean()<.36
                        or min(tune[0],tune[-1])<.25
                        or any(keys[a][:2]!=keys[a+size][:2] or keys[a][-1] is not None
                               or keys[a+size][-1] is not None for a in range(i,j))):
                    continue
                if len(set(sounding[i:j].ravel())-{-1})<2:
                    continue
                matches=candidates.setdefault((i,size),{})
                matches[j]=max(matches.get(j,0),.64+.25*float(acoustic.mean()))
        candidates={pair:{j:s for j,s in matches.items() if j==sum(pair) or
                          (j-sum(pair) in (1,2) and s>=.64)}
                    for pair,matches in candidates.items()}
        for (first,size),matches in candidates.items():
            visit=first
            while candidates.get((visit,size),{}).get(visit+size,0)>=.64:
                matches[visit+size]=candidates[(visit,size)][visit+size]
                visit+=size
    assigned = [None] * count
    visits = {}

    def priority(candidate):
        (first, size), matches = candidate
        # Reward useful coverage from distinct, well-supported visits.
        # Discount weak variants so they cannot outvote a longer close match.
        weight = 0
        end = first + size
        for other, score in sorted(matches.items()):
            if other >= end:
                weight += (score - .48) ** 2
                end = other + size
        return -size * weight, -size, first

    ranked = sorted(candidates.items(), key=priority)
    for (first, size), matches in ranked:
        if any(assigned[first:first + size]):
            continue
        positions = [first]
        for other in sorted(matches):
            if other >= positions[-1] + size and not any(assigned[other:other + size]):
                positions.append(other)
        if len(positions) < 2:
            continue
        for start in positions:
            assigned[start:start + size] = [True] * size
            visits[start] = (size, first)

    repeats = mark_adjacent_repeats(visits, assigned, measures, keys, melody,
                                   harmony, sounding, candidates, start_index)
    repeat_starts = set()
    result = []
    i = 0
    while i < count:
        if i in visits:
            size, first = visits[i]
        else:
            first = i
            size = 1
            while (i + size < count and not assigned[i + size]
                   and keys[i][:2] == keys[i + size][:2]):
                size += 1
        bars = measures[i:i+size]
        name = names.setdefault(start_index + first, section_name(len(names)))
        section = dict(id=f"s-{start_index + i}", label=name, startTime=bars[0]["startTime"],
                       endTime=bars[-1]["endTime"], timeSignature=bars[0]["timeSignature"],
                       measures=bars, confidence=min(m["confidence"] for m in bars))
        if i in repeats:
            repeat_id, ending, ending_size = repeats[i]
            section["repeatId"] = repeat_id
            section["measures"] = repeat_measures(bars, ending, ending_size, repeat_id not in repeat_starts)
            repeat_starts.add(repeat_id)
        result.append(section)
        i += size
    return result


def segment(measures, lead=None, audio=None):
    # Bound the similarity matrices for exceptionally long recordings and
    # very short meters. Each block still contributes all chronological bars.
    window = 384
    names = {}
    result = []
    for start in range(0, len(measures), window):
        result.extend(segment_block(measures[start:start + window], lead, start, names, audio))
    return result
