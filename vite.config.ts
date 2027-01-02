import { defineConfig, type Plugin } from 'vite';
import { randomUUID } from 'node:crypto';
import {getInstrument} from './src/lib/musicTheory';
import {manualMeterPattern} from './src/lib/meter';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { execFile, spawn } from 'node:child_process';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage } from 'node:http';
import { TRANSCRIPTION_ENGINES, klangioPianoModel, resolveTranscriptionEngine, transcriptionTimeout, type TranscriptionEngine } from './src/types';

const JOBS_DIR = path.join(tmpdir(), 'songscription-studio');
fs.mkdirSync(JOBS_DIR, {recursive:true});

type ReferenceLink = {
  platform: 'Spotify' | 'YouTube';
  url: string;
  embedUrl?: string;
};

const youtubeHosts = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtube-nocookie.com', 'www.youtube-nocookie.com',
]);
const spotifyShareHosts = new Set(['spotify.link', 'spoti.fi']);
const spotifyTrackPath = /^[/](?:intl-[a-z-]+[/])?(?:embed[/])?track[/]([a-zA-Z0-9]{22})[/]?$/;

function spotifyTrack(id: string): ReferenceLink {
  return {
    platform: 'Spotify',
    url: `https://open.spotify.com/track/${id}`,
    embedUrl: `https://open.spotify.com/embed/track/${id}`,
  };
}

function httpUrl(input: string): URL | undefined {
  try {
    const url = new URL(input);
    if ((url.protocol === 'https:' || url.protocol === 'http:') &&
        !url.username && !url.password && !url.port) return url;
  } catch {
    return undefined;
  }
}

function parseReference(input: string): ReferenceLink | undefined {
  const uri = /^spotify:track:([a-zA-Z0-9]{22})$/.exec(input);
  if (uri) return spotifyTrack(uri[1]);

  const url = httpUrl(input.includes('://') ? input : `https://${input}`);
  if (!url) return undefined;
  if (url.hostname === 'open.spotify.com') {
    const id = spotifyTrackPath.exec(url.pathname)?.[1];
    return id ? spotifyTrack(id) : undefined;
  }
  if (spotifyShareHosts.has(url.hostname) && /^[/][a-zA-Z0-9_-]{1,128}[/]?$/.test(url.pathname)) {
    return {platform: 'Spotify', url: `https://${url.hostname}${url.pathname}`};
  }

  let videoId: string | null | undefined;
  if (url.hostname === 'youtu.be') {
    videoId = /^[/]([^/]+)[/]?$/.exec(url.pathname)?.[1];
  } else if (youtubeHosts.has(url.hostname)) {
    videoId = /^[/]watch[/]?$/.test(url.pathname)
      ? url.searchParams.get('v')
      : /^[/](?:shorts|live|embed)[/]([^/]+)[/]?$/.exec(url.pathname)?.[1];
  }
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return undefined;
  return {
    platform: 'YouTube',
    url: `https://www.youtube.com/watch?v=${videoId}`,
    embedUrl: `https://www.youtube.com/embed/${videoId}`,
  };
}

async function expandSpotifyShare(link: ReferenceLink, signal: AbortSignal): Promise<ReferenceLink> {
  let current = link;
  for (let count = 0; count < 4; count++) {
    try {
      const response = await fetch(current.url, {method:'HEAD', redirect:'manual', signal});
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location) break;
      const next = parseReference(new URL(location, current.url).href);
      if (!next || next.platform !== 'Spotify') break;
      if (next.embedUrl) return next;
      current = next;
    } catch {
      break;
    }
  }
  return link;
}

type EmbedMetadata = {title?: unknown; author_name?: unknown; html?: unknown};

async function resolveReference(link: ReferenceLink) {
  const resolved = link.embedUrl ? link : await expandSpotifyShare(link, AbortSignal.timeout(2000));
  const endpoint = new URL(resolved.platform === 'Spotify'
    ? 'https://open.spotify.com/oembed'
    : 'https://www.youtube.com/oembed');
  endpoint.searchParams.set('url', resolved.url);
  endpoint.searchParams.set('format', 'json');
  try {
    const response = await fetch(endpoint, {redirect:'error', signal:AbortSignal.timeout(3500)});
    if (!response.ok) return resolved;
    const metadata = await response.json() as EmbedMetadata | null;
    const title = typeof metadata?.title === 'string' ? metadata.title.trim() : undefined;
    const author = typeof metadata?.author_name === 'string' ? metadata.author_name.trim() : undefined;
    let reference = resolved;
    if (resolved.platform === 'Spotify' && !resolved.embedUrl && typeof metadata?.html === 'string') {
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(metadata.html)?.[1];
      const candidate = src ? parseReference(src) : undefined;
      if (candidate?.platform !== 'Spotify' || !candidate.embedUrl) return resolved;
      reference = candidate;
    }
    return {...reference, title, author};
  } catch {
    return resolved;
  }
}

