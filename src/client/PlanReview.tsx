/**
 * 「提案审阅」：agent 只能**提案**（写出计划文件，一个节点都不建）；落地与撤销只在这里、由用户点击触发——
 * 这是"agent 建节点可控"的最后一环。
 *
 * **弹窗只有两个出口**（用户要求 2026-10-10："不用稍后再说，要么添加节点，要么取消这提案"）：
 * 1. 「创建选中的 N 条」⇒ 落地，弹窗立即消失 ✓；
 * 2. 「取消这提案」⇒ **丢弃**：客户端立刻隐藏 + 让宿主删掉计划文件 ✓（宿主还没更新时先本地记住、
 *    下次拉列表时补删 ✓），弹窗立即消失且**永不再弹** ✓。
 * 没有"稍后再说"，面板上也没有"待审提案"小入口 ✓ —— 待审就是"还没决定"，那就该弹 ✓。
 *
 * 另外两条实测约定：
 * - **及时刷新**：agent 提交提案只写库里的计划文件，图的 `revision` 不会变 ⇒ 只靠"图数据变了才拉"
 *   会一直看不见（用户实测：切走再切回才出现 ✗）。所以这里**自己按秒轮询** `list-plans` ✓。
 * - **默认不全选**：一件 30 条的提案默认只勾前 `APPLY_DEFAULT_LIMIT` 条（见 plan-view.ts ✓）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { GRAPH_API_ROUTE } from "../shared/routes.ts";
import { ensurePlanDialogStyle } from "./plan-dialog-css.ts";
import { UiIcon } from "./PanelDetails.tsx";
import { deepActiveElement, focusableElements, restorePreviousFocus, trapTabKey } from "./modal-focus.ts";
import {
  forgetDismissedPlan,
  markPlanDismissed,
  readDismissedPlans,
} from "./plan-dismissed.ts";
import {
  describeApply,
  formatPlanTime,
  mergeSelection,
  openPlans,
  samePlanList,
  sameSelection,
  selectionLabel,
  undoablePlans,
  type ApplyOutcome,
  type PlanSummary,
} from "./plan-view.ts";
/** 提案轮询间隔：agent 交完提案，用户最多等这么久就能看到弹窗 ✓（一次 list-plans 很便宜） */
const PLAN_POLL_MS = 2000;

/**
 * 已经**取消过**的提案记录（模块级 + localStorage ✓，见 `plan-dismissed.ts`）。
 *
 * 两条作用：
 * 1. 取消之后**立刻生效**，换会话/重开面板/重启 DSH 都不再弹 ✓；
 * 2. 宿主半是启动时加载的 ⇒ 还没重启时"删计划文件"那条路不存在，这次取消先记在本地 ✓，
 *    等宿主能删了再补删（`retryDiscarded` ✓）⇒ 磁盘最终干净 ✓。
 */
const dismissedPlans = new Map<string, string>(readDismissedPlans().map((entry) => [entry.id, entry.root]));

/**
 * 落地/撤销的「回执」显示多久。
 *
 * 用户要求：这些提示**不许长期占着面板**（实测：落地完那张「已按你的确认落地 / 撤销本次新建」
 * 会一直挂在那里 ✗）。所以它是一条**短暂回执**：到点自己消失 ✓；想立刻收起就点 × ✓。
 * 撤销入口只在窗口期内可用；过了之后要撤掉那几个空节点，用图谱的「删除当前节点」即可 ✓。
 */
const TRANSIENT_MS = 10_000;

/** 刚落地的提案：id → 回执（撤销入口只在窗口期内渲染 ✓） */
const freshlyApplied = new Map<string, { at: number; createdCount: number; createdAt: number }>();

/** 操作回执（「新建 2 个 · 复用 1 个」/「已撤销…」）：文本 + 落笔时间 ✓ */
type Receipt = { text: string; at: number };

