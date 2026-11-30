import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  NodeQuestion, NodeQuestionList, NoteQuestionSource, QuestionGroup, QuestionGroupSource, QuestionSource,
} from "../shared/node-questions.ts";
import { GRAPH_API_ROUTE } from "../shared/routes.ts";
import { searchKey, type GraphSnapshot } from "../vendor/upstream/data/types.ts";
import { makeTranslator } from "./card-model.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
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
  draft?: NoteQuestionDraft | null;
  fetcher?: FetchLike;
  t?: unknown;
  onLocate(item: NodeQuestion & { source: QuestionSource }, signal: AbortSignal): void | Promise<void>;
  /** 点一级的标题 ⇒ 回到这一级的来源（对话轮次 / 笔记 / 文档 ✓） */
  onOpenGroup(source: QuestionGroupSource): void;
  onPromoted(): void;
}): ReactNode {
  const t = useMemo(() => makeTranslator(props.t, QUESTION_ZH), [props.t]);
  const [list, setList] = useState<NodeQuestionList>(EMPTY);
  const [draft, setDraft] = useState<NoteQuestionDraft | null>(props.draft ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  /** 折叠的一级（面板内的临时状态 ✓；重新打开面板恢复展开 ✓） */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  /** 等用户确认删除的一级 ✓（一级下面可能挂着不少疑问，不能一点就删 ✗） */
  const [pendingDelete, setPendingDelete] = useState<QuestionGroup | null>(null);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const scope = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const appliedDraft = useRef(props.draft?.id);
  const nodeId = props.nodeId;
  const { target, fetcher, root } = props;

  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    return () => abort.abort();
  }, [nodeId, target]);
  useEffect(() => {
    const abort = new AbortController();
    const request = ++revision.current;
    void postQuestion<NodeQuestionList>(target, { kind: "list-node-questions", nodeId }, fetcher, abort.signal)
      .then((result) => { if (!abort.signal.aborted && revision.current === request) setList(result); })
      .catch((failure: Error) => {
        if (!abort.signal.aborted && revision.current === request) setError(failure.message);
      });
    return () => abort.abort();
  }, [nodeId, target, fetcher, refresh]);
  useEffect(() => root ? watchQuestions(root, nodeId, () => setRefresh((value) => value + 1)) : undefined, [root, nodeId]);
  useEffect(() => {
    if (props.draft && appliedDraft.current !== props.draft.id) {
      appliedDraft.current = props.draft.id;
      setDraft(props.draft);
    }
  }, [props.draft]);
  useEffect(() => { if (draft) input.current?.focus(); }, [draft?.id]);

  async function run(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const signal = scope.current?.signal;
    if (inFlight.current || !signal || signal.aborted) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try { await action(signal); }
    catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : t("questionUnavailable"));
    }
    finally { inFlight.current = false; if (!signal.aborted) setBusy(false); }
  }

  async function update(request: Parameters<typeof postQuestion>[1], signal: AbortSignal): Promise<NodeQuestionList> {
    ++revision.current;
    const result = await postQuestion<NodeQuestionList>(target, request, fetcher, signal);
    signal.throwIfAborted();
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

  const prerequisites = new Set(props.graph?.edges.filter((edge) => edge.fromId === nodeId && edge.relationType === "prerequisite").map((edge) => edge.toId));
  const linkedTitles = new Set(props.graph?.nodes.filter((node) => prerequisites.has(node.id))
    .flatMap((node) => [node.title, ...node.aliases]).map(searchKey));
  /** 按一级分组 ✓；一级按存储顺序（新的在前 ✓），组内按存储顺序 ✓ */
  const grouped = list.groups.map((group) => ({
    group,
    items: list.questions.filter((item) => item.groupId === group.id),
  }));
  const groupedIds = new Set(list.groups.map((group) => group.id));
  const ungrouped = list.questions.filter((item) => item.groupId === undefined || !groupedIds.has(item.groupId));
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
      onToggle={(processed) => { void run((signal) => update({ kind: "set-node-question-processed", nodeId, questionId: item.id, processed }, signal).then(() => undefined)); }}
      onLocate={() => {
        const source = item.source;
        if (source) void run(async (signal) => { await props.onLocate({ ...item, source }, signal); });
      }}
      onPromote={() => { void promote(item); }}
      onDelete={(row) => {
        const neighbor = row.nextElementSibling ?? row.previousElementSibling;
        void run(async (signal) => {
          await update({ kind: "delete-node-question", nodeId, questionId: item.id }, signal);
          requestAnimationFrame(() => (neighbor?.querySelector<HTMLButtonElement>(".kn-question-actions") ?? addButton.current)?.focus());
        });
      }}
    />
  );

  return <section className="kn-questions" id={props.id} aria-label={t("questions")}>
    <div className="kn-questions-head">
      <strong>{t("questions")}</strong>
      <button type="button" ref={addButton} disabled={busy} onClick={() => setDraft({ id: crypto.randomUUID(), title: "", groupTitle: props.nodeTitle })}>{t("questionNew")}</button>
      <small>{t("questionHelp")}</small>
    </div>
    {draft ? <form className="kn-question-form" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.title.trim()) return;
      const groupTitle = (draft.groupTitle ?? props.nodeTitle).trim().slice(0, 120);
      void run(async (signal) => {
        await update({
          kind: "add-node-question", nodeId, questionId: draft.id, title: draft.title.trim(),
          ...(draft.source ? { source: draft.source } : {}),
          /* 一级 = 这篇笔记 ✓（手记 / 从笔记划词两种入口都归到当前笔记 ✓） */
          group: { title: groupTitle, source: { kind: "note", nodeId } },
        }, signal);
        setDraft((current) => current?.id === draft.id ? null : current);
        addButton.current?.focus();
      });
    }}>
      {draft.source ? <small>{props.nodeTitle} · {t(questionSourceLabel(draft.source))}</small> : null}
      <label>{t("questionTitle")}<input ref={input} value={draft.title} maxLength={120} required disabled={busy}
        onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
      <label>{t("questionParentTitle")}<input value={draft.groupTitle ?? props.nodeTitle} maxLength={120} disabled={busy}
        onChange={(event) => setDraft({ ...draft, groupTitle: event.target.value })} /></label>
      <small>{t("questionParentHint")}</small>
      <div>
        <button type="button" disabled={busy} onClick={() => { setDraft(null); addButton.current?.focus(); }}>{t("questionCancel")}</button>
        <button type="submit" disabled={busy || !draft.title.trim()}>{t("questionAdd")}</button>
      </div>
    </form> : null}
    {error ? <div className="kn-question-error" role="alert">{error} {list.questions.length === 0 && !draft
      ? <button type="button" onClick={() => { setError(""); setRefresh((value) => value + 1); }}>{t("questionRetry")}</button> : null}</div> : null}
    {grouped.length === 0 && ungrouped.length === 0 ? (
      <p>{t("questionEmpty")}</p>
    ) : (
      <>
        {grouped.map(({ group, items }) => {
          const done = items.filter((item) => item.processed).length;
          const title = group.title === "" ? t("questionTurnUntitled") : group.title;
          const isCollapsed = collapsed.has(group.id);
          const nudge = items.length > 0 && done === items.length && !group.processed;
          return <div className="kn-question-group" key={group.id}>
            <div className="kn-question-group-head" data-processed={group.processed ? "true" : "false"}>
              <button type="button" className="kn-question-group-toggle" aria-expanded={!isCollapsed} disabled={busy}
                aria-label={isCollapsed ? t("questionGroupExpand", { title }) : t("questionGroupCollapse", { title })}
                onClick={() => toggleCollapsed(group.id)}>
                <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d={isCollapsed ? "m6 4 4 4-4 4" : "m4 6 4 4 4-4"} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              <button type="button" className="kn-question-group-title" title={`${t(questionGroupSourceLabel(group.source))} · ${title}`}
                onClick={() => props.onOpenGroup(group.source)}>{title}</button>
              <small className="kn-question-group-progress"
                aria-label={t("questionGroupProgress", { done, total: items.length })}>{done}/{items.length}</small>
              <label className="kn-question-group-check" title={t(questionGroupProcessedLabel(group.source), { title })}>
                <input type="checkbox" checked={group.processed} disabled={busy} aria-label={t(questionGroupProcessedLabel(group.source), { title })}
                  onChange={(event) => toggleGroup(group, event.target.checked)} />
              </label>
              <GroupActions t={t} group={group} busy={busy} count={items.length}
                onLocate={() => props.onOpenGroup(group.source)}
                onDelete={() => setPendingDelete(group)} />
            </div>
            {nudge ? <div className="kn-question-nudge" role="status">{t(questionReviewLabel(group.source))}</div> : null}
            {isCollapsed ? null : (
              <div className="kn-question-group-body">
                {items.length === 0 ? <div className="kn-question-group-empty">{t("questionGroupEmpty")}</div>
                  : <ul aria-label={title}>{items.map(questionRow)}</ul>}
              </div>
            )}
          </div>;
        })}
        {ungrouped.length > 0 ? <div className="kn-question-group kn-question-group-flat">
          <div className="kn-question-group-head kn-question-ungrouped-head">
            <span className="kn-question-group-title">{t("questionUngrouped")}</span>
            <small className="kn-question-group-progress"
              aria-label={t("questionGroupProgress", { done: ungrouped.filter((item) => item.processed).length, total: ungrouped.length })}>{ungrouped.filter((item) => item.processed).length}/{ungrouped.length}</small>
          </div>
          <div className="kn-question-group-body"><ul aria-label={t("questionUngrouped")}>{ungrouped.map(questionRow)}</ul></div>
        </div> : null}
      </>
    )}
    {pendingDelete === null ? null : <ConfirmDialog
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
      aria-label={t("questionGroupActions", { title })} disabled={busy}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeLinecap="round" /></svg>
    </button>
    <div id={id} {...{ popover: "auto" }} className="kn-question-menu" role="group" aria-label={t("questionGroupActions", { title })}>
      <button type="button" disabled={busy}
        onClick={(event) => choose(onLocate, event.currentTarget.closest(".kn-question-menu"))}>{t("questionGroupLocate")}</button>
      <hr /><button type="button" className="kn-question-delete" disabled={busy}
        onClick={(event) => choose(onDelete, event.currentTarget.closest(".kn-question-menu"))}>{t("questionGroupDelete", { count })}</button>
    </div>
  </>;
}

