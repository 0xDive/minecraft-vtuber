import * as THREE from 'three';
import { WristAssist } from './wrists.js';
import { VisionTask } from './vision-task.js';

export class FaceTracker {
  constructor(video) {
    this.video = video;
    this.poseTick = this.bodySeq = 0;
    this.bodyFps = this._bodyFrames = 0;
    this.clearHands();
    this.visibility = 0.6;
    this.stream = null;
    this.lastVideoTime = -1;
    this.raw = null;          // latest measurement
    this.landmarks = null;    // latest face landmarks (normalised image coords)
    this.lastLandmarks = null;
    this.seq = 0;             // increments for every processed video frame
    this.bodyEvery = 1;       // run the body tracker every Nth frame
    this.faceMs = 0; this.poseMs = 0;   // smoothed cost of each tracker, milliseconds
    this.poseImage = null;    // latest pose landmarks, normalised image coords (+ visibility)
    this.poseWorld = null;    // latest pose landmarks, metres, hip-centred
    this.lastSeen = 0;
    this.fps = 0;
    this._frames = 0; this._fpsT = performance.now();
    this._m = new THREE.Matrix4();
    this._e = new THREE.Euler();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
  }

  async init(cpu = false) {
    this.ready = false;
    this.cpu = cpu;
    this.face?.close();
    this.face = new VisionTask('face', cpu);
    await this.face.init();
    this.ready = true;
  }

  get faceDelegate() { return this.face?.delegate; }
  get poseDelegate() { return this.body?.delegate; }

  async setHands(enabled) {
    if (enabled && this.handTask) return;
    this.handTask?.close();
    this.handTask = null;
    this.clearHands();
    if (!enabled) return;
    const task = this.handTask = new VisionTask('hands', this.cpu);
    try { await task.init(); }
    catch (e) {
      if (task !== this.handTask) return;
      this.setHands(false);
      this.onHandError?.(e);
    }
  }

  clearHands() {
    this.wrists = new WristAssist();
    this.hands = [];
    this.handTime = this.lastHandRequest = -Infinity;
    this.handMs = 0;
  }

  async setPose(quality) {
    if (!quality) this.setHands(false);
    if (this.body?.kind === quality && this.poseDelegate) return;
    this.body?.close();
    this.body = null;
    this.poseImage = this.poseWorld = null;
    this.poseTick = this.bodyFps = this._bodyFrames = this.poseMs = 0;
    if (!quality) return;
    const body = this.body = new VisionTask(quality, this.cpu);
    try { await body.init(); }
    catch (e) {
      if (body !== this.body) return;
      this.body = null;
      body.close();
      throw e;
    }
  }

  /** opts: { fps: 30 | 60, res: '480p' | '720p' } */
  async start(deviceId, opts = {}) {
    this.stop();
    const [w, h] = opts.res === '720p' ? [1280, 720] : [640, 480];
    this.stream = await navigator.mediaDevices.getUserMedia({
      // No camera chosen: ask for the front one (some phones default to the back). A preference, so webcams without one still work.
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, facingMode: deviceId ? undefined : 'user', width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: opts.fps || 30 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    // Windows (or another app) can switch the camera off under us, e.g. when a fullscreen
    // game takes over. Report it so the app can reconnect. (Our own stop() doesn't fire this.)
    const stream = this.stream;
    stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (this.stream === stream) this.onEnded?.(); });
    // Browsers may pause a video nobody can see; the tracker still needs its frames.
    this.video.onpause = () => { if (this.stream === stream) this.video.play().catch(() => {}); };
    // A live video's currentTime keeps advancing between frames, so it can't tell us
    // when a *new* webcam frame arrived. requestVideoFrameCallback can.
    this.preview = false;
    if (this.video.requestVideoFrameCallback) {
      const onFrame = () => {
        if (this.stream !== stream) return;           // camera restarted/stopped
        if (!document.hidden && this.lastVideoTime !== this.video.currentTime) this.dispatch(this.preview);
        this.video.requestVideoFrameCallback(onFrame);
      };
      this.video.requestVideoFrameCallback(onFrame);
    }
    this._bodyFrames = this._frames = this.fps = this.bodyFps = 0;
    this._fpsT = performance.now();
  }

