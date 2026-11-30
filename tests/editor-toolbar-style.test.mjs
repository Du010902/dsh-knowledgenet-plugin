/**
 * **标题栏的「学习疑问」必须和同排的「对话 / 前置 / 被依赖」是同一套次级文字按钮** ✓
 * （用户 2026-11-30 截图：只有「学习疑问」是主文字色、也没有最小高度 ⇒ 同一排里显得又黑又大 ✗）。
 *
 * 为什么单钉一条：标题栏那排按钮的样式分散在两处（`.kn-note-relations button` 在文件中部 ✓、
 * `.kn-editor-tools` 的尺寸收窄在文件末尾 ✓），加新按钮时很容易只写「能跑就行」的默认样式 ✗ ——
 * 用户看到的就是这种「一眼不一致」✓。所以这里把**取色 / 行高 / 内边距 / 悬停底色**逐项对齐钉死 ✓：
 * 以后改关系按钮那套，这条会提醒同步「学习疑问」；反过来也一样 ✓。
 *
 * 只读 `panel.css`（不用起浏览器 ✓）；真实渲染下的 computed style 由
 * `tests/node-questions.browser.mjs` 里那条断言兜住 ✓。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(path.join(HERE, "..", "src", "client", "panel.css"), "utf8");

/** 取出**精确选择器**那一条规则的声明表（选择器必须按字面唯一 ✓；找不到就返回 null ✓） */
function declarations(selector) {
  const at = CSS.indexOf(`${selector} {`);
  if (at === -1) return null;
  const end = CSS.indexOf("}", at);
  const body = CSS.slice(at + selector.length + 2, end);
  const out = new Map();
  for (const part of body.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    out.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
  }
  return out;
}

/** 标题栏里关系按钮（对话 / 前置 / 被依赖）那一套 ✓ */
const RELATIONS = ".kn-editor-tools .kn-note-relations > button";
const RELATIONS_BASE = ".kn-note-relations button";
const RELATIONS_HOVER = ".kn-note-relations button:hover";

describe("标题栏的「学习疑问」与同排按钮是同一套次级文字按钮 ✓", () => {
  it("取色与同排一致（不许再用本体主文字色 ✗）", () => {
    const base = declarations(RELATIONS_BASE);
    const toggle = declarations(".kn-editor-tools > .kn-question-toggle");
    assert.notEqual(base, null, `要能读到关系按钮的基础样式 ${RELATIONS_BASE} ✓`);
    assert.notEqual(toggle, null, "「学习疑问」在标题栏里必须有专门一条 ✓（不能只靠通用 `.kn-question-toggle` ✗）");
    assert.equal(base.get("color"), "var(--dsw-alias-label-secondary)", "关系按钮用次级文字色 ✓");
    assert.equal(toggle.get("color"), base.get("color"),
      "「学习疑问」必须与「对话 / 前置 / 被依赖」同色 ✓ —— 用户截图里它偏偏是主文字色 ✗");
    assert.notEqual(toggle.get("color"), "var(--dsw-alias-label-primary)", "不许退回主文字色 ✗");
  });

  it("行高 / 内边距 / 字号与同排一致（点击热区不能比邻按钮矮一截 ✗）", () => {
    const relations = declarations(RELATIONS);
    const toggle = declarations(".kn-editor-tools > .kn-question-toggle");
    assert.notEqual(relations, null, `要能读到 ${RELATIONS} ✓`);
    assert.notEqual(toggle, null, "要能读到标题栏里「学习疑问」那条 ✓");
    for (const property of ["min-height", "padding", "font-size"]) {
      const expected = relations.get(property);
      assert.equal(expected !== undefined, true, `关系按钮要有 ${property} ✓`);
      assert.equal(toggle.get(property) ?? null, expected,
        `「学习疑问」的 ${property} 必须与同排按钮一致 ✓（否则同一排里高度/字号不齐 ✗）`);
    }
  });

  it("悬停底色与同排一致（不另造一种强调色底 ✗）", () => {
    const relations = declarations(RELATIONS_HOVER);
    const toggle = declarations('.kn-editor-tools > .kn-question-toggle:hover:not([aria-expanded="true"])');
    assert.notEqual(relations, null, "关系按钮要有悬停底色 ✓");
    assert.notEqual(toggle, null, "「学习疑问」也要有同款悬停底色 ✓");
    assert.equal(toggle.get("background"), relations.get("background"),
      "悬停底色必须一样 ✓ —— 一边品牌色、一边中性色会像两个控件 ✗");
  });

  it("展开态仍然高亮（新规则权重更高 ⇒ 必须显式再声明一次 ✓）", () => {
    const expanded = declarations('.kn-editor-tools > .kn-question-toggle[aria-expanded="true"]');
    assert.notEqual(expanded, null,
      "标题栏那条次级色规则会压过文件开头 `.kn-question-toggle[aria-expanded=\"true\"]` ✗ ⇒ 这里必须再声明展开态 ✓");
    assert.equal(expanded.get("color"), "var(--accent-text)", "打开面板时按钮要回到强调色 ✓");
    assert.equal(expanded.get("background"), "var(--accent-soft)", "打开面板时按钮要有强调底 ✓");
  });

  it("窄面板（≤340cqw）跟着关系按钮一起收字号 ✓", () => {
    const narrow = /@container \(max-width: 340px\) \{([\s\S]*?)\n\}/.exec(CSS)?.[1] ?? "";
    assert.ok(narrow.includes(".kn-editor-tools .kn-note-relations > button"), "要能读到窄面板那条 ✓");
    assert.ok(narrow.includes(".kn-editor-tools > .kn-question-toggle"),
      "「学习疑问」也要跟着收 ✓（否则窄侧栏里只有它还是 12px ✗）");
  });

  it("「学习疑问」面板内的按钮不被这条标题栏规则波及 ✓", () => {
    /*
     * 次级色 / 尺寸只在 `.kn-editor-tools >` 作用域里改 ✓：
     * 纯文本兜底里那颗「记为疑问」与面板里的「记一条 / 添加 / 取消」都还用全局那条基础样式 ✓，
     * 在全局规则里改颜色会把它们一起改掉 ✗（那不是这次要修的界面 ✓）。
     */
    assert.equal(/^\.kn-question-toggle \{[^}]*label-secondary/m.test(CSS), false,
      "全局那条 `.kn-question-toggle` 不许改颜色 ✗（它同时服务纯文本兜底里的「记为疑问」✓）");
    assert.notEqual(declarations(".kn-editor-tools > .kn-question-toggle"), null,
      "标题栏作用域那条必须在 ✓");
  });
});
