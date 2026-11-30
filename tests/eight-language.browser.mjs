/**
 * **八语言端到端**：真实浏览器 + 真实客户端产物 ✓
 * （用户 2026-11-30："我希望当前插件也支持本软件所支持的所有的语言"）。
 *
 * 做法：把**每一门追加语言的词典**当作宿主的 `t` 交进去（真实 DSH 里，
 * 宿主 `t` 用的就是插件注册到宿主命名空间的那本词典 ✓）——
 * 然后断言界面真的显示那一门语言的文案 ✓：
 *
 * - 编辑器标题栏的「学习疑问」「对话 N」「前置 N」✓
 * - 右侧栏标签芯片的短名（`GraphTabTitle` ✓）
 * - 同一时刻不许漏出中文 / 英文原样 ✗（那正是"这一门没翻到"的症状 ✓）
 *
 * 词典来自 `src/client/locales/<id>.ts`（这本就是运行期会注册给宿主的那几本 ✓）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { startEditorBrowser } from "./support/editor-browser.mjs";
import { DE } from "../src/client/locales/de.ts";
import { ES } from "../src/client/locales/es.ts";
import { FR } from "../src/client/locales/fr.ts";
import { JA } from "../src/client/locales/ja.ts";
import { PT } from "../src/client/locales/pt.ts";
import { RU } from "../src/client/locales/ru.ts";

/** 追加语言（每门一本真实词典 ✓） */
const LOCALES = { ja: JA, es: ES, fr: FR, de: DE, ru: RU, pt: PT };

const setup = `
window.mountLocalized = (dict) => {
  const doc = { nodeId: 'node-a', title: 'Attention', path: 'Nodes/A.md', text: 'hello', hash: 'h', revision: 1 };
  const target = { root: 'D:/library', sessionId: 'current' };
  window.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.kind === 'read-node-document') return { ok: true, json: async () => ({ ok: true, document: doc }) };
    if (body?.kind === 'node-conversations') return { ok: true, json: async () => ({ ok: true, root: target.root, cwd: 'D:/library', conversations: [] }) };
    if (body?.kind === 'list-node-questions') return { ok: true, json: async () => ({ ok: true, questions: [] }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const translate = (key) => dict[key] ?? key;
  const graph = { nodes: [{ id: 'node-a', title: 'Attention', aliases: [] }], edges: [] };
  function App() {
    return React.createElement('div', { className: 'kn-root kn-graph', style: { height: 420, width: 720, position: 'relative' } },
      React.createElement('div', { className: 'kn-chip-probe' }, React.createElement(window.plugin.GraphTabTitle, { t: translate })),
      React.createElement(window.plugin.NodeDocumentEditor, {
        nodeId: 'node-a', libraryKey: 'library', target, graph, questionsRoot: target.root, t: translate,
        onClose: () => {}, onOpenConversation: () => {},
      }));
  }
  root.render(React.createElement(App));
};`;

test("每一门追加语言都能真的显示出来（真实浏览器 + 真实产物）", async () => {
  const browser = await startEditorBrowser({ extraExports: ["GraphTabTitle"], setup });
  const { page, errors } = browser;
  try {
    for (const [id, dict] of Object.entries(LOCALES)) {
      await page.evaluate((localeDict) => window.mountLocalized(localeDict), dict);
      const editor = page.locator(".kn-editor");
      await editor.waitFor();

      /* ① 标题栏三颗按钮 = 这门语言 ✓（占位符由宿主 `t` 替换 ✓） */
      const questions = editor.getByRole("button", { name: dict.questions, exact: true });
      await questions.waitFor();
      const chats = editor.getByRole("button", { name: dict.nodeChats.replace("{count}", "0"), exact: true });
      await chats.waitFor();
      const prerequisites = editor.getByRole("button", { name: dict.relPre.replace("{count}", "0"), exact: true });
      await prerequisites.waitFor();

      /* ② 标签芯片 = 这门语言的短名 ✓ */
      const chip = page.locator(".kn-chip-probe");
      await chip.getByText(dict.tabShort, { exact: true }).waitFor();

      /* ③ 不许漏出中文 / 英文原样 ✗（漏出说明这条没走到词典 ✓） */
      const toolbarText = await editor.locator(".kn-editor-tools").innerText();
      for (const leaked of ["学习疑问", "对话", "前置", "Learning questions"]) {
        assert.equal(toolbarText.includes(leaked), false, `${id}: 工具栏漏出了「${leaked}」✗：${toolbarText}`);
      }
      assert.notEqual(dict.questions, "学习疑问", `${id}: 词典本身没翻译 ✗`);
    }
    assert.deepEqual(errors, [], "页面不许有未捕获的报错 ✗");
  } finally {
    await browser.close();
  }
});
