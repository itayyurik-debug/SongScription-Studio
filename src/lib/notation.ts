import type {Measure, Note} from '../types';

interface PerformanceEvent {
  note: Note;
  attack: number;
  release: number;
  start: number;
  end: number;
  staccato?: boolean;
}

interface Tone {
  pitch: number;
  before: boolean;
  after: boolean;
}

interface WrittenEvent {
  at: number;
  ticks: number;
  writtenTicks: number;
  dotted: boolean;
  tones: Tone[];
  triplet: number;
  measureRest?: boolean;
  staccato?: boolean;
}

const durations = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];

function meterAccents(bar: Measure, total: number) {
  const {numerator, denominator} = bar.timeSignature;
  const beat = 32 / denominator;
  const accents = new Map([[0, 3], [total, 3]]);
  for (let at = beat; at < total; at += beat) accents.set(at, 1);
  if (bar.grouping.length > 1) {
    let at = 0;
    for (const group of bar.grouping) {
      at += group * beat;
      if (at < total) accents.set(at, 2);
    }
  } else if (numerator === 4 && beat * 2 < total) {
    accents.set(beat * 2, 2);
  }
  return accents;
}

function writeSpan(start: number, end: number, accents: Map<number, number>, rest: boolean, lead: boolean) {
  const costs = new Map([[end, 0]]);
  const best = new Map<number, number>();
  for (let at = end - 1; at >= start; at--) {
    let cost = Infinity;
    for (const ticks of durations) {
      const stop = at + ticks;
      if (stop > end) continue;
      let penalty = 0;
      const strength = accents.get(at) ?? 0;
      for (const [boundary, accent] of accents) {
        if (at < boundary && boundary < stop &&
            ((accent > strength && (rest || accent >= 2)) || (rest && accent === 2 && ticks !== 16))) {
          penalty = lead && !rest && ticks === 12 && strength >= 1 ? .65 : 2;
          break;
        }
      }
      const candidate = costs.get(stop)! + 1 + penalty + (rest && ticks % 3 === 0 && strength < 2 ? 1 : 0);
      if (candidate < cost) {
        best.set(at, ticks);
        cost = candidate;
      }
    }
    costs.set(at, cost);
  }
  return best;
}

function markDetachedPulse(events: PerformanceEvent[], total: number) {
  for (const [index,event] of events.entries()) {
    const next=events[index+1]?.start??total;
    const length=next-event.start;
    if ((length!==4 && length!==8) || event.start%length!==0 || event.attack<0) continue;
    const pulseBefore=event.start-events[index-1]?.start===length;
    const pulseAfter=events[index+2]?.start-next===length;
    const sounding=event.release-event.attack;
    if ((pulseBefore || pulseAfter) && sounding>=length*.24 && sounding<=length*.57 &&
        event.release<next-length*.32) {
      event.end=next;
      event.staccato=true;
    }
  }
}

function cleanReleases(events: PerformanceEvent[], total: number, unit: number) {
  const simultaneous = new Map<number, PerformanceEvent[]>();
  for (const event of events) {
    const chord = simultaneous.get(event.start) ?? [];
    chord.push(event);
    simultaneous.set(event.start, chord);
  }
  // Quantization can put near-identical chord releases on opposite sides of a grid line.
  for (const chord of simultaneous.values()) {
    chord.sort((a, b) => b.release - a.release);
    for (const [index, event] of chord.entries()) {
      const neighbor = chord.slice(0, index).find(other =>
        other.release - event.release <= unit && other.end - event.end <= unit);
      if (neighbor) event.end = Math.max(event.end, neighbor.end);
    }
  }
  let active: PerformanceEvent[] = [];
  const onsets = [...simultaneous];
  for (const [index, [start, chord]] of onsets.entries()) {
    const attack = Math.min(...chord.map(event => event.attack));
    const previousStart = onsets[index - 1]?.[0];
    const followsEighthPulse = start - previousStart === 4 &&
      (start % 4 === 0 || previousStart - onsets[index - 2]?.[0] === 4 || onsets[index + 1]?.[0] - start === 4);
    for (const event of active) {
      const difference = attack - event.release;
      const detachedEighth = followsEighthPulse && event.start === previousStart &&
        event.release - event.attack >= 1.35 && difference > 0 && difference <= 2.6;
      if (Math.abs(start - event.end) <= unit && (Math.abs(difference) <= unit * .9 || detachedEighth)) event.end = start;
    }
    active = active.filter(event => event.end > start);
    active.push(...chord);
  }
  for (const event of active) {
    const eighthAtBarline = total % 4 === 0 && total - event.start === 4 && event.release - event.attack >= 1.55;
    if (total - event.end <= 2 && total - event.release <= (eighthAtBarline ? 2.2 : 1.2)) event.end = total;
  }
}

