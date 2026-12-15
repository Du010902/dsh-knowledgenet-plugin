import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { NodeQuestionList, QuestionGroupSourceInput, QuestionSourceInput } from "../shared/node-questions.ts";
import { makeTranslator } from "./card-model.ts";
import { duplicateTitles, nodeDetail } from "./node-search.ts";
import { questionNotice } from "./question-navigation.ts";
import { fileName, fileQuestionSelection, previewOwner, registerPreviewAction } from "./file-selection.ts";
import { UiIcon } from "./PanelDetails.tsx";
import { openEditorNode } from "./open-editor.ts";
import { libraryKeyOf } from "./view-cache.ts";
import {
  normalizedQuestionText, notifyQuestionsChanged, postQuestion,
  QUESTION_ZH, questionGroupSourceLabel, questionSourceLabel, type QuestionContext,
} from "./node-questions-client.ts";

export function QuestionCapture({ source, title: initial, group, t: locale, onClose }: {
  source: Exclude<QuestionSourceInput, { kind: "note" }>;
  title: string;
  /**
   * 一级（来源上下文）✓（2026-11-30 两级疑问）：
   * 从对话记疑问时是**该轮用户提问** ✓；从工作区文档记疑问时是**文件名** ✓。
   * 标题默认自动生成，这里可以改 ✓。
   */
  group?: { title: string; source: QuestionGroupSourceInput } | undefined;
  t?: unknown;
  onClose(): void;
}): ReactNode {
  const t = useMemo(() => makeTranslator(locale, { ...QUESTION_ZH, searchMiss: "没有匹配的节点" }), [locale]);
  const [context, setContext] = useState<QuestionContext>();
  const [title, setTitle] = useState(() => normalizedQuestionText(initial).slice(0, 120));
  const [groupTitle, setGroupTitle] = useState(() => (group?.title ?? "").slice(0, 120));
  const [nodeId, setNodeId] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [fileRejected, setFileRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const requestId = useRef("");
  const submitted = useRef(false);
  const composing = useRef(false);
  const sessionId = source.sessionId;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const abort = new AbortController();
    void postQuestion<QuestionContext>({ sessionId }, { kind: "list-node-questions" }, fetch, abort.signal)
      .then((result) => {
        if (abort.signal.aborted) return;
        setContext(result);
        /*
         * 默认归属节点 = **当前已经打开的节点** ✓（用户要求 2026-11）。
         *
         * 两个键都试（这是用户实测"默认成了对话所属节点"的根因 ✗）：
         * - 面板按 `libraryKeyOf(payload.library)` 记"编辑器开着谁" ✓；
         * - 问句上下文（`/list-node-questions`）回的是 `{ root, libraryId }` ✓；
         * 面板载荷过去没有 `libraryId` ⇒ 记的是 `root:`、这里算的是 `id:` ⇒ **对不上** ✓
         * ⇒ `openEditorNode` 恒为 null ⇒ 退到 `ownerNodeId`（对话所属节点 ✗）。
         * 现在面板载荷补了 `libraryId`（两边都用 `id:` ✓），这里再按 root 兜一次，
         * 兼容"载荷里暂时没有身份字段"的情况 ✓。
         */
        const opened = openEditorNode(libraryKeyOf(result)) ?? openEditorNode(libraryKeyOf({ root: result.root }));
        const preferred = [opened, result.ownerNodeId].find((candidate) => result.nodes.some((node) => node.id === candidate));
        setNodeId(preferred ?? "");
      })
      .catch((failure: Error) => { if (!abort.signal.aborted) setError(failure.message); });
    return () => abort.abort();
  }, [sessionId, retry]);

  const duplicates = useMemo(() => duplicateTitles(context?.nodes ?? []), [context]);
  const filtered = useMemo(() => {
    const key = query.trim().toLowerCase();
    return context?.nodes.filter(node => node.title.toLowerCase().includes(key)) ?? [];
  }, [context, query]);
  // 搜索把默认节点排除时，必须显式选择归属。清空搜索可以恢复之前的选择。
  const owner = filtered.some(node => node.id === nodeId) ? nodeId : "";
  function save(linkSource: boolean): void {
    if (composing.current || !context || !owner || !title.trim() || submitted.current) return;
    submitted.current = true;
    setBusy(true);
    setError("");
    requestId.current ||= crypto.randomUUID();
    void postQuestion<NodeQuestionList>({ root: context.root, sessionId }, {
      kind: "add-node-question", nodeId, questionId: requestId.current, title: title.trim(),
      ...(linkSource ? { source } : {}),
      ...(linkSource && group ? { group: { title: groupTitle.trim(), source: group.source } } : {}),
    }).then(() => {
      notifyQuestionsChanged(context.root, nodeId);
      questionNotice(t("questionRecorded"));
      onClose();
    }).catch((failure: Error) => {
      setError(failure.message);
      setFileRejected(source.kind === "file" && (!linkSource || failure.cause === "bad_source"));
    }).finally(() => { submitted.current = false; setBusy(false); });
  }
  return createPortal(<dialog ref={dialog} className="kn-question-capture" aria-label={t("questionCapture")} onCancel={(event) => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <style>{`
      .kn-question-capture { width: min(420px, calc(100vw - 24px)); padding: clamp(14px, 4vw, 20px); box-sizing: border-box;
        max-height: calc(100dvh - 24px); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scroll-padding: 12px;
        color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; font: inherit;
        font-size: 13px; overflow-wrap: anywhere; box-shadow: 0 4px 12px rgb(0 0 0 / 5%), 0 18px 56px rgb(0 0 0 / 19%); }
      .kn-question-capture::backdrop { background: rgb(0 0 0 / 26%); }
      .kn-question-capture form, .kn-question-capture label { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
      .kn-question-capture form { gap: 13px; line-height: 1.5; }
      .kn-question-capture strong { font-size: 15px; font-weight: 600; }
      .kn-question-capture :is(strong, label) + small { margin-top: -9px; }
      .kn-question-capture input, .kn-question-capture select { min-width: 0; width: 100%; min-height: 36px; box-sizing: border-box;
        padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px;
        color: inherit; background: var(--dsw-alias-bg-base); font: inherit; }
      .kn-question-capture :is(input, select):not(:focus) { text-overflow: ellipsis; }
      .kn-question-capture :is(input, select):focus { outline: 1px solid var(--dsw-alias-brand-primary); outline-offset: -1px;
        background: var(--dsw-alias-bg-layer-1); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .kn-question-capture button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .kn-question-capture small { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; font-size: 12px; }
      .kn-question-capture [role="alert"] { color: var(--dsw-alias-state-error-primary); }
      .kn-question-capture [role="alert"] button { display: flex; margin-top: 7px; color: var(--dsw-alias-label-primary); }
      .kn-question-capture footer { display: flex; justify-content: flex-end; gap: 8px; padding-top: 13px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .kn-question-capture button { display: inline-flex; justify-content: center; align-items: center; min-width: 0; min-height: 34px;
        text-align: center; padding: 5px 13px; border-radius: 8px; cursor: pointer; font: inherit;
        color: inherit; border: 1px solid var(--dsw-alias-border-l2); background: transparent; }
      @media (max-width: 380px) { .kn-question-capture footer button { flex: 1 1 auto; padding-inline: 8px; } }
      .kn-question-capture button:hover:enabled { background: var(--dsw-alias-bg-layer-2); }
      .kn-question-capture button[type="submit"] { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-layer-1); border-color: transparent; font-weight: 600; }
      .kn-question-capture button[type="submit"]:hover:enabled { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 88%, var(--dsw-alias-label-primary)); }
      .kn-question-capture button:disabled { opacity: .48; cursor: not-allowed; }
      @media (prefers-reduced-motion: no-preference) {
        .kn-question-capture[open], .kn-question-capture::backdrop { animation: kn-record-appear 145ms ease-out; }
        .kn-question-capture :is(input, select, button) { transition: background-color 125ms ease, box-shadow 125ms ease; }
        @keyframes kn-record-appear { from { opacity: 0; } }
      }
    `}</style>
    <form aria-busy={busy} onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }} onSubmit={(event) => {
      event.preventDefault();
      save(true);
    }}>
      <strong>{t("questionCapture")}</strong>
      <small>{t(questionSourceLabel(source))}{source.kind === "file"
        ? " · " + source.absolutePath.split(/[\\/]/).at(-1) : ""}</small>
      <label>{t("questionTitle")}<input autoFocus required maxLength={120} value={title} disabled={busy}
        onChange={(event) => setTitle(event.target.value)} /></label>
      {group === undefined ? null : <>
        <label>{t("questionParentTitle")} · {t(questionGroupSourceLabel(group.source))}
          <input maxLength={120} value={groupTitle} disabled={busy} placeholder={t("questionTurnUntitled")}
            onChange={(event) => setGroupTitle(event.target.value)} /></label>
        <small>{t("questionParentHint")}</small>
      </>}
      {context ? <>
        <input aria-label={t("questionSearchNodes")} placeholder={t("questionSearchNodes")} value={query} disabled={busy}
          onChange={(event) => setQuery(event.target.value)} />
        <label>{t("questionOwner")}<select required value={owner} disabled={busy || !filtered.length} onChange={(event) => setNodeId(event.target.value)}>
          <option value="">{t(filtered.length ? "questionChooseNode" : "searchMiss")}</option>
          {filtered.map((node) => <option key={node.id} value={node.id}>
            {duplicates.has(node.title) ? node.title + " · " + nodeDetail(node) : node.title}
          </option>)}
        </select></label>
      </> : !error ? <small>{t("questionLoading")}</small> : null}
      {error ? <small role="alert">{error}
        {!context && <button type="button" onClick={() => { setError(""); setRetry(value => value + 1); }}>
          {t("questionRetry")}</button>}
        {fileRejected && <button type="button" disabled={busy || !owner || !title.trim()}
          onClick={() => save(false)}>{t("questionSaveOnly")}</button>}
      </small> : null}
      <footer>
        <button type="button" disabled={busy} onClick={onClose}>{t("questionCancel")}</button>
        <button type="submit" disabled={busy || !owner || !title.trim()}>{t("questionAdd")}</button>
      </footer>
    </form>
  </dialog>, document.body);
}

