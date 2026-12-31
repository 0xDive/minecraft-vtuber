// New channels are scalar angles in radians. A missing channel in an old
// recording or an older controller's packets represents the neutral pose.
export const bodyAxes = [
  'hipYaw', 'spinePitch', 'spineRoll',
  'leftThigh', 'leftSpread', 'leftKnee', 'rightThigh', 'rightSpread', 'rightKnee',
];

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const deadband = (x, radius) => Math.sign(x) * Math.max(0, Math.abs(x) - radius);

function point(image, world, i, min) {
  const p = image?.[i], v = world?.[i];
  if (!v || !(p?.visibility >= min && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)) return null;
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) ? v : null;
}

// MediaPipe world coordinates have Y down and Z away from the viewer.
// Measure in the body's own frame before mirroring or applying calibration.
export function bodyAngles(image, world, min) {
  const l = point(image, world, 23, min), r = point(image, world, 24, min);
  if (!l || !r) return null;
  const dx = l.x - r.x, dz = l.z - r.z;
  const width = Math.hypot(dx, dz);
  if (dx <= 0.035 || width < 0.1 || width > 0.55) return null;
  const yaw = Math.atan2(dz, dx);
  const a = point(image, world, 11, min), b = point(image, world, 12, min);
  if (!a || !b) return { yaw };
  const x = (a.x + b.x - l.x - r.x) * 0.5;
  const y = (l.y + r.y - a.y - b.y) * 0.5;
  const z = (l.z + r.z - a.z - b.z) * 0.5;
  if (y < 0.16 || Math.hypot(x, y, z) > 0.9) return { yaw };
  const forward = x * Math.sin(yaw) + z * Math.cos(yaw);
  const lateral = x * Math.cos(yaw) - z * Math.sin(yaw);
  return { yaw, pitch: Math.atan2(forward, y), roll: Math.atan2(-lateral, Math.hypot(y, forward)) };
}

function legAngles(image, world, offset, min, yaw) {
  const hip = point(image, world, 23 + offset, min);
  const knee = point(image, world, 25 + offset, min);
  const foot = point(image, world, 27 + offset, min);
  if (!hip || !knee || !foot) return null;
  const thigh = Math.hypot(knee.x - hip.x, knee.y - hip.y, knee.z - hip.z);
  const shin = Math.hypot(foot.x - knee.x, foot.y - knee.y, foot.z - knee.z);
  if (Math.min(thigh, shin) < 0.16 || Math.max(thigh, shin) > 0.8 || foot.y <= hip.y) return null;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const x = knee.x - hip.x, down = knee.y - hip.y, z = hip.z - knee.z;
  const side = x * c - z * s, forward = x * s + z * c;
  const pitch = Math.atan2(-forward, down);
  const spread = Math.atan2(side, Math.hypot(down, forward));
  // Project shin onto the sagittal plane. Sideways noise cannot bend the knee.
  const lower = Math.atan2((foot.z - knee.z) * c - (foot.x - knee.x) * s, foot.y - knee.y);
  if (Math.abs(pitch) > 2.1 || Math.abs(spread) > 1.2) return null;
  return {
    thigh: clamp(deadband(pitch, 0.045), -1.65, 0.65),
    spread: clamp(deadband(spread, 0.04), -0.75, 0.75),
    knee: clamp(lower - pitch - 0.075, 0, 1.95),
  };
}

// A single implausible measurement must not be confirmed by rendering it
// multiple times. During a dropout hold briefly, then ease towards rest.
export class MotionAxis {
  value = 0;
  target = 0;
  missing = 0;

  update(input, sample, dt, smoothing, fallback = 0) {
    if (input == null) {
      this.pending = null;
      this.missing += dt;
      if (this.missing < 0.12) return this.value;
      this.target = fallback;
    } else {
      this.missing = 0;
      if (Math.abs(input - this.target) > 0.48) {
        const continuing = this.pending != null && (input - this.pending) * (this.pending - this.target) > 0;
        if (this.pending == null || Math.abs(input - this.pending) > (continuing ? 0.75 : 0.28)) {
          this.pending = input;
          this.sample = sample;
        }
        if (sample != null && sample === this.sample) return this.value;
      }
      this.pending = null;
      this.target = input;
    }
    const error = this.target - this.value;
    const rate = input == null ? 6 : (1 - smoothing) * 18 + 3 + Math.min(14, Math.abs(error) * 40);
    const step = 5 * Math.min(dt, 1 / 30);
    this.value += clamp(error * (1 - Math.exp(-dt * rate)), -step, step);
    return this.value;
  }
}

export class BodyFilter {
  axes = Object.fromEntries(bodyAxes.map(key => [key, new MotionAxis()]));
  legsSeen = 0;

  apply(pose, image, world, settings, dt, sample) {
    const { body, arms, tracking } = settings;
    const sign = tracking.mirror ? -1 : 1;
    const neutral = tracking.neutral.body;
    const hips = (body.enabled || body.legs) ? bodyAngles(image, world, arms.minVisibility) : null;
    const smooth = clamp(body.smoothing, 0, 1);
    const update = (key, value, fallback) => {
      pose[key] = this.axes[key].update(value, sample, dt, smooth, fallback);
    };
    // shoulderYaw is an offset from head-follow, not the full heading.
    // Reconstruct that heading for seated users whose hips are out of frame.
    const torsoYaw = image && arms.shoulders ? (pose.shoulderYaw || 0) + (pose.headYaw || 0) * tracking.bodyFollow : 0;
    const yaw = hips && body.enabled ? deadband(hips.yaw - (neutral?.yaw || 0), 0.035) * sign : null;
    const turn = body.enabled ? body.turn : 0;
    update('hipYaw', yaw == null ? null : clamp(yaw * turn, -1.32, 1.32), torsoYaw * turn * 0.65);
    const spine = body.enabled && hips?.pitch != null;
    const pitch = spine ? deadband(hips.pitch - (neutral?.pitch || 0), 0.06) : 0;
    const roll = spine ? deadband(hips.roll - (neutral?.roll || 0), 0.035) * sign : 0;
    update('spinePitch', spine ? clamp(pitch * body.tilt, -0.4, 0.85) : null);
    // Replace part of the existing face/shoulder lean rather than adding it twice.
    const existing = (pose.lean || 0) + (pose.shoulderRoll || 0) + (pose.headRoll || 0) * tracking.bodyFollow * 0.15;
    update('spineRoll', spine ? clamp(roll - existing, -0.55, 0.55) * body.tilt : null);

    this.legsSeen = 0;
    for (const side of ['left', 'right']) {
      const offset = (side === 'left') !== tracking.mirror ? 0 : 1;
      const leg = body.legs && hips ? legAngles(image, world, offset, arms.minVisibility, hips.yaw) : null;
      if (leg) this.legsSeen++;
      update(side + 'Thigh', leg?.thigh);
      update(side + 'Spread', leg ? leg.spread * sign : null);
      update(side + 'Knee', leg?.knee);
    }
  }
}

// Preset gestures and live arm compensation must use the same torso rotation.
export function torsoRotation(euler, pose, follow) {
  return euler.set(pose.spinePitch || 0, pose.headYaw * follow + (pose.shoulderYaw || 0),
    pose.lean + pose.headRoll * 0.15 * follow + (pose.shoulderRoll || 0) + (pose.spineRoll || 0), 'YXZ');
}
