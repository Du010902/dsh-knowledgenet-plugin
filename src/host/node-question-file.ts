import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  legacyQuestionGroupSource, questionGroupKey, readQuestionGroup, readQuestionSource,
  type NodeQuestion, type QuestionGroup,
} from "../shared/node-questions.ts";

/** 一个节点下的两级列表 ✓（`groups` = 一级，`questions` 用 `groupId` 指向一级 ✓） */
export interface QuestionBuckets {
  groups: QuestionGroup[];
  questions: NodeQuestion[];
}

export type QuestionIndex = Record<string, QuestionBuckets>;
const FILE = "node-questions.json";
/** 当前存储版本 ✓：v1 = 扁平疑问（数组）；v2 = `{groups, questions}` ✓（2026-11-30 两级疑问 ✓） */
const VERSION = 2;

/**
 * 给旧数据里"能归组"的疑问造一个**稳定**的一级 id ✓。
 *
 * 为什么不用 `randomUUID()`：v1 文件在**第一次写入**之前可能被读很多次 ✓，
 * 每次随机 id 会让同一级的勾选 / 改名对不上 ✓。用 key 的哈希 ⇒ 读多少次都一样 ✓。
 * @param key - 一级去重键 ✓。
 * @returns 满足宿主校验的 id（`[a-zA-Z0-9_-]` ✓）。
 */
function legacyGroupId(key: string): string {
  let hash = 5381;
  for (let index = 0; index < key.length; index += 1) hash = ((hash << 5) + hash + key.charCodeAt(index)) >>> 0;
  return `legacy-${hash.toString(36)}-${key.length.toString(36)}`;
}

/** 旧文件里能直接算出来的标题：文件来源用文件名 ✓；笔记来源留空（读取时用节点标题补 ✓） */
function legacyGroupTitle(source: { kind: "note" } | { kind: "file"; path: string }): string {
  if (source.kind === "file") return source.path.split("/").at(-1) ?? "";
  return "";
}

/** 解析一条疑问 ✓（v1 / v2 共用 ✓） */
function readQuestion(entry: unknown, ids: Set<string>): NodeQuestion | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const value = entry as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id || ids.has(value.id)
    || typeof value.title !== "string" || !value.title.trim()) return undefined;
  const processed = value.processed;
  if (typeof processed !== "boolean") return undefined;
  const source = readQuestionSource(value.source);
  if (value.source !== undefined && source === undefined) return undefined;
  ids.add(value.id);
  const groupId = typeof value.groupId === "string" && value.groupId !== "" ? value.groupId : undefined;
  return {
    id: value.id, title: value.title, processed,
    ...(source ? { source } : {}),
    ...(groupId === undefined ? {} : { groupId }),
  };
}

/**
 * 读 `node-questions.json` ✓。
 *
 * **v1（扁平数组）在这里迁移成 v2** ✓（用户 2026-11-30 确认的规则 ✓）：
 * - 笔记 / 文件来源的旧疑问自动归到"来源级" ✓；
 * - 旧**对话**疑问没有轮次 / 用户消息信息 ⇒ 保持**未分组** ✓（不瞎猜 ✓）。
 * 不落盘；下一次写入时自然升成 v2 ✓。
 * @param root - 库根 ✓。
 * @returns 节点 id → `{groups, questions}` ✓。
 */
