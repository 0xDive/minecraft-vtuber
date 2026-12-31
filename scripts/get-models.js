// Download tracking models on first install for offline use.
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://storage.googleapis.com/mediapipe-models';
const MODELS = {
  'face_landmarker.task': `${BASE}/face_landmarker/face_landmarker/float16/1/face_landmarker.task`,
  'pose_landmarker_lite.task': `${BASE}/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`,
  'pose_landmarker_full.task': `${BASE}/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task`,
  'hand_landmarker.task': `${BASE}/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
};
const DIR = path.join(import.meta.dir, '..', 'models');

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  for (const [name, url] of Object.entries(MODELS)) {
    const file = path.join(DIR, name);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) { console.log(`have ${name}`); continue; }
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
      await Bun.write(file + '.tmp', res);
      fs.renameSync(file + '.tmp', file);
      console.log(`got ${name}`);
    } catch (e) {
      if (name !== 'hand_landmarker.task') throw e;
      console.warn('Wrist assist unavailable. Run bun install when online to retry.', e.message);
    }
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
