/**
 * 面板「提案审阅」用的**纯逻辑**（可单测）。
 *
 * 这一层决定了"用户看到什么、默认勾选什么"——正是可控性的落点：
 * - 未落地的提案要显眼地摆出来；
 * - **默认不会全选**：一份 30 条的提案默认只勾前 `APPLY_DEFAULT_LIMIT` 条，避免"点一下又建一堆"；
 * - 已落地且确实新建过节点的提案，才提供「撤销」。
 *
 * 文案（2026-11-30 八语言 ✓）：原来这里是写死的中文 `模板串` ✗ ⇒ 日文 / 德文界面里会冒出中文 ✓。
 * 现在统一走 {@link planText}：宿主当前语言 → 插件词典 → 中文字面兜底 ✓（单测没有 locale 服务 ⇒ 中文 ✓）。
 */
import { makeTranslator } from "./card-model.ts";

/** 词典取不到时的**中文字面兜底** ✓（键与 `src/client/index.ts` 的 DICT_ZH 同名 ✓） */
const LITERAL: Record<string, string> = {
  planCreateAll: "创建全部 {count} 条",
  planCreateSelected: "创建选中的 {count} 条",
  planCreatedPart: "新建 {count} 个",
  planReusedPart: "复用 {count} 个",
  planFailedPart: "失败 {count} 条",
  planNoChange: "没有变化",
};

/**
 * 提案面板取词 ✓：`makeTranslator` 的三层兜底（宿主 `t` 缺席 ⇒ 插件词典 ⇒ 中文字面 ✓）。
 * @param key - 词典键 ✓。
 * @param values - 占位符（`{count}` ✓）。
 * @returns 当前语言下的文案 ✓。
 */
function planText(key: string, values?: Record<string, string | number>): string {
  return makeTranslator(undefined, LITERAL)(key, values);
}

/** 路由返回的提案摘要（与 host `list-plans` 的形状一致） */
export interface PlanSummary {
  id: string;
  createdAt: number;
  summary: string;
  itemCount: number;
  applied: boolean;
  createdCount: number;
  items: Array<{ id: string; fromId: string; title: string; reuse: boolean }>;
}

/** 落地结果（与 host `apply-plan` 的形状一致） */
export interface ApplyOutcome {
  created?: Array<{ title?: string }>;
  reused?: Array<{ title?: string }>;
  failed?: Array<{ message?: string }>;
}

/** 默认勾选上限：再多也默认只勾这么多（用户仍可手动全选） */
export const APPLY_DEFAULT_LIMIT = 10;

/**
 * 待审阅的提案（未落地）。
 * @param plans - 提案列表。
 * @returns 未落地的那些。
 */
export function pendingPlans(plans: readonly PlanSummary[]): PlanSummary[] {
  return plans.filter((plan) => plan.applied !== true && plan.itemCount > 0);
}

/**
 * 可撤销的提案（已落地且确实新建过节点；纯复用的没有东西可撤）。
 * @param plans - 提案列表。
 * @returns 可撤销的那些。
 */
export function undoablePlans(plans: readonly PlanSummary[]): PlanSummary[] {
  return plans.filter((plan) => plan.applied === true && plan.createdCount > 0);
}

/**
 * 该拿出来给用户审阅的提案：**未落地、且没被用户关掉过**。
 *
 * 为什么要"关掉过"这一层（用户要求）：提案弹窗在取消/关掉之后必须**立即消失、不再自己弹回来** ✓；
 * 计划文件仍然留在库里（用户随时能从面板的小入口再打开），所以这里只是**在界面上**过滤掉 ✓。
 *
 * @param plans - 提案列表。
 * @param dismissed - 用户已经关掉过的提案 id。
 * @returns 仍需展示的提案。
 */
export function openPlans(plans: readonly PlanSummary[], dismissed: readonly string[]): PlanSummary[] {
  return pendingPlans(plans).filter((plan) => !dismissed.includes(plan.id));
}

