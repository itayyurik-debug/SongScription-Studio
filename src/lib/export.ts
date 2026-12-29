import type {SongAnalysis} from '../types';
import {barRange,chart,foldedMeasures,fmt,leadLayout,leadNotes,symbols,timing} from './chart';
import {engrave} from './engrave';
import {notation,fifths,matchScoreTies} from './notation';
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

export function exportMusicXML(song:SongAnalysis, filename='score.musicxml',shift=0){
  const bars=song.sections.flatMap(s=>s.measures);
  const parts=bars.map(bar=>notation(bar,song.notes));
  parts.forEach((part,i)=>matchScoreTies(part,
    i>0 && Math.abs(bars[i-1].endTime-bars[i].startTime)<.001?parts[i-1]:undefined,
    i+1<bars.length && Math.abs(bars[i].endTime-bars[i+1].startTime)<.001?parts[i+1]:undefined));
  const measures=bars.map((m,i)=>{
    const ts=m.timeSignature;
    const xml=parts[i].map(({ticks,tones,triplet,writtenTicks,dotted,measureRest})=>{
      const type=({32:'whole',16:'half',8:'quarter',4:'eighth',2:'16th',1:'32nd'} as Record<number,string>)[writtenTicks];
      const rhythm='<duration>'+Math.round(ticks*3)+'</duration>';
      const time=triplet<0?'':'<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
      const written='<type>'+type+'</type>'+(dotted?'<dot/>':'')+time;
      if(measureRest)return '<note><rest measure="yes"/>'+rhythm+'</note>';
      if(!tones.length)return '<note><rest/>'+rhythm+written+'</note>';
      return tones.map(({pitch,before,after},j)=>{
        const name=midiToNoteName(pitch+shift);
        const ties=(tag:string)=>(before?'<'+tag+' type="stop"/>':'')+(after?'<'+tag+' type="start"/>':'');
        const mark=j===0 && (triplet===0||triplet===2)?'<tuplet type="'+(triplet===0?'start':'stop')+'"/>':'';
        return '<note>'+(j?'<chord/>':'')+'<pitch><step>'+name[0]+'</step><alter>'+(name.includes('#')?1:0)+
          '</alter><octave>'+name.match(/-?\d+$/)?.[0]+'</octave></pitch>'+rhythm+ties('tie')+written+
          (before||after||mark?'<notations>'+ties('tied')+mark+'</notations>':'')+'</note>';
      }).join('');
    }).join('');
    const beats=m.grouping.length>1?m.grouping.join('+'):ts.numerator;
    return '<measure number="'+(i+1)+'"'+(m.partial?' implicit="yes"':'')+'>'+
      '<attributes><divisions>24</divisions><key><fifths>'+fifths(m,shift)+'</fifths><mode>'+m.scale+'</mode></key>'+
      '<time><beats>'+beats+'</beats><beat-type>'+ts.denominator+'</beat-type></time>'+
      (i?'':'<clef><sign>G</sign><line>2</line></clef>'+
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
  let y=20;
  function check(height:number){
    if(y+height>278){pdf.addPage();y=20}
  }
  function textLine(text:string,size:number,color:string){
    pdf.setFontSize(size).setTextColor(color);
    for(const line of pdf.splitTextToSize(text,175)){
      check(8);pdf.text(line,17,y);y+=7;
    }
  }
  // Use browser text rendering for names outside the built-in PDF font.
  const canvas=document.createElement('canvas');
  canvas.width=1520;canvas.height=90;
  const ctx=canvas.getContext('2d')!;
  ctx.font='bold 56px Segoe UI, sans-serif';
  ctx.fillStyle='#152132';ctx.fillText(song.title,0,65,1500);
  pdf.addImage(canvas.toDataURL(),'PNG',17,10,174,10.3);
  y=29;
  textLine('Song order    '+orderText(song),12,'#11675a');
  for(const visits of chart(song).groups){
    const first=visits[0];
    check(37);y+=4;
    textLine(barRange(first)+(visits.length>1?'  x'+visits.length:'')+'     '+visits.map(s=>fmt(s.startTime)).join('   '),14,'#11675a');
    let previous='',col=0;
    for(const m of foldedMeasures(visits)){
      if(timing(m)!==previous){
        if(col)y+=18;
        col=0;previous=timing(m);check(26);textLine(previous,10,'#405066');
      }
      check(16);
      const x=17+44*col;
      const chord=symbols(m);
      const size=Math.min(14, Math.max(7,14*38/Math.max(1,pdf.setFontSize(14).getTextWidth(chord))));
      pdf.setDrawColor('#bccbd5').line(x,y-3,x,y+10);
      const barLabel=String(m.index+1)+(m.ending?'  Ending '+m.ending.number:'');
      pdf.setFontSize(8).setTextColor('#687681').text(barLabel,x+2,y);
      pdf.setFontSize(size).setTextColor('#162336').text(chord,x+2,y+6,{maxWidth:40});
      col=(col+1)%4;
      if(!col)y+=18;
    }
    if(col)y+=18;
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
  for(const line of pdf.splitTextToSize(orderText,contentWidth)){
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
