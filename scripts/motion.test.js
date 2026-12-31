import { test, expect } from 'bun:test';
import { FaceTracker, PoseFilter } from '../src/tracking.js';
import { Quaternion, Vector3 } from 'three';
import { PosePlayback } from '../src/playback.js';
import { VisionTask } from '../src/vision-task.js';
import { ArmFilter, ShoulderFilter, shoulderAngles } from '../src/arms.js';
import { DEFAULTS } from '../src/settings.js';
import { brightness } from '../src/signals.js';

test('frame brightness averages pixel luminance independently of alpha', () => {
  expect(brightness([0, 0, 0, 255])).toBe(0);
  expect(brightness([255, 255, 255, 0, 0, 0, 0, 255])).toBeCloseTo(127.5);
  expect(brightness([0, 255, 0, 255])).toBeCloseTo(182.376);
});

const settings = DEFAULTS();
settings.tracking.mirror = false;
settings.arms.straight = false;
const rest = { yaw: 0, pitch: 0, roll: 0, x: 0, blinkL: 0, blinkR: 0, gazeX: 0, gazeY: 0, smile: 0, browL: 0, browR: 0 };

test('small jitter is damped while a real turn catches up quickly', () => {
  const step = yaw => new PoseFilter().update({ ...rest, yaw }, settings, 1 / 60, 16, 1).headYaw;
  const previous = 1 - Math.sqrt(settings.tracking.smoothing);
  expect(step(0.01)).toBeLessThan(0.01 * previous);
  expect(step(0.2)).toBeGreaterThan(0.2 * previous);
  expect(step(0.5)).toBeLessThanOrEqual(settings.tracking.maxSpeed / 60);
});

test('classic head smoothing keeps the same response across frame rates', () => {
  const classic = DEFAULTS();
  classic.tracking.response = 'classic';
  classic.tracking.mirror = false;
  for (const fps of [30, 60, 120]) {
    const filter = new PoseFilter();
    let pose;
    for (let frame = 1; frame <= fps / 30; frame++) {
      pose = filter.update({ ...rest, yaw: 0.1 }, classic, 1 / fps, frame * 1000 / fps, 1);
    }
    expect(pose.headYaw).toBeCloseTo(0.1 * (1 - classic.tracking.smoothing), 6);
  }
});

test('one spike is ignored and a second matching camera sample confirms a turn', () => {
  const filter = new PoseFilter();
  const step = (yaw, seq) => filter.update({ ...rest, yaw }, settings, 1 / 60, seq * 33, seq).headYaw;
  step(0, 1);
  expect(step(0.9, 2)).toBe(0);
  expect(step(0.9, 2)).toBe(0);
  expect(step(0, 3)).toBe(0);
  expect(step(0.9, 4)).toBe(0);
  expect(step(0.92, 5)).toBeGreaterThan(0);
});

test('arm confidence must recover before a lost arm is tracked again', () => {
  const f = new ArmFilter();
  const world = Array.from({ length: 33 }, (_, i) => ({ x: i / 33, y: 0, z: 0 }));
  const step = visibility => f.update(world.map(() => ({ x: 0.5, y: 0.5, visibility })), world, settings, 1 / 60).left.seen;
  expect([0.59, 0.62, 0.58, 0.4, 0.59, 0.65].map(step)).toEqual([false, true, true, false, false, true]);
});

test('a busy tracker skips frames and discards results from a stopped camera', async () => {
  const t = new FaceTracker({ readyState: 2, currentTime: 1 });
  t.ready = true;
  t.stream = { getTracks: () => [] };
  let release, calls = 0;
  t.face = new VisionTask('face', true);
  t.face.submit = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const pending = t.capture(t.face, false);
  t.poll(false, false);
  expect(calls).toBe(1);
  t.stop();
  release({ ms: 1 });
  await pending;
  expect(t.seq).toBe(0);
  expect(t.face.busy).toBe(false);
  expect(calls).toBe(1);
});

test('slow body inference cannot stall the face or build up a frame backlog', async () => {
  const t = new FaceTracker({ readyState: 2, currentTime: 0 });
  t.ready = true;
  t.stream = {};
  let release, calls = 0;
  t.face = { submit: async () => ({ ms: 4 }) };
  t.body = { delegate: 'GPU', submit: () => { calls++; return new Promise(r => { release = r; }); } };
  for (let i = 0; i < 10; i++) {
    t.dispatch(false);
    await Promise.resolve();
  }
  expect(t.seq).toBe(10);
  expect(calls).toBe(1);
  release({ ms: 100 });
  await Promise.resolve();
  expect(calls).toBe(2);
  release({ ms: 10 });
  await Promise.resolve();
  expect(calls).toBe(2);
});