/**
 * 一份提案的**默认勾选**：前 `APPLY_DEFAULT_LIMIT` 条。
 * @param plan - 提案。
 * @returns 默认勾选的条目 id。
 */
export function defaultSelection(plan: PlanSummary): string[] {
  return plan.items.slice(0, APPLY_DEFAULT_LIMIT).map((item) => item.id);
}

/**
 * 合并"用户已有勾选"与"新拉到的提案列表"。
 *
 * **刷新不能丢掉用户已做的选择**：面板只要数据一刷新就会重新拉提案，如果每次都重置成默认
 * 前 N 条，用户勾了第 11 条也会被下一拍抹掉，表现就是"点了选不上"（实测反馈）。
 * 规则：见过的提案沿用原勾选；第一次见到的才套默认。
 *
 * @param prev - 之前的选择（planId → 勾选条目 id）。
 * @param plans - 新拉到的提案列表。
 * @returns 合并后的选择。
 */
export function mergeSelection(
  prev: Readonly<Record<string, readonly string[]>>,
  plans: readonly PlanSummary[],
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const plan of plans) {
    const kept = prev[plan.id];
    next[plan.id] = Array.isArray(kept) ? [...kept] : defaultSelection(plan);
  }
  return next;
}

/**
 * 两次轮询拿到的提案是否完全一致。
 *
 * 2 秒轮询大多数时候没有变化；若每次都换一个新数组，弹窗里的复选框列表
 * 会无意义地重渲染。完全一致时保留原引用，让 React 跳过这棵子树。
 */
export function samePlanList(prev: readonly PlanSummary[], next: readonly PlanSummary[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  return prev.every((plan, index) => JSON.stringify(plan) === JSON.stringify(next[index]));
}

/** 勾选表与上次是否一致（键顺序也参与比较，保持合并结果的显示顺序稳定）。 */
export function sameSelection(
  prev: Readonly<Record<string, readonly string[]>>,
  next: Readonly<Record<string, readonly string[]>>,
): boolean {
  if (prev === next) return true;
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  return prevKeys.length === nextKeys.length
    && prevKeys.every((key, index) => key === nextKeys[index]
      && prev[key]?.length === next[key]?.length
      && (prev[key] ?? []).every((value, itemIndex) => value === next[key]?.[itemIndex]));
}

/**
 * 勾选情况的说明文字（给按钮用）。
 * @param selected - 已勾选数量。
 * @param total - 总条数。
 * @returns 例如 `创建选中的 3 条`；一条没勾时返回空串（调用方据此禁用按钮）。
 */
export function selectionLabel(selected: number, total: number): string {
  if (selected <= 0) return "";
  return selected >= total
    ? planText("planCreateAll", { count: total })
    : planText("planCreateSelected", { count: selected });
}

/**
 * 落地结果的描述。
 * @param outcome - 路由返回的落地结果。
 * @returns 例如 `新建 2 个 · 复用 1 个`；有失败则追加 `· 失败 1 条`。
 */
export function describeApply(outcome: ApplyOutcome): string {
  const created = outcome.created?.length ?? 0;
  const reused = outcome.reused?.length ?? 0;
  const failed = outcome.failed?.length ?? 0;
  const parts: string[] = [];
  if (created > 0) parts.push(planText("planCreatedPart", { count: created }));
  if (reused > 0) parts.push(planText("planReusedPart", { count: reused }));
  if (parts.length === 0 && failed === 0) parts.push(planText("planNoChange"));
  if (failed > 0) parts.push(planText("planFailedPart", { count: failed }));
  return parts.join(" · ");
}

/**
 * 提案的时间显示（本地时间，分钟精度）。
 * @param at - 毫秒时间戳。
 * @returns 例如 `2025-01-02 03:04`。
 */
export function formatPlanTime(at: number): string {
  try {
    const date = new Date(at);
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  } catch {
    return "";
  }
}