export async function readQuestionIndex(root: string): Promise<QuestionIndex> {
  const nodes: QuestionIndex = Object.create(null);
  let text: string;
  try { text = await readFile(join(root, FILE), "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return nodes;
    throw error;
  }
  const data = JSON.parse(text) as Record<string, unknown>;
  if (data === null || typeof data !== "object") throw new Error("Invalid node question index");
  if (data.version === 1) return migrateLegacyIndex(data, nodes);
  if (data.version !== VERSION) throw new Error("Invalid node question index version");
  if (!data.nodes || typeof data.nodes !== "object" || Array.isArray(data.nodes)) throw new Error("Invalid node question index");
  for (const [nodeId, raw] of Object.entries(data.nodes as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid node question bucket");
    const bucket = raw as Record<string, unknown>;
    const groups: QuestionGroup[] = [];
    const groupIds = new Set<string>();
    const groupKeys = new Set<string>();
    for (const entry of Array.isArray(bucket.groups) ? bucket.groups : []) {
      const group = readQuestionGroup(entry);
      if (!group || groupIds.has(group.id) || groupKeys.has(group.key)) throw new Error("Invalid node question group");
      groupIds.add(group.id);
      groupKeys.add(group.key);
      groups.push(group);
    }
    const ids = new Set<string>();
    const questions: NodeQuestion[] = [];
    for (const entry of Array.isArray(bucket.questions) ? bucket.questions : []) {
      const question = readQuestion(entry, ids);
      if (!question) throw new Error("Invalid node question");
      /* 一级被删了却还在引用它 ⇒ 当成文件损坏（写入路径不会留下这种数据 ✓） */
      if (question.groupId !== undefined && !groupIds.has(question.groupId)) throw new Error("Invalid node question group reference");
      questions.push(question);
    }
    nodes[nodeId] = { groups, questions };
  }
  return nodes;
}

/** v1 → v2 迁移 ✓（规则见 {@link readQuestionIndex} 的说明 ✓） */
function migrateLegacyIndex(data: Record<string, unknown>, nodes: QuestionIndex): QuestionIndex {
  if (!data.nodes || typeof data.nodes !== "object" || Array.isArray(data.nodes)) throw new Error("Invalid node question index");
  for (const [nodeId, raw] of Object.entries(data.nodes as Record<string, unknown>)) {
    if (!Array.isArray(raw)) throw new Error("Invalid node question list");
    const ids = new Set<string>();
    const questions: NodeQuestion[] = [];
    const groups: QuestionGroup[] = [];
    const byKey = new Map<string, QuestionGroup>();
    for (const entry of raw) {
      const question = readQuestion(entry, ids);
      if (!question) throw new Error("Invalid node question");
      const source = legacyQuestionGroupSource(question);
      if (source === undefined) { questions.push(question); continue; }
      const key = questionGroupKey(source);
      let group = byKey.get(key);
      if (group === undefined) {
        group = {
          id: legacyGroupId(key), key, title: legacyGroupTitle(source), processed: false, source,
        };
        byKey.set(key, group);
        groups.push(group);
      }
      questions.push({ ...question, groupId: group.id });
    }
    nodes[nodeId] = { groups, questions };
  }
  return nodes;
}

/** Caller holds the library write queue. */
export async function writeQuestionIndex(root: string, nodes: QuestionIndex): Promise<void> {
  const target = join(root, FILE);
  const temp = target + "." + randomUUID() + ".tmp";
  /* 空的节点不落盘（与旧版一致 ✓） */
  const kept = Object.fromEntries(Object.entries(nodes).filter(([, bucket]) => bucket.groups.length > 0 || bucket.questions.length > 0));
  await writeFile(temp, JSON.stringify({ version: VERSION, nodes: kept }, null, 2) + "\n", { flag: "wx" });
  try { await rename(temp, target); }
  catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/** Keep the temporary owner until the note file commits, and resolve note sources through the new ID. */
export async function copyQuestionIdentity(root: string, from: string, to: string): Promise<void> {
  const nodes = await readQuestionIndex(root);
  const owned = nodes[from];
  if (!owned) return;
  /* 一级里的笔记来源也要指到新 id ✓（否则"回到来源"会打开一个已经不存在的节点 ✗） */
  const groups = owned.groups.map((group) => group.source.kind === "note" && group.source.nodeId === from
    ? { ...group, key: `note:${to}`, source: { ...group.source, nodeId: to } }
    : group);
  const target = nodes[to] ?? { groups: [], questions: [] };
  const groupIds = new Set(target.groups.map((group) => group.id));
  const mergedGroups = [...target.groups];
  for (const group of groups) {
    if (groupIds.has(group.id)) continue;
    groupIds.add(group.id);
    mergedGroups.push(group);
  }
  const questions = new Map(target.questions.map((question) => [question.id, question]));
  for (const question of owned.questions) {
    const source = question.source?.kind === "note" && question.source.nodeId === from
      ? { ...question.source, nodeId: to }
      : question.source;
    questions.set(question.id, { ...question, ...(source ? { source } : {}) });
  }
  nodes[to] = { groups: mergedGroups, questions: [...questions.values()] };
  delete nodes[from];
  await writeQuestionIndex(root, nodes);
}
