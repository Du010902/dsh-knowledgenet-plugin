/**
 * 自己的确认弹窗。
 *
 * 为什么不用 `window.confirm`：桌面端渲染环境会**静默忽略**它（直接返回 false，只在控制台留
 * 一句 warning），于是"没问就拒绝"——用户只看到按钮闪一下，看起来就是"点了没反应"（实测过）。
 * 所以这里渲染一个真正的模态层，portal 到 `document.body`：
 * - `position: fixed` 不受侧栏祖先的 `transform` 影响；
 * - 挂载时把 `modalStyleCss()` 注入 head（弹窗在 light DOM 里，Shadow DOM 的样式管不到它）；
 * - Esc = 取消，Enter = 确认，背景点击 = 取消；
 * - 非破坏性确认默认聚焦主按钮，破坏性确认默认聚焦保守选项，关闭后焦点归还触发控件。
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { duplicateTitles, nodeDetail } from "./node-search.ts";
import { deepActiveElement, focusableElements, restorePreviousFocus } from "./modal-focus.ts";
import { ensureModalStyle } from "./modal-style.ts";
import { UiIcon } from "./PanelDetails.tsx";

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  singleAction?: boolean;
  children?: ReactNode;
  /**
   * 可选的**第三个**按钮（放在取消与确认之间 ✓）。
   *
   * 为什么需要：节点笔记的"未保存"提示是三选一 ——
   * 继续编辑 / **放弃修改** / 保存并继续 ✓（只有两个按钮就表达不了"放弃" ✓）。
   */
  extraLabel?: string | undefined;
  onExtra?: (() => void) | undefined;
  /**
   * **写请求正在进行**（例如"保存并继续"正在落盘 ✓）：三个按钮与 Esc/回车、点背景一律失效 ——
   * 不能出现"嘴上说放弃了、磁盘上却正在写"的状态 ✗（复查 P2-2 ✓）。
   *
   * 注意：它**只**表示"正在写"，不表示"这次保存不可能成功" ✗ ——
   * 把"不可保存"也塞进 busy 会把用户**困在弹窗里**（连继续编辑、放弃、Esc 都没了，
   * 而被挡住的编辑器里正好是要处理的错误 ✗，复查 P1-5）。后者用 `confirmDisabled` ✓。
   */
  busy?: boolean | undefined;
  /**
   * **确认动作当前不可用**（例如文档没有指纹 / 载入失败 ⇒ 保存必然失败 ✓）。
   *
   * 只禁用"确认"这一个按钮与 Enter ✓；**继续编辑、放弃修改、Esc、点背景照常可用** ✓ ——
   * 用户必须能回到编辑器处理问题，或明确放弃 ✓。
   */
  confirmDisabled?: boolean | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 弹窗键盘意图（实现与测试都在 `dialog-keyboard.ts` ✓ —— `.tsx` 没法被 Node 直接单测 ✗） */
import { dialogKeyboardIntent } from "./dialog-keyboard.ts";
export { dialogKeyboardIntent, type DialogKeyboardIntent } from "./dialog-keyboard.ts";

/**
 * 渲染一个确认弹窗。
 * @param props - 文案与回调。
 * @returns portal 到 body 的模态层。
 */
