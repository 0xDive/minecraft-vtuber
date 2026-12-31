// Local server: serves the app, stores shared state, and relays live tracking
// from the control page (in your browser) to OBS overlay pages.
//
//   http://localhost:8417/          control page (webcam, mic, settings)
//   http://localhost:8417/overlay   OBS Browser Source (just the model, transparent)
//
// The webcam API only works on https:// or http://localhost, so the page has to be
// served, not opened as a file.
import fs from 'node:fs';
import path from 'node:path';
import { networkInterfaces } from 'node:os';
import { version } from './package.json';

const PORT = Number(process.env.PORT ?? 8417);
const CONFIG_JS = `export default ${JSON.stringify({ version })};\n`;
// Libraries the page loads from /vendor/... (served from node_modules).
const VENDOR = ['three/', 'lil-gui/', '@mediapipe/tasks-vision/'];

const ROOT = import.meta.dir;
// The desktop app passes a folder in the user's profile (the app's own folder is read-only).
const DATA = process.env.VTUBER_DATA || path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA, 'state.json');
const BG_FILE = path.join(DATA, 'background.bin');
const BG_META = path.join(DATA, 'background.json');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};
const MAX_BACKGROUND = 200e6;

fs.mkdirSync(DATA, { recursive: true });

function reply(status, body = null, type = 'text/plain') {
  return new Response(body, { status, headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

async function serveFile(file, type, cache = 'no-cache') {
  const blob = Bun.file(file);
  if (!await blob.exists()) return reply(404, 'Not found');
  return new Response(blob, { headers: { 'Content-Type': type, 'Cache-Control': cache, 'Referrer-Policy': 'no-referrer' } });
}

async function handleBackground(req) {
  if (req.method === 'GET') {
    const meta = await Bun.file(BG_META).json().catch(() => null);
    return meta ? serveFile(BG_FILE, meta.type, 'no-store') : reply(404, 'No background');
  }
  if (req.method === 'PUT') {
    const type = req.headers.get('content-type') || '';
    if (!/^(image|video)\/[\w.+-]+$/.test(type)) return reply(415, 'Only images and videos');
    const tmp = BG_FILE + '.' + crypto.randomUUID();
    try {
      const size = await Bun.write(tmp, req);
      fs.renameSync(tmp, BG_FILE);
      fs.writeFileSync(BG_META, JSON.stringify({ type, size, updated: Date.now() }));
    } finally { fs.rmSync(tmp, { force: true }); }
  } else if (req.method === 'DELETE') {
    fs.rmSync(BG_FILE, { force: true });
    fs.rmSync(BG_META, { force: true });
  } else return reply(405);
  broadcast({ type: 'background' });
  return reply(204);
}

// ---- Capes ------------------------------------------------------------------------
// Official cape textures live on textures.minecraft.net, which sends no CORS headers,
// so the server fetches them (once) and caches them in data/capes/.
const CAPE_DIR = path.join(DATA, 'capes');
const CAPE_LIST = path.join(ROOT, 'src', 'capes.json');
const CATALOG_CACHE = path.join(CAPE_DIR, 'catalog.json');
const CATALOG_MAX_AGE = 24 * 3600e3;
fs.mkdirSync(CAPE_DIR, { recursive: true });

async function httpsGet(url, headers = {}) {
  const chunks = [];
  let size = 0;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'minecraft-vtuber', ...headers }, signal: AbortSignal.timeout(5000) });
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > 2e6) throw new Error('Response too large');
      chunks.push(chunk);
    }
    return { status: res.status, body: Buffer.concat(chunks) };
  } catch (e) {
    if (size <= 2e6) e.network = true;
    throw e;
  }
}

const HASH_RE = /^[0-9a-f]{32,64}$/;
const MISSING_TTL = 10 * 60e3;        // remember capes Mojang didn't serve for 10 minutes
const CATALOG_RETRY = 5 * 60e3;       // after a failed MineSkin lookup, wait 5 minutes before trying again
const capeFetches = new Map();        // hash -> in-flight download, so parallel requests share one
const capeMissing = new Map();        // hash -> time until which it isn't retried

// The app runs offline; official capes are the one thing that uses the network. After a
// network error (no connection, DNS failure, timeout) every download fails straight away
// for a while, so an offline cape menu opens without a wave of slow requests.
const OFFLINE_RETRY = 30e3;
let offlineUntil = 0;
const isOffline = () => Date.now() < offlineUntil;
function netGet(url, headers) {
  if (isOffline()) return Promise.reject(new Error('Offline'));
  return httpsGet(url, headers).then(
    (r) => { offlineUntil = 0; return r; },
    (e) => { if (e.network) offlineUntil = Date.now() + OFFLINE_RETRY; throw e; });
}

