import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { handleApiRequest, registerApi } from "../src/host/api.ts";
import { readQuestionIndex } from "../src/host/node-question-file.ts";
import { readLibrary, readNodeRelations } from "../src/host/v3/store.ts";
import { makeV3Fixture, cleanupFixtures } from "./support/v3-fixture.mjs";

after(cleanupFixtures);

function requester(fixture, sessions = {}) {
  const ctx = { sessions: { get: (id) => sessions[id] ? { header: { cwd: sessions[id] } } : undefined } };
  return async (payload) => (await handleApiRequest(ctx, {}, {
    url: "http://dsh.local/api",
    method: "POST",
    json: async () => ({ root: fixture.root, ...payload }),
  })).body;
}

test("question writes serialize, are idempotent, and isolate node and library", async () => {
  const first = await makeV3Fixture({ nodes: ["A", "B"] });
  const other = await makeV3Fixture({ nodes: ["A"] });
  const request = requester(first);
  const nodeId = first.nodes.A.id;
  const before = await readFile(join(first.root, first.nodes.A.relativePath), "utf8");
  const list = (overrides = {}) => request({ kind: "list-node-questions", nodeId, ...overrides });
  assert.deepEqual((await list()).questions, []);
  const add = (questionId) => request({ kind: "add-node-question", nodeId, questionId, title: "   名称 " });
  assert.ok((await Promise.all([add("one"), add("two"), add("one")])).every((item) => item.ok));
  const saved = (await list()).questions;
  assert.deepEqual(saved.map((item) => item.id).sort(), ["one", "two"]);
  assert.ok(saved.every((item) => item.title === "名称" && item.processed === false));
  assert.deepEqual((await list({ nodeId: first.nodes.B.id })).questions, []);
  assert.equal((await list({ root: other.root })).ok, false);
  const set = (processed) => request({ kind: "set-node-question-processed", nodeId, questionId: "one", processed });
  assert.equal((await set(true)).questions.find((item) => item.id === "one").processed, true);
  assert.equal((await set(false)).questions.find((item) => item.id === "one").processed, false);
  const remove = () => request({ kind: "delete-node-question", nodeId, questionId: "one" });
  assert.deepEqual((await remove()).questions, (await remove()).questions);
  assert.equal((await readQuestionIndex(first.root))[nodeId].questions.length, 1);
  assert.equal(await readFile(join(first.root, first.nodes.A.relativePath), "utf8"), before);
});

/*
 * **两级疑问**（用户 2026-11-30："疑问是不是可以分为两级，一级是当前轮次询问的问题，
 * 次级是该轮回复下的疑问"✓；"疑问的来源不是对话，如果是笔记等，那么一级是否可以是笔记
 * 或者是节点的名称"✓）。
 *
 * 这里钉住宿主的语义：
 * - 同一来源（同一轮 / 同一篇笔记 / 同一份文档）**只有一个一级** ✓（upsert，不重复建 ✓）；
 * - 一级标题只在"空"时被补 ✓（用户改过的不被后到的自动标题覆盖 ✓）；
 * - 一级的"已理解"与二级的"已处理"**互相独立** ✓（这正是用户的痛点：疑问清零 ≠ 整段回复理解 ✓）；
 * - 删一级 = 连同下面的疑问一起删 ✓。
 */
