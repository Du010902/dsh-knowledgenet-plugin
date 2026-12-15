import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

const MARKDOWN = [
  "# 注意力机制",
  "",
  "> 让模型在处理序列时，动态地把注意力放到最相关的信息上。",
  "",
  "## 为什么需要缩放",
  "",
  "点积的方差会随着维度 **d_k** 增大，除以 `sqrt(d_k)` 之后，Softmax 才不容易进入饱和区。",
  "可以参考 [Attention Is All You Need](https://example.com/attention)，并对照下面的推导。",
  "",
  "$$",
  "\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V",
  "$$",
  "",
  "### 计算步骤",
  "",
  "1. 用查询向量和每个键向量做点积",
  "2. 除以缩放因子并做 Softmax",
  "3. 对值向量加权求和",
  "",
  "- [x] 理解查询、键、值三者的角色",
  "- [ ] 手推一遍缩放因子的来源",
  "- [ ] 对比多头注意力的计算量",
  "",
  "```ts",
  "export function scaledDotProduct(q: number[], k: number[]) {",
  "  let score = 0;",
  "  for (let i = 0; i < q.length; i += 1) score += q[i] * k[i];",
  "  return score / Math.sqrt(k.length);",
  "}",
  "```",
].join("\n");

const setup = `
window.mountEditor = (width, height, markdown) => {
  const app = document.getElementById("app");
  app.style.cssText = "width:" + width + "px;height:" + height + "px;overflow:hidden";
  const theme = document.createElement("style");
  theme.textContent = [
    ':root { --dsw-alias-label-primary:#252930; --dsw-alias-label-secondary:#515967; --dsw-alias-label-caption:#727b89; --dsw-alias-bg-layer-1:#fff; --dsw-alias-bg-layer-2:#f1f3f6; --dsw-alias-bg-base:#fafbfc; --dsw-alias-bg-overlay:#fff; --dsw-alias-border-l1:#e7e9ed; --dsw-alias-border-l2:#d5dae1; --dsw-alias-state-idle-primary:#687382; --dsw-alias-brand-primary:#2765ce; --dsw-alias-state-success-primary:#168657; --dsw-alias-state-error-primary:#c53043; --dsw-alias-state-warn-primary:#be7810; --dsw-alias-link:#2765ce; --dsw-radius-sm:6px; --dsw-radius-md:8px; --dsw-radius-lg:12px; }',
    'body{margin:0;background:var(--dsw-alias-bg-base)} #app{font-family:system-ui}',
  ].join(" ");
  document.head.append(theme);
  const nodes = [{ id:"n0", title:"注意力机制", status:"learning", path:"Nodes/注意力机制.md", aliases:[], revision:1, health:"ok" }];
  window.envelope = data => ({ ok:true, status:200, json:async()=>data, text:async()=>JSON.stringify(data) });
  window.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : { kind:"get", root:new URL(url, location.href).searchParams.get("root") };
    if (body.kind === "get") return window.envelope({ ok:true, library:{ root:"D:/A", libraryId:"lib-editor-polish", name:"笔记" }, nodes, edges:[], goals:[], focusId:"n0", revision:1, understanding:{}, counts:{nodes:1,edges:0} });
    if (body.kind === "read-node-document") return window.envelope({ ok:true, document:{ nodeId:"n0", title:"注意力机制", text:markdown, path:"Nodes/注意力机制.md", hash:"h1", revision:1 } });
    if (body.kind === "list-node-questions") return window.envelope({ ok:true, groups:[], questions:[] });
    return window.envelope({ ok:true, plans:[], root:"D:/A", cwd:"D:/A", conversations:[], leaseMs:30000 });
  };
  root.render(React.createElement(window.plugin.GraphPanel, {
    sessionId:"s1", useWorkspaces:()=>({ items:[{ path:"D:/A", sessionIds:["s1"] }] }),
  }));
};
`;