  stop() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    this.video.srcObject = null;
    this.frame?.close?.();
    this.frame = null;
    this.fresh = false;
    this.face?.discard();
    this.body?.discard();
    this.handTask?.discard();
    this.clearHands();
    this.lastVideoTime = -1;
    this.raw = null;
    this.landmarks = this.lastLandmarks = null;
    this.poseImage = this.poseWorld = null;
  }

  get running() { return !!this.stream; }

  /** What the webcam actually delivers (it may ignore what we asked for). */
  get cameraInfo() {
    const s = this.stream?.getVideoTracks()[0]?.getSettings();
    return s ? { fps: s.frameRate, width: s.width, height: s.height } : null;
  }

  static async cameras() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput');
  }

  poll(hidden, preview) {
    // A stalled detector must not pin the avatar in the last raised-arm pose.
    if (performance.now() - this.bodyTime > 350) this.poseImage = this.poseWorld = null;
    this.preview = preview && !hidden;
    const v = this.video;
    // Hidden windows can lose video callbacks entirely. Keep the timer fallback.
    if ((hidden || !v.requestVideoFrameCallback) && v.currentTime !== this.lastVideoTime) {
      this.dispatch(this.preview);
    }
    const fresh = this.fresh;
    this.fresh = false;
    return fresh;
  }

  dispatch(preview) {
    if (!this.ready || !this.stream || this.video.readyState < 2) return;
    this.lastVideoTime = this.video.currentTime;
    this.capture(this.face, preview);
    if (this.poseDelegate && ++this.poseTick >= this.bodyEvery) {
      this.poseTick = 0;
      this.capture(this.body, false);
    }
    // Bound the extra model's load independently of the face/body cadence.
    const now = performance.now();
    if (this.poseDelegate && this.handTask?.delegate && !this.handTask.busy &&
        now - this.lastHandRequest >= this.wrists.interval(this.poseImage, this.visibility)) {
      this.lastHandRequest = now;
      this.capture(this.handTask, false);
    }
  }

  async capture(task, preview) {
    if (task.busy) { task.waiting = true; return; }
    task.busy = true;
    const stream = this.stream, sampledAt = performance.now();
    try {
      const res = await task.submit(this.video, preview);
      if (!res) return;
      if (this.stream !== stream || (task !== this.face && task !== this.body && task !== this.handTask)) {
        res.frame?.close?.();
        return;
      }
      if (task === this.handTask) {
        this.handTime = sampledAt;
        this.hands = res.hands;
        this.handMs += (res.ms - this.handMs) * 0.15;
      } else if (task === this.body) {
        this.bodySeq++;
        this.bodyTime = sampledAt;
        if (this.handTask) {
          this.wrists.recover(res.image, res.world, this.hands,
            this.video.videoWidth / this.video.videoHeight, this.visibility, sampledAt, this.handTime);
        }
        this._bodyFrames++;
        this.poseImage = res.image;
        this.poseWorld = res.world;
        this.poseMs += (res.ms - this.poseMs) * 0.1;
      } else {
        this.frame?.close?.();
        this.frame = res.frame;
        this.fresh = true;
        this.faceMs += (res.ms - this.faceMs) * 0.1;
        this.measure(res);
      }
    } catch (e) {
      if (task === this.handTask) {
        this.setHands(false);
        this.onHandError?.(e);
      } else if (task === this.body) {
        await this.setPose(null);
        this.onBodyError?.(e);
      } else if (task === this.face && this.stream === stream) this.onError?.(e);
    } finally {
      task.busy = false;
      if (task.waiting && this.stream && !task.closed) {
        task.waiting = false;
        this.capture(task, task === this.face && this.preview);
      }
    }
  }

  measure(res) {
    this._frames++;
    const now = performance.now();
    const elapsed = now - this._fpsT;
    if (elapsed >= 1000) {
      this.fps = this._frames * 1000 / elapsed;
      this.bodyFps = this._bodyFrames * 1000 / elapsed;
      this._frames = this._bodyFrames = 0;
      this._fpsT = now;
    }

    this.seq++;
    this.landmarks = res.landmarks;
    if (this.landmarks) this.lastLandmarks = this.landmarks;
    if (!res.matrix) { this.raw = null; return; }
    this._m.fromArray(res.matrix);
    this._m.decompose(this._p, this._q, this._s);
    this._e.setFromQuaternion(this._q, 'YXZ');
    const bs = res.scores;
    const b = (name) => bs[name] ?? 0;
    this.raw = {
      yaw: this._e.y, pitch: this._e.x, roll: this._e.z,
      x: this._p.x, y: this._p.y, z: this._p.z,            // centimetres-ish, camera space
      blinkL: bs.eyeBlinkLeft ?? 0, blinkR: bs.eyeBlinkRight ?? 0,  // subject's own left/right
      jaw: bs.jawOpen ?? 0,
      // For the designed face (facerig.js). + = towards the subject's own left / up / raised / smiling.
      gazeX: (b('eyeLookOutLeft') + b('eyeLookInRight') - b('eyeLookInLeft') - b('eyeLookOutRight')) / 2,
      gazeY: (b('eyeLookUpLeft') + b('eyeLookUpRight') - b('eyeLookDownLeft') - b('eyeLookDownRight')) / 2,
      // The same for each eye alone (accessibility: one-eye tracking).
      gazeLX: b('eyeLookOutLeft') - b('eyeLookInLeft'), gazeLY: b('eyeLookUpLeft') - b('eyeLookDownLeft'),
      gazeRX: b('eyeLookInRight') - b('eyeLookOutRight'), gazeRY: b('eyeLookUpRight') - b('eyeLookDownRight'),
      browL: (b('browInnerUp') + b('browOuterUpLeft')) / 2 - b('browDownLeft'),
      browR: (b('browInnerUp') + b('browOuterUpRight')) / 2 - b('browDownRight'),
      smile: (b('mouthSmileLeft') + b('mouthSmileRight') - b('mouthFrownLeft') - b('mouthFrownRight')) / 2,
    };
    this.lastSeen = now;
    return true;
  }
}

