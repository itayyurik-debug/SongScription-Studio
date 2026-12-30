import type {Chord, Measure, Mode, Note, NoteName, Section, SongAnalysis, TimeSignature} from '../types';
import type {Change} from '../components/Timeline';
import {detectChordFromPitches, detectKey, formatChordSymbol, pitchClass} from './musicTheory';
import {getPresetByValue} from './rhythm';
import {offlineNotes} from './offlineNotes';
import {followOfflineMix, prepareOfflineMix, normalizedMono, verifyOfflinePiano} from './offlineMix';
import {focusPiano} from './offlinePiano';

interface Attack {time: number; strength: number}

function attacksFromAudio(buffer: AudioBuffer, notes: Note[]): Attack[] {
  const channel = buffer.getChannelData(0);
  const hop = Math.max(1, Math.round(buffer.sampleRate * .01));
  const flux: number[] = [];
  let prior = 0;
  for (let start = 0; start < channel.length; start += hop) {
    let energy = 0;
    for (let i = start; i < Math.min(start + hop, channel.length); i++) energy += channel[i] ** 2;
    const rms = Math.sqrt(energy / hop);
    flux.push(Math.max(0, rms - prior));
    prior = rms;
  }
  const result: Attack[] = [];
  const average = flux.reduce((sum, x) => sum + x, 0) / flux.length;
  for (let i = 0; i < flux.length; i++) {
    if (flux[i] < Math.max(.002, average * 4) || flux[i] < (flux[i - 1] || 0) || flux[i] <= (flux[i + 1] || 0)) continue;
    const time = i * hop / buffer.sampleRate;
    const last = result[result.length - 1];
    if (!last || time - last.time >= .065) result.push({time, strength: flux[i]});
    else if (flux[i] > last.strength) result[result.length - 1] = {time, strength: flux[i]};
  }
  const audioAttacks = result.slice();
  let audioIndex = 0;
  let lastNote = -Infinity;
  for (const note of notes) {
    while (audioIndex < audioAttacks.length && audioAttacks[audioIndex].time < note.startTime - .065) audioIndex++;
    if (Math.abs((audioAttacks[audioIndex]?.time ?? Infinity) - note.startTime) <= .065 ||
        note.startTime - lastNote < .065) continue;
    lastNote = note.startTime;
    result.push({time: lastNote, strength: average});
  }
  return result.sort((a,b) => a.time - b.time);
}

function detectPulse(attacks: Attack[]) {
  const gaps = attacks.slice(1).map((event,i) => event.time - attacks[i].time).filter(gap => gap >= .14 && gap < 2.5);
  let best = {period: .5, score: -Infinity};
  if (!gaps.length) return best.period;
  for (let bpm = 40; bpm <= 220; bpm += .5) {
    const period = 60 / bpm;
    const score = gaps.reduce((sum,gap) => {
      const units = gap / period;
      const multiple = Math.max(.5, Math.round(units * 2) / 2);
      const weight = multiple === 1 ? 1 : multiple === .5 ? .77 : Number.isInteger(multiple) ? .81 : .65;
      return sum + weight * Math.exp(-((units - multiple) ** 2) / .008);
    },0);
    if (score > best.score) best = {period, score};
  }
  return best.period;
}

function onsetPeriodicity(attacks:Attack[],start:number,end:number) {
  const step=.01;
  const envelope=new Float32Array(Math.ceil((end-start)/step)+1);
  const local=attacks.filter(event=>event.time>=start && event.time<end);
  const median=local.map(event=>event.strength).sort((a,b)=>a-b)[Math.floor(local.length/2)] || .01;
  for (const {time,strength} of local) {
    const center=Math.round((time-start)/step);
    for(let d=-3;d<=3;d++){
      if(center+d<0 || center+d>=envelope.length)continue;
      envelope[center+d]=Math.max(envelope[center+d],Math.min(2,strength/median)*Math.exp(-d*d/5));
    }
  }
  const power=envelope.reduce((sum,v)=>sum+v*v,0) || 1;
  const lags=Float32Array.from({length:601},(_,lag)=>{
    let sum=0;
    for(let i=lag;i<envelope.length;i++)sum+=envelope[i]*envelope[i-lag];
    return sum/power;
  });
  return (seconds:number)=>lags[Math.round(seconds/step)] || 0;
}

