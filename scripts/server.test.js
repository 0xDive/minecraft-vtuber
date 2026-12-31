import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'vtuber-'));
let proc, local, lan;
async function start(port = '0') {
  proc = Bun.spawn([process.execPath, 'server.js'], {
    env: { ...process.env, PORT: port, VTUBER_DATA: dir, LAN: '1' },
    stdout: 'pipe',
  });
  const reader = proc.stdout.getReader();
  const line = new TextDecoder().decode((await reader.read()).value);
  local = line.match(/http:\/\/localhost:\d+/)[0];
  const links = await (await fetch(local + '/api/lan')).json();
  lan = links.length ? new URL(links[0]) : null;
}

beforeAll(() => start());

afterAll(async () => {
  proc.kill();
  await proc.exited;
  rmSync(dir, { recursive: true, force: true });
});

function connect(origin, role, key = '') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?lan=' + key, { headers: { Origin: origin } });
    ws.onerror = () => reject(new Error('WebSocket denied'));
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', role }));
      resolve(ws);
    };
  });
}
function next(ws) {
  return new Promise((resolve) => ws.addEventListener('message', (e) => resolve(JSON.parse(e.data)), { once: true }));
}

test('control sends state, pose and camera to a read-only overlay', async () => {
  const origin = lan?.origin ?? local;
  const key = lan?.hash.slice('#lan='.length) ?? '';
  const control = await connect(local, 'control');
  expect(await next(control)).toEqual({ type: 'overlays', count: 0 });
  const count = next(control);
  const overlay = await connect(origin, 'overlay', key);
  expect(await count).toEqual({ type: 'overlays', count: 1 });
  const state = { settings: { name: 'test' }, skin: 'image' };
  for (const msg of [{ type: 'state', state }, { type: 'pose', headYaw: 1 }, { type: 'camera', camera: {} }]) {
    const received = next(overlay);
    control.send(JSON.stringify(msg));
    expect(await received).toEqual(msg);
  }
  overlay.send(JSON.stringify({ type: 'hello', role: 'control' }));
  overlay.send(JSON.stringify({ type: 'state', state: { changed: true } }));
  const closed = next(control);
  overlay.close();
  expect(await closed).toEqual({ type: 'overlays', count: 0 });
  control.close();
  const headers = { Authorization: 'Bearer ' + key };
  expect(await (await fetch(origin + '/api/state', { headers })).json()).toEqual(state);
  const upload = { method: 'PUT', headers: { Origin: local, 'Content-Type': 'image/png' }, body: 'background' };
  expect((await fetch(local + '/api/background', upload)).status).toBe(204);
  expect(await (await fetch(origin + '/api/background', { headers })).text()).toBe('background');
  expect((await fetch(local + '/api/background', { method: 'DELETE', headers: { Origin: local } })).status).toBe(204);
});

test('rejects unauthorized reads, remote control and cross-origin writes', async () => {
  expect((await fetch(local + '/data/overlay.key')).status).toBe(404);
  expect((await fetch(local + '/api/background', { method: 'DELETE', headers: { Origin: 'http://example.org' } })).status).toBe(403);
  if (!lan) return;
  for (const route of ['/', '/api/lan', '/api/state', '/api/background']) {
    expect((await fetch(lan.origin + route)).ok).toBe(false);
  }
  const key = lan.hash.slice('#lan='.length);
  await expect(connect(lan.origin, 'overlay', 'wrong')).rejects.toThrow();
  const remote = await connect(lan.origin, 'control', key);
  expect(await new Promise((resolve) => { remote.onclose = (e) => resolve(e.code); })).toBe(1008);
  const headers = { Origin: lan.origin, Authorization: 'Bearer ' + key };
  expect((await fetch(lan.origin + '/api/background', { method: 'DELETE', headers })).status).toBe(403);
});

test('the same OBS link works after restarting the server', async () => {
  const previous = lan?.href;
  const port = new URL(local).port;
  proc.kill();
  await proc.exited;
  await start(port);
  expect(lan?.href).toBe(previous);
  const control = await connect(local, 'control');
  await next(control);
  const count = next(control);
  const overlay = await connect(lan?.origin ?? local, 'overlay', lan?.hash.slice('#lan='.length));
  expect(await count).toEqual({ type: 'overlays', count: 1 });
  overlay.close();
  control.close();
});