function QuestionRow({ item, busy, linked, t, onToggle, onLocate, onPromote, onDelete }: {
  item: NodeQuestion; busy: boolean; linked: boolean; t: ReturnType<typeof makeTranslator>;
  onToggle(processed: boolean): void; onLocate(): void; onPromote(): void; onDelete(row: HTMLElement): void;
}): ReactNode {
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const choose = (action: () => void) => { menu.current?.hidePopover(); action(); };
  return <li className="kn-question-row" ref={row}>
    <label><input type="checkbox" aria-label={t("questionProcessed", { title: item.title })} checked={item.processed} disabled={busy}
      onChange={(event) => onToggle(event.target.checked)} /><span>{item.title}</span></label>
    <button type="button" className="kn-question-actions" {...{ popovertarget: id }} aria-label={t("questionActions", { title: item.title })} disabled={busy}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeLinecap="round" /></svg>
    </button>
    <div ref={menu} id={id} {...{ popover: "auto" }} className="kn-question-menu" role="group" aria-label={t("questionActions", { title: item.title })}>
      <button type="button" disabled={!item.source || busy} onClick={() => choose(onLocate)}>
        {t("questionLocate")}<small>{item.source?.kind === "file" ? item.source.path : t(questionSourceLabel(item.source))}</small>
      </button>
      <button type="button" disabled={linked || busy} onClick={() => choose(onPromote)}>{t("questionPromote")}</button>
      <hr /><button type="button" className="kn-question-delete" disabled={busy} onClick={() => choose(() => { if (row.current) onDelete(row.current); })}>{t("questionDelete")}</button>
    </div>
  </li>;
}