async function openEditor(t, width, height = 760, markdown = MARKDOWN) {
  const browser = await startEditorBrowser({ extraExports: ["GraphPanel"], setup });
  t.after(() => browser.close());
  const { page, errors } = browser;
  page.setDefaultTimeout(12000);
  if (markdown.includes("```mermaid")) {
    const body = await readFile(new URL("../client.mermaid.js", import.meta.url));
    await page.route("**/api/knowledgenet.mermaid.js*", route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.evaluate(([w, h, text]) => window.mountEditor(w, h, text), [width, height, markdown]);
  await page.locator(".kn-sel-edit").waitFor();
  await page.locator(".kn-sel-edit").click();
  await page.locator(".kn-editor .ProseMirror").waitFor();
  await page.waitForFunction(() => {
    const sr = document.querySelector("#app > div > div")?.shadowRoot;
    const rich = sr?.querySelector(".kn-editor-rich");
    return rich !== null && rich !== undefined && rich.getAttribute("data-pending") !== "true"
      && sr.querySelectorAll(".milkdown-list-item-block .label").length >= 6
      && sr.querySelector(".katex-display") !== null;
  }, null, { timeout: 18000 });
  await page.waitForTimeout(350);
  return { page, errors };
}

const paragraph = page => page.locator(".kn-editor .ProseMirror p").filter({ hasText: "点积的方差" }).first();

async function showToolbar(page) {
  // Select the same unformatted prefix at every width. Selecting the whole
  // visual line can include the bold and code spans when the editor is wider.
  await paragraph(page).click({ position: { x: 6, y: 9 } });
  await page.keyboard.press("Home");
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await page.evaluate(() => getSelection().toString()), "点积的方差");
  const toolbar = page.locator(".milkdown-toolbar[data-show='true']");
  await toolbar.waitFor({ timeout: 8000 });
  await page.waitForTimeout(220);
  // 测量实际图案。只看 SVG 元素的外框无法发现加号在 viewBox 中偏移。
  const offsets = await toolbar.evaluate(bar => {
    const result = [];
    for (const action of ["record-question", "add-prerequisite"]) {
      const button = bar.querySelector('[data-toolbar-item="' + action + '"]');
      const rect = button.getBoundingClientRect();
      const svg = button.querySelector("svg");
      const marks = action === "add-prerequisite" ? [svg, svg.querySelector("path")] : [svg];
      for (const mark of marks) {
        const box = mark.getBBox();
        const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(mark.getScreenCTM());
        result.push({ action, x: center.x - rect.left - rect.width / 2, y: center.y - rect.top - rect.height / 2 });
      }
    }
    return result;
  });
  for (const offset of offsets) {
    assert.ok(Math.abs(offset.x) < 0.25 && Math.abs(offset.y) < 0.25, "笔记操作图标偏离按钮中心 " + JSON.stringify(offset));
  }
  return toolbar;
}

test("wide editor: block handle removed, tinted responsive toolbar, custom task checkboxes", async t => {
  const { page, errors } = await openEditor(t, 760);

  const tasks = await page.evaluate(() => {
    const sr = document.querySelector("#app > div > div").shadowRoot;
    const labels = [...sr.querySelectorAll(".milkdown-list-item-block .label-wrapper .label")];
    const read = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const after = getComputedStyle(el, "::after");
      return {
        cls: el.className, width: cs.width, height: cs.height, radius: cs.borderRadius,
        border: cs.borderTopWidth, background: cs.backgroundColor,
        markerContent: after.content, markerOpacity: after.opacity, transform: after.transform,
      };
    };
    return {
      ordered: read(labels.find(el => el.classList.contains("ordered"))),
      checked: read(labels.find(el => el.classList.contains("checked"))),
      unchecked: read(labels.find(el => el.classList.contains("unchecked"))),
    };
  });
  assert.equal(tasks.ordered.width === "18px", false, "自定义任务复选框不能误伤有序列表编号");
  assert.equal(tasks.ordered.border, "0px", "有序列表编号不加勾选框边框");
  assert.equal(tasks.ordered.markerContent, "none", "有序列表没有勾选框伪元素");
  for (const key of ["checked", "unchecked"]) {
    assert.equal(tasks[key].width, "18px", `任务复选框要收敛成 18px 轻量方框（${key}）`);
    assert.equal(tasks[key].height, "18px");
    assert.equal(tasks[key].radius, "5px", "任务复选框圆角要柔和");
  }
  assert.equal(tasks.checked.markerOpacity, "1", "已勾选显示品牌色轻勾");
  assert.equal(tasks.unchecked.markerOpacity, "0", "未勾选不显示勾");
  assert.notEqual(tasks.checked.background, "rgba(0, 0, 0, 0)", "已勾选使用品牌底色");
  assert.equal(tasks.unchecked.background, "rgba(0, 0, 0, 0)", "未勾选保持透明底");

  // 点击区域仍是原 label-wrapper，自定义绘制不能破坏切换。
  await page.locator(".milkdown-list-item-block .label.unchecked").first().click();
  await page.waitForFunction(() => {
    const sr = document.querySelector("#app > div > div").shadowRoot;
    return sr.querySelectorAll(".milkdown-list-item-block .label.checked").length === 2;
  });

  // 块级手柄组件已整体移除：悬停段落也不允许再出现 / 插入任何手柄 DOM。
  await paragraph(page).hover();
  await page.waitForTimeout(320);
  const handles = await page.evaluate(() => {
    const sr = document.querySelector("#app > div > div").shadowRoot;
    return {
      count: sr.querySelectorAll(".milkdown-block-handle").length,
      operations: sr.querySelectorAll(".milkdown-block-handle .operation-item").length,
      rootOperations: sr.querySelectorAll(".operation-item").length,
    };
  });
  assert.deepEqual(handles, { count: 0, operations: 0, rootOperations: 0 }, "块级手柄 DOM 已从编辑器移除");

  const toolbar = await showToolbar(page);
  const wide = await page.evaluate(() => {
    const sr = document.querySelector("#app > div > div").shadowRoot;
    const box = el => { const r = el.getBoundingClientRect(); return { left:r.left, right:r.right, width:r.width, height:r.height }; };
    const bar = sr.querySelector(".milkdown-toolbar[data-show='true']");
    const buttons = [...bar.querySelectorAll("button[data-toolbar-item]")];
    return {
      editor: box(sr.querySelector(".kn-editor")), bar: box(bar),
      buttons: buttons.map(el => ({ key: el.getAttribute("data-toolbar-item"), ...box(el), background: getComputedStyle(el).backgroundColor })),
    };
  });
  assert.equal(wide.buttons.length, 9, "9 个格式 / 文档动作一个都不能少");
  assert.ok(wide.bar.left >= wide.editor.left && wide.bar.right <= wide.editor.right, `宽面板工具栏要在卡片内：${JSON.stringify(wide)}`);
  assert.ok(wide.bar.width <= 460, `紧凑后的工具栏不应过度遮挡上下文：${wide.bar.width}`);
  for (const button of wide.buttons) {
    assert.ok(button.width > 0 && button.left >= wide.bar.left - 1 && button.right <= wide.bar.right + 1,
      `按钮不能被裁切：${JSON.stringify(button)}`);
  }
  const tinted = wide.buttons.filter(button => button.key === "record-question" || button.key === "add-prerequisite");
  assert.equal(tinted.length, 2);
  for (const button of tinted) assert.notEqual(button.background, "rgba(0, 0, 0, 0)", "记疑问 / 加前置要有品牌浅底，区别于格式图标");
  assert.equal(wide.buttons[0].background, "rgba(0, 0, 0, 0)", "普通格式图标保持安静的无底色");
  assert.equal(await toolbar.locator("button[data-toolbar-item]").count(), 9);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => {
    const sr = document.querySelector("#app > div > div").shadowRoot;
    return {
      editor: getComputedStyle(sr.querySelector(".kn-editor")).animationName,
      toolbar: getComputedStyle(sr.querySelector(".milkdown-toolbar")).animationName,
      task: getComputedStyle(sr.querySelector(".label.checked")).transitionDuration,
    };
  });
  assert.equal(reduced.editor, "none", "减少动态效果时编辑卡片不做入场动画");
  assert.equal(reduced.toolbar, "none", "减少动态效果时工具栏不做入场动画");
  assert.ok(reduced.task === "0s" || reduced.task === "0s, 0s, 0s", "减少动态效果时任务复选框无过渡");
  assert.deepEqual(errors, []);
});

