import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Plus, RotateCcw, Timer, X } from 'lucide-react';
import { getPresetByValue } from '../lib/rhythm';
import './Timeline.css';

export type Change = {at:number; bpm:number; meter:string; key:string; grouping:number[]};
export const detect = (at = 0): Change => ({at, bpm: 0, meter: 'auto', key: 'auto', grouping: []});

const popularMeters = ['4/4', '3/4', '2/4', '6/8', '5/8', '7/8', '13/8'];
const unitNames = ['Whole notes', 'Half notes', 'Quarter notes', 'Eighth notes', 'Sixteenth notes', 'Thirty-second notes'];
const roots = 'C C# D D# E F F# G G# A A# B'.split(' ');
const counts = Array.from({length: 32}, (_, index) => index + 1);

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
  const [count, unit] = row.meter === 'auto' ? [4, 0] : row.meter.split('/').map(Number);
  const presets = groupingOptions(row.meter, count);
  const groupingInvalid = row.grouping.length > 0 && (
    !row.grouping.every(value => Number.isInteger(value) && value > 0)
    || row.grouping.reduce((sum, value) => sum + value, 0) !== count
  );

  useEffect(() => {
    if (focused) heading.current?.focus();
  }, [focused]);

  function setMeter(meter: string) {
    if (meter === row.meter) return;
    setGroupingText('');
    onChange({meter, grouping: []});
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
    <div className="timing-meter">
      <span className="timing-field-label" id={`${id}-meter`}>Time signature</span>
      <div className="timing-chips" role="group" aria-labelledby={`${id}-meter`}>
        <button type="button" aria-pressed={!unit} onClick={() => setMeter('auto')}>Detect</button>
        {popularMeters.map(meter => <button key={meter} type="button" aria-pressed={row.meter === meter}
          onClick={() => setMeter(meter)}>{meter}</button>)}
      </div>
    </div>
    <div className="timing-grid">
      <label>Beat unit
        <select value={unit} onChange={event => {
          const chosenUnit = Number(event.target.value);
          setMeter(chosenUnit ? `${count}/${chosenUnit}` : 'auto');
        }}>
          <option value={0}>Detect</option>
          {unitNames.map((name, index) => <option key={name} value={2 ** index}>{name}</option>)}
        </select>
      </label>
      <label>Beats per bar
        <select disabled={!unit} value={unit ? count : ''} onChange={event => setMeter(`${event.target.value}/${unit}`)}>
          {!unit && <option value="">Detect</option>}
          {counts.map(beats => <option key={beats} value={beats}>{beats}</option>)}
        </select>
      </label>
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
    {!!unit && <div className="timing-grouping">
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
  const auto = changes.length === 1 && changes[0].meter === 'auto' && !changes[0].bpm && changes[0].key === 'auto';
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
