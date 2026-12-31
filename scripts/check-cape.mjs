// bun scripts/check-cape.mjs: cape formats are recognised, and big 2:1 photos are never capes.
import assert from 'node:assert/strict';
import { capeScale } from '../src/cape.js';

assert.equal(capeScale(64, 32), 1, 'vanilla');
assert.equal(capeScale(128, 64), 2, 'HD vanilla');
assert.equal(capeScale(1024, 512), 16, 'largest HD cape');
assert.equal(capeScale(46, 22), 1, 'OptiFine');
assert.equal(capeScale(92, 44), 2, 'HD OptiFine');
assert.equal(capeScale(22, 17), 1, 'cape only');
assert.equal(capeScale(1920, 960), 0, 'wide banner: too big');
assert.equal(capeScale(4096, 2048), 0, '360° panorama: too big');
assert.equal(capeScale(1920, 1080), 0, 'photo');
assert.equal(capeScale(64, 64), 0, 'skin');
assert.equal(capeScale(0, 0), 0, 'empty');
console.log('ok: cape sizes');