// Designed-face values (pose.expr), in avatar space: gx + = towards the viewer's right, gy + = up,
// brows + = raised, smile + = smiling (- = frowning), lids 0 = open .. 1 = shut. L / R = the avatar's own eyes.
const NO_EXPR = { gx: 0, gy: 0, browL: 0, browR: 0, smile: 0, lidL: 0, lidR: 0 };

/**
 * For someone with one eye: v (a measurement or the calibrated neutral) with both eyes read from
 * that one. eye: 'left' | 'right' (your own) | '' for both. The other eye is ignored.
 */
function eyeValues(v, eye) {
  if (eye !== 'left' && eye !== 'right') return v;
  const e = eye === 'left' ? 'L' : 'R';
  // ?? : a calibration saved before one-eye tracking only has the two-eye gaze.
  return { ...v, blinkL: v[`blink${e}`], blinkR: v[`blink${e}`], gazeX: v[`gaze${e}X`] ?? v.gazeX, gazeY: v[`gaze${e}Y`] ?? v.gazeY };
}

/** Turns raw tracker output into a smoothed avatar pose. */
export class PoseFilter {
  constructor() {
    this.pose = { headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, blinkL: false, blinkR: false, mouthLevel: 0, talk: 0, t: 0, lost: false, expr: { ...NO_EXPR } };
    this.reset();
  }

  /** Forget the held pose (e.g. when the webcam is switched off). */
  reset() {
    this.held = null;       // last good target pose, kept while the face is lost
    this.lostSince = 0;
    this.expression = null;
    this.suspectPose = null;
    this.lastRaw = null; this.lastRawT = 0; this.suspect = 0; this.rejected = false; this.lastSeq = -1;
  }

