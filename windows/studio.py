"""Loopback-only desktop host. All analyses live in one private session directory."""
import ctypes
import json
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

ROOT = Path(sys._MEIPASS) if getattr(sys, 'frozen', False) else Path(__file__).resolve().parents[1]
WEB = ROOT / 'dist'
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
sys.path.insert(0, str(ROOT / 'scripts'))
lock = threading.Lock()


def analyze(path, job, band, mode, timeline, settings):
    try:
        from transcribe_ai import main
        main(str(path), job, str(path.parent), band, mode, timeline, json.dumps(settings))
    except (Exception, SystemExit) as err:
        progress = path.with_name(job + '_progress.json')
        if not progress.exists() or not json.loads(progress.read_text('utf8')).get('error'):
            progress.write_text(json.dumps({'error': str(err) or 'Local analysis failed.'}), 'utf8')
    finally:
        path.unlink(missing_ok=True)
        lock.release()


def reference(value):
    value = value.strip()
    if value.startswith('spotify:track:'):
        value = 'https://open.spotify.com/track/' + value[14:]
    url = urlsplit(value if '://' in value else 'https://' + value)
    host = url.hostname
    if host == 'open.spotify.com':
        match = re.fullmatch(r'/(?:intl-[a-z-]+/)?(?:embed/)?track/([A-Za-z0-9]{22})/?', url.path)
        if match:
            key = match[1]
            return dict(platform='Spotify', url='https://open.spotify.com/track/'+key,
                        embedUrl='https://open.spotify.com/embed/track/'+key)
    if host in ('youtube.com','www.youtube.com','youtu.be','music.youtube.com','m.youtube.com'):
        key = parse_qs(url.query).get('v', [url.path.rstrip('/').split('/')[-1]])[0]
        if re.fullmatch('[A-Za-z0-9_-]{11}',key):
            return dict(platform='YouTube',url='https://www.youtube.com/watch?v='+key,
                        embedUrl='https://www.youtube-nocookie.com/embed/'+key)
    raise ValueError


class Studio(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, data, code=200, mime='application/json'):
        if not isinstance(data, bytes):
            data = json.dumps(data).encode()
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('X-Frame-Options','DENY')
        self.end_headers()
        self.wfile.write(data)

    def valid(self):
        return self.headers.get('Host') == self.server.address and self.headers.get(
            'Origin', self.server.origin) == self.server.origin

    def do_GET(self):
        if not self.valid():
            return self.respond({},403)
        route = urlsplit(self.path).path
        if route == '/api/transcription-models':
            return self.respond({'desktop':True})
        match = re.fullmatch(r'/api/(transcribe-status|midi)/([0-9a-f]{32})', route)
        if match:
            job = match[2]
            if match[1]=='midi':
                midi = self.server.folder / (job+'.mid')
                if midi.is_file():
                    return self.respond(midi.read_bytes(),mime='audio/midi')
                return self.respond({},404)
            status = self.server.folder / (job+'_progress.json')
            analysis = self.server.folder / (job+'_analysis.json')
            if analysis.is_file():
                return self.respond(b'{"analysis":'+analysis.read_bytes()+b'}')
            if status.exists():
                try:
                    return self.respond(status.read_bytes())
                except (PermissionError, FileNotFoundError):
                    pass
            return self.respond({'percent':1,'currentStep':'Starting local analysis'})
        file = (WEB / (route.lstrip('/') or 'index.html')).resolve()
        if not file.is_relative_to(WEB) or not file.is_file():
            return self.respond({},404)
        mime = {'.js':'application/javascript','.mjs':'application/javascript','.wasm':'application/wasm',
                '.css':'text/css','.html':'text/html; charset=utf-8'}.get(file.suffix)
        self.respond(file.read_bytes(),mime=mime or mimetypes.guess_type(file)[0] or 'application/octet-stream')

    def do_POST(self):
        if not self.valid() or self.headers.get('Origin')!=self.server.origin:
            return self.respond({},403)
        try:
            size = int(self.headers['Content-Length'])
            if self.path=='/api/link-metadata' and 0<size<=4096:
                return self.respond(reference(json.loads(self.rfile.read(size))['url']))
            if self.path!='/api/transcribe' or not 44<size<=128*1024**2 or self.headers['Content-Type']!='audio/wav':
                raise ValueError
            mode = self.headers['X-Mode']
            band = self.headers['X-Band']
            timeline = self.headers['X-Timeline']
            changes = json.loads(timeline)
            if mode not in ('exact','arrangement','chords') or not isinstance(changes,list) or not changes:
                raise ValueError
            instrument = self.headers['X-Instrument']
            engine = 'ensemble' if mode=='exact' and band=='false' and self.headers['X-Engine']=='ensemble' else 'native'
            settings = dict(engine=engine,instrument=instrument,profile=self.server.profiles.get(instrument,{}))
        except (ValueError, TypeError, KeyError, AttributeError):
            return self.respond({'error':'Invalid link, recording or settings.'},400)
        if not lock.acquire(False):
            return self.respond({'error':'An analysis is still running.'},409)
        job = uuid.uuid4().hex
        path = self.server.folder / (job+'.wav')
        try:
            self.connection.settimeout(60)
            with path.open('wb') as output:
                while size:
                    block = self.rfile.read(min(size,1024**2))
                    if not block:
                        raise OSError
                    output.write(block)
                    size -= len(block)
            threading.Thread(target=analyze,args=(path,job,band,mode,timeline,settings),daemon=True).start()
        except OSError:
            lock.release()
            return self.respond({'error':'Could not read the recording.'},400)
        self.respond({'jobId':job})


def launch():
    with tempfile.TemporaryDirectory(prefix='SongStudio-',ignore_cleanup_errors=True) as tmp:
        with ThreadingHTTPServer(('127.0.0.1',0),Studio) as server:
            server.folder = Path(tmp)
            server.address = '127.0.0.1:'+str(server.server_port)
            server.origin = 'http://'+server.address
            server.profiles = json.loads((ROOT/'instruments.json').read_text('utf8'))
            if '--test-server' in sys.argv:
                (server.folder/'test-url.txt').write_text(server.origin)
                server.timeout = 1
                while not (server.folder/'stop').exists():
                    server.handle_request()
                return
            runtime = ROOT/'runtime'/'electron.exe'
            env = os.environ.copy()
            for key in ('ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'):
                env.pop(key,None)
            env['STUDIO_ORIGIN'] = server.origin
            env['STUDIO_ICON'] = str(WEB/'studio.ico')
            env.pop('STUDIO_CHECK',None)
            if len(sys.argv)==3 and sys.argv[1]=='--check-window':
                clip = Path(sys.argv[2]).resolve(strict=True)
                if clip.suffix.lower()!='.mp3' or clip.stat().st_size>2_000_000:
                    raise ValueError('Choose a short MP3 for the window check.')
                env['STUDIO_CHECK'] = str(clip)
            threading.Thread(target=server.serve_forever,daemon=True).start()
            try:
                subprocess.run([str(runtime),str(ROOT/'desktop')],env=env,cwd=tmp,check=True)
            finally:
                server.shutdown()


if __name__=='__main__':
    try:
        launch()
    except Exception as exc:
        ctypes.windll.user32.MessageBoxW(None,str(exc),'SongScription Studio',16)
