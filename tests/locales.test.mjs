/**
 * **八语言守门**（用户 2026-11-30："我看到本软件中并不是仅支持中文和英文，
 * 我希望当前插件也支持本软件所支持的所有的语言"✓）。
 *
 * DSH 随安装包发布 8 种语言（`scripts/shipped-locales.ts` ✓）：
 * `en / zh / ja / es / fr / de / ru / pt` ✓ —— 插件的词典、标签页文案、插件元数据都必须是 8 份 ✓。
 *
 * 这条测试守四件事（任何一条破了，用户就会看到"这一门里冒出别的语言"✗）：
 * ① **键集完全一致** ✓（缺键 ⇒ 那门语言回落到英文 / 中文 ✓）；
 * ② **占位符逐条一致** ✓（`{count}` 写错 ⇒ 数字显示不出来 ✓）；
 * ③ **真的翻译了** ✓（非日文不许夹汉字 ✗；日文必须有假名 ✓；不许大段照抄英文 / 中文 ✗）；
 * ④ **插件元数据**（`locale/<id>.json` 的 `meta.title` / `meta.description` ✓）8 份齐全、
 *    格式跟 DSH 的包元数据一致 ✓（我们之前写成顶层 `{title, description}` ✗ ⇒ 宿主读不到 ✓）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const CLIENT = path.join(ROOT, "src", "client");

/** DSH 这一版的 8 门语言 ✓（与 `scripts/shipped-locales.ts` 一致 ✓） */
const LOCALE_IDS = ["zh", "en", "ja", "es", "fr", "de", "ru", "pt"];
/** 追加语言（`src/client/locales/*.ts` ✓）；zh / en 在 `index.ts` 里 ✓ */
const ADDITIONAL = ["ja", "es", "fr", "de", "ru", "pt"];

/** 去掉块注释（词典正文里有分节注释 ✓；值里没有这种写法 ✓） */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** 取 `const NAME ... = {` 到配对的 `}` 之间的正文（跳过字符串里的花括号 ✓） */
function objectBody(source, name) {
  const at = source.indexOf(`const ${name}`);
  if (at === -1) throw new Error(`missing ${name}`);
  const open = source.indexOf("{", at);
  let depth = 0;
  let quote = null;
  let escape = false;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== null) {
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") { quote = char; continue; }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  throw new Error(`unterminated ${name}`);
}

/** 把 `index.ts` 里的中英词典解析出来（含 `...QUESTION_ZH` 展开 ✓） */
function baselineDictionaries() {
  const index = stripComments(readFileSync(path.join(CLIENT, "index.ts"), "utf8"));
  const questions = stripComments(readFileSync(path.join(CLIENT, "node-questions-client.ts"), "utf8"));
  const factory = new Function(`
    const QUESTION_ZH = {${objectBody(questions, "QUESTION_ZH")}};
    const QUESTION_EN = {${objectBody(questions, "QUESTION_EN")}};
    const DICT_ZH = {${objectBody(index, "DICT_ZH")}};
    const DICT_EN = {${objectBody(index, "DICT_EN")}};
    return { DICT_ZH, DICT_EN };
  `);
  return factory();
}

/** 读取一份词典文件（`export const XX: Record<string, string> = {…}` ✓） */
function readLocaleModule(id) {
  const source = readFileSync(path.join(CLIENT, "locales", `${id}.ts`), "utf8");
  const body = objectBody(source, source.match(/export const ([A-Z]+):/)[1]);
  return new Function(`return {${body}};`)();
}

const BASE = baselineDictionaries();
const DICTS = {
  zh: BASE.DICT_ZH,
  en: BASE.DICT_EN,
  ...Object.fromEntries(ADDITIONAL.map((id) => [id, readLocaleModule(id)])),
};

/** 占位符集合（顺序无关 ✓） */
const placeholders = (text) => (text.match(/\{(\w+)\}/g) ?? []).sort().join(",");

