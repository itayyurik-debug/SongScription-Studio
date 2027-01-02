import { useEffect, useMemo, useRef, useState } from 'react';
import type { SongAnalysis } from '../types';
import {chordEvents} from './chordPlayback';
import { loadSamplePlayer, samplePreset, scheduleClick, type SampleCommand, type SampleEvent } from './instrumentVoices';

let position = 0;
let playing = false;
export const getCurrentTime = () => position;
export const getIsPlaying = () => playing;

const trackNames = ['Bass', 'Middle', 'High'] as const;

export function usePlayer(song: SongAnalysis, audio: AudioBuffer, instrument: string) {
  const context = useRef<AudioContext>();
  const player = useRef<AudioWorkletNode>();
  const attachSamples = useRef<(node: AudioWorkletNode) => void>();
  const pendingLoad = useRef<AbortController>();
  const gains = useRef<{original: GainNode; score: GainNode; bus: GainNode}>();
  const [time, setTime] = useState(0);
  const [running, setRunning] = useState(false);
  const [samplesReady, setSamplesReady] = useState(false);
  const [playbackError, setPlaybackError] = useState('');
  const [rate, setRate] = useState(1);
  const [mix, updateMix] = useState(1);
  const currentMix = useRef(mix);
  const [volume, setVolume] = useState(.75);
  const [click, setClick] = useState(false);
  const [chords,setChords]=useState(song.mode==='chords');
  const guide=useRef(chords);
  function updateMixer(){
    player.current?.port.postMessage({type:'mix',score:currentMix.current,chords:guide.current} satisfies SampleCommand);
  }
  function toggleChords(){
    guide.current=!guide.current;
    setChords(guide.current);
    updateMixer();
  }
  const [muted, setMuted] = useState<string[]>([]);
  const [solo, setSolo] = useState('');
  const [revision, refresh] = useState(0);
  const loading = running && mix > 0 && !samplesReady && !playbackError;
  const taps = useMemo(() => {
    const list = song.fullBand
      ? song.onsets.map(time => ({time, duration: .045, hz: 110, volume: .12, isClick: false}))
      : [];
    for (const bar of song.sections.flatMap(section => section.measures)) {
      const groups = bar.grouping.map((_, i) => bar.grouping.slice(0, i).reduce((a, b) => a + b, 0));
      bar.beatTimes?.slice(0, -1).forEach((time, i) => list.push({
        time, duration: .035, hz: i === 0 ? 1400 : groups.includes(i) ? 1050 : 750,
        volume: i === 0 ? .12 : .07, isClick: true,
      }));
    }
    return list.sort((a, b) => a.time - b.time);
  }, [song]);

  function seek(t: number) {
    position = Math.max(0, Math.min(t, audio.duration));
    setTime(position);
    refresh(value => value + 1);
  }

  function setMix(value: number) {
    currentMix.current = value;
    if(song.mode==='chords'){
      guide.current=value>0;
      setChords(guide.current);
    }
    updateMixer();
    updateMix(value);
  }

  function toggle() {
    if (running) {
      setRunning(false);
      return;
    }
    const ctx = context.current ??= new AudioContext();
    void ctx.resume();
    if (!player.current && !pendingLoad.current) {
      const pending = new AbortController();
      pendingLoad.current = pending;
      setPlaybackError('');
      void loadSamplePlayer(ctx, pending.signal).then(node => {
        player.current = node;
        setSamplesReady(true);
        attachSamples.current?.(node);
      }).catch(() => {
        if (!pending.signal.aborted) {
          setPlaybackError('Instrument samples could not load. Press Play to retry, or select Original to hear the recording.');
          if (currentMix.current > 0) setRunning(false);
        }
      }).finally(() => {
        pendingLoad.current = undefined;
      });
    }
    if (position >= audio.duration) seek(0);
    setRunning(true);
  }

  function stop() {
    setRunning(false);
    seek(0);
  }

  useEffect(() => () => {
    pendingLoad.current?.abort();
    player.current?.port.close();
    void context.current?.close();
    position = 0;
    playing = false;
  }, []);

  useEffect(() => {
    const nodes = gains.current;
    if (!nodes) return;
    const now = nodes.bus.context.currentTime;
    nodes.original.gain.setTargetAtTime(1 - mix, now, .008);
    nodes.score.gain.setTargetAtTime(mix, now, .008);
    nodes.bus.gain.setTargetAtTime(volume, now, .008);
  }, [mix, volume]);

  useEffect(() => {
    const ctx = context.current;
    if (!ctx || !running || loading) return;
    const bus = ctx.createGain(), original = ctx.createGain(), score = ctx.createGain();
    gains.current = {original, score, bus};
    const scoreLimiter = ctx.createDynamicsCompressor();
    scoreLimiter.threshold.value = -14;
    scoreLimiter.knee.value = 13;
    scoreLimiter.ratio.value = 4;
    scoreLimiter.attack.value = .003;
    scoreLimiter.release.value = .12;
    score.gain.value = mix;
    score.connect(scoreLimiter).connect(bus);
    bus.gain.value = volume;
    bus.connect(ctx.destination);
    original.gain.value = 1 - mix;
    original.connect(bus);
    const source = ctx.createBufferSource();
    source.buffer = audio;
    source.playbackRate.value = rate;
    source.connect(original);
    const start = ctx.currentTime + .035;
    const offset = position;
    let connectedSamples: AudioWorkletNode | undefined;
    function attachSampleRun(samples: AudioWorkletNode, sampleStart = start) {
      if (connectedSamples || !ctx) return;
      const sampleOffset = offset + (sampleStart - start) * rate;
      const transpose = 12 * Math.log2(rate);
      const shift = Math.round(transpose);
      const bend = Math.round(8192 + (transpose - shift) * 4096);
      const drums = instrument === 'drum-kit';
      const events: SampleEvent[] = chordEvents(song.chords,sampleOffset,sampleStart,rate,shift);
      for (const note of song.notes) {
        const release=note.detached ? note.startTime+.68*note.duration : note.endTime;
        if (release <= sampleOffset || !Number.isFinite(note.pitch) || note.velocity <= 0) continue;
        const channel = note.pitch < 48 ? 0 : note.pitch < 65 ? 1 : 2;
        const track = trackNames[channel];
        if (song.fullBand && (muted.includes(track) || (solo && solo !== track))) continue;
        const key = drums
          ? Math.max(35, Math.min(81, Math.round(note.pitch)))
          : Math.max(0, Math.min(127, Math.round(note.pitch) + shift));
        const at = sampleStart + Math.max(0, note.startTime - sampleOffset) / rate;
        const end = Math.max(at + .016, start + (release - offset) / rate);
        const velocity = Math.max(1, Math.min(127, Math.round(127 * note.velocity *
          (note.part === 'accompaniment' ? .8 : 1))));
        events.push(
          {time: at, channel: drums ? 9 : channel, key, velocity},
          {time: end, channel: drums ? 9 : channel, key, velocity: 0},
        );
      }
      events.sort((a, b) => a.time - b.time || a.velocity - b.velocity);
      connectedSamples = samples;
      samples.connect(scoreLimiter);
      samples.port.postMessage({type: 'play', ...samplePreset(instrument), bend, events} satisfies SampleCommand);
      updateMixer();
    }
    attachSamples.current = samples => attachSampleRun(samples, Math.max(start, ctx.currentTime + .035));
    if (player.current) attachSampleRun(player.current);
    source.start(start, offset);
    playing = true;
    let cursor = 0;
    function tick() {
      if (!ctx) return;
      position = offset + Math.max(0, ctx.currentTime - start) * rate;
      setTime(position);
      if (position >= audio.duration) {
        stop();
        return;
      }
      while (cursor < taps.length && taps[cursor].time < position + .18 * rate) {
        const tap = taps[cursor++];
        if (tap.time + tap.duration <= position) continue;
        if (tap.isClick ? !click : muted.includes('Attacks') || (solo && solo !== 'Attacks')) continue;
        const at = Math.max(ctx.currentTime, start + (tap.time - offset) / rate);
        const end = Math.max(at + .016, start + (tap.time + tap.duration - offset) / rate);
        scheduleClick(ctx, tap.isClick ? bus : score, tap.isClick ? tap.hz : tap.hz * rate, tap.volume, at, end);
      }
    }

    tick();
    const id = window.setInterval(tick, 40);
    return () => {
      clearInterval(id);
      gains.current = undefined;
      playing = false;
      source.stop();
      bus.disconnect();
      attachSamples.current = undefined;
      if (connectedSamples) {
        connectedSamples.port.postMessage({type: 'stop'} satisfies SampleCommand);
        connectedSamples.disconnect(scoreLimiter);
      }
    };
  }, [song, taps, audio, instrument, running, loading, rate, revision, click, muted, solo]);

  return {
    time, running: running && !loading, loading, playbackError, toggle, stop, seek, chords, toggleChords,
    rate, setRate, mix, setMix, volume, setVolume, click, setClick, muted, setMuted, solo, setSolo,
  };
}
