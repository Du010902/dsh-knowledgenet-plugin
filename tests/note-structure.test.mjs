import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState, TextSelection } from "@milkdown/kit/prose/state";
import { structureKeyTransaction, structureTabTransaction } from "../src/client/note-structure.ts";

const schema = new Schema({ nodes: {
  doc: { content: "block+" },
  paragraph: { group: "block", content: "inline*" },
  heading: { group: "block", content: "inline*", attrs: { level: { default: 2 } } },
  blockquote: { group: "block", content: "block+" },
  list_item: { content: "paragraph block*", attrs: { checked: { default: null } } },
  bullet_list: { group: "block", content: "list_item+" },
  ordered_list: { group: "block", content: "list_item+" },
  text: { group: "inline" },
} });
const paragraph = text => schema.node("paragraph", null, text ? schema.text(text) : null);
const heading = text => schema.node("heading", null, schema.text(text));
const item = (...blocks) => schema.node("list_item", { checked: true }, blocks);

test("各种空项、兄弟项、内嵌标题及编号组合中，结构操作保持文本顺序和合法光标", () => {
  for (const withText of [true, false])
  for (const before of [true, false])
  for (const after of [true, false])
  for (const parentText of [true, false])
  for (const withTitle of [true, false])
  for (const type of ["ordered_list", "bullet_list"]) {
    const children = [
      ...(before ? [item(paragraph("B"))] : []),
      item(paragraph(withText ? "C" : "")),
      ...(after ? [item(paragraph("D"))] : []),
    ];
    const parent = item(
      paragraph(parentText ? "A" : ""),
      ...(withTitle ? [heading("标题"), paragraph("")] : []),
      schema.node(type, null, children),
    );
    const doc = schema.node("doc", null, [
      heading("前"), schema.node("bullet_list", null, [parent, item(paragraph("after"))]),
    ]);
    const handled = new Set();
    doc.descendants((block, pos) => {
      if (!block.isTextblock) return;
      for (let offset = 0; offset <= block.content.size; offset++) {
        const selection = TextSelection.create(doc, pos + 1 + offset);
        const state = EditorState.create({ schema, doc, selection });
        for (const key of ["Enter", "Backspace"]) {
          const tr = structureKeyTransaction(state, key);
          if (!tr) continue;
          handled.add(key);
          tr.doc.check();
          assert.equal(tr.doc.textContent, doc.textContent, key + " at " + selection.from + " in " + doc);
          assert.ok(tr.selection.empty && tr.selection.$from.parent.isTextblock);
        }
      }
    });
    assert.deepEqual(handled, new Set(["Enter", "Backspace"]));
  }
});

test("标题、引用、任务与列表交错时，连续结构键保留文字顺序、合法层级及光标", () => {
  const quote = (...blocks) => schema.node("blockquote", null, blocks);
  const list = (...items) => schema.node("ordered_list", null, items);
  const doc = schema.node("doc", null, [
    heading("前"),
    quote(heading("内"), list(
      item(paragraph("甲"), heading("项"), quote(paragraph("乙"), paragraph(""), list(item(paragraph("子"))))),
      item(paragraph(""), heading("丙"), list(item(paragraph("")), item(paragraph("末")))),
    ), paragraph("尾")),
  ]);
  const keys = ["Enter", "Backspace", "Tab", "Shift+Tab"];
  const step = (state, key) => {
    const tr = key.endsWith("Tab") ? structureTabTransaction(state, key === "Shift+Tab") : structureKeyTransaction(state, key);
    if (!tr) return state;
    tr.doc.check();
    assert.equal(tr.doc.textContent, doc.textContent, key + " at " + state.selection.from + " in " + state.doc);
    assert.ok(tr.selection.empty && tr.selection.$from.parent.isTextblock);
    return state.apply(tr);
  };
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return;
    for (let offset = 0; offset <= block.content.size; offset++) {
      const selection = TextSelection.create(doc, pos + 1 + offset);
      const state = EditorState.create({ schema, doc, selection });
      for (const a of keys) for (const b of keys) for (const c of keys) step(step(step(state, a), b), c);
    }
  });
});

test("删除末尾空列表项后，光标回到前项最后一个可见文字块末尾", () => {
  const listItem = (...blocks) => schema.node("list_item", null, blocks);
  const ordered = (...items) => schema.node("ordered_list", null, items);
  const previous = [
    listItem(paragraph("首段"), paragraph("末段")),
    listItem(paragraph("父项"), ordered(listItem(paragraph("子项一")), listItem(paragraph("子项二")))),
    listItem(paragraph("父项"), ordered(listItem(paragraph("子项"))), paragraph("最后一段")),
    // Markdown "- ## 标题" is parsed with a required empty paragraph before the heading.
    listItem(paragraph(""), heading("标题")),
  ];
  for (const item of previous) {
    const doc = schema.node("doc", null, [ordered(item, listItem(paragraph("")))]);
    let empty = -1;
    doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.content.size === 0) empty = pos + 1;
    });
    assert.notEqual(empty, -1);
    const state = EditorState.create({
      schema, doc, selection: TextSelection.create(doc, empty),
    });
    const tr = structureKeyTransaction(state, "Backspace");
    assert.ok(tr);
    tr.doc.check();
    const expected = item.lastChild.type.name === "ordered_list"
      ? item.lastChild.lastChild.firstChild : item.lastChild;
    assert.equal(tr.selection.$from.parent.textContent, expected.textContent);
    assert.equal(tr.selection.$from.parentOffset, expected.content.size);
    assert.equal(tr.doc.child(0).childCount, 1);
  }
});
