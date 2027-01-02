import * as VF from 'vexflow';
import type { Measure, Note } from '../types';
import {getVexFlowClef, type InstrumentVoice} from './musicTheory';
import {matchScoreTies,notation,staffSelector} from './notation';

const sharp = 'C C# D D# E F F# G G# A A# B'.split(' ');
const flat = 'C Db D Eb E F Gb G Ab A Bb B'.split(' ');
const majorKeys = 'C Db D Eb E F F# G Ab A Bb B'.split(' ');
export interface Anchor {time:number; x:number}
interface ScoreColumn {bar:Measure; left:number; right:number; anchors:Anchor[]}
export interface System {box:HTMLDivElement; columns:ScoreColumn[]; width:number}
export interface ScoreMark {
  label:string; visits:number; first:boolean; last:boolean;
  ending?:{number:1|2; start:boolean; end:boolean};
  repeatStart?:boolean;
  repeatEnd?:boolean;
}
interface ScoreOptions {
  lead?:boolean; marks?:Map<string,ScoreMark>; printWidth?:number; previous?:Measure;
  next?:Measure; screenScale?:number; screenWidth?:number; fitWidth?:boolean;
}

export function interpolate(points:Anchor[], value:number, axis:'time'|'x'){
  const other=axis==='time'?'x':'time';
  const index=points.findIndex(p=>p[axis]>=value);
  if(index===0)return points[0][other];
  if(index<0)return points[points.length-1][other];
  const a=points[index-1], b=points[index];
  const f=(value-a[axis])/(b[axis]-a[axis]);
  return a[other]+f*(b[other]-a[other]);
}

function signature(bar:Measure, shift:number){
  const relative=bar.scale==='minor'?3:0;
  return majorKeys[(Math.max(0,sharp.indexOf(bar.key||'C'))+shift+relative+120)%12];
}

