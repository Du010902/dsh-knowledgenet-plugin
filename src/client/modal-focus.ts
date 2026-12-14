/**
 * 轻 DOM 模态弹窗共用的焦点工具（ConfirmDialog / PlanReview）。
 *
 * 这些弹窗 portal 到 `document.body`，但调用它们的那颗按钮常常在 Shadow DOM 里
 * （图谱面板、笔记编辑器都在 shadow root 内）。`document.activeElement` 只会停在
 * shadow host 上，所以这里向下钻取 `shadowRoot.activeElement`，确保关闭弹窗后焦点
 * 能准确回到真正触发它的控件。
 */

const FOCUSABLE = [
  "button:not(:disabled)",
  "input:not(:disabled)",
  "textarea:not(:disabled)",
  "select:not(:disabled)",
  "a[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** 当前真正持有焦点的元素（穿透 Shadow DOM）。 */
export function deepActiveElement(doc: Document): HTMLElement | null {
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active !== null && typeof (active as HTMLElement).focus === "function"
    ? active as HTMLElement
    : null;
}

/** 弹窗内当前可用的 Tab 停靠点（排除禁用、隐藏与 inert 子树）。 */
export function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.closest("[inert], [hidden]") === null,
  );
}

/**
 * 把 Tab / Shift+Tab 圈在弹窗内。
 * @returns 是否已经接管这次按键（接管时 preventDefault 已调用）。
 */
export function trapTabKey(event: KeyboardEvent, dialog: HTMLElement): boolean {
  if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) {
    return false;
  }
  const doc = dialog.ownerDocument;
  const items = focusableElements(dialog);
  if (items.length === 0) {
    event.preventDefault();
    dialog.focus({ preventScroll: true });
    return true;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = deepActiveElement(doc);
  if (active === null || active === dialog || !dialog.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
    return true;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus({ preventScroll: true });
    return true;
  }
  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus({ preventScroll: true });
    return true;
  }
  return false;
}

/**
 * 弹窗卸载后把焦点还给触发控件：只有焦点仍留在弹窗里、或已经掉回 body 时才归还，
 * 不抢走调用方主动设置的新焦点（例如关闭未保存确认后主动聚焦正文）。
 */
export function restorePreviousFocus(previous: HTMLElement | null, dialog: HTMLElement | null): void {
  if (previous === null || !previous.isConnected) return;
  const doc = previous.ownerDocument;
  const active = deepActiveElement(doc);
  if (active !== null && active !== doc.body && active !== dialog && !dialog?.contains(active)) {
    return;
  }
  previous.focus({ preventScroll: true });
}
