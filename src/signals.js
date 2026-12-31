import { tx } from './i18n.js';

// Rough image brightness in the central area, not an exposure or lux reading.
export function brightness(pixels) {
  let total = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    total += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
  }
  return total / (pixels.length / 4);
}

export class Signals {
  constructor() {
    const canvas = document.createElement('canvas');
    canvas.width = 20;
    canvas.height = 16;
    this.ctx = canvas.getContext('2d', { willReadFrequently: true });
    this.reset();
  }

  reset() {
    this.next = 0;
    this.last = null;
  }

  update(t, arms, settings, now, legsSeen) {
    if (now < this.next) return;
    this.next = now + 400;
    const video = t.video, w = video.videoWidth, h = video.videoHeight;
    if (w && h && video.readyState >= 2 && this.ctx) {
      this.ctx.drawImage(video, w * 0.25, h * 0.12, w * 0.5, h * 0.6, 0, 0, 20, 16);
      const level = brightness(this.ctx.getImageData(0, 0, 20, 16).data);
      this.last = this.last == null ? level : 0.65 * this.last + 0.35 * level;
    }
    const indicator = (id, label, ok) => {
      const el = document.getElementById(id);
      if (el.textContent !== label) el.textContent = label;
      el.classList.toggle('good', ok);
    };
    const count = Number(arms.left.seen) + Number(arms.right.seen);
    indicator('face-signal', tx(t.raw ? 'Face detected' : 'No face'), !!t.raw);
    const fallback = settings.straight && settings.aim === 'wrist'
      && [arms.left, arms.right].some(arm => arm.seen && arm.wristMissing >= 0.12);
    const armLabel = tx('Arms {0}/2', count) + (fallback ? tx(' · wrist lost') : '');
    indicator('arm-signal', armLabel, count === 2 && !fallback);
    document.getElementById('arm-signal').hidden = !settings.enabled;
    const legs = document.getElementById('leg-signal');
    legs.hidden = legsSeen == null;
    if (!legs.hidden) {
      indicator('leg-signal', tx('Legs {0}/2', legsSeen), legsSeen === 2);
      legs.title = tx('Keep hips, knees and ankles in the frame.');
    }
    const dark = this.last < 54;
    indicator('light-signal', tx(dark ? 'Dark frame' : 'Frame brightness {0}%', Math.round(100 * this.last / 255)), !dark);
    const light = document.getElementById('light-signal');
    light.hidden = this.last == null;
    light.title = tx('Approximate brightness in the center. Try a light in front of you.');
  }
}
