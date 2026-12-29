"""Opt-in Klangio Piano submission and unquantized MIDI decoding."""
from collections import defaultdict, deque
from io import BytesIO
from os import environ
from re import fullmatch
from time import monotonic, sleep

import mido

from notes import note_event


API_URL = "https://api.klang.io"
POLL_SECONDS = 3
WAIT_SECONDS = 600
MODELS = {"exact": "piano", "arrangement": "piano_arrangement"}


def midi_notes(data, duration):
    notes = []
    active = defaultdict(deque)
    elapsed = 0.
    try:
        midi = mido.MidiFile(file=BytesIO(data))
        if midi.type == 2 or midi.ticks_per_beat <= 0:
            raise ValueError("MIDI does not use a shared musical clock")
        # Iteration merges the tracks and converts ticks with the running tempo.
        for message in midi:
            elapsed += message.time
            if elapsed > duration:
                break
            if message.type not in ("note_on", "note_off") or message.channel == 9:
                continue
            key = (message.channel, message.note)
            if message.type == "note_on" and message.velocity:
                active[key].append((elapsed, message.velocity))
            elif active[key]:
                start, velocity = active[key].popleft()
                if elapsed > start:
                    notes.append(dict(note_event(message.note, start, elapsed, 1.),
                                      velocity=velocity / 127))
        end = min(elapsed, duration)
        for (_, pitch), pending in active.items():
            for start, velocity in pending:
                if end > start:
                    notes.append(dict(note_event(pitch, start, end, 1.), velocity=velocity / 127))
    except (OSError, ValueError, EOFError, IndexError, TypeError):
        raise RuntimeError("Klangio returned an unreadable MIDI file.") from None
    notes.sort(key=lambda note: (note["startTime"], note["pitch"]))
    return [dict(note, id=f"n-{index}") for index, note in enumerate(notes)]


def check_response(response):
    status = response.status_code
    if status in (401, 403):
        raise RuntimeError("Klangio rejected the API key or this account's access.")
    if status in (402, 429):
        raise RuntimeError("Klangio reported a quota, billing, or rate limit. Check your Klangio dashboard.")
    if status != 200:
        raise RuntimeError(f"Klangio returned HTTP {status}. Check your Klangio dashboard.")


def transcribe_piano(audio_path, duration, consent, progress, model="piano"):
    if consent is not True:
        raise ValueError("Confirm that this recording can be sent to Klangio.")
    if model not in MODELS.values():
        raise ValueError("Unsupported Klangio model.")
    if environ.get("KLANGIO_ENABLE") != "true":
        raise RuntimeError("Set KLANGIO_ENABLE=true in the local server environment to use Klangio.")
    key = environ.get("KLANGIO_API_KEY", "").strip()
    if not key:
        raise RuntimeError("Set KLANGIO_API_KEY in the local server environment to use Klangio.")
    try:
        import requests
    except ImportError:
        raise RuntimeError("Install requests in the local worker's Python environment to use Klangio.") from None

    try:
        with requests.Session() as session:
            session.trust_env = False
            session.headers["kl-api-key"] = key
            progress(17, "Uploading recording to Klangio")
            with open(audio_path, "rb") as audio:
                response = session.post(
                    API_URL + "/transcription", params={"model": model},
                    data={"outputs": "midi"}, files={"file": ("recording.wav", audio, "audio/wav")},
                    timeout=(10, 120), allow_redirects=False)
            check_response(response)
            job_id = response.json()["job_id"]
            if not isinstance(job_id, str) or not fullmatch(r"[a-zA-Z0-9_-]{1,128}", job_id):
                raise ValueError("Invalid job identifier")
            base = f"{API_URL}/job/{job_id}"

            start = monotonic()
            while monotonic() - start < WAIT_SECONDS:
                response = session.get(base + "/status", timeout=(10, 20), allow_redirects=False)
                check_response(response)
                state = response.json()["status"]
                if state == "COMPLETED":
                    break
                if state not in ("IN_QUEUE", "IN_PROGRESS"):
                    raise RuntimeError("Klangio did not complete the transcription. Check your Klangio dashboard.")
                percent = 23 + int(38 * min(1., (monotonic() - start) / WAIT_SECONDS))
                progress(percent, "Waiting for Klangio piano transcription")
                sleep(POLL_SECONDS)
            else:
                raise RuntimeError("Klangio is still processing after ten minutes. Check your Klangio dashboard.")

            progress(65, "Reading Klangio MIDI")
            data = bytearray()
            with session.get(base + "/midi", timeout=(10, 30), allow_redirects=False,
                             stream=True) as response:
                check_response(response)
                for chunk in response.iter_content(chunk_size=65536):
                    data.extend(chunk)
                    if len(data) > 16 * 1024 * 1024:
                        raise RuntimeError("Klangio returned a MIDI file larger than expected.")
    except requests.RequestException:
        raise RuntimeError("Could not communicate with Klangio. Check your connection and Klangio dashboard.") from None
    except (KeyError, TypeError, ValueError, AttributeError):
        raise RuntimeError("Klangio returned an unexpected transcription response.") from None

    notes = midi_notes(data, duration)
    engine = "Klangio Piano Arrangement (cloud)" if model == "piano_arrangement" else "Klangio Piano (cloud)"
    return notes, engine, None if notes else "Klangio detected no piano notes."
