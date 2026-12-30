import type {SongAnalysis} from '../types';
import {barRange,chart,foldedMeasures,leadLayout,leadNotes,timing} from './chart';
import {engrave} from './engrave';
import {chordChartRows} from './chordChart';
import {notation,fifths,matchScoreTies,staffSelector} from './notation';
import {getInstrument,midiToNoteName} from './musicTheory';
import {jsPDF} from 'jspdf';
import {androidStudio} from './androidStudio';

function orderText(song:SongAnalysis){
  return chart(song).order.map(o=>o.label+(o.visits.length>1?' x'+o.visits.length:'')).join('  /  ');
}

export function exportChordPro(song:SongAnalysis,filename='chart.cho'){
  const lines=['{title: '+song.title.replace(/[{}]/g,'')+'}', '{comment: Order  '+orderText(song)+'}'];
  for(const group of chart(song).groups){
    const section=group[0];
    lines.push('', '{comment: '+barRange(section)+(group.length>1?' x'+group.length:'')+'}');
    let previous='';
    for(const m of foldedMeasures(group)){
      if(previous!==timing(m)){
        previous=timing(m);
        lines.push('{time: '+m.timeSignature.label+'}','{tempo: '+Math.round(m.bpm||song.bpm)+'}',
          '{key: '+m.key+(m.scale==='minor'?'m':'')+'}','{comment: '+previous+'}');
      }
      if(m.ending?.start)lines.push('{comment: Ending '+m.ending.number+'}');
      lines.push('| '+(m.beats||[]).map((s,i,b)=>i>0&&s===b[i-1]?'/':'['+s+']').join(' ')+' |');
    }
  }
  downloadBlob(new Blob([lines.join('\n')],{type:'text/plain;charset=utf-8'}),filename);
}

export function exportMusicXML(song:SongAnalysis, filename='score.musicxml',shift=0,clef='treble'){
  const bars=song.sections.flatMap(s=>s.measures);
  const grand=clef==='grand';
  const trebleStaff=grand?staffSelector(song.notes):()=>true;
  const staves=(grand?[song.notes.filter(trebleStaff),song.notes.filter(n=>!trebleStaff(n))]:[song.notes])
    .map(notes=>bars.map(bar=>notation(bar,notes,song.mode==='arrangement')));
  staves.forEach(parts=>parts.forEach((part,i)=>matchScoreTies(part,
    i>0 && Math.abs(bars[i-1].endTime-bars[i].startTime)<.001?parts[i-1]:undefined,
    i+1<bars.length && Math.abs(bars[i].endTime-bars[i+1].startTime)<.001?parts[i+1]:undefined)));
  const measures=bars.map((m,i)=>{
    const ts=m.timeSignature;
    const xml=staves.map((parts,k)=>{
      const staff=grand?'<staff>'+(k+1)+'</staff>':'';
      const voice=grand?'<voice>'+(k+1)+'</voice>':'';
      const backup=k?'<backup><duration>'+Math.round(parts[i].reduce((sum,e)=>sum+e.ticks,0)*3)+'</duration></backup>':'';
      return backup+parts[i].map(({ticks,tones,triplet,writtenTicks,dotted,measureRest,staccato})=>{
      const type=({32:'whole',16:'half',8:'quarter',4:'eighth',2:'16th',1:'32nd'} as Record<number,string>)[writtenTicks];
      const rhythm='<duration>'+Math.round(ticks*3)+'</duration>';
      const time=triplet<0?'':'<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
      const written=voice+'<type>'+type+'</type>'+(dotted?'<dot/>':'')+time+staff;
      if(measureRest)return '<note><rest measure="yes"/>'+rhythm+voice+staff+'</note>';
      if(!tones.length)return '<note><rest/>'+rhythm+written+'</note>';
      return tones.map(({pitch,before,after},j)=>{
        const name=midiToNoteName(pitch+shift);
        const ties=(tag:string)=>(before?'<'+tag+' type="stop"/>':'')+(after?'<'+tag+' type="start"/>':'');
        const mark=(j===0 && (triplet===0||triplet===2)?'<tuplet type="'+(triplet===0?'start':'stop')+'"/>':'')+
          (j===0 && staccato?'<articulations><staccato/></articulations>':'');
        return '<note>'+(j?'<chord/>':'')+'<pitch><step>'+name[0]+'</step><alter>'+(name.includes('#')?1:0)+
          '</alter><octave>'+name.match(/-?\d+$/)?.[0]+'</octave></pitch>'+rhythm+ties('tie')+written+
          (before||after||mark?'<notations>'+ties('tied')+mark+'</notations>':'')+'</note>';
      }).join('');
      }).join('');
    }).join('');
    const beats=m.grouping.length>1?m.grouping.join('+'):ts.numerator;
    const clefs=grand?'<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>':
      clef==='bass'?'<clef><sign>F</sign><line>4</line></clef>':'<clef><sign>G</sign><line>2</line></clef>';
    return '<measure number="'+(i+1)+'"'+(m.partial?' implicit="yes"':'')+'>'+
      '<attributes><divisions>24</divisions><key><fifths>'+fifths(m,shift)+'</fifths><mode>'+m.scale+'</mode></key>'+
      '<time><beats>'+beats+'</beats><beat-type>'+ts.denominator+'</beat-type></time>'+
      (i?'':clefs+
        (shift?'<transpose><chromatic>'+(-shift%12)+'</chromatic><octave-change>'+Math.trunc(-shift/12)+'</octave-change></transpose>':''))+'</attributes>'+
      '<sound tempo="'+m.bpm+'"/>'+xml+'</measure>';
  }).join('');
  const xml='<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'+
    '<part-list><score-part id="P1"><part-name>Performance</part-name></score-part></part-list>'+
    '<part id="P1">'+measures+'</part></score-partwise>';
  downloadBlob(new Blob([xml],{type:'application/xml'}),filename);
}