test("two levels: one group per source, independent completion, delete cascade", async () => {
  const fixture = await makeV3Fixture({ nodes: ["A", "B"] });
  const request = requester(fixture, { chat: fixture.workspace });
  const nodeId = fixture.nodes.A.id;
  const otherId = fixture.nodes.B.id;
  const add = (questionId, title, group) => request({ kind: "add-node-question", nodeId, questionId, title, ...(group ? { group } : {}) });

  /* 笔记来源的一级：key = note:<nodeId>，标题可改，重复添加复用同一级 ✓ */
  const noteGroup = { title: "笔记《B》", source: { kind: "note", nodeId: otherId } };
  const first = await add("q1", "第一个疑问", noteGroup);
  assert.equal(first.groups.length, 1);
  assert.equal(first.groups[0].key, `note:${otherId}`);
  assert.equal(first.groups[0].title, "笔记《B》");
  assert.equal(first.groups[0].processed, false);
  assert.equal(first.questions[0].groupId, first.groups[0].id);
  /* 后来者自带自动标题 ⇒ **不许覆盖**已有的（用户改过的）标题 ✓ */
  const second = await add("q2", "第二个疑问", { ...noteGroup, title: "自动标题" });
  assert.equal(second.groups.length, 1, "同一来源只留一个一级 ✓");
  assert.equal(second.groups[0].id, first.groups[0].id);
  assert.equal(second.groups[0].title, "笔记《B》", "用户改过的标题不被自动标题覆盖 ✓");
  assert.deepEqual(second.questions.map((item) => item.id).sort(), ["q1", "q2"]);

  /* 一级完成状态与二级独立 ✓ */
  const groupId = second.groups[0].id;
  const done = await request({ kind: "set-node-question-group-processed", nodeId, groupId, processed: true });
  assert.equal(done.groups[0].processed, true);
  assert.ok(done.questions.every((item) => item.processed === false), "一级完成不会自动勾二级 ✓");
  const questionDone = await request({ kind: "set-node-question-processed", nodeId, questionId: "q1", processed: true });
  assert.equal(questionDone.questions.find((item) => item.id === "q1").processed, true);
  assert.equal(questionDone.groups[0].processed, true);

  /* 对话来源的一级：同一轮（同一用户消息）去重 ✓；不同轮分开 ✓ */
  const turn = (messageKey, title) => ({ title, source: { kind: "chat", sessionId: "chat", messageKey } });
  const chatOne = await add("c1", "回复里的疑问", turn("user-message-1", "为什么除以根号 d？"));
  assert.equal(chatOne.groups.length, 2);
  const chatGroup = chatOne.groups.find((group) => group.key === "turn:chat:user-message-1");
  assert.notEqual(chatGroup, undefined, "对话一级按「会话 + 用户消息」去重 ✓");
  assert.equal(chatGroup.title, "为什么除以根号 d？");
  const chatAgain = await add("c2", "同一个回复里的另一个疑问", turn("user-message-1", "自动标题"));
  assert.equal(chatAgain.groups.length, 2, "同一轮只留一个一级 ✓");
  const chatNext = await add("c3", "下一轮的疑问", turn("user-message-2", "那 LayerNorm 呢？"));
  assert.equal(chatNext.groups.length, 3, "不同轮各一个一级 ✓");

  /* 跨库的一级来源被拒 ✗ */
  const other = await makeV3Fixture({ nodes: ["A"] });
  const otherRequest = requester(other, { elsewhere: other.workspace });
  const foreign = await otherRequest({ kind: "add-node-question", nodeId: other.nodes.A.id, questionId: "bad2", title: "x", group: { title: "x", source: { kind: "chat", sessionId: "chat", messageKey: "m" } } });
  assert.equal(foreign.ok, false, "来源会话属于别的库 ⇒ 拒 ✗");
  assert.equal(foreign.error.code, "bad_source");

  /* 删一级 ⇒ 连同它的疑问一起删 ✓；别的级不受影响 ✓ */
  const removed = await request({ kind: "delete-node-question-group", nodeId, groupId: chatGroup.id });
  assert.equal(removed.groups.length, 2);
  assert.equal(removed.questions.some((item) => item.groupId === chatGroup.id), false);
  assert.ok(removed.questions.some((item) => item.id === "q1"), "其它级的疑问不动 ✓");

  /* 一级 id 不存在 ⇒ 幂等（不报错、不变化）✓ */
  const missing = await request({ kind: "delete-node-question-group", nodeId, groupId: "grp-missing" });
  assert.deepEqual(missing.groups, removed.groups);
});