function inferTiming(attacks: Attack[], notes: Note[], start:number, end:number, fixedBpm=0, fixedMeter='auto') {
  const local = attacks.filter(event => event.time >= start - .055 && event.time < end);
  const bass = notes.filter(note => note.pitch < 58 && note.startTime >= start - .09 && note.startTime < end);
  const resolution = .0125;
  const accents = new Float32Array(Math.ceil((end-start)/resolution) + 1);
  const bassAccents = new Float32Array(accents.length);
  for (const {time,strength} of local) {
    const index = Math.max(0,Math.round((time-start)/resolution));
    accents[index] = Math.max(accents[index],Math.min(1,strength*8));
  }
  for (const note of bass) {
    const index = Math.max(0,Math.round((note.startTime-start)/resolution));
    accents[index] = Math.max(accents[index],.36 + Math.min(.58,note.duration)*.75);
    if(note.pitch < 53 && note.duration > .28) bassAccents[index] = Math.min(1, note.duration * 1.5);
  }
  const evidence = (time:number, tolerance:number, data=accents) => {
    const index = Math.round(time/resolution);
    const radius = Math.round(tolerance/resolution);
    let strength = 0;
    for (let offset=-radius;offset<=radius;offset++) {
      strength = Math.max(strength,(data[index+offset] || 0)*(1-.35*Math.abs(offset)/radius));
    }
    return strength;
  };
  const candidates = fixedMeter === 'auto' ? ['4/4','3/4','5/8','7/8','6/8','13/8','5/4'] : [fixedMeter];
  const fallback = {bpm:fixedBpm || Math.round(60/detectPulse(local)*2)/2, label:fixedMeter === 'auto'?'4/4':fixedMeter, score:0};
  if (end-start < 4 || local.length < 6) return fallback;
  let best = fallback;
  const periodicity=onsetPeriodicity(attacks,start,Math.min(start+40,attacks[attacks.length-1]?.time || end));
  for (const label of candidates) {
    const [numerator,denominator] = label.split('/').map(Number);
    for (let bpm=fixedBpm || 60;bpm<=(fixedBpm||180);bpm+=.5) {
      const unit = 240 / (bpm*denominator);
      const bar = unit * numerator;
      const count = Math.floor((end-start+.08)/bar);
      if (count < 3) continue;
      let down=0,other=0,bassDown=0,supported=0;
      for (let i=0;i<count;i++) {
        const at = i*bar;
        const tolerance = Math.min(.073,unit*.27);
        const accent = evidence(at,tolerance);
        down += accent;
        bassDown += evidence(at,Math.min(.1,unit*.35),bassAccents);
        if (accent > .38) supported++;
        for (let j=1;j<numerator;j++) other += evidence(at+j*unit,tolerance);
      }
      if (supported/count < .50) continue;
      const contrast = down/count-other/(count*Math.max(1,numerator-1));
      const pulse = other/(count*Math.max(1,numerator-1));
      const intoSix = label === '6/8' ?
        Array.from({length:count},(_,i)=>evidence(i*bar+3*unit,.055)-
          (evidence(i*bar+2*unit,.055)+evidence(i*bar+4*unit,.055))/2).reduce((sum,v)=>sum+v,0)/count : 0;
      const gridFit = local.reduce((sum,{time,strength})=>{
        const position=(time-start)/unit;
        const distance=Math.abs(position-Math.round(position));
        return sum + Math.min(1,strength*9)*Math.exp(-distance*distance/.035);
      },0)/local.length;
      const prior = label === '4/4' || label === '3/4' ? .045 : 0;
      const period=60/bpm;
      const recurrence=1.55*periodicity(period)+.55*periodicity(period/2)+.70*periodicity(bar);
      const score = 1.05*down/count + 1.1*bassDown/count + .15*contrast + .5*pulse + 1.4*gridFit + prior + recurrence
        - .02*bar - Math.abs(Math.log(bpm/112))*.27 - (label==='6/8' ? Math.max(0,.3-intoSix) : 0);
      if (score > best.score) best = {bpm,label,score};
    }
  }
  return best;
}