function landmarks() {
  const image = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
  const world = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  world[11] = { x: 0.2, y: -0.1, z: 0.15 };
  world[12] = { x: -0.2, y: 0, z: 0 };
  return { image, world };
}

test('shoulders mirror, calibrate, hold through a dropout and fade out', () => {
  const { image, world } = landmarks();
  const s = DEFAULTS(), pose = { headYaw: 0, headRoll: 0 };
  const filter = new ShoulderFilter();
  const run = (n, points = image) => {
    for (let i = 0; i < n; i++) filter.apply(pose, points, world, s, 1 / 60);
  };
  s.tracking.mirror = false;
  run(90);
  const { shoulderYaw, shoulderRoll } = pose;
  expect(shoulderYaw).toBeGreaterThan(0.1);
  expect(shoulderRoll).toBeGreaterThan(0.1);
  s.tracking.mirror = true;
  run(90);
  expect(pose.shoulderYaw).toBeCloseTo(-shoulderYaw, 4);
  expect(pose.shoulderRoll).toBeCloseTo(-shoulderRoll, 4);
  run(5, null);
  expect(pose.shoulderYaw).toBeCloseTo(-shoulderYaw, 4);
  run(120, null);
  expect(pose.shoulderYaw).toBeCloseTo(0, 4);
  s.tracking.neutral.shoulders = shoulderAngles(image, world, s.arms.minVisibility);
  run(90);
  expect(pose.shoulderYaw).toBeCloseTo(0, 4);
  expect(pose.shoulderRoll).toBeCloseTo(0, 4);
});

test('visible elbow keeps driving the upper arm when the wrist leaves the frame', () => {
  const f = new ArmFilter(), { image, world } = landmarks();
  world[13] = { ...world[11], y: 0.2 };
  world[15] = { ...world[13], z: -0.2 };
  const step = () => f.update(image, world, settings, 1 / 60).left;
  const arm = step();
  const elbow = arm.qe.clone();
  image[15].visibility = 0;
  world[13] = { ...world[11], x: 0.5 };
  step();
  expect(arm.qe.angleTo(elbow)).toBeCloseTo(0, 5);
  for (let i = 0; i < 90; i++) step();
  expect(arm.seen).toBe(true);
  expect(new Vector3(0, -1, 0).applyQuaternion(arm.q).x).toBeCloseTo(1, 4);
  expect(arm.qe.angleTo(new Quaternion())).toBeLessThan(0.02);
});

test('playback compensates for clock offset and jitter, and interpolates rotations', () => {
  const player = new PosePlayback();
  const packet = (sent, x) => ({
    sent, headYaw: x, shoulderRoll: x / 2, blinkL: !!x, mouthLevel: x,
    expr: { smile: x }, arms: { left: { q: [0, x, 0, 1 - x], qe: [0, 0, 0, 1], w: 1 } },
  });
  player.push(packet(100, 0), 4000);
  player.push(packet(120, 1), 4028);
  const p = player.update(4030, 1 / 60, 20);
  expect(p.headYaw).toBeCloseTo(0.5, 2);
  expect(p.shoulderRoll).toBeCloseTo(0.25, 2);
  expect(p.expr.smile).toBeCloseTo(0.5, 2);
  expect(p.arms.left.q.y).toBeCloseTo(Math.SQRT1_2, 2);
  expect(player.update(4031, 1 / 60, 0).headYaw).toBe(1);
  player.update(4600, 1 / 60, 20);
  expect(p.mouthLevel).toBe(0);
  expect(p.blinkL).toBe(false);
  player.push(packet(1, 0), 5000);
  expect(player.update(5000, 1 / 60, 20).headYaw).toBe(0);
});

test('brief detection loss and noisy blink scores do not flicker the eyes or mouth', () => {
  const f = new PoseFilter();
  const closed = { ...rest, blinkL: 0.55, blinkR: 0.55, jaw: 0.4 };
  const frame = (r, ms) => f.update(r, settings, 1 / 60, ms, ms);
  expect(frame(closed, 100).blinkL).toBe(true);
  expect(frame({ ...closed, blinkL: 0.43, blinkR: 0.43 }, 133).blinkL).toBe(true);
  expect(frame(null, 166).blinkR).toBe(true);
  expect(f.expression.jaw).toBe(0.4);
  expect(frame(null, 240).blinkR).toBe(false);
  expect(f.expression).toBeNull();
  frame(closed, 300);
  f.reset();
  expect(frame(null, 310).blinkL).toBe(false);
});
