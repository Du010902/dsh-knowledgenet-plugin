/**
 * 图谱编辑与提案操作。添加前置时优先使用界面选定的节点 ID，同名候选交给用户选择。
 * v3 关系由 store.ts 管理，旧版文件夹库走上游 v2 接口。
 */
import { removeEdge } from "../vendor/upstream/data/v2/relations.ts";
import { invalidateLibrary, loadLibrary, type LibraryContext } from "./library.ts";
import { addPrerequisite, type AddPrerequisiteInput, type AddPrerequisiteResult } from "./mutate.ts";
import { removeEdge as removeV3Edge, removeNode as removeV3Node, readLibrary } from "./v3/store.ts";
import { readQuestionIndex } from "./node-question-file.ts";
import { readConversationIndex } from "./node-conversation-file.ts";
import { readUnderstanding } from "./understanding-file.ts";
import { removeNodeFolder, type NodeDeleteMode } from "./remove-node-meta.ts";
import { search } from "./graph.ts";
import { readPlan, savePlan, selectPlanItems, type Plan } from "./plans.ts";

/** 右键节点 → 加前置的输入 */
export interface AddPrerequisiteUiInput {
  /** 被右键的那个节点（A → B 里的 A） */
  fromId: string;
  toId?: string;
  /** 用户输入的标题 */
  title: string;
  /** true = 明确新建（跳过"相近候选先确认"） */
  create?: boolean;
  description?: string;
  /** 触发这次添加的原文片段（从对话里划词得到），写进 evidence 便于回溯 */
  snippet?: string;
  /** 当时用户的问题（来源记录，可选） */
  question?: string;
}

export interface UiEditResult {
  ok: boolean;
  error?: { code: string; message: string };
  /** 加前置时回传上游结果（含 candidates / created / edge） */
  added?: AddPrerequisiteResult;
  /** 删依赖时是否真的删掉了一条 */
  removed?: boolean;
}

/**
 * 右键节点 → 在这个节点下加一条前置（A → B，B 是 A 的前置）。
 *
 * @param context - 已装载的库上下文。
 * @param root - 库根（写盘成功后用来失效缓存）。
 * @param input - 归属节点与标题。
 * @returns 上游结果或可读错误。
 */
export async function addPrerequisiteFromUi(
  context: LibraryContext,
  root: string,
  input: AddPrerequisiteUiInput,
  captureHash = false,
): Promise<UiEditResult> {
  const fromId = typeof input.fromId === "string" ? input.fromId.trim() : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (fromId === "") return { ok: false, error: { code: "bad_body", message: "缺少 fromId" } };
  if (title === "") return { ok: false, error: { code: "bad_body", message: "标题不能为空" } };
  if (context.snapshot.nodes.every((node) => node.id !== fromId)) {
    return { ok: false, error: { code: "node_not_found", message: `找不到节点：${fromId}` } };
  }

  const args: AddPrerequisiteInput = { fromId, title };
  if (input.toId !== undefined) args.toId = input.toId.trim();
  if (input.create === true) args.create = true;
  if (typeof input.description === "string" && input.description.trim() !== "") {
    args.description = input.description.trim();
  }
  args.evidence = {
    snippet: typeof input.snippet === "string" && input.snippet.trim() !== ""
      ? input.snippet.trim().slice(0, 600)
      : "（由界面添加）",
    question: typeof input.question === "string" && input.question.trim() !== "" ? input.question.trim().slice(0, 300) : null,
  };

  const result = await addPrerequisite(context, args, { captureHash });
  if (result.ok) invalidateLibrary(root);
  return { ok: result.ok, error: result.error, added: result };
}

/**
 * 右键连线 → 删除这条依赖。
 *
 * v3 的边集中在 graph.json，旧版文件夹库按源节点访问 relations.json。
 *
 * @param context - 已装载的库上下文。
 * @param root - 库根。
 * @param input - 源节点 id 与关系 id。
 * @returns 是否删掉了一条。
 */
export async function removePrerequisiteFromUi(
  context: LibraryContext,
  root: string,
  input: { fromId: string; edgeId: string },
): Promise<UiEditResult> {
  const fromId = typeof input.fromId === "string" ? input.fromId.trim() : "";
  const edgeId = typeof input.edgeId === "string" ? input.edgeId.trim() : "";
  if (fromId === "" || edgeId === "") {
    return { ok: false, error: { code: "bad_body", message: "缺少 fromId 或 edgeId" } };
  }
  const from = context.snapshot.nodes.find((node) => node.id === fromId);
  if (from === undefined) {
    return { ok: false, error: { code: "node_not_found", message: `找不到节点：${fromId}` } };
  }

  /* v3：关系都在库根的 `graph.json` 里 ✓（单一 sidecar），删除只动那一个文件 ✓ */
  if (context.library.storage === "v3") {
    const removedV3 = await removeV3Edge(context.library.root, edgeId);
    if (!removedV3.ok) {
      return { ok: false, removed: false, error: { code: removedV3.code, message: removedV3.message } };
    }
    invalidateLibrary(root);
    return { ok: true, removed: true };
  }

  try {
    const removed = await removeEdge(context.library.vfs, from.relativePath, from.id, edgeId);
    if (removed) invalidateLibrary(root);
    return removed
      ? { ok: true, removed: true }
      : { ok: false, removed: false, error: { code: "edge_not_found", message: "这条依赖已经不存在了" } };
  } catch (error) {
    // 守卫拒绝（外部改过文件）或磁盘错误：原话回给界面
    return {
      ok: false,
      error: { code: "write_failed", message: error instanceof Error ? error.message : String(error) },
    };
  }
}

