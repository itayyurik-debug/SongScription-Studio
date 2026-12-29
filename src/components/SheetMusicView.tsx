import {androidStudio} from '../lib/androidStudio';
import {memo,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {SongAnalysis} from '../types';
import {getInstrument} from '../lib/musicTheory';
import {leadLayout, leadNotes} from '../lib/chart';
import {engrave,interpolate,type System} from '../lib/engrave';

interface Props {
  analysis:SongAnalysis|null; instrumentId:string; transposedView:boolean;
  onInstrumentChange:(id:string)=>void;
  now?:number; running?:boolean; onSeek?:(t:number)=>void;
  expanded?:boolean; lead?:boolean;
}
const PAGE_SIZE=16;
const LEAD_PAGE_SIZE=64;
const SCORE_SIZES=[65,80,100,125];

function Sheet({analysis,instrumentId,transposedView,now=0,running=false,onSeek,expanded=false,lead=false}:Props){
  const paper=useRef<HTMLDivElement>(null);
  const systems=useRef<System[]>([]);
  const [page,setPage]=useState(0);
  const [width,setWidth]=useState(0);
  const [zoom,setZoom]=useState(0);
  const [failed,setFailed]=useState(false);
  const layout=useMemo(()=>analysis&&lead?leadLayout(analysis,expanded):undefined,[analysis,lead,expanded]);
  const bars=useMemo(()=>layout?.bars??analysis?.sections.flatMap(section=>section.measures)??[],[layout,analysis]);
  const activeVisit=analysis?.sections.find(section=>section.startTime<=now&&now<section.endTime);
  const activeBar=activeVisit?.measures.find(bar=>bar.startTime<=now&&now<bar.endTime);
  const displayBar=activeBar&&(layout?.displayBySource.get(activeBar.id)??activeBar);
  const notes=useMemo(()=>analysis?(lead?leadNotes(analysis,instrumentId):analysis.notes):[],[analysis,lead,instrumentId]);
  const pageSize=lead?LEAD_PAGE_SIZE:PAGE_SIZE;
  const current=displayBar?bars.indexOf(displayBar):-1;
  const activePage=Math.floor(Math.max(0,current)/pageSize);
  const pageCount=Math.max(1,Math.ceil(bars.length/pageSize));
  const visible=running?activePage:Math.min(page,pageCount-1);

  useLayoutEffect(()=>{
    if(!paper.current)return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.round(entry.contentRect.width)));
    observer.observe(paper.current);
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const target=paper.current;
    const inst=getInstrument(instrumentId);
    if(!analysis||!target||!inst||!width)return;
    try{
      const first=visible*pageSize;
      const end=first+pageSize;
      const data=bars.slice(first,end);
      systems.current=engrave(target,data,notes,inst,transposedView,
        {lead,marks:layout?.marks,previous:bars[first-1],next:bars[end],
          screenWidth:width,screenScale:zoom?zoom/100:.8,fitWidth:zoom===0});
      setFailed(false);
    }catch(e){
      console.error('Score rendering failed',e);
      systems.current=[];setFailed(true);
    }
  },[pageSize,visible,width,zoom,analysis,bars,notes,layout,lead,instrumentId,transposedView]);

  useLayoutEffect(()=>{
    if(current>=0)setPage(activePage);
  },[current,activePage]);

  useLayoutEffect(()=>{
    const bar=bars[current];
    const sys=systems.current.find(s=>s.columns.some(column=>column.bar===bar));
    const column=sys?.columns.find(item=>item.bar===bar);
    const target=paper.current;
    if(!target)return;
    let cursor=target.querySelector<HTMLElement>('.score-cursor');
    if(!sys || !column || !activeBar){cursor?.remove();return}
    if(!cursor){cursor=document.createElement('div');cursor.className='score-cursor'}
    if(cursor.parentElement!==sys.box){
      sys.box.append(cursor);
      if(running)sys.box.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    const relative=(now-activeBar.startTime)/(activeBar.endTime-activeBar.startTime);
    const x=interpolate(column.anchors,bar.startTime+relative*(bar.endTime-bar.startTime),'time');
    if(running && target.scrollWidth>target.clientWidth){
      const paperLeft=target.getBoundingClientRect().left;
      const row=sys.box.getBoundingClientRect();
      const cursorX=row.left-paperLeft+x*row.width/sys.width;
      if(cursorX>target.clientWidth-24 || cursorX<0)target.scrollLeft+=cursorX-48;
    }
    cursor.style.left=(100*x/sys.width)+'%';
  });
  if(!analysis)return null;
  const print=()=>{
    const inst=getInstrument(instrumentId);
    if(!inst)return;
    const sheet=document.createElement('section');
    sheet.className='score-print';
    const title=document.createElement('h1');
    title.textContent=analysis.title;
    const order=document.createElement('p');
    order.textContent=layout?.order.map(({label,visits})=>
      label+(visits.length>1?' ×'+visits.length:'')).join('  ·  ')??'';
    const staves=document.createElement('div');
    sheet.append(title,order,staves);
    document.body.append(sheet);
    try{
      engrave(staves,bars,notes,inst,transposedView,{lead,marks:layout?.marks,printWidth:860});
      if(androidStudio){
        const styles='<style>@page{margin:11mm}body{margin:0;color:#111;background:white}'+
          'h1{font:700 24pt Georgia;margin:0 0 8pt}p{margin:0 0 10pt}'+
          '.score-system{width:100%!important;min-width:0!important;break-inside:avoid}'+
          'svg{display:block;width:100%;height:auto}</style>';
        androidStudio.print('<!doctype html><html><head><meta charset="utf-8">'+styles+'</head><body>'+
          sheet.outerHTML+'</body></html>');
      }else window.print();
    }finally{
      sheet.remove();
    }
  };
  return <section className="score">
    <div className="line score-tools">
      <label>Score size
        <select value={zoom} onChange={e=>setZoom(Number(e.target.value))}>
          <option value={0}>Fit width</option>
          {SCORE_SIZES.map(size=><option key={size} value={size}>{size}%</option>)}
        </select>
      </label>
      <div className="tabs">
        {pageCount>1 && <>
          <button disabled={visible===0} onClick={()=>{setPage(visible-1);onSeek?.(bars[(visible-1)*pageSize].startTime)}}>Previous</button>
          <small>Page {visible+1} of {pageCount}</small>
          <button disabled={visible+1>=pageCount}
            onClick={()=>{setPage(visible+1);onSeek?.(bars[(visible+1)*pageSize].startTime)}}>Next</button>
        </>}
        <button onClick={print}>Print score</button>
      </div>
    </div>
    {failed && <div role="alert">Could not engrave this page. The full performance is available in Piano roll.</div>}
    <div ref={paper} className="score-paper" onClick={e=>{
      const sys=systems.current.find(s=>s.box.contains(e.target as Node));
      if(!sys)return;
      const bounds=sys.box.getBoundingClientRect();
      const x=(e.clientX-bounds.left)*sys.width/bounds.width;
      const column=sys.columns.find(item=>x<item.right)??sys.columns[sys.columns.length-1];
      const {bar,anchors}=column;
      const at=interpolate(anchors,x,'x');
      const visit=activeVisit&&layout?.sourcesByDisplay.get(bar.id)?.get(activeVisit.id);
      const relative=(at-bar.startTime)/(bar.endTime-bar.startTime);
      onSeek?.(visit?visit.startTime+relative*(visit.endTime-visit.startTime):at);
    }}/>
  </section>
}
export default memo(Sheet);
