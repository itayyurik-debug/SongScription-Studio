// Run with node scripts/test-offline-recheck.mjs from the project root.
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';

const bundle = buildSync({
  entryPoints: ['src/lib/offlineRecheck.ts'], bundle: true,
  platform: 'node', write: false,
}).outputFiles[0].text;
const module = {};
new Function('module', bundle)(module);
const {recheckParts, resolveClashes, reviewOctaves, verifyMotifs} = module.exports;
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
const imageLine = [], imageAudio = new Float32Array(sr*2), realOctave = new Float32Array(sr*2);
for(let i=0;i<19;i++){
  const t=.1+i*.1, p=[3,8,13].includes(i)?81:69+i%3;
  imageLine.push(note(p,t,.08));
  if(p!==81)continue;
  const masked=tone(69,t,t+.09,[.6,1]), real=tone(81,t,t+.09,[0,0,.45]);
  for(let j=0;j<masked.length;j++){
    imageAudio[j]+=masked[j];
    realOctave[j]+=masked[j]+real[j];
  }
}
const checked=reviewOctaves(imageAudio,imageLine);
assert.deepEqual([3,8,13].map(i=>checked[i].pitch),[69,69,69]);
assert.deepEqual(reviewOctaves(realOctave,imageLine),imageLine);
assert.deepEqual(reviewOctaves(imageAudio,imageLine.slice(0,12)),imageLine.slice(0,12));
const paired = [.2,.6].flatMap(t=>[note(40,t,.14),note(52,t,.14)]);
const hit = [note(52,1,.14,.94)];
const both = recheckParts(tone(40,1,1.14,[.45,1,.25,.35]), paired, hit);
assert.deepEqual(both.filter(n=>n.startTime===1).map(n=>n.pitch),[40,52]);
const singleKey = recheckParts(tone(40,1,1.14,[0,1,0,.35]), paired, hit);
assert.ok(!singleKey.some(n=>n.startTime===1 && n.pitch===40));
{
  const keys=[42,64,67,69,71,45,64,67,69,71,47,64,67,69,71,66];
  const part=Array.from({length:48},(_,i)=>note(keys[i%16],i*.1,.09)).filter((_,i)=>i!==24);
  const data=new Float32Array(5*sr);
  assert.deepEqual(verifyMotifs(data,part),part);
  const attack=tone(69,.4,.51,[1,.3]);
  data.set(attack,2*sr);
  const result=verifyMotifs(data,part);
  assert.equal(result.length,part.length+1);
  assert.ok(Math.abs(result[24].startTime-2.4)<1e-6);
  assert.equal(result[24].pitch,69);
  assert.deepEqual(verifyMotifs(data,result),result);
  data.set(tone(69,.4,.51,[0,1]),2*sr);
  assert.deepEqual(verifyMotifs(data,part),part);
}
{
  const part=Array.from({length:5},(_,i)=>note(40+i%2,i*.4,.15));
  assert.deepEqual(verifyMotifs(tone(52,0,2,[1,.3]),part),part);
  const result=verifyMotifs(tone(52,1,1.14,[1,.3]),part);
  assert.equal(result.length,6);
  assert.equal(result[3].pitch,52);
  assert.equal(result[3].startTime,1);
}
console.log('Offline piano tests passed.');

