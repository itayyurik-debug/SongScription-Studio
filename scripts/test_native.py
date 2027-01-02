import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
import native_piano as piano
from transcribe_ai import local_notes


class PianoTests(unittest.TestCase):
    def test_quick_steps_release_only_when_the_old_key_fades(self):
        from piano_focus import trim_run_tails, SR
        from notes import note_event
        notes=[note_event(p,.1+i*.12,.1+i*.12+.2,.9) for i,p in enumerate((64,67,69,70,72,75))]
        t=np.arange(SR)/SR
        first=np.sin(2*np.pi*440*t)*(t>=.34)
        second=np.sin(2*np.pi*440*2**(1/12)*t)*(t>=.46)
        for signal in (np.zeros_like(t),first+second):
            self.assertEqual(trim_run_tails(signal,[v.copy() for v in notes]),notes)
        result=trim_run_tails(first*(t<.46)+second,[v.copy() for v in notes])
        self.assertAlmostEqual(result[2]['endTime'],.46)
        self.assertAlmostEqual(result[2]['duration'],.12)
        self.assertEqual(result[3:],notes[3:])

    def test_repeated_chords_need_local_inner_attacks(self):
        from piano_focus import verify_motifs, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        phase=2*np.pi*440*t
        burst=(t>=1.) & (t<1.12)
        waveform=np.sin(phase)+.3*np.sin(2*phase)+.16*np.sin(3*phase)
        notes=[note_event(p,s,s+.12,.9) for s in (.2,.6,1.,1.4)
               for p in ((65,72) if s==1. else (65,69,72))]
        self.assertEqual(verify_motifs(np.zeros_like(t),notes),notes)
        self.assertEqual(verify_motifs(waveform,notes),notes)
        self.assertEqual(verify_motifs(burst*np.sin(phase),notes),notes)
        self.assertEqual(verify_motifs(burst*waveform,notes[:-3]),notes[:-3])
        found=verify_motifs(burst*waveform,notes)
        self.assertEqual([n['pitch'] for n in found if n['startTime']==1.],[65,69,72])
        self.assertEqual(verify_motifs(burst*waveform,found),found)
        adjacent=sorted(notes+[note_event(68,.95,1.08,.9)],key=lambda n:n['startTime'])
        self.assertEqual(verify_motifs(burst*waveform,adjacent),adjacent)

    def test_android_and_desktop_use_the_same_local_analysis(self):
        import json
        from transcribe_ai import analyze_pcm, numpy_scalar
        sr = 22050
        x = np.arange(sr*4)/sr
        y = (np.sin(2*np.pi*440*x)*np.exp(-4*(x % .5))).astype('f')[:,None]
        settings = json.dumps(dict(instrument="acoustic-piano", engine="ensemble"))
        with TemporaryDirectory() as folder:
            def run(cache):
                result = analyze_pcm(y, sr, "test.wav", "test", cache, "false", "exact",
                                     '[{"at":0,"meter":"3/4"}]', settings, lambda *_: None)
                return json.loads(json.dumps(result, default=numpy_scalar, allow_nan=False))
            mobile = run(None)
            self.assertIn('Studio Piano DSP', mobile['engine'])
            self.assertTrue(mobile['notes'])
            self.assertEqual(mobile['timeSignature']['label'], '3/4')
            self.assertEqual(mobile, run(Path(folder)))
            self.assertEqual(mobile, run(Path(folder)))

    def test_repeated_octave_image_requires_weak_upper_harmonics(self):
        from piano_focus import review_octaves, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        phase=2*np.pi*440*t
        attacks=[.3,.8,1.3]
        gate=sum((t>=s)&(t<s+.12) for s in attacks)
        notes=[note_event(p,s,s+.12,.91) for s in attacks for p in [69,81]]
        wave=gate*(np.sin(phase)+.8*np.sin(2*phase)+.32*np.sin(5*phase))
        self.assertEqual([n['pitch'] for n in review_octaves(wave,notes)],[69]*3)
        self.assertEqual(review_octaves(wave,notes[:4]),notes[:4])
        self.assertEqual(review_octaves(wave+gate*.3*np.sin(6*phase),notes),notes)

    def test_missing_fundamental_requires_odd_partials_and_context(self):
        from piano_focus import masked_octaves, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        phase=2*np.pi*440*2**((40-69)/12)*t
        gate=(t>=1.5)&(t<1.68)
        pairs=[note_event(p,s,s+.12,.9) for s in [.2,.6,1.] for p in (40,52)]
        notes=pairs+[note_event(52,1.5,1.67,.9)]
        upper=gate*(np.sin(2*phase)+.4*np.sin(4*phase))
        both=upper+gate*(.21*np.sin(3*phase)+.1*np.sin(5*phase))
        self.assertEqual(list(masked_octaves(both,notes)),[(1.5,40,1.67)])
        self.assertFalse(list(masked_octaves(upper,notes)))
        self.assertFalse(list(masked_octaves(both,notes[2:])))
        self.assertFalse(list(masked_octaves(both,notes+[note_event(40,1.5,1.67,.9)])))

    def test_sparse_audio_frames_match_dense_view(self):
        from notes import audio_windows
        for x in (np.arange(121), np.arange(244)[::2], np.arange(113)[::-1]):
            actual = audio_windows(x, 17, 6)
            np.testing.assert_array_equal(actual, np.lib.stride_tricks.sliding_window_view(x, 17)[::6])
            self.assertFalse(actual.flags.writeable)
        for width, hop in ((0, 2), (114, 2), (1, 0)):
            with self.assertRaises(ValueError):
                audio_windows(x, width, hop)

    def test_clean_native_piano_keeps_low_keys_and_performance_times(self):
        from piano_focus import piano_events
        from notes import note_event
        raw=[dict(note_event(36+i%24,i*.1,i*.1+.065,.95),id=f"native-{i}") for i in range(42)]
        raw[-1]["confidence"]=.4
        self.assertEqual(piano_events(np.zeros(22050),raw),raw[:-1])
        with patch("piano_focus.spectrum",side_effect=RuntimeError("check mix")):
            for n in raw[:6]:
                n["pitch"]=26
            with self.assertRaisesRegex(RuntimeError,"check mix"):
                piano_events(np.zeros(22050),raw)

    def test_clean_attacks_preserve_releases_and_do_not_overlap(self):
        from piano_focus import clean_attacks
        from notes import note_event
        raw=[note_event(48,0,.12,.95),note_event(48,.12,.30,.95),note_event(62,.45,.6,.95)]
        features=np.zeros((3,21))
        features[:,0:2]=1
        features[:,15]=.2
        with patch("piano_focus.piano_descriptors",return_value=features):
            result=clean_attacks(np.ones(22050),raw)
        self.assertEqual([n["endTime"] for n in result],[.12,.30,.6])
        self.assertEqual(result[1]["startTime"],.12)
        self.assertLess(result[2]["startTime"],.45)
        self.assertEqual(raw[2]["startTime"],.45)

    def test_pulse_line_preserves_silent_holes(self):
        from piano_focus import clarify_runs
        from notes import note_event
        raw = [dict(note_event(60+i%5,i*.1,i*.1+.08,.9),id=str(i))
               for i in range(20) if i!=9]
        self.assertEqual(clarify_runs(np.zeros(44100),raw),raw)

    def test_bass_pair_needs_independent_lower_harmonics(self):
        from piano_focus import recover_parts, SR
        from notes import note_event
        t = np.arange(SR)/SR
        f = 440 * 2**((40-69)/12)
        raw = [dict(note_event(52,a,a+.2,.91),id=str(a)) for a in (.2,.6)]
        gate = ((t>.2)&(t<.4)) | ((t>.6)&(t<.8))
        tone = lambda k: np.sin(2*np.pi*f*k*t)*gate
        self.assertEqual(recover_parts(tone(2),raw),raw)
        result = recover_parts(tone(2)+.5*tone(1)+.4*tone(3),raw)
        self.assertEqual([n["pitch"] for n in result],[40,52,40,52])
        self.assertEqual(recover_parts(tone(2)+.5*tone(1)+.4*tone(3),result),result)

    def test_treble_hole_above_bass_requires_an_attack(self):
        from piano_focus import recover_parts, SR
        from notes import note_event
        raw=[dict(note_event(60+i%5,.1*i,.1*i+.08,.9),id=str(i))
             for i in range(20) if i!=9]
        raw.extend(dict(note_event(45,i*.5,i*.5+.2,.8),id=f"low{i}") for i in range(4))
        raw.sort(key=lambda n:(n['startTime'],n['pitch']))
        t=np.arange(SR*2)/SR
        self.assertEqual(recover_parts(t*0,raw),raw)
        f=440*2**((64-69)/12)
        y=(np.sin(2*np.pi*f*t)+.5*np.sin(4*np.pi*f*t))*((t>.9)&(t<.99))
        result=recover_parts(y,raw)
        added=[n for n in result if n["id"].startswith("recheck-")]
        self.assertEqual([n["pitch"] for n in added],[64])
        self.assertAlmostEqual(added[0]["startTime"],.9)

    def test_bass_tail_stops_at_reattack_or_silence(self):
        from piano_focus import bass_releases, SR
        from notes import note_event
        t=np.arange(SR)/SR
        f=440*2**((48-69)/12)
        tone=np.sin(2*np.pi*f*t)+.4*np.sin(4*np.pi*f*t)
        notes=[note_event(48,.12,.24,.9),note_event(48,.31,.5,.88)]
        bass_releases(tone*(t<.42),notes)
        self.assertGreater(notes[0]["endTime"],.28)
        self.assertLessEqual(notes[0]["endTime"],.31)
        self.assertEqual(notes[1]["endTime"],.5)

    def test_local_phrase_checks_silence_and_protects_confident_octaves(self):
        from piano_focus import refine_phrases
        from notes import SR, note_event
        notes=[dict(note_event(60+i%5,i*.1,i*.1+.08,.9),id=str(i))
               for i in range(20) if i!=9]
        t=np.arange(2*SR)/SR
        phase=2*np.pi*440*2**((64-69)/12)*t
        audio=(np.sin(phase)+.5*np.sin(2*phase))*((t>.9)&(t<.99))
        self.assertEqual(refine_phrases(np.zeros_like(audio),notes),notes)
        filled=refine_phrases(audio,notes)
        self.assertEqual(len(filled),20)
        self.assertEqual(filled[9]['pitch'],64)
        self.assertAlmostEqual(filled[9]['startTime'],.9,places=2)
        notes.insert(9,dict(note_event(76,.9,.98,.52),id="octave"))
        corrected=refine_phrases(audio,notes)
        self.assertEqual(len(corrected),20)
        self.assertEqual(corrected[9]['pitch'],64)
        notes[9]['confidence']=.95
        self.assertEqual(refine_phrases(audio,notes),notes)

    def test_weak_bass_needs_odd_harmonics(self):
        from piano_focus import weak_bass_pair
        from notes import SR
        t=np.arange(SR)/SR
        phase=2*np.pi*440*2**((38-69)/12)*t
        gate=(t>=.2)&(t<.30)
        octave=np.sin(2*phase)+.60*np.sin(4*phase)
        bass=octave+.13*np.sin(phase)+.24*np.sin(3*phase)
        self.assertTrue(weak_bass_pair(gate*bass,.2,38))
        self.assertFalse(weak_bass_pair(gate*octave,.2,38))
        self.assertFalse(weak_bass_pair(gate*0.,.2,38))

    def test_adjacent_keys_need_independent_support(self):
        from piano_focus import resolve_clashes, SR
        from notes import note_event
        t=np.arange(SR)/SR
        def tone(p):
            phase=2*np.pi*440*2**((p-69)/12)*t
            return (np.sin(phase)+.4*np.sin(2*phase))*((t>=.2)&(t<.45))
        pair=[dict(note_event(p,.2,.45,.9),id=str(p)) for p in (72,73)]
        single=tone(73)
        self.assertEqual(resolve_clashes(single,pair),pair[1:])
        self.assertEqual(resolve_clashes(single,pair[::-1]),pair[1:])
        self.assertEqual(resolve_clashes(single+tone(72),pair),pair)

    def test_sustained_tone_merges_but_new_attack_survives(self):
        from piano_focus import resolve_clashes, SR
        from notes import note_event
        t=np.arange(SR)/SR
        tone=np.sin(2*np.pi*440*t)*((t>=.2)&(t<.46))
        notes=[dict(note_event(69,s,s+.13,.9),id=str(i)) for i,s in enumerate((.2,.33))]
        merged=resolve_clashes(tone,notes)
        self.assertEqual(len(merged),1)
        self.assertAlmostEqual(merged[0]['duration'],.26)
        self.assertEqual(resolve_clashes(tone*((t<.27)|(t>=.33)),notes),notes)
        self.assertAlmostEqual(notes[0]['duration'],.13)

    def test_dynamics_follow_the_recorded_attacks(self):
        from piano_focus import shape_dynamics
        from notes import note_event
        notes=[note_event(60,t,t+.13,.99) for t in (0,.5)]
        energy=np.zeros((50,88))
        energy[0,39]=.05
        energy[25,39]=.8
        shape_dynamics(notes,energy)
        self.assertLess(notes[0]['velocity'],notes[1]['velocity'])
        self.assertLess(notes[1]['velocity'],1.)

    def test_repeated_partner_requires_a_fresh_centered_attack(self):
        from piano_focus import restore_pairs, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        events=[note_event(k,s,s+.13,.9) for s in (.2,.6,1.,1.4)
                for k in ((65,69) if s not in (.6,1.4) else (65,))]
        phase=2*np.pi*440*t
        tone=np.sin(phase)+.28*np.sin(2*phase)
        self.assertEqual(list(restore_pairs(tone,events)),[])
        gate=(t>=.6)&(t<.75)
        self.assertEqual(list(restore_pairs(gate*tone,events)),[(.6,69,.73)])
        self.assertEqual(list(restore_pairs(gate*np.sin(phase),events)),[])

    def test_masked_bass_needs_a_synchronized_moving_line(self):
        from piano_focus import restore_bass, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        audio=np.zeros_like(t)
        notes=[]
        raw=[]
        for i,key in enumerate((40,43,45,40,43,45)):
            s=.15+i*.3
            notes.append(note_event(68+i%2,s,s+.1,.9))
            raw.append(note_event(key-12,s,s+.2,.85))
            phase=2*np.pi*440*2**((key-69)/12)*t
            audio+=((t>=s)&(t<s+.21))*(np.sin(phase)+.4*np.sin(2*phase)+.3*np.sin(3*phase))
        bass=list(restore_bass(audio,notes,raw))
        self.assertEqual([p for _,p,_ in bass],[40,43,45,40,43,45])
        self.assertTrue(all(.14<e-s<.29 for s,_,e in bass))
        self.assertFalse(list(restore_bass(audio,[],raw)))
        self.assertFalse(list(restore_bass(audio,notes,raw[:3])))
        self.assertFalse(list(restore_bass(np.zeros_like(t),notes,raw)))
        self.assertFalse(list(restore_bass(audio,sorted(notes+[
            note_event(p,s,e,.9) for s,p,e in bass],key=lambda n:n['startTime']),raw)))

    def test_octave_image_requires_repetition_and_weak_upper_partials(self):
        from piano_focus import review_octaves, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        line=[]
        tone=np.zeros_like(t)
        real=np.zeros_like(t)
        phase=2*np.pi*440*t
        for i in range(19):
            s=.1+i*.1
            p=81 if i in (3,8,13) else 69+i%3
            line.append(dict(note_event(p,s,s+.08,.91),id=str(i)))
            if p==81:
                gate=(t>=s)&(t<s+.09)
                tone+=gate*(.6*np.sin(phase)+np.sin(2*phase))
                real+=gate*.45*np.sin(6*phase)
        self.assertEqual(review_octaves(tone,line[:12]),line[:12])
        fixed=review_octaves(tone,line)
        self.assertEqual([fixed[j]['pitch'] for j in (3,8,13)],[69]*3)
        self.assertEqual(review_octaves(tone+real,line),line)
        self.assertEqual(line[3]['pitch'],81)

    def test_paired_decay_respects_the_next_strike_and_silence(self):
        from piano_focus import octave_releases, SR
        from notes import note_event
        t=np.arange(SR)/SR
        phase=2*np.pi*440*2**((40-69)/12)*t
        tone=(np.sin(phase)+.6*np.sin(2*phase)+.4*np.sin(3*phase))*(t<.48)
        pair=[note_event(p,.1,.24,.92) for p in (40,52)]
        pair.append(note_event(52,.37,.6,.9))
        octave_releases(t*0,pair)
        self.assertEqual(pair[0]['endTime'],.24)
        octave_releases(tone,pair)
        for n in pair[:2]:
            self.assertGreater(n['endTime'],.32)
            self.assertLessEqual(n['endTime'],.37)
            self.assertAlmostEqual(n['duration'],n['endTime']-n['startTime'])

    def test_running_voice_needs_a_real_attack(self):
        from piano_focus import running_voice, SR
        from notes import note_event
        t=np.arange(3*SR)/SR
        line=[note_event(63+i%5,i*.1,i*.1+.07,.9) for i in range(25) if i!=12]
        self.assertFalse(list(running_voice(t*0,line)))
        phase=2*np.pi*440*2**((65-69)/12)*t
        tone=(np.sin(phase)+.3*np.sin(2*phase))*((t>1.2)&(t<1.29))
        recovered=list(running_voice(tone,line))
        self.assertEqual(len(recovered),1)
        self.assertEqual(recovered[0][1],65)
        self.assertAlmostEqual(recovered[0][0],1.2)

    def test_repeated_bass_recovers_only_supported_octave_in_context(self):
        from piano_focus import recurring_bass, SR
        from notes import note_event
        t=np.arange(2*SR)/SR
        notes=[note_event(p,s,s+.14,.9) for s in (.2,.6) for p in (40,52)]
        raw=[note_event(52,1.,1.14,.94)]
        phase=2*np.pi*440*2**((40-69)/12)*t
        high=np.sin(2*phase)+.35*np.sin(4*phase)
        gate=(t>=1.)&(t<1.14)
        both=gate*(.45*np.sin(phase)+high+.25*np.sin(3*phase))
        self.assertEqual([p for _,p,_ in recurring_bass(both,notes,raw)],[52,40])
        self.assertFalse(list(recurring_bass(both,[],raw)))
        self.assertNotIn(40,[p for _,p,_ in recurring_bass(high*gate,notes,raw)])
        self.assertFalse(list(recurring_bass(t*0,notes,raw)))

    def test_repeat_only_recovers_a_local_attack(self):
        from piano_focus import verify_motifs, SR
        from notes import note_event
        # Repeating timing fixture with a missing attack in the middle pass.
        keys=[42,64,67,69,71,45,64,67,69,71,47,64,67,69,71,66]
        notes=[note_event(keys[i%16],i*.1,i*.1+.09,.9) for i in range(48) if i!=24]
        silent=np.zeros(5*SR)
        self.assertEqual(verify_motifs(silent,notes),notes)
        x=np.arange(len(silent))/SR
        phase=2*np.pi*440*x
        tone=((x>=2.4)&(x<2.51))*(np.sin(phase)+.3*np.sin(2*phase))
        result=verify_motifs(tone,notes)
        self.assertEqual(len(result),len(notes)+1)
        self.assertAlmostEqual(result[24]['startTime'],2.4)
        self.assertEqual(result[24]['pitch'],69)
        self.assertEqual(verify_motifs(tone,result),result)
        self.assertEqual(verify_motifs(tone,notes[:20]),notes[:20])
        self.assertEqual(verify_motifs(((x>=2.4)&(x<2.51))*np.sin(2*phase),notes),notes)

    def test_alternating_bass_needs_an_independent_rise(self):
        from piano_focus import verify_motifs, SR
        from notes import note_event
        notes=[note_event(40+i%2,i*.4,i*.4+.15,.9) for i in range(5)]
        x=np.arange(2*SR)/SR
        phase=2*np.pi*440*2**((52-69)/12)*x
        tone=np.sin(phase)+.3*np.sin(2*phase)
        self.assertEqual(verify_motifs(tone,notes),notes)
        result=verify_motifs(((x>=1)&(x<1.14))*tone,notes)
        self.assertEqual(len(result),6)
        self.assertEqual(result[3]['pitch'],52)
        self.assertAlmostEqual(result[3]['startTime'],1)

    def test_regular_run_requires_audio_evidence(self):
        from piano_focus import recover_runs
        from notes import note_event
        events=[note_event(p,t,t+.08,.9) for p,t in zip([62,64,65,69,71],[0,.1,.2,.4,.5])]
        spectrum=np.zeros((40,88))
        recover_runs(spectrum,events)
        self.assertEqual(len(events),5)
        spectrum[15:18,67-21]=1
        recover_runs(spectrum,events)
        self.assertEqual([n["pitch"] for n in events],[62,64,65,67,69,71])

    def test_bass_requires_independent_attack(self):
        from piano_focus import recover_bass
        from notes import note_event
        events=[]
        raw=[note_event(38,.3,.55,.9)]
        recover_bass(np.zeros(22050),events,raw)
        self.assertFalse(events)
        with patch("piano_focus.octave_attack",return_value=True):
            recover_bass(np.zeros(22050),events,raw+raw)
        self.assertEqual([n["pitch"] for n in events],[38])

    def test_chord_extensions_require_evidence(self):
        from transcribe_ai import classify
        profile=np.zeros(12)
        profile[[0,4,7,10]]=1
        profile[5]=.6
        self.assertEqual(classify(profile)[1:],("C","7"))
        profile[2]=1
        self.assertEqual(classify(profile)[1:],("C","9"))
        profile[2]=.1
        self.assertEqual(classify(profile)[1:],("C","7"))

    def test_verified_reattack_splits_only_the_same_key(self):
        from verify_piano import recover_attacks
        from notes import note_event
        events=[note_event(60,0,.7,.8),note_event(48,0,.7,.9),note_event(64,.3,.6,.8)]
        support=np.zeros(16)
        support[[2,7,8,10,11]]=1
        with patch('verify_piano.proposals',return_value=[(.24,60,support,.8),(.42,60,support,.8)]):
            recover_attacks(np.ones((50,88)),events,[],1.)
        self.assertEqual([n['endTime'] for n in events if n['pitch']==60],[.24,.42,.78])
        self.assertEqual(events[0]['endTime'],.7)

    def test_no_verifier_notes_in_silence(self):
        from verify_piano import proposals
        self.assertEqual(list(proposals(np.zeros((120,88)),[],[])),[])

    def test_manual_meter_limits(self):
        from timeline import signature
        self.assertEqual(signature('64/32')['numerator'],64)
        self.assertEqual(sum(signature('13/8')['grouping']),13)
        with self.assertRaises(ValueError):
            signature('65/4')

    def test_analysis_preserves_opposite_polarity_audio(self):
        from transcribe_ai import analysis_mix
        left=np.sin(np.arange(1000)*.1).astype('f')
        stereo=np.column_stack([left,-left])
        np.testing.assert_allclose(analysis_mix(stereo),left)
        np.testing.assert_allclose(stereo[:,1],-left)

    def test_reed_silence_and_phrase_support(self):
        from ensemble import track,check_phrases
        from notes import note_event
        self.assertFalse(track(np.zeros(22050,'f'),'alto-sax',{},lambda *_:None))
        events=[note_event(65,1,1.1,.9),note_event(65,12,12.6,.9),note_event(64,13,14,.9)]
        keep=check_phrases(events,np.zeros((1500,2)),np.array([64,65]),.04)
        self.assertEqual([n['startTime'] for n in keep],[12,13])

    def test_checked_tail_needs_sound_and_stops_before_reattack(self):
        from piano_focus import check_releases
        from notes import note_event
        notes=[note_event(69,.1,.25,.9),note_event(69,.36,.64,.9)]
        signal=np.sin(2*np.pi*440*np.arange(piano.RATE)/piano.RATE)
        signal[int(.55*piano.RATE):]=0
        check_releases(signal,notes)
        self.assertGreater(notes[0]['endTime'],.3)
        self.assertLessEqual(notes[0]['endTime'],.36)
        self.assertEqual(notes[1]['endTime'],.64)

    def test_octave_recovery_requires_independent_lower_partials(self):
        from notes import note_event
        from piano_focus import recover_lower_octaves

        time = np.arange(piano.RATE) / piano.RATE - .25
        struck = np.maximum(time, 0)
        envelope = (1 - np.exp(-struck / .004)) * np.exp(-struck / .12)

        def recover(partials, shape=envelope):
            signal = shape * sum(
                amplitude * np.sin(2 * np.pi * hz * time)
                for hz, amplitude in partials
            )
            events = [note_event(69, .25, .56, .94)]
            recover_lower_octaves(signal, events, [[] for _ in range(88)])
            return [note['pitch'] for note in events]

        upper = [(440, 1), (880, .41), (1320, .2)]
        self.assertEqual(recover(upper), [69])
        self.assertEqual(recover(upper + [(220, .4)]), [69])
        octave = upper + [(220, .4), (660, .13), (1100, .08)]
        self.assertEqual(recover(octave), [57, 69])
        self.assertEqual(recover(octave, 1 - np.exp(-struck / .004)), [69])

    def test_pitch_and_phase(self):
        # At A0 the 62-cycle filter needs 2.25 s of real input for a steady phase.
        time = np.arange(3*piano.RATE)/piano.RATE
        center = len(time)//(2*piano.HOP)
        for midi in (21,36,60,69,87,108):
            hz = 440*2**((midi-69)/12)
            spectrum,phase = piano.features(np.sin(2*np.pi*(hz+.25)*time))
            self.assertEqual(int(spectrum[center,1,1:264:3].argmax()),midi-21)
            self.assertAlmostEqual(float(phase[center,midi-21]),.25,delta=.09)

    def test_calibration(self):
        with np.load(piano.CALIBRATION) as data:
            templates = data['spectra']
        weights = piano.activations(templates,templates)
        np.testing.assert_array_equal(weights.argmax(axis=1),np.arange(88))

    def test_retrigger_and_silence(self):
        self.assertFalse(piano.detect(np.zeros(22050),lambda *_:None))
        w = np.zeros((100,88))
        w[4:30,39] = 1
        w[30:40,39] = .3
        w[40:60,39] = 1
        w[80:90,39] = .8
        notes = piano.decode(w,np.zeros_like(w),100*piano.DT)
        self.assertEqual([n['pitch'] for n in notes],[60]*3)
        self.assertLess(notes[1]['endTime'],notes[2]['startTime'])

    def test_cache(self):
        with TemporaryDirectory() as folder, patch('transcribe_ai.transcribe',return_value=([{'pitch':60}],'Studio Piano DSP',None)) as call:
            y = np.ones(22050,np.float32)
            def run():
                return local_notes(y,22050,y,{'engine':'native'},lambda *_:None,Path(folder))
            run()[0][0]['pitch']=70
            self.assertEqual(run()[0][0]['pitch'],60)
            self.assertEqual(call.call_count,1)
            y[100]=0
            run()
            self.assertEqual(call.call_count,2)
