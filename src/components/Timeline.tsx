import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Plus, RotateCcw, Timer, X } from 'lucide-react';
import { normalizeMeter } from '../lib/meter';
import { getPresetByValue } from '../lib/rhythm';
import './Timeline.css';

export type Change = {at:number; bpm:number; meter:string; key:string; grouping:number[]};
export const detect = (at = 0): Change => ({at, bpm: 0, meter: 'auto', key: 'auto', grouping: []});

const roots = 'C C# D D# E F F# G G# A A# B'.split(' ');

function groupingOptions(meter: string, count: number) {
  return (getPresetByValue(meter)?.groupings ?? []).map(grouping => {
    // Some library groupings are in eighth notes. Store them in the selected meter's beat unit.
    const total = grouping.reduce((sum, value) => sum + value, 0);
    return grouping.map(value => value * count / total);
  }).filter(grouping => grouping.every(Number.isInteger));
}

function TimingRow({row, duration, first, focused, onChange, onRemove}: {
  row: Change; duration: number; first: boolean; focused: boolean;
  onChange: (patch: Partial<Change>) => void; onRemove: () => void;
}) {
  const [groupingText, setGroupingText] = useState(row.grouping.join('+'));
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const meter = normalizeMeter(row.meter);
  const manualMeter = meter && meter !== 'auto' ? meter : undefined;
  const count = Number(manualMeter?.split('/')[0]);
  const presets = manualMeter ? groupingOptions(manualMeter, count) : [];
  const groupingInvalid = row.grouping.length > 0 && (
    !row.grouping.every(value => Number.isInteger(value) && value > 0)
    || row.grouping.reduce((sum, value) => sum + value, 0) !== count
  );

  useEffect(() => {
    if (focused) heading.current?.focus();
  }, [focused]);

  function setMeter(text: string) {
    if (normalizeMeter(text) === meter && meter !== undefined) {
      onChange({meter: text});
      return;
    }
    setGroupingText('');
    onChange({meter: text, grouping: []});
  }

  function setGrouping(grouping: number[]) {
    setGroupingText(grouping.join('+'));
    onChange({grouping});
  }

  return <section className="timing-row" aria-labelledby={`${id}-heading`}>
    <div className="timing-row-heading">
      <h3 id={`${id}-heading`} tabIndex={-1} ref={heading}>{first ? 'From the start' : 'Change by time'}</h3>
      {!first && <button type="button" className="timing-icon-button" onClick={onRemove} aria-label="Remove change"><X size={17}/></button>}
    </div>
    {!first && <label className="timing-start">Start time (seconds)
      <input type="number" step=".01" min=".01" max={duration} value={row.at}
        onChange={event => onChange({at: Number(event.target.value)})}/>
    </label>}
    <div className="timing-grid">
      <div>
        <label htmlFor={`${id}-meter`}>Time signature</label>
        <input id={`${id}-meter`} className="timing-meter" type="text" placeholder="DETECT"
          value={row.meter === 'auto' ? '' : row.meter} autoComplete="off" spellCheck={false}
          aria-invalid={!meter} aria-describedby={!meter ? `${id}-meter-error` : undefined}
          data-valid={Boolean(manualMeter)} onChange={event => setMeter(event.target.value)}/>
        {!meter && <p className="timing-error" id={`${id}-meter-error`}>
          Enter a time signature such as 5/8 or 13/8. Use 1–64 beats and a beat unit of 1, 2, 4, 8, 16, or 32.
        </p>}
      </div>
      <label>Tempo (♩ BPM)
        <input type="number" inputMode="decimal" placeholder="Detect" step=".1" min="20" max="400"
          value={row.bpm || ''} onChange={event => onChange({bpm: Number(event.target.value)})}/>
      </label>
      <div>
        <label htmlFor={`${id}-key`}>Key</label>
        <select id={`${id}-key`} value={row.key} onChange={event => onChange({key: event.target.value})}>
          <option value="auto">Detect</option>
          {['major', 'minor'].map(scale => <optgroup key={scale} label={scale === 'major' ? 'Major' : 'Minor'}>
            {roots.map(root => <option key={root}>{`${root} ${scale}`}</option>)}
          </optgroup>)}
        </select>
      </div>
    </div>
    {manualMeter && <div className="timing-grouping">
      <span className="timing-field-label" id={`${id}-grouping`}>Beat grouping</span>
      <div className="timing-chips" role="group" aria-labelledby={`${id}-grouping`}>
        <button type="button" aria-pressed={!row.grouping.length} onClick={() => setGrouping([])}>Detect</button>
        {presets.map(grouping => {
          const pattern = grouping.join('+');
          return <button key={pattern} type="button" aria-pressed={row.grouping.join('+') === pattern}
            onClick={() => setGrouping(grouping)}>{pattern}</button>;
        })}
      </div>
      <label className="timing-custom">Custom grouping
        <input placeholder={presets[0]?.join('+') ?? `${count}`} value={groupingText} aria-invalid={groupingInvalid}
          aria-describedby={groupingInvalid ? `${id}-grouping-error` : undefined}
          onChange={event => {
            const text = event.target.value;
            setGroupingText(text);
            onChange({grouping: text.trim() ? text.split('+').map(part => part.trim() ? Number(part) : NaN) : []});
          }}/>
      </label>
      {groupingInvalid && <p className="timing-error" id={`${id}-grouping-error`}>Use positive whole numbers that add up to {count}.</p>}
    </div>}
  </section>;
}

