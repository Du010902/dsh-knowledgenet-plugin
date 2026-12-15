import { test } from "node:test";
import assert from "node:assert/strict";
import { placeSpaceTooltip, planSpaceLabels, shortSpaceTitle } from "../src/client/space-labels.ts";

function node(id, x, y, tone = "normal", forced = false) {
  return { id, x, y, tone, forced, important: tone !== "normal", text: id, radius: 6, depth: 100,
    visible: true, font: 12, weight: 500, priority: tone === "selected" ? 10000 : forced ? 9000 : 500 };
}

function plan(candidates, dots = candidates, previous = new Map(), density = "smart") {
  return planSpaceLabels({
    candidates, viewport: { width: 360, height: 480 }, density, inset: { top: 62, bottom: 48 },
    measure: s => s.length * 12,
  }, previous, dots);
}

test("a name changes sides if it would obscure its own connection and arrow", () => {
  const title = node("先修", 150, 200);
  const other = node("源", 150, 80);
  const { placements } = planSpaceLabels({
    candidates: [title], viewport: { width: 360, height: 480 }, density: "smart",
    inset: { top: 62, bottom: 48 }, measure: () => 32,
  }, new Map([[title.id, 0]]), [title, other],
  { indexById: new Map([[title.id, 0], [other.id, 1]]), neighbors: [[1], [0]] });
  assert.ok(placements[0].y - 18 > title.y + title.radius);
});

test("an unrelated label keeps the selected path readable even when it used to sit above its node", () => {
  const focus = node("中心", 80, 180, "selected");
  const title = node("旁支", 180, 202);
  const end = node("前置", 270, 180);
  const { sides } = planSpaceLabels({
    candidates: [title, focus], viewport: { width: 360, height: 480 }, density: "smart",
    inset: { top: 62, bottom: 48 }, measure: () => 32,
  }, new Map([[title.id, 0]]), [focus, title, end],
  { indexById: new Map([[focus.id, 0], [title.id, 1], [end.id, 2]]), neighbors: [[2], [], [0]] });
  assert.equal(sides.get(title.id), 1);
});

test("tight clusters can place a label diagonally without covering any of the four adjacent dots", () => {
  const title = node("词", 150, 180);
  const dots = [title, node("上", 150, 157), node("下", 150, 203), node("左", 127, 180), node("右", 173, 180)];
  const first = plan([title], dots);
  assert.ok(first.sides.get(title.id) >= 4);
  assert.deepEqual(plan([title], [title], first.sides).placements, first.placements);
});

test("a name yields to unlabeled dots, and holds its side when the dot moves", () => {
  const title = node("注意力", 150, 200);
  const hidden = node("nearby", 150, 178);
  const first = plan([title], [title, hidden]);
  assert.ok(first.placements[0].y - 18 > title.y + title.radius);
  const second = plan([title], [title], first.sides);
  assert.deepEqual(second.placements, first.placements);
});

test("hover is deduplicated and the selected name gets first choice, even with coincident projections", () => {
  const selected = node("selected", 160, 200, "selected");
  const hover = node("hover", 160, 200, "related", true);
  const normal = node("hover", 160, 200);
  const { placements } = plan([normal, hover, selected]);
  assert.deepEqual(placements.map(p => p.id), ["selected", "hover"]);
  assert.ok(placements[1].y - placements[0].y > 24);
});

test("names respect the selection bar, bottom hints, side boundaries and visibility", () => {
  const edge = node("a".repeat(18), 4, 76, "selected");
  const lower = node("end", 355, 424);
  const { placements } = plan([edge, lower, node("behind", -10, 78)]);
  assert.equal(placements.length, 2);
  assert.ok(placements[0].x >= 126 && placements[0].y >= 86);
  assert.ok(placements[1].x <= 331 && placements[1].y < 424);
  assert.deepEqual(plan([lower], [lower], new Map(), "related").placements, []);
  assert.equal(shortSpaceTitle("a".repeat(16) + "📕title"), "a".repeat(16) + "📕…");
});

test("a passive name avoids background connections in small graphs and keeps the same hit area when hovered", () => {
  const a = node("A", 110, 180);
  const b = node("B", 240, 180);
  const label = node("状态", 175, 200);
  const dots = [a, b, label];
  const graph = { indexById: new Map(dots.map((n, i) => [n.id, i])), neighbors: [[1], [0], []], edges: [{from: 0, to: 1}] };
  const place = (candidate, previous) => planSpaceLabels({
    candidates: [candidate], viewport: { width: 420, height: 440 }, density: "smart",
    inset: { top: 62, bottom: 48 }, measure: (_, size) => size * 2,
  }, previous, dots, graph);
  const passive = place(label, new Map());
  assert.equal(passive.sides.get(label.id), 1);
  const hover = place({ ...label, forced: true, important: true, tone: "related" }, passive.sides);
  assert.deepEqual(hover.placements[0], { ...passive.placements[0], tone: "related" });
});

test("tooltip avoids the name above the node and stays inside a narrow canvas", () => {
  const viewport = { width: 310, height: 360 };
  const size = { width: 166, height: 70 };
  const label = { left: 128, right: 202, top: 147, bottom: 167 };
  const below = placeSpaceTooltip({ x: 155, y: 180 }, viewport, size, [label]);
  assert.ok(below.top > 180);
  const edge = placeSpaceTooltip({ x: 300, y: 300, segment: { ax: 200, ay: 200, bx: 400, by: 400 } },
    { width: 600, height: 600 }, size, []);
  assert.ok(edge.left > 300 && edge.top + size.height < 300, "a diagonal relationship should remain visible from tip to tip");
  const tight = placeSpaceTooltip({ x: 300, y: 300, segment: { ax: 240, ay: 240, bx: 360, by: 360 } },
    { width: 600, height: 600 }, size, [
      { left: 264, right: 344, top: 204, bottom: 230 }, { left: 240, right: 280, top: 340, bottom: 360 },
    ]);
  assert.ok(tight.left > 344 && tight.top + size.height < 300);
  for (const x of [4, 154, 306]) for (const y of [65, 179, 300]) {
    const { left, top } = placeSpaceTooltip({ x, y }, viewport, size, []);
    assert.ok(left >= 8 && left + size.width <= viewport.width - 8);
    assert.ok(top >= 64 && top + size.height <= viewport.height - 48);
    assert.ok(x < left || x > left + size.width || y < top || y > top + size.height);
  }
});