export function trebleStaff(note:Note){
  if(note.upperVoice)return true;
  if(note.part==='melody')return note.pitch>=55;
  if(note.part==='accompaniment')return note.pitch>62;
  return note.pitch>=60;
}

// Assign each attack once, including tied notes. Follow the nearer voice
// around middle C when a chord has a clear separation between hands.
export function staffSelector(notes:Note[]){
  const upper=new Set<Note>();
  const sorted=[...notes].sort((a,b)=>a.startTime-b.startTime);
  type Path={left:number;right:number;cost:number;group:Note[];split:number;prev?:Path};
  let paths:Path[]=[{left:48,right:69,cost:0,group:[],split:0}];
  let last=-Infinity;
  // Keep several hand positions until the next attacks disambiguate a
  // descending melody from a rising accompaniment near middle C.
  for(let i=0;i<sorted.length;){
    let j=i+1;
    const time=sorted[i].startTime;
    while(j<sorted.length && sorted[j].startTime-time<.04)j++;
    const group=sorted.slice(i,j).sort((a,b)=>a.pitch-b.pitch);
    // An isolated dip in a rapid treble line should not switch staves
    // just because the previous left-hand position is cheaper to reuse.
    let soloTreble=false;
    if(group.length===1 && !group[0].part && group[0].pitch>=60 && group[0].pitch<=66){
      let a=i,b=j;
      while(a>0 && sorted[a-1].startTime>=time-.8)a--;
      while(b<sorted.length && sorted[b].startTime<=time+.8)b++;
      const phrase=sorted.slice(a,b);
      soloTreble=phrase.length>=8 && phrase.every((n,index)=>
        !n.part && n.pitch>=60 && (index===0 || n.startTime-phrase[index-1].startTime>=.045));
    }
    const options=new Map<string,Path>();
    const reset=time-last>1.2;
    for(let k=0;k<=group.length;k++){
      let penalty=0;
      for(let m=0;m<group.length;m++){
        const n=group[m],p=n.pitch,high=m>=k;
        if(n.part || p<52 || p>66){
          if(high!==trebleStaff(n))penalty+=100;
        }
        if(soloTreble && !high)penalty+=8;
        penalty+=Math.max(0,high?59-p:p-60)*.48;
        penalty+=Math.max(0,p-group[high?k:0].pitch-12)*2;
      }
      if(k && k<group.length)penalty+=Math.max(-2,4-(group[k].pitch-group[k-1].pitch)*.65);
      for(const prev of paths){
        const l=reset?48:prev.left,r=reset?69:prev.right;
        const left=k?group[k-1].pitch:l,right=k<group.length?group[k].pitch:r;
        const travel=Math.min(18,Math.abs(left-l))+Math.min(18,Math.abs(right-r));
        const cost=prev.cost+penalty+.43*travel+Math.max(0,left-right+1);
        const key=left+','+right;
        if(cost<(options.get(key)?.cost??Infinity))options.set(key,{left,right,cost,group,split:k,prev});
      }
    }
    paths=[...options.values()].sort((a,b)=>a.cost-b.cost).slice(0,10);
    last=time;i=j;
  }
  for(let path:Path|undefined=paths[0];path;path=path.prev){
    const {group,split}=path;
    group.forEach((n,m)=>{
      if(n.part?trebleStaff(n):m>=split)upper.add(n);
    });
  }
  return (n:Note)=>upper.has(n);
}