export interface PlanReviewProps {
  /** 当前库根（面板已知）；没有就不渲染 */
  root?: string;
  /** 数据版本：变化时重新拉取提案（落地后由调用方改） */
  reloadToken?: number | string;
  /** 落地/撤销成功后通知面板刷新图谱 */
  onChanged?: () => void;
  /** 逐步上报 */
  report?: (step: string, detail?: Record<string, unknown> | null) => void;
  /** 文案（都有中文默认值，可不传） */
  copy?: {
    pendingTitle?: string;
    tagCreate?: string;
    tagReuse?: string;
    nothingSelected?: string;
    /** 「取消这提案」按钮（点击 = **丢弃**这份提案 ✓） */
    discard?: string;
    hint?: string;
    appliedTitle?: string;
    createdCount?: string;
    undo?: string;
    undoDone?: string;
    /** 关闭弹窗（× / Esc / 点背景）的提示：与"取消"同一语义（丢弃 ✓） */
    close?: string;
    receiptClose?: string;
    /** 落地失败时的兜底提示（宿主没给 message 才用 ✓） */
    applyFailed?: string;
    /** 撤销失败时的兜底提示（同上 ✓） */
    undoFailed?: string;
    /** 提案卡右上角的条数（`{count}` 占位 ✓） */
    itemCount?: string;
  };
}

interface PlanListResponse {
  ok?: boolean;
  plans?: PlanSummary[];
  error?: { message?: string };
}

/** 一次路由调用的返回（放宽类型，避免把 host 形状写死） */
type PostResult = { ok?: boolean; error?: { message?: string } } & Record<string, unknown>;

/**
 * 默认文案：宿主 locale 服务缺席、或调用方没传 `copy` 时的兜底 ✓。
 *
 * 键名与插件词典（`index.ts` 的 DICT_ZH / DICT_EN）**同名**，
 * 这样守门测试（"组件字面兜底字典的键必须在中英词典里都有 ✓"）能一路盯住不漏翻译 ✓。
 */
const LITERAL: Record<string, string> = {
  planPendingTitle: "AI 提交的知识点提案",
  planTagCreate: "新建",
  planTagReuse: "复用已有",
  planNothingSelected: "未勾选",
  planDiscard: "丢弃提案",
  planHint: "确认后才会创建节点，关闭将丢弃提案。",
  planAppliedTitle: "已应用提案",
  planCreatedCount: "新建了 {n} 个节点。撤销会删除这些节点的笔记文件。",
  planUndo: "撤销本次新建",
  planUndoDone: "已撤销，删除了本次新建的 {n} 个节点。",
  planClose: "丢弃提案并关闭",
  planReceiptClose: "关闭操作提示",
  planApplyFailed: "应用提案失败",
  planUndoFailed: "撤销失败",
  planItemCount: "{count} 条",
};

/**
 * 提案审阅区 + 提案弹窗。
 * @param props - 库根、刷新钩子与上报。
 * @returns 有待审/可撤销内容时渲染（弹窗按需 portal 到 body）✓。
 */
