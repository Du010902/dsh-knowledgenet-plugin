import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

let h;
let page;
before(async () => {
  h = await startEditorBrowser();
  page = h.page;
  page.setDefaultTimeout(8000);
});
afterEach(() => assert.deepEqual(h.errors.splice(0), []));
after(async () => { await h?.close(); });

const nested = "## 计划\n\n- 一级\n  - 二级\n    - 三级\n  - 同二\n- 同一\n\n### 结尾";
const tasks = "- [x] A\n  - [x] B\n    - [x] C\n  - [ ] D\n- [ ] E";
const title = "- 一级\n\n  ## 标题\n\n  - 二级\n\n- 同一";
const press = key => page.keyboard.press(key);
const paint = () => page.evaluate(() => new Promise(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
}));

async function start(markdown, label, offset = null) {
  await h.mount(markdown);
  await page.locator(".kn-editor-rich:not([data-pending])").waitFor();
  await page.evaluate(([label, offset]) => {
    const pm = document.querySelector(".ProseMirror");
    const line = [...pm.querySelectorAll("p,h1,h2,h3")].find(el => el.textContent === label);
    if (!line) throw Error("Missing text block: " + label);
    pm.focus();
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let rest = offset ?? label.length;
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (rest <= text.length) {
        document.getSelection().collapse(text, rest);
        return;
      }
      rest -= text.length;
    }
    throw Error("Cursor outside text: " + label);
  }, [label, offset]);
  await paint();
  return h.flush();
}

async function cursor(depth, text, offset, tag = "P") {
  const value = await page.evaluate(() => {
    const selection = document.getSelection();
    const node = selection.focusNode;
    const line = (node.nodeType === 1 ? node : node.parentElement).closest("p,h1,h2,h3");
    const range = document.createRange();
    range.selectNodeContents(line);
    range.setEnd(node, selection.focusOffset);
    let level = 0;
    for (let parent = line; parent; parent = parent.parentElement) {
      if (parent.tagName === "LI") level++;
    }
    return [level, line.textContent, range.toString().length, line.tagName];
  });
  assert.deepEqual(value, [depth, text, offset, tag]);
}

test("深层列表中间连按 Enter，空项逐层退出，原有兄弟和标题保持归属", async () => {
  await start(nested, "三级");
  for (const depth of [3, 2, 1, 0]) {
    await press("Enter");
    await cursor(depth, "", 0);
    assert.equal((await h.flush()).match(/<br \/>/g)?.length, 1);
  }
  await page.keyboard.insertText("下一段");
  assert.equal(await h.flush(), "## 计划\n\n* 一级\n  * 二级\n    * 三级\n  * 同二\n\n下一段\n\n* 同一\n\n### 结尾\n");
});

test("任务项换行和逐层退出时保持未勾选，连续退格可以逐步撤销", async () => {
  const original = await start(tasks, "C");
  await press("Enter");
  const first = await h.flush();
  assert.match(first, /    \* \[x\] C\n    \* \[ \] <br \/>/);
  await press("Enter");
  assert.match(await h.flush(), /    \* \[x\] C\n  \* \[ \] <br \/>\n  \* \[ \] D/);
  await press("Control+z");
  assert.equal(await h.flush(), first);
  await press("Control+z");
  assert.equal(await h.flush(), original);
  await press("Home");
  await press("Backspace");
  await cursor(2, "C", 0);
  const once = await h.flush();
  assert.match(once, /  \* \[x\] C/);
  await press("Backspace");
  await cursor(1, "C", 0);
  await press("Control+z");
  assert.equal(await h.flush(), once);
  await press("Control+z");
  assert.equal(await h.flush(), original);
});

test("有子项的父任务可在开头或结尾换行再退格，原文和光标均恢复", async () => {
  for (const offset of [0, 1]) {
    const original = await start(tasks, "B", offset);
    for (let i = 0; i < 3; i++) {
      await press("Enter");
      await press("Backspace");
    }
    await paint();
    assert.equal(await h.flush(), original);
    await cursor(2, "B", offset);
  }
  await start("- [x] 甲乙 **bold**\n  - child\n- [ ] later", "甲乙 bold", 1);
  await press("Enter");
  await page.keyboard.insertText("续");
  assert.equal(await h.flush(), "* [x] 甲\n  * child\n* [ ] 续乙 **bold**\n* [ ] later\n");
});

