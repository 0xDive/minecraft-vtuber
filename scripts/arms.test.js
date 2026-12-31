import { expect, test } from 'bun:test';
import { Quaternion, Vector3, MathUtils } from 'three';
import { ArmFilter } from '../src/arms.js';
import { DEFAULTS, mergeImported } from '../src/settings.js';

const down = new Vector3(0, -1, 0);
const { degToRad } = MathUtils;

function rig({ straight = true, mirror = false, fps = 60 } = {}) {
  const settings = DEFAULTS(), filter = new ArmFilter();
  Object.assign(settings.arms, { straight, depth: 1, smoothing: 0.55 });
  settings.tracking.mirror = mirror;
  const image = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
  const world = Array.from({ length: 33 }, () => new Vector3());
  world[13].set(0, 0.3, 0);
  world[15].set(0, 0.6, 0);
  let sample = 0;
  const step = (fresh = true) => {
    if (fresh) sample++;
    return filter.update(image, world, settings, 1 / fps, sample)[mirror ? 'right' : 'left'];
  };
  return { settings, image, world, step };
}

test('existing settings start straight, without losing the previous palm offset', () => {
  const old = mergeImported({ arms: { twistOffset: 45, handTwist: true } });
  expect(old.arms.straight).toBe(true);
  expect(old.arms.twistOffset).toBe(45);
  expect(mergeImported({ arms: { straight: false } }).arms.straight).toBe(false);
});

test('straight arms follow the wrist, ignoring flipped knuckles and an occluded elbow', () => {
  for (const mirror of [false, true]) {
    const { image, world, step, settings } = rig({ mirror });
    settings.arms.twistOffset = 45;
    world[15].set(0.3, 0.3, -0.3);
    const start = step().q.clone();
    image[13].visibility = 0;
    for (let i = 0; i < 60; i++) {
      world[19].set(0.05 * (-1) ** i, 0, 0.01);
      const arm = step();
      expect(arm.seen).toBe(true);
      expect(arm.q.angleTo(start)).toBeLessThan(1e-6);
      expect(arm.qe.w).toBe(1);
    }
    const expected = new Vector3(mirror ? -1 : 1, -1, 1).normalize();
    expect(down.clone().applyQuaternion(start).distanceTo(expected)).toBeLessThan(1e-6);
  }
});

test('a single bad wrist frame is rejected even on a high refresh display', () => {
  const { world, step } = rig({ fps: 144 });
  const start = step().q.clone();
  world[15].set(0.6, 0, 0);
  step();
  for (let i = 0; i < 12; i++) expect(step(false).q.angleTo(start)).toBeLessThan(1e-6);
  world[15].set(0, 0.6, 0);
  expect(step().q.angleTo(start)).toBeLessThan(1e-6);
  world[15].set(0.6, 0, 0);
  step();
  expect(step().q.angleTo(start)).toBeGreaterThan(0.01);
});

test('one recovered wrist cannot confirm its own jump across multiple body frames', () => {
  for (const straight of [true, false]) {
    const { image, world, step } = rig({ straight });
    const angle = arm => (straight ? arm.q : arm.qe).angleTo(new Quaternion());
    step();
    image[15].assistedAt = 50;
    if (straight) world[15].set(0.6, 0, 0);
    else world[15].set(0, 0.3, -0.3);
    for (let i = 0; i < 4; i++) expect(angle(step())).toBeLessThan(1e-6);
    image[15].assistedAt = 100;
    expect(angle(step())).toBeGreaterThan(0.01);
  }
});

test('overhead sweeps stay continuous through the vertical singularity at 30, 60 and 144 Hz', () => {
  for (const fps of [30, 60, 144]) {
    const { step, world, settings } = rig({ fps });
    settings.arms.smoothing = 0;
    let prev;
    for (let i = -fps; i <= fps; i++) {
      const t = i / fps;
      world[15].set(t * 0.4, -0.5, 0.002 * Math.sin(i));
      const q = step().q;
      expect(q.length()).toBeCloseTo(1, 5);
      if (prev) expect(prev.angleTo(q)).toBeLessThanOrEqual(10 / fps + 1e-6);
      prev = q.clone();
    }
  }
});

test('hinged tracking only bends forward and respects the configured limit on both sides', () => {
  for (const mirror of [false, true]) {
    const { world, step, settings } = rig({ straight: false, mirror });
    settings.arms.maxBend = 80;
    world[15].set(0, 0.12, -0.15);
    const arm = step();
    expect(arm.qe.angleTo(new Quaternion())).toBeCloseTo(degToRad(80), 5);
    expect(down.clone().applyQuaternion(arm.qe).z).toBeGreaterThan(0.9);
    for (let i = 0; i < 120; i++) {
      world[15].set(Math.sin(i) * 0.001, 0.3, 0.25);
      world[19].set(Math.sin(i), 0.1, Math.cos(i));
      step();
      expect(arm.qe.x).toBeLessThanOrEqual(0);
      expect(Math.hypot(arm.qe.y, arm.qe.z)).toBe(0);
      expect(arm.qe.angleTo(new Quaternion())).toBeLessThanOrEqual(degToRad(80) + 1e-6);
    }
    expect(arm.qe.angleTo(new Quaternion())).toBeLessThan(0.001);
  }
});

test('hinge responds to a confirmed bend without waiting for more camera samples', () => {
  const { step, world } = rig({ straight: false });
  step();
  world[15].set(0, 0.3, -0.3);
  step();
  expect(step(false).qe.w).toBe(1);
  step();
  for (let i = 0; i < 20; i++) step(false);
  expect(step(false).qe.angleTo(new Quaternion())).toBeGreaterThan(1.45);
});

