import type {Note} from '../types';

export const mixSampleRate = 22_050;
const hop = 441;
const clip = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const frequency = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

export class Spectrum {
  readonly re: Float64Array;
  readonly im: Float64Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly reverse: Uint16Array;

  constructor(readonly size: number) {
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.cos = Float64Array.from({length: size / 2}, (_, i) => Math.cos(2 * Math.PI * i / size));
    this.sin = Float64Array.from({length: size / 2}, (_, i) => Math.sin(2 * Math.PI * i / size));
    this.reverse = new Uint16Array(size);
    for (let i = 1; i < size; i++) {
      this.reverse[i] = (this.reverse[i >>> 1] >>> 1) | ((i & 1) * size / 2);
    }
  }

  transform(inverse = false) {
    const {re, im, size, reverse, cos, sin} = this;
    for (let i = 0; i < size; i++) {
      const j = reverse[i];
      if (j <= i) continue;
      const real = re[i], imaginary = im[i];
      re[i] = re[j]; re[j] = real;
      im[i] = im[j]; im[j] = imaginary;
    }
    for (let length = 2; length <= size; length *= 2) {
      const half = length / 2;
      const stride = size / length;
      for (let i = 0; i < size; i += length) {
        for (let j = 0; j < half; j++) {
          const a = i + j, b = a + half;
          const c = cos[j * stride], s = (inverse ? 1 : -1) * sin[j * stride];
          const real = re[b] * c - im[b] * s;
          const imaginary = re[b] * s + im[b] * c;
          re[b] = re[a] - real; im[b] = im[a] - imaginary;
          re[a] += real; im[a] += imaginary;
        }
      }
    }
  }
}

// NumPy/SciPy's median filters reflect across the edge sample.
function reflect(index: number, length: number): number {
  const position = ((index % (2 * length)) + 2 * length) % (2 * length);
  return position < length ? position : 2 * length - 1 - position;
}

function median(samples: Float64Array) {
  const mid = samples.length >>> 1;
  let left = 0, right = samples.length - 1;
  while (left < right) {
    const pivot = samples[(left + right) >>> 1];
    let i = left, j = right;
    while (i <= j) {
      while (samples[i] < pivot) i++;
      while (samples[j] > pivot) j--;
      if (i <= j) {
        const value = samples[i];
        samples[i++] = samples[j];
        samples[j--] = value;
      }
    }
    if (mid <= j) right = j;
    else if (mid >= i) left = i;
    else break;
  }
  return samples[mid];
}