function automaticChanges(attacks:Attack[],notes:Note[],duration:number) {
  const first = notes.find(note => note.confidence > .3);
  const firstAttack = attacks.find(attack => attack.time > (first?.startTime ?? 0)-.3);
  const origin = firstAttack && firstAttack.time > .12 && firstAttack.time < 2 ? firstAttack.time : 0;
  const initialEnd = Math.min(origin+12,duration);
  const leading = inferTiming(attacks,notes,origin,initialEnd);
  let timing=leading;
  if (duration-origin >= 42) {
    const scores: Array<{bpm:number;label:string;score:number}> = [];
    for (const end of [initialEnd,origin+15,origin+19,origin+24]) {
      scores.push(inferTiming(attacks,notes,origin,end));
    }
    const ranked=scores.map(proposal=>({
      proposal,
      support:scores.filter(other=>other.label===proposal.label && Math.abs(other.bpm-proposal.bpm)<2).length,
    })).sort((a,b)=>b.support-a.support || b.proposal.score-a.proposal.score);
    if(ranked[0].support>=2) timing=ranked[0].proposal;
  }
  // Equal bar lengths can conceal a different beat unit. Compare how tightly
  // pitched attacks cluster on each subdivision, independent of pickup phase.
  if(['3/4','4/4'].includes(timing.label)){
    const opening=notes.filter(n=>n.startTime<origin+24 && n.pitch>=52);
    const pulse=(bpm:number,subdivision:number)=>{
      let sin=0,cos=0;
      for(const note of opening){
        const angle=2*Math.PI*note.startTime*subdivision*bpm/60;
        sin+=Math.sin(angle);cos+=Math.cos(angle);
      }
      return Math.hypot(sin,cos)/Math.max(1,opening.length);
    };
    const clarity=(bpm:number)=>pulse(bpm,4)+.5*pulse(bpm,2)+.25*pulse(bpm,1);
    const triple=timing.label==='3/4';
    const alternative=Math.round(timing.bpm*(triple?4/3:3/4)*2)/2;
    if(opening.length>=24 && alternative>=60 && alternative<=180 &&
        clarity(alternative)>Math.max(.42,clarity(timing.bpm)+.2))
      timing={...timing,label:triple?'4/4':'3/4',bpm:alternative};
  }
  let start=origin;
  const changes: (Change & {pickup?:number})[]=[
    {at:0,bpm:timing.bpm,meter:timing.label,key:'auto',grouping:[],pickup:origin},
  ];
  for (let cursor=origin;cursor<duration-15;) {
    const ts=meter(timing.label,[]);
    const length=240*ts.numerator/(timing.bpm*ts.denominator);
    cursor+=length;
    if (cursor-start < Math.max(8,length*4)) continue;
    const end=Math.min(cursor+10,duration);
    const current=inferTiming(attacks,notes,cursor,end,timing.bpm,timing.label);
    const proposed=inferTiming(attacks,notes,cursor,end);
    if (proposed.score < Math.max(.92,current.score+.37) ||
        (proposed.label===timing.label && Math.abs(proposed.bpm-timing.bpm)<6) ||
        Math.abs(Math.log(proposed.bpm/timing.bpm))>.20) continue;
    const next=meter(proposed.label,[]);
    const nextLength=240*next.numerator/(proposed.bpm*next.denominator);
    const later=cursor+Math.max(3,Math.round(9/nextLength))*nextLength;
    if (later+nextLength*3 > duration+.08) continue;
    const laterEnd=Math.min(duration,later+12);
    const check=inferTiming(attacks,notes,later,laterEnd,proposed.bpm,proposed.label);
    const checkPrior=inferTiming(attacks,notes,later,laterEnd,timing.bpm,timing.label);
    const alternate=inferTiming(attacks,notes,later,laterEnd);
    if (check.score < Math.max(.74,checkPrior.score+.30,alternate.score-.12)) continue;
    if (duration>90) {
      const confirmAt=later+Math.max(3,Math.round(9/nextLength))*nextLength;
      const confirmEnd=Math.min(duration,confirmAt+12);
      if (confirmEnd-confirmAt < nextLength*3 ||
          inferTiming(attacks,notes,confirmAt,confirmEnd,proposed.bpm,proposed.label).score <
          Math.max(.95,inferTiming(attacks,notes,confirmAt,confirmEnd,timing.bpm,timing.label).score+.25)) continue;
    }
    start=cursor;
    timing=proposed;
    changes.push({at:cursor,bpm:timing.bpm,meter:timing.label,key:'auto',grouping:[]});
  }
  return changes;
}

