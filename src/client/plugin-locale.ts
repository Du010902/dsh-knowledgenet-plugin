/**
 * **插件自己的翻译函数** ✓（用户实测：英文界面下插件仍然是中文 ✗ ——
 * "当前插件的语言似乎没有跟随系统变化"✓）。
 *
 * ## 为什么不能只靠宿主注入的 `t`
 *
 * 实测：把宿主语言切成**英文**之后，插件芯片仍然显示「图谱」✗，
 * 而我们的英文字典里 **确实** 有 `tabShort: "Graph"` ✓
 * ⇒ 那个 `t` 没能把我们的命名空间解析出来 ✓（注册时机或命名空间没落到组件上 ✓）。
 *
 * ## 做法
 *
 * 自己 `bind` 一次 ✓：`locale.bind(ns)` 返回的函数**在调用时读当前语言** ✓
 * ⇒ 语言切过去之后**下一次渲染**就是新语言 ✓，不需要任何缓存失效 ✓。
 *
 * ## 注册时机（这是之前真正的坑 ✗）
 *
 * 插件可能**先于** locale 服务 apply ✓（`ctx.get("locale")` 那一刻还是 `undefined` ✗）——
 * 旧实现一次失败就 `return undefined` ✗ ⇒ 字典**永远没注册上** ✗ ⇒ 全插件回落到中文字面文案 ✓
 * （英文界面里满屏中文 ✓，正是用户截图 ✓）。
 * 现在改成：**每次取用时补试一次** ✓，直到注册成功 ✓。
 *
 * ## 八种语言（用户 2026-11-30 要求 ✓）
 *
 * DSH 随安装包发布 **8 种**语言（`scripts/shipped-locales.ts` ✓）：
 * `zh / en / ja / es / fr / de / ru / pt` ✓ —— 插件必须一样全 ✓。
 * 所以这里不再写死"中文 / 英文两本字典" ✗：
 *
 * - `dicts` 是**语言 id → 词典**的整张表（`src/client/locales/index.ts` 装 ✓），
 *   按表里的顺序把每一门都注册给宿主 ✓；
 * - 宿主**已声明的地区标签**（`zh-CN` / `pt-BR` ✓）也各补注册一份 ✓
 *   —— 用**主标签**那本词典 ✓（`pt-BR` ⇒ `pt` ✓），不再只认裸 `"en"` / `"zh"` ✗；
 * - 取词回退链固定为**精确 id → 主标签 → `en` → `zh`** ✓，与宿主的"追加语言一律回退英文"一致 ✓
 *   （`addLanguage({ …, fallback: 'en' })` ✓）；拿不到 `active` 时仍然**不硬猜** ✓。
 *
 * 本文件只有纯逻辑 ✓（不碰 DOM / React ✓）⇒ 可以直接单测 ✓。
 */
import { readLocaleId, type LocaleServiceLike } from "./locale-choice.ts";

/** 一个可翻译函数 ✓（`bind` 的返回值 ✓） */
export type PluginTranslate = (key: string) => string;

/** 一门语言的词典 ✓ */
export type PluginLocaleDict = Record<string, string>;

/**
 * 插件自带的全部词典 ✓：语言 id → 词典。
 * 约定：至少含 `zh` 与 `en`（宿主的两门基线语言 ✓）。
 */
export interface PluginLocaleDicts extends Record<string, PluginLocaleDict> {
  zh: PluginLocaleDict;
  en: PluginLocaleDict;
}

/** 宿主 locale 服务里我们用到的那几个方法 ✓（其余与本插件无关 ✓） */
export interface PluginLocaleService extends LocaleServiceLike {
  /** 注册一份字典 ✓ */
  register?(ns: string, locale: string, dict: Record<string, string>): unknown;
  /** 绑定命名空间 ⇒ 一个**在调用时**读当前语言的翻译函数 ✓ */
  bind?(ns: string): PluginTranslate;
  /** 当前快照（`locales` 里是宿主已声明的语言 id ✓） */
  getLocale?(): { active?: string; locales?: ReadonlyArray<{ id?: string }> } | undefined;
}

