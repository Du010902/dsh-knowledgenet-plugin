import type { EditorView } from "@codemirror/view";
import type { QuestionSourceInput } from "../shared/node-questions.ts";
import { MAX_SNIPPET_CHARS } from "./chat-selection.ts";
import { resourceSessionId } from "./conversation-sidebar.ts";

type FileSource = Extract<QuestionSourceInput, { kind: "file" }>;
const owners = new WeakMap<HTMLElement, { source: FileSource; address?: string; owner?: FileSource }>();

// Share the editor runtime already initialized by the plugin entry point.
// Plain document actions should not bring CodeMirror into the sidebar module.
let editorFor: typeof EditorView.findFromDOM | undefined;
export function attachPreviewEditor(find: typeof EditorView.findFromDOM): void {
  editorFor = find;
}

/** The document action slot owns the path and session. Keep them out of the DOM
 * and never infer an absolute path from the tab caption or selected text. */
export function registerPreviewAction(button: HTMLElement, source: FileSource) {
  owners.set(button, { source });
  return () => { owners.delete(button); };
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? "";
}

const PREVIEW = "[data-textpreview-url]";

/** DSH can display a file from another session in this sidebar. Its resource
 * address takes precedence over the slot's session. React can reuse the same
 * action button for the next tab, even when both paths happen to be identical. */
export function previewOwner(button: HTMLElement): FileSource | undefined {
  const entry = owners.get(button);
  if (!entry) return;
  const address = button.closest(PREVIEW)?.getAttribute("data-textpreview-url") ?? "";
  if (entry.address !== address) {
    const sessionId = address.startsWith("dsh-resource://file/session/")
      ? resourceSessionId(address) : entry.source.sessionId;
    entry.address = address;
    entry.owner = sessionId ? { ...entry.source, sessionId } : undefined;
  }
  return entry.owner;
}

const BODY = "[data-textpreview-body]";
const TEXT = "[data-textpreview-plain], [data-textpreview-line], [data-code-preview], [data-document-markdown], [data-pdf-text]";
const CONTROL = [
  "button", "input", "textarea", "select", "[role=button]", "[role=toolbar]", "[role=menu]",
  "[role=alert]", "[role=status]", "[data-document-loading]",
  "[data-textpreview-path]", "[data-textpreview-tool]", "[data-textpreview-failed]", "[data-textpreview-more]",
  "[data-excel-unsupported-notice]", ".cm-panels", ".cm-gutters", ".cm-tooltip", ".kn-pick-dialog",
].join(", ");

function inBody(el: Element, preview: Element) {
  if (el.closest(PREVIEW) !== preview || el.closest(CONTROL) || (el as HTMLElement).isContentEditable) return false;
  if (el.closest("[data-pdf-preview]") && !el.closest("[data-pdf-text]")) return false;
  if (el.closest("[data-code-preview]") && !el.closest(".cm-content, pre, code")) return false;
  return Boolean(el.closest(BODY) ?? el.closest(TEXT));
}

const elementOf = (node: Node) => node.nodeType === 1 ? node as Element : node.parentElement;

/** Use the file editor's public position API. Counting rendered .cm-line
 * elements would give a wrong number after scrolling in a virtualized file. */
function firstLine(start: Element, range: Range): number | undefined {
  const plain = Number(start.closest("[data-textpreview-line]")?.getAttribute("data-textpreview-line"));
  if (Number.isSafeInteger(plain) && plain > 0) return plain;
  if (!start.closest("[data-code-preview]")) return;
  const cm = start.closest<HTMLElement>(".cm-editor");
  if (cm) {
    try {
      const view = editorFor?.(cm);
      if (view) return view.state.doc.lineAt(view.posAtDOM(range.startContainer, range.startOffset)).number;
    } catch { /* The renderer may have unmounted during the gesture. */ }
    return;
  }
  const codeLine = start.closest("pre .line");
  const pre = codeLine?.closest("pre");
  if (pre && codeLine) return Array.from(pre.querySelectorAll(".line")).indexOf(codeLine) + 1;
}

export function fileQuestionSelection(button: HTMLElement, selection: Selection | null): { text: string; line?: number } {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return { text: "" };
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const end = elementOf(range.endContainer);
  const preview = button.closest(PREVIEW);
  if (!preview || !start || !end || !inBody(start, preview) || !inBody(end, preview)
    || start.closest(BODY) !== end.closest(BODY)) return { text: "" };
  const state = preview.getAttribute("data-textpreview-state");
  if (state && state !== "text") return { text: "" };
  // A minus sign, a decimal point or *ptr in source text is not a list marker.
  const text = selection.toString().replace(/\s+/gu, " ").trim().slice(0, MAX_SNIPPET_CHARS);
  const line = firstLine(start, range);
  return line === undefined ? { text } : { text, line };
}

export interface PreviewSelection {
  owner: FileSource;
  source: FileSource;
  button: HTMLElement;
  preview: HTMLElement;
  body: HTMLElement;
  range: Range;
  text: string;
}

export function selectedFileText(selection: Selection): PreviewSelection | null {
  if (selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const preview = start?.closest<HTMLElement>(PREVIEW);
  const button = preview?.querySelector<HTMLElement>("[data-question-document-action]");
  const owner = button && previewOwner(button);
  if (!start || !preview || !button || !owner) return null;
  const { text, line } = fileQuestionSelection(button, selection);
  if (!text) return null;
  const body = start.closest<HTMLElement>(BODY) ?? preview;
  return { owner, source: line === undefined ? owner : { ...owner, line }, button, preview, body,
    range: range.cloneRange(), text };
}

export function previewStillOpen(file: PreviewSelection): boolean {
  return file.button.isConnected && previewOwner(file.button) === file.owner
    && file.preview.contains(file.body) && file.body.contains(file.range.commonAncestorContainer)
    && !file.preview.closest('[hidden], [inert], [aria-hidden="true"]');
}

/** Match the first visible line, not the union of the entire selection. */
export function previewAnchor(file: PreviewSelection) {
  if (!previewStillOpen(file)) return null;
  const frame = file.body.getBoundingClientRect();
  const scroller = elementOf(file.range.startContainer)?.closest(".cm-scroller, [data-code-block-content]");
  const clip = scroller?.getBoundingClientRect() ?? frame;
  const left = Math.max(0, frame.left, clip.left);
  const right = Math.min(innerWidth, frame.right, clip.right);
  const top = Math.max(0, frame.top, clip.top);
  const bottom = Math.min(innerHeight, frame.bottom, clip.bottom);
  if (left >= right || top >= bottom) return null;
  for (const rect of file.range.getClientRects()) {
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= top || rect.top >= bottom
      || rect.right <= left || rect.left >= right) continue;
    const x = (Math.max(left, rect.left) + Math.min(right, rect.right)) / 2;
    const y = rect.top - 44 >= top || rect.bottom + 44 > bottom ? rect.top - 44 : rect.bottom + 7;
    return { x, y: Math.min(innerHeight - 44, Math.max(8, y)) };
  }
  return null;
}