function meter(label: string, grouping: number[]): TimeSignature {
  const [numerator,denominator] = label.split('/').map(Number);
  const preset = getPresetByValue(label)?.defaultGrouping ?? [numerator];
  const total = preset.reduce((sum,x) => sum + x, 0);
  const normalized = preset.map(x => x * numerator / total);
  return {label,numerator,denominator,grouping:grouping.length ? grouping :
    normalized.every(Number.isInteger) ? normalized : [numerator]};
}

function leadLine(notes: Note[]): Note[] {
  const result: Note[] = [];
  for (let i = 0; i < notes.length;) {
    const start = notes[i].startTime;
    const simultaneous: Note[] = [];
    while (i < notes.length && notes[i].startTime - start <= .07) simultaneous.push(notes[i++]);
    const highest = simultaneous.reduce((a,b) => b.pitch > a.pitch ? b : a);
    const prior = result[result.length - 1];
    if (prior && prior.endTime > highest.startTime) {
      if (highest.pitch < prior.pitch && prior.endTime > highest.endTime - .06) continue;
      const duration = highest.startTime - prior.startTime;
      if (duration < .06) result.pop();
      else {prior.endTime = highest.startTime; prior.duration = duration}
    }
    result.push({...highest,part:'melody'});
  }
  return result;
}

function harmony(notes: Note[], startTime: number, endTime: number, key: NoteName): Chord | undefined {
  const span = endTime - startTime;
  const active = notes.filter(note => Math.min(endTime,note.endTime) - Math.max(startTime,note.startTime) > Math.min(.065,span * .24));
  const pitches = active.map(note => pitchClass(note.pitch));
  if (new Set(pitches).size < 3) return;
  const bass = active.reduce((a,b) => b.pitch < a.pitch ? b : a);
  const candidates = detectChordFromPitches(pitches,key);
  const adjusted = (candidate: typeof candidates[number]) =>
    candidate.score + (candidate.matchedPitches.length * .025) + (candidate.root === bass.name.replace(/-?\d+$/,'') ? .06 : 0);
  const best = candidates.sort((a,b) => adjusted(b) - adjusted(a))[0];
  if (!best || best.matchedPitches.length < 3 || best.score < .65) return;
  return {
    id:'chord-' + startTime, symbol:formatChordSymbol(best.root,best.quality),root:best.root,quality:best.quality,
    startTime,endTime,duration:span,notes:active.filter(note => best.matchedPitches.includes(pitchClass(note.pitch))),
    confidence:best.score,
  };
}

