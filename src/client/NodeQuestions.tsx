import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type ReactNode, type SetStateAction } from "react";
import type {
  NodeQuestion, NodeQuestionList, NoteQuestionSource, QuestionGroup, QuestionGroupSource, QuestionSource,
} from "../shared/node-questions.ts";
import { GRAPH_API_ROUTE } from "../shared/routes.ts";
import { searchKey, type GraphSnapshot } from "../vendor/upstream/data/types.ts";
import { makeTranslator } from "./card-model.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { UiIcon } from "./PanelDetails.tsx";
import type { DocumentTarget, FetchLike } from "./node-document-client.ts";
import {
  postQuestion, QUESTION_ZH, questionGroupProcessedLabel, questionGroupSourceLabel,
  questionReviewLabel, questionSourceLabel, watchQuestions,
} from "./node-questions-client.ts";

export interface NoteQuestionDraft {
  id: string;
  title: string;
  source?: NoteQuestionSource;
  /** 一级（笔记来源）标题 ✓：默认是当前笔记名，可在表单里改 ✓ */
  groupTitle?: string;
}

/** 空列表常量（避免每次渲染新建 ✓） */
const EMPTY: NodeQuestionList = { groups: [], questions: [] };

export function NodeQuestions(props: {
  id: string;
  nodeId: string;
  nodeTitle: string;
  root?: string;
  target?: DocumentTarget;
  graph?: GraphSnapshot;
  draft: NoteQuestionDraft | null;
  onDraftChange: Dispatch<SetStateAction<NoteQuestionDraft | null>>;
  onClose(): void;
  onBusyChange(busy: boolean): void;
  fetcher?: FetchLike;
  t?: unknown;
  onLocate(item: NodeQuestion & { source: QuestionSource }, signal: AbortSignal): void | Promise<void>;
  /** 点一级的标题 ⇒ 回到这一级的来源（对话轮次 / 笔记 / 文档 ✓） */
  onOpenGroup(source: QuestionGroupSource): void;
  onPromoted(): void;
}): ReactNode {
  const t = useMemo(() => makeTranslator(props.t, QUESTION_ZH), [props.t]);
  const [list, setList] = useState<NodeQuestionList>(EMPTY);
  const { draft, onDraftChange: setDraft } = props;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  /** 折叠的一级（面板内的临时状态 ✓；重新打开面板恢复展开 ✓） */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingOnly, setPendingOnly] = useState(false);
  /** 等用户确认删除的一级 ✓（一级下面可能挂着不少疑问，不能一点就删 ✗） */
  const [pendingDelete, setPendingDelete] = useState<QuestionGroup | null>(null);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const scope = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<{ signal: AbortSignal; control?: HTMLElement | null } | null>(null);
  const composing = useRef(false);
  const reloadAfterWrite = useRef(false);
  const nodeId = props.nodeId;
  const { target, fetcher, root } = props;
  const focusDraft = () => {
    const pane = input.current?.closest(".kn-questions");
    if (pane) pane.scrollTop = 0;
    input.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    return () => abort.abort();
  }, [nodeId, target]);
  useEffect(() => {
    const abort = new AbortController();
    const request = ++revision.current;
    setLoadError("");
    setLoading(true);
    void postQuestion<NodeQuestionList>(target, { kind: "list-node-questions", nodeId }, fetcher, abort.signal)
      .then((result) => { if (!abort.signal.aborted && revision.current === request) setList(result); })
      .catch((failure: Error) => {
        if (!abort.signal.aborted && revision.current === request) setLoadError(failure.message);
      }).finally(() => {
        if (!abort.signal.aborted && revision.current === request) setLoading(false);
      });
    return () => abort.abort();
  }, [nodeId, target, fetcher, refresh]);
  useEffect(() => root ? watchQuestions(root, nodeId, () => {
    if (inFlight.current) reloadAfterWrite.current = true;
    else setRefresh((value) => value + 1);
  }) : undefined, [root, nodeId]);
  useEffect(() => {
    composing.current = false;
    if (draft) focusDraft();
  }, [draft?.id]);

  // 等 React 提交新列表并恢复按钮后再补位。用户已回到正文或其他控件时保留新焦点。
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (busy || !pending) return;
    pendingFocus.current = null;
    const add = addButton.current;
    if (pending.signal.aborted || !add?.isConnected) return;
    const doc = add.ownerDocument;
    if (doc.activeElement && doc.activeElement !== doc.body) return;
    const next = pending.control;
    (next?.isConnected && !next.closest("[inert]") ? next : add).focus();
  }, [busy, list]);

  async function run(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const signal = scope.current?.signal;
    if (inFlight.current || !signal || signal.aborted) return;
    inFlight.current = true;
    setBusy(true);
    props.onBusyChange(true);
    setError("");
    try { await action(signal); }
    catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : t("questionUnavailable"));
    }
    finally {
      inFlight.current = false;
      if (!signal.aborted) {
        setBusy(false);
        props.onBusyChange(false);
        if (reloadAfterWrite.current) {
          reloadAfterWrite.current = false;
          setRefresh((value) => value + 1);
        }
      }
    }
  }

  async function update(request: Parameters<typeof postQuestion>[1], signal: AbortSignal): Promise<NodeQuestionList> {
    const result = await postQuestion<NodeQuestionList>(target, request, fetcher, signal);
    signal.throwIfAborted();
    ++revision.current;
    setLoading(false);
    setLoadError("");
    setList(result);
    return result;
  }

  function promote(item: NodeQuestion): Promise<void> {
    return run(async (signal) => {
      const response = await (fetcher ?? fetch)(GRAPH_API_ROUTE, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ ...target, kind: "add-prerequisite", fromId: nodeId, title: item.title, create: true }),
      });
      const result = await response.json() as { ok?: boolean; error?: { message?: string } };
      signal.throwIfAborted();
      if (("ok" in response && response.ok === false) || result.ok !== true) throw new Error(result.error?.message ?? t("questionUnavailable"));
      props.onPromoted();
    });
  }

  /** 勾选 / 取消勾选一级 ✓（"整段回复已理解" ✓ 与二级的"已处理"是两个独立事实 ✓） */
  function toggleGroup(group: QuestionGroup, processed: boolean): void {
    void run((signal) => update({ kind: "set-node-question-group-processed", nodeId, groupId: group.id, processed }, signal).then(() => undefined));
  }

  function deleteGroup(group: QuestionGroup): void {
    setPendingDelete(null);
    void run((signal) => update({ kind: "delete-node-question-group", nodeId, groupId: group.id }, signal).then(() => undefined));
  }

  const linkedTitles = useMemo(() => {
    const prerequisites = new Set(props.graph?.edges.filter((edge) => edge.fromId === nodeId && edge.relationType === "prerequisite").map((edge) => edge.toId));
    return new Set(props.graph?.nodes.filter((node) => prerequisites.has(node.id))
      .flatMap((node) => [node.title, ...(node.aliases ?? [])]).map(searchKey));
  }, [nodeId, props.graph]);
  // 一次遍历保留原始顺序。旧数据和缺失分组的条目仍可在“未分组”里找到。
  const { grouped, ungrouped, doneCount, ungroupedDone, ungroupedTotal } = useMemo(() => {
    const buckets = new Map<string, NodeQuestion[]>();
    const grouped = list.groups.map(group => {
      const items: NodeQuestion[] = [];
      buckets.set(group.id, items);
      return { group, items };
    });
    const ungrouped: NodeQuestion[] = [];
    for (const item of list.questions) {
      const bucket = item.groupId ? buckets.get(item.groupId) : undefined;
      (bucket ?? ungrouped).push(item);
    }
    const visible = (items: NodeQuestion[]) => pendingOnly ? items.filter(item => !item.processed) : items;
    return {
      grouped: grouped.map(({ group, items }) => ({
        group, items, done: items.filter(item => item.processed).length, shown: visible(items),
      })).filter(({ group, shown }) => !pendingOnly || !group.processed || shown.length > 0),
      ungrouped: visible(ungrouped),
      ungroupedTotal: ungrouped.length,
      ungroupedDone: ungrouped.filter(item => item.processed).length,
      doneCount: list.questions.filter(item => item.processed).length,
    };
  }, [list, pendingOnly]);
  const total = list.questions.length;
  const progress = t("questionGroupProgress", { done: doneCount, total });
  const toggleCollapsed = (id: string): void => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** 一行二级疑问 ✓（组内 / 未分组共用 ✓） */
  const questionRow = (item: NodeQuestion): ReactNode => (
    <QuestionRow key={item.id} item={item} busy={busy} linked={linkedTitles.has(searchKey(item.title))} t={t}
      onToggle={(processed, control) => {
        // Filtering a completed item removes its input. Keep keyboard review
        // in the same group unless the user has already returned to the note.
        const row = control.closest("li");
        const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
        const next = neighbor?.querySelector<HTMLInputElement>("input")
          ?? row?.closest(".kn-question-group")?.querySelector<HTMLInputElement>(".kn-question-group-check input");
        void run(async signal => {
          await update({ kind: "set-node-question-processed", nodeId, questionId: item.id, processed }, signal);
          pendingFocus.current = { signal, control: pendingOnly && processed ? next ?? null : control };
        });
      }}
      onLocate={() => {
        const source = item.source;
        if (source) void run(async (signal) => { await props.onLocate({ ...item, source }, signal); });
      }}
      onPromote={() => { void promote(item); }}
      onDelete={(row) => {
        const neighbor = row.nextElementSibling ?? row.previousElementSibling;
        void run(async (signal) => {
          await update({ kind: "delete-node-question", nodeId, questionId: item.id }, signal);
          pendingFocus.current = { signal, control: neighbor?.querySelector<HTMLButtonElement>(".kn-question-actions") ?? null };
        });
      }}
    />
  );

  return <section className="kn-questions" id={props.id} aria-label={t("questions")} aria-busy={loading || busy}
    onKeyDown={(event) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== "Escape"
        || pendingDelete || event.currentTarget.querySelector(":popover-open")) return;
      event.preventDefault();
      event.stopPropagation();
      if (busy) return;
      if (draft && (event.target as Element).closest("form")) {
        setDraft(null);
        addButton.current?.focus();
      } else props.onClose();
    }}>
    <div className="kn-review-head">
      <div className="kn-questions-head">
        <strong title={t("questionHelp")}><UiIcon name="questions" />{t("questions")}</strong>
        <button type="button" ref={addButton} disabled={busy} onClick={() => {
          if (draft) focusDraft();
          else setDraft({ id: crypto.randomUUID(), title: "", groupTitle: props.nodeTitle });
        }}><UiIcon name="plus" size={14} />{t("questionNew")}</button>
      </div>
      {total > 0 && !draft && <div className="kn-review-progress">
        <progress value={doneCount} max={total} aria-label={progress} title={progress} />
        <small title={progress}>{doneCount}/{total}</small>
        <button type="button" disabled={busy} aria-pressed={pendingOnly}
          onClick={() => setPendingOnly(value => !value)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"
            strokeLinecap="round" aria-hidden="true"><path d="M2 4h12M4 8h8M6.5 12h3" /></svg>
          {t("questionPendingOnly")}
        </button>
      </div>}
    </div>
    {draft ? <form className="kn-question-form" onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }} onSubmit={(event) => {
      event.preventDefault();
      if (composing.current || !draft.title.trim()) return;
      const groupTitle = (draft.groupTitle ?? props.nodeTitle).trim().slice(0, 120);
      void run(async (signal) => {
        const result = await update({
          kind: "add-node-question", nodeId, questionId: draft.id, title: draft.title.trim(),
          ...(draft.source ? { source: draft.source } : {}),
          /* 一级 = 这篇笔记 ✓（手记 / 从笔记划词两种入口都归到当前笔记 ✓） */
          group: { title: groupTitle, source: { kind: "note", nodeId } },
        }, signal);
        const groupId = result.questions.find(item => item.id === draft.id)?.groupId;
        if (groupId && collapsed.has(groupId)) toggleCollapsed(groupId);
        setDraft((current) => current?.id === draft.id ? null : current);
        pendingFocus.current = { signal };
      });
    }}>
      {draft.source ? <small>{props.nodeTitle} · {t(questionSourceLabel(draft.source))}</small> : null}
      <label>{t("questionTitle")}<input ref={input} value={draft.title} maxLength={120} required disabled={busy}
        onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
      <label title={t("questionParentHint")}>{t("questionParentTitle")}<input value={draft.groupTitle ?? props.nodeTitle} maxLength={120} disabled={busy}
        onChange={(event) => setDraft({ ...draft, groupTitle: event.target.value })} /></label>
      <div>
        <button type="button" disabled={busy} onClick={() => { setDraft(null); addButton.current?.focus(); }}>{t("questionCancel")}</button>
        <button type="submit" disabled={busy || !draft.title.trim()}>{t("questionAdd")}</button>
      </div>
    </form> : null}
    {error ? <div className="kn-question-error" role="alert">{error}</div> : null}
    {loadError ? <div className="kn-question-error" role="alert">{loadError}
      <button type="button" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>{t("questionRetry")}</button>
    </div> : null}
    {grouped.length === 0 && ungrouped.length === 0 ? (
      loadError || draft ? null : <p role="status">
        <UiIcon name={pendingOnly && total ? "check" : "questions"} size={24} />
        {loading ? t("questionLoading") : pendingOnly && total ? progress : <>{t("questionEmpty")}<small>{t("questionHelp")}</small></>}
      </p>
    ) : (
      <>
        {grouped.map(({ group, items, done, shown }) => {
          const title = group.title === "" ? t("questionTurnUntitled") : group.title;
          const isCollapsed = collapsed.has(group.id);
          const nudge = items.length > 0 && done === items.length && !group.processed;
          return <div className="kn-question-group" key={group.id}>
            <div className="kn-question-group-head" data-processed={group.processed ? "true" : "false"}
              data-complete={items.length > 0 && done === items.length}>
              <button type="button" className="kn-question-group-toggle" aria-expanded={!isCollapsed} disabled={busy}
                aria-label={isCollapsed ? t("questionGroupExpand", { title }) : t("questionGroupCollapse", { title })}
                onClick={() => toggleCollapsed(group.id)}>
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              <button type="button" className="kn-question-group-title" title={`${t(questionGroupSourceLabel(group.source))} · ${title}`}
                onClick={() => props.onOpenGroup(group.source)}>
                <UiIcon name={group.source.kind === "chat" ? "chat" : group.source.kind === "file" ? "link" : "note"} size={14} />
                <span>{title}</span>
              </button>
              <small className="kn-question-group-progress"
                aria-label={t("questionGroupProgress", { done, total: items.length })}>
                {items.length > 0 ? <svg width="12" height="12" viewBox="0 0 12 12" fill="none" strokeWidth="1.7" aria-hidden="true">
                  <circle cx="6" cy="6" r="4.6" stroke="var(--line)" />
                  <circle cx="6" cy="6" r="4.6" transform="rotate(-90 6 6)" pathLength="1" stroke="currentColor"
                    strokeDasharray="1" strokeDashoffset={1 - done / items.length} />
                </svg> : null}{done}/{items.length}</small>
              <label className="kn-question-group-check" title={t(questionGroupProcessedLabel(group.source), { title })}>
                <input type="checkbox" checked={group.processed} disabled={busy} aria-label={t(questionGroupProcessedLabel(group.source), { title })}
                  onChange={(event) => toggleGroup(group, event.target.checked)} />
              </label>
              <GroupActions t={t} group={group} busy={busy} count={items.length}
                onLocate={() => props.onOpenGroup(group.source)}
                onDelete={() => setPendingDelete(group)} />
            </div>
            {nudge ? <div className="kn-question-nudge" role="status">{t(questionReviewLabel(group.source))}</div> : null}
            <div className="kn-question-group-reveal" aria-hidden={isCollapsed}
              {...(isCollapsed ? { inert: "" } : {})}>
              <div className="kn-question-group-body">
                {items.length === 0 ? <div className="kn-question-group-empty">{t("questionGroupEmpty")}</div>
                  : shown.length > 0 ? <ul aria-label={title}>{shown.map(questionRow)}</ul> : null}
              </div>
            </div>
          </div>;
        })}
        {ungrouped.length > 0 ? <div className="kn-question-group kn-question-group-flat">
          <div className="kn-question-group-head kn-question-ungrouped-head">
            <span className="kn-question-group-title">{t("questionUngrouped")}</span>
            <small className="kn-question-group-progress"
              aria-label={t("questionGroupProgress", { done: ungroupedDone, total: ungroupedTotal })}>{ungroupedDone}/{ungroupedTotal}</small>
          </div>
          <div className="kn-question-group-body"><ul aria-label={t("questionUngrouped")}>{ungrouped.map(questionRow)}</ul></div>
        </div> : null}
      </>
    )}
    {pendingDelete === null ? null : <ConfirmDialog destructive
      title={t("questionGroupDeleteTitle")}
      message={t("questionGroupDeleteMessage", {
        title: pendingDelete.title === "" ? t("questionTurnUntitled") : pendingDelete.title,
        count: list.questions.filter((item) => item.groupId === pendingDelete.id).length,
      })}
      confirmLabel={t("questionDelete")}
      cancelLabel={t("questionCancel")}
      busy={busy}
      onCancel={() => setPendingDelete(null)}
      onConfirm={() => { if (pendingDelete) deleteGroup(pendingDelete); }}
    />}
  </section>;
}