export function ConfirmDialog(props: ConfirmDialogProps): ReactNode {
  const { onConfirm, onCancel } = props;
  const busy = props.busy === true;
  const confirmDisabled = props.confirmDisabled === true || busy;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const backdropPressed = useRef(false);
  const descriptionId = useId();

  /*
   * 捕获触发控件要早于任何 autoFocus；因此这里不用 React 的 autoFocus 属性，
   * 改在 layout effect 里先记下返回目标，再决定初始焦点：
   * - 非破坏性确认默认聚焦主按钮（与旧版 autoFocus 一致）；
   * - 破坏性确认默认聚焦第一个按钮（通常是取消/继续编辑，避免回车误删）。
   * 卸载时只在焦点仍属于弹窗或已掉回 body 时归还，不抢调用方主动设置的新焦点。
   */
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return undefined;
    ensureModalStyle(dialog.ownerDocument);
    const previous = deepActiveElement(dialog.ownerDocument);
    if (!dialog.contains(deepActiveElement(dialog.ownerDocument))) {
      const target = (props.destructive ? null : primaryRef.current)
        ?? focusableElements(dialog)[0]
        ?? dialog;
      target.focus({ preventScroll: true });
    }
    return () => { restorePreviousFocus(previous, dialog); };
    // 只在弹窗挂载/卸载时执行；回调与文案变化不影响返回焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Tab") {
        const buttons = Array.from(dialogRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        if (buttons.length === 0) { event.preventDefault(); return; }
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (!dialogRef.current?.contains(document.activeElement)) {
          event.preventDefault(); (event.shiftKey ? last : first)?.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first?.focus();
        }
        return;
      }
      // Enter activates the focused button, including Cancel/Discard.
      if (event.key === "Enter" && event.target instanceof Element
        && event.target.closest("button") !== null && dialogRef.current?.contains(event.target)) return;
      const intent = dialogKeyboardIntent(event.key, { busy, confirmDisabled });
      if (intent === "ignore") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (intent === "cancel") onCancel();
      else if (!props.destructive) onConfirm();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel, onConfirm, busy, confirmDisabled, props.destructive]);

  if (typeof document === "undefined") return null;
  return createPortal(
    /*
     * 进行中时点背景也不关（背景点击 = 取消 ⇒ 同样是"放弃"语义 ✗）。
     * 只接受"按下与松开都落在背景"的点击：在正文里拖选文字、松手滑到外面时，
     * 浏览器仍会把 click 派给最近的公共祖先；不能把这种拖选误判成取消。
     */
    <div
      className="kn-modal-backdrop"
      role="presentation"
      onPointerDown={(event) => { backdropPressed.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        const fromBackdrop = backdropPressed.current && event.target === event.currentTarget;
        backdropPressed.current = false;
        if (!busy && fromBackdrop) onCancel();
      }}
    >
      <div
        className="kn-modal"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={busy ? "true" : undefined}
        aria-label={props.title}
        aria-describedby={descriptionId}
        tabIndex={-1}
        onClick={(event) => { event.stopPropagation(); }}
      >
        <div className="kn-modal-title">{props.title}</div>
        <div className="kn-modal-body" id={descriptionId}>{props.message}</div>
        {props.children}
        <div className="kn-modal-actions">
          {/* 「继续编辑」与「放弃修改」只在**正在写盘**时禁用 ✓；"当前存不了"不该把人困住 ✗ */}
          {props.singleAction ? null : <button type="button" className="kn-modal-btn" disabled={busy} onClick={onCancel}>{props.cancelLabel}</button>}
          {props.extraLabel !== undefined && props.onExtra !== undefined ? (
            <button type="button" className="kn-modal-btn" disabled={busy} onClick={props.onExtra}>{props.extraLabel}</button>
          ) : null}
          <button
            type="button"
            ref={primaryRef}
            className={props.destructive ? "kn-modal-btn is-danger" : "kn-modal-btn kn-modal-primary"}
            disabled={confirmDisabled}
            title={confirmDisabled && !busy ? props.message : undefined}
            onClick={onConfirm}
          >
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export type PrerequisiteCandidate = { id?: string; title: string; path?: string };

/** 图内与划词共用，取消、复用和新建分别有独立的出口。 */
export function CandidateDialog({ candidates, copy, onReuse, onCreate, onCancel }: {
  candidates: PrerequisiteCandidate[];
  copy: { candidatesTitle: string; candidatesMessage: string; reuse: string; createAnyway: string; cancel: string };
  onReuse(candidate: PrerequisiteCandidate): void;
  onCreate?: (() => void) | undefined;
  onCancel(): void;
}): ReactNode {
  const [selected, setSelected] = useState(0);
  const duplicates = duplicateTitles(candidates);
  const current = candidates[selected];
  return <ConfirmDialog title={copy.candidatesTitle} message={copy.candidatesMessage}
    confirmLabel={copy.reuse} cancelLabel={copy.cancel} extraLabel={copy.createAnyway}
    onConfirm={() => { if (current) onReuse(current); }} onCancel={onCancel} onExtra={onCreate}>
    <div className="kn-candidates" role="group" aria-label={copy.candidatesTitle}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
        const rows = Array.from(event.currentTarget.querySelectorAll("button"));
        const currentIndex = rows.indexOf(event.target as HTMLButtonElement);
        if (currentIndex < 0) return;
        const index = event.key === "ArrowDown" ? Math.min(rows.length - 1, currentIndex + 1)
          : event.key === "ArrowUp" ? Math.max(0, currentIndex - 1)
          : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : -1;
        if (index < 0) return;
        event.preventDefault();
        event.stopPropagation();
        rows[index]?.focus();
        setSelected(index);
      }}>
      {candidates.map((candidate, index) => (
        <button type="button" className="kn-candidate" key={candidate.id ?? index}
          aria-pressed={selected === index} onClick={() => setSelected(index)} title={candidate.path ?? candidate.title}>
          <UiIcon name="note" size={15} />
          <span className="kn-candidate-copy">
            <bdi>{candidate.title}</bdi>
            {duplicates.has(candidate.title) && candidate.id
              ? <small>{nodeDetail({ ...candidate, id: candidate.id })}</small> : null}
          </span>
          <UiIcon name="check" />
        </button>
      ))}
    </div>
  </ConfirmDialog>;
}
