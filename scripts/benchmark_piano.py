"""Compare an aligned performance MIDI with one or more Studio Exact analyses."""
import argparse
import json
from collections import defaultdict, deque

import mido
import numpy as np


def reference(path):
    now = 0.
    down = defaultdict(deque)
    events = []
    for message in mido.MidiFile(path):
        now += message.time
        if message.type not in ("note_on","note_off"):
            continue
        active = down[message.channel,message.note]
        if message.type == "note_on" and message.velocity:
            active.append(now)
        elif active:
            events.append((active.popleft(),now,message.note))
    return sorted(events)


def evaluate(events, notes, tolerance):
    by_key = defaultdict(list)
    for note in notes:
        by_key[note["pitch"]].append(note)
    errors = []
    for start,end,pitch in events:
        pool = by_key[pitch]
        if not pool:
            continue
        hit = min(pool,key=lambda n:abs(n["startTime"]-start))
        if abs(hit["startTime"]-start) <= tolerance:
            pool.remove(hit)
            errors.append([hit["startTime"]-start,hit["endTime"]-end,hit["duration"]-(end-start)])
    return dict(reference=len(events), detected=len(notes), matches=len(errors),
                onset_f1=round(2*len(errors)/max(1,len(events)+len(notes)),4),
                median_abs_ms_start_end_duration=(
                    np.round(1000*np.median(np.abs(errors),axis=0),1).tolist() if errors else None))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("midi")
    parser.add_argument("analyses",nargs="+")
    parser.add_argument("--ms",type=float,default=50)
    args = parser.parse_args()
    events = reference(args.midi)
    for path in args.analyses:
        with open(path,encoding="utf8") as file:
            song = json.load(file)
        print(song.get("engine",path),evaluate(events,song["notes"],args.ms/1000))
