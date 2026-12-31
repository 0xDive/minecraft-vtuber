import { bodyAxes } from './body.js';
import { Quaternion } from 'three';

const axes = ['headYaw', 'headPitch', 'headRoll', 'lean', 'shoulderYaw', 'shoulderRoll', ...bodyAxes, 'talk'];
const mix = (a = 0, b = 0, k) => a + (b - a) * k;

// Sender and receiver use independent monotonic clocks. Estimate their offset
// from the fastest arrivals, so one late packet cannot delay the whole stream.
export class PosePlayback {
  samples = [];
  q = new Quaternion();

  constructor() {
    const arm = () => ({ q: new Quaternion(), qe: new Quaternion(), w: 0, seen: false });
    this.pose = {
      headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, shoulderYaw: 0, shoulderRoll: 0,
      blinkL: false, blinkR: false, mouthLevel: 0, talk: 0, t: 0, expr: {},
      arms: { left: arm(), right: arm() },
    };
  }

  push(packet, now) {
    const sent = Number.isFinite(packet.sent) ? packet.sent : now;
    const prev = this.samples.at(-1);
    if (!prev || packet.relayed || prev.packet.relayed || sent <= prev.sent ||
        sent - prev.sent > 250 || now - this.received > 250) {
      this.samples.length = 0;
      this.offset = now - sent;
    } else {
      this.offset = Math.min(now - sent, this.offset + (now - this.received) * 0.001);
    }
    this.received = now;
    this.samples.push({ sent, packet });
    if (this.samples.length > 10) this.samples.shift();
  }

  update(now, dt, delay) {
    const p = this.pose, frames = this.samples;
    p.t += dt;
    if (!frames.length) return p;
    const target = now - this.offset - Math.min(80, Math.max(0, delay ?? 0));
    while (frames.length > 1 && (!delay || frames[1].sent <= target)) frames.shift();
    const [first, second] = frames;
    const b = (second || first).packet;
    // Cloud relay is sparse. Preserve its exponential easing without extra buffering.
    const a = b.relayed ? p : first.packet;
    const k = b.relayed ? 1 - Math.exp(-dt / 0.09)
      : second ? Math.max(0, (target - first.sent) / (second.sent - first.sent)) : 1;
    for (const key of axes) p[key] = mix(a[key], b[key], k);
    const discrete = b.relayed || k >= 0.5 ? b : a;
    for (const key of ['blinkL', 'blinkR', 'mouthLevel']) p[key] = discrete[key];
    for (const key in b.expr) p.expr[key] = mix(a.expr?.[key], b.expr[key], k);
    for (const side of ['left', 'right']) {
      const prev = a.arms?.[side], next = b.arms?.[side], dst = p.arms[side];
      if (!next) { dst.w = 0; dst.seen = false; continue; }
      for (const key of ['q', 'qe']) {
        if (!b.relayed) dst[key].fromArray((prev || next)[key]);
        dst[key].slerp(this.q.fromArray(next[key]), k);
      }
      dst.w = mix(prev?.w, next.w, k);
      dst.seen = discrete.arms?.[side]?.seen;
    }
    if (delay !== undefined && now - this.received > 500) {
      // A disconnected controller shouldn't leave OBS mid-syllable or mid-blink.
      p.blinkL = p.blinkR = false;
      p.mouthLevel = p.talk = p.expr.lidL = p.expr.lidR = 0;
    }
    return p;
  }
}
