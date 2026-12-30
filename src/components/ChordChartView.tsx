import {memo,useEffect,useMemo,useRef} from 'react';
import type {SongAnalysis} from '../types';
import {chordChartRows,type ChartMeasure} from '../lib/chordChart';
import {fmt,timing} from '../lib/chart';

const ChartBar=memo(function ChartBar({bar,spans,repeated,showNumber,meter,now,seek}:{
  showNumber:boolean; now:number; seek?:(t:number)=>void;
} & ChartMeasure){
  const active=now>=bar.startTime && now<bar.endTime;
  const names=spans.map(chord=>chord.symbol).join(', ');
  return <button type="button" className="chord-bar" aria-current={active?'time':undefined}
    aria-label={'Bar '+(bar.index+1)+', '+(repeated?'repeat, ':'')+names}
    onClick={()=>seek?.(bar.startTime)} title={fmt(bar.startTime)+' · '+timing(bar)+' · '+names}>
    <span className="chord-bar-detail" aria-hidden="true">
      {showNumber && <span>{bar.index+1}</span>}
      {meter && <span>{meter}</span>}
    </span>
    <span className="chord-bar-harmony" aria-hidden="true">
      {repeated?<span className="chord-repeat">%</span>:spans.map(({symbol,start,end},i)=>
        <span className="chord-symbol" key={i} data-sounding={(now>=start && now<end) || undefined}>
          {symbol.split('/')[0]}{symbol.includes('/') && <sub>/{symbol.split('/')[1]}</sub>}
        </span>)}
    </span>
  </button>;
});

export default function ChordChartView({analysis,now=0,running=false,seek}:{
  analysis:SongAnalysis; now?:number; running?:boolean; seek?:(t:number)=>void;
}){
  const paper=useRef<HTMLDivElement>(null);
  const rows=useMemo(()=>chordChartRows(analysis),[analysis]);
  const row=rows.findIndex(bars=>bars.some(({bar})=>now>=bar.startTime && now<bar.endTime));
  useEffect(()=>{
    if(running && row>=0)paper.current?.children[row]?.scrollIntoView({block:'nearest',inline:'nearest'});
  },[row,running]);

  return <section className="chord-sheet" aria-label="Chord progression">
    <h2>Chord progression</h2>
    <div ref={paper}>{rows.map((bars,i)=>
      <div className="chord-system" key={bars[0].bar.id}>
        {bars.map((entry,column)=><ChartBar key={entry.bar.id} {...entry}
          showNumber={column===0} now={i===row?now:-1} seek={seek}/>)}
      </div>)}</div>
  </section>;
}
