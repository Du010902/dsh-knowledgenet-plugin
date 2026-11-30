/**
 * **两级疑问的共享模型**（用户 2026-11-30 ✓）：
 * 一级 = 疑问的来源上下文（对话轮次 / 笔记 / 文档 ✓），二级 = 具体疑问 ✓。
 *
 * 这里钉住纯函数（不碰磁盘、不碰 DOM ✓），因为后续宿主存储、API、面板、
 * 浏览器测试全都依赖这三件事：
 * 1. **来源怎么校验** ✓（坏来源必须被拒 ✗ —— 否则一级会变成一个点不开的死行 ✓）；
 * 2. **去重键怎么算** ✓（同一轮 / 同一篇笔记 / 同一份文档只能有一个一级 ✓）；
 * 3. **旧数据怎么归** ✓（用户确认："能归的归，旧对话条目放未分组"✓）。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  legacyQuestionGroupSource,
  questionGroupKey,
  QUESTION_GROUP_TITLE_MAX,
  readQuestionGroup,
  readQuestionGroupSource,
} from "../src/shared/node-questions.ts";

describe("一级来源校验", () => {
  it("对话：要会话 + 用户消息 key；seq 可选但必须是整数", () => {
    assert.deepEqual(readQuestionGroupSource({ kind: "chat", sessionId: "s1", messageKey: "user-1" }),
      { kind: "chat", sessionId: "s1", messageKey: "user-1" });
    assert.deepEqual(readQuestionGroupSource({ kind: "chat", sessionId: "s1", messageKey: "user-1", seq: 12 }),
      { kind: "chat", sessionId: "s1", messageKey: "user-1", seq: 12 });
    assert.equal(readQuestionGroupSource({ kind: "chat", messageKey: "user-1" }), undefined, "缺会话 ✗");
    assert.equal(readQuestionGroupSource({ kind: "chat", sessionId: "s1" }), undefined, "缺消息 key ✗");
    assert.equal(readQuestionGroupSource({ kind: "chat", sessionId: "s1", messageKey: "user-1", seq: -1 }), undefined, "负 seq ✗");
    assert.equal(readQuestionGroupSource({ kind: "chat", sessionId: "s1", messageKey: "user-1", seq: 1.5 }), undefined, "非整数 seq ✗");
  });

  it("笔记：只要节点 id（没有会话是正常的 ✓）", () => {
    assert.deepEqual(readQuestionGroupSource({ kind: "note", nodeId: "n1" }), { kind: "note", nodeId: "n1" });
    assert.equal(readQuestionGroupSource({ kind: "note", nodeId: "" }), undefined);
    assert.equal(readQuestionGroupSource({ kind: "note" }), undefined);
  });

  it("文档：库内相对路径 + 会话；不许绝对路径 / 目录穿越", () => {
    assert.deepEqual(readQuestionGroupSource({ kind: "file", sessionId: "s1", path: "资料/报告.txt" }),
      { kind: "file", sessionId: "s1", path: "资料/报告.txt" });
    for (const path of ["C:/x.txt", "a/../b", "/etc/passwd", "a//b", "资料\\报告.txt"]) {
      assert.equal(readQuestionGroupSource({ kind: "file", sessionId: "s1", path }), undefined, `坏路径要拒：${path}`);
    }
    assert.equal(readQuestionGroupSource({ kind: "file", path: "a.txt" }), undefined, "缺会话 ✗");
  });

  it("形状不认识 ⇒ undefined（不抛错 ✓）", () => {
    for (const value of [undefined, null, "chat", 42, {}, { kind: "unknown" }]) {
      assert.equal(readQuestionGroupSource(value), undefined);
    }
  });
});

describe("一级去重键", () => {
  it("同一轮 / 同一篇笔记 / 同一份文档各只有一个 key", () => {
    assert.equal(questionGroupKey({ kind: "chat", sessionId: "s1", messageKey: "u1" }), "turn:s1:u1");
    assert.equal(questionGroupKey({ kind: "chat", sessionId: "s1", messageKey: "u1", seq: 9 }), "turn:s1:u1");
    assert.equal(questionGroupKey({ kind: "chat", sessionId: "s1", messageKey: "u2" }), "turn:s1:u2");
    assert.equal(questionGroupKey({ kind: "note", nodeId: "n1" }), "note:n1");
    assert.equal(questionGroupKey({ kind: "file", sessionId: "s1", path: "a/b.txt" }), "file:s1:a/b.txt");
  });
});

describe("一级记录校验", () => {
  const good = {
    id: "grp-1", key: "turn:s1:u1", title: "为什么除以根号 d？", processed: false,
    source: { kind: "chat", sessionId: "s1", messageKey: "u1" },
  };

  it("合法的一级：标题可以**为空**（旧数据迁移出来的笔记一级没有标题 ✓，读取时用节点名补 ✓）", () => {
    assert.deepEqual(readQuestionGroup(good), good);
    assert.equal(readQuestionGroup({ ...good, title: "" })?.title, "", "空标题允许 ✓");
    assert.equal(readQuestionGroup({ ...good, title: "x".repeat(QUESTION_GROUP_TITLE_MAX) })?.title.length, QUESTION_GROUP_TITLE_MAX);
  });

  it("坏记录一律拒（宿主按「文件损坏」处理 ✓）", () => {
    for (const broken of [
      { ...good, id: "" },
      { ...good, key: "" },
      { ...good, processed: "yes" },
      { ...good, title: "x".repeat(QUESTION_GROUP_TITLE_MAX + 1) },
      { ...good, title: "a\nb" },
      { ...good, source: { kind: "unknown" } },
      { ...good, source: undefined },
    ]) {
      assert.equal(readQuestionGroup(broken), undefined);
    }
  });
});

describe("旧数据迁移规则（用户 2026-11-30 确认）", () => {
  it("笔记 / 文件来源能归就归；旧对话来源**不猜**（放未分组 ✓）", () => {
    assert.deepEqual(
      legacyQuestionGroupSource({ id: "q", title: "t", processed: false, source: { kind: "note", nodeId: "n1", excerpt: "x", block: 0 } }),
      { kind: "note", nodeId: "n1" },
    );
    assert.deepEqual(
      legacyQuestionGroupSource({ id: "q", title: "t", processed: false, source: { kind: "file", sessionId: "s1", path: "a.txt", line: 3 } }),
      { kind: "file", sessionId: "s1", path: "a.txt" },
    );
    assert.equal(
      legacyQuestionGroupSource({ id: "q", title: "t", processed: false, source: { kind: "chat", sessionId: "s1", messageKey: "m1" } }),
      undefined,
      "旧对话条目没有轮次 / 用户消息 ⇒ 不能事后乱猜 ✗",
    );
    assert.equal(legacyQuestionGroupSource({ id: "q", title: "t", processed: false }), undefined, "没有来源 ⇒ 未分组 ✓");
  });
});