test('invalid coordinates, dropout and reacquisition do not poison the filter', () => {
  const { step, world } = rig();
  const arm = step();
  for (let i = 0; i < 30; i++) step();
  world[15].x = NaN;
  world[13].z = Infinity;
  for (let i = 0; i < 3; i++) step();
  expect(arm.w).toBeGreaterThan(0.98);
  for (let i = 0; i < 140; i++) step();
  expect(arm.w).toBeLessThan(0.01);
  world[15].set(0.4, 0, -0.3);
  step();
  expect(arm.q.length()).toBeCloseTo(1, 5);
  expect(arm.seen).toBe(true);
  expect(arm.w).toBeLessThan(0.2);
});

test('slow sweep stays smooth without accumulating camera lag; still hands reject jitter', () => {
  for (const [camera, render] of [[15, 60], [30, 60], [30, 144], [60, 60]]) {
    const { image, world, settings } = rig(), filter = new ArmFilter();
    const noise = [], lag = [], ripple = [], wave = [];
    let last = 0;
    for (let frame = 0; frame < 6 * render; frame++) {
      const now = frame / render;
      const sample = Math.floor(now * camera + 1e-5), time = sample / camera;
      const angle = time < 2 ? 0.025 * Math.sin(sample * 2.7) + 0.01 * Math.sin(sample * 1.1)
        : time < 4 ? time - 2 : 1 + 0.8 * Math.cos((time - 4) * 5.5);
      world[15].set(Math.sin(angle) * 0.55, Math.cos(angle) * 0.55, 0);
      const { q } = filter.update(image, world, settings, 1 / render, sample, now * 1000, time * 1000).left;
      const actual = 2 * Math.atan2(q.z, q.w);
      if (now > 0.5 && now < 2) noise.push(actual);
      if (now > 2.5 && now < 3.96) {
        lag.push((now - 2 - actual) * 1000); // 1 radian per second
        ripple.push((actual - last) * render - 1);
      }
      if (now > 4.5) wave.push(actual - 1 - 0.8 * Math.cos((now - 4) * 5.5));
      last = actual;
    }
    const rms = values => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);
    expect(rms(noise)).toBeLessThan(0.003);
    expect(rms(lag)).toBeLessThan(60);
    expect(rms(ripple)).toBeLessThan(0.2);
    expect(rms(wave)).toBeLessThan(0.11);
  }
});

test('slow deliberate arm movements stay responsive even with noisy measurements', () => {
  for (const response of ['adaptive', 'classic']) {
    for (const speed of [0.15, 0.3, 0.5]) {
      const { image, world, settings } = rig();
      const filter = new ArmFilter();
      settings.tracking.response = response;
      let squaredLag = 0;
      // A 30 Hz webcam and 60 Hz render loop. Start with jitter, then sweep.
      for (let frame = 0; frame < 210; frame++) {
        const sample = Math.floor(frame / 2);
        const t = frame / 60, captured = sample / 30;
        const noise = 0.025 * Math.sin(sample * 2.7) + 0.01 * Math.sin(sample * 1.1);
        const angle = captured < 2 ? noise : (captured - 2) * speed + noise * 0.4;
        world[15].set(0.55 * Math.sin(angle), 0.55 * Math.cos(angle), 0);
        const { q } = filter.update(image, world, settings, 1 / 60, sample, t * 1000, captured * 1000).left;
        if (frame >= 150) squaredLag += (t - 2 - 2 * Math.atan2(q.z, q.w) / speed) ** 2;
      }
      expect(Math.sqrt(squaredLag / 60)).toBeLessThan(0.07);
    }
  }
});

test('an isolated smaller wrist jump at rest needs a second camera measurement', () => {
  const { world, step } = rig();
  const start = step().q.clone();
  world[15].set(0.4, 0.4, 0);
  step();
  for (let i = 0; i < 6; i++) expect(step(false).q.angleTo(start)).toBeLessThan(1e-6);
  expect(step().q.angleTo(start)).toBeGreaterThan(0.01);
});

test('wrist loss and reacquisition blend into the visible elbow without snapping', () => {
  for (const fps of [30, 60, 144]) {
    const { image, world, settings } = rig();
    const filter = new ArmFilter();
    world[15].set(Math.sin(0.95) * 0.5, Math.cos(0.95) * 0.5, 0);
    let last = 0, peak = 0;
    for (let i = 0; i < fps * 3; i++) {
      const t = i / fps, sample = Math.floor(t * 30 + 1e-5);
      image[15].visibility = t >= 1 && t < 2 ? 0 : 1;
      const arm = filter.update(image, world, settings, 1 / fps, sample, t * 1000, sample * 1000 / 30).left;
      const angle = 2 * Math.atan2(arm.q.z, arm.q.w);
      if (i) peak = Math.max(peak, Math.abs(angle - last) * fps);
      if (i === fps * 2 - 1) expect(Math.abs(angle)).toBeLessThan(0.01);
      last = angle;
    }
    expect(last).toBeCloseTo(0.95, 2);
    expect(peak).toBeLessThan(8);
  }
});

test('fast real sweeps are not mistaken for successive outliers at low body FPS', () => {
  for (const hz of [10, 12, 15, 30]) {
    const { image, world, settings } = rig();
    const filter = new ArmFilter();
    let angle;
    for (let frame = 0; frame <= 78; frame++) {
      const t = frame / 60, n = Math.floor(t * hz);
      const target = Math.max(0, n / hz - 1) * 9;
      world[15].set(0.55 * Math.sin(target), 0.55 * Math.cos(target), 0);
      const { q } = filter.update(image, world, settings, 1 / 60, n, t * 1000, n * 1000 / hz).left;
      angle = 2 * Math.atan2(q.z, q.w);
    }
    expect(angle).toBeGreaterThan(1.9);
  }
});
