/**
 * 追加语言的词典表（DSH 随安装包发布的 8 种语言里，除基线 `zh` / `en` 之外的 6 门 ✓）。
 *
 * ## 为什么单独放在这里
 *
 * - `zh` / `en` 两本词典住在 `src/client/index.ts` ✓（它们与组件字面兜底同源、且有十几条既有测试
 *   按 `const DICT_ZH` / `const DICT_EN` 去切文本 ✓ ⇒ 不搬动它们 ✗）；
 * - 这 6 门只在这里装载 ✓ ⇒ `index.ts` 只多一行 `...ADDITIONAL_LOCALE_DICTS` ✓，
 *   以后加语言 / 改译文都只碰 `src/client/locales/<id>.ts` ✓。
 *
 * ## 约定（`tests/locales.test.mjs` 逐条守）
 *
 * - 每一门的**键集与 `en` / `zh` 完全一致** ✓（缺键会让那一门冒英文 / 中文 ✓）；
 * - 占位符（`{count}` / `{title}` …）**逐条一致** ✓（写错就显示不出数字 / 名字 ✓）；
 * - 不出现零宽空格 / BOM 这类翻译工具残留 ✓；
 * - 品牌与专有名词保持原样 ✓（`KnowledgeNet` / `DSH` / `Markdown` / `AI` / `Mermaid` / `KaTeX` ✓）。
 */
import { DE } from "./de.ts";
import { ES } from "./es.ts";
import { FR } from "./fr.ts";
import { JA } from "./ja.ts";
import { PT } from "./pt.ts";
import { RU } from "./ru.ts";

/**
 * 追加语言 id 的**固定顺序** ✓（与 DSH `SHIPPED_LOCALE_IDS` 的追加部分一致 ✓）：
 * `en / zh / ja / es / fr / de / ru / pt` ✓。
 */
export const ADDITIONAL_LOCALE_IDS = ["ja", "es", "fr", "de", "ru", "pt"] as const;

/** 追加语言 id ✓ */
export type AdditionalLocaleId = typeof ADDITIONAL_LOCALE_IDS[number];

/** 追加语言 id → 词典 ✓ */
export const ADDITIONAL_LOCALE_DICTS: Record<AdditionalLocaleId, Record<string, string>> = {
  ja: JA,
  es: ES,
  fr: FR,
  de: DE,
  ru: RU,
  pt: PT,
};