async function handleCape(hash) {
  if (!HASH_RE.test(hash)) return reply(400, 'Bad cape id');
  const file = path.join(CAPE_DIR, `${hash}.png`);
  if (!fs.existsSync(file)) {
    // Only capes from the catalog are downloaded, so data/capes/ can't grow past the
    // list of official capes (a few dozen ~1 KB files) however many ids are requested.
    // Checked against the list already in memory or on disk, so this never waits on MineSkin.
    if (!knownCapes().some((c) => c.hash === hash)) return reply(404, 'Unknown cape');
    if ((capeMissing.get(hash) || 0) > Date.now()) return reply(502, 'Cape unavailable (failed recently)');
    if (isOffline()) return reply(503, 'Offline');
    if (!capeFetches.has(hash)) {
      capeFetches.set(hash, netGet(`https://textures.minecraft.net/texture/${hash}`).then((r) => {
        // PNG signature check: never cache anything that isn't an image.
        if (r.status !== 200 || r.body.subarray(0, 4).toString('hex') !== '89504e47') throw new Error(`HTTP ${r.status}`);
        fs.writeFileSync(file, r.body);
        capeMissing.delete(hash);
      }).catch((e) => {
        // Only a real "not served" is remembered per cape; being offline isn't the cape's fault.
        if (!e.network && e.message !== 'Offline') capeMissing.set(hash, Date.now() + MISSING_TTL);
        throw e;
      })
        .finally(() => capeFetches.delete(hash)));
    }
    try { await capeFetches.get(hash); } catch (e) { return reply(502, `Cape unavailable: ${e.message}`); }
  }
  return serveFile(file, 'image/png', 'public, max-age=604800');
}

const builtinCapes = () => JSON.parse(fs.readFileSync(CAPE_LIST, 'utf8')).capes;

// MineSkin's live list, kept in memory. Parallel callers share one lookup, and a failed
// lookup is remembered for a few minutes (falling back to the last saved copy, if any),
// so an unreachable MineSkin costs one request, not one per cape.
let liveCapes = null;     // { capes, until }
let liveLookup = null;    // in-flight lookup
function mineskinCapes() {
  if (liveCapes && Date.now() < liveCapes.until) return Promise.resolve(liveCapes.capes);
  if (liveLookup) return liveLookup;
  liveLookup = (async () => {
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(CATALOG_CACHE, 'utf8')); } catch {}
    if (saved && Date.now() - saved.fetched < CATALOG_MAX_AGE) {
      liveCapes = { capes: saved.capes, until: saved.fetched + CATALOG_MAX_AGE };
      return liveCapes.capes;
    }
    try {
      const r = await netGet('https://api.mineskin.org/v2/capes', { Accept: 'application/json' });
      const json = JSON.parse(r.body.toString('utf8'));
      const capes = (json.capes || []).map((c) => ({ name: String(c.alias || ''), hash: String(c.url || '').split('/').pop() }))
        .filter((c) => c.name && HASH_RE.test(c.hash));
      fs.writeFileSync(CATALOG_CACHE, JSON.stringify({ fetched: Date.now(), capes }));
      liveCapes = { capes, until: Date.now() + CATALOG_MAX_AGE };
    } catch {
      // Offline: the built-in list (plus any older saved copy) still works.
      liveCapes = { capes: saved?.capes || [], until: Date.now() + CATALOG_RETRY };
    }
    return liveCapes.capes;
  })().finally(() => { liveLookup = null; });
  return liveLookup;
}

/** MineSkin's list as last seen (memory, else the saved copy), without any network request. */
function savedLiveCapes() {
  if (liveCapes) return liveCapes.capes;
  try { return JSON.parse(fs.readFileSync(CATALOG_CACHE, 'utf8')).capes || []; } catch { return []; }
}
const knownCapes = () => mergeCapes(builtinCapes(), savedLiveCapes());

/**
 * Built-in list + MineSkin's live list of known capes. Waits at most a moment for MineSkin
 * (not at all when offline); a slow lookup keeps going and shows up the next time.
 */
async function capeCatalog() {
  if (!isOffline()) await Promise.race([mineskinCapes(), new Promise((r) => setTimeout(r, 1500))]);
  return knownCapes();
}
function mergeCapes(builtin, live) {
  const seen = new Set(builtin.map((c) => c.hash));
  const names = new Set(builtin.map((c) => c.name.toLowerCase().replace(/[^a-z0-9]/g, '')));
  const extra = live.filter((c) => !seen.has(c.hash) && !names.has(c.name.toLowerCase().replace(/[^a-z0-9]/g, '')))
    .map((c) => ({ ...c, group: 'More' }));
  return [...builtin, ...extra];
}

// Only the control PC can obtain the persistent OBS links. The fragment stays
// out of HTTP page requests and is supplied explicitly to the relay and reads.
const privateIP = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const addresses = process.env.LAN === '0' ? [] : Object.values(networkInterfaces()).flat()
  .filter((i) => i.family === 'IPv4' && !i.internal && privateIP(i.address))
  .map((i) => i.address);