function transposeSymbol(symbol:string,shift:number,spelling:string[]){
  if(!shift)return symbol;
  return symbol.replace(/(^|\/)([A-G])([#b♯♭]?)/g,(_,separator:string,root:string,accidental:string)=>{
    const pitch=sharp.indexOf(root)+(accidental==='#'||accidental==='♯'?1:accidental?-1:0);
    return separator+spelling[(pitch+shift+120)%12];
  });
}

function leadHarmonies(bar:Measure, chords:Measure['chords']){
  if(bar.chordLabel || chords.length<2)return chords;
  const midpoint=(bar.startTime+bar.endTime)/2;
  function strongest(start:number,end:number){
    const readings=new Map<string,{chord:Measure['chords'][number];support:number;score:number}>();
    for(const chord of chords){
      const at=Math.max(start,chord.startTime);
      const overlap=Math.min(end,chord.endTime)-at;
      if(overlap<=0)continue;
      const reading=readings.get(chord.symbol)??{chord,support:0,score:0};
      reading.support+=overlap;
      reading.score+=overlap*(.65+.35*chord.confidence)*(at===start?1.15:1);
      readings.set(chord.symbol,reading);
    }
    return [...readings.values()].sort((a,b)=>b.score-a.score)[0];
  }
  const first=strongest(bar.startTime,midpoint);
  const second=strongest(midpoint,bar.endTime);
  const threshold=(midpoint-bar.startTime)*.6;
  if(first && second && first.support>=threshold && second.support>=threshold &&
    first.chord.symbol!==second.chord.symbol)return [first.chord,second.chord];
  const winner=strongest(bar.startTime,bar.endTime);
  return winner?[{...winner.chord,startTime:bar.startTime}]:[];
}

function prepare(bar:Measure, notes:Note[], clefs:string[], shift:number, trebleStaff:(n:Note)=>boolean, lead=false){
  const parts=clefs.map(clef=>notation(bar,notes.filter(n=>clefs.length===1 || trebleStaff(n)===(clef==='treble')),lead));
  const count=Math.max(...parts.map(part=>part.length));
  const key=signature(bar,shift);
  const spelling=key.includes('b')||key==='F'?flat:sharp;
  const valid=bar.chords.filter(chord=>chord.root && chord.symbol!=='N.C.');
  const harmonies=lead?leadHarmonies(bar,valid):valid;
  const chords=(harmonies.length || lead?harmonies:bar.chords.slice(0,1))
    .filter((c,i,all)=>i===0||c.symbol!==all[i-1].symbol)
    .map(c=>({text:transposeSymbol(c.symbol,shift,spelling),time:c.startTime}));
  const chordWidth=chords.reduce((sum,c)=>sum+(lead?Math.max(20,c.text.length*6+8):Math.max(35,c.text.length*9+13)),0);
  const columns=new Set(parts.flatMap(part=>part.map(event=>event.at))).size;
  const width=lead?Math.max(94,chordWidth+24,36+columns*(clefs.length>1?25:20)):Math.max(142,chordWidth+26,30+count*28);
  return {bar,parts,width,key,spelling,chords};
}

function leadRows<T>(items:T[], budget:number, firstAllowance:number,
  widthOf:(item:T)=>number, allowance:(item:T,prior:T)=>number,
  startsSystem:(item:T)=>boolean, startsSection:(item:T)=>boolean){
  const costs=Array(items.length+1).fill(Infinity);
  const stops=Array<number>(items.length);
  costs[items.length]=0;
  for(let start=items.length-1;start>=0;start--){
    let used=firstAllowance;
    for(let end=start;end<Math.min(items.length,start+10);end++){
      if(end>start && startsSystem(items[end]))break;
      used+=widthOf(items[end])+(end===start?0:allowance(items[end],items[end-1]));
      if(end>start && used>budget)break;
      const length=end-start+1;
      // A line break at a phrase is preferred. Balance the unused space
      // between adjacent lines and avoid orphaned measures where they fit.
      const shortfall=Math.max(0,1-used/budget);
      const next=items[end+1];
      const boundary=next && !startsSection(next) && !startsSystem(next)?6:0;
      const orphan=length===1 && items.length>1 && !startsSystem(items[start])?115:0;
      const cost=120+110*shortfall*shortfall+boundary+orphan+costs[end+1];
      if(cost<costs[start]){
        costs[start]=cost;
        stops[start]=end+1;
      }
    }
  }
  const rows:T[][]=[];
  for(let start=0;start<items.length;start=stops[start])rows.push(items.slice(start,stops[start]));
  return rows;
}

function notesByTime(notes:Note[]){
  const ordered=[...notes].sort((a,b)=>a.startTime-b.startTime);
  let lastEnd=-Infinity;
  const ends=ordered.map(note=>lastEnd=Math.max(lastEnd,note.endTime));
  return (bar:Measure)=>{
    let left=0,right=ends.length;
    while(left<right){
      const middle=Math.floor((left+right)/2);
      if(ends[middle]<=bar.startTime)left=middle+1;
      else right=middle;
    }
    const selected:Note[]=[];
    for(let i=left;i<ordered.length && ordered[i].startTime<bar.endTime;i++){
      if(ordered[i].endTime>bar.startTime)selected.push(ordered[i]);
    }
    return selected;
  };
}

export function engrave(target:HTMLDivElement,bars:Measure[],notes:Note[],inst:InstrumentVoice,written:boolean,options:ScoreOptions={}){
  target.replaceChildren();
  const shift=written?-inst.transposition:0;
  const grand=inst.clef==='grand';
  const clefs=grand?['treble','bass']:[inst.clef==='grand'?'treble':getVexFlowClef(inst)];
  const notesFor=notesByTime(notes);
  const trebleStaff=grand?staffSelector(notes):()=>true;
  const prepareBar=(bar:Measure)=>prepare(bar,notesFor(bar),clefs,shift,trebleStaff,options.lead);
  const items=bars.map(prepareBar);
  const before=options.previous?prepareBar(options.previous):undefined;
  const after=options.next?prepareBar(options.next):undefined;
  function contiguous(earlier:Measure,later:Measure){
    const last=options.marks?.get(earlier.id);
    const first=options.marks?.get(later.id);
    return Math.abs(earlier.endTime-later.startTime)<.001 &&
      !(last?.repeatEnd??(last?.last && last.visits>1)) &&
      !(first?.repeatStart??(first?.first && first.visits>1));
  }
  items.forEach((item,i)=>{
    const prior=items[i-1]??before;
    const next=items[i+1]??after;
    item.parts.forEach((part,k)=>matchScoreTies(part,
      prior && contiguous(prior.bar,item.bar)?prior.parts[k]:undefined,
      next && contiguous(item.bar,next.bar)?next.parts[k]:undefined));
  });
  // Keep a whole tied phrase at one written octave. Only move passages
  // where the upper bass notes also stay comfortably on the lower staff.
  const ottava=new Set<Measure>();
  if(grand){
    for(let i=0;i<items.length;){
      let end=i;
      const continues=(index:number)=>items[index].parts[1].slice(-1)[0]?.tones.some(t=>t.after);
      while(end+1<items.length && continues(end))end++;
      const phrase=items.slice(i,end+1);
      const pitches=phrase.flatMap(b=>b.parts[1].flatMap(e=>e.tones.map(t=>t.pitch)));
      if(Math.min(...pitches)<=33 && Math.max(...pitches)<=49 &&
         !phrase[0].parts[1][0]?.tones.some(t=>t.before) &&
         !continues(end)){
        phrase.forEach(b=>ottava.add(b.bar));
      }
      i=end+1;
    }
  }
  const scale=options.screenScale??1;
  const idealWidth=options.printWidth??Math.max(420,Math.floor((options.screenWidth??target.clientWidth-34)/scale));
  const systems:System[]=[];
  let previous=options.previous;
  let previousChord:string|undefined;
  const leftMargin=grand?28:18;
  const rightMargin=18;
  const lead=options.lead===true;
  const firstAllowance=grand?130:lead?99:105;
  function columnAllowance(item:typeof items[number], prior:typeof items[number]){
    if(!lead)return 24;
    return 8+(item.key!==prior.key?53:0)+(item.bar.timeSignature.label!==prior.bar.timeSignature.label?23:0);
  }
  const maxColumns=options.screenScale?6:4;
  const budget=idealWidth-leftMargin-rightMargin;
  const rows=lead?leadRows(items,budget,firstAllowance,item=>item.width,columnAllowance,
    item=>!!item.bar.systemStart,item=>!!options.marks?.get(item.bar.id)?.first):[];
  for(let i=0;!lead && i<items.length;){
    const row=[items[i++]];
    let used=row[0].width+firstAllowance;
    while(i<items.length && row.length<maxColumns){
      const next=items[i];
      const allowance=columnAllowance(next,row[row.length-1]);
      if(options.marks?.get(next.bar.id)?.first || used+next.width+allowance>budget)break;
      used+=next.width+allowance;
      row.push(items[i++]);
    }
    rows.push(row);
  }
  for(const row of rows){
    const used=firstAllowance+row.reduce((sum,item,i)=>sum+item.width+(i?columnAllowance(item,row[i-1]):0),0);
    const width=Math.max(idealWidth,used+leftMargin+rightMargin);
    const mark=options.marks?.get(row[0].bar.id);
    const boxedMark=row.some(item=>!!item.bar.solo||!!options.marks?.get(item.bar.id)?.label);
    const hasEnding=row.some(item=>options.marks?.get(item.bar.id)?.ending);
    const upperPitch=clefs[0]==='bass'?57:77;
    const pitches=row.flatMap(item=>item.parts.flatMap(part=>part.flatMap(event=>event.tones.map(t=>t.pitch+shift))));
    const lowest=pitches.length?Math.min(...pitches):60;
    const highest=pitches.length?Math.max(...pitches):60;
    const bottomPitch=clefs[clefs.length-1]==='bass'?43:64;
    const topRoom=Math.max(0,(highest-upperPitch)*3);
    const ledgerRoom=Math.max(0,(bottomPitch-lowest-5)*3);
    const staffY=(lead?(boxedMark?36:23)+(hasEnding?17:0):mark?.first?57:35)+topRoom;
    const staffGap=lead?87:112;
    const height=staffY+(grand?staffGap+115:lead?101:116)+ledgerRoom;
    const box=document.createElement('div');
    box.className='score-system';
    target.append(box);
    const renderer=new VF.Renderer(box,VF.Renderer.Backends.SVG);
    renderer.resize(width,height);
    const svg=box.querySelector('svg')!;
    svg.setAttribute('viewBox','0 0 '+width+' '+height);
    svg.style.width='100%';svg.style.height='auto';
    box.style.minWidth=options.fitWidth?'0':Math.round(width*(options.screenScale??.82))+'px';
    const ctx=renderer.getContext();
    const columns:ScoreColumn[]=[];
    let x=leftMargin;
    const tails:{note:VF.StaveNote;tones:ReturnType<typeof notation>[number]['tones']}[]=[];
    if(mark?.first && mark.label && !lead){
      const label=mark.label;
      ctx.setFont('Georgia',15,'bold');
      const labelWidth=Math.max(21,ctx.measureText(label).width+12);
      ctx.beginPath();
      ctx.rect(x,5,labelWidth,22);
      ctx.stroke();
      ctx.fillText(label,x+6,21);
    }
    for(const [column,item] of row.entries()){
      const {bar,key,parts,spelling}=item;
      const start=column===0;
      const rehearsal=options.marks?.get(bar.id);
      const chords=item.chords.filter((chord,index)=>index>0 || bar.chordLabel ||
        (lead?rehearsal?.first:start) || chord.text!==previousChord);
      const ts=bar.timeSignature;
      const barWidth=item.width+(start?firstAllowance:columnAllowance(item,row[column-1]))+(width-leftMargin-rightMargin-used)/row.length;
      const changed=previous?.timeSignature.label!==ts.label;
      const priorKey=previous?signature(previous,shift):undefined;
      const repeatStart=rehearsal?.repeatStart??(rehearsal?.first && rehearsal.visits>1);
      const repeatEnd=rehearsal?.repeatEnd??(rehearsal?.last && rehearsal.visits>1);
      if(previous && !contiguous(previous,bar))tails.length=0;
      const staves=clefs.map((clef,k)=>{
        const stave=new VF.Stave(x,staffY+k*staffGap,barWidth);
        if(start)stave.addClef(clef);
        if(start || priorKey!==key)stave.addKeySignature(key,start?undefined:priorKey);
        if(changed)stave.addTimeSignature(ts.label);
        if(repeatStart)stave.setBegBarType(VF.Barline.type.REPEAT_BEGIN);
        if(repeatEnd)stave.setEndBarType(VF.Barline.type.REPEAT_END);
        else if(rehearsal?.last)stave.setEndBarType(VF.Barline.type.DOUBLE);
        stave.setContext(ctx).draw();
        return stave;
      });
      if(grand){
        const connect=(kind:'brace'|'singleLeft'|'singleRight')=>
          new VF.StaveConnector(staves[0],staves[1]).setType(kind).setContext(ctx).draw();
        if(start){connect('brace');connect('singleLeft')}
        connect('singleRight');
      }
      const left=Math.max(...staves.map(s=>s.getNoteStartX()));
      staves.forEach(stave=>stave.setNoteStartX(left));
      const voices=parts.map((part,k)=>{
        const clef=clefs[k];
        const ticks=part.map(event=>{
          const keys=event.tones.map(tone=>{
            const pitch=tone.pitch+shift+(k===1 && ottava.has(bar)?12:0);
            return spelling[(pitch+120)%12].toLowerCase()+'/'+(Math.floor(pitch/12)-1);
          });
          const note=new VF.StaveNote({clef,keys:keys.length?keys:[clef==='bass'?'d/3':'b/4'],
            align_center:event.measureRest,
            duration:String(32/event.writtenTicks)+(event.dotted?'d':'')+(keys.length?'':'r'),auto_stem:true});
          if(event.measureRest)note.setDuration(new VF.Fraction(event.ticks,32));
          if(event.dotted)VF.Dot.buildAndAttach([note],{all:true});
          if(event.staccato)note.addModifier(new VF.Articulation('a.'));
          return note;
        });
        const tuplets=part.flatMap((e,i)=>e.triplet===0?[new VF.Tuplet(ticks.slice(i,i+3),{
          num_notes:3,notes_occupied:2,bracketed:false,
        })]:[]);
        const voice=new VF.Voice({num_beats:ts.numerator,beat_value:ts.denominator})
          .setStrict(false).addTickables(ticks).setStave(staves[k]);
        VF.Accidental.applyAccidentals([voice],key);
        const groups=bar.grouping.length>1?bar.grouping.map(n=>new VF.Fraction(n,ts.denominator)):
          [new VF.Fraction(1,ts.denominator)];
        const beams=VF.Beam.generateBeams(ticks,{groups});
        return {voice,ticks,beams,tuplets};
      });
      const formatter=new VF.Formatter();
      voices.forEach(v=>formatter.joinVoices([v.voice]));
      formatter.format(voices.map(v=>v.voice),Math.max(lead?27:50,
        x+barWidth-left-(lead?(repeatEnd?22:8):(rehearsal?.last?28:16))));
      const offsets=new Map<number,number>();
      voices.forEach(({voice,ticks,beams,tuplets},k)=>{
        voice.draw(ctx,staves[k]);
        beams.forEach(b=>b.setContext(ctx).draw());
        tuplets.forEach(tuplet=>tuplet.setContext(ctx).draw());
        parts[k].forEach(({tones,at},j)=>{
          const note=ticks[j];
          if(!note.isRest() || !offsets.has(at))offsets.set(at,parts[k][j].measureRest?left:note.getAbsoluteX());
          const last=tails[k];
          tones.forEach((tone,index)=>{
            if(!tone.before)return;
            const match=last?.tones.findIndex(t=>t.pitch===tone.pitch && t.after)??-1;
            if(match>=0)new VF.StaveTie({first_note:last!.note,last_note:note,
              first_indices:[match],last_indices:[index]}).setContext(ctx).draw();
            else if(!j && start)new VF.StaveTie({last_note:note,
              first_indices:[index],last_indices:[index]}).setContext(ctx).draw();
          });
          if(column===row.length-1 && j===parts[k].length-1){
            tones.forEach((tone,index)=>{
              if(tone.after)new VF.StaveTie({first_note:note,first_indices:[index],last_indices:[index]}).setContext(ctx).draw();
            });
          }
          tails[k]={note,tones};
        });
      });
      const total=parts[0].reduce((n,event)=>n+event.ticks,0);
      if(ottava.has(bar) && (start || !ottava.has(row[column-1].bar))){
        let right=x+barWidth;
        for(let j=column+1;j<row.length && ottava.has(row[j].bar);j++){
          right+=row[j].width+columnAllowance(row[j],row[j-1])+(width-leftMargin-rightMargin-used)/row.length;
        }
        const y=staffY+staffGap+103;
        ctx.setFont('Georgia',11,'italic');
        ctx.fillText('8vb',left,y+3);
        for(let pos=left+21;pos<right-6;pos+=6)ctx.fillRect(pos,y,3,1);
        ctx.fillRect(right-4,y-5,1,6);
      }
      const local:Anchor[]=[];
      for(const [at,noteX] of [...offsets.entries()].sort((a,b)=>a[0]-b[0])){
        if(local.length && noteX<=local[local.length-1].x)continue;
        local.push({time:bar.startTime+at/total*(bar.endTime-bar.startTime),x:noteX});
      }
      local.unshift({time:bar.startTime,x});
      local.push({time:bar.endTime,x:x+barWidth});
      columns.push({bar,left:x,right:x+barWidth,anchors:local});
      if(start){
        ctx.setFont('Georgia',lead?9:11);
        ctx.fillText(String(bar.index+1),x,staffY+32);
      }
      let headingWidth=0;
      if(bar.solo){
        ctx.setFont('Arial',10,'bold');
        ctx.fillText(bar.solo,x+4,13);
        headingWidth=ctx.measureText(bar.solo).width+9;
      }else if(lead && rehearsal?.first && rehearsal.label){
        ctx.setFont('Georgia',11,'bold');
        headingWidth=Math.max(18,ctx.measureText(rehearsal.label).width+9);
        ctx.beginPath();
        ctx.rect(x,3,headingWidth,17);
        ctx.stroke();
        ctx.fillText(rehearsal.label,x+4,15);
      }
      if(lead && rehearsal?.ending){
        const ending=rehearsal.ending;
        const y=staffY-topRoom-4;
        ctx.fillRect(x,y,barWidth,1);
        if(ending.start){
          ctx.fillRect(x,y,1,9);
          ctx.setFont('Georgia',9);
          ctx.fillText(String(ending.number)+'.',x+4,y+9);
        }
        if(ending.end)ctx.fillRect(x+barWidth-1,y,1,9);
      }
      if(bar.bpm && (!previous?.bpm || Math.abs(previous.bpm-bar.bpm)>=Math.max(5,previous.bpm*.05))){
        ctx.setFont('Georgia',lead?10:13,'bold');
        ctx.fillText('♩ = '+Math.round(bar.bpm),lead?x+(headingWidth?headingWidth+8:3):
          start?x+(mark?.first?ctx.measureText(mark.label).width+31:0):x+4,lead?13:21);
      }
      ctx.setFont('Georgia',lead?11:14);
      let lastLabel=left-1;
      const widths=chords.map(chord=>ctx.measureText(chord.text).width+(lead?5:10));
      let remaining=widths.reduce((sum,w)=>sum+w,0);
      chords.forEach((chord,index)=>{
        const pos=Math.max(lastLabel,Math.min(interpolate(local,chord.time,'time')-3,x+barWidth-remaining));
        ctx.fillText(chord.text,pos,staffY-topRoom+5);
        remaining-=widths[index];
        lastLabel=pos+widths[index];
      });
      if(rehearsal?.last && rehearsal.visits>1 && (!lead || rehearsal.visits>2)){
        ctx.setFont('Georgia',12,'bold');
        const repeat='×'+rehearsal.visits;
        ctx.fillText(repeat,x+barWidth-ctx.measureText(repeat).width-5,27);
      }
      x+=barWidth;
      previousChord=item.chords[item.chords.length-1]?.text??previousChord;
      previous=bar;
    }
    systems.push({box,columns,width});
  }
  return systems;
}