/**
 * 给客户端的**目标节点搜索**：用户要把这段原文挂到哪个知识点下面。
 *
 * 复用工具侧同一套 `search`（精确命中 + 相近 + 关键词回退），所以"搜索"与模型看到的
 * 结果一致，不会出现"界面上搜不到、模型却知道"的分裂。
 *
 * @param context - 已装载的库上下文。
 * @param query - 关键词（空串返回空列表）。
 * @param limit - 上限。
 * @returns 精简后的候选（id/标题/状态/路径）。
 */
export function searchTargets(
  context: LibraryContext,
  query: string,
  limit = 8,
): Array<{ id: string; title: string; status: string; path: string }> {
  const text = typeof query === "string" ? query.trim() : "";
  if (text === "") return [];
  const { exact, similar } = search(context.snapshot, text, Math.max(1, Math.min(20, limit)));
  const out: Array<{ id: string; title: string; status: string; path: string }> = [];
  const seen = new Set<string>();
  for (const node of exact === null ? similar : [exact, ...similar]) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    out.push({ id: node.id, title: node.title, status: String(node.status ?? "todo"), path: String(node.path ?? "") });
  }
  return out;
}

/**
 * v3 直接删除节点的 Markdown 文件及其关系。旧版文件夹库可以选择备份或永久删除。
 *
 * @param context - 已装载的库上下文。
 * @param input - 节点 ID、旧版删除模式，以及撤销提案时用于核对的文件哈希。
 * @returns 成功/失败（失败带可读原因）。
 */
export async function removeNodeFromUi(
  context: LibraryContext,
  input: { nodeId: string; mode?: NodeDeleteMode; expectedHash?: string },
): Promise<
  Omit<UiEditResult, "removed"> & {
    removed?: { id: string; title: string; relativePath: string; mode: NodeDeleteMode; backup?: string };
  }
> {
  const nodeId = typeof input.nodeId === "string" ? input.nodeId : "";
  if (nodeId === "") {
    return { ok: false, error: { code: "node_id_required", message: "没有给出要删除的节点 id" } };
  }
  const node = context.snapshot.nodes.find((item) => item.id === nodeId);
  if (node === undefined) {
    return { ok: false, error: { code: "node_unknown", message: "找不到这个节点（可能已经被删除了）" } };
  }
  // 旧版文件夹库默认备份，v3 固定为 purge。
  const mode: NodeDeleteMode = input.mode === "purge" ? "purge" : "backup";

  if (context.library.storage === "v3") {
    const removed = await removeV3Node(context.library.root, { id: node.id, expectedHash: input.expectedHash });
    if (!removed.ok) return { ok: false, error: { code: removed.code, message: removed.message } };
    invalidateLibrary(context.library.root);
    return {
      ok: true,
      removed: { id: removed.id, title: removed.title, relativePath: node.relativePath, mode: "purge" },
    };
  }

  const outcome = await removeNodeFolder({
    root: context.library.root,
    relativePath: node.relativePath,
    mode,
  });
  if (outcome.ok !== true) return { ok: false, error: outcome.error };
  return {
    ok: true,
    removed: {
      id: node.id,
      title: node.title,
      relativePath: node.relativePath,
      mode,
      ...(outcome.backup === undefined ? {} : { backup: outcome.backup }),
    },
  };
}


/**
 * 落地一份提案（**只能由用户在面板里触发**，见客户端路由 `apply-plan`）。
 *
 * 逐条走与界面同样的写入口 `addPrerequisiteFromUi`；提案里标了 `existingNodeId` 的条目**复用**已有节点，
 * 其余才新建（`create: true`）。落地结果写回计划文件，供「撤销」使用。
 *
 * @param context - 已装载的库上下文。
 * @param root - 库根。
 * @param input - 计划 id +（可选）用户勾选的条目 id。
 * @returns 成功/失败；成功时带上更新后的计划。
 */
