"""Independent 88-key DSP front end. Input is mono float PCM at 22050 Hz."""
from pathlib import Path
import numpy as np
from scipy.signal import resample_poly, find_peaks
from scipy.ndimage import median_filter, maximum_filter1d
from notes import note_event, refine_releases

RATE, HOP = 22050, 256
DT = HOP / RATE
CALIBRATION = Path(__file__).with_name("piano_spectra.npz")


def cqt(audio):
    """Complex constant-Q filters, three bins per semitone at two resolutions."""
    count = (len(audio)+HOP-1)//HOP
    out = np.empty((count, 2, 96*3), np.complex64)
    signal = np.asarray(audio, dtype=np.float32)
    for octave in range(7, -1, -1):
        factor = 2**(7-octave)
        if factor > 1:
            signal = resample_poly(signal, 1, 2)
        # With octave decimation, the filter kernels have identical digital frequencies.
        freq = 3520 * 2**((np.arange(36)-1)/36) / RATE
        for scale, quality in enumerate((25, 62)):
            radius = np.ceil(quality/(2*freq)).astype(int)
            half = int(radius.max())
            sample = np.arange(-half, half+1)
            window = 1+np.cos(np.pi*np.clip(sample[None,:]/radius[:,None],-1,1))
            kernel = (window/window.sum(axis=1,keepdims=True) *
                      np.exp(-2j*np.pi*freq[:,None]*sample)).astype(np.complex64)
            padded = np.pad(signal,(half,half+HOP//factor))
            frames = np.lib.stride_tricks.sliding_window_view(padded,2*half+1)[::HOP//factor]
            batch = np.ascontiguousarray(frames[:count],dtype=np.complex64)
            out[:,scale,36*octave:36*(octave+1)] = batch @ kernel.T
    return out


def features(audio):
    z = cqt(audio)
    f = 27.5 * 2**(np.arange(88)/12)
    centers = z[:,1,1:264:3]
    delta = centers[1:] * centers[:-1].conj() * np.exp(-2j*np.pi*f*DT)
    # Residual phase derivative in Hz, modulo the frame sampling frequency.
    residual = np.zeros(centers.shape,np.float32)
    residual[1:] = np.angle(delta)/(2*np.pi*DT)
    return np.abs(z), residual


def calibrate(raw, destination=CALIBRATION):
    isolated = np.fromfile(raw,dtype=np.float32).reshape(88,120*128)
    spectra = []
    for key in isolated:
        mag = np.abs(cqt(key))
        spectra.append(np.median(mag[6:23],axis=0))
    np.savez_compressed(destination, spectra=np.asarray(spectra))


def activations(mag, templates):
    # Sparse non-negative spectral fitting. Competing keys explain shared partials.
    basis = templates.reshape(88,-1)
    basis = basis / np.maximum(np.linalg.norm(basis,axis=1,keepdims=True),1e-8)
    gram = basis @ basis.T
    evidence = mag.reshape(len(mag),-1) @ basis.T
    penalty = .022*evidence.max(axis=1,keepdims=True)
    weights = evidence.copy()
    for _ in range(14):
        weights *= evidence / (weights @ gram + penalty + 1e-8)
    return weights


def decode(weights, residual, seconds):
    levels = median_filter(weights,size=(3,1))
    peak = levels.max(axis=1)
    floor = np.maximum(maximum_filter1d(peak,65)*.055,peak.max()*.013)
    notes = []
    for key, curve in enumerate(levels.T):
        threshold = np.maximum(floor,peak*.12)
        edges = np.diff((curve>threshold).astype(int),prepend=0,append=0)
        rise = curve - np.r_[np.zeros(3),curve[:-3]][:len(curve)]
        attacks = find_peaks(rise,height=threshold*1.4,distance=6)[0]
        for a,b in zip(np.flatnonzero(edges==1),np.flatnonzero(edges==-1)):
            cuts = [a,*[i-1 for i in attacks if a+6<i<b-3 and rise[i]>.40*curve[i]],b]
            for left,right in zip(cuts,cuts[1:]):
                if right-left<4:
                    continue
                top = left+int(curve[left:right].argmax())
                strength = curve[top]/max(threshold[top],1e-8)
                stable = np.median(abs(residual[left:right,key])) < max(2,27.5*2**(key/12)*.018)
                if strength < (2.7 if stable else 3.5):
                    continue
                # Locate the hammer attack and damped release inside the filter tails.
                local = curve[left:min(right,left+7)]
                start = left+int(np.argmax(local>=.45*local.max()))
                tail = np.flatnonzero(curve[left:right]>=.12*curve[top])
                end = left+int(tail[-1])+1
                if end-start<3:
                    continue
                n = note_event(key+21,start*DT,min(seconds,end*DT),min(.99,float(strength)/6))
                n["velocity"] = float(np.sqrt(curve[top]/peak.max()))
                notes.append(n)
    return notes


def detect(audio, progress):
    with np.load(CALIBRATION,allow_pickle=False) as data:
        templates = data["spectra"]
    weights, phases = [], []
    chunk, pad = HOP*1024,HOP*112
    for pos in range(0,len(audio),chunk):
        progress(20+int(47*pos/len(audio)), "Analyzing piano harmonics")
        start = max(0,pos-pad)
        mag, residual = features(audio[start:pos+chunk+pad])
        skip = (pos-start)//HOP
        weights.append(activations(mag[skip:skip+1024],templates))
        phases.append(residual[skip:skip+1024].copy())
    levels = np.concatenate(weights)
    notes = decode(levels,np.concatenate(phases),len(audio)/RATE)
    refine_releases(audio,levels,notes)
    notes.sort(key=lambda n:(n["startTime"],n["pitch"]))
    for i,n in enumerate(notes):
        n["id"] = f"native-{i}"
    return notes


if __name__ == "__main__":
    import sys
    calibrate(sys.argv[1])
