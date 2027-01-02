"""Worker for local mono WAV uploads. All public timestamps are in seconds."""
import json
import hashlib
from time import time
from uuid import uuid4
import sys
from time import sleep
from pathlib import Path

if __name__ == "__main__":
    import os
    os.environ.setdefault("OPENBLAS_NUM_THREADS","1")

import numpy as np
from timeline import timeline, arranged_pulse
from scipy.ndimage import maximum_filter1d

from arrange import arrange_notes, attack_groups, lead_notes, select_melody, piano_reduction
from notes import audio_windows, NAMES, SR, extract_notes
from structure import segment
from transcription_models import transcribe
from piano_focus import needs_focus, piano_events, piano_line


def chromagram(y):
    # Collect local spectral peaks to avoid adjacent semitone bleed.
    size, hop = 8192, 1024
    freqs = np.fft.rfftfreq(size, 1 / SR)
    bins = np.flatnonzero((freqs >= 40) & (freqs <= 1800))
    pitches = np.rint(69 + 12 * np.log2(freqs[bins]/440)).astype(int)
    window = np.hanning(size)
    padded = np.pad(y, size//2)
    frames = audio_windows(padded, size, hop)
    chroma = np.zeros((len(frames), 12))
    for offset in range(0, len(frames), 128):
        mag = np.abs(np.fft.rfft(frames[offset:offset+128] * window, axis=1))[:, bins]
        mag *= mag == maximum_filter1d(mag, 5, axis=1)
        mag *= mag > mag.max(axis=1, keepdims=True)*.08
        for pc in range(12):
            chroma[offset:offset+len(mag), pc] = mag[:, pitches % 12 == pc].sum(axis=1)
    return chroma, hop / SR


KEY_PROFILES = {"major": [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
                "minor": [6.33,2.68,3.52,5.38,2.6,3.53,2.54,4.75,3.98,2.69,3.34,3.17]}


def key_scores(profile):
    vector = profile / max(1e-8, np.linalg.norm(profile))
    return {(NAMES[pc], scale): float(np.dot(vector, np.roll(weights, pc)/np.linalg.norm(weights)))
            for scale, weights in KEY_PROFILES.items() for pc in range(12)}


def measure_keys(chroma, hop, bars):
    profiles = np.array([chroma[round(bar["ticks"][0]/hop):round(bar["ticks"][-1]/hop)].sum(axis=0)
                         for bar in bars])
    timing_changes = {
        i for i, (before, after) in enumerate(zip(bars, bars[1:]), 1)
        if before["ts"]["label"] != after["ts"]["label"]
        and abs(before["bpm"] - after["bpm"]) > before["bpm"] * .08
    }
    keys = []
    last_change = 0
    for i, bar in enumerate(bars):
        setting = bar["key"]
        if setting != "auto":
            keys.append(tuple(setting.split()))
            continue
        if i == 0 or bars[i-1]["key"] != "auto":
            stop = next((j for j in range(i+1, min(i+4, len(bars)))
                         if bars[j]["key"] != "auto"), i+4)
            scores = key_scores(profiles[i:stop].sum(axis=0))
            keys.append(max(scores, key=scores.get))
            last_change = i
            continue
        current = keys[-1]
        if i in timing_changes:
            stop = next((j for j in range(i + 1, min(i + 8, len(bars)))
                         if j in timing_changes or bars[j]["key"] != "auto"), i + 8)
            if min(stop, len(bars)) - i >= 4:
                scores = key_scores(profiles[i:stop].sum(axis=0))
                proposed = max(scores, key=scores.get)
                if scores[proposed] - scores[current] > .035:
                    keys.append(proposed)
                    last_change = i
                    continue
        if i+3 >= len(bars) or any(bar["key"] != "auto" for bar in bars[i:i+4]):
            keys.append(current)
            continue
        first = key_scores(profiles[i:i+2].sum(axis=0))
        second = key_scores(profiles[i+2:i+4].sum(axis=0))
        proposed = max(first, key=first.get)
        # After a modulation, wait for more than a brief tonicization to
        # establish the next key. Strong evidence can still change it quickly.
        margin = .060 if i - last_change < 6 else .035
        if (first[proposed] - first[current] > margin
                and second[proposed] - second[current] > margin
                and max(second.values()) - second[proposed] < .025):
            current = proposed
            last_change = i
        keys.append(current)
    return keys


QUALITIES = {"": (0,4,7), "m": (0,3,7), "dim": (0,3,6), "7": (0,4,7,10),
             "maj7": (0,4,7,11), "m7": (0,3,7,10), "sus4": (0,5,7),
             "9": (0,4,7,10,2), "m9": (0,3,7,10,2), "maj9": (0,4,7,11,2)}
TEMPLATES = [(root, quality, (root + np.array(intervals)) % 12)
             for quality, intervals in QUALITIES.items() for root in range(12)]


def classify(profile, previous=None):
    vector = profile / max(1e-8, np.linalg.norm(profile))
    best = (.0, "", "")
    for root, quality, tones in TEMPLATES:
        weights = vector[tones]
        if min(weights[:3]) < .13 or (len(tones) >= 4 and min(weights[3:]) < .32):
            continue
        if quality == "sus4" and (min(weights[:2]) < .36 or
                max(vector[(root+3)%12],vector[(root+4)%12]) > .20):
            continue
        score = float(weights.sum()/np.sqrt(len(tones)))
        score -= .095 if quality in ("dim", "sus4") else 0
        score -= .04 * max(0,len(tones)-3)
        if previous == (NAMES[root], quality):
            score += .045
        if score > best[0]:
            best = score, NAMES[root], quality
    if best[0] > .69:
        return min(best[0], 1.), best[1], best[2]
    if previous and previous[1] != "sus4":
        root, quality = previous
        tones = (NAMES.index(root) + np.array(QUALITIES[quality])) % 12
        if vector[tones[0]] > .28 and np.count_nonzero(vector[tones] > .20) >= 2:
            return float(vector[tones].sum()/np.sqrt(len(tones))), root, quality
    return 0., "", ""


def fast_harmony(chroma, hop, bars, keys, notes):
    """Pool short bars. Repeated bass resolutions can disambiguate a minor key."""
    readings={}
    bass=[n for n in notes if n.get('part')=='accompaniment' and n['pitch']<=52]
    times=np.array([n['startTime'] for n in bass])
    i=0
    while i<len(bars):
        if bars[i]['bpm']<180 or bars[i]['partial']:
            i+=1
            continue
        j=i+1
        while (j<len(bars) and bars[j]['key']==bars[i]['key'] and bars[j]['bpm']>=180
               and bars[j]['ts']==bars[i]['ts'] and not bars[j]['partial']):
            j+=1
        observations=[]
        for bar in bars[i:j]:
            a,b=bar['ticks'][0],bar['ticks'][-1]
            vector=chroma[round(a/hop):round(b/hop)].sum(0)
            lo,hi=times.searchsorted([a-.05,b-.05])
            low=bass[lo:hi]
            root=None
            if low:
                anchor=max(low,key=lambda n:min(.35,n['duration'])+.22*(n['startTime']<a+.09))
                root=anchor['pitch']%12
            observations.append((vector,root))
        if len(observations)>=12 and bars[i]['key']=='auto':
            context=observations[:32]
            profile=sum(v for v,_ in context)
            scores=key_scores(profile)
            roots=[root for _,root in context]
            candidates=[]
            for tonic in range(12):
                resolutions=sum(a==(tonic+7)%12 and b==tonic for a,b in zip(roots,roots[1:]))
                if resolutions<2:continue
                for mode,third in [('minor',3),('major',4)]:
                    candidate=(NAMES[tonic],mode)
                    if scores[candidate]<max(scores.values())-.055:continue
                    if profile[(tonic+third)%12]<=profile[(tonic+7-third)%12]:continue
                    candidates.append((scores[candidate]+.02*resolutions,candidate))
            if candidates:
                end=i
                while end<j and keys[end]==keys[i]:end+=1
                keys[i:end]=[max(candidates)[1]]*(end-i)
        for index,(vector,root) in enumerate(observations,i):
            if root is None or not vector.any():continue
            v=vector/vector.max()
            tonic,mode=keys[index]
            home=NAMES.index(tonic)
            dominant=(home+7)%12
            if (mode=='minor' and root in ((dominant+7)%12,(dominant+3)%12)
                    and v[dominant]>.52 and v[(dominant+7)%12]>.38):
                root=dominant
            degree=(root-home)%12
            if v[root]<.16 and v[(root+7)%12]<.35:continue
            if v[root]<.25 and degree not in (0,7):continue
            minor=degree in ((0,5) if mode=='minor' else (2,4,9))
            if degree!=7 and max(v[(root+3)%12],v[(root+4)%12])>.58:
                minor=v[(root+3)%12]>v[(root+4)%12]
            quality='m' if minor else ''
            if v[(root+10)%12]>.6 and v[(root+(3 if minor else 4))%12]>.38:
                quality+='7'
            readings[index]=(float(min(1,.5+.5*v[root])),NAMES[root],quality)
        i=j
    return readings


def build_measures(y, notes, bars, harmony_notes=None, arrangement=False):
    if harmony_notes is None:
        harmony_notes = notes
    chroma, hop = chromagram(y)
    measures, chords = [], []
    previous_chord = None
    keys = measure_keys(chroma, hop, bars)
    harmony=fast_harmony(chroma,hop,bars,keys,notes) if arrangement else {}
    first_support=next((n['startTime'] for n in notes if n.get('part')=='accompaniment'
                        and n['pitch']<=48),float('inf'))
    cursor = 0
    active_cursor = 0
    active = []
    floor = chroma.max() * .008
    noise_floor = np.max(np.abs(y)) * .001
    for i, timing in enumerate(bars):
        ticks, ts = timing["ticks"], timing["ts"]
        tonic, mode = keys[i]
        bar = dict(id=f"m-{i}", index=i, timeSignature=ts, grouping=ts["grouping"],
                   key=tonic, scale=mode, bpm=timing["bpm"], partial=timing["partial"],
                   startTime=ticks[0], endTime=ticks[-1], chords=[], notes=[], beats=[], beatTimes=ticks)
        while cursor < len(notes) and notes[cursor]["startTime"] < ticks[-1]:
            bar["notes"].append(notes[cursor])
            cursor += 1
        for left, right in zip(ticks, ticks[1:]):
            margin = (right-left) * .13
            sample = chroma[round((left+margin)/hop):round((right-margin)/hop)]
            profile = sample.mean(axis=0) if len(sample) else np.zeros(12)
            signal = y[round((left+margin)*SR):round((right-margin)*SR)]
            has_audio = len(signal) and np.max(np.abs(signal)) > noise_floor
            evidence = np.zeros(12)
            active = [note for note in active if note["endTime"] > left]
            while active_cursor < len(harmony_notes) and harmony_notes[active_cursor]["startTime"] < right:
                if harmony_notes[active_cursor]["endTime"] > left:
                    active.append(harmony_notes[active_cursor])
                active_cursor += 1
            bass_candidates = []
            for note in active:
                overlap = min(right, note["endTime"]) - max(left, note["startTime"])
                if overlap > 0:
                    evidence[note["pitch"] % 12] += overlap * note["confidence"]
                if overlap > (right-left)*.42 and note["confidence"] >= .32:
                    bass_candidates.append(note["pitch"])
            if has_audio and profile.max() > floor:
                profile = profile / profile.max() + .55 * evidence / max(evidence.max(), .01)
                confidence, root, quality = classify(profile, previous_chord)
            else:
                confidence, root, quality = 0., "", ""
            if (arrangement and bar['bpm']>=180 and bar['endTime']<=first_support
                    and len({n['pitch']%12 for n in bar['notes']})<3):
                confidence,root,quality=0.,'',''
            elif i in harmony:
                confidence,root,quality=harmony[i]
                bass_candidates=[]
            elif arrangement and bar['bpm']>=180 and not bass_candidates and confidence<.85:
                confidence,root,quality=0.,'',''
            symbol = root + quality if root else "N.C."
            bass = None
            if root:
                previous_chord = (root, quality)
                if len(bass_candidates) > 1:
                    pitch_class = min(bass_candidates) % 12
                    interval = (pitch_class-NAMES.index(root)) % 12
                    if interval and interval in QUALITIES[quality]:
                        bass = NAMES[pitch_class]
                        symbol += "/" + bass
            elif not has_audio or profile.max() <= floor:
                previous_chord = None
            bar["beats"].append(symbol)
            if bar["chords"] and bar["chords"][-1]["symbol"] == symbol:
                chord = bar["chords"][-1]
                chord.update(endTime=right, duration=right-chord["startTime"])
            else:
                chord = dict(id=f"c-{len(chords)}", symbol=symbol, root=root, quality=quality, bass=bass,
                             startTime=left, endTime=right, duration=right-left,
                             notes=[], confidence=confidence)
                chords.append(chord)
                bar["chords"].append(chord)
        bar["confidence"] = float(np.mean([c["confidence"] for c in bar["chords"]]))
        measures.append(bar)
    return measures[0]["key"], measures[0]["scale"], measures, chords


def save_midi(song, path):
    import mido
    # Integrate time over tempo changes before placing any note events.
    midi = mido.MidiFile(ticks_per_beat=960)
    track = midi.add_track()
    last = None
    events = []
    flats = {"A#":"Bb", "D#":"Eb", "G#":"Ab"}
    for section in song["sections"]:
        for bar in section["measures"]:
            t, bpm, ts = bar["startTime"], bar["bpm"], bar["timeSignature"]
            key = bar["key"]
            if bar["scale"] == "minor":
                key += "m"
            else:
                key = flats.get(key, key)
            data = (bpm, ts["label"], key)
            if data == last:
                continue
            last = data
            events.extend([(t,0,mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(bpm))),
                           (t,0,mido.MetaMessage("key_signature", key=key)),
                           (t,0,mido.MetaMessage("time_signature", numerator=ts["numerator"],
                                              denominator=ts["denominator"]))])
    for n in song["notes"]:
        channel = 9 if n.get("instrument") == "drums" else 0
        events.extend([(n["startTime"],2,mido.Message("note_on", channel=channel, note=n["pitch"],
                                                     velocity=max(1,round(n["velocity"]*127)))),
                       (n["endTime"],1,mido.Message("note_off", channel=channel, note=n["pitch"], velocity=0))])
    elapsed, ticks, previous = 0., 0., 0
    tempo = 500000
    for at, _, message in sorted(events, key=lambda e:e[:2]):
        ticks += (at - elapsed) * midi.ticks_per_beat * 1_000_000 / tempo
        message.time = round(ticks)-previous
        track.append(message)
        previous, elapsed = round(ticks), at
        if message.type == "set_tempo":
            tempo = message.tempo
    midi.save(path)


def numpy_scalar(value):
    if isinstance(value, np.generic):
        return value.item()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def write_json(path, data):
    pending = path.with_suffix(".part")
    pending.write_text(json.dumps(data, allow_nan=False, default=numpy_scalar,
                                  separators=(",", ":")), encoding="utf8")
    # Windows can deny replacement while the status endpoint has the old file open.
    for delay in (.01, .025, .05, .1, .2):
        try:
            pending.replace(path)
            return
        except PermissionError:
            sleep(delay)
    pending.replace(path)


def score_notes(notes, measures, mode, melody=None):
    if mode != "arrangement":
        return notes
    arrangement = arrange_notes(notes, measures, melody)
    retained = {note["id"]: note for note in arrangement}
    for bar in measures:
        bar["notes"] = [retained[note["id"]] for note in bar["notes"]
                        if note["id"] in retained]
    return arrangement


def trim_chart_tail(y, measures, chords, notes):
    """Leave final silent bars out of the practice chart while retaining audio duration."""
    count = len(measures)
    final_note = max((note["endTime"] for note in notes), default=0.)
    while count > 1:
        bar = measures[count - 1]
        start = bar["startTime"]
        if start < final_note - .005:
            break
        signal = y[round(start * SR):round(bar["endTime"] * SR)]
        if len(signal) and np.max(np.abs(signal)) > .008:
            break
        count -= 1
    if count == len(measures):
        return measures, chords
    end = measures[count - 1]["endTime"]
    chart_chords = [dict(chord, endTime=min(chord["endTime"], end))
                    for chord in chords if chord["startTime"] < end]
    return measures[:count], chart_chords


def local_notes(original, sr, y, settings, progress, folder):
    """Reuse local acoustic events when a user edits the score timeline."""
    from transcription_models import piano_weights, PIANO_INSTRUMENTS
    engine = settings.get("engine","auto")
    if engine == "ensemble":
        engine = "native"
    if engine == "auto":
        engine = "piano" if settings.get("instrument") in PIANO_INSTRUMENTS else "basic"
    if engine not in ("basic","piano","native"):
        return transcribe(original,sr,y,settings,progress)
    digest = hashlib.sha256(engine.encode())
    digest.update(np.ascontiguousarray(y))
    sources = ["notes.py","transcription_models.py"]
    if engine == "native":
        sources.extend(["native_piano.py","piano_spectra.npz"])
    if engine == "piano":
        sources.append("piano_transcription.py")
    for name in sources:
        digest.update(Path(__file__).with_name(name).read_bytes())
    if engine == "piano":
        model = piano_weights()
        if model is not None:
            digest.update(str(model.stat().st_mtime_ns).encode())
    path = folder / ("events-"+digest.hexdigest()+".json")
    try:
        files = sorted(folder.glob("events-*.json"),key=lambda f:f.stat().st_mtime,reverse=True)
        for index, file in enumerate(files):
            if index>=5 or time()-file.stat().st_mtime>1800:
                file.unlink(missing_ok=True)
        if path.is_file():
            result = json.loads(path.read_text(encoding="utf8"))
            progress(67,"Reusing detected notes")
            return result
    except (OSError,ValueError):
        pass
    result = transcribe(original,sr,y,settings,progress)
    if not result[2] and result[1] != "Spectral":
        staging = folder / (uuid4().hex+".cache")
        try:
            write_json(staging, result)
            staging.replace(path)
        except OSError:
            pass
    return result


def analysis_mix(original):
    mix=original.mean(axis=1)
    if original.shape[1]>1:
        rms=np.einsum('ij,ij->j',original,original)
        loudest=int(rms.argmax())
        # A polarity reversal in one channel can cancel a centered instrument.
        if np.dot(mix,mix)<.08*rms[loudest]:
            mix=original[:,loudest].copy()
    return mix


def harmonic_audio(y):
    """Soften broadband percussion for arrangement, with bounded working memory."""
    from scipy.signal import stft, istft
    from scipy.ndimage import median_filter
    size=2048
    out=np.empty_like(y)
    # Bound SciPy's internal stride-one STFT view on 32-bit WebAssembly.
    chunk=512*128
    for start in range(0,len(y),chunk):
        a=max(0,start-8192)
        b=min(len(y),start+chunk+8192)
        _,_,spec=stft(y[a:b],nperseg=size,noverlap=1536)
        mag=abs(spec)
        sustained=median_filter(mag,size=(1,9))
        transient=median_filter(mag,size=(15,1))
        spec*=sustained**2/(sustained**2+transient**2+1e-10)
        _,signal=istft(spec,nperseg=size,noverlap=1536)
        length=min(chunk,len(y)-start)
        out[start:start+length]=signal[start-a:start-a+length]
    return out


def analyze_pcm(original, sr, audio, job, dest, band, mode, options, settings, progress):
    """Shared local analysis. Android passes decoded PCM without a disk cache."""
    y = analysis_mix(original)
    if sr != SR:
        from scipy.signal import resample_poly
        from math import gcd
        factor = gcd(sr, SR)
        y = resample_poly(y, SR // factor, sr // factor)
    if len(y) < SR*.2 or np.max(np.abs(y)) < 1e-5 or not np.isfinite(y).all():
        raise ValueError("Audio is silent or too short. Choose another recording.")
    y /= np.max(np.abs(y))
    progress(12, "Finding the beat")
    changes=json.loads(options)
    bars, onsets = timeline(y, changes)
    if mode=='arrangement' and band!='true':
        bars=arranged_pulse(bars,onsets,changes)
    bpm, ts = bars[0]["bpm"], bars[0]["ts"]
    model_settings = json.loads(settings)
    if model_settings.get("engine", "auto") == "auto" and (band == "true" or mode != "exact"):
        model_settings["instrument"] = ""
    cloud = model_settings.get("engine") == "klangio"
    target = model_settings.get("instrument","")
    isolated = (model_settings.get("engine")=="ensemble" and mode=="exact" and band!="true"
                and target not in ("","piano","acoustic-piano","upright-piano"))
    mix = None
    if isolated:
        from ensemble import track
        profile = model_settings.get("profile") or {}
        notes = track(y,target,profile,progress)
        engine = "Ensemble · "+profile.get("name",target)
        warning = None if notes else "No clear part detected for this instrument."
    elif cloud:
        from klangio_transcription import MODELS as KLANGIO_MODELS, transcribe_piano
        model = KLANGIO_MODELS.get(mode)
        if band == "true" or model is None or model_settings.get("instrument") not in (
                "acoustic-piano", "upright-piano"):
            raise ValueError("Klangio requires Exact or Arrangement with Acoustic Grand Piano or Upright Piano.")
        if model_settings.get("klangioModel", model) != model:
            raise ValueError("The Klangio model does not match the transcription mode.")
        notes, engine, warning = transcribe_piano(audio, len(original) / sr,
                                                 model_settings.get("cloudConsent"), progress, model)
    else:
        pitched=harmonic_audio(y) if mode=="arrangement" else y
        if dest is None:
            notes, engine, warning = transcribe(original, sr, pitched, model_settings, progress)
        else:
            notes, engine, warning = local_notes(original, sr, pitched, model_settings, progress, dest)
        if mode=="arrangement" and band!="true" and needs_focus(notes):
            from mix_voices import arrange_mix
            progress(68, "Following melody and bass independently")
            voices = arrange_mix(pitched)
            if any(n["part"]=="melody" for n in voices) and any(n["part"]=="accompaniment" for n in voices):
                mix = voices
            notes=[n for n in notes if n['pitch']>=32 and n['duration']>=.065]
    focus = (mode=="exact" and band!="true" and not cloud and
             model_settings.get("instrument") in ("piano","acoustic-piano","upright-piano") and
             (model_settings.get("engine")=="ensemble" or
              (engine=="Studio Piano DSP" and needs_focus(notes))))
    if focus:
        progress(68,"Checking piano attacks against the mix")
        filtered = piano_events(y,notes)
        notes = filtered
        engine += " · Piano focus"
        if not filtered:
            warning = "No clear piano attacks detected."
    progress(70, "Matching chords and measures")
    harmony_notes = [] if isolated else notes
    if engine.startswith(("Demucs", "MuScriptor")):
        harmony_notes, _ = extract_notes(y, lambda *_: None)
    if mix:
        notes = mix
    key, scale, measures, chords = build_measures(y, notes, bars, harmony_notes, arrangement=bool(mix))
    if mode == "arrangement" and not cloud:
        progress(80, "Arranging the melody and accompaniment")
    if mix:
        notes=piano_reduction(notes,harmony_notes,measures)
        for bar in measures:
            bar['notes']=[]
        index=0
        for n in notes:
            while index+1<len(measures) and n['startTime']>=measures[index]['endTime']:
                index+=1
            measures[index]['notes'].append(n)
        lead = [n for n in notes if n["part"]=="melody"]
    else:
        melody = piano_line(notes) if focus else None
        if not melody:
            melody = select_melody(attack_groups(notes))
        lead = lead_notes(notes, melody, measures)
        if not cloud:
            notes = score_notes(notes, measures, mode, melody)
    if mode != "exact":
        measures, chords = trim_chart_tail(y, measures, chords, notes)
    progress(88, "Finding repeated phrases")
    sections = segment(measures, lead, audio=y)
    song = dict(id=job, title=Path(audio).stem, mode=mode, bpm=bpm, key=key, scale=scale,
                timeSignature=ts, duration=len(y)/SR, notes=notes, leadNotes=lead, chords=chords,
                sections=sections, onsets=onsets, fullBand=band=="true", engine=engine)
    if warning:
        song["engineWarning"] = warning
    return song


def main(audio, job, folder, band="false", mode="exact", options='[{"at":0}]', settings="{}"):
    dest = Path(folder)
    dest.mkdir(parents=True, exist_ok=True)

    def progress(percent, currentStep, error=None):
        try:
            write_json(dest / f"{job}_progress.json", dict(jobId=job, percent=max(0, min(percent, 100)),
                       currentStep=currentStep, error=error))
        except PermissionError:
            if error:
                print(error, file=sys.stderr)
    try:
        progress(5, "Reading audio")
        import soundfile as sf
        original, sr = sf.read(audio, dtype="float32", always_2d=True)
        song = analyze_pcm(original, sr, audio, job, dest, band, mode, options, settings, progress)
        save_midi(song, dest / f"{job}.mid")
        write_json(dest / f"{job}_analysis.json", song)
        progress(100, "Ready")
    except Exception as exc:
        progress(100, "Error", str(exc)[:300])
        sys.exit(1)


if __name__ == "__main__":
    main(*sys.argv[1:])
