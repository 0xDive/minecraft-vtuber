import { test, expect } from 'bun:test';
import { BodyFilter, bodyAngles, bodyAxes } from '../src/body.js';
import { DEFAULTS, mergeImported } from '../src/settings.js';
import { PosePlayback } from '../src/playback.js';
import { poseMoved } from '../src/relay.js';

function setup(mirror = false, yaw = 0.7) {
  const settings = DEFAULTS(), filter = new BodyFilter();
  settings.body.legs = true;
  settings.tracking.mirror = mirror;
  const image = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const pos = (x, y, z) => ({ x: c * x + s * z, y: -y, z: s * x - c * z });
  const world = [];
  for (const offset of [0, 1]) {
    const sign = offset ? -1 : 1;
    world[11 + offset] = pos(0.2 * sign - 0.1, 0.5, 0.2);
    world[23 + offset] = pos(0.12 * sign, 0, 0);
    world[25 + offset] = pos(0.18 * sign, offset ? -0.4 : -0.24, offset ? 0 : 0.32);
    world[27 + offset] = pos(0.19 * sign, offset ? -0.8 : -0.63, offset ? 0 : 0.27);
  }
  const pose = { headYaw: 0, headRoll: 0, lean: 0 };
  let sample = 0;
  const run = (frames = 120, fresh = true) => {
    for (let i = 0; i < frames; i++) {
      if (fresh && i % 2 === 0) sample++;
      filter.apply(pose, image, world, settings, 1 / 60, sample);
    }
    return pose;
  };
  return { image, world, filter, settings, run, pos };
}

test('world-space turns preserve local leg angles and mirror left and right', () => {
  const a = setup().run(), b = setup(true).run(), front = setup(false, 0).run();
  expect(a.hipYaw).toBeGreaterThan(0.5);
  expect(a.spinePitch).toBeGreaterThan(0.2);
  expect(a.spineRoll).toBeGreaterThan(0.08);
  expect(a.leftThigh).toBeLessThan(-0.7);
  expect(a.leftKnee).toBeGreaterThan(0.9);
  expect(a.rightKnee).toBe(0);
  expect(b.hipYaw).toBeCloseTo(-a.hipYaw);
  expect(b.spineRoll).toBeCloseTo(-a.spineRoll);
  expect(b.spinePitch).toBeCloseTo(a.spinePitch);
  expect(b.rightSpread).toBeCloseTo(-a.leftSpread);
  expect(b.rightKnee).toBeCloseTo(a.leftKnee);
  expect(front.leftThigh).toBeCloseTo(a.leftThigh);
  expect(front.leftKnee).toBeCloseTo(a.leftKnee);
});

test('calibration is unmirrored and independent of arm visibility', () => {
  const { run, settings, image, world } = setup(true);
  settings.arms.enabled = false;
  settings.tracking.neutral.body = bodyAngles(image, world, settings.arms.minVisibility);
  for (const mirror of [true, false]) {
    settings.tracking.mirror = mirror;
    const pose = run();
    expect(pose.spinePitch).toBe(0);
    expect(pose.spineRoll).toBe(0);
    expect(pose.hipYaw).toBe(0);
    expect(Math.max(pose.leftKnee, pose.rightKnee)).toBeGreaterThan(0.9);
  }
});

test('dropouts hold briefly then return only the missing leg to rest', () => {
  const { run, image, world, filter } = setup();
  const knee = run().leftKnee;
  image[27].y = 1.1;
  expect(run(5).leftKnee).toBeCloseTo(knee, 6);
  const p = run();
  expect(filter.legsSeen).toBe(1);
  expect(p.leftKnee).toBeLessThan(0.001);
  expect(p.hipYaw).toBeGreaterThan(0.5);
  world[23].x = NaN;
  run();
  expect(filter.legsSeen).toBe(0);
  for (const key of bodyAxes) expect(Math.abs(p[key])).toBeLessThan(0.001);
});

test('a single measurement cannot confirm a jump or bend knees backwards', () => {
  const { run, world, pos } = setup();
  expect(run(1).leftKnee).toBe(0);
  expect(run(20, false).leftKnee).toBe(0);
  expect(run().leftKnee).toBeGreaterThan(0.9);
  world[25] = pos(0.12, -0.4, 0);
  world[27] = pos(0.12, -0.6, 0.34);
  expect(run().leftKnee).toBeCloseTo(0, 4);
});

test('legs are opt-in and saved opt-outs keep body detection disabled', () => {
  expect(mergeImported({ arms: { enabled: false } }).body.enabled).toBe(false);
  expect(DEFAULTS().body.legs).toBe(false);
  const { run, settings, filter } = setup();
  settings.body.legs = false;
  expect(run().leftKnee).toBe(0);
  expect(filter.legsSeen).toBe(0);
});

test('overlays interpolate body channels and accept old packets without legs', () => {
  const player = new PosePlayback();
  const still = { sent: 100 }, raised = { sent: 120, leftKnee: 1, spinePitch: 0.4 };
  expect(poseMoved(still, raised)).toBe(true);
  expect(poseMoved(still, { leftKnee: 0.8 })).toBe(true);
  player.push(still, 200);
  player.push(raised, 220);
  expect(player.update(230, 1 / 60, 20).leftKnee).toBeCloseTo(0.5);
  expect(player.pose.spinePitch).toBeCloseTo(0.2);
  player.push({ sent: 140 }, 240);
  expect(player.update(245, 1 / 60, 0).leftKnee).toBe(0);
});

test('seated fallback follows the displayed torso, not the inverse head compensation', () => {
  const { settings, image, world, filter } = setup();
  image[23].visibility = image[24].visibility = 0;
  const pose = { headYaw: 1, shoulderYaw: -0.2, lean: 0, headRoll: 0 };
  for (let frame = 0; frame < 120; frame++) filter.apply(pose, image, world, settings, 1 / 60, frame);
  expect(pose.hipYaw).toBeGreaterThan(0);
  expect(pose.hipYaw).toBeLessThan(0.1);
  expect(filter.legsSeen).toBe(0);
  expect(pose.spinePitch).toBe(0);
});
