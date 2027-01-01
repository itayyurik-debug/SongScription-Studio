// Run with node scripts/test-offline-recheck.mjs from the project root.
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';

const bundle = buildSync({
  entryPoints: ['src/lib/offlineRecheck.ts'], bundle: true,
  platform: 'node', write: false,
}).outputFiles[0].text;
const module = {};
new Function('module', bundle)(module);
const {recheckParts, resolveClashes} = module.exports;
const sr = 22050;
function note(pitch, startTime, duration, confidence = .9) {
  return {id: String(startTime), pitch, startTime, duration, confidence,
    endTime: startTime + duration};
}
function tone(pitch, start, stop, levels) {
  const data = new Float32Array(2 * sr);
  const step = 2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12) / sr;
  for (let i = Math.ceil(sr * start); i < stop * sr; i++) {
    levels.forEach((level, k) => data[i] += level * Math.sin(step * i * (k + 1)));
  }
  return data;
}

const line = Array.from({length: 20}, (_, i) => note(60 + i % 5, i / 10, .08));
line.splice(9, 1);
assert.deepEqual(recheckParts(new Float32Array(2 * sr), line), line);
const audio = tone(64, .9, .99, [1, .5]);
const restored = recheckParts(audio, line);
assert.equal(restored.length, 20);
assert.equal(restored[9].pitch, 64);
assert.ok(Math.abs(restored[9].startTime - .9) < .01);
line.splice(9, 0, note(76, .9, .08, .52));
assert.equal(recheckParts(audio, line)[9].pitch, 64);
line[9].confidence = .95;
assert.deepEqual(recheckParts(audio, line), line);

const low = [note(50, .2, .13), note(50, .9, .13)];
assert.deepEqual(recheckParts(tone(38, .2, .30, [0, 1, 0, .6]), low), low);
const bass = recheckParts(tone(38, .2, .30, [.13, 1, .24, .6]), low);
assert.equal(bass.length, 3);
assert.equal(bass[0].pitch, 38);
const pair = [note(72, .2, .25), note(73, .2, .25)];
const single = tone(73, .2, .45, [1, .4]);
assert.deepEqual(resolveClashes(single, pair), [pair[1]]);
assert.deepEqual(resolveClashes(single, [...pair].reverse()), [pair[1]]);
const second = tone(72, .2, .45, [1, .4]);
assert.deepEqual(resolveClashes(single.map((x, i) => x + second[i]), pair), pair);
const held = tone(69, .2, .46, [1]);
const repeats = [note(69, .2, .13), note(69, .33, .13)];
const merged = resolveClashes(held, repeats);
assert.equal(merged.length, 1);
assert.equal(merged[0].endTime, .46);
held.fill(0, Math.round(.27 * sr), Math.round(.33 * sr));
assert.deepEqual(resolveClashes(held, repeats), repeats);
const chords = [.2, .6, 1, 1.4].flatMap((s,i)=>i%2?[note(65,s,.13)]:[note(65,s,.13),note(69,s,.13)]);
assert.equal(recheckParts(tone(69, .6, .75, [1,.28]), chords).length, 7);
assert.equal(recheckParts(tone(69, .6, .75, [1]), chords).length, 6);
const walking = [40,43,45,40,43,45], mix = new Float32Array(2*sr);
const upper = [], raw = [];
walking.forEach((p,i)=>{
  const t=.15+i*.3, sample=tone(p,t,t+.21,[1,.4,.3]);
  upper.push(note(68+i%2,t,.1));
  raw.push(note(p-12,t,.2));
  for(let j=0;j<mix.length;j++)mix[j]+=sample[j];
});
assert.deepEqual(recheckParts(mix, upper, raw).filter(n=>n.pitch<60).map(n=>n.pitch), walking);
assert.equal(recheckParts(mix, upper, raw.slice(0,3)).length, upper.length);
assert.equal(recheckParts(mix, [], raw).length, 0);
console.log('Offline phrase, bass, repeated chord and attack tests passed.');

