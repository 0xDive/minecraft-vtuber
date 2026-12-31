import { FaceLandmarker, HandLandmarker, PoseLandmarker, FilesetResolver } from '/vendor/@mediapipe/tasks-vision/vision_bundle.mjs';

// Offline app: the models (models/*.task, bundled by `bun install`) and the engine come
// from the app itself, never from the internet.
const FACE_MODEL = '/models/face_landmarker.task';
const POSE_MODEL = (q) => `/models/pose_landmarker_${q}.task`;
const WASM = '/vendor/@mediapipe/tasks-vision/wasm';

/**
 * The tracking engine (~10 MB of WebAssembly), downloaded once per page and shared. Without this
 * every tracker (face, body, a CPU fallback, each change of body-tracker quality) fetches it
 * again, and private windows and phones often don't cache a file this big, so each fetch
 * is a full download.
 */
async function shareWasm(fileset) {
  if (typeof fileset?.wasmBinaryPath !== 'string' || fileset.wasmBinaryPath.startsWith('blob:')) return fileset;
  try {
    const res = await fetch(fileset.wasmBinaryPath);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = new Blob([await res.arrayBuffer()], { type: 'application/wasm' });
    return { ...fileset, wasmBinaryPath: URL.createObjectURL(blob) };
  } catch (e) {
    console.warn('Could not preload the tracking engine; each tracker will load it', e);
    return fileset;
  }
}

let shared;
export function visionFiles() {
  return shared ||= FilesetResolver.forVisionTasks(WASM).then(shareWasm);
}

// Each worker owns exactly one model. Only the WASM download is shared.
export class VisionEngine {
  async init(fileset, kind, cpu) {
    this.face = kind === 'face';
    this.hands = kind === 'hands';
    const model = this.face ? FACE_MODEL : this.hands ? '/models/hand_landmarker.task' : POSE_MODEL(kind);
    const task = this.face ? FaceLandmarker : this.hands ? HandLandmarker : PoseLandmarker;
    const options = this.face ? {
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    } : this.hands ? {
      numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.45,
    } : { numPoses: 1, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 };
    const load = delegate => task.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: model, delegate }, runningMode: 'VIDEO', ...options,
    });
    if (!cpu) {
      try {
        this.model = await load('GPU');
        return 'GPU';
      } catch (e) { console.warn(kind, 'GPU delegate failed, using CPU', e); }
    }
    this.model = await load('CPU');
    return 'CPU';
  }

  detect(frame, ts, preview) {
    const start = performance.now();
    const res = this.model.detectForVideo(frame, ts);
    const ms = performance.now() - start;
    if (this.hands) {
      const hands = res.landmarks.map((points, i) => {
        const category = res.handedness[i]?.[0];
        return { wrist: points[0], label: category?.categoryName, score: category?.score };
      });
      return { hands, ms };
    }
    if (!this.face) return { ms, image: res.landmarks?.[0] ?? null, world: res.worldLandmarks?.[0] ?? null };
    return {
      ms,
      matrix: res.facialTransformationMatrixes?.[0]?.data,
      landmarks: preview ? res.faceLandmarks?.[0] : null,
      scores: Object.fromEntries((res.faceBlendshapes?.[0]?.categories ?? []).map(c => [c.categoryName, c.score])),
    };
  }
}
