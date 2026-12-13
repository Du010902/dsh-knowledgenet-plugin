export type NoteQuestionSource = { kind: "note"; nodeId: string; excerpt: string; block: number };
export type ChatQuestionSource = { kind: "chat"; sessionId: string; messageKey: string; seq?: number; excerpt?: string; offset?: number };
export type FileQuestionSource = { kind: "file"; sessionId: string; path: string; line?: number };
export type QuestionSource = NoteQuestionSource | ChatQuestionSource | FileQuestionSource;
export type QuestionSourceInput = NoteQuestionSource | ChatQuestionSource
  | { kind: "file"; sessionId: string; absolutePath: string; line?: number };

/**
 * **一级疑问（来源上下文）**要跳回哪里 ✓（2026-11-30 用户要求的两级疑问 ✓）。
 *
 * 与 {@link QuestionSource} 的区别：一级只需要"回到那一组疑问的出处" ✓，
 * 不需要精确到某段文字 / 某个 block ✓：
 * - `chat`：该轮**用户提问**的那条消息（`messageKey` 是用户消息的 key ✓，不是回复的 ✓）；
 * - `note`：那一篇笔记（节点）✓；
 * - `file`：那份工作区文档 ✓。
 */
export type QuestionGroupSource =
  | { kind: "chat"; sessionId: string; messageKey: string; seq?: number }
  | { kind: "note"; nodeId: string }
  | { kind: "file"; sessionId: string; path: string; line?: number };
/** 客户端送来的 `file` 是绝对路径（由宿主校验并转成库内相对路径 ✓，与疑问来源同一套 ✓）。 */
export type QuestionGroupSourceInput =
  | { kind: "chat"; sessionId: string; messageKey: string; seq?: number }
  | { kind: "note"; nodeId: string }
  | { kind: "file"; sessionId: string; absolutePath: string; line?: number };

/** 一级标题上限（与疑问标题一致 ✓；够放下一整句提问 ✓） */
export const QUESTION_GROUP_TITLE_MAX = 120;

/**
 * 一级（来源上下文）✓。
 *
 * 同一个节点下，**同一个 key 只会有一个一级** ✓（`key` 由宿主按来源算，客户端不送 ✗）：
 * - `turn:<sessionId>:<用户消息 key>` —— 同一轮对话 ✓
 * - `note:<nodeId>` —— 同一篇笔记 ✓
 * - `file:<sessionId>:<库内相对路径>` —— 同一份文档 ✓
 */
export interface QuestionGroup {
  id: string;
  key: string;
  title: string;
  /** **一级自己的完成状态** ✓：对话轮 = 整段回复已理解；笔记 / 文档 = 这部分内容已理解 ✓。 */
  processed: boolean;
  source: QuestionGroupSource;
}

export interface NodeQuestion {
  id: string;
  title: string;
  processed: boolean;
  source?: QuestionSource;
  /** 所属一级（{@link QuestionGroup.id}）；缺省 = 未分组（旧数据 / 无法归组 ✓）。 */
  groupId?: string;
}

/** 一个节点下的两级列表 ✓（宿主与客户端之间传递的形状 ✓） */
export interface NodeQuestionList {
  groups: QuestionGroup[];
  questions: NodeQuestion[];
}

function isNonempty(text: unknown, max: number): text is string {
  return typeof text === "string" && text.trim() !== "" && text.length <= max && !text.includes("\0");
}

function isIndex(n: unknown, min: number): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= min;
}

export function readQuestionSource(input: unknown): QuestionSource | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = input as Record<string, unknown>;
  if (value.kind === "note" && isNonempty(value.nodeId, 300) && isNonempty(value.excerpt, 500) && isIndex(value.block, 0)) {
    return { kind: "note", nodeId: value.nodeId, excerpt: value.excerpt, block: value.block };
  }
  if (!isNonempty(value.sessionId, 300)) return undefined;
  if (value.kind === "chat" && isNonempty(value.messageKey, 500) && (value.seq === undefined || isIndex(value.seq, 0))
    && (value.excerpt === undefined || isNonempty(value.excerpt, 500))
    && (value.offset === undefined || (value.excerpt !== undefined && isIndex(value.offset, 0)))) {
    return {
      kind: "chat", sessionId: value.sessionId, messageKey: value.messageKey,
      ...(value.seq === undefined ? {} : { seq: value.seq }),
      ...(value.excerpt === undefined ? {} : { excerpt: value.excerpt }),
      ...(value.offset === undefined ? {} : { offset: value.offset }),
    };
  }
  if (value.kind === "file" && isNonempty(value.path, 4096) && !/[\\:]/.test(value.path)
    && value.path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
    && (value.line === undefined || isIndex(value.line, 1))) {
    return { kind: "file", sessionId: value.sessionId, path: value.path, ...(value.line === undefined ? {} : { line: value.line }) };
  }
  return undefined;
}

