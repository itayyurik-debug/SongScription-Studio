"""Test the packaged server using an authorized short WAV supplied at the command line."""
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.request import Request, urlopen


def main(exe, wav):
    base = Path(tempfile.gettempdir())
    prior = set(base.glob('SongStudio-*/test-url.txt'))
    app = subprocess.Popen([str(Path(exe).resolve()), '--test-server'], cwd=base,
                           creationflags=subprocess.CREATE_NO_WINDOW)
    address = None
    try:
        for _ in range(300):
            address = next(iter(set(base.glob('SongStudio-*/test-url.txt')) - prior), None)
            if address and address.stat().st_size:
                break
            if app.poll() is not None:
                raise RuntimeError('Desktop host exited during startup')
            time.sleep(.25)
        assert address
        origin = address.read_text()
        def get(route):
            with urlopen(origin+route, timeout=30) as response:
                return response.read()
        assert b'<html' in get('/')
        assert json.loads(get('/api/transcription-models'))['desktop']
        for mode, instrument in [('exact','acoustic-piano'), ('arrangement','acoustic-piano'),
                                 ('chords','acoustic-piano'), ('exact','tenor-sax')]:
            request = Request(origin+'/api/transcribe', Path(wav).read_bytes(), {
                'Origin':origin,'Content-Type':'audio/wav','X-Mode':mode,'X-Instrument':instrument,
                'X-Engine':'ensemble' if mode=='exact' else 'native','X-Band':'false',
                'X-Timeline':'[{"at":0,"meter":"auto","bpm":0,"key":"auto","grouping":[]}]'})
            with urlopen(request, timeout=30) as response:
                job = json.load(response)['jobId']
            for _ in range(450):
                status = json.loads(get('/api/transcribe-status/'+job))
                if status.get('error'):
                    raise RuntimeError(status['error'])
                if 'analysis' in status:
                    break
                time.sleep(.3)
            song = status['analysis']
            assert get('/api/midi/'+job).startswith(b'MThd')
            print(mode, song['engine'], len(song['notes']),len(song['chords']),flush=True)
    finally:
        if address:
            (address.parent/'stop').touch()
        app.wait(timeout=30)


if __name__=='__main__':
    main(*sys.argv[1:])
