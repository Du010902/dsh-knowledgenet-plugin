import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { startEditorBrowser } from "./support/editor-browser.mjs";

const setup = `
window.mountQuestions = () => {
  const doc = { nodeId: 'node-a', title: 'Attention', path: 'Nodes/A.md', text: 'Attention scaling\u005cn\u005cnSoftmax axes', hash: 'hash', revision: 1 };
  const target = { root: 'D:/library', sessionId: 'current' };
  /*
   * 面板与问句弹窗必须**按同一个库身份**记/查"当前打开的节点" ✓：
   * 面板载荷带 libraryId（graphPayload ✓）⇒ 记的是 id:<libraryId>；
   * /list-node-questions 也回 libraryId ✓ ⇒ 查的也是 id:<libraryId> ✓
   * （用户实测：两边对不上时默认归属节点退成"对话所属节点" ✗）。
   */
  window.plugin.rememberOpenEditor('id:lib-1', 'node-a');
  const groups = [
    {
      id: 'g-chat', key: 'turn:history:old', title: 'Why does attention scale?', processed: false,
      source: { kind: 'chat', sessionId: 'history', messageKey: 'old' },
    },
    {
      id: 'g-note', key: 'note:node-a', title: 'Attention', processed: true,
      source: { kind: 'note', nodeId: 'node-a' },
    },
  ];
  const questions = [
    { id: 'chat', title: 'Historical chat', processed: false, groupId: 'g-chat', source: { kind: 'chat', sessionId: 'history', messageKey: 'old', seq: 12, excerpt: 'key phrase', offset: 10 } },
    { id: 'legacy', title: 'Legacy term', processed: false, groupId: 'g-chat', source: { kind: 'chat', sessionId: 'history', messageKey: 'old' } },
    { id: 'ambiguous', title: 'key phrase', processed: false, groupId: 'g-chat', source: { kind: 'chat', sessionId: 'history', messageKey: 'old' } },
    { id: 'gone', title: 'Missing message', processed: false, groupId: 'g-chat', source: { kind: 'chat', sessionId: 'history', messageKey: 'gone' } },
    { id: 'note', title: 'Note source', processed: false, groupId: 'g-note', source: { kind: 'note', nodeId: 'node-a', block: 0, excerpt: 'Attention scaling' } },
    { id: 'changed', title: 'Changed passage', processed: false, groupId: 'g-note', source: { kind: 'note', nodeId: 'node-a', block: 0, excerpt: 'not present' } },
  ];
  const base = { id: 'node-a', title: 'Attention', aliases: [] };
  const prerequisite = { id: 'node-b', title: 'Manual topic', aliases: [] };
  window.questionChecks = { requests: [], loads: [], openResources: [], scrolls: [], releases: 0 };
  const chat = document.createElement('div');
  chat.dataset.conversationContent = '';
  chat.dataset.conversationSession = 'current';
  chat.dataset.conversationRegion = 'chat';
  chat.innerHTML = '<p data-chat-node-key="current-message">Current chat excerpt</p>';
  document.body.prepend(chat);
  const session = document.createElement('div');
  session.dataset.conversationSession = 'history';
  session.dataset.conversationScroll = '';
  session.style.cssText = 'position: fixed; left: 850px; top: 60px; width: 300px; height: 230px; overflow: auto';
  document.body.append(session);
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (options) {
    window.questionChecks.scrolls.push(this.dataset.chatNodeKey ?? this.textContent);
    return originalScroll.call(this, options);
  };
  window.plugin.attachQuestionNavigation(() => ({
    sessions: { binding: () => ({ session: {} }), retain: () => ({
      binding: { session: { loadThrough: async (seq) => {
        window.questionChecks.loads.push(seq);
        const row = document.createElement('div');
        row.dataset.chatNodeKey = 'old';
        row.innerHTML = '<p>key phrase</p><div style="height: 650px"></div><p data-expected-passage>key <strong>phrase</strong></p><p>Legacy term</p><div style="height: 340px"></div>';
        session.append(row);
      } } }, release() { window.questionChecks.releases += 1; }
    }) },
    uiConversation: { binding: () => ({ target: () => ({ getSnapshot: () => ({
      nodes: { get: () => ({ location: { turn: { start: { seq: 42 } } } }) },
    }) }) }) },
    sidebarRight: { openResource: (address, options) => window.questionChecks.openResources.push({ address, options }) },
  }));
  const fetcher = async (url, init) => {
    if (!init?.body) return { ok: true, json: async () => ({ ok: true, library: { root: target.root } }) };
    const request = JSON.parse(init.body);
    window.questionChecks.requests.push(request);
    let body = { ok: true };
    if (request.kind === 'read-node-document') body.document = doc;
    if (request.kind === 'list-node-questions' && !request.nodeId) {
      body.root = target.root;
      body.libraryId = 'lib-1';
      body.nodes = [base, prerequisite];
      body.ownerNodeId = prerequisite.id;
    } else if (request.kind === 'list-node-questions') { body.questions = questions; body.groups = groups; }
    if (request.kind === 'list-node-questions' && request.questionId && window.questionChecks.fileMoved) {
      body = { ok: false, error: { message: '来源文件已移动或无法访问' } };
    }
    if (request.kind === 'add-node-question') {
      const source = request.source?.kind === 'file'
        ? { kind: 'file', sessionId: 'current', path: 'report notes.txt', line: request.source.line }
        : request.source;
      questions.unshift({ id: request.questionId, title: request.title, processed: false, source });
      body.questions = questions;
      body.groups = groups;
    }
    if (request.kind === 'set-node-question-processed') {
      questions.find(item => item.id === request.questionId).processed = request.processed;
      body.questions = questions;
      body.groups = groups;
    }
    if (request.kind === 'set-node-question-group-processed') {
      groups.find(item => item.id === request.groupId).processed = request.processed;
      body.questions = questions;
      body.groups = groups;
    }
    if (request.kind === 'delete-node-question') {
      questions.splice(questions.findIndex(item => item.id === request.questionId), 1);
      body.questions = questions;
      body.groups = groups;
    }
    if (request.kind === 'delete-node-question-group') {
      const removed = groups.find(item => item.id === request.groupId);
      for (let index = questions.length - 1; index >= 0; index -= 1) {
        if (questions[index].groupId === request.groupId) questions.splice(index, 1);
      }
      groups.splice(groups.findIndex(item => item.id === request.groupId), 1);
      window.questionChecks.removedGroup = removed?.id;
      body.questions = questions;
      body.groups = groups;
    }
    return { ok: true, json: async () => JSON.parse(JSON.stringify(body)) };
  };
  window.fetch = fetcher;
  const bar = document.createElement('div');
  const workspace = { workspaceId: 'w1', path: 'D:/workspace', sessionIds: ['current', 'history'] };
  bar.innerHTML = '<div data-row-key="workspace:w1"><div data-row-key="session:current" aria-selected="true"></div></div><div></div>';
  document.body.append(bar);
  createRoot(bar.lastElementChild).render(React.createElement(window.plugin.ChatSelectionBar, {
    sessionId: 'current', copy: { addPrereq: '添加前置' }, useWorkspaces: () => ({ items: [workspace] }),
  }));
  const preview = document.createElement('div');
  preview.dataset.textpreviewUrl = 'preview';
  preview.innerHTML = '<div data-textpreview-line="9">Workspace source</div><div id="document-action"></div>';
  document.body.append(preview);
  createRoot(preview.lastElementChild).render(React.createElement(window.plugin.QuestionDocumentAction, {
    absolutePath: 'D:/workspace/report notes.txt', sessionId: 'current',
  }));
  function App() {
    const [promoted, setPromoted] = React.useState(false);
    const graph = { nodes: [base, prerequisite], edges: promoted ? [{ fromId: 'node-a', toId: 'node-b', relationType: 'prerequisite' }] : [] };
    return React.createElement('div', { className: 'kn-root kn-graph', style: { height: 630, position: 'relative' } },
      React.createElement(window.plugin.NodeDocumentEditor, {
        nodeId: 'node-a', libraryKey: 'library', questionsRoot: target.root, target, graph,
        fetcher, onClose: () => {}, onRelationsChanged: () => setPromoted(true),
        onOpenConversation: (id, dirty, source) => {
          window.questionChecks.cached = window.plugin.recallDraft(window.plugin.draftKey('library', 'node-a'));
          window.questionChecks.dirty = dirty;
          if (source) void window.plugin.locateChatQuestion(source, '未找到原消息', '无法打开来源', '无法唯一匹配原文');
        },
      }));
  }
  root.render(React.createElement(App));
};`;

