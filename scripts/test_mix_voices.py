import unittest

import numpy as np

from mix_voices import arrange_mix, SR


class MixTests(unittest.TestCase):
    def test_fast_pulse_requires_evidence_and_respects_manual_tempo(self):
        from timeline import arranged_pulse, signature
        bars=[dict(ts=signature('3/4'),bpm=120,partial=False,
                   ticks=[1.5*i+.5*k for k in range(4)]) for i in range(5)]
        times=[i*1.5+k*.125 for i in range(5) for k in (0,2,4,6,7,9,11)]
        self.assertEqual(arranged_pulse(bars,times,[{'bpm':120}]),bars)
        self.assertEqual(arranged_pulse(bars,np.arange(0,7.5,.5),[]),bars)
        result=arranged_pulse(bars,times,[])
        self.assertEqual(len(result),10)
        self.assertTrue(all(b['bpm']==240 and len(b['ticks'])==4 for b in result))
        self.assertEqual(result[-1]['ticks'][-1],7.5)
        for a,b in zip(result,result[1:]):
            self.assertAlmostEqual(a['ticks'][-1],b['ticks'][0])

    def test_reduction_keeps_upper_chord_and_preserves_source(self):
        from arrange import piano_reduction
        from notes import note_event
        bar=dict(bpm=200,partial=False,timeSignature=dict(numerator=3,denominator=4),
                 startTime=0,endTime=.9,chords=[])
        top=dict(note_event(72,0,.21,.94),part='melody',id='a')
        source=[note_event(65,.01,.2,.86)]
        result=piano_reduction([top],source,[bar])
        self.assertEqual([n['pitch'] for n in result],[72,65])
        self.assertTrue(result[1]['upperVoice'])
        self.assertEqual(result[1]['endTime'],result[0]['endTime'])
        self.assertNotIn('reduced',top)
        self.assertEqual(piano_reduction([top],source,[dict(bar,bpm=120)]),[top])
        self.assertEqual(piano_reduction([],source,[bar]),[])

    def test_bass_octave_balance_does_not_split_a_held_note(self):
        from mix_voices import bass_line
        keys=np.arange(28,51)
        energy=np.zeros((50,len(keys)))
        energy[:25,0]=1
        energy[25:,12]=1
        line=bass_line(keys,energy,1.)
        self.assertEqual([n['pitch'] for n in line],[40])
        self.assertAlmostEqual(line[0]['duration'],1.)

    def test_silence(self):
        self.assertEqual(arrange_mix(np.zeros(SR, dtype="f")), [])

    def test_bass_enters_between_lead_attacks(self):
        t = np.arange(SR * 2) / SR
        tone = lambda f: np.sin(2*np.pi*f*t) + .5*np.sin(4*np.pi*f*t)
        y = .3*tone(440) * ((t>.1) & (t<1.6)) + tone(110) * ((t>.6) & (t<1.2))
        notes = arrange_mix(y.astype("f"))
        self.assertTrue(any(n["pitch"] == 69 and n["startTime"] < .2 for n in notes))
        self.assertTrue(any(n["pitch"] == 45 and abs(n["startTime"]-.6)<.08 for n in notes))
        for part in ("melody", "accompaniment"):
            line = [n for n in notes if n["part"] == part]
            self.assertTrue(all(a["endTime"] <= b["startTime"] for a,b in zip(line,line[1:])))