function moveInMenu(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
  const trigger = event.currentTarget.matches(".kn-question-actions");
  const keys = trigger ? ["ArrowDown", "ArrowUp"] : ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const menu = trigger ? event.currentTarget.nextElementSibling : event.currentTarget;
  if (!(menu instanceof HTMLElement)) return;
  const options = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:enabled"));
  if (!options.length) return;
  event.preventDefault();
  if (trigger && !menu.matches(":popover-open")) event.currentTarget.click();
  const index = options.findIndex(button => button === event.target);
  const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
    : event.key === "ArrowDown" ? (index + 1) % options.length
    : index <= 0 ? options.length - 1 : index - 1;
  options[next]?.focus();
}

/** 一级行尾的 ⋯ 菜单 ✓（定位来源 / 删除整级 ✓；都做在 popover 里，和二级行一致 ✓） */
function GroupActions({ t, group, busy, count, onLocate, onDelete }: {
  group: QuestionGroup; busy: boolean; count: number; t: ReturnType<typeof makeTranslator>;
  onLocate(): void; onDelete(): void;
}): ReactNode {
  const id = useId();
  const choose = (action: () => void, menu: Element | null): void => {
    if (menu instanceof HTMLElement) menu.hidePopover();
    action();
  };
  const title = group.title === "" ? t("questionTurnUntitled") : group.title;
  return <>
    <button type="button" className="kn-question-actions kn-question-group-actions" {...{ popovertarget: id }}
      aria-label={t("questionGroupActions", { title })} disabled={busy} onKeyDown={moveInMenu}>
      <MoreIcon />
    </button>
    <div id={id} {...{ popover: "auto" }} className="kn-question-menu" role="group" aria-label={t("questionGroupActions", { title })} onKeyDown={moveInMenu}>
      <button type="button" disabled={busy}
        onClick={(event) => choose(onLocate, event.currentTarget.closest(".kn-question-menu"))}><UiIcon name="arrow" size={15} />{t("questionGroupLocate")}</button>
      <hr /><button type="button" className="kn-question-delete" disabled={busy}
        onClick={(event) => choose(onDelete, event.currentTarget.closest(".kn-question-menu"))}><UiIcon name="trash" size={15} />{t("questionGroupDelete", { count })}</button>
    </div>
  </>;
}