test("320px editor keeps nested lists, wide tables and diagrams within the note", async t => {
  const markdown = [
    MARKDOWN,
    "",
    "- 一级列表",
    "  - 二级列表",
    "    - 三级列表",
    "      - `getScaledAttentionWeightForEveryCandidateWithAnUnbrokenIdentifier`",
    "",
    "111. 三位数起始编号",
    "112. 第二项",
    "",
    "- ## 嵌套标题",
    "  - 引用说明",
    "    > 关键假设",
    "    > 1. 第一步",
    "    > 2. 第二步",
    "",
    "| 符号 | 含义 | 常见维度 |",
    "| --- | --- | --- |",
    "| Q | 查询矩阵 | n × d_k |",
    "",
    "```mermaid",
    "graph LR",
    "  A[问题] --> B[推导] --> C[结果]",
    "```",
  ].join("\n");
  const { page, errors } = await openEditor(t, 320, 720, markdown);
  // 图表进入可视区域后才加载运行时，先把文末的占位块滚入视口。
  await page.locator(".milkdown-code-block").last().scrollIntoViewIfNeeded();
  const diagram = page.locator(".kn-mermaid");
  await diagram.locator("svg").waitFor();
  await diagram.hover();
  const metrics = await page.locator(".kn-editor-body").evaluate(body => {
    const rect = selector => body.querySelector(selector).getBoundingClientRect();
    const strip = body.querySelector(".table-wrapper");
    const frame = getComputedStyle(strip);
    const header = strip.querySelector("th");
    const nested = body.querySelector("ul ul");
    const quote = body.querySelector("blockquote > p");
    return {
      spill: body.scrollWidth - body.clientWidth,
      quoteMargins: [getComputedStyle(quote).marginTop, getComputedStyle(quote).marginBottom],
      indent: rect("ul ul p").left - rect("ul:has(ul) p").left,
      nestedBottom: getComputedStyle(nested).marginBottom,
      numberGap: rect('ol[start="111"] p').left - rect('ol[start="111"] .ordered').right,
      listHeadingY: rect(".content-dom > h2").top,
      listMarkerY: rect(".milkdown-list-item-block:has(.content-dom > h2) .label-wrapper").top,
      codeRight: rect("ul ul ul ul code").right,
      bodyRight: body.getBoundingClientRect().right,
      tableOverflow: strip.scrollWidth - strip.clientWidth,
      frame: [frame.borderTop, frame.borderRight, frame.borderBottom, frame.borderLeft],
      divider: getComputedStyle(header).borderRight,
      radius: parseFloat(frame.borderRadius),
      headerInset: header.getBoundingClientRect().top - strip.getBoundingClientRect().top,
      diagramGap: rect(".kn-mermaid svg").top - rect(".kn-mermaid-actions").bottom,
    };
  });
  assert.ok(metrics.spill <= 1, JSON.stringify(metrics));
  assert.deepEqual(metrics.quoteMargins, ["0px", "0px"]);
  assert.ok(metrics.indent > 0 && metrics.indent <= 32, JSON.stringify(metrics));
  assert.equal(metrics.nestedBottom, "0px");
  assert.ok(metrics.numberGap >= 2, "编号不能与正文重叠");
  assert.ok(Math.abs(metrics.listHeadingY - metrics.listMarkerY) < 2, "列表标题和标记首行对齐，不为隐式首段留下空白");
  assert.ok(metrics.codeRight <= metrics.bodyRight, "多层列表内的长行内代码需要折行");
  assert.ok(metrics.tableOverflow > 0, "超宽表格应在自身容器中滚动");
  assert.ok(metrics.radius > 0 && metrics.divider.startsWith("1px solid"), "表格保留圆角及 1px 内部分隔线");
  assert.deepEqual(metrics.frame, Array(4).fill(metrics.divider), "表格外框和内部线条的粗细及颜色要一致");
  assert.equal(metrics.headerInset, 1, "表头不能盖住圆角或叠加第二层边框");
  assert.ok(metrics.diagramGap >= 0, "复制与下载控件不能遮住图形");
  const language = page.locator(".language-button:visible").first();
  await language.evaluate(el => el.scrollIntoView({ block: "center" }));
  await language.click();
  const picker = page.locator(".language-picker:visible");
  await picker.locator(".search-input").fill("typ");
  await picker.locator(".language-list-item").filter({ hasText: /TypeScript/i }).first().waitFor();
  const popup = await picker.evaluate(el => {
    const field = el.querySelector(".search-input");
    const list = getComputedStyle(el.querySelector(".language-list"));
    const rect = el.getBoundingClientRect();
    const bounds = el.closest(".kn-editor-body").getBoundingClientRect();
    return {
      fits: rect.left >= bounds.left && rect.right <= bounds.right,
      inputBorder: getComputedStyle(field).borderWidth,
      listMargins: [list.marginTop, list.marginBottom],
    };
  });
  assert.ok(popup.fits, "窄屏搜索语言时菜单留在正文视口内");
  assert.equal(popup.inputBorder, "0px", "搜索框和输入区域共用一圈焦点边框");
  assert.deepEqual(popup.listMargins, ["0px", "0px"], "菜单不使用正文的列表段距");
  const search = picker.getByRole("combobox");
  await search.fill("python");
  await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await search.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
  assert.equal(await search.inputValue(), "python", "输入法选词不提交或清空语言筛选");
  await search.press("ArrowDown");
  const highlighted = picker.locator('[role="option"][data-kn-active]');
  assert.equal(await highlighted.getAttribute("data-language"), "Python");
  assert.equal(await search.getAttribute("aria-activedescendant"), await highlighted.getAttribute("id"));
  await search.press("Enter");
  await picker.waitFor({ state: "hidden" });
  assert.match(await language.innerText(), /Python/i);
  await language.click();
  await search.fill("JavaScript");
  await search.press("Enter");
  await picker.waitFor({ state: "hidden" });
  assert.match(await language.innerText(), /JavaScript/i, "回车选择搜索结果，跳过置顶的已选语言");
  for (const key of ["Escape", "Tab", "Shift+Tab"]) {
    await language.click();
    await search.fill("mermaid");
    await search.press(key);
    await picker.waitFor({ state: "hidden" });
    assert.match(await language.innerText(), /JavaScript/i, key + " 不应修改语言");
    assert.equal(await language.evaluate(el => el.matches(":focus")), true);
  }
  assert.deepEqual(errors, []);
});