/** 校验一级来源 ✓（客户端输入的 `file` 绝对路径版本由宿主先转成 `path` 再进来 ✓）。 */
export function readQuestionGroupSource(input: unknown): QuestionGroupSource | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = input as Record<string, unknown>;
  if (value.kind === "chat") {
    if (!isNonempty(value.sessionId, 300)) return undefined;
    if (isNonempty(value.messageKey, 500) && (value.seq === undefined || isIndex(value.seq, 0))) {
      return { kind: "chat", sessionId: value.sessionId, messageKey: value.messageKey, ...(value.seq === undefined ? {} : { seq: value.seq }) };
    }
    return undefined;
  }
  if (value.kind === "note") {
    return isNonempty(value.nodeId, 300) ? { kind: "note", nodeId: value.nodeId } : undefined;
  }
  if (value.kind === "file") {
    if (!isNonempty(value.sessionId, 300)) return undefined;
    if (isNonempty(value.path, 4096) && !/[\\:]/.test(value.path)
      && value.path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
      && (value.line === undefined || isIndex(value.line, 1))) {
      return { kind: "file", sessionId: value.sessionId, path: value.path, ...(value.line === undefined ? {} : { line: value.line }) };
    }
    return undefined;
  }
  return undefined;
}

/**
 * 校验一条一级记录 ✓（存储层用：`node-questions.json` 里读出来的每一级都要过这里 ✓）。
 *
 * **标题允许为空** ✓：旧数据迁移出来的笔记一级没有标题 ✓，
 * 读取时用节点标题补 ✓（不落盘也无所谓 ✓）；用户也可以改标题 ✓。
 * @param input - 原始 JSON 值。
 * @returns 合法的一级；不合法 ⇒ `undefined` ✓（调用方按"文件损坏"处理 ✓）。
 */
export function readQuestionGroup(input: unknown): QuestionGroup | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = input as Record<string, unknown>;
  const source = readQuestionGroupSource(value.source);
  if (!source) return undefined;
  const title = typeof value.title === "string" ? value.title : undefined;
  if (!isNonempty(value.id, 120) || !isNonempty(value.key, 600) || title === undefined
    || title.length > QUESTION_GROUP_TITLE_MAX || /[\r\n\0]/.test(title)
    || typeof value.processed !== "boolean") return undefined;
  return { id: value.id, key: value.key, title, processed: value.processed, source };
}

/**
 * 一级的**去重键** ✓（同一来源只有一个一级 ✓）。
 * @param source - 已校验的来源 ✓。
 * @returns `turn:<session>:<messageKey>` / `note:<nodeId>` / `file:<session>:<path>` ✓。
 */
export function questionGroupKey(source: QuestionGroupSource): string {
  if (source.kind === "chat") return `turn:${source.sessionId}:${source.messageKey}`;
  if (source.kind === "note") return `note:${source.nodeId}`;
  return `file:${source.sessionId}:${source.path}`;
}

/**
 * 给"旧数据 / 没有一级信息"的疑问算一个可归的级 ✓（迁移用，纯函数便于单测 ✓）。
 *
 * 规则（用户 2026-11-30 确认："能归的归，旧对话条目放未分组" ✓）：
 * - 笔记来源 ⇒ `note:<nodeId>`（标题留空，读取时用节点标题补 ✓）；
 * - 文件来源 ⇒ `file:<session>:<path>`（标题用文件名 ✓）；
 * - 对话来源 ⇒ **不归** ✗（旧数据没存轮次 / 用户消息，事后猜会归错 ✓）。
 * @param question - 旧疑问 ✓。
 * @returns 能归的来源；对话来源 ⇒ `undefined` ✓。
 */
export function legacyQuestionGroupSource(question: NodeQuestion): Exclude<QuestionGroupSource, { kind: "chat" }> | undefined {
  const source = question.source;
  if (source?.kind === "note") return { kind: "note", nodeId: source.nodeId };
  if (source?.kind === "file") return { kind: "file", sessionId: source.sessionId, path: source.path };
  return undefined;
}
