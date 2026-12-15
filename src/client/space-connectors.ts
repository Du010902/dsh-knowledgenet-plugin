import type { CameraBasis } from "../vendor/upstream/graph3d/types.ts";

type Point = readonly [number, number, number];

export interface ArrowPose {
  angle: number;
  scale: number;
}

/** Write the visible part of a highlighted connection into the GPU buffer.
 * Trim in screen pixels at each end's own depth so direction and clearance
 * are stable while rotating. Leave near-plane clipping to the renderer. */
export function trimConnection(
  out: Float32Array, offset: number, a: Point, b: Point, basis: CameraBasis,
  focalPx: number, near: number, startGap: number, endGap: number, pose: ArrowPose,
): boolean {
  const { position, right, up, forward } = basis;
  const ax = a[0] - position[0], ay = a[1] - position[1], az = a[2] - position[2];
  const bx = b[0] - position[0], by = b[1] - position[1], bz = b[2] - position[2];
  const da = ax * forward[0] + ay * forward[1] + az * forward[2];
  const db = bx * forward[0] + by * forward[1] + bz * forward[2];
  if (da <= near || db <= near || focalPx <= 0) {
    out.set(a, offset);
    out.set(b, offset + 3);
    return false;
  }

  const x = bx / db - ax / da, y = by / db - ay / da, z = bz / db - az / da;
  const dx = x * right[0] + y * right[1] + z * right[2];
  const dy = x * up[0] + y * up[1] + z * up[2];
  const length = Math.hypot(dx, dy);
  const room = length * focalPx - startGap - endGap;
  if (room < 1) {
    // Never draw a reversed line when the two circles touch.
    out.set(a, offset);
    out.set(a, offset + 3);
    return false;
  }
  const scale = db / focalPx;
  const start = (startGap * da) / focalPx;
  const end = endGap * scale;
  for (const i of [0, 1, 2] as const) {
    const direction = (right[i] * dx + up[i] * dy) / length;
    out[offset + i] = a[i] + start * direction;
    out[offset + i + 3] = b[i] - end * direction;
  }
  if (room < 10) return false;
  pose.angle = -Math.atan2(dx, dy);
  pose.scale = scale;
  return true;
}
