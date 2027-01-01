// Run from the project root with node scripts/test-staff.mjs.
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';

const source = buildSync({
  entryPoints:['src/lib/notation.ts'], bundle:true, platform:'node', write:false,
}).outputFiles[0].text;
const module = {};
new Function('module',source)(module);
const {staffSelector}=module.exports;
const make=(pitch,t,part)=>({pitch,startTime:t,endTime:t+.085,duration:.085,part});

const run=Array.from({length:24},(_,i)=>make(i%8===4?64:72+i%5,.1*i));
const treble=staffSelector(run);
assert.ok(run.every(treble),'A short dip in one upper voice must stay on the treble staff');

const paired=Array.from({length:16},(_,i)=>[make(48+i%3,i*.25),make(64+i%4,i*.25)]).flat();
const both=staffSelector(paired);
assert.ok(paired.every((n,i)=>both(n)===Boolean(i%2)),'Two simultaneous voices must stay separate');
const labeled=run.map((n,i)=>make(i===12?60:n.pitch,n.startTime,i===12?'accompaniment':'melody'));
assert.equal(staffSelector(labeled)(labeled[12]),false,'Respect an explicit accompaniment assignment');
console.log('Staff tests passed.');
