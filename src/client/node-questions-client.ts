import { GRAPH_API_ROUTE } from "../shared/routes.ts";
import type {
  NodeQuestion, NodeQuestionList, NoteQuestionSource, QuestionGroupSourceInput, QuestionSourceInput,
} from "../shared/node-questions.ts";
import type { DocumentTarget, FetchLike } from "./node-document-client.ts";

export const QUESTION_ZH = {
  questions: "学习疑问",
  questionHelp: "记下需要理解的知识点，弄懂后勾选。",
  questionEmpty: "还没有记录的知识点。",
  questionNew: "记一条",
  questionCapture: "记为疑问",
  questionTitle: "知识点名称",
  questionProcessed: "已处理 · {title}",
  questionActions: "知识点操作 · {title}",
  questionLocate: "定位来源",
  questionPromote: "创建为前置节点",
  questionDelete: "删除",
  questionNoSource: "未关联来源",
  questionNote: "节点笔记",
  questionChat: "聊天消息",
  questionFile: "工作区文档",
  questionOwner: "归属节点",
  questionChooseNode: "选择一个节点",
  questionSearchNodes: "搜索节点",
  questionAdd: "添加",
  questionCancel: "取消",
  questionLoading: "正在读取…",
  questionRetry: "重试",
  questionPendingOnly: "只看待处理",
  questionSaveOnly: "仅保存疑问，不关联文件",
  questionMissingNote: "已打开笔记，原段落已修改或无法唯一定位。",
  questionMissingChat: "已打开对话，未找到原消息。",
  questionMissingChatExcerpt: "已定位到原消息，无法唯一匹配其中的原文。",
  questionUnavailable: "无法打开来源，请确认它仍可访问。",
  questionRecorded: "已记录学习疑问",
  /* ── 两级疑问（2026-11-30）：一级 = 疑问的来源上下文 ✓ ── */
  questionGroupTurn: "这一轮的提问",
  questionGroupNote: "笔记来源",
  questionGroupFile: "文档来源",
  questionGroupProgress: "{done}/{total} 个疑问已处理",
  questionGroupCount: "{count} 个疑问",
  questionGroupProcessedTurn: "整段回复已理解 · {title}",
  questionGroupProcessedNote: "这篇笔记已理解 · {title}",
  questionGroupProcessedFile: "这份文档已理解 · {title}",
  questionReviewTurn: "下级疑问都处理完了 —— 回去把整段回复再理解一遍",
  questionReviewNote: "下级疑问都处理完了 —— 回去把这篇笔记再理解一遍",
  questionReviewFile: "下级疑问都处理完了 —— 回去把这份文档再理解一遍",
  questionUngrouped: "未分组疑问",
  questionGroupEmpty: "这一级还没有疑问",
  questionGroupActions: "一级操作 · {title}",
  questionGroupLocate: "定位这一级的来源",
  questionGroupDelete: "删除这一级（连同 {count} 个疑问）",
  questionGroupDeleteTitle: "删除一级疑问？",
  questionGroupDeleteMessage: "「{title}」下的 {count} 个疑问会一起删除，并且无法恢复。",
  questionGroupCollapse: "收起「{title}」",
  questionGroupExpand: "展开「{title}」",
  questionTurnUntitled: "未命名提问",
  questionParentTitle: "一级标题",
  questionParentHint: "同一来源的疑问会归在一起，可修改分组标题。",
};

export const QUESTION_EN: Record<keyof typeof QUESTION_ZH, string> = {
  questions: "Learning questions",
  questionHelp: "List what you want to understand and check it off when you do.",
  questionEmpty: "No questions recorded yet.",
  questionNew: "Add one",
  questionCapture: "Record as a question",
  questionTitle: "Topic name",
  questionProcessed: "Processed · {title}",
  questionActions: "Question actions · {title}",
  questionLocate: "Go to source",
  questionPromote: "Create as prerequisite",
  questionDelete: "Delete",
  questionNoSource: "No source linked",
  questionNote: "Node note",
  questionChat: "Chat message",
  questionFile: "Workspace document",
  questionOwner: "Learning node",
  questionChooseNode: "Choose a node",
  questionSearchNodes: "Search nodes",
  questionAdd: "Add",
  questionCancel: "Cancel",
  questionLoading: "Loading…",
  questionRetry: "Retry",
  questionPendingOnly: "Pending only",
  questionSaveOnly: "Save question without a file link",
  questionMissingNote: "The note is open. The original passage changed or could not be matched uniquely.",
  questionMissingChat: "The chat is open. The original message could not be found.",
  questionMissingChatExcerpt: "The original message is open. The passage could not be matched uniquely.",
  questionUnavailable: "The source could not be opened. Check that it is still accessible.",
  questionRecorded: "Learning question recorded",
  questionGroupTurn: "This turn's question",
  questionGroupNote: "Note source",
  questionGroupFile: "Document source",
  questionGroupProgress: "{done}/{total} questions handled",
  questionGroupCount: "{count} questions",
  questionGroupProcessedTurn: "Whole reply understood · {title}",
  questionGroupProcessedNote: "This note understood · {title}",
  questionGroupProcessedFile: "This document understood · {title}",
  questionReviewTurn: "All sub-questions are resolved — go over the whole reply once more",
  questionReviewNote: "All sub-questions are resolved — go over this note once more",
  questionReviewFile: "All sub-questions are resolved — go over this document once more",
  questionUngrouped: "Ungrouped questions",
  questionGroupEmpty: "No questions in this group yet",
  questionGroupActions: "Group actions · {title}",
  questionGroupLocate: "Go to group source",
  questionGroupDelete: "Delete group (and its {count} questions)",
  questionGroupDeleteTitle: "Delete this question group?",
  questionGroupDeleteMessage: "The {count} questions under “{title}” will be deleted too. This cannot be undone.",
  questionGroupCollapse: "Collapse “{title}”",
  questionGroupExpand: "Expand “{title}”",
  questionTurnUntitled: "Untitled question",
  questionParentTitle: "Group title",
  questionParentHint: "Questions from the same source are grouped together. You can edit the group title.",
};