describe("八语言词典", () => {
  it("每门语言都与 en 的**键集完全一致** ✓（缺键 / 多键都会红）", () => {
    const canonical = Object.keys(DICTS.en);
    assert.ok(canonical.length > 300, `词典要有足够多的键（现有 ${canonical.length}）✓`);
    for (const id of LOCALE_IDS) {
      const keys = Object.keys(DICTS[id]);
      const missing = canonical.filter((key) => !(key in DICTS[id]));
      const extra = keys.filter((key) => !(key in DICTS.en));
      assert.deepEqual(missing, [], `${id}: 缺这些键（会漏出英文 ✗）`);
      assert.deepEqual(extra, [], `${id}: 多了 en 没有的键 ✗`);
      assert.deepEqual([...keys].sort(), [...canonical].sort(), `${id}: 键集必须与 en 一致 ✓`);
    }
    /* 追加语言是从 en 生成的 ✓ ⇒ 顺序也应一致（方便逐条 review ✓）；zh / en 是历史顺序，不强制 ✓ */
    for (const id of ADDITIONAL) assert.deepEqual(Object.keys(DICTS[id]), canonical, `${id}: 键顺序照 en 排 ✓`);
  });

  it("**占位符逐条一致** ✓（`{count}` / `{title}` … 写错就显示不出数字 / 名字 ✗）", () => {
    for (const id of LOCALE_IDS.filter((locale) => locale !== "en")) {
      const bad = Object.keys(DICTS.en).filter((key) => placeholders(DICTS.en[key]) !== placeholders(DICTS[id][key]));
      assert.deepEqual(bad, [], `${id}: 这些键的占位符与英文不一致 ✗`);
    }
  });

  it("值都不为空、没有零宽字符 / BOM / 回车；多行提示保留同样的换行结构 ✓", () => {
    for (const id of LOCALE_IDS) {
      for (const [key, value] of Object.entries(DICTS[id])) {
        assert.equal(typeof value, "string", `${id}.${key}: 必须是字符串`);
        assert.ok(value.trim() !== "", `${id}.${key}: 不许空`);
        assert.equal(/[\u200b\ufeff]/.test(value), false, `${id}.${key}: 有零宽字符 / BOM ✗`);
        assert.equal(/\r/.test(value), false, `${id}.${key}: 不许有回车 ✗`);
      }
    }
    /* 练习提示那两条本来就是多行（`\n\n我的理解：\n` ✓）⇒ 译文必须保留换行，别压成一行 ✓ */
    for (const key of Object.keys(DICTS.en).filter((name) => DICTS.en[name].includes("\n"))) {
      for (const id of ADDITIONAL) {
        assert.ok(DICTS[id][key].includes("\n"), `${id}.${key}: 多行提示丢了换行 ✗`);
      }
    }
  });

  it("**真的翻译了** ✓（非日文不许夹汉字 / 日文必须有假名 / 不许大段照抄 ✓）", () => {
    const han = /[\u4e00-\u9fff]/u;
    const kana = /[\u3040-\u30ff]/u;
    for (const id of ADDITIONAL) {
      const values = Object.values(DICTS[id]);
      const untranslated = Object.keys(DICTS.en).filter((key) => DICTS[id][key] === DICTS.en[key]);
      const sameAsZh = Object.keys(DICTS.zh).filter((key) => DICTS[id][key] === DICTS.zh[key]);
      assert.ok(untranslated.length <= 8, `${id}: 这些键与英文一模一样，疑似没翻 ✗：${untranslated.slice(0, 8).join(", ")}`);
      assert.ok(sameAsZh.length <= 8, `${id}: 这些键与中文一模一样，疑似没翻 ✗：${sameAsZh.slice(0, 8).join(", ")}`);
      if (id === "ja") {
        const withKana = values.filter((value) => kana.test(value)).length;
        assert.ok(withKana >= values.length * 0.5, `日文里带假名的文案太少（${withKana}/${values.length}）✗`);
      } else {
        const withHan = Object.keys(DICTS[id]).filter((key) => han.test(DICTS[id][key]));
        assert.deepEqual(withHan, [], `${id}: 这些键里夹了中文 ✗`);
      }
    }
  });

  it("**新增的 8 语言专属键**每门都在 ✓（划词浮条 / 提案面板 / 编辑器提示 / 图片错误 / 两级疑问）", () => {
    for (const key of [
      "selMulti", "selSelected", "selDone", "selRecommended", "selSearchHint", "selSearching",
      "selConfirm", "selAdded", "selFailed", "selSearchLabel", "panelDescription",
      "planCreateAll", "planCreateSelected", "planCreatedPart", "planReusedPart", "planFailedPart",
      "planNoChange", "planApplyFailed", "planUndoFailed", "planItemCount",
      "unsupportedLatexFence", "unsupportedRawHtml", "unsupportedDirective", "unsupportedTemplate",
      "unsupportedFootnoteDef", "unsupportedFootnoteRef", "unsupportedRefLink", "unsupportedLatexMacro",
      "imageTooLarge", "imageNotImage",
      "questionGroupTurn", "questionGroupNote", "questionGroupFile", "questionGroupProgress",
      "questionGroupProcessedTurn", "questionReviewTurn", "questionUngrouped", "questionGroupEmpty",
      "questionGroupDelete", "questionGroupDeleteMessage", "questionParentTitle", "questionParentHint",
    ]) {
      for (const id of LOCALE_IDS) assert.ok(key in DICTS[id], `${id}: 缺键 ${key} ✗`);
    }
  });
});

describe("插件元数据：8 份 locale JSON ✓", () => {
  /** 读一份元数据文件 ✓（格式：`{"meta": {"title", "description"}}` ✓，与 DSH 包元数据一致 ✓） */
  function readMeta(id) {
    const file = path.join(ROOT, "locale", `${id}.json`);
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(typeof parsed.meta === "object" && parsed.meta !== null, `${id}: 必须是 {"meta": {…}} 格式 ✓`);
    return parsed.meta;
  }

  it("8 门都有 title + description，且 title 是品牌名 KnowledgeNet ✓", () => {
    for (const id of LOCALE_IDS) {
      const meta = readMeta(id);
      assert.equal(meta.title, "KnowledgeNet", `${id}: 标题是品牌名，不翻译 ✓`);
      assert.equal(typeof meta.description, "string", `${id}: 要有 meta.description ✓`);
      assert.ok(meta.description.trim().length > 10, `${id}: 描述不能太短 ✓`);
      assert.match(meta.description, /[.!?。！？]$/u, `${id}: 描述要以句末标点结束 ✓（DSH 的元数据校验也是这么要求 ✓）`);
    }
  });

  it("描述是**真的翻译**：各不相同、且与中英原文不同 ✓", () => {
    const descriptions = new Map(LOCALE_IDS.map((id) => [id, readMeta(id).description]));
    for (const id of ADDITIONAL) {
      assert.notEqual(descriptions.get(id), descriptions.get("en"), `${id}: 与英文描述一模一样 ✗`);
      assert.notEqual(descriptions.get(id), descriptions.get("zh"), `${id}: 与中文描述一模一样 ✗`);
    }
    assert.equal(new Set(descriptions.values()).size, LOCALE_IDS.length, "8 门语言的描述必须各不相同 ✓");
  });
});
