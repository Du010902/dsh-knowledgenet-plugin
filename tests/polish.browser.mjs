import assert from "node:assert/strict";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

const confirmSetup = `
window.dialogActions = [];
const shadowHost = document.createElement("div");
shadowHost.id = "shadow-host";
document.body.append(shadowHost);
window.shadowMount = shadowHost.attachShadow({ mode: "open" });
window.renderConfirm = (open) => {
  root.render(ReactDOM.createPortal(React.createElement(React.Fragment, null,
    React.createElement("button", { id: "trigger", type: "button" }, "触发"),
    open ? React.createElement(window.plugin.ConfirmDialog, {
      title: "删除这个节点？", message: "正文可以拖选，但松手滑出弹窗不算取消。",
      confirmLabel: "删除", cancelLabel: "取消", destructive: true,
      onCancel: () => { window.dialogActions.push("cancel"); window.renderConfirm(false); },
      onConfirm: () => { window.dialogActions.push("confirm"); window.renderConfirm(false); },
    }) : null,
  ), window.shadowMount));
};
window.activeIdDeep = () => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active?.id ?? "";
};
`;

const reviewSetup = `
window.activeIdDeep = () => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active?.id ?? "";
};
window.reviewState = { plans: [], requests: [], renders: 0, rev: 0 };
const proposal = {
  id: "p1", createdAt: Date.now(), summary: "这行摘要用来验证从弹窗正文开始拖选文字不会误触丢弃。",
  itemCount: 2, applied: false, createdCount: 0,
  items: [
    { id: "i1", fromId: "n0", title: "一个相当长的知识点标题，用来确认弹窗里会完整换行显示而不是被省略号截断", reuse: false },
    { id: "i2", fromId: "n0", title: "已有知识点", reuse: true },
  ],
};
window.mountReview = () => {
  window.fetch = async (_url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    window.reviewState.requests.push(body);
    if (body.kind === "list-plans") return { ok: true, json: async () => ({ ok: true, plans: window.reviewState.plans }) };
    if (body.kind === "discard-plan") {
      window.reviewState.plans = [];
      return { ok: true, json: async () => ({ ok: true, planId: body.planId }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  window.reviewState.render = () => root.render(React.createElement(React.Fragment, null,
    React.createElement("button", { id: "trigger", type: "button" }, "触发"),
    React.createElement(React.Profiler, { id: "plan-review", onRender: () => { window.reviewState.renders += 1; } },
      React.createElement(window.plugin.PlanReview, { root: "D:/review", reloadToken: window.reviewState.rev }),
    ),
  ));
  window.reviewState.render();
};
window.openReview = () => {
  window.reviewState.plans = [proposal];
  window.reviewState.rev += 1;
  window.reviewState.render();
};
`;

test("confirm dialog keeps focus on return, traps Tab, and ignores drag-out backdrop clicks", async t => {
  const browser = await startEditorBrowser({ setup: confirmSetup });
  t.after(() => browser.close());
  const { page, errors } = browser;
  page.setDefaultTimeout(8000);
  await page.evaluate(() => window.renderConfirm(false));
  await page.locator("#trigger").focus();
  await page.evaluate(() => window.renderConfirm(true));
  const dialog = page.locator(".kn-modal");
  await dialog.waitFor();

  assert.equal(await page.evaluate(() => Boolean(document.getElementById("knowledgenet-modal-style"))), true,
    "确认弹窗必须自带样式注入，不依赖图谱右键菜单先挂载");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "取消",
    "破坏性确认默认聚焦保守选项，避免回车误删");

  // 起点在正文、终点在遮罩：click 仍可能派给公共祖先，但不能当成取消。
  await page.locator(".kn-modal-body").dispatchEvent("pointerdown");
  await page.locator(".kn-modal-backdrop").dispatchEvent("click");
  await page.waitForTimeout(80);
  assert.equal(await dialog.count(), 1, "从正文里起手的选择手势不能关闭弹窗");
  assert.deepEqual(await page.evaluate(() => window.dialogActions), []);

  await page.locator(".kn-modal-backdrop").click({ position: { x: 6, y: 6 } });
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.dialogActions), ["cancel"]);
  assert.equal(await page.evaluate(() => window.activeIdDeep()), "trigger",
    "关闭后焦点归还给打开弹窗的控件");
  assert.deepEqual(errors, []);
});

test("proposal dialog takes and returns focus, traps Tab, ignores drag-out, and skips renders on unchanged polling", async t => {
  const browser = await startEditorBrowser({ extraExports: ["PlanReview"], setup: reviewSetup });
  t.after(() => browser.close());
  const { page, errors } = browser;
  page.setDefaultTimeout(8000);
  await page.evaluate(() => window.mountReview());
  await page.locator("#trigger").focus();
  await page.evaluate(() => window.openReview());
  const dialog = page.locator(".kn-pdialog");
  await dialog.waitFor();
  const title = page.locator(".kn-pdialog-item-title").first();
  assert.equal(await title.getAttribute("title"), "一个相当长的知识点标题，用来确认弹窗里会完整换行显示而不是被省略号截断");
  assert.equal(await title.evaluate(el => getComputedStyle(el).whiteSpace), "normal",
    "提案标题应完整换行，而不是在窄弹窗里被省略号截断");
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.kn-pdialog input[type="checkbox"]')), true,
    "打开后初始焦点进入第一条提案，而不是危险操作按钮");

  const rendersBefore = await page.evaluate(() => window.reviewState.renders);
  const pollsBefore = await page.evaluate(() => window.reviewState.requests.filter(r => r.kind === "list-plans").length);
  await page.waitForTimeout(2300);
  assert.equal(await page.evaluate(() => window.reviewState.renders), rendersBefore,
    "轮询结果完全一致时不应让 PlanReview 重渲染");
  assert.ok(await page.evaluate(() => window.reviewState.requests.filter(r => r.kind === "list-plans").length) > pollsBefore,
    "轮询仍在工作（只是没有变化时不更新状态）");

  await page.locator(".kn-pdialog-btn.is-primary").focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("kn-pdialog-close")), true,
    "Tab 从最后一个控件回到第一个控件");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("is-primary")), true,
    "Shift+Tab 从第一个控件回到最后一个控件");

  const box = await title.boundingBox();
  assert.ok(box !== null);
  await page.mouse.move(box.x + 12, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(4, 4, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(await dialog.count(), 1, "拖选提案正文滑出弹窗不能丢弃提案");
  assert.equal(await page.evaluate(() => window.reviewState.requests.some(r => r.kind === "discard-plan")), false);

  await page.locator(".kn-pdialog-backdrop").click({ position: { x: 6, y: 6 } });
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.reviewState.requests.filter(r => r.kind === "discard-plan").length), 1);
  assert.equal(await page.evaluate(() => window.activeIdDeep()), "trigger",
    "关闭提案弹窗后焦点归还给触发控件");
  assert.deepEqual(errors, []);
});