export async function applyPlanFromUi(
  context: LibraryContext,
  root: string,
  input: { planId: string; itemIds?: readonly string[] },
): Promise<UiEditResult & { plan?: Plan }> {
  const plan = await readPlan(root, input.planId);
  if (plan === null) {
    return { ok: false, error: { code: "plan_unknown", message: "找不到这份提案（可能已被清理或来自别的库）" } };
  }
  const selection = selectPlanItems(plan, input.itemIds);
  if (selection.ok !== true) {
    return { ok: false, error: { code: selection.code, message: selection.message } };
  }
  const created: NonNullable<Plan["applied"]>["created"] = [];
  const reused: NonNullable<Plan["applied"]>["reused"] = [];
  const failed: Array<{ itemId: string; message: string }> = [];
  let refresh = false;
  for (const item of selection.items) {
    // 前一项新建的节点可能也是下一项的前置，不能一直使用提案开始时的快照。
    if (refresh) {
      const library = await loadLibrary(root, { refresh: true });
      context = { library, snapshot: library.snapshot };
      refresh = false;
    }
    const result = await addPrerequisiteFromUi(context, root, {
      fromId: item.fromId,
      toId: item.existingNodeId,
      title: item.title,
      // 提案时已存在同名节点 → 复用；否则新建
      create: item.existingNodeId === undefined,
      description: item.description,
      snippet: item.snippet,
      question: plan.question,
    }, true);
    if (result.ok !== true) {
      failed.push({ itemId: item.id, message: result.error?.message ?? "写入失败" });
      continue;
    }
    const entry = { itemId: item.id, nodeId: result.added?.node?.id, title: item.title, edgeId: result.added?.edge?.id };
    if (result.added?.created === true) {
      created.push({ ...entry, hash: result.added.createdHash });
      refresh = true;
    } else reused.push(entry);
  }
  plan.applied = { at: Date.now(), created, reused, failed };
  await savePlan(root, plan);
  return { ok: true, plan };
}

/**
 * v3 删除会连笔记一起移除，撤销前先整批检查是否有后续编辑、关系、疑问、理解标记或对话。
 *
 * 复用的节点不动（只解关系这件事这里不做：关系的移除有单独的入口，避免误删用户既有结构）。
 *
 * @param context - 已装载的库上下文。
 * @param root - 库根。
 * @param input - 计划 id。
 * @returns 成功/失败；成功时带上更新后的计划。
 */
export async function undoPlanFromUi(
  context: LibraryContext,
  root: string,
  input: { planId: string },
): Promise<UiEditResult & { plan?: Plan; undone?: number }> {
  const plan = await readPlan(root, input.planId);
  if (plan === null) {
    return { ok: false, error: { code: "plan_unknown", message: "找不到这份提案" } };
  }
  const applied = plan.applied;
  if (applied === undefined || applied === null) {
    return { ok: false, error: { code: "not_applied", message: "这份提案还没落地，没有可撤销的内容" } };
  }
  if (context.library.storage === "v3" && applied.created.length) {
    const [library, questions, conversations, understanding] = await Promise.all([
      readLibrary(root, { withNotes: true }), readQuestionIndex(root), readConversationIndex(root), readUnderstanding(root),
    ]);
    const planEdges = new Map([...applied.created, ...applied.reused].map(entry =>
      [entry.edgeId, { fromId: plan.items.find(i => i.id === entry.itemId)?.fromId, toId: entry.nodeId }]));
    for (const entry of applied.created) {
      const node = library?.nodes.find(n => n.id === entry.nodeId);
      const item = plan.items.find(i => i.id === entry.itemId);
      const changed = !node || !item || !entry.hash || node.hash !== entry.hash || node.note?.trim()
        || questions[node.id]?.questions.length || questions[node.id]?.groups.length
        || conversations[node.id]?.length || Object.hasOwn(understanding, node.id)
        || library?.edges.some(e => {
          if (e.fromId !== node.id && e.toId !== node.id) return false;
          const planned = planEdges.get(e.id);
          return !planned || planned.fromId !== e.fromId || planned.toId !== e.toId;
        });
      if (changed) {
        return { ok: false, error: { code: "undo_conflict", message: `「${entry.title}」已变化或无法核对原始版本，本次撤销已取消。` } };
      }
    }
  }
  let undone = 0;
  const failed: Array<{ itemId: string; message: string }> = [];
  for (const entry of applied.created) {
    if (entry.nodeId === undefined) continue;
    const result = await removeNodeFromUi(context, { nodeId: entry.nodeId, expectedHash: entry.hash });
    if (result.ok === true) undone += 1;
    else failed.push({ itemId: entry.itemId, message: result.error?.message ?? "移除失败" });
  }
  plan.applied = { at: applied.at, created: applied.created.filter(entry => failed.some(f => f.itemId === entry.itemId)), reused: applied.reused, failed: [...applied.failed, ...failed] };
  await savePlan(root, plan);
  if (failed.length) return { ok: false, error: { code: "undo_failed", message: failed[0]!.message }, plan, undone };
  return { ok: true, plan, undone };
}
