import { isAbsolute, relative, sep } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  questionGroupKey, readQuestionGroupSource, readQuestionSource,
  type NodeQuestion, type NodeQuestionList, type QuestionGroup, type QuestionGroupSource, type QuestionSource,
} from "../shared/node-questions.ts";
import { readQuestionIndex, writeQuestionIndex, type QuestionBuckets } from "./node-question-file.ts";
import { readNodeFast, withLibraryWrite } from "./v3/store.ts";

export async function questionFileSource(input: Record<string, unknown>, cwd: string): Promise<QuestionSource | undefined> {
  if (typeof input.absolutePath !== "string" || !isAbsolute(input.absolutePath)) return undefined;
  const [base, file] = await Promise.all([realpath(cwd), realpath(input.absolutePath)]);
  const path = relative(base, file);
  if (path === "" || path === ".." || path.startsWith(".." + sep) || isAbsolute(path) || !(await stat(file)).isFile()) {
    return undefined;
  }
  return readQuestionSource({ ...input, path: path.split(sep).join("/") });
}

/** 一级来源校验：客户端的 `file` 绝对路径先转成库内相对路径 ✓（与疑问来源同一套 ✓）。 */
export async function questionGroupFileSource(input: Record<string, unknown>, cwd: string): Promise<QuestionGroupSource | undefined> {
  if (typeof input.absolutePath !== "string" || !isAbsolute(input.absolutePath)) return undefined;
  const [base, file] = await Promise.all([realpath(cwd), realpath(input.absolutePath)]);
  const path = relative(base, file);
  if (path === "" || path === ".." || path.startsWith(".." + sep) || isAbsolute(path) || !(await stat(file)).isFile()) {
    return undefined;
  }
  return readQuestionGroupSource({ ...input, path: path.split(sep).join("/") });
}

export type QuestionChange =
  | { kind: "add"; item: NodeQuestion; group?: { title: string; source: QuestionGroupSource } }
  | { kind: "process"; id: string; processed: boolean }
  | { kind: "process-group"; id: string; processed: boolean }
  | { kind: "delete"; id: string }
  | { kind: "delete-group"; id: string };

/**
 * 一级标题为空时用节点标题补 ✓（旧数据迁移出来的笔记一级没有标题 ✓）。
 * @param root - 库根 ✓。
 * @param group - 一级 ✓。
 * @returns 补过标题的一级 ✓（不落盘；用户改了标题就优先用存储的 ✓）。
 */
async function withResolvedTitle(root: string, group: QuestionGroup): Promise<QuestionGroup> {
  if (group.title !== "") return group;
  if (group.source.kind === "note") {
    const read = await readNodeFast(root, group.source.nodeId).catch(() => undefined);
    const title = read?.ok ? read.node.title.trim().slice(0, 120) : "";
    return title === "" ? group : { ...group, title };
  }
  if (group.source.kind === "file") {
    const title = group.source.path.split("/").at(-1) ?? "";
    return title === "" ? group : { ...group, title };
  }
  /* 对话一级的标题由客户端给（用户提问摘录 ✓）；拿不到就留空 ⇒ 面板显示"未命名提问" ✓ */
  return group;
}

/** 把存储形状整理成对外形状（补标题 ✓） */
async function present(root: string, bucket: QuestionBuckets | undefined): Promise<NodeQuestionList> {
  const groups = await Promise.all((bucket?.groups ?? []).map((group) => withResolvedTitle(root, group)));
  return { groups, questions: bucket?.questions ?? [] };
}

export async function listQuestions(root: string, nodeId: string): Promise<NodeQuestionList> {
  if (!(await readNodeFast(root, nodeId)).ok) throw new Error("没有找到这个知识点");
  return present(root, (await readQuestionIndex(root))[nodeId]);
}

/** 同一来源只留一个一级 ✓：标题只在"还没有标题"时补 ✓（不覆盖用户改过的 ✓） */
function upsertGroup(bucket: QuestionBuckets, input: { title: string; source: QuestionGroupSource }): string {
  const key = questionGroupKey(input.source);
  const existing = bucket.groups.find((group) => group.key === key);
  if (existing !== undefined) {
    if (existing.title === "" && input.title !== "") existing.title = input.title;
    return existing.id;
  }
  const group: QuestionGroup = {
    id: `grp-${randomUUID()}`,
    key,
    title: input.title,
    processed: false,
    source: input.source,
  };
  bucket.groups.push(group);
  return group.id;
}

export async function changeQuestions(root: string, nodeId: string, change: QuestionChange): Promise<NodeQuestionList> {
  return withLibraryWrite(root, async () => {
    if (!(await readNodeFast(root, nodeId)).ok) throw new Error("没有找到这个知识点");
    const nodes = await readQuestionIndex(root);
    const bucket: QuestionBuckets = nodes[nodeId] ?? { groups: [], questions: [] };
    if (change.kind === "add") {
      if (bucket.questions.some((item) => item.id === change.item.id)) return present(root, bucket);
      const groupId = change.group === undefined ? undefined : upsertGroup(bucket, change.group);
      bucket.questions = [{ ...change.item, ...(groupId === undefined ? {} : { groupId }) }, ...bucket.questions];
    } else if (change.kind === "process") {
      const index = bucket.questions.findIndex((item) => item.id === change.id);
      if (index < 0 || bucket.questions[index]!.processed === change.processed) return present(root, bucket);
      bucket.questions = bucket.questions.map((item, at) => at === index ? { ...item, processed: change.processed } : item);
    } else if (change.kind === "process-group") {
      const index = bucket.groups.findIndex((group) => group.id === change.id);
      if (index < 0 || bucket.groups[index]!.processed === change.processed) return present(root, bucket);
      bucket.groups = bucket.groups.map((group, at) => at === index ? { ...group, processed: change.processed } : group);
    } else if (change.kind === "delete") {
      if (!bucket.questions.some((item) => item.id === change.id)) return present(root, bucket);
      bucket.questions = bucket.questions.filter((item) => item.id !== change.id);
    } else {
      const removed = bucket.groups.find((group) => group.id === change.id);
      if (removed === undefined) return present(root, bucket);
      /* 删一级 = 连同它下面的疑问一起删 ✓（用户确认过的语义 ✓） */
      bucket.groups = bucket.groups.filter((group) => group.id !== removed.id);
      bucket.questions = bucket.questions.filter((item) => item.groupId !== removed.id);
    }
    if (bucket.groups.length > 0 || bucket.questions.length > 0) nodes[nodeId] = bucket;
    else delete nodes[nodeId];
    await writeQuestionIndex(root, nodes);
    return present(root, nodes[nodeId]);
  });
}
