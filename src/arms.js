// Arm rotations are in avatar space. The elbow, when enabled, is a single
// local hinge. No hand landmark can twist the mesh across the elbow seam.
import * as THREE from 'three';

const LEFT = { shoulder: 11, elbow: 13, wrist: 15, pinky: 17, index: 19 };
const RIGHT = { shoulder: 12, elbow: 14, wrist: 16, pinky: 18, index: 20 };
const DOWN = new THREE.Vector3(0, -1, 0);
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
const S = new THREE.Vector3(), E = new THREE.Vector3(), W = new THREE.Vector3();
const aim = new THREE.Vector3(), fore = new THREE.Vector3(), hand = new THREE.Vector3();
const tmp = new THREE.Vector3(), dir = new THREE.Vector3();
const swing = new THREE.Quaternion(), turn = new THREE.Quaternion(), target = new THREE.Quaternion();
const { clamp, degToRad, smoothstep } = THREE.MathUtils;

function armState() {
  return {
    q: new THREE.Quaternion(), qe: new THREE.Quaternion(), base: new THREE.Quaternion(),
    w: 0, seen: false, missing: 0, wristMissing: 0, twist: 0, bend: 0,
    velocity: new THREE.Vector3(), trend: new THREE.Vector3(), travel: 0, intermediate: new THREE.Quaternion(),
    lastAim: new THREE.Vector3(), lastBend: 0, pending: null,
  };
}