function splitSections(bars: Measure[], lead: Note[]): Section[] {
  let cursor = 0;
  const fingerprints = bars.map(bar => {
    while (cursor < lead.length && lead[cursor].startTime < bar.startTime - .07) cursor++;
    const cells = Array(12).fill(-1);
    for (let i = cursor; i < lead.length && lead[i].startTime < bar.endTime; i++) {
      const note = lead[i];
      if (note.endTime <= bar.startTime) continue;
      const index = Math.max(0, Math.min(11,Math.round(12 * (note.startTime - bar.startTime) / (bar.endTime - bar.startTime))));
      cells[index] = note.pitch;
    }
    return cells;
  });
  function equivalent(i:number,j:number) {
    const a = bars[i], b = bars[j];
    if (a.partial || b.partial || a.timeSignature.label !== b.timeSignature.label || a.key !== b.key) return false;
    const x = fingerprints[i], y = fingerprints[j];
    const sounding = x.filter((value,k) => value >= 0 || y[k] >= 0).length;
    const matches = x.filter((value,k) => value >= 0 && y.slice(Math.max(0,k - 1),k + 2).includes(value)).length;
    const chords = a.beats?.filter((symbol,k) => symbol !== 'N.C.' && symbol === b.beats?.[k]).length ?? 0;
    return sounding >= 2 ? matches >= Math.ceil(sounding * .7) ||
      (chords >= Math.ceil(a.timeSignature.numerator * .75) && matches >= Math.ceil(sounding * .5)) :
      chords >= 2 && matches === sounding;
  }
  const visits = new Map<number,{size:number; first:number; ending?:1 | 2}>();
  const occupied = new Uint8Array(bars.length);
  function claim(index:number,size:number,first:number,ending?:1 | 2) {
    occupied.fill(1,index,index + size);
    visits.set(index,{size,first,ending});
  }
  const candidates: Array<{i:number;j:number;size:number;ending:boolean}> = [];
  for (let i = 0; i < bars.length; i++) {
    for (let j = i + 2; j < Math.min(i + 128,bars.length); j++) {
      let size = 0;
      while (size < Math.min(j - i,16) && j + size < bars.length && equivalent(i + size,j + size)) size++;
      const ending = size >= 2 && size + 1 === j - i && j + size < bars.length &&
        !bars[j + size].partial && !bars[i + size].partial &&
        bars[i + size].timeSignature.label === bars[j + size].timeSignature.label;
      if (size >= 2) candidates.push({i,j,size,ending});
    }
  }
  candidates.sort((a,b) => (b.size + Number(b.ending)*.5) - (a.size + Number(a.ending)*.5));
  for (const {i,j,size,ending} of candidates) {
    const length = size + Number(ending);
    if (occupied.slice(i,i + length).some(Boolean) || occupied.slice(j,j + length).some(Boolean)) continue;
    claim(i,length,i,ending ? 1 : undefined);
    claim(j,length,i,ending ? 2 : undefined);
    if (ending) continue;
    for (let k = j + length; k + length <= Math.min(i + 128,bars.length); k++) {
      if (occupied.slice(k,k+length).some(Boolean) ||
          !Array.from({length},(_,n)=>equivalent(i+n,k+n)).every(Boolean)) continue;
      claim(k,length,i);
      k += length - 1;
    }
  }
  const sections: Section[] = [];
  const names = new Map<number,string>();
  for (let i = 0; i < bars.length;) {
    const visit = visits.get(i);
    const first = visit?.first ?? i;
    let size = visit?.size ?? 1;
    while (!visit && size < 16 && i + size < bars.length && !visits.has(i + size) &&
        bars[i].timeSignature.label === bars[i + size].timeSignature.label &&
        bars[i].key === bars[i + size].key && bars[i].bpm === bars[i + size].bpm) size++;
    const measures = bars.slice(i,i + size);
    if (visit?.ending) {
      measures[0].repeatStart = visit.ending === 1;
      measures[measures.length - 1].repeatEnd = visit.ending === 1;
      measures[measures.length - 1].ending = {number:visit.ending,start:true,end:true};
    }
    if (!names.has(first)) {
      const n = names.size;
      names.set(first,String.fromCharCode(65 + n % 26) + (n >= 26 ? String(Math.floor(n / 26) + 1) : ''));
    }
    sections.push({
      id:'s-' + i, label:names.get(first)!, repeatId:visit ? 'repeat-' + first : undefined, measures,
      startTime:measures[0].startTime,endTime:measures[measures.length - 1].endTime,
      timeSignature:measures[0].timeSignature,confidence:visit ? .75 : 0,
    });
    i += size;
  }
  return sections;
}