/*
 * **旧数据迁移**（用户 2026-11-30 确认："能归的归，旧对话条目放未分组"✓）：
 * 笔记 / 文件来源自动归组（笔记一级的标题在读取时用节点标题补 ✓），
 * 旧对话条目没存轮次信息 ⇒ 保持未分组 ✓（不瞎猜 ✓）。
 */
test("legacy v1 index migrates: note/file grouped, chat ungrouped, note title resolved at read", async () => {
  const fixture = await makeV3Fixture({ nodes: ["A", "B"] });
  const request = requester(fixture, { chat: fixture.workspace });
  const nodeId = fixture.nodes.A.id;
  const otherId = fixture.nodes.B.id;
  await writeFile(join(fixture.root, "node-questions.json"), JSON.stringify({
    version: 1,
    nodes: {
      [nodeId]: [
        { id: "n1", title: "笔记疑问", processed: false, source: { kind: "note", nodeId: otherId, excerpt: "原文", block: 0 } },
        { id: "f1", title: "文件疑问", processed: false, source: { kind: "file", sessionId: "chat", path: "资料/报告.txt" } },
        { id: "c1", title: "对话旧疑问", processed: false, source: { kind: "chat", sessionId: "chat", messageKey: "m1" } },
      ],
    },
  }, null, 2), "utf8");

  const listed = await request({ kind: "list-node-questions", nodeId });
  assert.equal(listed.questions.length, 3);
  assert.equal(listed.groups.length, 2);
  const noteGroup = listed.groups.find((group) => group.key === `note:${otherId}`);
  assert.equal(noteGroup.title, "B", "笔记一级的标题用节点标题补 ✓");
  const fileGroup = listed.groups.find((group) => group.key.startsWith("file:"));
  assert.equal(fileGroup.title, "报告.txt", "文件一级的标题用文件名 ✓");
  assert.equal(listed.questions.find((item) => item.id === "c1").groupId, undefined, "旧对话疑问保持未分组 ✓");

  /* 第一次写入就升级成 v2 ✓（且读出来仍然两级 ✓） */
  await request({ kind: "set-node-question-processed", nodeId, questionId: "c1", processed: true });
  const raw = JSON.parse(await readFile(join(fixture.root, "node-questions.json"), "utf8"));
  assert.equal(raw.version, 2);
  assert.equal(raw.nodes[nodeId].groups.length, 2);
  assert.equal(raw.nodes[nodeId].questions.length, 3);
  const reread = await readQuestionIndex(fixture.root);
  assert.equal(reread[nodeId].groups.length, 2);
});


test("capture uses the conversation owner and validates real workspace file paths", async () => {
  const fixture = await makeV3Fixture({ nodes: ["A"] });
  const other = await makeV3Fixture({ nodes: ["Other"] });
  const request = requester(fixture, { chat: fixture.workspace, elsewhere: other.workspace });
  const nodeId = fixture.nodes.A.id;
  const file = join(fixture.workspace, "资料.txt");
  const foreign = join(other.workspace, "private.txt");
  await writeFile(file, "source", "utf8");
  await writeFile(foreign, "outside", "utf8");
  assert.equal((await request({ kind: "record-node-conversation", nodeId, conversationId: "chat" })).ok, true);
  const capture = await request({ kind: "list-node-questions", root: undefined, sessionId: "chat" });
  assert.equal(capture.ownerNodeId, nodeId);
  assert.deepEqual(capture.nodes, [{ id: nodeId, title: "A" }]);
  const add = (questionId, source) => request({ kind: "add-node-question", nodeId, questionId, title: "来源", source });
  assert.equal((await add("cross", { kind: "chat", sessionId: "elsewhere", messageKey: "key" })).ok, false);
  const chat = { kind: "chat", sessionId: "chat", messageKey: "key", seq: 10, excerpt: "原文片段", offset: 24 };
  assert.equal((await add("chat", chat)).ok, true);
  assert.deepEqual((await readQuestionIndex(fixture.root))[nodeId].questions.find((item) => item.id === "chat").source, chat);
  assert.equal((await add("invalid-offset", { ...chat, offset: -1 })).ok, false);
  assert.equal((await add("escape", { kind: "file", sessionId: "chat", absolutePath: foreign })).ok, false);
  const fileQuestion = await add("file", { kind: "file", sessionId: "chat", absolutePath: file, line: 2 });
  assert.deepEqual(fileQuestion.questions[0].source, { kind: "file", sessionId: "chat", path: "资料.txt", line: 2 });
  const locate = () => request({ kind: "list-node-questions", nodeId, questionId: "file" });
  assert.equal((await locate()).ok, true);
  await rename(file, join(fixture.workspace, "moved.txt"));
  assert.equal((await locate()).error.code, "bad_source");
});