/** 追加语言回退到的语言（DSH 的语言定义：`fallback: 'en'` ✓） */
const FALLBACK_LOCALE = "en";
/** `en` 也缺席时的最后一本（宿主基线语言另一门 ✓） */
const LAST_RESORT_LOCALE = "zh";

/** 插件登记进来的东西 ✓ */
interface Registration {
  /** 现读服务（**不缓存** ✓ —— 服务可能比插件晚到 ✓） */
  service: () => PluginLocaleService | undefined;
  /** 命名空间 ✓ */
  ns: string;
  /** 全部词典（语言 id → 词典 ✓） */
  dicts: PluginLocaleDicts;
  /** 已经成功注册过的 `(ns, locale)` ✓（重复注册会抛 ✓） */
  done: Set<string>;
  /** 绑定好的翻译函数（拿到 `bind` 之后才有 ✓） */
  bound: PluginTranslate | null;
  /**
   * 上次补注册时宿主声明的语言 id 快照 ✓（`declared.join("|")`）。
   *
   * 用途：`makeTranslator` 每次渲染、每条文案都会调进来 ✓ —— 已经绑好且宿主语言清单没变时
   * 直接返回，不必每次重算注册清单 ✓（清单变了才补注册新语言 ✓）。
   */
  signature: string;
  /**
   * 每门语言注册成功后拿到的**注销函数** ✓。
   *
   * 为什么必须留着（用户实测 2026-11 ✗）：宿主对同一命名空间**重复注册会抛** ✓，
   * 而插件热重载/升级后旧实例注册的字典还留在宿主里 ⇒ 新实例的注册全部失败（被 catch 掉）✓
   * ⇒ **这一版新增的键在宿主字典里永远没有** ⇒ `makeTranslator` 两层都取不到 ⇒ 回落到中文字面 ✓
   * —— 表现就是"新功能那个按钮不跟随语言切换"（用户反馈的原话 ✓）。
   * 所以旧实例的 effect 清理里必须把这些注册撤掉，让新实例能重新注册完整字典 ✓。
   */
  disposers: Map<string, () => void>;
}

let registration: Registration | null = null;

/**
 * 把插件的词典表登记进来 ✓（`apply` 里调一次 ✓）。
 *
 * @param service - 现读宿主 locale 服务的函数 ✓（每次调用都重新取 ✓，不缓存 ✓）。
 * @param ns - 命名空间 ✓。
 * @param dicts - 语言 id → 词典 ✓（`zh` / `en` 必须齐 ✓，其余能多全就多全 ✓）。
 * @returns 注销函数 ✓：撤销这次登记（宿主字典 + 模块状态）✓ ——
 *          插件卸载/热重载时必须由 `ctx.effect` 调它，否则下一次 apply 的字典注册会被宿主拒掉 ✓
 *          （宿主同一命名空间只允许注册一次 ✓，见 {@link Registration.disposers} 的说明 ✓）。
 */
export function attachPluginLocale(
  service: () => PluginLocaleService | undefined,
  ns: string,
  dicts: PluginLocaleDicts,
): () => void {
  const attached: Registration = { service, ns, dicts, done: new Set(), bound: null, signature: "", disposers: new Map() };
  registration = attached;
  return () => {
    if (registration !== attached) return;
    registration = null;
    for (const dispose of attached.disposers.values()) {
      try { dispose(); } catch { /* 注销失败不该拖垮插件卸载 ✓ */ }
    }
    attached.disposers.clear();
    attached.done.clear();
    attached.bound = null;
    attached.signature = "";
  };
}

/**
 * 语言 id 的**主标签** ✓（`zh-CN` ⇒ `zh` / `pt-BR` ⇒ `pt` / `ZH-hans` ⇒ `zh` ✓）。
 * @param id - 语言 / 地区标签 ✓（允许两侧空白与大小写混写 ✓）。
 * @returns 小写主标签；空输入 ⇒ `""` ✓。
 */
