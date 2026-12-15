import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

let h;
let page;
before(async () => {
  h = await startEditorBrowser({ setup: `
    window.mountComposition = markdown => {
      window.changes = [];
      window.handle = React.createRef();
      root.render(React.createElement(window.plugin.MarkdownRichEditor, {
        key: ++sequence, markdown, handleRef: window.handle,
        onChange: value => window.changes.push(value),
      }));
    };
  ` });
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
    const line = (node.nodeType === 1 ? node : node.parentElement).closest("p,h1,h2,h3,h4,h5,h6");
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

test("有子项的父任务可在开头或结尾换行再退格，原文恢复且光标落到上一可见行", async () => {
  for (const offset of [0, 1]) {
    const original = await start(tasks, "B", offset);
    for (let i = 0; i < 3; i++) {
      await press("Enter");
      await press("Backspace");
    }
    await paint();
    assert.equal(await h.flush(), original);
    if (offset === 0) await cursor(2, "B", 0);
    else await cursor(3, "C", 1);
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
  await cursor(2, "子项", 2);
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
  for (const key of ["Enter", "Backspace", "Tab", "Shift+Tab", "Delete"]) {
    for (const isComposing of [true, false]) {
      const cancelled = await page.locator(".ProseMirror").evaluate((el, [key, composing]) => {
        const value = key.split("+").at(-1);
        const event = new KeyboardEvent("keydown", {
          key: value, shiftKey: key === "Shift+Tab", isComposing: composing,
          keyCode: composing ? { Enter: 13, Backspace: 8, Tab: 9, Delete: 46 }[value] : 229, bubbles: true, cancelable: true,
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

test("列表缩进到首项不会混入空格，连续 Tab / Shift+Tab 保留光标与逐次撤销", async () => {
  const original = await start("1. 研究\n   1. 方案\n2. 计划\n3. 总结", "计划", 1);
  await press("Tab");
  await cursor(2, "计划", 1);
  const first = await h.flush();
  assert.match(first, /1\. 研究\n   1\. 方案\n   2\. 计划\n2\. 总结/);
  await press("Tab");
  await cursor(3, "计划", 1);
  const deep = await h.flush();
  for (let i = 0; i < 3; i++) await press("Tab");
  assert.equal(await h.flush(), deep);
  await press("Shift+Tab");
  await cursor(2, "计划", 1);
  assert.equal(await h.flush(), first);
  await press("Shift+Tab");
  await cursor(1, "计划", 1);
  assert.equal(await h.flush(), original);
  for (const expected of [first, deep, first, original]) {
    await press("Control+z");
    assert.equal(await h.flush(), expected);
  }
});

test("跨项选择后立即 Tab 只移动选中项，任务勾选状态和选区方向不变", async () => {
  const original = await start("- [x] 甲\n- [ ] 乙\n- [x] 丙\n- [ ] 丁", "甲");
  await page.locator(".ProseMirror").evaluate(el => {
    const [, b, c] = el.querySelectorAll("li p");
    document.getSelection().setBaseAndExtent(c.firstChild, 1, b.firstChild, 0);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", keyCode: 9, bubbles: true, cancelable: true }));
  });
  assert.equal(await h.flush(), "* [x] 甲\n  * [ ] 乙\n  * [x] 丙\n* [ ] 丁\n");
  const selection = () => page.evaluate(() => {
    const s = document.getSelection();
    return [s.anchorNode.textContent, s.anchorOffset, s.focusNode.textContent, s.focusOffset];
  });
  assert.deepEqual(await selection(), ["丙", 1, "乙", 0]);
  await press("Shift+Tab");
  assert.equal(await h.flush(), original);
  assert.deepEqual(await selection(), ["丙", 1, "乙", 0]);
});

test("独立标题 Tab 调整 H1–H6，列表内标题缩进所属项，退到正文不留下空首段", async () => {
  const original = await start("## 标题\n\n正文", "标题", 1);
  for (const level of [3, 4, 5, 6, 6]) {
    await press("Tab");
    await cursor(0, "标题", 1, "H" + level);
  }
  await press("Control+z");
  await cursor(0, "标题", 1, "H5");
  for (const level of [4, 3, 2, 1, 1]) {
    await press("Shift+Tab");
    await cursor(0, "标题", 1, "H" + level);
  }
  await press("Tab");
  assert.equal(await h.flush(), original);

  const md = await start("- 前\n- ## 标题\n  - 子\n- 后", "标题", 1);
  await press("Tab");
  await press("Tab");
  await cursor(2, "标题", 1, "H2");
  await press("Shift+Tab");
  assert.equal(await h.flush(), md);
  await press("Shift+Tab");
  await cursor(0, "标题", 1, "H2");
  assert.doesNotMatch(await h.flush(), /<br \/>/);
  await press("Control+z");
  assert.equal(await h.flush(), md);
});

const quoteDepth = () => page.evaluate(() => {
  const node = document.getSelection().focusNode;
  let depth = 0;
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (el.tagName === "BLOCKQUOTE") depth++;
  }
  return depth;
});

test("项内引用和标题按最近的容器缩进，退出引用不挪动整个外层列表", async () => {
  const original = await start("- 前\n- 父\n\n  > ## 标题\n  >\n  > - 子\n  > - 旁\n\n- 后", "标题", 1);
  for (const depth of [2, 3, 2, 1, 0]) {
    await press(depth > await quoteDepth() ? "Tab" : "Shift+Tab");
    await cursor(1, "标题", 1, "H2");
    assert.equal(await quoteDepth(), depth);
    if (depth === 1) assert.equal(await h.flush(), original);
  }
  assert.match(await h.flush(), /  ## 标题\n\n  > \* 子\n  > \* 旁/);
  await press("Control+z");
  assert.equal(await h.flush(), original);
});

test("多层引用中空段落回车每次只退一层，后续列表保留引用，多段引用退格不并入前一个标题", async () => {
  const original = await start("> 一级\n>\n> > ## 标题\n> >\n> > 正文\n> >\n> > - 子\n>\n> 尾", "正文");
  for (const depth of [2, 1, 0]) {
    await press("Enter");
    await cursor(0, "", 0);
    assert.equal(await quoteDepth(), depth);
    assert.equal((await h.flush()).match(/<br \/>/g)?.length, 1);
  }
  await page.keyboard.insertText("外部");
  assert.match(await h.flush(), /> > 正文\n\n外部\n\n> > \* 子\n>\n> 尾/);
  for (let i = 0; i < 4; i++) await press("Control+z");
  assert.equal(await h.flush(), original);

  const quoted = await start("## 标题\n\n> 甲\n>\n> 乙\n\n- 后", "甲", 0);
  await press("Backspace");
  await cursor(0, "甲", 0);
  assert.equal(await quoteDepth(), 0);
  assert.equal(await h.flush(), "## 标题\n\n甲\n\n> 乙\n\n* 后\n");
  await press("Control+z");
  assert.equal(await h.flush(), quoted);
});

test("Chromium 中文合成输入时不取半成品，确认后紧接回车、缩进和再次上屏不重字", async () => {
  const client = await page.context().newCDPSession(page);
  const composing = text => client.send("Input.imeSetComposition", {
    text, selectionStart: text.length, selectionEnd: text.length,
  });
  try {
    await start("> - 甲\n> - 乙", "乙");
    await composing("han");
    await composing("hanzi");
    await page.waitForTimeout(250);
    assert.equal(await h.flush(), null);
    await client.send("Input.insertText", { text: "汉字" });
    await press("Enter");
    await press("Tab");
    await composing("shu");
    await client.send("Input.insertText", { text: "输入" });
    await press("Shift+Tab");
    await cursor(1, "输入", 2);
    assert.equal(await h.flush(), "> * 甲\n> * 乙汉字\n> * 输入\n");
    await composing("quxiao");
    await composing("");
    await press("Backspace");
    await cursor(1, "输", 1);
    assert.equal(await h.flush(), "> * 甲\n> * 乙汉字\n> * 输\n");

    await page.evaluate(() => window.mountComposition("> - 开始"));
    const line = page.locator(".kn-editor-rich:not([data-pending]) .ProseMirror li p").filter({ hasText: "开始" });
    await line.click();
    await press("End");
    await composing("nihao");
    // Both checks span Milkdown's 200ms change debounce.
    await page.waitForTimeout(330);
    assert.deepEqual(await page.evaluate(() => window.changes), []);
    await client.send("Input.insertText", { text: "你好" });
    await page.waitForTimeout(330);
    assert.deepEqual(await page.evaluate(() => window.changes), ["> * 开始你好\n"]);
    await press("Enter");
    await page.keyboard.insertText("下一项");
    await page.waitForFunction(() => window.changes.at(-1).includes("下一项"));
  } finally {
    await client.detach();
  }
});

test("引用内标题连续退格只降一级，撤销逐步恢复，带列表标记的标题转正文不留空段", async () => {
  await start("> ### 标题\n>\n> 文本\n>\n> - 子", "标题", 0);
  const versions = [await h.flush()];
  for (const tag of ["H2", "H1", "P", "P"]) {
    await press("Backspace");
    await cursor(0, "标题", 0, tag);
    versions.push(await h.flush());
  }
  assert.equal(await quoteDepth(), 0);
  for (const previous of versions.slice(0, -1).reverse()) {
    await press("Control+z");
    assert.equal(await h.flush(), previous);
  }
  await start("- 甲\n- ## 标题\n- 乙", "标题", 0);
  await press("Backspace");
  await press("Backspace");
  await cursor(1, "标题", 0);
  assert.equal(await h.flush(), "* 甲\n* 标题\n* 乙\n");
});

test("新空项在中间 Shift+Tab，不让后续同级错误挂到空项下，退格后编号恢复且光标回到上一可见项", async () => {
  const original = await start("1. 父\n   1. 甲\n   2. 乙\n2. 尾", "甲");
  await press("Enter");
  await press("Shift+Tab");
  await cursor(1, "", 0);
  assert.equal(await h.flush(), "1. 父\n   1. 甲\n   2. 乙\n2. <br />\n3. 尾\n");
  await press("Backspace");
  assert.equal(await h.flush(), original);
  await cursor(2, "乙", 1);
});

test("标题之后的续段在中间回车不会把后半句移到引用之后，退格恢复原文和光标", async () => {
  const original = await start("- 甲\n\n  ## 标题\n\n  正文\n\n  > 引用\n\n- 乙", "正文", 1);
  await press("Enter");
  await cursor(1, "文", 0);
  assert.match(await h.flush(), /  ## 标题\n\n  正\n\n  文\n\n  > 引用/);
  await press("Backspace");
  await cursor(1, "正文", 1);
  assert.equal(await h.flush(), original);
});

const outline = "## 计划\n\n> ### 小节\n>\n> 1. 项目甲\n>    - [x] 任务乙\n>    - [ ] 任务丙\n> 2. 项目丁\n\n后续";
test("连续换行退到正文，Tab 的缩进可逐次取消，重复退层不跳出笔记", async () => {
  await start(outline, "小节");
  for (const key of ["Enter", "Enter", "Enter", "Backspace"]) await press(key);
  const plain = await h.flush();
  await cursor(0, "", 0);
  for (const [key, offset] of [["Tab", 4], ["Tab", 8], ["Shift+Tab", 4], ["Shift+Tab", 0], ["Shift+Tab", 0]]) {
    await press(key);
    await cursor(0, " ".repeat(offset), offset);
  }
  assert.equal(await h.flush(), plain);
  assert.ok(await page.locator(".ProseMirror").evaluate(el => el === document.activeElement));
  await page.keyboard.insertText("下一段");
  await cursor(0, "下一段", 3);
  await press("Control+z");
  assert.equal(await h.flush(), plain);
});

test("任务在引用里的有序与无序列表间移动，长按键序列撤销后保留勾选、编号与原层级", async () => {
  for (const keys of [
    ["Shift+Tab", "Shift+Tab", "Tab", "Tab", "Enter", "Backspace"],
    ["Backspace", "Backspace", "Enter", "Tab", "Enter", "Shift+Tab"],
  ]) {
    const original = await start(outline, "任务乙", keys[0] === "Backspace" ? 0 : null);
    for (const key of keys) await press(key);
    for (let i = 0; i < keys.length && await h.flush() !== original; i++) await press("Control+z");
    assert.equal(await h.flush(), original);
    assert.equal(await page.locator(".ProseMirror blockquote ol ul li").count(), 2);
    await press("Control+Shift+z");
    assert.match(await h.flush(), /2\. \[x\] 任务乙/);
    await press("Control+z");
    await page.keyboard.insertText("新");
    assert.match(await h.flush(), keys[0] === "Backspace" ? /新任务乙/ : /任务乙新/);
  }
});

test("多段有序列表末尾新空项退格：光标回到上一可见行末尾，原文恢复", async () => {
  const original = await start(
    "2. RECS周期\n\n   研究以下参数：\n\n   - 子项一\n   - 子项二\n\n   最后一段",
    "最后一段",
  );
  await press("Enter");
  assert.match(await h.flush(), /3\. <br \/>\n$/);
  await cursor(1, "", 0);
  await press("Backspace");
  await cursor(1, "最后一段", 4);
  assert.equal(await h.flush(), original);
});

test("前项以子列表结尾时，空列表项退格回到子列表最后一个可见项", async () => {
  await h.mount("1. 父项\n   - 子项一\n   - 子项二\n2. ");
  await page.locator(".kn-editor-rich:not([data-pending])").waitFor();
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    const line = [...pm.querySelectorAll("li p")].filter(el => el.textContent === "").at(-1);
    if (!line) throw Error("Missing empty list paragraph");
    pm.focus();
    document.getSelection().collapse(line, 0);
  });
  await paint();
  const original = await h.flush();
  await press("Backspace");
  await cursor(2, "子项二", 3);
  assert.equal(await h.flush(), "1. 父项\n   * 子项一\n   * 子项二\n");
  assert.match(original, /^1\. 父项\n   \* 子项一\n   \* 子项二\n2\. <br \/>\n$/);
});
