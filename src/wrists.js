// The hand model's 3D points are relative to the wrist. Use its image location
// and the body model's scale and depth instead of mixing the two 3D spaces.
const finite = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
const valid3D = p => finite(p) && Number.isFinite(p.z);
const inside = p => finite(p) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
const visible = (p, min) => inside(p) && p.visibility >= min;
const distance = (a, b, aspect) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);

// At most two hands. Check both assignments, including leaving a side unmatched.
function match(costs) {
  let best = Infinity, pair = [-1, -1];
  for (let l = -1; l < costs[0].length; l++) {
    for (let r = -1; r < costs[1].length; r++) {
      if (l === r && r >= 0) continue;
      const cost = (costs[0][l] ?? 1.4) + (costs[1][r] ?? 1.4);
      if (cost < best) { best = cost; pair = [l, r]; }
    }
  }
  return pair;
}

export class WristAssist {
  history = [null, null];

  // Keep the hand detector warm when the body model needs no help. Increase
  // cadence before a wrist reaches the visibility cutoff or edge of the frame.
  interval(image, min) {
    if (!image) return 160;
    for (const i of [15, 16]) {
      const p = image[i];
      if (!visible(p, min + 0.1) || p.assistedAt != null ||
          p.x < 0.08 || p.x > 0.92 || p.y < 0.08 || p.y > 0.92) return 48;
    }
    return 160;
  }

  recover(image, world, hands, aspect, min, now, handTime) {
    if (!finite(image?.[11]) || !finite(image[12]) || !valid3D(world?.[11]) || !valid3D(world[12])) return;
    const projected = distance(image[11], image[12], aspect);
    const width = Math.hypot(world[11].x - world[12].x, world[11].y - world[12].y);
    if (!(aspect > 0 && projected > 0.075 && projected < 2 && width > 0.09 && width < 0.75)) return;
    const scale = width / projected;
    // Turning sideways shortens the visible shoulder line, not the arms.
    // Use the 3D span for reach checks only. Keep the 2D conversion unchanged.
    const span = Math.min(2 * projected, Math.hypot(width, world[11].z - world[12].z) / scale);
    const measured = [0, 1].map(side => visible(image[15 + side], min) && valid3D(world[15 + side]));
    for (let side = 0; side < 2; side++) {
      if (measured[side]) this.history[side] = {
        point: image[15 + side], z: world[15 + side].z - world[11 + side].z, time: now, depthTime: now,
      };
    }
    if (!hands.length || measured.every(Boolean) || !(Math.abs(now - handTime) <= 100)) return;
    const costs = [0, 1].map(side => hands.map(hand => {
      const shoulder = image[11 + side], elbow = image[13 + side], wrist = image[15 + side];
      const p = hand.wrist;
      if (measured[side] || !visible(shoulder, min) || !inside(p)) return Infinity;
      if (measured[1 - side] && distance(image[16 - side], p, aspect) < span * 0.23) return Infinity;
      const reach = distance(shoulder, p, aspect) / span;
      const fromElbow = visible(elbow, min) ? distance(elbow, p, aspect) / span : null;
      if (reach > 2.1 || (fromElbow != null && fromElbow > 1.25)) return Infinity;
      const last = this.history[side];
      const prior = last && now - last.time < 240 ? distance(last.point, p, aspect) / span : Infinity;
      const estimate = inside(wrist) ? distance(wrist, p, aspect) / span : Infinity;
      const agrees = hand.label === (side ? 'Right' : 'Left') && hand.score > 0.7;
      // Track crossings by proximity. Handedness is only a secondary cue.
      const evidence = Math.min(prior, estimate + 0.15);
      if (evidence > 0.72 && !(agrees && fromElbow != null)) return Infinity;
      return Math.min(evidence, 1) + 0.22 * (fromElbow ?? reach) + (agrees ? 0 : 0.12);
    }));

    match(costs).forEach((index, side) => {
      if (index < 0) return;
      const p = hands[index].wrist, shoulder = image[11 + side], origin = world[11 + side];
      const last = this.history[side];
      // Repeated 2D detections cannot refresh the last measured 3D depth.
      const age = now - (last?.depthTime ?? -Infinity);
      const z = (last?.z ?? 0) * Math.max(0, Math.min(1, (450 - age) / 300));
      const x = (p.x - shoulder.x) * aspect * scale, y = (p.y - shoulder.y) * scale;
      if (Math.hypot(x, y, z) > 0.85) return;
      image[15 + side] = { x: p.x, y: p.y, visibility: 1, assistedAt: handTime };
      world[15 + side] = { x: origin.x + x, y: origin.y + y, z: origin.z + z };
      this.history[side] = { point: p, z: last?.z, depthTime: last?.depthTime, time: handTime };
    });
  }
}