for (const width of [430, 350]) {
  test(`narrow editor (${width}px): compact toolbar stays complete and block handle stays removed`, async t => {
    const { page, errors } = await openEditor(t, width, 720);

    await paragraph(page).hover();
    await page.waitForTimeout(320);
    const handles = await page.evaluate(() => {
      const sr = document.querySelector("#app > div > div").shadowRoot;
      return {
        count: sr.querySelectorAll(".milkdown-block-handle").length,
        operations: sr.querySelectorAll(".operation-item").length,
      };
    });
    assert.deepEqual(handles, { count: 0, operations: 0 }, "窄面板也不再出现任何块手柄节点");

    const toolbar = await showToolbar(page);
    const narrow = await page.evaluate(() => {
      const sr = document.querySelector("#app > div > div").shadowRoot;
      const box = el => { const r = el.getBoundingClientRect(); return { left:r.left, right:r.right, width:r.width, height:r.height }; };
      const bar = sr.querySelector(".milkdown-toolbar[data-show='true']");
      return {
        editor: box(sr.querySelector(".kn-editor")), bar: box(bar),
        scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth,
        buttons: [...bar.querySelectorAll("button[data-toolbar-item]")].map(el => ({ key: el.getAttribute("data-toolbar-item"), ...box(el), background: getComputedStyle(el).backgroundColor })),
      };
    });
    assert.equal(narrow.buttons.length, 9, "窄面板必须保留全部 9 个动作");
    assert.ok(narrow.bar.left >= narrow.editor.left && narrow.bar.right <= narrow.editor.right,
      `窄面板工具栏要完整落在卡片内，不能被裁切：${JSON.stringify(narrow)}`);
    assert.ok(narrow.scrollWidth <= narrow.clientWidth + 1, "常规窄面板不需要横向滚动才能看见按钮");
    const expectedButton = width <= 360 ? 26 : 30;
    for (const button of narrow.buttons) {
      assert.equal(button.width, expectedButton, `${keyOf(button)} 应采用紧凑图标尺寸`);
      assert.ok(button.left >= narrow.bar.left - 1 && button.right <= narrow.bar.right + 1, `按钮不能被裁切：${JSON.stringify(button)}`);
      assert.equal(button.height, expectedButton);
    }
    const tinted = narrow.buttons.filter(button => button.key === "record-question" || button.key === "add-prerequisite");
    for (const button of tinted) assert.notEqual(button.background, "rgba(0, 0, 0, 0)");
    assert.equal(await toolbar.locator("button[data-toolbar-item]").count(), 9);
    assert.deepEqual(errors, []);
  });
}