function valid(p) {
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function visible(image, i, threshold) {
  const p = image?.[i];
  return p && p.visibility >= threshold && p.x > -0.05 && p.x < 1.05 && p.y > -0.05 && p.y < 1.05;
}

// Approach small corrections gently but follow a deliberate gesture quickly.
// A long render stall must not let one bad measurement move the arm half a turn.
function step(error, smoothing, dt, speed) {
  const rate = 15 + 30 * smoothstep(Math.abs(error), 0.04, 0.45);
  const k = 1 - Math.pow(smoothing, dt * rate);
  const limit = speed * Math.min(dt, 1 / 30);
  return clamp(error * k, -limit, limit);
}

// Measure velocity once per camera frame. A signed angular velocity lets
// opposite jitter cancel, while a sustained movement opens up the filter.
function measureMotion(arm, sample, now, first) {
  if (!first && sample !== undefined && arm.sample === sample) return;
  const interval = (now - arm.measuredAt) / 1000;
  if (first || !(interval > 0 && interval < 0.18)) {
    arm.velocity.set(0, 0, 0);
    arm.trend.set(0, 0, 0);
    arm.travel = 0;
  } else {
    tmp.crossVectors(arm.lastAim, aim).divideScalar(interval).clampLength(0, 8);
    if (arm.velocity.lengthSq() > 1 && arm.velocity.dot(tmp) < 0) arm.velocity.multiplyScalar(0.25);
    arm.velocity.lerp(tmp, 1 - Math.exp(-interval * 18));
    // Estimate a sustained turn from filtered velocities. Raw frame-to-frame
    // displacements often alternate direction even during a slow sweep.
    const weight = 1 - Math.exp(-interval * 7);
    arm.trend.lerp(arm.velocity, weight);
    arm.travel += (arm.velocity.length() - arm.travel) * weight;
  }
  arm.sample = sample;
  arm.measuredAt = now;
}

function follow(arm, sm, dt, now, first, classic) {
  if (classic) {
    // Match the original single-stage response, retaining joint constraints.
    const distance = arm.q.angleTo(target);
    const k = 1 - Math.pow(sm, dt * 30 + 1e-4);
    if (first) arm.q.copy(target);
    else if (distance > 1e-6) arm.q.slerp(target, Math.min(k, 10 * Math.min(dt, 1 / 30) / distance));
    arm.intermediate.copy(arm.q);
    return;
  }
  const speed = arm.velocity.length();
  const moving = smoothstep(speed, 0.45, 1.55);
  // Fill the gap until the next sample. Never extrapolate far past a stop.
  if (moving && sm) {
    const age = Math.max(0, (now - arm.measuredAt) / 1000);
    const lead = Math.min(0.045, age + 0.012) * moving * Math.min(1, sm * 4) * (1 - smoothstep(age, 0.065, 0.13));
    target.premultiply(turn.setFromAxisAngle(tmp.copy(arm.velocity).normalize(), Math.min(0.11, lead * speed)));
  }
  if (first) {
    arm.intermediate.copy(target);
    arm.q.copy(target);
    return;
  }
  // Two short stages keep velocity continuous across low-rate camera updates.
  const response = Math.max(moving, smoothstep(arm.q.angleTo(target), 0.055, 0.27));
  // Even very slow movement deserves a quick response if the last samples
  // agree on the direction. Opposing noise adds to travel but cancels in velocity.
  const speedTrend = arm.trend.length();
  const consistency = speedTrend / Math.max(arm.travel, 0.001);
  const glide = smoothstep(consistency, 0.64, 0.92) * smoothstep(speedTrend, 0.045, 0.13);
  const k = 1 - Math.pow(sm, Math.max(17 + 91 * response, 17 + 43 * glide) * dt);
  arm.intermediate.slerp(target, k);
  const distance = arm.q.angleTo(arm.intermediate);
  if (distance > 1e-6) arm.q.slerp(arm.intermediate, Math.min(k, 10 * Math.min(dt, 1 / 30) / distance));
}

// A shortest rotation from DOWN becomes ambiguous directly overhead. Transport
// the previous frame along the new direction, then gently unwind away from UP.
function updateBase(arm, dt, first) {
  swing.setFromUnitVectors(DOWN, aim);
  if (first) { arm.base.copy(swing); return; }
  dir.copy(DOWN).applyQuaternion(arm.base);
  arm.base.premultiply(turn.setFromUnitVectors(dir, aim)).normalize();
  const unwind = 1 - smoothstep(aim.y, 0.55, 0.94);
  if (unwind > 0) arm.base.rotateTowards(swing, unwind * dt * 3);
}

function solve(arm, s, elbows, wrist, palm, offset, dt, sample, now, sampledAt, classic) {
  const sm = clamp(s.smoothing, 0, 0.97);
  const first = arm.w < 0.01;
  const toWrist = !elbows && s.aim !== 'elbow';
  const reach = wrist && (!toWrist || W.distanceToSquared(S) > 0.005);
  arm.wristMissing = reach ? 0 : arm.wristMissing + dt;

  // If the wrist passes the shoulder, its tiny displacement has no reliable
  // direction. Keep the last aim briefly, then use the visible elbow.
  aim.subVectors(E, S);
  if (toWrist) {
    if (reach) aim.subVectors(W, S);
    else if (!first && arm.wristMissing < 0.12) aim.copy(arm.lastAim);
  }
  if (aim.lengthSq() < 1e-6) return false;
  aim.normalize();

  // A single swapped joint should not pull a waving hand across the body.
  // Confirm big jumps on a second camera sample, never a repeated render.
  if (!first && arm.lastAim.dot(aim) < 0.35) {
    if (!arm.pending || arm.pending.dot(aim) < 0.8) {
      arm.pending = aim.clone();
      arm.pendingSample = sample;
      return true;
    }
    if (sample !== undefined && arm.pendingSample === sample) return true;
  }
  arm.pending = null;
  const source = toWrist && reach ? (arm.assistedAt != null ? 'hand' : 'wrist') : 'elbow';
  measureMotion(arm, sample, sampledAt, first || arm.missing > 0 || arm.source !== source);
  arm.source = source;
  arm.lastAim.copy(aim);
  updateBase(arm, dt, first);

  let twist = 0, bend = 0;
  if (palm) {
    // Ignore nearly axial or reversed knuckle lines, where the signed angle
    // can jump between -180 and +180 degrees on two adjacent frames.
    hand.applyQuaternion(turn.copy(arm.base).invert());
    const strength = smoothstep(Math.hypot(hand.x, hand.z), 0.25, 0.65);
    const angle = THREE.MathUtils.euclideanModulo(Math.atan2(hand.x, hand.z) + offset + Math.PI, 2 * Math.PI) - Math.PI;
    twist = clamp(angle * s.twistAmount, -0.65, 0.65) * strength * (1 - smoothstep(Math.abs(angle), 2.2, 2.9));
  }

  if (elbows && wrist && W.distanceToSquared(E) > 1e-6) {
    fore.subVectors(W, E).normalize().applyQuaternion(turn.copy(arm.base).invert());
    const flex = Math.acos(clamp(-fore.y, -1, 1));
    const plane = Math.atan2(fore.x, fore.z);
    // Near full extension the bend plane is noise. A backward wrist should
    // straighten the hinge instead of turning the entire upper arm inside out.
    const forward = 1 - smoothstep(Math.abs(plane), 1.85, 2.65);
    const weight = smoothstep(flex, 0.12, 0.52) * forward;
    twist += (clamp(plane, -1.65, 1.65) - twist) * weight;
    bend = Math.min(flex, degToRad(clamp(s.maxBend ?? 95, 0, 125))) * forward * smoothstep(flex, 0.05, 0.23);
  } else if (elbows && arm.wristMissing < 0.15) {
    bend = arm.bend;
    twist = arm.twist;
  }

  // Detect an implausible wrist jump even if the upper arm stayed still.
  if (!first && elbows && wrist && Math.abs(arm.lastBend - bend) > 1.15) {
    const bendSample = arm.assistedAt ?? sample;
    if (arm.pendingBend == null || Math.abs(arm.pendingBend - bend) > 0.45) {
      arm.pendingBend = bend;
      arm.bendSample = bendSample;
    } else if (bendSample === undefined || arm.bendSample !== bendSample) arm.pendingBend = null;
    if (arm.pendingBend != null) {
      bend = arm.bend;
      twist = arm.twist;
    }
  } else arm.pendingBend = null;
  if (arm.pendingBend == null) arm.lastBend = bend;

  arm.twist = first ? twist : arm.twist + step(twist - arm.twist, sm, dt, 5);
  target.copy(arm.base).multiply(turn.setFromAxisAngle(Y, arm.twist));
  follow(arm, sm, dt, now, first, classic);
  if (first) arm.bend = bend;
  else if (elbows && !wrist) arm.bend += (bend - arm.bend) * (1 - Math.exp(-dt * 4));
  else arm.bend += step(bend - arm.bend, sm, dt, 9);
  if (arm.bend < 0.0001) arm.bend = 0;
  arm.qe.setFromAxisAngle(X, -arm.bend);
  return true;
}

export class ArmFilter {
  constructor() { this.reset(); }
  reset() { this.arms = { left: armState(), right: armState() }; }

  update(image, world, settings, dt, sample, now = performance.now(), sampledAt = now) {
    const s = settings.arms, mirror = settings.tracking.mirror;
    const elbows = settings.model.elbows && !s.straight;
    const vec = (p, out, depth = s.depth) => out.set(mirror ? -p.x : p.x, -p.y, -p.z * depth);
    for (const side of ['left', 'right']) {
      const arm = this.arms[side];
      const src = (side === 'left') !== mirror ? LEFT : RIGHT;
      const threshold = arm.seen ? Math.max(0, s.minVisibility - 0.08) : s.minVisibility;
      const reliable = (i, confidence = threshold) => valid(world?.[i]) && visible(image, i, confidence);
      const wrist = reliable(src.wrist);
      const elbow = reliable(src.elbow);
      const needElbow = elbows || s.aim === 'elbow';
      arm.seen = !!(s.enabled && valid(world?.[src.shoulder]) && image?.[src.shoulder]?.visibility >= threshold &&
        (needElbow ? elbow : wrist || elbow));
      if (arm.seen) {
        vec(world[src.shoulder], S);
        if (elbow) vec(world[src.elbow], E); else E.copy(S);
        if (wrist) vec(world[src.wrist], W);
        arm.assistedAt = wrist ? image[src.wrist].assistedAt : undefined;
        const palm = !s.straight && s.handTwist && wrist && arm.assistedAt == null && reliable(src.index, 0.45) && reliable(src.pinky, 0.45) &&
          vec(world[src.index], hand, 1).sub(vec(world[src.pinky], tmp, 1)).lengthSq() > 0.0001;
        if (palm) hand.normalize();
        const offset = degToRad(s.twistOffset || 0) * (side === 'left' ? 1 : -1);
        // Several body frames can share one hand estimate. It is still one
        // measurement for velocity and for confirming a sudden change.
        const assistedAt = needElbow ? undefined : arm.assistedAt;
        arm.seen = solve(arm, s, elbows, wrist, palm, offset, dt, assistedAt ?? sample, now, assistedAt ?? sampledAt, settings.tracking.response === 'classic');
      }

      if (arm.seen) arm.missing = 0;
      else {
        arm.pending = arm.pendingBend = null;
        arm.missing += dt;
        if (s.enabled && arm.missing < 0.08) continue;
      }
      arm.w += ((arm.seen ? 1 : 0) - arm.w) * (1 - Math.exp(-dt * (arm.seen ? 10 : 3)));
    }
    return this.arms;
  }
}

// The shoulder line in camera space is independent of head turns and wrist visibility.
// Keep calibration unmirrored so switching the preview direction cannot invalidate it.
export function shoulderAngles(image, world, threshold) {
  const l = world?.[11], r = world?.[12];
  if (!l || !r) return null;
  for (const i of [11, 12]) {
    const p = image?.[i];
    if (!p || !(p.visibility >= threshold && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)) return null;
  }
  const dx = l.x - r.x, dy = r.y - l.y, dz = l.z - r.z;
  // Reject crossed shoulders and collapsed landmarks at extreme viewing angles.
  if (!(dx > 0.08 && Number.isFinite(dy) && Number.isFinite(dz))) return null;
  return { yaw: Math.atan2(dz, dx), roll: Math.atan2(dy, Math.hypot(dx, dz)) };
}

export class ShoulderFilter {
  yaw = 0;
  roll = 0;
  missing = 0;

  apply(pose, image, world, settings, dt) {
    const { tracking: tr, arms } = settings;
    const strength = arms.enabled && arms.shoulders;
    const sample = strength && shoulderAngles(image, world, arms.minVisibility);
    if (sample) {
      this.missing = 0;
      const n = tr.neutral.shoulders;
      const sign = tr.mirror ? -1 : 1;
      const yaw = THREE.MathUtils.clamp((sample.yaw - (n?.yaw || 0)) * sign, -0.85, 0.85);
      const roll = THREE.MathUtils.clamp((sample.roll - (n?.roll || 0)) * sign, -0.42, 0.42);
      // Offsets from the existing head-follow animation. Preserve lateral lean.
      const k = 1 - Math.exp(-dt * 11);
      this.yaw += ((yaw - pose.headYaw * tr.bodyFollow) * strength - this.yaw) * k;
      this.roll += ((roll - pose.headRoll * tr.bodyFollow * 0.15) * strength - this.roll) * k;
    } else if (!strength || (this.missing += dt) > 0.12) {
      this.yaw *= Math.exp(-dt * 6);
      this.roll *= Math.exp(-dt * 6);
    }
    pose.shoulderYaw = this.yaw;
    pose.shoulderRoll = this.roll;
  }
}
