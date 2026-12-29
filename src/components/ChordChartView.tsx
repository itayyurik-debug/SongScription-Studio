import { useMemo, useState } from 'react';
import type {SongAnalysis} from '../types';
import {barRange,changePoints,chart,fmt,timing,symbols,type OrderEntry} from '../lib/chart';

export function SongOrder({order,now,seek}:{
  order:OrderEntry[]; now:number; seek?:(t:number)=>void;
}){
  return <div className="order" role="group" aria-label="Song order">
    {order.map(({label,visits})=>{
      const first=visits[0];
      const active=visits.some(v=>now>=v.startTime && now<v.endTime);
      return <button key={first.id} className={active?'active':''} aria-current={active?'time':undefined}
        onClick={()=>seek?.(first.startTime)}>{label}{visits.length>1?' ×'+visits.length:''} <small>{fmt(first.startTime)}</small></button>;
    })}
  </div>;
}

export default function ChordChartView({analysis,now=0,seek,compact=true}:{
  analysis:SongAnalysis|null; now?:number; seek?:(t:number)=>void; compact?:boolean;
}){
  const [expanded,setExpanded]=useState(!compact);
  const data=useMemo(()=>analysis && chart(analysis,!expanded),[analysis,expanded]);
  if(!data || !analysis)return null;
  const current=analysis.sections.find(s=>now>=s.startTime && now<s.endTime);
  return <div className="chart">
    <div className="line"><h2>Chord progression</h2>
      <button className="secondary" onClick={()=>setExpanded(!expanded)}>{expanded?'Fold repeats':'Expand all'}</button></div>
    <SongOrder order={data.order} now={now} seek={seek}/>
    {data.groups.map(visits=>{
      const first=visits[0];
      const active=visits.find(v=>v===current);
      const measures=(active||first).measures;
      const changes=new Set(changePoints(measures));
      return <section key={first.id} className="phrase">
        <div className="line">
          <strong>{barRange(first)}{visits.length>1 && <small> ×{visits.length}</small>}</strong>
          <div className="order">{visits.map(v=><button key={v.id} className={v===active?'active':''}
            onClick={()=>seek?.(v.startTime)}>{fmt(v.startTime)}</button>)}</div>
        </div>
        <div className="bar-grid">{measures.map(m=>
          <button key={m.id} className={now>=m.startTime && now<m.endTime?'active':''}
            onClick={()=>seek?.(m.startTime)} title={timing(m)}>
            <small>{m.index+1} {changes.has(m) && <span>{timing(m)}</span>}</small>
            <strong>{m.chords.length?m.chords.map(c=><span key={c.id}
              style={{color:now>=c.startTime && now<c.endTime?'#59e8bd':undefined,marginRight:7}}>{c.symbol}</span>):symbols(m)}</strong>
            <span className="beat-row">{m.beats?.map((s,j)=><i key={j} className={!j || s!==m.beats?.[j-1]?'attack':''}/>)}</span>
          </button>)}</div>
      </section>
    })}
  </div>
}