export function PlanReview(props: PlanReviewProps): ReactNode {
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  /** 操作回执（短暂提示：到点自己消失 ✓） */
  const [note, setNote] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 弹窗开着吗 ✓ */
  const [dialog, setDialog] = useState(false);
  /**
   * 用户已经**取消过**的提案 id（模块级 `dismissedPlans` 的渲染快照 ✓）。
   *
   * 取消 = 弹窗立即消失、且**永不再弹** ✓（用户要求）；同时会请宿主把计划文件删掉 ✓
   * （宿主还没更新时先本地记住，下次拉列表时补删 ✓）。
   */
  const [dismissed, setDismissed] = useState<string[]>(() => [...dismissedPlans.keys()]);
  /** 回执/撤销窗口的滴答：让"到点自己消失"能真的重渲染一次 ✓ */
  const [receiptTick, setReceiptTick] = useState(0);
  /** 弹窗节点与关闭后要归还焦点的触发控件（触发控件也可能在 Shadow DOM 里）。 */
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  /** 只接受"按下与松开都在背景上"的点击，避免从提案正文里拖选文字时误丢弃。 */
  const backdropPressed = useRef(false);
  /** 只让最新一次 list-plans 的响应落地：轮询与手动刷新可能并发。 */
  const reloadSeq = useRef(0);
  /**
   * 当前列表/勾选的镜像。轮询逻辑先用它比较再决定要不要 setState：
   * React 的“相同值跳过渲染”仍可能为函数式更新排一次检查，而镜像比较能让
   * 完全没变化的 2 秒轮询一次 commit 都不触发。
   */
  const plansRef = useRef<PlanSummary[]>([]);
  const selectedRef = useRef<Record<string, string[]>>({});

  const copy = {
    pendingTitle: props.copy?.pendingTitle ?? LITERAL.planPendingTitle,
    tagCreate: props.copy?.tagCreate ?? LITERAL.planTagCreate,
    tagReuse: props.copy?.tagReuse ?? LITERAL.planTagReuse,
    nothingSelected: props.copy?.nothingSelected ?? LITERAL.planNothingSelected,
    discard: props.copy?.discard ?? LITERAL.planDiscard,
    hint: props.copy?.hint ?? LITERAL.planHint,
    appliedTitle: props.copy?.appliedTitle ?? LITERAL.planAppliedTitle,
    createdCount: props.copy?.createdCount ?? LITERAL.planCreatedCount,
    undo: props.copy?.undo ?? LITERAL.planUndo,
    undoDone: props.copy?.undoDone ?? LITERAL.planUndoDone,
    close: props.copy?.close ?? LITERAL.planClose,
    receiptClose: props.copy?.receiptClose ?? LITERAL.planReceiptClose,
    applyFailed: props.copy?.applyFailed ?? LITERAL.planApplyFailed,
    undoFailed: props.copy?.undoFailed ?? LITERAL.planUndoFailed,
    itemCount: props.copy?.itemCount ?? LITERAL.planItemCount,
  };

  const report = (step: string, detail: Record<string, unknown> | null = null): void => {
    try {
      props.report?.(step, detail);
    } catch {
      // 上报失败不影响功能
    }
  };

  /** 弹窗是 portal 到 body 的 ⇒ 样式得自己注进 head ✓（面板的 shadow 样式管不到它） */
  useEffect(() => {
    if (typeof document === "undefined") return;
    ensurePlanDialogStyle(document);
  }, []);

  const post = useCallback(async (body: Record<string, unknown>): Promise<PostResult> => {
    const response = await fetch(GRAPH_API_ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    return (await response.json()) as PostResult;
  }, []);

  /**
   * 请宿主**删掉计划文件**（「取消这提案」的正常路径 ✓）。
   * @param id - 提案 id。
   * @param root - 库根（补删时用记录里的 root ✓）。
   * @returns 宿主确认删掉了 ⇒ true ✓。
   */
  const discardOnHost = useCallback(async (id: string, root: string | undefined): Promise<boolean> => {
    if (root === undefined || root.trim() === "") return false;
    try {
      const body = await post({ kind: "discard-plan", root, planId: id });
      return body.ok === true;
    } catch {
      return false;
    }
  }, [post]);

  /**
   * **补删**：之前取消过、但宿主当时还不支持删除（宿主半是启动时加载的 ⇒ 刚更新完那条路还不存在 ✓）
   * 的提案，现在如果能删就删掉，并把本地记录也清掉 ✓。删不掉就留着记录，下次再试 ✓。
   * @param list - 刚拉到的提案列表（只对**还在列表里**的补删，省得每次都问一遍 ✓）。
   */
  const retryDiscarded = useCallback(async (list: readonly PlanSummary[]): Promise<void> => {
    const present = new Set(list.map((plan) => plan.id));
    for (const [id, root] of [...dismissedPlans]) {
      if (!present.has(id)) continue;
      if (await discardOnHost(id, root)) {
        dismissedPlans.delete(id);
        forgetDismissedPlan(id);
        setDismissed([...dismissedPlans.keys()]);
        report("plan-discard-retried", { ok: true });
      }
    }
  }, [discardOnHost]);

  const reload = useCallback(async (): Promise<void> => {
    if (props.root === undefined || props.root.trim() === "") return;
    const seq = ++reloadSeq.current;
    try {
      const body = (await post({ kind: "list-plans", root: props.root })) as PlanListResponse;
      /* 轮询与手动刷新/落地后的刷新可能并发：迟到的旧响应不能覆盖新列表。 */
      if (seq !== reloadSeq.current) return;
      const list = body.ok === true ? (body.plans ?? []) : [];
      if (!samePlanList(plansRef.current, list)) {
        plansRef.current = list;
        setPlans(list);
      }
      /*
       * 默认勾选：**只给"第一次见到"的提案**套默认（前 N 条）。
       *
       * 之前每次 reload 都无条件重置成默认前 N 条，而面板只要数据一刷新就会 reload
       * （reloadToken 变）⇒ 用户勾了第 11 条，下一拍又被抹掉，表现就是"点了选不上"（实测反馈）。
       * 用户已经做过的选择，刷新不该丢。
       */
      const nextSelected = mergeSelection(selectedRef.current, list);
      if (!sameSelection(selectedRef.current, nextSelected)) {
        selectedRef.current = nextSelected;
        setSelected(nextSelected);
      }
      report("plan-list", { count: list.length });
      /* 顺手补删：之前取消过、但当时宿主还删不掉的提案（宿主半更新后这里就清干净了 ✓） */
      void retryDiscarded(list);
    } catch {
      /*
       * 后台轮询偶发失败（网络抖动/超时）时保留上一份已知提案：
       * 直接清空会让正在审阅的弹窗消失、下一拍又弹回来，焦点也随之丢失。
       * 宿主明确回答 ok:false 时仍按上面的空列表处理。
       */
    }
  }, [post, props.root, retryDiscarded]);

  useEffect(() => {
    void reload();
  }, [reload, props.reloadToken]);

  /**
   * **及时刷新**（用户实测问题）：agent 提交提案只写计划文件，图的 revision 不变 ⇒
   * 只靠 reloadToken 会一直看不见，切走再切回才出现 ✗。这里自己按秒拉一次 ✓。
   */
  useEffect(() => {
    if (props.root === undefined || props.root.trim() === "") return;
    /*
     * 页面不可见时停止轮询；回到前台立刻补拉一次。
     * 直接调用 reload 而不是 setState 驱动：返回内容没变时 reload 不会更新任何状态，
     * 因此空轮询不会让 PlanReview 重渲染，更不会刷新弹窗里的复选框列表。
     */
    const timer = setInterval(() => {
      if (document.hidden) return;
      void reload();
    }, PLAN_POLL_MS);
    const onVisible = (): void => {
      if (!document.hidden) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [props.root, reload]);

  /**
   * 短暂回执的滴答：让「到点自己消失」真的重渲染一次 ✓。
   * 只在窗口期内跑（没有回执就不开定时器 ✓）。
   */
  useEffect(() => {
    const alive = note !== null && Date.now() - note.at < TRANSIENT_MS;
    if (!alive && freshlyApplied.size === 0) return;
    const timer = setInterval(() => setReceiptTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [note, receiptTick]);

  const pending = openPlans(plans, dismissed);
  const pendingIds = pending.map((plan) => plan.id).join(",");
  const dialogOpen = dialog && pending.length > 0 && typeof document !== "undefined";

  /**
   * 有待审提案 ⇒ 自动把弹窗摊开（用户要求：及时看见 ✓）。
   *
   * 现在**不做"弹过就不再弹"的抑制**了：既然只有两个出口（添加 / 取消），
   * "待审"就等于"还没决定" ⇒ 该弹就弹 ✓（刷新页面后接着弹也是对的 ✓；
   * 取消了的那份已经进了 `dismissed`，不会再出现 ✓）。
   */
  useEffect(() => {
    if (pending.length === 0) return;
    setDialog(true);
    report("plan-dialog-open", { count: pending.length });
  }, [pendingIds]);

  /*
   * 弹窗焦点生命周期：
   * - 打开时记住触发控件（可能在 Shadow DOM 里），把初始焦点放到第一条提案的复选框，
   *   而不是"丢弃提案"这类危险按钮；
   * - 关闭（点击、应用、Esc、背景）时只在焦点仍留在弹窗里时归还给触发控件，
   *   不抢走后续导航（例如应用后面板自己选中的新节点）。
   */
  useEffect(() => {
    if (!dialogOpen) return undefined;
    const doc = document;
    const dialogNode = dialogRef.current;
    if (dialogNode === null) return undefined;
    returnFocusRef.current = deepActiveElement(doc);
    if (!dialogNode.contains(deepActiveElement(doc))) {
      const firstCheckbox = dialogNode.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)');
      const target = firstCheckbox ?? focusableElements(dialogNode)[0] ?? dialogNode;
      target.focus({ preventScroll: true });
    }
    return () => { restorePreviousFocus(returnFocusRef.current, dialogNode); };
  }, [dialogOpen]);

  /**
   * **取消这提案 = 丢弃**（用户要求：不要"稍后再说" ✓）：
   * 弹窗立即消失、界面上立刻不再有它 ✓，并请宿主把计划文件删掉 ✓；
   * 宿主还删不掉（宿主半没更新）时先本地记住 ⇒ 下次拉列表时补删 ✓，
   * 用户这边**永远不再被它打扰** ✓。
   */
  const discard = useCallback((): void => {
    if (busy !== null) return;
    const targets = pending.map((plan) => plan.id);
    setDialog(false);
    if (targets.length === 0) return;
    reloadSeq.current += 1;
    for (const id of targets) dismissedPlans.set(id, props.root ?? "");
    setDismissed([...dismissedPlans.keys()]);
    const nextPlans = plansRef.current.filter((plan) => !targets.includes(plan.id));
    plansRef.current = nextPlans;
    setPlans(nextPlans);
    report("plan-discard", { count: targets.length });
    void (async () => {
      for (const id of targets) {
        if (await discardOnHost(id, props.root)) {
          /* 宿主真的删掉了 ⇒ 本地记录也可以忘掉 ✓ */
          dismissedPlans.delete(id);
          forgetDismissedPlan(id);
          setDismissed([...dismissedPlans.keys()]);
        }
      }
    })();
  }, [pending, props.root, discardOnHost, report, busy]);

  /**
   * Esc = 取消这提案（与按钮同一语义 ✓；Enter 故意不绑：建节点必须是一次**明确的点击** ✗）。
   * Tab / Shift+Tab 圈在弹窗内，背景页面不能隔着模态层获得焦点。
   */
  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === "Tab") {
        const dialogNode = dialogRef.current;
        if (dialogNode !== null && trapTabKey(event, dialogNode)) event.stopPropagation();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      discard();
    };
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("keydown", onKey, true); };
  }, [dialogOpen, discard]);

  const apply = async (plan: PlanSummary): Promise<void> => {
    if (busy !== null) return;
    const ids = selected[plan.id] ?? [];
    if (ids.length === 0) return;
    setBusy(plan.id);
    setError(null);
    try {
      const body = await post({ kind: "apply-plan", root: props.root, planId: plan.id, itemIds: ids });
      if (body.ok !== true) {
        setError(body.error?.message ?? copy.applyFailed);
        report("plan-apply-failed", { message: body.error?.message ?? "" });
        return;
      }
      const text = describeApply(body as ApplyOutcome);
      const created = (body.created as unknown[] | undefined)?.length ?? 0;
      setNote({ text, at: Date.now() });
      report("plan-applied", { created });
      /* **落地完成 ⇒ 弹窗立即消失** ✓（用户要求）；面板里只留一条**短暂回执**（含撤销 ✓） */
      setDialog(false);
      if (created > 0) freshlyApplied.set(plan.id, { at: Date.now(), createdCount: created, createdAt: plan.createdAt });
      props.onChanged?.();
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const undo = async (plan: { id: string }): Promise<void> => {
    if (busy !== null) return;
    setBusy(plan.id);
    setError(null);
    try {
      const body = await post({ kind: "undo-plan", root: props.root, planId: plan.id });
      if (body.ok !== true) {
        setError(body.error?.message ?? copy.undoFailed);
        report("plan-undo-failed", { message: body.error?.message ?? "" });
        return;
      }
      freshlyApplied.delete(plan.id);
      setReceiptTick((value) => value + 1);
      setNote({ text: copy.undoDone.replace("{n}", String(body.undone ?? 0)), at: Date.now() });
      report("plan-undone", { undone: Number(body.undone ?? 0) });
      props.onChanged?.();
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  if (props.root === undefined || props.root.trim() === "") return null;

  const toggle = (plan: PlanSummary, itemId: string): void => {
    const current = selectedRef.current[plan.id] ?? [];
    const next = current.includes(itemId) ? current.filter((id) => id !== itemId) : [...current, itemId];
    const selectedNow = { ...selectedRef.current, [plan.id]: next };
    selectedRef.current = selectedNow;
    setSelected(selectedNow);
    // 记一条：万一"点了没反应"，读 kn_status 就知道是点击没进来还是状态被别处覆盖了
    report("plan-toggle", { picked: next.length, total: plan.items.length });
  };

  /*
   * 短暂回执：到点自己消失 ✓（用户实测：落地完那张卡一直挂着 ✗）。
   * 用滴答重算一次"还在窗口期吗"，窗口过了就把 Map 里的记录也清掉（不留内存渣 ✓）。
   */
  const now = Date.now();
  const liveNote = note !== null && now - note.at < TRANSIENT_MS ? note : null;
  /* 回执只在**宿主仍报告"已落地且新建过"**时出现（列表刷新前后都不会留一张假卡 ✓） */
  const appliedNow = new Set(undoablePlans(plans).map((item) => item.id));
  const undoable = [...freshlyApplied.entries()]
    .filter(([id, entry]) => now - entry.at < TRANSIENT_MS && appliedNow.has(id))
    .map(([id, entry]) => ({ id, ...entry }));
  for (const [id, entry] of [...freshlyApplied]) {
    if (now - entry.at >= TRANSIENT_MS) freshlyApplied.delete(id);
  }

  /**
   * 面板里的小尾巴：只剩**落地后的短暂回执**（含撤销）与错误 ✓。
   *
   * **没有"还有 N 条提案待审"那种入口了**（用户要求：只有"添加节点"或"取消这提案"✓）——
   * 待审的提案一定会以弹窗出现，取消过的那份不会再回来 ✓。
   */
  const tail = undoable.length > 0 || liveNote !== null || error !== null
    ? <section className="kn-plan" data-kn-plan-review="1">
      {undoable.map((plan) => (
        <div className="kn-plan-card" key={`undo-${plan.id}`}>
          <div className="kn-plan-title">
            {copy.appliedTitle}
            <span className="kn-plan-meta">
              {formatPlanTime(plan.createdAt)}
              {/* 立刻收起（不想等那 10 秒 ✓） */}
              <button
                type="button"
                className="kn-plan-dismiss"
                aria-label={copy.receiptClose}
                title={copy.receiptClose}
                onClick={() => { freshlyApplied.delete(plan.id); setReceiptTick((value) => value + 1); }}
              >
                ×
              </button>
            </span>
          </div>
          <div className="kn-plan-summary">
            {copy.createdCount.replace("{n}", String(plan.createdCount))}
          </div>
          <div className="kn-plan-actions">
            <button type="button" className="kn-btn" disabled={busy !== null} onClick={() => { void undo(plan); }}>
              {copy.undo}
            </button>
          </div>
        </div>
      ))}
      {liveNote === null ? null : <div className="kn-plan-note">{liveNote.text}</div>}
      {error === null ? null : <div className="kn-plan-error">{error}</div>}
    </section>
    : null;

  const dialogNode = dialogOpen
    ? createPortal(
      /*
       * 点背景 / × / Esc 都等于「取消这提案」（丢弃 ✓）——弹窗只有这两个出口 ✓。
       * 背景点击同样要求按下与松开都在背景上：从提案摘要里开始拖选文字、松手滑到
       * 遮罩上时，不能把一次选择操作误判为丢弃提案。
       */
      <div
        className="kn-pdialog-backdrop"
        role="presentation"
        onPointerDown={(event) => { backdropPressed.current = event.target === event.currentTarget; }}
        onClick={(event) => {
          const fromBackdrop = backdropPressed.current && event.target === event.currentTarget;
          backdropPressed.current = false;
          if (fromBackdrop) discard();
        }}
      >
        <div
          className="kn-pdialog"
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={copy.pendingTitle}
          onClick={(event) => { event.stopPropagation(); }}
        >
          <div className="kn-pdialog-head">
            <span className="kn-pdialog-title">{copy.pendingTitle}</span>
            <button type="button" className="kn-pdialog-close" aria-label={copy.close} title={copy.close} disabled={busy !== null} onClick={discard}>
              <UiIcon name="close" size={17} />
            </button>
          </div>
          <div className="kn-pdialog-body">
            {pending.map((plan) => {
              const picked = selected[plan.id] ?? [];
              const label = selectionLabel(picked.length, plan.items.length);
              return (
                <div className="kn-pdialog-card" key={plan.id}>
                  <div className="kn-pdialog-cardhead">
                    <span className="kn-pdialog-cardtitle">{copy.itemCount.replace("{count}", String(plan.items.length))}</span>
                    <span className="kn-pdialog-meta">{formatPlanTime(plan.createdAt)}</span>
                  </div>
                  {plan.summary === "" ? null : <div className="kn-pdialog-summary">{plan.summary}</div>}
                  <div className="kn-pdialog-items">
                    {plan.items.map((item) => (
                      <label className="kn-pdialog-item" key={item.id}>
                        <input type="checkbox" disabled={busy !== null} checked={picked.includes(item.id)} onChange={() => { toggle(plan, item.id); }} />
                        <span className="kn-pdialog-item-title" title={item.title}>{item.title}</span>
                        <span className={`kn-pdialog-tag${item.reuse ? " is-reuse" : ""}`}>
                          {item.reuse ? copy.tagReuse : copy.tagCreate}
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="kn-pdialog-actions">
                    <span className="kn-pdialog-hint">{copy.hint}</span>
                    {/* 只有两个出口：取消这提案（= 丢弃） / 创建选中的 N 条 ✓ */}
                    <button type="button" className="kn-pdialog-btn" disabled={busy !== null} onClick={discard}>{copy.discard}</button>
                    <button
                      type="button"
                      className="kn-pdialog-btn is-primary"
                      disabled={busy !== null || picked.length === 0}
                      onClick={() => { void apply(plan); }}
                    >
                      {label === "" ? copy.nothingSelected : label}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {error === null ? null : <div className="kn-pdialog-error">{error}</div>}
        </div>
      </div>,
      document.body,
    )
    : null;

  return <>{tail}{dialogNode}</>;
}
