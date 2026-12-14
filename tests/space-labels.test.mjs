import { test } from "node:test";
import assert from "node:assert/strict";
import { planSpaceLabels, shortSpaceTitle } from "../src/client/space-labels.ts";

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
