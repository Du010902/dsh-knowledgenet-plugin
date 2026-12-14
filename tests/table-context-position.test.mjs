import assert from "node:assert/strict";
import { test } from "node:test";
import { TABLE_POPOVER_HEIGHT, tableContextPosition } from "../src/client/table-menu.ts";

test("表格菜单优先出现在指针右下方，碰到边缘时翻到另一侧", () => {
  const normal = tableContextPosition({ left: 40, top: 1080 }, 720, 600, 1000);
  assert.deepEqual(normal, { top: 1086, right: 720 - 46 - 210 });
  const flipped = tableContextPosition({ left: 700, top: 1560 }, 720, 600, 1000);
  assert.deepEqual(flipped, { top: 1560 - 6 - TABLE_POPOVER_HEIGHT, right: 26 });
});

test("面板缩放或滚动后，菜单保持在正文可见范围内", () => {
  const anchor = { left: 360, top: 1560 };
  for (const width of [180, 226, 280, 512, 800]) {
    for (const height of [180, 280, 350, 640]) {
      for (const scrollTop of [0, 1000, 1500, 1800]) {
        const { top, right } = tableContextPosition(anchor, width, height, scrollTop);
        assert.ok(top >= scrollTop + 8);
        assert.ok(top + Math.min(height - 16, TABLE_POPOVER_HEIGHT) <= scrollTop + height - 8);
        assert.ok(right >= 8);
        assert.ok(right + Math.min(width - 16, 210) <= width - 8);
      }
    }
  }
});