test("question panel, source navigation, and prerequisite promotion in the built client", async () => {
  const browser = await startEditorBrowser({
    extraExports: ["QuestionDocumentAction", "ChatSelectionBar", "attachQuestionNavigation", "locateChatQuestion", "recallDraft", "draftKey", "rememberOpenEditor", "forgetOpenEditor"],
    setup,
  });
  const { page } = browser;
  try {
    // Fit the chat, 700px editor fixture and file preview in the host window.
    // Keep scrolling inside the actual panels. A scrolling test document can
    // move the native popover anchor between hit testing and pointerdown.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addStyleTag({ content: (await readFile(new URL("../src/client/panel.css", import.meta.url), "utf8"))
      + (await readFile(new URL("../src/client/note-panels.css", import.meta.url), "utf8"))
      + '\n.milkdown > .milkdown-toolbar[data-show="true"] { display: flex !important; }' });
    await page.evaluate(() => window.mountQuestions());
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
    const editor = page.locator(".kn-editor");
    const toggle = editor.getByRole("button", { name: "学习疑问", exact: true });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    /*
     * **标题栏那颗「学习疑问」必须和同排的「前置 / 被依赖」是同一套次级文字按钮** ✓
     * （用户 2026-11-30 截图：只有它是主文字色、热区还矮 2px ⇒ 同一排里像另一个控件 ✗）。
     * 这里量真实 computed style（取色 / 字号 / 内边距 / 最小高度 / 实际高度 ✓）；
     * 取色等声明的数值由 `tests/editor-toolbar-style.test.mjs` 逐项钉死 ✓。
     */
    const metrics = (locator) => locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        color: style.color, fontSize: style.fontSize, padding: style.padding,
        minHeight: style.minHeight,
        height: Math.round(element.getBoundingClientRect().height * 100) / 100,
      };
    });
    assert.deepEqual(await metrics(toggle), await metrics(editor.getByRole("button", { name: "前置 0", exact: true })),
      "「学习疑问」要和同排的「前置 / 被依赖」长得一模一样 ✓（否则用户一眼看出不一致 ✗）");
    await toggle.click();
    const pane = editor.getByRole("region", { name: "学习疑问" });
    const layout = () => editor.locator(".kn-editor-content").evaluate((element) => getComputedStyle(element).flexDirection);
    assert.equal(await layout(), "row");

    /*
     * **两级疑问**（用户 2026-11-30）：一级 = 来源上下文（这一轮的提问 / 笔记 / 文档），
     * 二级 = 具体疑问 ✓。这里用 mock 的一个"对话轮次"一级 + 一个"笔记"一级验证面板行为 ✓：
     * - 一级显示进度 ✓；
     * - **子疑问全部处理完 ⇒ 一级仍不自动完成，而是提示回去把整段回复再理解一遍** ✓（用户痛点 ✓）；
     * - 一级可以折叠 / 展开 ✓。
     */
    const chatGroupTitle = pane.getByRole("button", { name: "Why does attention scale?", exact: true });
    await chatGroupTitle.waitFor();
    assert.equal(await pane.locator(".kn-question-group-progress").first().innerText(), "0/4", "一级要有进度 ✓");
    const progress = pane.getByRole("progressbar");
    const filter = pane.getByRole("button", { name: "只看待处理" });
    const beforeFilter = await pane.locator(".kn-question-row").count();
    await filter.click();
    const first = pane.getByRole("checkbox", { name: "已处理 · Historical chat" });
    await first.press("Space");
    await first.waitFor({state:"detached"});
    assert.equal(await progress.evaluate(el => el.value), 1);
    await pane.getByRole("checkbox", { name: "已处理 · Legacy term" }).and(pane.locator(":focus")).waitFor();
    await filter.click();
    assert.equal(await pane.locator(".kn-question-row").count(), beforeFilter);
    assert.equal(await first.isChecked(), true);
    for (const title of ["Historical chat", "Legacy term", "key phrase", "Missing message"]) {
      await pane.getByRole("checkbox", { name: "已处理 · " + title }).check();
    }
    const nudge = pane.locator(".kn-question-nudge");
    await nudge.waitFor();
    assert.match(await nudge.innerText(), /回去把整段回复再理解一遍/);
    const groupCheck = pane.getByRole("checkbox", { name: "整段回复已理解 · Why does attention scale?" });
    assert.equal(await groupCheck.isChecked(), false, "子疑问清零 ≠ 整段回复已理解 ✓（这正是要提醒用户的那件事 ✓）");
    await groupCheck.check();
    await nudge.waitFor({ state: "detached" });
    await filter.click();
    assert.equal(await chatGroupTitle.count(), 0, "已完成的组收起，数据保留");
    await filter.click();
    await chatGroupTitle.waitFor();
    await pane.getByRole("button", { name: "收起「Why does attention scale?」" }).click();
    assert.equal(await pane.getByRole("checkbox", { name: "已处理 · Historical chat" }).count(), 0, "收起后子行不显示 ✓");
    await pane.getByRole("button", { name: "展开「Why does attention scale?」" }).click();
    await pane.getByRole("checkbox", { name: "已处理 · Historical chat" }).waitFor();

    await page.locator("#app").evaluate((element) => { element.style.width = "520px"; });
    assert.equal(await layout(), "column");
    await pane.getByRole("button", { name: "记一条" }).click();
    await pane.getByRole("textbox", { name: "知识点名称" }).fill("Manual topic");
    await pane.getByRole("button", { name: "添加", exact: true }).click();
    const checkbox = pane.getByRole("checkbox", { name: "已处理 · Manual topic" });
    await checkbox.check();
    await page.waitForFunction(() => document.querySelector('input[aria-label="已处理 · Manual topic"]')?.checked === true);
    const actions = (title) => pane.getByRole("button", { name: "知识点操作 · " + title, exact: true });
    const locate = async (title) => {
      await actions(title).click();
      await pane.getByRole("button", { name: /^定位来源/ }).click();
    };
    await actions("Manual topic").click();
    assert.equal(await pane.getByRole("button", { name: /^定位来源/ }).isDisabled(), true);
    await pane.getByRole("button", { name: "创建为前置节点" }).click();
    await editor.getByRole("button", { name: "Manual topic", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await actions("Manual topic").click();
    assert.equal(await pane.getByRole("button", { name: "创建为前置节点" }).isDisabled(), true);
    await pane.getByRole("button", { name: "删除", exact: true }).click();
    await checkbox.waitFor({ state: "detached" });
    assert.equal(await editor.getByRole("button", { name: "前置 1", exact: true }).count(), 1);

    const prose = editor.locator(".ProseMirror");
    await prose.waitFor();
    await prose.locator("p").first().click();
    // Let ProseMirror reconcile the click with the browser caret before selecting the line.
    // Sending both keys in the focus frame can collapse the new range before selectionchange.
    assert.ok(await prose.evaluate(async el => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const caret = el.ownerDocument.getSelection();
      return el.matches(":focus") && caret?.isCollapsed && el.querySelector("p").contains(caret.anchorNode);
    }), "the note must own the caret after the question is deleted");
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    const record = editor.locator('.milkdown-toolbar[data-show="true"] button[data-toolbar-item="record-question"]');
    await record.waitFor();
    assert.equal(await page.evaluate(() => String(document.getSelection())), "Attention scaling");
    await record.click();
    await pane.getByRole("textbox", { name: "知识点名称" }).fill("From node note");
    await pane.getByRole("button", { name: "添加", exact: true }).click();
    await actions("From node note").waitFor();
    const noteCapture = await page.evaluate(() => window.questionChecks.requests.find((request) => request.title === "From node note"));
    assert.deepEqual(noteCapture.source, { kind: "note", nodeId: "node-a", excerpt: "Attention scaling", block: 0 });
    /* 从笔记划词记疑问 ⇒ 一级 = 这篇笔记 ✓（标题默认笔记名，可改 ✓） */
    assert.deepEqual(noteCapture.group, { title: "Attention", source: { kind: "note", nodeId: "node-a" } });
    await locate("Note source");
    await page.waitForFunction(() => window.questionChecks.scrolls.includes("Attention scaling"));
    await locate("Changed passage");
    await page.getByRole("status").filter({ hasText: "原段落" }).waitFor();
    await prose.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" keep my draft");
    await locate("Historical chat");
    await page.waitForFunction(() => {
      const range = [...(CSS.highlights.get("knowledgenet-question-source") ?? [])][0];
      if (!range) return false;
      const rect = range.getBoundingClientRect();
      const scroller = document.querySelector('[data-conversation-session="history"]');
      const center = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
      return range.toString() === "key phrase"
        && range.startContainer.parentElement.closest("[data-expected-passage]") !== null
        && Math.abs(rect.top + rect.height / 2 - center) < 2;
    });
    assert.equal(await page.locator('[data-chat-node-key="old"]').evaluate((row) => row.getAnimations().length), 0);
    const captured = await page.evaluate(() => window.questionChecks);
    assert.deepEqual(captured.loads, [12]);
    assert.equal(captured.releases, 1);
    assert.equal(captured.dirty, true);
    assert.ok(captured.cached.draft.includes("keep my draft"));
    await locate("Legacy term");
    await page.waitForFunction(() => [...(CSS.highlights.get("knowledgenet-question-source") ?? [])][0]?.toString() === "Legacy term");
    await locate("key phrase");
    await page.getByRole("status").filter({ hasText: "无法唯一匹配原文" }).waitFor();
    assert.equal(await page.evaluate(() => CSS.highlights.has("knowledgenet-question-source")), false);
    await locate("Missing message");
    await page.getByRole("status").filter({ hasText: "未找到原消息" }).waitFor();

    await page.locator('[data-chat-node-key="current-message"]').evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      const rect = range.getBoundingClientRect();
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: rect.left + rect.width / 2, clientY: rect.top + 2 }));
    });
    await page.locator(".kn-sel-bar").getByRole("button", { name: "记为疑问" }).click();
    const chatCapture = page.getByRole("dialog", { name: "记为疑问" });
    /*
     * **默认归属节点 = 当前打开的节点** ✓（用户要求 2026-11）。
     * 这里当前打开的是 node-a（`rememberOpenEditor` ✓），而对话所属节点（`ownerNodeId`）故意设成 node-b ✓ ——
     * 若两边的库身份键对不上，默认就会退成 node-b ✗（用户实测的那一幕 ✓）。
     */
    const chatOwner = chatCapture.getByRole("combobox", { name: "归属节点" });
    await chatOwner.waitFor();
    assert.equal(await chatOwner.inputValue(), "node-a", "划词加疑问的默认归属节点必须是**当前打开的节点**（不是对话所属节点 ✗）");
    const ownerFilter = chatCapture.locator("input[placeholder]").last();
    await ownerFilter.fill("no node matches this");
    assert.equal(await chatOwner.inputValue(), "");
    assert.equal(await chatCapture.getByRole("button", { name: "添加", exact: true }).isEnabled(), false);
    await ownerFilter.fill("");
    assert.equal(await chatOwner.inputValue(), "node-a");
    /* 从对话划词记疑问 ⇒ 弹窗里带着一级标题（这一轮的提问）✓；拿不到用户提问时给占位 ✓ */
    assert.equal(await chatCapture.getByRole("textbox", { name: /一级标题/ }).getAttribute("placeholder"), "未命名提问");
    await chatCapture.getByRole("button", { name: "添加", exact: true }).click();
    await chatCapture.waitFor({ state: "detached" });
    await actions("Current chat excerpt").waitFor();
    const chatRequest = await page.evaluate(() => window.questionChecks.requests.find((request) => request.title === "Current chat excerpt"));
    assert.deepEqual(chatRequest.source, { kind: "chat", sessionId: "current", messageKey: "current-message", seq: 42, excerpt: "Current chat excerpt", offset: 0 });
    /*
     * 一级 = 这一轮的提问 ✓：测试 DOM 里没有 `data-chat-turn` / 用户消息行 ⇒
     * 一级来源退成**选中的那条消息** ✓、标题留空（面板显示"未命名提问" ✓）。
     */
    assert.deepEqual(chatRequest.group, { title: "", source: { kind: "chat", sessionId: "current", messageKey: "current-message", seq: 42 } });

    /*
     * 第二种形状（**兜底** ✓）：面板手上还没有 `libraryId`（例如宿主半是旧版 —— 只刷新页面时 ✓）
     * ⇒ 它把"当前打开的节点"记成 `root:<root>` 键 ✓，而问句上下文仍然回的是 `libraryId` ✓。
     * 弹窗必须能再按 root 兜一次 ✓（否则默认又退回对话所属节点 ✗）。
     */
    await page.evaluate(() => {
      window.plugin.forgetOpenEditor("id:lib-1");
      window.plugin.rememberOpenEditor("root:D:/library", "node-a");
    });
    await page.locator("[data-textpreview-line]").evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await page.locator("[data-question-document-action]").click();
    const dialog = page.getByRole("dialog", { name: "记为疑问" });
    assert.equal(await dialog.getByRole("combobox", { name: "归属节点" }).inputValue(), "node-a",
      "面板用 root 键记、问句上下文用 libraryId ⇒ 必须按 root 兜回来（仍是当前打开的节点 ✓）");
    /* 一级 = 这份工作区文档 ✓（标题默认文件名 ✓；表单里可以改 ✓） */
    assert.equal(await dialog.getByRole("textbox", { name: /一级标题/ }).inputValue(), "report notes.txt");
    await dialog.getByRole("button", { name: "添加", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const fileRequest = await page.evaluate(() => window.questionChecks.requests.find((request) => request.title === "Workspace source"));
    assert.deepEqual(fileRequest.group, {
      title: "report notes.txt",
      source: { kind: "file", sessionId: "current", absolutePath: "D:/workspace/report notes.txt" },
    });
    await locate("Workspace source");
    const file = await page.evaluate(() => window.questionChecks.openResources.at(-1));
    assert.deepEqual(file, { address: "dsh-resource://file/session/current/report%20notes.txt", options: { params: { line: 9 } } });
    await page.evaluate(() => { window.questionChecks.fileMoved = true; });
    await locate("Workspace source");
    await pane.getByRole("alert").filter({ hasText: "来源文件已移动" }).waitFor();
    assert.deepEqual(browser.errors, []);
  } finally { await browser.close(); }
});