function MoreIcon(): ReactNode {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="3" cy="8" r="1.25" /><circle cx="8" cy="8" r="1.25" /><circle cx="13" cy="8" r="1.25" />
  </svg>;
}

function QuestionRow({ item, busy, linked, t, onToggle, onLocate, onPromote, onDelete }: {
  item: NodeQuestion; busy: boolean; linked: boolean; t: ReturnType<typeof makeTranslator>;
  onToggle(processed: boolean, control: HTMLInputElement): void; onLocate(): void; onPromote(): void; onDelete(row: HTMLElement): void;
}): ReactNode {
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const choose = (action: () => void) => { menu.current?.hidePopover(); action(); };
  return <li className="kn-question-row" ref={row}>
    <label><input type="checkbox" aria-label={t("questionProcessed", { title: item.title })} checked={item.processed} disabled={busy}
      onChange={(event) => onToggle(event.target.checked, event.target)} /><span>{item.title}</span></label>
    <button type="button" className="kn-question-actions" {...{ popovertarget: id }} aria-label={t("questionActions", { title: item.title })} disabled={busy} onKeyDown={moveInMenu}>
      <MoreIcon />
    </button>
    <div ref={menu} id={id} {...{ popover: "auto" }} className="kn-question-menu" role="group" aria-label={t("questionActions", { title: item.title })} onKeyDown={moveInMenu}>
      <button type="button" disabled={!item.source || busy} onClick={() => choose(onLocate)}>
        <UiIcon name="arrow" size={15} />{t("questionLocate")}<small>{item.source?.kind === "file" ? item.source.path : t(questionSourceLabel(item.source))}</small>
      </button>
      <button type="button" disabled={linked || busy} onClick={() => choose(onPromote)}><UiIcon name="pre" size={15} />{t("questionPromote")}</button>
      <hr /><button type="button" className="kn-question-delete" disabled={busy} onClick={() => choose(() => { if (row.current) onDelete(row.current); })}><UiIcon name="trash" size={15} />{t("questionDelete")}</button>
    </div>
  </li>;
}