// Quantize the score only. Playback, piano roll, and MIDI retain the performance times.
export function notation(bar: Measure, notes: Note[], lead = false): WrittenEvent[] {
  const {numerator, denominator} = bar.timeSignature;
  const length = numerator * 32 / denominator;
  const factor = bar.partial ? (bar.bpm || 120) * 8 / 60 : length / (bar.endTime - bar.startTime);
  const total = bar.partial ? Math.max(1, Math.round((bar.endTime - bar.startTime) * factor)) : length;
  const unit = Math.min(32 / denominator, 2);
  const coarse = Math.max(unit, Math.min(32 / denominator, 4));
  function snap(ticks: number) {
    const eighth = Math.round(ticks / coarse) * coarse;
    return Math.abs(eighth - ticks) <= (lead ? 1.45 : 1.15) ? eighth : Math.round(ticks / unit) * unit;
  }
  const events: PerformanceEvent[] = [];
  for (const note of notes) {
    if (note.startTime >= bar.endTime || note.endTime <= bar.startTime) continue;
    const attack = (note.startTime - bar.startTime) * factor;
    const release = note.endTime >= bar.endTime ? total + (note.endTime - bar.endTime) * factor
      : (note.endTime - bar.startTime) * factor;
    const start = Math.max(0, snap(attack));
    if (start >= total || (attack < 0 && snap(release) <= 0)) continue;
    events.push({
      note, attack, release, start, staccato:note.detached,
      end: Math.min(total, Math.max(start + unit, snap(release))),
    });
  }
  const arranged=events.some(e=>e.note.part==='accompaniment');
  const single=lead && !arranged;
  if(lead || arranged){
    // Rescue consecutive attacks that both rounded to the same eighth.
    events.sort((a,b)=>a.attack-b.attack);
    for(let i=1;i<events.length;i++){
      const a=events[i-1],b=events[i];
      if(a.start!==b.start || b.attack-a.attack<unit*.65 || a.release>b.attack+.5)continue;
      if(b.attack>a.start && a.start+unit<Math.min(total,events[i+1]?.start??total)){
        b.start+=unit;
        b.end=Math.min(total,Math.max(b.end,b.start+unit));
        a.end=b.start;
      }else if(a.start>=unit && a.start-unit>(events[i-2]?.start??-1)){
        a.start-=unit;
        a.end=b.start;
      }
    }
  }
  events.sort((a, b) => a.start - b.start || b.note.confidence - a.note.confidence || b.end - a.end);
  if (!events.length && !bar.partial) {
    return [{at: 0, ticks: total, writtenTicks: 32, dotted: false, tones: [], triplet: -1, measureRest: true}];
  }

  const tripletSources = [...events];
  const latest = new Map<number, PerformanceEvent>();
  const simplified = events.filter(event => {
    const key = single ? 0 : event.note.pitch;
    const previous = latest.get(key);
    if (previous && previous.start === event.start) {
      if (previous.note.pitch === event.note.pitch) previous.end = Math.max(previous.end, event.end);
      return false;
    }
    if (previous && previous.end > event.start) previous.end = event.start;
    latest.set(key, event);
    return true;
  });
  cleanReleases(simplified, total, unit);
  if(!lead && !arranged){
    // A detached piano pulse need not be written as a rest after every key.
    // Only regular attacks qualify. Leave long gaps and pedal ties alone.
    const starts=[...new Set(simplified.map(e=>e.start))];
    for(const event of simplified){
      const i=starts.indexOf(event.start),next=starts[i+1];
      const span=next-event.start;
      if((span!==4 && span!==8) || event.end>=next || event.start%span!==0)continue;
      if(event.start-starts[i-1]!==span && starts[i+2]-next!==span)continue;
      const length=event.release-event.attack;
      if(length<span*.35 || next-event.release>span*.6)continue;
      event.end=next;
      if(length<span*.62)event.staccato=true;
    }
  }
  if(lead || arranged){
    const attacks=[...new Set(simplified.map(e=>e.start))];
    for(const [i,start] of attacks.entries()){
      const group=simplified.filter(e=>e.start===start);
      const target=attacks[i+1]??total;
      const span=target-start;
      const last=Math.max(...group.map(e=>e.end));
      // Short silent tails between attacks are articulation. Keep real rests.
      if(last>=target || target-last>unit || span<4 || span>8)continue;
      for(const e of group){
        if(e.end!==last || e.release-e.attack<span*.4 || target-e.release>unit*1.35)continue;
        e.end=target;
        if(e.release-e.attack<span*.62)e.staccato=true;
      }
    }
  }
  if (single) {
    markDetachedPulse(simplified, total);
    for (const [index, event] of simplified.entries()) {
      const next = simplified[index + 1];
      const target = next?.start ?? total;
      const gap = target - event.end;
      const performedGap = (next?.attack ?? total) - event.release;
      const span = target - event.start;
      // Preserve a detached attack with articulation instead of splitting a
      // simple pulse into short rests. Never continue across a missing beat.
      if (gap>0 && (span===4 || span===8) && event.start%span===0 &&
          event.release-event.attack>=span*.28 && performedGap<=span*.72 &&
          (next || span===4)) {
        event.end=target;
        if (performedGap>span*.38) event.staccato=true;
      }
      // A nearly connected eighth or quarter needs no isolated subdivision rest.
      if (!event.staccato && gap > 0 && gap <= unit && span >= 4 &&
          target % coarse === 0 && event.start % coarse === 0 &&
          performedGap <= unit * 1.12 && event.release - event.attack >= span * .54) {
        event.end = target;
      }
    }
  }
  latest.clear();
  for (const event of simplified) {
    const key = single ? 0 : event.note.pitch;
    const previous = latest.get(key);
    if (previous && previous.end > event.start) previous.end = event.start;
    latest.set(key, event);
  }

  const triplets = new Set<number>();
  if (denominator <= 8) {
    for (let at = 0; at + 8 <= total; at += 8) {
      const attacks = tripletSources.filter(event => event.attack >= at - .45 && event.attack < at + 7.55);
      const marks = [at, at + 8 / 3, at + 16 / 3];
      if (marks.every(mark => attacks.some(event => Math.abs(event.attack - mark) < .45)) &&
          attacks.every(event => marks.some(mark => Math.abs(event.attack - mark) < .45)) &&
          simplified.every(event => event.attack < at - .45 || event.attack >= at + 7.55 || event.end <= at + 8)) {
        triplets.add(at);
      }
    }
  }

  const accents = meterAccents(bar, total);
  const points = [...new Set([
    0, total, ...simplified.flatMap(event => [event.start, event.end]),
    ...[...triplets].flatMap(at => [at, at + 8]),
  ])].sort((a, b) => a - b);
  const result: WrittenEvent[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const beat = Math.floor(start / 8) * 8;
    if (triplets.has(beat)) {
      if (start === beat) {
        for (let j = 0; j < 3; j++) {
          const at = start + 8 * j / 3;
          const attacks = tripletSources.filter(event => Math.abs(event.attack - at) < .45);
          const held = simplified.filter(event => event.start < beat && event.end >= at + 8 / 3 - .0001);
          const tones = new Map<number, Tone>();
          for (const event of held) tones.set(event.note.pitch, {
            pitch: event.note.pitch, before: true, after: event.end > at + 8 / 3 + .0001,
          });
          for (const event of single ? attacks.slice(0, 1) : attacks) tones.set(event.note.pitch, {
            pitch: event.note.pitch, before: false, after: false,
          });
          result.push({at, ticks: 8 / 3, writtenTicks: 4, dotted: false, triplet: j,
            tones: [...tones.values()].sort((a, b) => a.pitch - b.pitch)});
        }
      }
      continue;
    }
    const end = points[i + 1];
    const sounding = simplified.filter(event => event.start <= start && event.end > start);
    const spans = writeSpan(start, end, accents, !sounding.length, lead);
    for (let at = start; at < end;) {
      const ticks = spans.get(at)!;
      const dotted = ticks % 3 === 0;
      const tones = sounding.map(event => ({
        pitch: event.note.pitch,
        before: event.start < at || (at === 0 && snap(event.attack) < 0),
        after: event.end > at + ticks || (at + ticks === total && event.release > total && snap(event.release) > total),
      })).sort((a, b) => a.pitch - b.pitch);
      const staccato=sounding.some(event=>event.staccato && event.start===at && event.end===at+ticks);
      result.push({at, ticks, writtenTicks: dotted ? ticks * 2 / 3 : ticks, dotted, tones, triplet: -1, staccato});
      at += ticks;
    }
  }
  return result;
}

export function matchScoreTies(events: WrittenEvent[], previous?: WrittenEvent[], next?: WrittenEvent[]) {
  for (const [index, event] of events.entries()) {
    const preceding = index ? events[index - 1] : previous?.[previous.length - 1];
    const following = index < events.length - 1 ? events[index + 1] : next?.[0];
    for (const tone of event.tones) {
      tone.before = tone.before && !!preceding?.tones.some(other => other.pitch === tone.pitch && other.after);
      tone.after = tone.after && !!following?.tones.some(other => other.pitch === tone.pitch && other.before);
    }
  }
}

export function fifths(bar: Measure, shift = 0) {
  const index = 'C C# D D# E F F# G G# A A# B'.split(' ').indexOf(bar.key || 'C');
  return [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][(Math.max(0, index) + shift + (bar.scale === 'minor' ? 3 : 0) + 120) % 12];
}
