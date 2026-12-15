import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { liftListItem, sinkListItem } from "@milkdown/kit/prose/schema-list";
import { TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { liftTarget } from "@milkdown/kit/prose/transform";

function at(tr: Transaction, pos: number): Transaction {
  return tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView();
}

function sibling(item: ProseMirrorNode, paragraph: ProseMirrorNode, task = false): ProseMirrorNode {
  const attrs = { ...item.attrs };
  if (task || typeof attrs.checked === "boolean") attrs.checked = false;
  return item.type.create(attrs, paragraph);
}

/** The list-order plugin rewrites markers outside history. When undo restores a
 * bullet after lifting it into a numbered list, that can leave an ordered marker
 * on the first bullet and convert the wrong list. Change the affected markers
 * as part of the lift, so undo and redo also restore the original list type. */
function alignOuterList(tr: Transaction, pos: number): void {
  const list = tr.doc.nodeAt(pos);
  if (!list || !["ordered_list", "bullet_list"].includes(list.type.name)) return;
  const ordered = list.type.name === "ordered_list";
  const listType = ordered ? "ordered" : "bullet";
  list.forEach((node, offset, index) => {
    if (node.type.name !== "list_item" || !("listType" in node.attrs)) return;
    const label = ordered ? `${(list.attrs.order ?? 1) + index}.` : "•";
    if (node.attrs.listType === listType && node.attrs.label === label) return;
    tr.setNodeMarkup(pos + offset + 1, undefined, { ...node.attrs, listType, label });
  });
}

/** An empty row has no text whose order needs to be preserved. Put it after
 * the whole parent, so following siblings don't become its children. */
function outdentEmpty(state: EditorState, row: ProseMirrorNode): Transaction {
  const { $from } = state.selection;
  const depth = $from.node(-2).childCount === 1 ? -2 : -1;
  const tr = state.tr.delete($from.before(depth), $from.after(depth));
  const pos = tr.mapping.map($from.after(-3));
  tr.insert(pos, row);
  alignOuterList(tr, $from.before(-4));
  return at(tr, pos + 2);
}

/** Use the same schema-aware unwrap as Shift+Tab. This preserves descendants,
 * even when the item is next to a heading or contains another list. */
function moveItem(state: EditorState, item: ProseMirrorNode, outdent: boolean): Transaction | null {
  let result: Transaction | null = null;
  const command = outdent ? liftListItem : sinkListItem;
  command(item.type)(state, tr => {
    // Markdown "- ## Title" needs a leading empty paragraph in the item.
    // Once lifted out of the list, the wrapper would leave a stray blank line.
    const { $from, $to } = state.selection;
    const range = $from.blockRange($to, node => node.firstChild?.type === item.type);
    if (outdent && range && $from.node(range.depth - 1).type === item.type) {
      alignOuterList(tr, $from.before(range.depth - 2));
    }
    if (outdent && range && range.endIndex === range.startIndex + 1 && $from.node(range.depth - 1).type !== item.type) {
      const source = range.parent.child(range.startIndex);
      const blank = source.firstChild;
      const next = source.maybeChild(1);
      if (blank?.type.name === "paragraph" && !blank.content.size &&
          (next?.type.name === "heading" || next?.type.name === "blockquote")) {
        const pos = tr.mapping.map(range.start + 1);
        if (tr.doc.nodeAt(pos) === blank && tr.doc.nodeAt(pos + blank.nodeSize) === next) tr.delete(pos, pos + blank.nodeSize);
      }
    }
    result = tr;
  });
  return result;
}

/** Tab acts on the nearest structure. An unchanged transaction claims a
 * boundary key so the generic indentation plugin won't insert four spaces. */
export function structureTabTransaction(state: EditorState, outdent: boolean): Transaction | null {
  if (!(state.selection instanceof TextSelection)) return null;
  const { $from, $to } = state.selection;
  if (![$from, $to].every(p => p.parent.type.name === "paragraph" || p.parent.type.name === "heading")) return null;
  const range = $from.blockRange($to);
  if (!range) return null;
  const owner = range.parent;
  const kind = owner.type.name;
  if (kind === "list_item" || kind === "bullet_list" || kind === "ordered_list") {
    const item = kind === "list_item" ? owner : owner.child(range.startIndex);
    if (outdent && kind === "list_item" && item.childCount === 1 && !$from.parent.content.size &&
        $from.node(-3).type.name === "list_item") return outdentEmpty(state, item);
    return moveItem(state, item, outdent) ?? state.tr;
  }
  if (kind === "blockquote") {
    if (!outdent) return state.tr.wrap(range, [{ type: owner.type }]).scrollIntoView();
    const target = liftTarget(range);
    return target === range.depth - 1 ? state.tr.lift(range, target).scrollIntoView() : state.tr;
  }
  if ($from.sameParent($to) && $from.parent.type.name === "heading") {
    const { attrs } = $from.parent;
    const level = Number(attrs.level) + (outdent ? -1 : 1);
    if (level < 1 || level > 6) return state.tr;
    return state.tr.setNodeMarkup($from.before(), undefined, { ...attrs, level }).scrollIntoView();
  }
  // Crepe inserts four spaces at the cursor for Tab in plain text, but has
  // no inverse. Remove only indentation, never a single word separator.
  if (kind === "doc" && state.selection.empty && outdent) {
    const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 4), $from.parentOffset, "", "\uFFFC");
    const count = before.endsWith("\t") ? 1 : before === "    " ? 4 : 0;
    if (count) return state.tr.delete($from.pos - count, $from.pos).scrollIntoView();
    const prefix = $from.parent.textBetween(0, Math.min(4, $from.parent.content.size), "", "\uFFFC");
    const leading = /^(?:\t| {1,4})/.exec(prefix)?.[0].length;
    if (leading) return state.tr.delete($from.start(), $from.start() + leading).scrollIntoView();
  }
  // Never append spaces to the tail of an unrelated cross-block selection.
  return $from.sameParent($to) ? null : state.tr;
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
  if (paragraph.type.name === "paragraph" && $from.node(-1).type.name === "blockquote") {
    // The default empty-block Enter splits a quote in two and leaves the
    // empty line inside it. Escape one quote level directly, keeping siblings.
    // Likewise the first Backspace must not join a multi-block quote's first
    // paragraph onto an unrelated block (often a heading) outside it.
    const leave = key === "Enter" ? paragraph.content.size === 0
      : $from.parentOffset === 0 && $from.index(-1) === 0 && $from.node(-1).childCount > 1;
    if (leave) {
      const range = $from.blockRange();
      if (range && liftTarget(range) === range.depth - 1) return state.tr.lift(range, range.depth - 1).scrollIntoView();
    }
    return null;
  }
  if (key === "Backspace" && paragraph.type.name === "heading" && $from.parentOffset === 0) {
    // Enter at the start of a heading inserts a paragraph just above it.
    // Backspace should remove that blank line before changing the heading level.
    const parent = $from.node(-1);
    const index = $from.index(-1);
    const previous = index > 0 ? parent.child(index - 1) : null;
    const blank = previous?.type.name === "paragraph" && !previous.content.size;
    if (blank && parent.canReplace(index - 1, index)) {
      const pos = $from.before() - previous.nodeSize;
      return at(state.tr.delete(pos, $from.before()), pos + 1);
    }
    // Keep each level change independently undoable, including H1 → body.
    const level = Number(paragraph.attrs.level);
    if (level > 1) return state.tr.setNodeMarkup($from.before(), undefined, { ...paragraph.attrs, level: level - 1 }).scrollIntoView();
    if (level !== 1 || !state.schema.nodes.paragraph) return null;
    const tr = state.tr.setBlockType($from.pos, $from.pos, state.schema.nodes.paragraph);
    if (blank && parent.type.name === "list_item" && index === 1) tr.delete($from.before() - previous.nodeSize, $from.before());
    return tr.scrollIntoView();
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
      // Return the caret to the last visible text block before the removed
      // empty item, not to the first paragraph of a multi-block previous item.
      // Nested lists and continuation paragraphs must not make it jump away.
      let caret = start - 1;
      state.doc.nodesBetween(start - previous.nodeSize, start, (node, pos) => {
        if (node.isTextblock) caret = pos + 1 + node.content.size;
      });
      return at(state.tr.delete(start, $from.after(-1)), caret);
    }
    if (empty && item.childCount === 1 && nested) return outdentEmpty(state, item);
    // For adjacent simple items the existing first Backspace removes the
    // marker and the next joins the text. Lifting here would split the list
    // and restart numbering for all later items.
    if (!nested && !empty && previous?.childCount === 1 && item.childCount === 1) return null;
    return moveItem(state, item, true);
  }

  const blank = paragraph.type.create();
  if (empty && item.childCount === 1) {
    if (!nested) return moveItem(state, item, true);
    return outdentEmpty(state, sibling($from.node(-3), blank, typeof item.attrs.checked === "boolean"));
  }

  if (empty && !firstLine) {
    // A heading in a list can be followed by a body paragraph. A second
    // Enter exits that paragraph without leaving an invisible <br /> behind.
    const tr = state.tr.delete($from.before(), $from.after());
    const pos = tr.mapping.map($from.after(-1));
    return at(tr.insert(pos, sibling(item, blank)), pos + 2);
  }

  // Splitting a continuation paragraph in place keeps its suffix ahead of
  // the item's following quotation, heading or sublist.
  if (!firstLine && offset < paragraph.content.size) return state.tr.split(selection.from).scrollIntoView();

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