export function primaryLocaleId(id: string): string {
  const trimmed = typeof id === "string" ? id.trim().toLowerCase() : "";
  if (trimmed === "") return "";
  const at = trimmed.indexOf("-");
  return at === -1 ? trimmed : trimmed.slice(0, at);
}

/**
 * 语言 id → **这一门语言自己**的词典 ✓：精确 id → 主标签 ✓；没有就是没有 ✗（`null` ✓）。
 *
 * 与 {@link localeDictFor} 的区别：这里**不做** `en` 回退 ✓ ——
 * 注册时把英文字典挂到一门没翻译的语言下只会让宿主的清单多一条假条目 ✗；
 * 宿主自己的语言回退链（`fallback: 'en'` ✓）会把 `it` 这类未支持语言落到英文 ✓。
 *
 * @param dicts - 插件的词典表 ✓。
 * @param id - 语言 / 地区标签 ✓。
 * @returns 该语言自己的词典；没有 ⇒ `null` ✓。
 */
function ownLocaleDict(dicts: PluginLocaleDicts, id: string): PluginLocaleDict | null {
  const value = typeof id === "string" ? id.trim().toLowerCase() : "";
  if (value !== "" && dicts[value] !== undefined) return dicts[value];
  const primary = primaryLocaleId(value);
  return primary !== "" && dicts[primary] !== undefined ? dicts[primary] : null;
}

/**
 * 取值时用的语言 id → 词典 ✓：**精确 id → 主标签 → `en` → `zh`** ✓。
 *
 * @param dicts - 插件的词典表 ✓。
 * @param id - 语言 / 地区标签 ✓。
 * @returns 命中的词典；`dicts` 连 `en` / `zh` 都没有 ⇒ `null` ✓。
 */
export function localeDictFor(
  dicts: PluginLocaleDicts,
  id: string,
): PluginLocaleDict | null {
  return ownLocaleDict(dicts, id) ?? dicts[FALLBACK_LOCALE] ?? dicts[LAST_RESORT_LOCALE] ?? null;
}

/**
 * 该注册的 `(ns, locale)` 清单 ✓：先按词典表把**每一门都注册一遍** ✓，
 * 再把宿主已声明的 id 逐个补上 ✓（`zh-CN` / `pt-BR` 这类地区标签用主标签那本 ✓）。
 *
 * 没翻译的语言（宿主声明了、插件词典里没有）**不注册** ✓ —— 宿主自己的回退链会把它落到英文 ✓。
 *
 * @param declared - 宿主快照里的语言 id ✓。
 * @param dicts - 插件的词典表 ✓。
 * @returns 去重后的 `[locale, dict]` 列表 ✓（顺序稳定：先插件表里的顺序 ✓，再声明顺序 ✓）。
 */
export function localeRegistrations(
  declared: readonly string[],
  dicts: PluginLocaleDicts,
): Array<[string, PluginLocaleDict]> {
  const out: Array<[string, PluginLocaleDict]> = [];
  const seen = new Set<string>();
  const push = (locale: string, dict: PluginLocaleDict): void => {
    if (locale === "" || seen.has(locale)) return;
    seen.add(locale);
    out.push([locale, dict]);
  };
  for (const [locale, dict] of Object.entries(dicts)) push(locale, dict);
  for (const id of declared) {
    const locale = typeof id === "string" ? id.trim() : "";
    if (locale === "") continue;
    const dict = ownLocaleDict(dicts, locale);
    if (dict !== null) push(locale, dict);
  }
  return out;
}

/**
 * 尽量把字典注册上、并拿到翻译函数 ✓（**幂等** ✓，可以每次取用时都调 ✓）。
 *
 * **绑好之后不能提前返回** ✗：宿主后来才声明的新语言（`addLanguage` ✓）也要能补注册 ✓
 * —— 旧实现 `if (bound !== null) return bound;` 永远跳过补注册 ✓，只是这次没撞上 ✓。
 *
 * @returns 翻译函数；服务还没到 / 注册被拒 ⇒ `null` ✓（调用方回落到字面文案 ✓）。
 */