export function QuestionDocumentAction({ absolutePath, sessionId, t: locale }: {
  absolutePath?: string;
  sessionId?: string;
  t?: unknown;
}): ReactNode {
  const [capture, setCapture] = useState<{
    title: string;
    source: { kind: "file"; sessionId: string; absolutePath: string; line?: number };
  }>();
  const t = useMemo(() => makeTranslator(locale, QUESTION_ZH), [locale]);
  const action = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!absolutePath || !sessionId || !action.current) return;
    return registerPreviewAction(action.current, { kind: "file", absolutePath, sessionId });
  }, [absolutePath, sessionId]);
  if (!absolutePath || !sessionId) return null;
  return <>
    <button ref={action} type="button" data-question-document-action="" title={t("questionCapture")}
      aria-label={t("questionCapture")}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4, padding: "4px 6px",
        borderRadius: 7, color: "inherit", border: 0, font: "inherit", cursor: "pointer", whiteSpace: "nowrap" }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        const owner = previewOwner(event.currentTarget);
        if (!owner) return;
        const { text, line } = fileQuestionSelection(event.currentTarget, window.getSelection());
        setCapture({
          title: text || fileName(absolutePath),
          source: line === undefined ? owner : { ...owner, line },
        });
      }}><UiIcon name="questions" size={15} /><span>{t("questionCapture")}</span></button>
    {capture ? <QuestionCapture source={capture.source} title={capture.title} t={locale}
      /* 一级 = 这份工作区文档 ✓（标题默认文件名，可改 ✓） */
      group={{ title: fileName(capture.source.absolutePath), source: { kind: "file", sessionId: capture.source.sessionId, absolutePath: capture.source.absolutePath } }}
      onClose={() => setCapture(undefined)} /> : null}
  </>;
}