const keyFile = path.join(DATA, 'overlay.key');
if (addresses.length && !fs.existsSync(keyFile)) {
  fs.writeFileSync(keyFile, crypto.randomUUID(), { flag: 'wx', mode: 0o600 });
}
const key = addresses.length ? fs.readFileSync(keyFile, 'utf8').trim() : '';

const clients = new Set();
function broadcast(msg, role) {
  const data = typeof msg === 'string' ? msg : JSON.stringify(msg);
  for (const ws of clients) {
    if (!role || ws.data.role === role) ws.send(data);
  }
}
function announceOverlays() {
  const count = [...clients].filter((ws) => ws.data.role === 'overlay').length;
  broadcast({ type: 'overlays', count }, 'control');
}

const websocket = {
  maxPayloadLength: 32e6,
  backpressureLimit: 32e6,
  closeOnBackpressureLimit: true,
  message(ws, raw) {
    if (typeof raw !== 'string') return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!ws.data.role) {
      if (msg?.type !== 'hello') return;
      if (msg.role !== 'overlay' && !(ws.data.local && msg.role === 'control')) return ws.close(1008);
      ws.data.role = msg.role;
      clients.add(ws);
      announceOverlays();
      return;
    }
    if (ws.data.role !== 'control') return;
    if (msg?.type === 'state' && msg.state) {
      fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(msg.state));
      fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
    } else if (msg?.type !== 'pose' && msg?.type !== 'camera') return;
    broadcast(raw, 'overlay');
  },
  close(ws) {
    clients.delete(ws);
    if (ws.data.role === 'overlay') announceOverlays();
  },
};

const server = Bun.serve({
  hostname: addresses.length ? '0.0.0.0' : '127.0.0.1',
  port: PORT,
  maxRequestBodySize: MAX_BACKGROUND,
  development: false,
  websocket,
  async fetch(req, server) {
    const url = new URL(req.url);
    const ip = server.requestIP(req)?.address;
    const local = ip === '127.0.0.1' && ['localhost', '127.0.0.1'].includes(url.hostname);
    const denied = () => reply(403, 'Forbidden');
    if (!local && (!privateIP(ip) || !addresses.includes(url.hostname))) return denied();
    if (Number(url.port || 80) !== server.port) return denied();
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return denied();
    const route = url.pathname;
    if (req.method !== 'GET' && (!local || !origin || route !== '/api/background')) return denied();
    if (route === '/ws') {
      if (!origin || (!local && (!key || url.searchParams.get('lan') !== key))) return denied();
      if (server.upgrade(req, { data: { local, role: null } })) return;
      return reply(400, 'Expected WebSocket');
    }
    if (route === '/api/lan' && local) {
      return reply(200, JSON.stringify(key ? addresses.map((ip) =>
        `http://${ip}:${server.port}/overlay#lan=${key}`) : []), TYPES['.json']);
    }
    if (route === '/api/state' || route === '/api/background') {
      if (!local && (!key || req.headers.get('authorization') !== 'Bearer ' + key)) return denied();
      return route === '/api/state' ? serveFile(STATE_FILE, TYPES['.json'], 'no-store') : handleBackground(req);
    }
    if (route === '/config.js') return reply(200, CONFIG_JS, TYPES['.js']);
    if (local && route === '/api/capes') {
      const capes = await capeCatalog();
      return Response.json({
        offline: isOffline(),
        capes: capes.map((c) => ({ ...c, cached: fs.existsSync(path.join(CAPE_DIR, `${c.hash}.png`)) })),
      });
    }
    if (local && route.startsWith('/api/cape/')) return handleCape(route.slice('/api/cape/'.length));
    if (route === '/overlay' || route === '/overlay/' || (local && ['/', '/index.html'].includes(route))) {
      return serveFile(path.join(ROOT, 'index.html'), TYPES['.html']);
    }
    // Serve only app assets. Never expose the data directory or browser profile.
    if (/[/]\.|\\|%|:/.test(route)) return reply(404);
    let file;
    if (route.startsWith('/vendor/') && VENDOR.some((prefix) => route.slice(8).startsWith(prefix))) {
      file = path.join(ROOT, 'node_modules', route.slice(8));
    } else if (route.startsWith('/src/') || (local && route.startsWith('/models/'))) {
      file = path.join(ROOT, route);
    } else return reply(404);
    return serveFile(file, TYPES[path.extname(file)] || 'application/octet-stream');
  },
});

console.log(`Control page: http://localhost:${server.port}`);
console.log(`Local OBS: http://localhost:${server.port}/overlay`);
if (addresses.length) console.log('For a second PC, copy the LAN link from the OBS panel.');