test("有序列表中间退出一级，后续同级自然编号，无残留空块", async () => {
  await start("1. parent\n   1. sub\n   2. again\n2. next", "sub");
  await press("Enter");
  await press("Enter");
  await page.keyboard.type("after");
  assert.equal(await h.flush(), "1. parent\n   1. sub\n   2. again\n2. after\n3. next\n");
  await cursor(1, "after", 5);
});

test("普通列表或任务连续退格合并文本时，后续项目仍在同一列表", async () => {
  for (const [markdown, result] of [
    ["- A\n- B\n- C", "* AB\n* C\n"],
    ["1. A\n2. B\n3. C", "1. AB\n2. C\n"],
    ["- [x] A\n- [ ] B\n- [ ] C", "* [x] AB\n* [ ] C\n"],
  ]) {
    await start(markdown, "B", 0);
    await press("Backspace");
    await press("Backspace");
    await cursor(1, "AB", 1);
    assert.equal(await h.flush(), result);
  }
});

test("列表中的标题和相邻标题不会吞掉列表内容，标题中段拆分仍保留层级", async () => {
  for (const offset of [0, 2]) {
    const original = await start(title, "标题", offset);
    await press("Enter");
    await press("Backspace");
    assert.equal(await h.flush(), original);
    await cursor(1, "标题", offset, "H2");
  }
  await start(title, "标题", 1);
  await press("Enter");
  await cursor(1, "题", 0, "H2");
  assert.match(await h.flush(), /  ## 标\n\n  ## 题\n\n  \* 二级/);
  await start(title, "标题");
  await press("Enter");
  await page.keyboard.insertText("正文");
  assert.match(await h.flush(), /  ## 标题\n\n  正文\n\n  \* 二级/);
  await start(title, "标题");
  await press("Enter");
  await press("Enter");
  await page.keyboard.type("next");
  assert.match(await h.flush(), /  ## 标题\n\n  \* 二级\n\n\* next/);
  const original = await start(nested, "一级", 0);
  await press("Backspace");
  assert.match(await h.flush(), /^## 计划\n\n一级\n\n\* 二级\n  \* 三级/);
  await press("Control+z");
  assert.equal(await h.flush(), original);
  await start("- ## 标题\n  - 子项\n- 兄弟", "标题");
  await press("Enter");
  await press("Enter");
  await press("Backspace");
  await cursor(1, "标题", 2, "H2");
  await start(nested, "结尾", 0);
  await press("Enter");
  await press("Enter");
  await press("Backspace");
  await press("Backspace");
  await cursor(0, "结尾", 0, "H3");
  assert.equal(await h.flush(), original);
});

test("输入法候选阶段不改结构，选区变化同帧的 Backspace 按可见光标执行", async () => {
  const original = await start(tasks, "B");
  for (const key of ["Enter", "Backspace"]) {
    for (const isComposing of [true, false]) {
      const cancelled = await page.locator(".ProseMirror").evaluate((el, [key, composing]) => {
        const event = new KeyboardEvent("keydown", {
          key, isComposing: composing, keyCode: composing ? (key === "Enter" ? 13 : 8) : 229, bubbles: true, cancelable: true,
        });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      }, [key, isComposing]);
      assert.equal(cancelled, false);
      assert.equal(await h.flush(), original);
    }
  }
  await page.locator(".ProseMirror").evaluate(el => {
    const line = [...el.querySelectorAll("p")].find(p => p.textContent === "C");
    document.getSelection().collapse(line.firstChild, 0);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", keyCode: 8, bubbles: true, cancelable: true }));
  });
  await cursor(2, "C", 0);
  assert.match(await h.flush(), /  \* \[x\] B\n  \* \[x\] C\n  \* \[ \] D/);
});