export interface QuestionContext {
  root: string;
  libraryId?: string;
  nodes: { id: string; title: string; relativePath?: string }[];
  ownerNodeId?: string;
}

type Request = { kind: "list-node-questions"; nodeId?: string; questionId?: string }
  | {
    kind: "add-node-question"; nodeId: string; questionId: string; title: string;
    source?: QuestionSourceInput;
    /** 一级（来源上下文）✓：标题自动生成、可改；来源决定去重键 ✓ */
    group?: { title: string; source: QuestionGroupSourceInput };
  }
  | { kind: "set-node-question-processed"; nodeId: string; questionId: string; processed: boolean }
  | { kind: "delete-node-question"; nodeId: string; questionId: string }
  | { kind: "set-node-question-group-processed"; nodeId: string; groupId: string; processed: boolean }
  | { kind: "delete-node-question-group"; nodeId: string; groupId: string };

/**
 * 发一条疑问请求 ✓。
 *
 * 返回形状（2026-11-30 两级疑问 ✓）：
 * - 节点级请求（带 `nodeId`）⇒ `{ groups, questions }` ✓；
 * - 上下文查询（`list-node-questions` 不带 `nodeId`）⇒ 原样的 `QuestionContext` ✓。
 */
export async function postQuestion<T extends NodeQuestionList | QuestionContext>(
  target: DocumentTarget | undefined, request: Request, fetcher: FetchLike = fetch, signal?: AbortSignal,
): Promise<T> {
  const response = await fetcher(GRAPH_API_ROUTE, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...target, ...request }), ...(signal ? { signal } : {}),
  });
  const body = await response.json() as {
    ok?: boolean; questions?: unknown; groups?: unknown; error?: { message?: string; code?: string };
  };
  if (("ok" in response && response.ok === false) || body.ok !== true) {
    throw new Error(body.error?.message ?? "Unable to load learning questions", { cause: body.error?.code });
  }
  if (request.nodeId === undefined) return body as T;
  return {
    questions: Array.isArray(body.questions) ? body.questions : [],
    groups: Array.isArray(body.groups) ? body.groups : [],
  } as T;
}

const changes = new EventTarget();

function rootKey(root: string): string {
  const path = root.replaceAll("\\", "/").replace(/\/+$/, "");
  return /^[a-z]:\/|^\/\//i.test(path) ? path.toLowerCase() : path;
}

export function notifyQuestionsChanged(root: string, nodeId: string): void {
  changes.dispatchEvent(new CustomEvent(rootKey(root), { detail: nodeId }));
}

export function watchQuestions(root: string, nodeId: string, refresh: () => void): () => void {
  const key = rootKey(root);
  const onChange = (event: Event): void => { if ((event as CustomEvent).detail === nodeId) refresh(); };
  changes.addEventListener(key, onChange);
  return () => changes.removeEventListener(key, onChange);
}

export function questionSourceLabel(source: Pick<QuestionSourceInput, "kind"> | undefined): keyof typeof QUESTION_ZH {
  return source?.kind === "note" ? "questionNote" : source?.kind === "chat" ? "questionChat"
    : source?.kind === "file" ? "questionFile" : "questionNoSource";
}

/** 一级来源的类型标签 ✓（对话轮次 / 笔记 / 文档 ✓） */
export function questionGroupSourceLabel(source: Pick<QuestionGroupSourceInput, "kind">): keyof typeof QUESTION_ZH {
  return source.kind === "chat" ? "questionGroupTurn" : source.kind === "note" ? "questionGroupNote" : "questionGroupFile";
}

/** 一级"整段已理解"的勾选说明 ✓（按来源类型换措辞 ✓） */
export function questionGroupProcessedLabel(source: Pick<QuestionGroupSourceInput, "kind">): keyof typeof QUESTION_ZH {
  return source.kind === "chat" ? "questionGroupProcessedTurn"
    : source.kind === "note" ? "questionGroupProcessedNote" : "questionGroupProcessedFile";
}

/** 下级疑问全处理完后的提示 ✓（按来源类型换措辞 ✓） */
export function questionReviewLabel(source: Pick<QuestionGroupSourceInput, "kind">): keyof typeof QUESTION_ZH {
  return source.kind === "chat" ? "questionReviewTurn"
    : source.kind === "note" ? "questionReviewNote" : "questionReviewFile";
}

export function normalizedQuestionText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function findQuestionBlock(blocks: string[], source: Pick<NoteQuestionSource, "block" | "excerpt">): number {
  const matches = blocks.flatMap((text, index) => normalizedQuestionText(text).includes(source.excerpt) ? [index] : []);
  if (matches.includes(source.block)) return source.block;
  return matches.length === 1 ? matches[0]! : -1;
}