async function readLinkRequest(req: IncomingMessage): Promise<{url?: unknown} | undefined> {
  const maxBytes = 4096;
  let body = '';
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= maxBytes) body += chunk.toString('utf8');
  }
  return bytes <= maxBytes ? JSON.parse(body) : undefined;
}

function modelAvailability() {
  return new Promise<{muscriptor: boolean; klangio: boolean; piano:boolean; demucs:boolean}>(resolve => {
    execFile(process.env.STUDIO_PYTHON || 'python', [
      '-c', 'from transcription_models import muscriptor_weights, piano_weights, demucs_weights; print(*(int(f() is not None) for f in (muscriptor_weights,piano_weights,demucs_weights)))',
    ], {cwd:path.resolve('scripts'),timeout:5000,windowsHide:true}, (error, stdout) => {
      const [muscriptor,piano,demucs]=error?[]:stdout.trim().split(' ');
      resolve({muscriptor:muscriptor==='1',piano:piano==='1',demucs:demucs==='1',klangio:klangioEnabled()});
    });
  });
}

const loopbackHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

function klangioEnabled() {
  return process.env.KLANGIO_ENABLE === 'true' && !!process.env.KLANGIO_API_KEY?.trim();
}

function isLocalBrowserRequest(req: IncomingMessage) {
  const host = req.headers.host;
  const peer = req.socket.remoteAddress;
  if (!host || !loopbackHost.test(host) || (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1')) return false;
  try {
    return req.headers.origin === new URL('http://'+host).origin;
  } catch {
    return false;
  }
}

function installApi(server: Pick<import('vite').ViteDevServer, 'middlewares'>) {
    server.middlewares.use(async (req, res, next) => {
      const url = req.url || '';
      const json = (code: number, data: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      };

      if (url === '/api/transcription-models' && req.method === 'GET') {
        return json(200, await modelAvailability());
      }

      if (url === '/api/link-metadata' && req.method === 'POST') {
        let link: ReferenceLink | undefined;
        try {
          const body = await readLinkRequest(req);
          if (typeof body?.url === 'string') link = parseReference(body.url.trim());
        } catch {
          return json(400, {error:'Enter a YouTube video link or a Spotify track link.'});
        }
        if (!link) return json(400, {error:'Enter a YouTube video link or a Spotify track link.'});
        return json(200, await resolveReference(link));
      }

      if (url === '/api/transcribe' && req.method === 'POST') {
        const size = Number(req.headers['content-length']);
        const mode = req.headers['x-mode'];
        const engine = req.headers['x-engine'] ?? 'auto';
        const instrument = req.headers['x-instrument'] ?? '';
        if (typeof engine !== 'string' || !Object.hasOwn(TRANSCRIPTION_ENGINES, engine) ||
            typeof instrument !== 'string' || !/^[a-z0-9-]{0,64}$/.test(instrument)) {
          return json(400, {error: 'Invalid transcription model or instrument.'});
        }
        const options = String(req.headers['x-timeline'] || '[]');
        let changes;
        try { changes = JSON.parse(options); } catch { changes = []; }
        const valid = Array.isArray(changes) && changes.length <= 100 && changes[0]?.at === 0 &&
          changes.every((c,i) => c && Number.isFinite(c.at) && (i === 0 || c.at > changes[i-1].at)
            && (c.bpm === 0 || (Number.isFinite(c.bpm) && c.bpm >= 20 && c.bpm <= 400))
            && typeof c.meter === 'string' && (c.meter === 'auto' || manualMeterPattern.test(c.meter))
            && Array.isArray(c.grouping) && c.grouping.every((x:number) => Number.isInteger(x) && x > 0)
            && /^(auto|([A-G]|[ACDFG]#) (major|minor))$/.test(c.key));
        if (!Number.isSafeInteger(size) || size <= 44 || size > 128 * 1024 ** 2 ||
            req.headers['content-type'] !== 'audio/wav' ||
            (mode !== 'exact' && mode !== 'arrangement' && mode !== 'chords') ||
            !valid) {
          return json(400, {error: 'Invalid audio or timing settings.'});
        }
        const fullBand = req.headers['x-band'] === 'true';
        const klangioModel = engine==='klangio'?klangioPianoModel(mode,instrument,fullBand):undefined;
        if (engine === 'klangio') {
          if (!klangioEnabled()) return json(403, {error:'Klangio is disabled on this server.'});
          if (!isLocalBrowserRequest(req) || req.headers['x-klangio-consent'] !== 'true') {
            return json(403, {error:'Klangio requires consent from the local studio browser.'});
          }
          if (!klangioModel) {
            return json(400, {error:'Klangio requires Exact or Arrangement with a piano selected and Full Band off.'});
          }
        }
        const jobId = randomUUID();
        const file = path.join(JOBS_DIR, jobId + '.wav');
        const progress = path.join(JOBS_DIR, jobId + '_progress.json');
        const resolvedEngine = resolveTranscriptionEngine(engine as TranscriptionEngine, mode, instrument, fullBand);
        try {
          await pipeline(req, fs.createWriteStream(file, {flags:'wx'}));
          fs.writeFileSync(progress, JSON.stringify({percent: 2, currentStep:'Starting local analysis'}));
          const worker = spawn(process.env.STUDIO_PYTHON || 'python', [
            'scripts/transcribe_ai.py', file, jobId, JOBS_DIR,
            String(fullBand), mode, options,
            JSON.stringify({engine, instrument, profile:getInstrument(instrument), cloudConsent:!!klangioModel, klangioModel}),
          ], {stdio:['ignore','ignore','pipe'], windowsHide:true, timeout:transcriptionTimeout(resolvedEngine)});
          let logs = '';
          worker.stderr.on('data', chunk => { logs = (logs + chunk).slice(-2000); });
          worker.on('error', err => { logs = err.message; });
          worker.on('close', (code, signal) => {
            fs.rm(file, {force:true}, () => {});
            if (code !== 0) {
              console.error('Transcription failed', logs);
              try {
                if (!JSON.parse(fs.readFileSync(progress, 'utf8')).error) {
                  const error = signal === 'SIGTERM'
                    ? 'Analysis timed out. Try a shorter recording.'
                    : 'Local analysis failed. Check the Python environment and try again.';
                  fs.writeFileSync(progress, JSON.stringify({error}));
                }
              } catch (err) {
                console.error('Unable to write failure status', err);
              }
            }
            // Leave the score available for a day for downloads.
            setTimeout(() => {
              for (const suffix of ['_progress.json','_progress.part','_analysis.json','_analysis.part','.mid']) {
                fs.rm(path.join(JOBS_DIR, jobId+suffix), {force:true}, () => {});
              }
            }, 86400000).unref();
          });
          return json(202, {jobId});
        } catch {
          fs.rm(file, {force:true}, () => {});
          return json(500, {error: 'Unable to save the recording locally.'});
        }
      }
      const match = /^\/api\/(transcribe-status|midi)\/([0-9a-f-]{36})$/.exec(url);
      if (match && req.method === 'GET') {
        const base = path.join(JOBS_DIR, match[2]);
        try {
          if (match[1] === 'midi') {
            const data = await fs.promises.readFile(base + '.mid');
            res.writeHead(200, {'Content-Type':'audio/midi'});
            return res.end(data);
          }
          const analysisPath = base + '_analysis.json';
          if (fs.existsSync(analysisPath)) {
            const analysis = JSON.parse(await fs.promises.readFile(analysisPath,'utf8'));
            return json(200, {percent:100, currentStep:'Ready', analysis});
          }
          return json(200, JSON.parse(await fs.promises.readFile(base + '_progress.json','utf8')));
        } catch {
          return json(404, {error:'Transcription unavailable. Please retry.'});
        }
      }
      if (url.startsWith('/api/')) return json(404,{error:'Unknown request'});
      next();
    });
}
const studioApiPlugin: Plugin = {
  name: 'songscription-api',
  configureServer: installApi,
  configurePreviewServer: installApi,
};

export default defineConfig({
  // Personal study scores are supplied outside the repository, only when building locally.
  define: {__STUDY_SCORES__: process.env.CLEFSHIFT_SCORES
    ? JSON.stringify(JSON.parse(fs.readFileSync(process.env.CLEFSHIFT_SCORES,'utf8'))) : '[]'},
  plugins: [react(), tailwindcss(), studioApiPlugin],
  server: {
    port: 5173,
    open: false,
    watch: {ignored: [
      '**/tmp_audio/**','**/tmp_jobs/**','**/scripts/**','**/models/**',
      '**/Reference.*','**/*.mid','**/*.pdf','**/*.musicxml',
      '**/*.apk','**/*.apk.*','**/android/build/**',
    ]},
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