export function pluginTranslate(): PluginTranslate | null {
  const current = registration;
  if (current === null) return null;
  const service = current.service();
  if (service?.register === undefined) return current.bound;
  let declared: string[] = [];
  try {
    declared = (service.getLocale?.()?.locales ?? [])
      .map((item) => (typeof item?.id === "string" ? item.id : ""))
      .filter((id) => id !== "");
  } catch {
    declared = [];
  }
  const signature = declared.join("|");
  if (current.bound !== null && signature === current.signature) return current.bound;
  current.signature = signature;
  for (const [locale, dict] of localeRegistrations(declared, current.dicts)) {
    if (current.done.has(locale)) continue;
    try {
      const dispose = service.register(current.ns, locale, dict);
      current.done.add(locale);
      if (typeof dispose === "function") current.disposers.set(locale, dispose as () => void);
    } catch {
      /* 重名 / 这门外语宿主不认 ✓ ⇒ 跳过这一门 ✓，下次再试 ✓（其它语言继续 ✓） */
    }
  }
  if (current.bound === null && typeof service.bind === "function") {
    try {
      current.bound = service.bind(current.ns);
    } catch {
      current.bound = null;
    }
  }
  return current.bound;
}

/**
 * 宿主当前语言 id ✓（`zh` / `zh-CN` / `ja` …）。
 * @returns 去掉两侧空白后的 id；拿不到 ⇒ `null` ✓（调用方**不硬猜** ✓）。
 */
export function pluginLocaleId(): string | null {
  const current = registration;
  if (current === null) return null;
  /* 判据统一走 `locale-choice.ts`（只认快照的 `active` 字段 ✓，见那里的说明 ✓） */
  return readLocaleId(current.service()) ?? null;
}

/**
 * 取一条插件文案：**宿主 `t` → 插件自己的词典（按宿主当前语言选）→ `null`** ✓。
 *
 * 为什么还要"插件自己的词典"这一层（用户实测 2026-11 ✗）：
 * "学习疑问"这个按钮切到英文后仍然是中文 ✓ —— 根因是**宿主命名空间字典里没有这个新键**：
 * 插件升级/热重载后，旧实例注册的字典仍然占着命名空间 ✓，宿主对重复注册**直接抛** ✓
 * ⇒ 这一版新增的键（学习疑问是随问题功能一起加的新键 ✓）永远进不了宿主字典 ✓。
 * 此时 `makeTranslator` 的两层（宿主 `t`、`pluginTranslate`）**都**走宿主字典 ⇒ 一起失败 ✓
 * ⇒ 回落到中文字面 ✓。所以这里在宿主字典取不到时，直接用**本模块自带的最新词典** ✓
 * （它一定跟这一版代码同源 ✓）。
 *
 * 八语言（2026-11-30 ✓）：选词典走 {@link localeDictFor} ✓
 * （精确 id → 主标签 → `en` ✓）；某门外语缺这个键时**回落到英文** ✓，
 * 不会掉到中文字面 ✗（那样日文界面里会冒出一句中文 ✓）。
 *
 * @param key - 词典键 ✓。
 * @returns 文案；宿主与插件词典都没有（或**拿不到当前语言**）⇒ `null` ✓（调用方再回落到字面文案 ✓）。
 */
export function pluginLocaleText(key: string): string | null {
  const current = registration;
  if (current === null || typeof key !== "string" || key === "") return null;
  const bound = pluginTranslate();
  if (bound !== null) {
    try {
      const text = bound(key);
      if (typeof text === "string" && text !== "" && text !== key) return text;
    } catch {
      /* 宿主的绑定函数抛错 ⇒ 继续用自家词典 ✓ */
    }
  }
  const active = pluginLocaleId();
  /* 拿不到 active 时**不猜**语言 ✓（调用方还有中文字面兜底 ✓） */
  if (active === null) return null;
  const dict = localeDictFor(current.dicts, active);
  if (dict === null) return null;
  const text = dict[key];
  return typeof text === "string" && text !== "" ? text : null;
}

/** 只给测试用：清掉登记状态 ✓ */
export function resetPluginLocaleForTests(): void {
  registration = null;
}
