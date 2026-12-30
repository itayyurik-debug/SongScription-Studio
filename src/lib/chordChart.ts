import type {Measure,SongAnalysis} from '../types';

interface ChordSpan {symbol:string; start:number; end:number}
export interface ChartMeasure {bar:Measure; spans:ChordSpan[]; repeated:boolean; meter:string}

function harmonies(bar:Measure){
  const spans:ChordSpan[]=[];
  for(const chord of [...bar.chords].sort((a,b)=>a.startTime-b.startTime)){
    const start=Math.max(chord.startTime,bar.startTime);
    const end=Math.min(chord.endTime,bar.endTime);
    if(end<=start)continue;
    const before=spans[spans.length-1];
    if(before?.symbol===chord.symbol && before.end>=start-.01){
      before.end=Math.max(before.end,end);
    }else spans.push({symbol:chord.symbol,start,end});
  }
  return spans.length?spans:[{symbol:'N.C.',start:bar.startTime,end:bar.endTime}];
}

function repeatKey(bar:Measure,spans:ChordSpan[]){
  const duration=bar.endTime-bar.startTime;
  if(bar.partial || duration<=0)return undefined;
  const steps=4*bar.timeSignature.numerator;
  const position=(at:number)=>Math.round(steps*(at-bar.startTime)/duration);
  return JSON.stringify([bar.timeSignature.label,bar.grouping,spans.map(({symbol,start,end})=>
    [symbol,position(start),position(end)])]);
}

export function chordChartRows(analysis:SongAnalysis){
  const rows:ChartMeasure[][]=[];
  const measures=analysis.sections.flatMap(section=>section.measures);
  let priorKey:string|undefined;
  for(const [i,bar] of measures.entries()){
    const spans=harmonies(bar);
    const key=repeatKey(bar,spans);
    const repeated=key!==undefined && key===priorKey && spans.some(chord=>chord.symbol!=='N.C.');
    priorKey=key;
    const prior=measures[i-1];
    const meter=prior?.timeSignature.label===bar.timeSignature.label?'':bar.timeSignature.label;
    if(i%4===0)rows.push([]);
    rows[rows.length-1].push({bar,spans,repeated,meter});
  }
  return rows;
}