export async function transcribeOffline(buffer: AudioBuffer, title:string, mode:Mode, fullBand:boolean,
      timeline:Change[], progress:(percent:number,step:string)=>void,instrument=''): Promise<SongAnalysis> {
  let harmonic: Float32Array | undefined;
  if (mode === 'arrangement') {
    progress(2,'Preparing the harmonic mix');
    harmonic = await prepareOfflineMix(buffer, fraction => progress(2 + 12 * fraction,'Softening percussion'));
  }
  let detected = await offlineNotes(buffer, harmonic
    ? (percent, step) => progress(14 + .77 * percent, step)
    : progress, harmonic);
  let arrangement: Note[] | undefined;
  const pianoFocus=mode==='exact'&&!fullBand&&['acoustic-piano','upright-piano','piano'].includes(instrument);
  if(pianoFocus){
    progress(86,'Checking piano attacks and octaves');
    const focused=focusPiano(buffer,detected);
    detected=focused.length<3?focused:await verifyOfflinePiano(await normalizedMono(buffer),focused,detected);
  }
  if (harmonic && !fullBand) {
    progress(81,'Following melody and bass independently');
    const voices = await followOfflineMix(harmonic);
    if (voices.some(note => note.part === 'melody') && voices.some(note => note.part === 'accompaniment')) {
      arrangement = voices;
    }
    detected = detected.filter(note => note.pitch >= 32 && note.duration >= .065);
  }
  progress(87,'Estimating timing and harmony');
  await new Promise(resolve => setTimeout(resolve,0));
  const attacks = attacksFromAudio(buffer,arrangement??detected);
  const leadNotes = arrangement?.filter(note => note.part === 'melody') ?? leadLine(detected);
  const globalKey = detectKey(detected.map(note => pitchClass(note.pitch)));
  const measures: Measure[] = [];
  const chords: Chord[] = [];
  let noteIndex = 0;
  let active: Note[] = [];
  const automatic=timeline.length===1 && !timeline[0].bpm && timeline[0].meter==='auto';
  const changes: (Change & {pickup?:number})[]=automatic?automaticChanges(attacks,arrangement??detected,buffer.duration):timeline;
  for (const [i,change] of changes.entries()) {
    const stop = changes[i + 1]?.at ?? buffer.duration;
    const inferred=inferTiming(attacks,detected,change.at,Math.min(change.at+16,stop),change.bpm,change.meter);
    const bpm = change.bpm || inferred.bpm;
    const period = 60 / bpm;
    const localNotes = changes.length > 1 ? detected.filter(note => note.startTime >= change.at && note.startTime < stop) : [];
    const inferredKey = localNotes.length >= 8 ? detectKey(localNotes.map(note => pitchClass(note.pitch))) : globalKey;
    const [key,scale] = change.key === 'auto' ? [inferredKey.key,inferredKey.scale] : change.key.split(' ');
    const timeSignature = meter(change.meter === 'auto' ? inferred.label : change.meter,change.grouping);
    const {numerator,denominator,grouping} = timeSignature;
    const unit = period * 4 / denominator;
    for (let startTime = change.at; startTime < stop - .001;) {
      const endTime = Math.min(startTime===0 && change.pickup ? change.pickup : startTime + unit*numerator,stop);
      const beatTimes = [startTime];
      for (let k = 1; startTime + k * unit < endTime - .001; k++) beatTimes.push(startTime + k * unit);
      beatTimes.push(endTime);
      active = active.filter(note => note.endTime > startTime);
      while (noteIndex < detected.length && detected[noteIndex].startTime < endTime) {
        const note = detected[noteIndex++];
        if (note.endTime > startTime) active.push(note);
      }
      const barChords: Chord[] = [];
      const beats = beatTimes.slice(0,-1).map((time,k) => {
        const chord = harmony(active,time,beatTimes[k + 1],key as NoteName);
        if (!chord) return 'N.C.';
        const previous = barChords[barChords.length - 1];
        if (previous?.symbol === chord.symbol && Math.abs(previous.endTime - time) < .001) {
          previous.endTime = chord.endTime;
          previous.duration = previous.endTime - previous.startTime;
        } else barChords.push(chord);
        return chord.symbol;
      });
      chords.push(...barChords);
      measures.push({
        id:'m-' + measures.length,index:measures.length,startTime,endTime,bpm,key,scale,grouping,timeSignature,
        beatTimes,beats,partial:endTime-startTime < unit * numerator - .02,
        chords:barChords,notes:arrangement
          ? arrangement.filter(note => note.startTime >= startTime && note.startTime < endTime)
          : active.filter(note => note.startTime >= startTime),
      });
      startTime = endTime;
    }
  }
  progress(95,'Finding repeated phrases and building the lead sheet');
  await new Promise(resolve => setTimeout(resolve,0));
  const sections = splitSections(measures,leadNotes);
  const accompaniment = chords.flatMap(chord => [...new Map(chord.notes
    .sort((a,b) => a.pitch - b.pitch).map(note => [pitchClass(note.pitch),note])).values()]
    .sort((a,b) => a.pitch - b.pitch).slice(0,4).map(note => ({
      ...note,id:chord.id + '-' + note.pitch,startTime:chord.startTime,endTime:chord.endTime,
      duration:chord.duration,part:'accompaniment' as const,
    })));
  const notes = (arrangement ?? (mode === 'exact' ? detected
    : mode === 'arrangement' ? [...leadNotes,...accompaniment] : accompaniment))
    .sort((a,b) => a.startTime - b.startTime || a.pitch - b.pitch);
  const first = measures[0];
  if (!first) throw Error('The recording is too short to analyze.');
  progress(100,'Lead sheet ready');
  return {
    id:'offline',title,mode,engine:arrangement ? 'Studio Two-Voice · On device' : pianoFocus?'Basic Pitch + Piano focus · On device':'Basic Pitch · On device',fullBand,
    bpm:first.bpm!,key:first.key!,scale:first.scale as SongAnalysis['scale'],timeSignature:first.timeSignature,
    duration:buffer.duration,notes,leadNotes,chords,sections,onsets:attacks.map(event => event.time),
  };
}