export function harmonicAudio(audio: Float32Array, onProgress: (fraction: number) => void) {
  const size = 2048, stride = 512, overlap = 8192, chunk = stride * 512;
  const bins = size / 2 + 1;
  const fft = new Spectrum(size);
  const hann = Float64Array.from({length: size}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / size));
  const acrossFrequency = new Float64Array(15);
  const acrossTime = new Float64Array(9);
  const frequencyOffsets = Int16Array.from({length: bins * acrossFrequency.length},
    (_, i) => reflect(Math.floor(i / acrossFrequency.length) + i % acrossFrequency.length - 7, bins));
  const result = new Float32Array(audio.length);

  for (let start = 0; start < audio.length; start += chunk) {
    const left = Math.max(0, start - overlap);
    const right = Math.min(audio.length, start + chunk + overlap);
    const length = Math.min(chunk, audio.length - start);
    const count = Math.ceil((right - left) / stride) + 1;
    const magnitude = new Float32Array(count * bins);
    const real = new Float32Array(magnitude.length);
    const imaginary = new Float32Array(magnitude.length);
    const weights = new Float32Array(length);
    for (let frame = 0; frame < count; frame++) {
      const origin = left + frame * stride - size / 2;
      for (let i = 0; i < size; i++) {
        const index = origin + i;
        fft.re[i] = index >= left && index < right ? audio[index] * hann[i] : 0;
        fft.im[i] = 0;
      }
      fft.transform();
      for (let i = 0; i < bins; i++) {
        const index = frame * bins + i;
        real[index] = fft.re[i];
        imaginary[index] = fft.im[i];
        magnitude[index] = Math.sqrt(fft.re[i] ** 2 + fft.im[i] ** 2);
      }
    }
    for (let frame = 0; frame < count; frame++) {
      const origin = left + frame * stride - size / 2 - start;
      if (origin >= length || origin + size <= 0) continue;
      const row = frame * bins;
      const timeRows = Int32Array.from({length: acrossTime.length},
        (_, i) => reflect(frame + i - 4, count) * bins);
      for (let i = 0; i < bins; i++) {
        for (let k = 0; k < acrossTime.length; k++) acrossTime[k] = magnitude[timeRows[k] + i];
        for (let k = 0; k < acrossFrequency.length; k++) {
          acrossFrequency[k] = magnitude[row + frequencyOffsets[i * acrossFrequency.length + k]];
        }
        const sustained = median(acrossTime) ** 2;
        const transient = median(acrossFrequency) ** 2;
        // SciPy scales the forward transform by the window sum (1024).
        const mask = sustained / (sustained + transient + 1e-10 * (size / 2) ** 2);
        fft.re[i] = real[row + i] * mask;
        fft.im[i] = imaginary[row + i] * mask;
        if (i > 0 && i < size / 2) {
          fft.re[size - i] = fft.re[i];
          fft.im[size - i] = -fft.im[i];
        }
      }
      fft.transform(true);
      for (let i = Math.max(0, -origin); i < Math.min(size, length - origin); i++) {
        result[start + origin + i] += fft.re[i] * hann[i] / size;
        weights[origin + i] += hann[i] ** 2;
      }
    }
    for (let i = 0; i < length; i++) result[start + i] /= weights[i] || 1;
    onProgress((start + length) / audio.length);
  }
  return result;
}

function salience(audio: Float32Array, low: number, high: number, bass: boolean) {
  const width = bass ? 4096 : 2048;
  const size = width * 2;
  const fft = new Spectrum(size);
  const window = Float32Array.from({length: width}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (width - 1)));
  const keys = high - low + 1;
  const frames = Math.floor(audio.length / hop) + 1;
  const harmonics = Array.from({length: keys}, (_, i) => {
    const hz = frequency(low + i);
    return Array.from({length: 6}, (_, j) => Math.round(hz * (j + 1) * size / mixSampleRate));
  });
  const noise = new Float64Array(harmonics[keys - 1][0] - harmonics[0][0]);
  const magnitude = new Float64Array(size / 2 + 1);
  const expanded = new Float64Array(magnitude.length);
  const peaks = new Float64Array(magnitude.length);
  const energy = new Float32Array(frames * keys);

  for (let frame = 0; frame < frames; frame++) {
    const origin = frame * hop - width / 2;
    fft.re.fill(0);
    fft.im.fill(0);
    for (let i = Math.max(0, -origin); i < Math.min(width, audio.length - origin); i++) {
      fft.re[i] = audio[origin + i] * window[i];
    }
    fft.transform();
    for (let i = 0; i < magnitude.length; i++) {
      magnitude[i] = Math.sqrt(fft.re[i] ** 2 + fft.im[i] ** 2);
    }
    for (let i = 0; i < magnitude.length; i++) {
      const value = magnitude[i];
      peaks[i] = value >= (magnitude[i - 1] ?? value) && value >= (magnitude[i + 1] ?? value) ? value : 0;
    }
    for (let i = 0; i < peaks.length; i++) expanded[i] = Math.max(peaks[i - 1] ?? 0, peaks[i], peaks[i + 1] ?? 0);
    noise.set(magnitude.subarray(harmonics[0][0], harmonics[keys - 1][0]));
    // Average the two central bins for an even number of frequencies.
    let noiseFloor = median(noise);
    if (!(noise.length % 2)) {
      let lower = 0;
      for (let i = 0; i < noise.length / 2; i++) lower = Math.max(lower, noise[i]);
      noiseFloor = (noiseFloor + lower) / 2;
    }
    for (let key = 0; key < keys; key++) {
      const bins = harmonics[key];
      const root = Math.min(expanded[bins[0]], magnitude[bins[0]] * 1.4);
      let upperPower = 0;
      for (let i = 1; i < bins.length; i++) upperPower += Math.min(expanded[bins[i]], magnitude[bins[i]] * 1.4) ** 2;
      const upper = Math.sqrt(upperPower);
      let score = Math.sqrt(root * (root + .85 * upper));
      if (bass) {
        score *= clip(upper / (root + .0001), .2, 1);
      } else {
        const bin = bins[0];
        // Python rounds half to even after halving the FFT bin index.
        const parent = expanded[(bin >>> 1) + Number(bin % 4 === 3)];
        score *= clip((root + upper) / (parent + .0001), .24, 1);
        score *= clip(frequency(low + key) / 350, .5, 1.4);
        score *= clip((upper + .005) / (root + .005), .6, 1.3);
      }
      energy[frame * keys + key] = Math.max(0, score - noiseFloor * 1.6);
    }
  }
  for (let key = 0; key < keys; key++) {
    let previous = energy[key];
    for (let frame = 1; frame < frames - 1; frame++) {
      const index = frame * keys + key;
      const current = energy[index], next = energy[index + keys];
      energy[index] = Math.max(Math.min(previous, current), Math.min(next, Math.max(previous, current)));
      previous = current;
    }
  }
  return energy;
}

