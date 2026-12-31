import { bodyAxes } from './body.js';
import { tx } from './i18n.js';
// Talks to the local server (bun start / start.bat): shared state (settings + skin), the
// shared background file, and a WebSocket that streams live tracking from the control page
// to OBS overlays. The hosted site uses relay.js instead.

export const lanKey = location.pathname.startsWith('/overlay')
  ? new URLSearchParams(location.hash.slice(1)).get('lan') : null;
const readOptions = { cache: 'no-store', headers: lanKey ? { Authorization: 'Bearer ' + lanKey } : {} };

export async function fetchState() {
  try {
    const r = await fetch('/api/state', readOptions);
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

export async function fetchBackground() {
  try {
    const r = await fetch('/api/background', readOptions);
    return r.ok ? await r.blob() : null;
  } catch { return null; }
}

export async function uploadBackground(blob) {
  const r = await fetch('/api/background', { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob });
  if (!r.ok) throw new Error(tx('Server refused the background ({0})', r.status));
}

export async function deleteBackground() {
  await fetch('/api/background', { method: 'DELETE' }).catch(() => {});
}

/** Auto-reconnecting WebSocket link. role: 'control' | 'overlay'. */
export class Link {
  constructor(role, onMessage) {
    this.role = role;
    this.onMessage = onMessage;
    this.ws = null;
    this.connected = false;
    this.connect();
  }

  connect() {
    const url = new URL('/ws', location.origin);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (lanKey) url.searchParams.set('lan', lanKey);
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => { this.connected = true; ws.send(JSON.stringify({ type: 'hello', role: this.role })); this.onMessage({ type: 'open' }); };
    ws.onmessage = (e) => { try { this.onMessage(JSON.parse(e.data)); } catch (err) { console.warn(err); } };
    ws.onclose = () => {
      this.connected = false;
      if (this.closed) return;
      this.onMessage({ type: 'closed' });
      setTimeout(() => { if (!this.closed) this.connect(); }, 1500);   // server restarted? keep trying
    };
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }

  send(msg) {
    if (this.ws?.readyState === 1) this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
}

/** Pose -> compact JSON-able object (quaternions as arrays). */
export function packPose(p, sent) {
  const arm = (a) => a && { q: a.q.toArray(), qe: a.qe.toArray(), w: +a.w.toFixed(3), seen: a.seen };
  const packet = {
    type: 'pose', sent,
    headYaw: p.headYaw, headPitch: p.headPitch, headRoll: p.headRoll, lean: p.lean,
    shoulderYaw: p.shoulderYaw, shoulderRoll: p.shoulderRoll,
    blinkL: p.blinkL, blinkR: p.blinkR, mouthLevel: p.mouthLevel, talk: p.talk,
    arms: p.arms && { left: arm(p.arms.left), right: arm(p.arms.right) },
    expr: p.expr && Object.fromEntries(Object.entries(p.expr).map(([k, v]) => [k, +v.toFixed(2)])),
  };
  for (const key of bodyAxes) {
    if (Math.abs(p[key]) >= 0.0005) packet[key] = +p[key].toFixed(4);
  }
  return packet;
}
