/**
 * 轻 DOM 弹窗（ConfirmDialog / CandidateDialog）的共享样式。
 *
 * 这些弹窗 portal 到 `document.body`，Shadow DOM 里的 `panel.css` 管不到它们。
 * 样式与组件同生命周期注入到 `document.head`，不能依赖「图谱右键菜单碰巧先挂载」——
 * 单独渲染确认弹窗时也必须保持居中、遮罩和按钮样式。
 */
const MODAL_STYLE_ID = "knowledgenet-modal-style";

export function modalStyleCss(): string {
  return [
    ".kn-modal-backdrop { position: fixed; inset: 0; z-index: 10001; display: flex;",
    "  align-items: center; justify-content: center; padding: 16px; overscroll-behavior: contain;",
    "  background: rgb(0 0 0 / 22%); }",
    ".kn-modal { box-sizing: border-box; width: min(420px, 100%); --modal-pad: clamp(14px, 4vw, 20px); padding: var(--modal-pad) var(--modal-pad) 0;",
    "  max-height: calc(100dvh - 32px); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; overflow-wrap: anywhere;",
    "  border: 1px solid var(--dsw-alias-border-l1); border-radius: 14px;",
    "  background: var(--dsw-alias-bg-layer-1);",
    "  color: var(--dsw-alias-label-primary);",
    "  box-shadow: 0 4px 8px rgb(0 0 0 / 4%), 0 16px 40px rgb(0 0 0 / 12%); font-size: 13px; }",
    ".kn-modal:focus { outline: none; }",
    ".kn-modal-title { font-size: 16px; line-height: 1.45; font-weight: 600; }",
    ".kn-modal-body { margin-top: 8px; font-size: 13px; line-height: 1.65; white-space: pre-line; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }",
    ".kn-modal-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 13px var(--modal-pad);",
    "  margin: 18px calc(0px - var(--modal-pad)) 0; border-top: 1px solid var(--dsw-alias-border-l1); }",
    ".kn-modal-btn { min-height: 34px; max-width: 100%; overflow-wrap: anywhere; padding: 6px 14px; border-radius: 9px; cursor: pointer;",
    "  border: 1px solid var(--dsw-alias-border-l2); background: transparent;",
    "  color: inherit; font: inherit; }",
    ".kn-modal-btn:where(:enabled):hover { background: var(--kn-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)); }",
    ".kn-modal-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }",
    ".kn-modal-btn:disabled { opacity: .5; cursor: default; }",
    ".kn-modal-btn.is-danger { color: var(--dsw-alias-state-error-primary); border-color: currentColor; }",
    ".kn-modal-btn.is-danger:hover { background: color-mix(in srgb, currentColor 10%, transparent); }",
    ".kn-modal-backdrop:has(.kn-candidates) { z-index: 10004; }",
    ".kn-modal-primary { font-weight: 600;",
    "  border-color: transparent; color: var(--dsw-alias-bg-layer-1);",
    "  background: var(--dsw-alias-brand-primary); }",
    ".kn-modal-primary:enabled:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, var(--dsw-alias-label-primary)); }",
    ".kn-candidates { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; margin-top: 12px; max-height: 42vh; overflow-y: auto; scrollbar-width: thin; scroll-padding: 4px; }",
    ".kn-candidate:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }",
    ".kn-candidate { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: inherit; font: inherit; cursor: pointer; overflow-wrap: anywhere; text-align: start; }",
    ".kn-candidate:hover { background: var(--dsw-alias-bg-layer-2); }",
    ".kn-candidate-copy { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; line-height: 1.5; }",
    ".kn-candidate small { color: var(--dsw-alias-label-secondary); font-size: 11.5px; }",
    ".kn-candidate svg { flex: none; color: var(--dsw-alias-label-secondary); }",
    ".kn-candidate[aria-pressed=true] svg { color: var(--dsw-alias-brand-primary); }",
    ".kn-candidate[aria-pressed=false] svg:last-child { visibility: hidden; }",
    ".kn-candidate[aria-pressed=true] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 48%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }",
    "@media (max-width: 390px) {",
    "  .kn-modal-actions { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); }",
    "  .kn-modal-btn { padding-inline: 6px; }",
    "  .kn-modal-btn:last-child:nth-child(odd) { grid-column: 1 / -1; }",
    "}",
    "@media (prefers-reduced-motion: no-preference) {",
    "  .kn-modal-backdrop { animation: kn-portal-in 125ms ease-out; }",
    "  .kn-modal { animation: kn-dialog-in 170ms cubic-bezier(.2,.75,.25,1); }",
    "  .kn-modal-btn, .kn-candidate { transition: background-color 100ms ease, border-color 100ms ease; }",
    "  @keyframes kn-portal-in { from { opacity: 0; } }",
    "  @keyframes kn-dialog-in { from { translate: 0 5px; } }",
    "}",
  ].join("\n");
}

/** 只注入一次；已存在但内容过期（热更新）时就地更新。 */
export function ensureModalStyle(doc: Document): void {
  const existing = doc.getElementById(MODAL_STYLE_ID);
  const rules = modalStyleCss();
  if (existing !== null) {
    if (existing.textContent !== rules) existing.textContent = rules;
    return;
  }
  const style = doc.createElement("style");
  style.id = MODAL_STYLE_ID;
  style.textContent = rules;
  doc.head.append(style);
}