function findPeaks(values: Float32Array, prominence: number) {
  const candidates: number[] = [];
  for (let i = 1; i + 1 < values.length; i++) {
    if (values[i] <= values[i - 1]) continue;
    let end = i;
    while (end + 1 < values.length && values[end] === values[end + 1]) end++;
    if (end + 1 < values.length && values[end] > values[end + 1]) candidates.push((i + end) >>> 1);
    i = end;
  }
  const spaced: number[] = [];
  for (const index of candidates.sort((a, b) => values[b] - values[a] || b - a)) {
    if (spaced.every(other => Math.abs(other - index) >= 5)) spaced.push(index);
  }
  return spaced.filter(index => {
    let left = values[index], right = left;
    for (let i = index - 1; i >= 0 && values[i] <= values[index]; i--) left = Math.min(left, values[i]);
    for (let i = index + 1; i < values.length && values[i] <= values[index]; i++) right = Math.min(right, values[i]);
    return values[index] - Math.max(left, right) >= prominence;
  }).sort((a, b) => a - b);
}

function follow(energy: Float32Array, low: number, high: number, duration: number, bass: boolean): Note[] {
  const keys = high - low + 1;
  const states = keys + 1;
  const frames = energy.length / keys;
  const top = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    for (let key = 0; key < keys; key++) top[frame] = Math.max(top[frame], energy[frame * keys + key]);
  }
  const levels = top.slice().sort();
  const position = (frames - 1) * .95;
  const lower = Math.floor(position);
  const scale = Math.max(1e-5, levels[lower] + (levels[Math.ceil(position)] - levels[lower]) * (position - lower));
  const normalizers = Float64Array.from(top, (value, i) => {
    let local = 0;
    for (let j = Math.max(0, i - 25); j < Math.min(frames, i + 26); j++) local = Math.max(local, top[j]);
    return Math.max(.06 * scale, .32 * local + .68 * value);
  });
  const costs = Float64Array.from({length: states * states}, (_, i) => {
    const a = Math.floor(i / states), b = i % states;
    if (a === b) return 0;
    return a === keys || b === keys ? .65 : .83 + Math.min(1.15, Math.abs(a - b) * .065);
  });
  const back = new Uint8Array(frames * states);
  let best = new Float64Array(states), next = new Float64Array(states);
  for (let frame = 0; frame < frames; frame++) {
    for (let state = 0; state < states; state++) {
      let prior = 0;
      let value = best[0] - costs[state * states];
      for (let from = 1; from < states; from++) {
        const candidate = best[from] - costs[state * states + from];
        if (candidate > value) {
          value = candidate;
          prior = from;
        }
      }
      back[frame * states + state] = prior;
      next[state] = value + (state === keys ? (bass ? .34 : .29) : energy[frame * keys + state] / normalizers[frame]);
    }
    const previous = best;
    best = next;
    next = previous;
  }
  let state = best.indexOf(Math.max(...best));
  const path = new Uint8Array(frames);
  for (let frame = frames - 1; frame >= 0; frame--) {
    path[frame] = state;
    state = back[frame * states + state];
  }

  const notes: Note[] = [];
  const pitchNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  for (let start = 0; start < frames;) {
    const key = path[start];
    let end = start + 1;
    while (end < frames && path[end] === key) end++;
    if (key < keys && end - start >= (bass ? 5 : 3)) {
      const strength = Float32Array.from({length: end - start}, (_, i) => energy[(start + i) * keys + key]);
      const loudest = strength.reduce((level, value) => Math.max(level, value), 0);
      const cuts = [0];
      for (const peak of findPeaks(strength, Math.max(.015 * scale, .18 * loudest))) {
        if (peak - cuts[cuts.length - 1] < 6) continue;
        let valley = peak - 4;
        for (let i = valley + 1; i < peak; i++) if (strength[i] < strength[valley]) valley = i;
        if (strength[valley] < strength[peak] * .4 && valley - cuts[cuts.length - 1] >= 4) cuts.push(valley + 1);
      }
      cuts.push(end - start);
      for (let cut = 0; cut + 1 < cuts.length; cut++) {
        const left = cuts[cut], right = cuts[cut + 1];
        if (right - left < 3) continue;
        let level = 0, total = 0;
        for (let i = left; i < right; i++) {
          level = Math.max(level, strength[i]);
          total += strength[i] / normalizers[start + i];
        }
        const confidence = clip(total / (right - left), 0, 1);
        if (level < .018 * scale || confidence < .33) continue;
        const pitch = key + low;
        const startTime = (start + left) * hop / mixSampleRate;
        const endTime = Math.min((start + right) * hop / mixSampleRate, duration);
        const velocity = Math.min(1, Math.sqrt(level / scale));
        notes.push({
          id: (bass ? 'bass-' : 'lead-') + notes.length,
          part: bass ? 'accompaniment' : 'melody',
          pitch, name: pitchNames[pitch % 12] + (Math.floor(pitch / 12) - 1),
          frequency: Number(frequency(pitch).toFixed(4)),
          startTime, endTime, duration: endTime - startTime, confidence,
          velocity: bass ? .32 + .24 * velocity : .43 + .37 * velocity,
        });
      }
    }
    start = end;
  }
  for(let i=1;i<notes.length;i++){
    const first=notes[i-1],second=notes[i];
    const gap=second.startTime-first.endTime;
    if(gap<=0 || gap>(bass?.14:.18) || Math.abs(first.pitch-second.pitch)>7)continue;
    const a=Math.round(first.endTime*mixSampleRate/hop),b=Math.round(second.startTime*mixSampleRate/hop);
    let support=0;
    for(let j=a;j<b;j++)support+=energy[j*(high-low+1)+first.pitch-low]/normalizers[j];
    if(b>a && support>.12*(b-a)){
      first.endTime=second.startTime;
      first.duration=first.endTime-first.startTime;
    }
  }
  return notes;
}

export function arrangeMix(audio: Float32Array) {
  const duration = audio.length / mixSampleRate;
  // Combine competing low octaves before following the accompaniment.
  const low=salience(audio,28,50,true);
  const bass=new Float32Array(low.length/23*15);
  for(let i=0;i<low.length/23;i++){
    for(let j=0;j<15;j++){
      const high=low[i*23+8+j];
      const sub=j>=4 && j<12?low[i*23+j-4]:0;
      bass[i*15+j]=Math.max(high,sub)+.65*Math.min(high,sub);
    }
  }
  return [
    ...follow(salience(audio, 53, 88, false), 53, 88, duration, false),
    ...follow(bass, 36, 50, duration, true),
  ].sort((a, b) => a.startTime - b.startTime);
}
