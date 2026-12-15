import assert from "node:assert/strict";
import { test } from "node:test";

import { pickClippedEdge } from "../src/client/edge-picking.ts";
import { InteriorNavigation } from "../src/client/interior-controller.ts";
import { projectPoint } from "../src/vendor/upstream/graph3d/camera.ts";

const viewport = { width: 800, height: 600 };
const bounds = { center: [0, 0, 0], radius: 300, min: [-300, -300, -300], max: [300, 300, 300] };
const edges = [{ from: 0, to: 1 }];

function events() {
  const handlers = new Map();
  return {
    addEventListener(type, handler) { handlers.set(type, handler); },
    removeEventListener(type) { handlers.delete(type); },
    emit(type, overrides = {}) {
      handlers.get(type)?.({
        target: this, button: 0, pointerId: 1, clientX: 400, clientY: 300, preventDefault() {}, ...overrides,
      });
    },
  };
}

function setup(t) {
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const frames = new Map();
  let serial = 0;
  globalThis.window = {
    ...events(), setTimeout, clearTimeout,
    requestAnimationFrame(callback) { frames.set(++serial, callback); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  globalThis.document = { ...events(), activeElement: { tagName: "SHADOW-HOST" } };
  const root = { activeElement: null };
  let capture = null;
  const element = {
    ...events(), dataset: {},
    getRootNode: () => root,
    focus() { root.activeElement = element; },
    getBoundingClientRect: () => ({ left: 0, top: 0, ...viewport }),
    setPointerCapture(id) { capture = id; },
    hasPointerCapture(id) { return capture === id; },
    releasePointerCapture() { capture = null; },
  };
  const calls = { projections: 0, camera: 0, hover: [], edge: [], select: [], menus: 0 };
  const nodes = [[-100, 0, 0], [100, 0, 0]];
  const project = (point) => projectPoint(point, navigation.basis(), viewport, 50);
  const navigation = new InteriorNavigation({
    element,
    initial: { target: [0, 0, 0], distance: 900, angle: 0, pitch: 0 },
    edgeLength: 40,
    getProjected() {
      calls.projections++;
      return nodes.map((node, index) => ({ index, id: "n" + index, visible: true, radius: 8, ...project(node) }));
    },
    getEdges: () => edges,
    onHover(index) { calls.hover.push(index); },
    onEdgeHover(index) { calls.edge.push(index); },
    onCameraChange() { calls.camera++; },
    onSelect(index) { calls.select.push(index); },
    onContextMenu() { calls.menus++; },
  });
  t.after(() => {
    navigation.dispose();
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  });
  navigation.setFrameContext(bounds, viewport);
  function paint() {
    const callbacks = Array.from(frames.values());
    frames.clear();
    for (const callback of callbacks) callback();
  }
  return { element, navigation, nodes, project, frames, paint, calls, root };
}

test("空间视图无论是否聚焦都不再拦截 F 或改变视角", (t) => {
  const { element, root, calls, navigation } = setup(t);
  const before = navigation.interiorSnapshot();
  const key = { code: "KeyF", key: "f", preventDefault() { assert.fail("F 要留给宿主"); } };
  element.focus();
  element.emit("keydown", key);
  window.emit("keydown", key);
  for (const modifier of ["repeat", "isComposing", "defaultPrevented", "ctrlKey", "altKey", "metaKey"]) {
    window.emit("keydown", { ...key, [modifier]: true });
  }
  window.emit("keydown", { ...key, keyCode: 229 });
  root.activeElement = { tagName: "INPUT" };
  window.emit("keydown", key);
  assert.equal(calls.camera, 0);
  assert.deepEqual(navigation.interiorSnapshot(), before);
});

test("画布上的按钮保留焦点，点击或右击图标不会误选或打开画布菜单", (t) => {
  const { element, calls, nodes, project, root } = setup(t);
  const button = root.activeElement = { tagName: "BUTTON" };
  const icon = { closest: (selector) => selector.includes("button") ? button : null };
  for (const type of ["pointerdown", "pointerup", "dblclick", "contextmenu"]) {
    element.emit(type, { target: icon, clientX: project(nodes[0]).x });
  }
  assert.equal(root.activeElement, button);
  assert.equal(calls.menus, 0);
  assert.deepEqual(calls.select, []);
  assert.equal(calls.projections, 0);
});

test("悬停每帧只测末点，拖动、移出与销毁都取消旧提示；点击立即命中", (t) => {
  const { element, nodes, project, navigation, calls, frames, paint } = setup(t);
  const node = { clientX: project(nodes[0]).x };
  for (let i = 0; i < 50; i++) element.emit("pointermove", node);
  element.emit("pointermove");
  assert.equal(frames.size, 1);
  assert.equal(calls.projections, 0);
  paint();
  assert.equal(calls.projections, 1);
  assert.deepEqual(calls.edge, [0]);
  element.emit("pointermove", node);
  element.emit("pointerdown", node);
  element.emit("pointerup", node);
  assert.deepEqual(calls.select, [0]);
  assert.deepEqual(calls.edge, [0, null]);
  assert.equal(frames.size, 0);
  element.emit("pointermove", node);
  paint();
  element.emit("pointermove");
  element.emit("pointerleave");
  assert.deepEqual(calls.hover, [0, null]);
  assert.equal(frames.size, 0);
  element.emit("pointermove", node);
  navigation.dispose();
  assert.equal(frames.size, 0);
});

test("名称优先于后方连线，绘制池复用标签也不会选错同名节点", t => {
  const { element, calls, paint } = setup(t);
  const target = { dataset: { knLabelId: "n1" } };
  element.emit("pointermove", { target });
  target.dataset.knLabelId = "n0";
  paint();
  assert.deepEqual(calls.hover, [1]);
  assert.deepEqual(calls.edge, []);
  element.emit("pointerdown", { target });
  target.dataset.knLabelId = "n1";
  element.emit("pointerup", { target });
  element.emit("contextmenu", { target });
  assert.deepEqual(calls.select, [0, 1]);
  assert.equal(calls.menus, 1);
  target.dataset.knLabelId = "removed";
  element.emit("pointerdown", { target });
  element.emit("pointerup", { target });
  assert.deepEqual(calls.select, [0, 1]);
});

test("按住名称越过拖动阈值只旋转，不会顺便选中或取消选择", t => {
  const { element, calls } = setup(t);
  element.emit("pointerdown", { target: { dataset: { knLabelId: "n0" } } });
  element.emit("pointermove", { clientX: 427 });
  assert.equal(element.dataset.dragging, "true");
  element.emit("pointerup", { clientX: 427 });
  assert.deepEqual(calls.select, []);
  assert.ok(calls.camera > 0);
});

for (const depth of [700, -250]) {
  test(`Shift 拖动深度 ${depth} 的节点时仍抓取旋转，阈值前的小位移不丢失`, (t) => {
    const { element, nodes, project, navigation } = setup(t);
    const before = navigation.interiorSnapshot();
    nodes[0] = [0, 0, depth];
    const { x, y } = project(nodes[0]);
    element.emit("pointerdown", { clientX: x, clientY: y, shiftKey: true });
    element.emit("pointermove", { clientX: x + 3, clientY: y });
    assert.equal(element.dataset.dragging, undefined);
    element.emit("pointermove", { clientX: x + 12, clientY: y - 10 });
    element.emit("pointermove", { clientX: x + 32, clientY: y + 20 });
    const actual = project(nodes[0]);
    assert.ok(Math.abs(actual.x - x - 32) < 1.5 && Math.abs(actual.y - y - 20) < 1.5);
    element.emit("pointerup", { clientX: x + 32, clientY: y + 20 });
    const after = navigation.interiorSnapshot();
    assert.deepEqual(after.eye, before.eye);
    assert.deepEqual(after.view, before.view);
    assert.notDeepEqual(after.scene, before.scene);
  });
}

test("多指互不抢占，失焦、取消和中途失去捕获都能结束拖动", (t) => {
  const { element, calls, navigation } = setup(t);
  for (const end of ["blur", "pointercancel", "lostpointercapture", "dispose"]) {
    element.emit("pointerdown", { shiftKey: true });
    element.emit("pointerdown", { pointerId: 2, isPrimary: false });
    element.emit("pointermove", { clientX: 430 });
    element.emit("pointercancel", { pointerId: 2 });
    element.emit("pointerleave");
    element.emit("lostpointercapture", { target: { tagName: "CANVAS" } });
    assert.ok(element.hasPointerCapture(1));
    if (end === "dispose") navigation.dispose();
    else if (end === "blur") window.emit("blur");
    else element.emit(end);
    assert.equal(element.dataset.dragging, undefined);
    assert.equal(element.hasPointerCapture(1), false);
    const changes = calls.camera;
    element.emit("pointermove", { clientX: 460 });
    element.emit("pointerup");
    assert.equal(calls.camera, changes);
    assert.deepEqual(calls.select, []);
  }
});

test("未越过拖动阈值就移出或松开位置突变，均不误选节点", (t) => {
  const { element, nodes, project, calls } = setup(t);
  const node = { clientX: project(nodes[0]).x };
  element.emit("pointerdown", node);
  element.emit("pointerleave");
  element.emit("pointerup", node);
  element.emit("pointerdown");
  element.emit("pointerup", node);
  assert.deepEqual(calls.select, []);
});

test("连线投影复用与逐边计算一致，保留近裁剪面交点、重合边和命中容差", () => {
  const basis = { position: [0, 0, 0], forward: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0] };
  const points = [[-2, 0, -10], [2, 0, -10], [1, 1, 1], [-1, 1, 1]];
  const positions = new Float32Array(points.flat());
  const projected = points.map((point) => {
    const screen = projectPoint(point, basis, viewport, 50);
    return { ...screen, visible: screen !== null };
  });
  const links = [...edges, ...edges, { from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 0 }];
  const pick = (x, y, cache) => pickClippedEdge(positions, links, basis, viewport, 50, x, y, 6, cache);
  assert.equal(pick(400, 300, projected), 0);
  assert.equal(pick(400, 306, projected), null);
  const hits = new Set();
  for (let x = 0; x < viewport.width; x += 8) {
    for (let y = 0; y < viewport.height; y += 8) {
      const hit = pick(x, y, projected);
      hits.add(hit);
      assert.equal(hit, pick(x, y));
    }
  }
  assert.deepEqual(hits, new Set([0, 2, 4, null]));
});