  update(raw, settings, dt, now, seq = 0) {
    const tr = settings.tracking;
    const p = this.pose;
    p.t += dt;

    // At extreme angles MediaPipe sometimes returns one or two wildly wrong poses
    // just before losing the face. Ignore sudden jumps unless they persist.
    if (raw && seq !== this.lastSeq) {
      this.lastSeq = seq;
      const prev = this.lastRaw;
      const jump = prev && now - this.lastRawT < 400 &&
        Math.max(Math.abs(raw.yaw - prev.yaw), Math.abs(raw.pitch - prev.pitch), Math.abs(raw.roll - prev.roll)) > 0.6;
      // Two consistent measurements confirm a fast turn. Ignore isolated spikes.
      const confirmed = this.suspectPose && ['yaw', 'pitch', 'roll'].every(axis =>
        Math.abs(raw[axis] - this.suspectPose[axis]) < 0.22);
      this.suspectPose = jump && !confirmed ? raw : null;
      if (jump && !confirmed && this.suspect < 3) { this.suspect++; this.rejected = true; }
      else { this.suspect = 0; this.rejected = false; this.lastRaw = raw; this.lastRawT = now; }
    }
    const eye = settings.accessibility?.oneEye;
    // A missed detection or a rejected head spike should not flash the eyes,
    // eyebrows and jaw back to neutral for a single camera frame.
    this.expression = raw && !this.rejected ? raw : now - this.lastRawT <= 90 ? this.lastRaw : null;
    const good = this.expression && eyeValues(this.expression, eye);

    let target, returning = false, exprTarget = NO_EXPR;
    if (good) {
      const n = eyeValues(tr.neutral, eye), k = tr.headSensitivity, m = tr.mirror ? -1 : 1;
      const clamp = (v, a) => Math.max(-a, Math.min(a, v));
      target = {
        headYaw: clamp((good.yaw - n.yaw) * k * m, 1.3),
        headPitch: clamp((good.pitch - n.pitch) * k * (tr.pitchInvert ? -1 : 1), 0.9),
        headRoll: clamp((good.roll - n.roll) * k * m, 0.8),
        lean: clamp(-(good.x - n.x) * 0.012 * tr.lean * m, 0.35),
      };
      this.held = target;
      this.lostSince = 0;
      p.lost = false;
      // Close immediately, reopen a little below the threshold to avoid chatter.
      const th = tr.blinkThreshold;
      let L = good.blinkL, R = good.blinkR;
      if (!tr.winks) L = R = (L + R) / 2;
      if (tr.mirror) [L, R] = [R, L];
      const closed = (v, wasClosed) => tr.detectBlinks && v > th - (wasClosed ? Math.min(0.06, th * 0.2) : 0);
      p.blinkL = closed(L, p.blinkL); p.blinkR = closed(R, p.blinkR);
      // Designed face: relative to the calibrated face, scaled so a clear expression reaches about 1.
      const c = (v) => clamp(v, 1);
      // Eyelids: open at rest (calibrated, else just under the threshold), shut at the blink threshold.
      const lid = (v, rest) => {
        const open = Math.min(th - 0.05, Math.max(th - 0.25, rest == null ? th - 0.15 : rest + 0.05));
        return tr.detectBlinks ? Math.max(0, Math.min(1, (v - open) / (th - open))) : 0;
      };
      let lidL = lid(good.blinkL, n.blinkL), lidR = lid(good.blinkR, n.blinkR);
      if (!tr.winks) lidL = lidR = (lidL + lidR) / 2;
      let browL = c((good.browL - (n.browL || 0)) * 2.5), browR = c((good.browR - (n.browR || 0)) * 2.5);
      if (tr.mirror) { [lidL, lidR] = [lidR, lidL]; [browL, browR] = [browR, browL]; }
      exprTarget = {
        gx: c((good.gazeX - (n.gazeX || 0)) * 2 * m), gy: c((good.gazeY - (n.gazeY || 0)) * 2),
        smile: c((good.smile - (n.smile || 0)) * 2), browL, browR, lidL, lidR,
      };
    } else {
      // Face lost: stay where we were (optionally drift back to centre after a while).
      if (!this.lostSince) this.lostSince = now;
      p.lost = !!this.held;
      p.blinkL = p.blinkR = false;
      const ret = tr.returnAfter;
      if (this.held && (ret <= 0 || now - this.lostSince < ret * 1000)) target = this.held;
      else { target = { headYaw: 0, headPitch: 0, headRoll: 0, lean: 0 }; returning = !!this.held; }
    }

    // Frame-rate independent exponential smoothing, plus a turn-speed limit
    // so the head can never snap across in a single frame.
    const sm = Math.min(0.97, tr.smoothing);
    const maxStep = tr.maxSpeed * dt;
    for (const key of ['headYaw', 'headPitch', 'headRoll', 'lean']) {
      // Dampen tiny fluctuations near rest and catch up quickly on deliberate turns.
      const delta = target[key] - p[key];
      const motion = Math.min(1, Math.abs(delta) / (key === 'lean' ? 0.045 : 0.16));
      const rate = returning ? 6 : tr.response === 'classic' ? 30 : 26 + 30 * motion;
      const step = delta * (1 - Math.pow(returning ? Math.max(0.35, sm) : sm, dt * rate));
      const lim = key === 'lean' ? maxStep * 0.5 : maxStep;
      p[key] += Math.max(-lim, Math.min(lim, step));
    }
    const ke = 1 - Math.exp(-dt / 0.04);   // light smoothing: expressions should feel instant
    for (const key in NO_EXPR) p.expr[key] += (exprTarget[key] - p.expr[key]) * ke;
    return p;
  }
}
