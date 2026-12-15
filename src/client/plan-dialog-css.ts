/**
 * 「提案审阅弹窗」的样式 —— **必须和组件同一个模块注入**。
 *
 * 为什么（本仓库踩过两次的坑）：弹窗是 `createPortal(…, document.body)` 渲染的，落在
 * **轻 DOM** 里；而面板自己的 `panel.css` 是注进 Shadow DOM 的 ⇒ portal 里的 `.kn-plan-*`
 * 一条都命中不了，控件会退化成浏览器默认样子（GraphContextMenu 的命名弹窗就这样白过一次 ✗）。
 * 所以这里把弹窗用到的每条规则再写一遍，注到 `document.head` ✓。
 *
 * 颜色一律走宿主 token（`--dsw-alias-*`）⇒ 主题切换自动跟着走 ✓。
 *
 * @returns CSS 文本。
 */
export function planDialogCss(): string {
  const hover = "var(--kn-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent))";
  return [
    /* 遮罩：把弹窗**悬浮在当前聊天窗口之上**（用户要求 ✓），点背景即取消 ✓ */
    ".kn-pdialog-backdrop {",
    "  position: fixed; inset: 0; z-index: 10002; display: flex;",
    "  align-items: center; justify-content: center; padding: 16px;",
    "  overscroll-behavior: contain; background: rgba(0, 0, 0, 0.28); }",
    ".kn-pdialog {",
    "  box-sizing: border-box; width: min(560px, 100%); max-height: min(78vh, 720px);",
    "  display: flex; flex-direction: column; gap: 14px; padding: clamp(14px, 4vw, 20px);",
    "  border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px;",
    "  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);",
    "  box-shadow: 0 4px 12px rgb(0 0 0 / 5%), 0 18px 56px rgb(0 0 0 / 19%); font-size: 13px; }",
    ".kn-pdialog:focus { outline: none; }",
    ".kn-pdialog :is(button, input):focus-visible {",
    "  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }",
    ".kn-pdialog-item input:focus-visible { outline-offset: 1px; }",
    ".kn-pdialog-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }",
    ".kn-pdialog-title { font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }",
    ".kn-pdialog-close {",
    "  appearance: none; flex: none; border: 0; background: transparent; color: inherit;",
    "  display: grid; place-items: center; padding: 0; width: 28px; height: 28px; border-radius: 8px; cursor: pointer; }",
    ".kn-pdialog-close:disabled { opacity: .45; cursor: default; }",
    `.kn-pdialog-close:hover { background: ${hover}; }`,
    ".kn-pdialog-body { display: flex; flex-direction: column; gap: 10px; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }",
    ".kn-pdialog-card {",
    "  display: flex; flex: none; flex-direction: column; gap: 8px; padding: 12px; min-width: 0;",
    "  border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; }",
    ".kn-pdialog-cardhead { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 8px; }",
    ".kn-pdialog-cardtitle { font-size: 13px; font-weight: 600; }",
    ".kn-pdialog-meta { font-size: 11px; font-weight: 400; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }",
    ".kn-pdialog-summary { font-size: 12px; line-height: 1.65; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }",
    ".kn-pdialog-items { display: flex; flex-direction: column; gap: 2px; max-height: 280px; overflow: auto; scrollbar-width: thin; }",
    ".kn-pdialog-item { display: flex; align-items: flex-start; flex: none; gap: 8px; padding: 7px; border-radius: 7px; font-size: 12.5px; cursor: pointer; }",
    ".kn-pdialog-item:is(:hover, :focus-within) { background: var(--dsw-alias-bg-layer-2); }",
    ".kn-pdialog-item input { flex: none; margin: 2px 0 0; width: 15px; height: 15px; accent-color: var(--dsw-alias-brand-primary); }",
    ".kn-pdialog-item-title { flex: 1; min-width: 0; line-height: 1.45; overflow-wrap: anywhere; }",
    ".kn-pdialog-tag {",
    "  flex: none; margin-top: 1px; padding: 1px 7px; border-radius: 999px; font-size: 10.5px; line-height: 1.45;",
    "  max-width: 42%; overflow-wrap: anywhere; box-sizing: border-box;",
    "  border: 1px solid transparent; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color: var(--dsw-alias-brand-primary); }",
    ".kn-pdialog-tag.is-reuse { color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); }",
    ".kn-pdialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 8px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }",
    ".kn-pdialog-hint { flex: 1 1 130px; min-width: 0; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }",
    ".kn-pdialog-btn {",
    "  appearance: none; flex: none; border: 1px solid var(--dsw-alias-border-l2);",
    "  border-radius: 8px; min-height: 33px; padding: 6px 14px; background: transparent; color: inherit;",
    "  font: inherit; font-size: 13px; cursor: pointer; }",
    `.kn-pdialog-btn:hover { background: ${hover}; }`,
    ".kn-pdialog-btn.is-primary {",
    "  font-weight: 600; border-color: transparent;",
    "  background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-layer-1); }",
    ".kn-pdialog-btn.is-primary:hover:enabled { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, var(--dsw-alias-label-primary)); }",
    ".kn-pdialog-btn:disabled { opacity: .45; cursor: not-allowed; }",
    ".kn-pdialog-btn:disabled:hover { background: transparent; }",
    ".kn-pdialog-btn.is-primary:disabled:hover { background: var(--dsw-alias-brand-primary); }",
    ".kn-pdialog-note { font-size: 12px; opacity: .85; }",
    ".kn-pdialog-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }",
    "@media (max-width: 480px) {",
    "  .kn-pdialog-hint { flex-basis: 100%; }",
    "  .kn-pdialog-btn { flex: 1 1 auto; max-width: 100%; overflow-wrap: anywhere; padding-inline: 10px; }",
    "}",
    "@media (prefers-reduced-motion: no-preference) {",
    "  .kn-pdialog-backdrop { animation: kn-plan-appear 145ms ease-out; }",
    "  .kn-pdialog :is(button, .kn-pdialog-item) { transition: background-color 125ms ease; }",
    "  @keyframes kn-plan-appear { from { opacity: 0; } }",
    "}",
  ].join("\n");
}

/** 注入一次即可（多个面板/多次挂载共用 ✓） */
const STYLE_ID = "knowledgenet-plan-dialog-style";

/**
 * 把弹窗样式注进 `document.head`（已注入则跳过 ✓）。
 * @param doc - 目标文档。
 */
export function ensurePlanDialogStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID) !== null) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = planDialogCss();
  doc.head.append(style);
}