export function Timeline({changes, setChanges, duration, editingAt}: {
  changes: Change[]; setChanges: (changes: Change[]) => void; duration: number; editingAt?: number;
}) {
  const auto = changes.length === 1 && normalizeMeter(changes[0].meter) === 'auto' && !changes[0].bpm && changes[0].key === 'auto';
  const [open, setOpen] = useState(editingAt !== undefined || !auto);
  const [focusAt, setFocusAt] = useState(editingAt);
  const panel = useId();
  const last = Math.max(...changes.map(change => change.at));
  const availableTime = duration - last;

  useEffect(() => {
    if (editingAt !== undefined) {
      setOpen(true);
      setFocusAt(editingAt);
    }
  }, [editingAt]);

  function addChange() {
    const at = Math.round((last + Math.min(availableTime, 30) / 2) * 100) / 100;
    setChanges([...changes, detect(at)]);
    setFocusAt(at);
  }

  return <section className="timing-setup" aria-labelledby={`${panel}-title`}>
    <div className="timing-header">
      <Timer className="timing-symbol" size={20} aria-hidden="true"/>
      <div className="timing-intro">
        <h2 id={`${panel}-title`}>Timing &amp; key</h2>
        <p>{auto ? 'Automatically detect tempo, time signature, key, and changes throughout the recording.' : 'Your settings apply from each start time.'}</p>
      </div>
      <button type="button" className="timing-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        Manual settings <ChevronDown size={16} aria-hidden="true"/>
      </button>
    </div>
    <div id={panel}>{open && <div className="timing-manual">
      {changes.map((row, index) => <TimingRow key={`${changes.length}-${index}`} row={row} duration={duration}
        first={index === 0} focused={focusAt !== undefined && Math.abs(row.at - focusAt) < .005}
        onChange={patch => setChanges(changes.map((change, current) => current === index ? {...change, ...patch} : change))}
        onRemove={() => setChanges(changes.filter((_, current) => current !== index))}/>
      )}
      <div className="timing-actions">
        <button type="button" disabled={changes.length >= 100 || availableTime < .03} onClick={addChange}><Plus size={16}/> Add a change by time</button>
        <button type="button" disabled={auto} onClick={() => {setChanges([detect()]); setFocusAt(undefined); setOpen(false)}}>
          <RotateCcw size={15}/> Detect everything
        </button>
      </div>
    </div>}</div>
  </section>;
}