export function exportPDF(song:SongAnalysis, filename='chart.pdf'){
  const pdf=new jsPDF();
  const margin=16;
  const width=pdf.internal.pageSize.getWidth()-2*margin;
  const bottom=pdf.internal.pageSize.getHeight()-margin;
  const barWidth=width/4;
  const rowHeight=17;
  let y=31;

  // Use browser text rendering for titles outside the built-in PDF font.
  const canvas=document.createElement('canvas');
  canvas.width=1520;canvas.height=90;
  const ctx=canvas.getContext('2d')!;
  ctx.font='bold 56px Georgia, serif';
  ctx.fillStyle='#111';ctx.fillText(song.title,0,65,canvas.width);
  pdf.addImage(canvas.toDataURL(),'PNG',margin,margin-3,width,width*canvas.height/canvas.width);

  const rows=chordChartRows(song);
  for(const [i,row] of rows.entries()){
    if(y+rowHeight>bottom){pdf.addPage();y=margin;}
    pdf.setDrawColor('#353535').setLineWidth(.23);
    row.forEach(({bar,repeated,spans,meter},column)=>{
      const x=margin+barWidth*column;
      pdf.line(x,y,x,y+12);
      const detail=[column===0?String(bar.index+1):'',meter].filter(Boolean).join('   ');
      if(detail)pdf.setFont('helvetica','normal').setFontSize(8).setTextColor('#494949').text(detail,x+2,y+3);
      pdf.setTextColor('#111');
      if(repeated){
        pdf.setFont('times','normal').setFontSize(14).text('%',x+barWidth/2,y+9,{align:'center'});
      }else{
        const chords=spans.map(({symbol})=>symbol.replace(/♯/g,'#').replace(/♭/g,'b')).join('   ');
        pdf.setFont('helvetica','bold').setFontSize(14);
        pdf.setFontSize(Math.min(14,14*(barWidth-4)/Math.max(1,pdf.getTextWidth(chords))));
        pdf.text(chords,x+2,y+9);
      }
    });
    const end=margin+barWidth*row.length;
    pdf.line(end,y,end,y+12);
    if(i===rows.length-1)pdf.line(end-1,y,end-1,y+12);
    y+=rowHeight;
  }
  downloadBlob(pdf.output('blob'),filename);
}

async function scoreImage(svg:SVGSVGElement,width:number,height:number){
  const copy=svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('width',String(width));
  copy.setAttribute('height',String(height));
  copy.removeAttribute('style');
  const url=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)],{type:'image/svg+xml'}));
  try{
    const image=new Image();
    image.src=url;
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=width*2;
    canvas.height=height*2;
    const ctx=canvas.getContext('2d')!;
    ctx.fillStyle='white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',.96);
  }finally{
    URL.revokeObjectURL(url);
  }
}

export async function exportLeadPDF(song:SongAnalysis,instrumentId:string,written:boolean,expanded=false,filename='lead-sheet.pdf'){
  const instrument=getInstrument(instrumentId);
  const {bars,marks,order}=leadLayout(song,expanded);
  if(!instrument || !bars.length)throw Error('No lead sheet is available to export.');
  const target=document.createElement('div');
  const systems=engrave(target,bars,leadNotes(song,instrumentId),instrument,written,{lead:true,marks,printWidth:860});
  const pdf=new jsPDF({compress:true});
  const margin=14;
  const contentWidth=pdf.internal.pageSize.getWidth()-margin*2;
  const bottom=pdf.internal.pageSize.getHeight()-margin;
  const header=document.createElement('canvas');
  header.width=1600;
  header.height=104;
  const ctx=header.getContext('2d')!;
  ctx.font='bold 63px Georgia, serif';
  ctx.fillStyle='#171717';
  ctx.fillText(song.title,0,76,header.width);
  pdf.addImage(header.toDataURL(),'PNG',margin,margin,contentWidth,contentWidth*header.height/header.width);
  const orderText=order.map(({label,visits})=>label+(visits.length>1?' x'+visits.length:'')).join('  /  ');
  pdf.setFont('times','normal').setFontSize(10);
  let y=margin+16;
  for(const line of expanded?[]:pdf.splitTextToSize(orderText,contentWidth)){
    if(y>bottom){pdf.addPage();y=margin;}
    pdf.text(line,margin,y);
    y+=4;
  }
  for(const {box,width} of systems){
    const svg=box.querySelector('svg')!;
    const height=svg.viewBox.baseVal.height;
    const displayWidth=Math.min(contentWidth,(bottom-margin)*width/height);
    const displayHeight=height*displayWidth/width;
    if(y+displayHeight>bottom){pdf.addPage();y=margin;}
    pdf.addImage(await scoreImage(svg,width,height),'JPEG',margin,y,displayWidth,displayHeight);
    y+=displayHeight;
  }
  downloadBlob(pdf.output('blob'),filename);
}

export function downloadBlob(blob:Blob,name:string){
  if(androidStudio){
    const reader=new FileReader();
    reader.onload=()=>androidStudio?.saveFile(name,blob.type,String(reader.result).split(',',2)[1]);
    reader.readAsDataURL(blob);
    return;
  }
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
