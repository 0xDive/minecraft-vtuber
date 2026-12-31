import { expect, test } from 'bun:test';
import { WristAssist } from '../src/wrists.js';
import { FaceTracker } from '../src/tracking.js';

const hand = (x, y, label = 'Left') => ({ wrist: { x, y }, label, score: 0.9 });
function pose() {
  const image = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
  const world = image.map(() => ({ x: 0, y: 0, z: 0 }));
  for (const [side, sign] of [[0, 1], [1, -1]]) {
    image[11 + side].x += sign * 0.15;
    image[13 + side].x += sign * 0.2;
    image[15 + side].x += sign * 0.25;
    world[11 + side].x = sign * 0.18;
    world[15 + side].z = -0.15;
  }
  return { image, world };
}

test('recovery keeps measured wrists intact and restores recent depth at the correct aspect ratio', () => {
  const assist = new WristAssist(), { image, world } = pose();
  const intact = image[15];
  assist.recover(image, world, [hand(0.7, 0.4)], 1.5, 0.6, 100, 95);
  expect(image[15]).toBe(intact);
  image[15].visibility = 0.1;
  assist.recover(image, world, [hand(0.7, 0.4)], 1.5, 0.6, 150, 145);
  expect(image[15].assistedAt).toBe(145);
  expect(world[15].x).toBeCloseTo(0.24);
  expect(world[15].y).toBeCloseTo(-0.08);
  expect(world[15].z).toBeCloseTo(-0.15);
  expect(image[16].assistedAt).toBeUndefined();
});

test('assisted wrists keep a fast cadence without preserving stale body depth', () => {
  const assist = new WristAssist(), { image, world } = pose();
  assist.recover(image, world, [], 1, 0.6, 0, 0);
  const slow = assist.interval(image, 0.6);
  for (const time of [100, 200, 300, 400, 500]) {
    image[15] = { x: 0.7, y: 0.4, visibility: 0.2 };
    expect(assist.interval(image, 0.6)).toBeLessThan(slow);
    assist.recover(image, world, [hand(0.7, 0.4)], 1, 0.6, time, time);
    expect(assist.interval(image, 0.6)).toBeLessThan(slow);
    if (time === 300) expect(world[15].z).toBeCloseTo(-0.075);
  }
  expect(world[15].z).toBe(0);
});

test('one detected hand cannot take over both wrists or steal the other visible wrist', () => {
  const { image, world } = pose();
  image[15].visibility = 0.2;
  const assist = new WristAssist();
  assist.recover(image, world, [hand(0.26, 0.5)], 1, 0.6, 30, 25);
  expect(image[15].assistedAt).toBeUndefined();
  image[16].visibility = 0.2;
  assist.recover(image, world, [hand(0.7, 0.4)], 1, 0.6, 60, 55);
  expect(image.filter(p => p.assistedAt != null)).toHaveLength(1);
});

test('crossed arms are assigned by continuity when hand labels flip', () => {
  const { image, world } = pose(), assist = new WristAssist();
  image[15].x = 0.39;
  image[16].x = 0.61;
  image[13].x = 0.55;
  image[14].x = 0.45;
  assist.recover(image, world, [], 1.5, 0.6, 10, 0);
  image[15] = { x: 0.5, y: 0.5, visibility: 0 };
  image[16] = { ...image[15] };
  assist.recover(image, world, [hand(0.62, 0.5), hand(0.38, 0.5, 'Right')], 1.5, 0.6, 40, 35);
  expect(image[15].x).toBe(0.38);
  expect(image[16].x).toBe(0.62);
});

test('stale hands, impossible reach and missing shoulders do not fabricate wrist positions', () => {
  const { image, world } = pose(), assist = new WristAssist();
  image[15].visibility = 0;
  assist.recover(image, world, [hand(0.75, 0.45)], 1, 0.6, 200, 10);
  assist.recover(image, world, [hand(0.02, 0.01)], 1, 0.6, 210, 205);
  image[11].visibility = 0;
  assist.recover(image, world, [hand(0.75, 0.45)], 1, 0.6, 220, 210);
  expect(image[15].visibility).toBe(0);
});

test('hand model failure leaves face and body tracking active', async () => {
  const t = new FaceTracker({});
  t.stream = {};
  t.face = { delegate: 'GPU' };
  t.body = { delegate: 'GPU' };
  t.handTask = { submit: async () => { throw new Error('test'); }, close() {} };
  let warning;
  t.onHandError = e => { warning = e.message; };
  await t.capture(t.handTask, false);
  expect(t.handTask).toBeNull();
  expect(t.faceDelegate).toBe('GPU');
  expect(t.poseDelegate).toBe('GPU');
  expect(warning).toBe('test');
});

test('a stalled body worker releases the last pose', () => {
  const t = new FaceTracker({ requestVideoFrameCallback() {} });
  t.bodyTime = performance.now() - 500;
  Object.assign(t, { poseImage: [], poseWorld: [] });
  t.poll(false, true);
  expect(t.poseImage).toBeNull();
  expect(t.poseWorld).toBeNull();
});

test('a turned torso does not shorten wrist reach or change the projected scale', () => {
  const { image, world } = pose(), assist = new WristAssist();
  Object.assign(world[11], { x: 0.08, z: 0.16 });
  Object.assign(world[12], { x: -0.08, z: -0.16 });
  image[11].x = 0.56; image[12].x = 0.44;
  image[13].x = 0.70;
  image[15] = { x: 0.84, y: 0.5, visibility: 0 };
  assist.recover(image, world, [hand(0.86, 0.5)], 1, 0.6, 25, 20);
  expect(image[15].assistedAt).toBe(20);
  expect(world[15].x - world[11].x).toBeCloseTo(0.4);
});
