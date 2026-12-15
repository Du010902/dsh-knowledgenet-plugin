import assert from "node:assert/strict";
import { test } from "node:test";

import { trimConnection } from "../src/client/space-connectors.ts";
import { freeBasis, quatFromAxisAngle } from "../src/client/trackball.ts";
import { NEAR_PLANE, projectPoint } from "../src/vendor/upstream/graph3d/camera.ts";

const front = freeBasis({ angle: 0, pitch: 0, distance: 0 }, [0, 0, 0]);

function trim(a, b, basis, focal, startGap, endGap) {
  // 仅写入中间这条边，前一条和后一条边的顶点应保持原值。
  const out = new Float32Array(18).fill(-17);
  const pose = { angle: NaN, scale: NaN };
  const arrow = trimConnection(out, 6, a, b, basis, focal, NEAR_PLANE, startGap, endGap, pose);
  assert.ok(out.subarray(0, 6).every((value) => value === -17));
  assert.ok(out.subarray(12).every((value) => value === -17));
  assert.ok(out.every(Number.isFinite));
  return { arrow, pose, start: [...out.subarray(6, 9)], end: [...out.subarray(9, 12)] };
}

function close(actual, expected, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) < tolerance, `实际 ${actual}，期望 ${expected} ± ${tolerance}`);
}

/** 用渲染器的投影复核写入 Float32 顶点缓冲区后的两个端点。 */
function checkProjection(a, b, basis, height, startGap, endGap) {
  const viewport = { width: height * 1.5, height };
  const fov = 50;
  const focal = height / (2 * Math.tan(fov * Math.PI / 360));
  const { arrow, pose, start, end } = trim(a, b, basis, focal, startGap, endGap);
  assert.equal(arrow, true);
  const [from, to, lineStart, lineEnd] = [a, b, start, end].map((point) => {
    const projected = projectPoint(point, basis, viewport, fov);
    assert.ok(projected);
    return projected;
  });
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const ux = (to.x - from.x) / length;
  const uy = (to.y - from.y) / length;
  close(lineStart.x, from.x + ux * startGap);
  close(lineStart.y, from.y + uy * startGap);
  close(lineEnd.x, to.x - ux * endGap);
  close(lineEnd.y, to.y - uy * endGap);
  close(lineStart.depth / from.depth, 1, 1e-5);
  close(lineEnd.depth / to.depth, 1, 1e-5);
  // 箭头默认尖端朝局部 +Y，绕 Z 旋转后再换算到屏幕向下的 Y 轴。
  close(-Math.sin(pose.angle), ux, 1e-9);
  close(-Math.cos(pose.angle), uy, 1e-9);
  close(pose.scale * to.scale, 1, 1e-9);
}

test("连线两端独立按像素留白，不同深度、窗口高度、起止方向都保持间隙", () => {
  const a = [-2, 1, -10];
  const b = [60, -90, -300];
  for (const height of [240, 720, 1440]) {
    checkProjection(a, b, front, height, 8.5, 13);
    checkProjection(b, a, front, height, 13, 8.5);
  }
});

test("重叠节点与不足 1 像素的线段收拢到起点，短线保留线身且隐藏箭头", () => {
  const a = [0, 0, -512];
  for (const length of [0, 4, 16, 16.75, 17, 25.75, 26]) {
    const b = [length, 0, -512]; // 焦距等于深度，1 世界单位对应 1 像素。
    const result = trim(a, b, front, 512, 8, 8);
    assert.equal(result.arrow, length >= 26);
    assert.deepEqual(result.start, length < 17 ? a : [8, 0, -512]);
    assert.deepEqual(result.end, length < 17 ? a : [length - 8, 0, -512]);
  }
  const samePixel = trim([1, 2, -8], [2, 4, -16], front, 512, 0, 0);
  assert.equal(samePixel.arrow, false);
  assert.deepEqual(samePixel.start, samePixel.end);
});

test("端点位于近裁剪面或后方时保留原始三维线段供 GPU 裁剪，不生成箭头", () => {
  const visible = [2, 1, -4];
  const behind = [-1, 0, 1];
  const near = [0, 0, -NEAR_PLANE];
  for (const [a, b] of [[near, visible], [visible, near], [behind, visible], [visible, behind], [near, behind]]) {
    const result = trim(a, b, front, 512, 9, 11);
    assert.equal(result.arrow, false);
    assert.deepEqual(result.start, a.map(Math.fround));
    assert.deepEqual(result.end, b.map(Math.fround));
  }
  const unmeasured = trim(visible, [1, 1, -2], front, 0, 9, 11);
  assert.equal(unmeasured.arrow, false);
  assert.deepEqual(unmeasured.start, visible);
  assert.deepEqual(unmeasured.end, [1, 1, -2]);
});

test("任意俯仰和滚转下，接近裁剪面的节点连到远处时箭头方向与大小稳定", () => {
  for (let i = 0; i < 32; i++) {
    const angle = (i * Math.PI) / 16;
    const q = quatFromAxisAngle([1, -2, 3], angle);
    const basis = freeBasis({ q, distance: 0.5 }, [0.35, -0.52, 0.83]);
    const point = (x, y, depth) => basis.position.map((value, axis) =>
      value + depth * (basis.forward[axis] + x * basis.right[axis] + y * basis.up[axis]));
    const a = point(0.1, -0.05, NEAR_PLANE + 0.0001);
    const b = point(0.1 + 0.22 * Math.sin(angle), -0.05 + 0.22 * Math.cos(angle), 10_000);
    checkProjection(a, b, basis, 800, 8, 11.25);
    checkProjection(b, a, basis, 800, 11.25, 8);
  }
});
