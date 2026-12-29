import type {Measure, Section, SongAnalysis} from '../types';

interface FormEntry {
  offset: number;
  label: string;
}

export function applyLeadForm(song: SongAnalysis, form: string): SongAnalysis {
  if (!form.trim()) return song;

  const bars = song.sections.flatMap(section => section.measures);
  if (/^\s*\d+\s*[-–]/.test(form)) {
    const sections:Section[]=[];
    let at=0;
    function append(end:number, repeatId?:string) {
      if(end<=at)return;
      const measures=bars.slice(at,end).map(m=>({...m,ending:undefined,repeatStart:undefined,repeatEnd:undefined}));
      const first=measures[0], last=measures[measures.length-1];
      sections.push({id:'range-'+at,label:String(at+1),manualForm:true,repeatId,measures,
        startTime:first.startTime,endTime:last.endTime,timeSignature:first.timeSignature,confidence:1});
      at=end;
    }
    for(const range of form.split(/[,;\n]/)){
      const m=range.trim().match(/^(\d+)\s*[-–]\s*(\d+)\s*[x×]\s*(\d+)$/i);
      if(!m)throw Error('Enter a range and total passes, for example 1–8 ×2.');
      const start=Number(m[1])-1,size=Number(m[2])-start,times=Number(m[3]);
      if(start<at||size<1||times<2||start+size*times>bars.length)
        throw Error('Passes must fit the recording in order without overlapping.');
      append(start);
      for(let i=0;i<times;i++)append(at+size,'manual-'+start);
    }
    append(bars.length);
    return {...song,sections};
  }
  const offsetsByNumber = new Map(bars.map((bar, offset) => [bar.index + 1, offset]));
  const usedOffsets = new Set<number>();
  const entries: FormEntry[] = form.trim().split(/[,;\n]+/).filter(entry => entry.trim()).map(entry => {
    const match = entry.trim().match(/^(\d+)\s+(\S.*)$/);
    if (!match) throw new Error('Enter a range and total passes, for example 1–8 ×2.');
    const number = Number(match[1]);
    const offset = offsetsByNumber.get(number);
    if (offset === undefined) throw new Error('Bar ' + number + ' is outside this lead sheet.');
    if (usedOffsets.has(offset)) throw new Error('Bar ' + number + ' has more than one form marker.');
    usedOffsets.add(offset);
    return {offset, label: match[2].trim()};
  }).sort((a, b) => a.offset - b.offset);
  if (!entries.length) throw new Error('Enter at least one bar number and label.');

  // Bars before the first form marker retain their original section names.
  let offset = 0;
  const firstOffset = entries[0].offset;
  const automatic: FormEntry[] = [];
  for (const section of song.sections) {
    if (offset >= firstOffset) break;
    if (section.measures.length) automatic.push({offset, label: section.label});
    offset += section.measures.length;
  }
  const markers = [...automatic, ...entries];
  const starts = markers.filter(entry => entry.label !== '1.' && entry.label !== '2.');
  if (!starts.length || starts[0].offset !== 0) starts.unshift({offset: 0, label: song.sections[0]?.label || 'A'});
  const sections: Section[] = starts.map(({offset: start, label}, index) => {
    const stop = starts[index + 1]?.offset ?? bars.length;
    const endings = entries.filter(entry => entry.offset >= start && entry.offset < stop &&
      (entry.label === '1.' || entry.label === '2.'));
    if (endings.length && (endings.length !== 2 || endings[0].label !== '1.' || endings[1].label !== '2.')) {
      throw new Error('Enter a first ending (1.) followed by a second ending (2.) in the same section.');
    }
    const measures = bars.slice(start, stop).map<Measure>(bar => ({
      ...bar, ending: undefined, repeatStart: undefined, repeatEnd: undefined,
    }));
    if (endings.length) {
      const first = endings[0].offset - start;
      const second = endings[1].offset - start;
      measures[0].repeatStart = true;
      measures[second - 1].repeatEnd = true;
      for (let i = first; i < measures.length; i++) {
        const isFirstEnding = i < second;
        measures[i].ending = {
          number: isFirstEnding ? 1 : 2,
          start: i === first || i === second,
          end: i === second - 1 || i === measures.length - 1,
        };
        if (i === measures.length - 1) measures[i].repeatEnd = false;
      }
    }
    return {
      id: 'lead-form-' + measures[0].id,
      label,
      startTime: measures[0].startTime,
      endTime: measures[measures.length - 1].endTime,
      timeSignature: measures[0].timeSignature,
      measures,
      confidence: 1,
      manualForm: true,
    };
  });
  return {...song, sections};
}
