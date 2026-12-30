import unittest

import numpy as np

from mix_voices import arrange_mix, SR


class MixTests(unittest.TestCase):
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
