"""Regressions for performance-informed phrase and practice-line detection."""
import unittest
from unittest.mock import patch

import numpy as np

from arrange import lead_notes
from notes import HOP, SR, extract_notes, note_event, release_frame
from structure import segment
from timeline import attacks, signature, stable_pulse, timeline


def bar(index, harmony):
    return dict(index=index, timeSignature=signature("4/4"), grouping=[4], bpm=120,
                key="C", scale="major", partial=False, beats=harmony,
                startTime=2 * index, endTime=2 * index + 2, confidence=.8,
                beatTimes=[2 * index + beat * .5 for beat in range(5)])


class PracticeFormTest(unittest.TestCase):
    def test_three_passes_then_new_material(self):
        bars=[bar(i,[h]*4) for i,h in enumerate(['C','G']*3+['Dm','E'])]
        lead=[note_event(k,i*2,i*2+1.95,.9) for i,k in enumerate([60,67]*3+[62,64])]
        parts=segment(bars,lead,np.zeros(16*SR,dtype=np.float32))
        self.assertEqual([len(p["measures"]) for p in parts],[2,2,2,2])
        self.assertEqual(len({p["repeatId"] for p in parts[:3]}),1)
        self.assertNotIn("repeatId",parts[-1])

    def test_no_arbitrary_break_after_32_bars(self):
        self.assertEqual(len(segment([bar(i,['C']*4) for i in range(45)])),1)

    def test_consistent_phrase_with_different_endings_and_later_visit(self):
        chords = [["C"] * 4, ["Am"] * 4, ["F"] * 4, ["G"] * 4]
        line = [[62, 67, 65], [64, 69, 67], [65, 62, 64], [67, 71, 74]]
        bars = []
        lead = []
        for visit in range(3):
            for place in range(5):
                index = len(bars)
                if place == 4:
                    pitches = [53 + 5 * visit, 54 + 5 * visit, 59 + 5 * visit]
                    harmony = [["Dm"], ["G"], ["C"]][visit] * 4
                else:
                    pitches = line[place].copy()
                    harmony = chords[place].copy()
                    if visit and place == 1:
                        pitches[1] += 1
                        harmony[1] = "Am7"
                    if visit == 2 and place == 2:
                        harmony = ["F/A", "F", "F", "Dm"]
                bars.append(bar(index, harmony))
                for offset, pitch in zip((.03, .55, 1.10), pitches):
                    start = index * 2 + offset + visit * .025
                    lead.append(note_event(pitch, start, start + .44, .84))
        sections = segment(bars, lead)
        self.assertEqual([section["label"] for section in sections], ["A", "B", "A", "C", "A", "D"])
        self.assertEqual([measure for section in sections for measure in section["measures"]], bars)

    def test_repeated_harmony_with_distinct_melodies_stays_unfolded(self):
        bars = [bar(i, [["C"], ["Am"], ["F"], ["G"]][i % 4] * 4) for i in range(8)]
        lead = [note_event(62 if i < 4 else 71, i * 2, i * 2 + 1.8, .8) for i in range(8)]
        sections = segment(bars, lead)
        self.assertEqual(sum(len(section["measures"]) for section in sections), 8)
        self.assertEqual(len({section["label"] for section in sections}), len(sections))

    def test_sustained_pitch_does_not_create_a_repeat(self):
        bars = [bar(i, ["C"] * 4) for i in range(12)]
        line = [note_event(64, 0, 24, .9)]
        sections = segment(bars, line)
        self.assertEqual([len(section["measures"]) for section in sections], [12])

    def test_three_quarter_monophonic_alternate_endings(self):
        pitches = [[60, 64, 62], [65, 69, 67], [64, 62, 59], [67, 71, 74],
                   [60, 64, 62], [65, 69, 67], [64, 62, 59], [60, 56, 60]]
        bars, lead = [], []
        for i, notes in enumerate(pitches):
            measure = bar(i, ["N.C."] * 3)
            measure.update(timeSignature=signature("3/4"), grouping=[3],
                           startTime=i * 1.5, endTime=(i + 1) * 1.5,
                           beatTimes=[i * 1.5 + j * .5 for j in range(4)])
            bars.append(measure)
            for beat, pitch in enumerate(notes):
                start = measure["beatTimes"][beat] + (.026 if i >= 4 else 0)
                lead.append(note_event(pitch, start, start + .39, .87))
        sections = segment(bars, lead)
        self.assertEqual([s["label"] for s in sections], ["A", "A"])
        self.assertEqual([s["repeatId"] for s in sections], ["r-0", "r-0"])
        first, second = (s["measures"] for s in sections)
        self.assertTrue(first[0]["repeatStart"])
        self.assertTrue(first[-1]["repeatEnd"])
        self.assertEqual(first[-1]["ending"], dict(number=1, start=True, end=True))
        self.assertEqual(second[-1]["ending"], dict(number=2, start=True, end=True))
        self.assertFalse(any("ending" in measure or "repeatStart" in measure for measure in bars))
        self.assertEqual([m["index"] for m in first + second], list(range(8)))

    def test_distant_matching_phrase_has_no_repeat_barline(self):
        bars = [bar(i, ["N.C."] * 4) for i in range(11)]
        pitches = [60, 64, 62, 67, 81, 78, 76, 60, 64, 62, 67]
        lead = [note_event(pitch, i * 2, i * 2 + 1.8, .9) for i, pitch in enumerate(pitches)]
        sections = segment(bars, lead)
        self.assertEqual([s["label"] for s in sections], ["A", "B", "A"])
        self.assertFalse(any("repeatId" in s for s in sections))

    def test_long_phrase_keeps_a_single_label(self):
        bars = []
        lead = []
        for visit in range(2):
            for position in range(16):
                index = len(bars)
                harmony = ["C", "Em", "F", "Dm", "G"][position % 5]
                beats = [harmony] * 4
                if visit and position in (4, 7, 11):
                    beats[2] = harmony + "7"
                bars.append(bar(index, beats))
                pitches = [60 + position % 7, 67 + position % 4, 70 - position % 5]
                for offset, pitch in zip((.05, .55, 1.15), pitches):
                    start = index * 2 + offset + .045 * visit
                    lead.append(note_event(pitch, start, start + .40, .86))
        sections = segment(bars, lead)
        self.assertEqual([(s["label"], len(s["measures"])) for s in sections], [("A", 16), ("A", 16)])

    def test_cleanup_connects_weak_retrigger_and_retains_intentional_attack(self):
        notes = [dict(note_event(62, start, stop, confidence), id=str(index))
                 for index, (start, stop, confidence) in enumerate(
                     [(0., .68, .94), (.70, .98, .60), (1., 1.40, .94)])]
        lead = lead_notes(notes, None, [bar(0, ["C"] * 4)])
        self.assertEqual([note["id"] for note in lead], ["0", "2"])
        self.assertAlmostEqual(lead[0]["endTime"], .98)
        self.assertAlmostEqual(notes[0]["endTime"], .68)

    def test_cleanup_preserves_a_strong_off_grid_repeated_attack(self):
        notes = [dict(note_event(64, 0, .72, .90), id="first"),
                 dict(note_event(64, .62, .70, .92), id="repeat")]
        result = lead_notes(notes, {"first", "repeat"}, [bar(0, ["C"] * 4)])
        self.assertEqual([note["id"] for note in result], ["first", "repeat"])
        self.assertAlmostEqual(result[0]["endTime"], .62)

    def test_close_octave_doubling_follows_supported_register(self):
        events = [(65, 0., .47, .88), (77, 0., .49, .83),
                  (67, .50, .96, .91), (79, .50, .82, .86),
                  (69, 1., 1.48, .92)]
        notes = [dict(note_event(*event), id=str(index)) for index, event in enumerate(events)]
        lead = lead_notes(notes, None, [bar(0, ["C"] * 4)])
        self.assertEqual([note["pitch"] for note in lead], [65, 67, 69])

    def test_delayed_octave_copy_does_not_interrupt_lead(self):
        events = [(65, 0., .47, .82), (77, .075, .44, .35),
                  (67, .50, .72, .84), (79, .60, 1.42, .43)]
        notes = [dict(note_event(*event), id=str(index)) for index, event in enumerate(events)]
        lead = lead_notes(notes)
        self.assertEqual([note["pitch"] for note in lead], [65, 67, 79])

    def test_quiet_intro_sets_first_attack(self):
        y = np.zeros(3 * SR)
        wave = np.sin(np.arange(SR // 3) * .32)
        y[SR // 2:SR // 2 + len(wave)] = .03 * wave
        y[SR:SR + len(wave)] = wave
        times, _ = attacks(y)
        self.assertAlmostEqual(times[0], .5, delta=.015)

    def test_regular_triplet_spacing_preserves_established_beat(self):
        self.assertEqual(stable_pulse(np.arange(16) / 3, .5, initial=False), .5)

    def test_release_uses_accelerating_decay_across_harmonics(self):
        clock = np.arange(50)
        stable = np.broadcast_to((-.012 * clock)[:, None], (50, 4))
        activation = np.maximum(.2, .80 - .012 * clock)
        released = stable - .18 * np.maximum(0, clock - 21)[:, None]
        self.assertEqual(release_frame(stable, activation, 0, 40), 40)
        self.assertAlmostEqual(release_frame(released, activation, 0, 40), 21, delta=2)

    def test_short_detection_dip_bridges_but_real_rest_stays(self):
        frames = np.zeros((72, 88))
        attacks = np.zeros_like(frames)
        frames[4:30, 40] = .8
        frames[14:16, 40] = .15
        frames[39:62, 40] = .8
        attacks[[4, 39], 40] = .9
        with patch("notes.activations", return_value=(frames, attacks)):
            result, _ = extract_notes(np.zeros(len(frames) * HOP), lambda *_: None)
        self.assertEqual(len(result), 2)
        self.assertAlmostEqual(result[0]["endTime"], 30 * HOP / SR)
        self.assertAlmostEqual(result[1]["startTime"], 39 * HOP / SR)

    def test_moderate_downbeat_accents_support_triple_meter(self):
        levels = [.52, .31, .23, .49, .33, .29, .51, .35, .26, .54, .32,
                  .46, .48, .28, .24, .50, .32, .28, .43, .24, .22, .49, .34, .31]
        y = np.zeros(12 * SR)
        for beat, level in enumerate(levels):
            start = round(.5 * beat * SR)
            y[start:start + 260] = level * np.sin(np.arange(260) * .32)
        bars, _ = timeline(y, [dict(at=0)])
        self.assertEqual([value["ts"]["label"] for value in bars], ["3/4"] * 8)


if __name__ == "__main__":
    unittest.main()
