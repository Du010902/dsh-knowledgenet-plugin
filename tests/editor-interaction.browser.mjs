import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

const table = "| 方向 | 计划 |\n| --- | --- |\n| 草稿 | 复查 |\n| 发布 | 完成 |";
const settle = page => page.evaluate(() => new Promise(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}));

async function open(t, markdown, setup = "") {
  const browser = await startEditorBrowser({ setup });
  t.after(() => browser.close());
  const { page } = browser;
  page.setDefaultTimeout(7500);
  await page.addStyleTag({ content: await readFile(new URL("../src/client/panel.css", import.meta.url), "utf8") });
  await page.addStyleTag({ content: await readFile(new URL("../src/client/editor-overrides.css", import.meta.url), "utf8") });
  await page.locator("body").evaluate(body => { body.className = "kn-root"; });
  await page.locator("#app").evaluate(app => { app.className = "kn-editor-body"; });
  await browser.mount(markdown);
  await page.locator(".kn-editor-rich:not([data-pending])").waitFor();
  await settle(page);
  return browser;
}

test("表格菜单随可见区域收窄，键盘操作始终作用于当前表格", async t => {
  const { page, errors } = await open(t, table + "\n\n下周\n\n" + table);
  const cells = page.locator(".milkdown-table-block td:visible");
  await cells.first().click();
  await settle(page);
  await cells.first().click({ button: "right" });
  const menu = page.locator(".kn-table-menu");
  await menu.waitFor();
  await page.locator("#app").evaluate(app => {
    app.style.width = "212px";
    app.style.height = "190px";
  });
  await page.waitForFunction(() => {
    const app = document.querySelector("#app");
    const rect = document.querySelector(".kn-table-menu")?.getBoundingClientRect();
    const body = app.getBoundingClientRect();
    return rect && rect.left >= body.left + 7 && rect.right <= body.left + app.clientWidth - 7
      && rect.top >= body.top + 7 && rect.bottom <= body.top + app.clientHeight - 7;
  });
  const items = menu.locator("button:enabled");
  await page.keyboard.press("End");
  assert.ok(await items.last().evaluate(item => item.matches(":focus")));
  assert.ok(await menu.evaluate(el => [...el.querySelectorAll("button")].every(button =>
    button.querySelector("svg").getBoundingClientRect().width >= 13 &&
    [...button.querySelectorAll("span")].every(text => text.scrollWidth <= text.clientWidth + 1))),
  "窄窗口不能压扁移动图标，也不能让禁用原因盖住操作名称");
  assert.equal(await menu.getByRole("menuitemradio", { checked: true }).count(), 1);
  await page.keyboard.press("Home");
  assert.ok(await items.first().evaluate(item => item.matches(":focus")));
  for (const key of ["Tab", "Shift+Tab", "Shift+F10"]) {
    await page.keyboard.press(key);
    await menu.waitFor({ state: "hidden" });
    assert.ok(await page.locator(".ProseMirror").evaluate(el => el.matches(":focus")), key + " 应当回到单元格");
    await page.keyboard.press("Shift+F10");
    await menu.locator("button:focus").waitFor();
  }
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.ok(await page.locator(".ProseMirror").evaluate(el => el.matches(":focus")));
  await page.locator("#app").evaluate(app => { app.style.width = "800px"; app.style.height = "650px"; });
  await settle(page);
  await cells.last().hover();
  await page.keyboard.press("Shift+F10");
  await menu.waitFor();
  await menu.locator("button:focus").waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "hidden" });
  await settle(page);
  const rows = await page.locator(".milkdown-table-block table:visible").evaluateAll(
    tables => tables.map(el => el.rows.length),
  );
  assert.deepEqual(rows, [4, 3]);
  // 上次在普通行点开的菜单不能决定这次表头的初始焦点。
  await page.locator(".milkdown-table-block th:visible").first().click();
  await settle(page);
  await page.keyboard.press("Shift+F10");
  await menu.waitFor();
  await menu.locator("button:focus").waitFor();
  assert.ok(await menu.locator("button").first().isDisabled());
  assert.ok(await items.first().evaluate(item => item.matches(":focus")));
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("滚动和移动光标不会反复遍历整篇文档的图片和表格", async t => {
  const { page, errors } = await open(t, Array(16).fill(table).join("\n\n分段\n\n"));
  const scans = await page.evaluate(async () => {
    const app = document.querySelector("#app");
    const host = app.querySelector(".kn-editor-rich");
    const original = host.querySelectorAll;
    const reads = [];
    host.querySelectorAll = function (selector) {
      if (selector === "img" || selector.split(",").some(part => part.trim() === "table")) reads.push(selector);
      return original.call(this, selector);
    };
    for (let i = 1; i <= 8; i++) {
      app.scrollTop = i * 36;
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return reads;
  });
  assert.deepEqual(scans, []);
  assert.deepEqual(errors, []);
});

test("重复引用同一张图时，首个节点移除也能一次完成剩余图片的加载", async t => {
  const { page, errors } = await open(t, "插入图片");
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.imagesRequested = 0;
    window.fetch = (url, opts) => {
      if (!String(url).includes("same.png")) return fetch(url, opts);
      window.imagesRequested++;
      return new Promise(resolve => {
        window.finishImage = () => resolve(new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"></svg>',
          { headers: { "Content-Type": "image/svg+xml" } },
        ));
      });
    };
    window.handle.current.replaceMarkdown("![一](image/same.png)\n\n![二](image/same.png)");
  });
  const images = page.locator('img[data-kn-raw-src="image/same.png"]');
  await images.nth(1).waitFor({ state: "attached" });
  await page.evaluate(() => {
    window.handle.current.replaceMarkdown("替换节点");
  });
  await images.first().waitFor({ state: "detached" });
  await page.evaluate(() => window.handle.current.replaceMarkdown("![二](image/same.png)\n\n![三](image/same.png)"));
  await images.nth(1).waitFor({ state: "attached" });
  await settle(page);
  await page.evaluate(() => window.finishImage());
  await page.waitForFunction(() => {
    const images = document.querySelectorAll('img[data-kn-raw-src="image/same.png"]');
    return images.length >= 2 && [...images].every(image => image.src.startsWith("blob:") && image.naturalWidth === 32);
  });
  assert.equal(await page.evaluate(() => window.imagesRequested), 1);
  assert.deepEqual(errors, []);
});

test("同一帧合并文字选区通知，滚动后取消过期的工具栏定位", async t => {
  const { page, errors } = await open(t, "正文选区", `
    window.selections = [];
    window.mount = markdown => {
      window.handle = React.createRef();
      root.render(React.createElement(window.plugin.MarkdownRichEditor, {
        markdown, readOnly: false, handleRef: window.handle, onChange: () => {},
        onSelectionText: selection => window.selections.push(selection?.text ?? null),
      }));
    };
  `);
  const select = async scroll => {
    await page.evaluate(scroll => {
      window.selections.length = 0;
      const paragraph = document.querySelector(".ProseMirror p");
      window.getSelection().selectAllChildren(paragraph);
      for (let i = 0; i < 4; i++) paragraph.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
      if (scroll) document.querySelector("#app").dispatchEvent(new Event("scroll"));
    }, scroll);
    await settle(page);
    return page.evaluate(() => window.selections);
  };
  assert.deepEqual(await select(false), ["正文选区"]);
  assert.deepEqual(await select(true), [null]);
  assert.deepEqual(errors, []);
});
