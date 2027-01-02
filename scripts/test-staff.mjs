// Run from the project root with node scripts/test-staff.mjs.
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';

const source = buildSync({
  entryPoints:['src/lib/notation.ts'], bundle:true, platform:'node', write:false,
}).outputFiles[0].text;
const module = {};
new Function('module',source)(module);
const {staffSelector,notation}=module.exports;
const make=(pitch,t,part)=>({pitch,startTime:t,endTime:t+.085,duration:.085,part});

const run=Array.from({length:24},(_,i)=>make(i%8===4?64:72+i%5,.1*i));
const treble=staffSelector(run);
assert.ok(run.every(treble),'A short dip in one upper voice must stay on the treble staff');

const paired=Array.from({length:16},(_,i)=>[make(48+i%3,i*.25),make(64+i%4,i*.25)]).flat();
const both=staffSelector(paired);
assert.ok(paired.every((n,i)=>both(n)===Boolean(i%2)),'Two simultaneous voices must stay separate');
const labeled=run.map((n,i)=>make(i===12?60:n.pitch,n.startTime,i===12?'accompaniment':'melody'));
assert.equal(staffSelector(labeled)(labeled[12]),false,'Respect an explicit accompaniment assignment');
const voicing=[make(68,0,'melody'),{...make(59,0,'accompaniment'),upperVoice:true},make(43,0,'accompaniment')];
const trebleVoicing=voicing.filter(staffSelector(voicing));
assert.deepEqual(trebleVoicing.map(n=>n.pitch),[68,59]);
const measure={startTime:0,endTime:.9,timeSignature:{numerator:3,denominator:4},grouping:[3]};
assert.deepEqual(notation(measure,trebleVoicing,true)[0].tones.map(n=>n.pitch),[59,68]);
console.log('Staff tests passed.');