function keyOf(button) {
  return button.key ?? "toolbar item";
}

test("图片链接输入、预览和确认键在 320px 并排，侧栏放宽后图片恢复比例", async t => {
  const { page, errors } = await openEditor(t, 320, 720, "![1.00]()\n\n" + MARKDOWN);
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 320;
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const fetch = window.fetch;
    window.fetch = (url, opts) => new URL(url, location.href).searchParams.get("kind") === "image"
      ? Promise.resolve(new Response(blob)) : fetch(url, opts);
  });
  const edit = page.locator(".milkdown-image-block .image-edit");
  await edit.locator(".link-input-area").fill("image/photo.png");
  await edit.locator(".image-preview img").waitFor();
  const sizes = await edit.evaluate(el => {
    const box = s => el.querySelector(s).getBoundingClientRect();
    const parent = el.getBoundingClientRect();
    const link = box(".link-input-area");
    const preview = box(".image-preview img");
    const confirm = box(".confirm");
    return { spill: el.scrollWidth - el.clientWidth, textWidth: link.width, previewWidth: preview.width,
      separate: link.right <= preview.left && preview.right <= confirm.left,
      inside: confirm.top >= parent.top && confirm.bottom <= parent.bottom && confirm.right <= parent.right };
  });
  assert.ok(sizes.spill <= 1 && sizes.textWidth > 88 && sizes.previewWidth <= 34 && sizes.separate && sizes.inside,
    JSON.stringify(sizes));
  await edit.locator(".confirm").click();
  const image = page.locator('.image-wrapper[data-kn-image="ready"] img');
  await image.waitFor();
  const width = (await image.boundingBox()).width;
  assert.ok(width > 240 && width < 320);
  await page.locator("#app").evaluate(el => { el.style.width = "840px"; });
  await page.waitForFunction(() => document.querySelector("#app > div > div").shadowRoot
    .querySelector(".image-wrapper img").getBoundingClientRect().width > 520);
  const wider = await image.boundingBox();
  assert.ok(Math.abs(wider.width - 3 * wider.height) < 2);
  assert.deepEqual(errors, []);
});
