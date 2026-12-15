import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { liftListItem } from "@milkdown/kit/prose/schema-list";
import { TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";

function at(tr: Transaction, pos: number): Transaction {
  return tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView();
}

function sibling(item: ProseMirrorNode, paragraph: ProseMirrorNode, task = false): ProseMirrorNode {
  const attrs = { ...item.attrs };
  if (task || typeof attrs.checked === "boolean") attrs.checked = false;
  return item.type.create(attrs, paragraph);
}

/** Use the same schema-aware unwrap as Shift+Tab. This preserves descendants,
 * even when the item is next to a heading or contains another list. */
function liftItem(state: EditorState, item: ProseMirrorNode): Transaction | null {
  let result: Transaction | null = null;
  liftListItem(item.type)(state, tr => { result = tr; });
  return result;
}

/**
 * A plain Enter / Backspace at a heading or list boundary. Only direct paragraphs of a
 * list item qualify. A paragraph in a table, quote or code block inside that
 * item belongs to its own editor. Leave ranges and ordinary text edits alone.
 */
export function structureKeyTransaction(state: EditorState, key: "Enter" | "Backspace"): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const paragraph = $from.parent;
  if (key === "Backspace" && paragraph.type.name === "heading" && $from.parentOffset === 0) {
    // Enter at the start of a heading inserts a paragraph just above it.
    // Backspace should remove that blank line before changing the heading level.
    const parent = $from.node(-1);
    const index = $from.index(-1);
    const previous = index > 0 ? parent.child(index - 1) : null;
    if (previous?.type.name !== "paragraph" || previous.content.size || !parent.canReplace(index - 1, index)) return null;
    const pos = $from.before() - previous.nodeSize;
    return at(state.tr.delete(pos, $from.before()), pos + 1);
  }
  if ($from.depth < 3 || paragraph.type.name !== "paragraph") return null;
  const item = $from.node(-1);
  const list = $from.node(-2);
  if (item.type.name !== "list_item" || !["bullet_list", "ordered_list"].includes(list.type.name)) return null;

  const firstLine = $from.index(-1) === 0;
  const empty = paragraph.content.size === 0;
  const nested = $from.node(-3).type.name === "list_item";
  const start = $from.before(-1);
  const offset = $from.parentOffset;
  if (key === "Backspace") {
    if (offset !== 0 || !firstLine) return null;
    // Enter followed by Backspace is reversible in one keystroke. Joining
    // through a previous item's sublist would create a stray paragraph in it.
    const index = $from.index(-2);
    const previous = index > 0 ? list.child(index - 1) : null;
    if (previous?.childCount === 1 && previous.firstChild?.content.size === 0 && (!empty || item.childCount > 1)) {
      const pos = start - previous.nodeSize;
      return at(state.tr.delete(pos, start), pos + 2);
    }
    if (empty && item.childCount === 1 && previous?.firstChild) {
      let caret = start - previous.nodeSize + 2 + previous.firstChild.content.size;
      // Markdown "- ## Title" has a required empty paragraph before the heading.
      const title = previous.maybeChild(1);
      if (previous.firstChild.content.size === 0 && title?.type.name === "heading") caret += title.nodeSize;
      return at(state.tr.delete(start, $from.after(-1)), caret);
    }
    // For adjacent simple items the existing first Backspace removes the
    // marker and the next joins the text. Lifting here would split the list
    // and restart numbering for all later items.
    if (!nested && !empty && previous?.childCount === 1 && item.childCount === 1) return null;
    return liftItem(state, item);
  }

  const blank = paragraph.type.create();
  if (empty && item.childCount === 1) {
    if (!nested) return liftItem(state, item);
    // Leave one level at a time. Insert after the entire parent, so existing
    // siblings stay with their parent instead of moving under the new item.
    const parent = $from.node(-3);
    const depth = list.childCount === 1 ? -2 : -1;
    const tr = state.tr.delete($from.before(depth), $from.after(depth));
    const pos = tr.mapping.map($from.after(-3));
    tr.insert(pos, sibling(parent, blank, typeof item.attrs.checked === "boolean"));
    return at(tr, pos + 2);
  }

  if (empty && !firstLine) {
    // A heading in a list can be followed by a body paragraph. A second
    // Enter exits that paragraph without leaving an invisible <br /> behind.
    const tr = state.tr.delete($from.before(), $from.after());
    const pos = tr.mapping.map($from.after(-1));
    return at(tr.insert(pos, sibling(item, blank)), pos + 2);
  }

  // Let the standard split handle ordinary text inside a simple bullet. Checked
  // tasks need an unchecked sibling. Multi-block items must keep their children.
  if (item.childCount === 1 && typeof item.attrs.checked !== "boolean" && offset < paragraph.content.size) return null;
  if (offset === 0 && !empty && firstLine) {
    const next = sibling(item, blank);
    return at(state.tr.insert(start, next), selection.from + next.nodeSize);
  }
  const tail = paragraph.cut(offset);
  const tr = state.tr;
  if (tail.content.size) tr.delete($from.pos, $from.end());
  const pos = tr.mapping.map($from.after(-1));
  return at(tr.insert(pos, sibling(item, tail)), pos + 2);
}
