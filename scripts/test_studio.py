"""Regression checks using synthetic isolated chord tones and metrical clicks."""
import json
import unittest
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory

import mido
import numpy as np
from arrange import lead_notes
from klangio_transcription import transcribe_piano
from notes import SR, note_event
from piano_transcription import HOP, STRIDE, decode, infer
from timeline import timeline, signature
from transcribe_ai import build_measures, save_midi, score_notes, write_json
from structure import segment
from transcription_models import transcribe


def fixture():
    signal = []
    for pitches in [[60,64,67],[62,65,69]]*2 + [[59,63,66]]:
        t = np.arange(2*SR)/SR
        audio = sum(.16*np.sin(2*np.pi*440*2**((pitch-69)/12)*t) for pitch in pitches)
        for beat in range(4):
            idx = round(SR*beat*.5)
            audio[idx:idx+200] += np.sin(2*np.pi*1800*t[:200])*(.4 if not beat else .15)
        signal.append(audio)
    return np.concatenate(signal).astype('float32')


class StudioTest(unittest.TestCase):
    def test_klangio_requires_consent_and_key(self):
        progress = lambda *_: None
        with self.assertRaisesRegex(ValueError, "Confirm"):
            transcribe_piano("missing.wav", 1., "true", progress)
        with patch.dict("os.environ", {"KLANGIO_ENABLE": "false"}):
            with self.assertRaisesRegex(RuntimeError, "Set KLANGIO_ENABLE"):
                transcribe_piano("missing.wav", 1., True, progress)
        with patch.dict("os.environ", {"KLANGIO_ENABLE": "true", "KLANGIO_API_KEY": ""}):
            with self.assertRaisesRegex(RuntimeError, "Set KLANGIO_API_KEY"):
                transcribe_piano("missing.wav", 1., True, progress)

    def test_klangio_uses_unquantized_midi_and_its_tempo_map(self):
        midi = mido.MidiFile(ticks_per_beat=480)
        tempo = midi.add_track()
        tempo.extend([mido.MetaMessage("set_tempo", tempo=500000, time=0),
                      mido.MetaMessage("set_tempo", tempo=1000000, time=480)])
        part = midi.add_track()
        part.extend([mido.Message("note_on", note=60, velocity=96, time=240),
                     mido.Message("note_on", note=60, velocity=0, time=480)])
        data = BytesIO()
        midi.save(file=data)
        job_id = "test-job_001"
        base = "https://api.klang.io/job/" + job_id

        with TemporaryDirectory() as folder, \
             patch.dict("os.environ", {"KLANGIO_ENABLE": "true", "KLANGIO_API_KEY": "mock-key"}), \
             patch("klangio_transcription.sleep"), \
             patch.dict("sys.modules", {"requests": SimpleNamespace(
                 Session=unittest.mock.MagicMock(), RequestException=OSError)}):
            import requests

            audio = Path(folder) / "fixture.wav"
            audio.write_bytes(b"test-audio")
            session = requests.Session.return_value.__enter__.return_value
            session.headers = {}
            session.post.return_value.status_code = 200
            session.post.return_value.json.return_value = {
                "job_id": job_id, "status_endpoint_url": "https://unused.invalid/status",
            }
            waiting = SimpleNamespace(status_code=200, json=lambda: {"status": "IN_QUEUE"})
            ready = SimpleNamespace(status_code=200, json=lambda: {"status": "COMPLETED"})
            download = unittest.mock.MagicMock()
            download.__enter__.return_value.status_code = 200
            download.__enter__.return_value.iter_content.return_value = [data.getvalue()]
            session.get.side_effect = [waiting, ready, download]

            notes, engine, warning = transcribe_piano(audio, .9, True, lambda *_: None)
            self.assertEqual(engine, "Klangio Piano (cloud)")
            self.assertIsNone(warning)
            self.assertEqual(len(notes), 1)
            self.assertEqual(notes[0]["pitch"], 60)
            self.assertAlmostEqual(notes[0]["startTime"], .25)
            self.assertAlmostEqual(notes[0]["endTime"], .9)
            self.assertAlmostEqual(notes[0]["velocity"], 96 / 127)
            self.assertEqual(session.post.call_args.args, ("https://api.klang.io/transcription",))
            self.assertEqual(session.post.call_args.kwargs["params"], {"model": "piano"})
            self.assertEqual(session.post.call_args.kwargs["data"], {"outputs": "midi"})
            self.assertEqual([call.args[0] for call in session.get.call_args_list],
                             [base + "/status", base + "/status", base + "/midi"])
            self.assertFalse(any(call.kwargs["allow_redirects"] for call in session.get.call_args_list))

            session.get.reset_mock()
            session.get.side_effect = [ready, download]
            arranged, engine, _ = transcribe_piano(audio, .9, True, lambda *_: None,
                                                   model="piano_arrangement")
            self.assertEqual(arranged, notes)
            self.assertEqual(engine, "Klangio Piano Arrangement (cloud)")
            self.assertEqual(session.post.call_args.kwargs["params"], {"model": "piano_arrangement"})

            session.get.reset_mock()
            session.post.return_value.json.return_value["job_id"] = "../../credentials"
            with self.assertRaisesRegex(RuntimeError, "unexpected transcription response"):
                transcribe_piano(audio, .9, True, lambda *_: None)
            session.get.assert_not_called()

    def test_piano_windows_keep_a_continuous_frame_grid(self):
        class Session:
            def run(self, names, inputs):
                frames = inputs["audio"][0, ::HOP]
                output = np.zeros((1, len(frames), 88), dtype=np.float32)
                output[0, :, 0] = frames
                return [output] * len(names)

        signal = np.arange(STRIDE + 3 * HOP + 1, dtype=np.float32)
        prediction = infer(signal, Session(), lambda *_: None)
        np.testing.assert_array_equal(prediction[0, :, 0], signal[::HOP])

    def test_piano_decodes_regression_and_repeated_attacks(self):
        output = np.zeros((4, 28, 88), dtype=np.float32)
        key = 60 - 21
        output[0, 3:6, key] = [.2, .9, .55]
        output[0, 13:16, key] = [.2, .9, .2]
        output[1, 21:24, key] = [.2, .8, .5]
        output[2, 4:25, key] = .8
        output[3, [4, 14], key] = [.7, .4]
        first, second = decode(output, .28)
        self.assertEqual((first["pitch"], second["pitch"]), (60, 60))
        self.assertAlmostEqual(first["startTime"], .0425)
        self.assertAlmostEqual(first["endTime"], second["startTime"])
        self.assertAlmostEqual(second["endTime"], .2225)
        self.assertAlmostEqual(second["velocity"], .4)

    def test_piano_offset_can_end_a_note_before_its_decay(self):
        output = np.zeros((4, 44, 88), dtype=np.float32)
        output[0, 4, 39] = .9
        output[1, 10, 39] = .7
        output[2, 4:11, 39] = .95
        output[2, 11:42, 39] = .2
        note, = decode(output, .44)
        self.assertAlmostEqual(note["endTime"], .1)

    def test_auto_piano_fallback_uses_the_whole_mix(self):
        mix = np.zeros(SR, dtype=np.float32)
        args = (mix[:, None], SR, mix)
        progress = lambda *_: None
        piano_settings = dict(engine="auto", instrument="upright-piano")
        with patch("transcription_models.extract_notes", return_value=([], "Basic Pitch")) as basic, \
             patch("transcription_models.piano_weights", return_value=None):
            notes, engine, warning = transcribe(*args, piano_settings, progress)
            self.assertEqual(engine, "Basic Pitch")
            self.assertIn("unavailable", warning)
            self.assertIn("full mix", warning)
            basic.assert_called_once_with(mix, progress)
        with patch("transcription_models.piano_weights", return_value=Path("piano.onnx")), \
             patch("transcription_models.from_piano", return_value=[{"pitch": 60}]) as piano:
            notes, engine, warning = transcribe(*args, piano_settings, progress)
            self.assertEqual(notes, [{"pitch": 60}])
            self.assertEqual(engine, "High-resolution piano")
            self.assertIsNone(warning)
            piano.assert_called_once()

    def test_repeat(self):
        y = fixture()
        bars, _ = timeline(y,[dict(at=0,bpm=120,meter="4/4")])
        _, _, measures, _ = build_measures(y, [], bars)
        self.assertEqual([m["beats"][0] for m in measures], ["C","Dm","C","Dm","B"])
        self.assertEqual([s["label"] for s in segment(measures)],["A","A","B"])

    def test_changes(self):
        y = fixture()
        bars, _ = timeline(y, [dict(at=0, bpm=120, meter="13/8", key="C major"),
                               dict(at=3.25, bpm=100, meter="5/8", grouping=[2,3],key="B major")])
        self.assertEqual(bars[0]["ticks"][-1],3.25)
        self.assertEqual(bars[1]["ticks"][-1],4.75)
        self.assertEqual(bars[1]["ts"]["grouping"],[2,3])
        self.assertEqual(bars[1]["key"],"B major")
        for n in range(1,33):
            for d in [1,2,4,8,16,32]:
                self.assertEqual(sum(signature(f"{n}/{d}")["grouping"]),n)

    def test_detect_changes(self):
        def clicks(width, step, count):
            y = np.zeros(round(SR*width*step*count))
            for i in range(width*count):
                a = round(SR*i*step)
                y[a:a+300] = (.15 if i%width else .95)*np.sin(np.arange(300)*.4)
            return y
        y = np.concatenate([clicks(13,.25,4), clicks(5,.25,9)])
        bars, _ = timeline(y,[dict(at=0)])
        self.assertEqual([b["ts"]["label"] for b in bars],["13/8"]*4+["5/8"]*9)
        y = np.concatenate([clicks(4,.5,6),clicks(3,.6,8)])
        bars, _ = timeline(y,[dict(at=0)])
        self.assertEqual([b["ts"]["label"] for b in bars],["4/4"]*6+["3/4"]*8)
        self.assertAlmostEqual(bars[-1]["bpm"],100,delta=1)

    def test_key_change(self):
        y = fixture()
        y = np.concatenate([np.tile(y[:2*SR],5), np.tile(y[-2*SR:],5)])
        bars,_=timeline(y,[dict(at=0, bpm=120, meter="4/4")])
        _, _, measures, _ = build_measures(y, [], bars)
        self.assertEqual(measures[0]["key"], "C")
        self.assertEqual(measures[-1]["key"], "B")

    def test_detect(self):
        bars,_=timeline(fixture(),[dict(at=0)])
        self.assertAlmostEqual(bars[0]["bpm"],120,delta=3)
        self.assertEqual([b["ts"]["label"] for b in bars],["4/4"]*5)

    def test_triple_meter_with_eighth_notes_and_tempo_jitter(self):
        y = np.zeros(round(12 * SR))
        for eighth in range(48):
            jitter = .011 * np.sin(eighth * 1.7)
            a = max(0, round(SR * (eighth * .25 + jitter)))
            level = 1 if eighth % 6 == 0 else .26 if eighth % 2 == 0 else .12
            y[a:a + 300] = level * np.sin(np.arange(300) * .4)
        bars, _ = timeline(y, [dict(at=0)])
        self.assertEqual([b["ts"]["label"] for b in bars], ["3/4"] * 8)
        self.assertEqual(len({b["bpm"] for b in bars}), 1)
        self.assertAlmostEqual(bars[0]["bpm"], 120, delta=3)

    def test_inversion_and_lead_preview(self):
        t = np.arange(3 * SR) / SR
        y = sum(.16 * np.sin(2 * np.pi * 440 * 2 ** ((pitch - 69) / 12) * t)
                for pitch in (52, 60, 67))
        y[2*SR:] = 0
        notes = [dict(note_event(pitch, 0, 2, .9), id=str(pitch)) for pitch in (52, 60, 67)]
        notes += [dict(note_event(69, 1, 2, .9), id="69")]
        bars, _ = timeline(y, [dict(at=0, bpm=120, meter="4/4")])
        _, _, measures, _ = build_measures(y, notes, bars)
        self.assertEqual(measures[0]["beats"], ["C/E"] * 4)
        self.assertEqual(measures[1]["beats"], ["N.C."] * 2)
        lead = lead_notes(notes, {"67", "69"})
        self.assertEqual([note["pitch"] for note in lead], [67, 69])
        self.assertEqual(lead[0]["endTime"], lead[1]["startTime"])
        self.assertEqual(notes[2]["endTime"], 2)

    def test_repeat_with_voicing_and_transition_jitter(self):
        harmonies = [["C", "C", "G", "G"], ["F", "F", "G", "G"],
                     ["C/E", "G", "G", "G"], ["F/A", "F", "F", "G"],
                     ["F", "F", "G", "Am"]]
        bars = [dict(index=i, timeSignature=signature("4/4"), grouping=[4],
                     bpm=117 + i, key="C", scale="major", partial=False,
                     beats=beats, startTime=i*2, endTime=i*2+2, confidence=.8)
                for i, beats in enumerate(harmonies)]
        self.assertEqual([s["label"] for s in segment(bars)], ["A", "A", "B"])

    def test_serializes_detected_timing_and_numpy_scalars(self):
        y = np.zeros(round(7.1 * SR))
        for beat in (0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15, 16):
            start = round(beat * .4 * SR)
            y[start:start + 250] = np.sin(np.arange(250) * .4)
        bars, _ = timeline(y, [dict(at=0)])
        self.assertNotEqual(bars[0]["bpm"], 120)
        self.assertTrue(all(type(bar["partial"]) is bool for bar in bars))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "timing.json"
            write_json(path, dict(bars=bars, flag=np.bool_(True), count=np.int64(3)))
            result = json.loads(path.read_text(encoding="utf8"))
            self.assertEqual(result, dict(bars=bars, flag=True, count=3))
            with self.assertRaises(ValueError):
                write_json(path, np.float32(np.nan))
            with self.assertRaises(TypeError):
                write_json(path, object())

    def test_arrangement_reduces_accompaniment_and_retains_performance(self):
        y = fixture()
        bars, _ = timeline(y, [dict(at=0, bpm=120, meter="4/4")])
        notes = []
        melody = []

        def add(pitch, start, length, strength):
            note = dict(note_event(pitch, start, start + length, strength), id=f"test-{len(notes)}")
            notes.append(note)
            return note

        for beat, pitch in enumerate([72, 74, 76, 72, 74, 77, 76, 74, 72, 74, 77, 79]):
            start = beat * .5
            melody.append(add(pitch, start + .015, .34, .86))
            for register in [45, 48, 55, 60, 64, 67]:
                add(register, start, .26, .60)
            add(51, start + .15, .10, .63)
            add(53, start + .37, .09, .61)
        for index, pitch in enumerate([58, 63, 57, 69, 61, 67, 56]):
            melody.append(add(pitch, 6.2 + index * .12, .09, .70))
        notes.sort(key=lambda note: (note["startTime"], note["pitch"]))

        _, _, measures, chords = build_measures(y, notes, bars)
        source_chart = [tuple(bar["beats"]) for bar in measures]
        self.assertIs(score_notes(notes, measures, "exact"), notes)
        self.assertIs(score_notes(notes, measures, "chords"), notes)
        reduction = score_notes(notes, measures, "arrangement")
        lead = [note["id"] for note in reduction if note["part"] == "melody"]
        self.assertEqual(lead, [note["id"] for note in melody])
        self.assertGreater(len(reduction), len(melody))
        self.assertLess(len(reduction), len(notes) / 2)
        self.assertEqual(reduction, [note for bar in measures for note in bar["notes"]])
        self.assertEqual(source_chart, [tuple(bar["beats"]) for bar in measures])
        source = {note["id"]: note for note in notes}
        for note in reduction:
            self.assertEqual({k: v for k, v in note.items() if k != "part"}, source[note["id"]])
            pitches = [other["pitch"] for other in reduction
                       if other["startTime"] <= note["startTime"] < other["endTime"]]
            self.assertLessEqual(len(pitches), 3)
            self.assertEqual(len(pitches), len(set(pitches)))

        with TemporaryDirectory() as folder:
            path = Path(folder) / "arrangement.mid"
            save_midi(dict(notes=reduction, sections=segment(measures), chords=chords), path)
            actual = []
            time = 0.
            for message in mido.MidiFile(path):
                time += message.time
                if message.type in ("note_on", "note_off"):
                    actual.append((time, message.note, message.type))
            expected = sorted((note[field], note["pitch"], kind) for note in reduction
                              for field, kind in [("startTime", "note_on"), ("endTime", "note_off")])
            self.assertEqual(len(actual), len(expected))
            for received, reference in zip(sorted(actual), expected):
                self.assertEqual(received[1:], reference[1:])
                self.assertAlmostEqual(received[0], reference[0], delta=.001)


if __name__=="__main__":
    unittest.main()