test("a registered route can resolve the workspace of an unmounted conversation", async () => {
  const fixture = await makeV3Fixture({ nodes: ["A"] });
  let endpoint;
  const ctx = { connection: { fetch: { register: (route) => { endpoint = route.fetch; } } } };
  const registration = registerApi(ctx, {}, undefined, () => ({
    stat: async (id) => id === "history" ? { header: { cwd: fixture.workspace } } : undefined,
  }));
  assert.equal(registration.registered, true);
  const response = await endpoint(new Request("http://dsh.local/api/knowledgenet.graph", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "list-node-questions", sessionId: "history" }),
  }));
  assert.deepEqual((await response.json()).nodes, [{ id: fixture.nodes.A.id, title: "A" }]);
});

test("ordinary Markdown adoption copies questions and points note sources at the formal identity", async () => {
  const fixture = await makeV3Fixture();
  const request = requester(fixture);
  await writeFile(join(fixture.root, "Nodes", "普通笔记.md"), "原文", "utf8");
  const adopted = (await readLibrary(fixture.root)).nodes.find((node) => node.title === "普通笔记");
  assert.ok(adopted?.id.startsWith("adopted-"));
  const source = { kind: "note", nodeId: adopted.id, excerpt: "原文", block: 0 };
  assert.equal((await request({ kind: "add-node-question", nodeId: adopted.id, questionId: "one", title: "疑问", source })).ok, true);
  const read = await request({ kind: "read-node-document", nodeId: adopted.id });
  const saved = await request({ kind: "save-node-document", nodeId: adopted.id, hash: read.document.hash, text: "原文\n\n附记" });
  assert.equal(saved.ok, true);
  assert.notEqual(saved.document.nodeId, adopted.id);
  const listed = await request({ kind: "list-node-questions", nodeId: saved.document.nodeId });
  assert.deepEqual(listed.questions[0].source, { ...source, nodeId: saved.document.nodeId });
});

test("concurrent promotion reuses the same prerequisite and deletion touches only the list", async () => {
  const fixture = await makeV3Fixture({ nodes: ["A"] });
  const request = requester(fixture);
  const nodeId = fixture.nodes.A.id;
  const title = "前置 B";
  assert.equal((await request({ kind: "add-node-question", nodeId, questionId: "one", title })).ok, true);
  const promote = () => request({ kind: "add-prerequisite", fromId: nodeId, title, create: true });
  const outcomes = await Promise.all([promote(), promote()]);
  assert.ok(outcomes.every((outcome) => outcome.ok));
  assert.equal(outcomes[0].added.node.id, outcomes[1].added.node.id);
  assert.equal((await request({ kind: "delete-node-question", nodeId, questionId: "one" })).questions.length, 0);
  assert.deepEqual((await readNodeRelations(fixture.root, nodeId)).prerequisites.map((edge) => [edge.fromId, edge.toId]), [[nodeId, outcomes[0].added.node.id]]);
});
