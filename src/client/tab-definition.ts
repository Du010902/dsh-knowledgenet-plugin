/**
 * 右侧栏 tab type 的定义（纯数据，不依赖 React/JSX，方便单测）。
 *
 * 契约见 docs/subsystems/sidebar-right.md §「Tab-type registration」；
 * 字段形状对着 shipped 的 `ui-sidebar-files/src/client/definition.tsx` 抄：
 * **`guide` 是数组**，每条必须带 `id`（注册时会校验条目 id 唯一），`order` 决定在「开始」页的次序。
 * 写错这里不会崩，只会“什么都没出现”——所以单独抽出来并由测试钉住形状。
 *
 * ## 语言（2026-11-30 八语言支持 ✓）
 *
 * 标签芯片 / 入口卡片的文案**不在这个文件里写死** ✗ —— 它们是词典键
 * `tabShort`（芯片短名 ✓）/ `panel`（卡片全名 ✓）/ `panelDescription`（卡片说明 ✓）。
 * 宿主**每次要用时才调** `title()` / `description()` ✓，所以传进来的 `localize`
 * 可以是"现读当前语言"的函数 ✓ ⇒ 切语言后重开标签就是新语言 ✓，不需要重注册 ✓。
 */
import { PANEL_ID } from "../shared/routes.ts";
import { pluginLocaleText } from "./plugin-locale.ts";

/** `openTab(kind)` 用它点名；也是「开始」页卡片打开的那个页面 */
export const GRAPH_TAB_KIND = PANEL_ID;
/** 注册身份：同时是 `sidebar.right.pane.tab` 槽位的 key */
export const GRAPH_TAB_ID = PANEL_ID;
/** 「开始」页里入口卡片的位置（shipped 的卡片是 10/20/30 量级，这里排在其后） */
export const GRAPH_GUIDE_ORDER = 40;
/** 卡片条目自身的 id（在提供者内唯一） */
export const GRAPH_GUIDE_ENTRY_ID = "graph";

/**
 * 词典取不到时的**中文字面兜底** ✓（插件一定有中文 ✓；只在这三条上兜 ✓）。
 * 英文 / 其它语言都在词典里 ✓（`src/client/index.ts` + `src/client/locales/*.ts` ✓）。
 */
const LITERAL: Record<string, string> = {
  tabShort: "图谱",
  panel: "知识库图谱",
  panelDescription: "在右侧栏里看知识库的知识地图与空间视图",
};

/**
 * 标签芯片 / 入口卡片的取词函数 ✓：宿主语言现读 ✓，找不到再退中文字面 ✓。
 * @param key - 词典键（`tabShort` / `panel` / `panelDescription` ✓）。
 * @returns 这一版语言下的文案 ✓。
 */
export function graphTabText(key: string): string {
  return pluginLocaleText(key) ?? LITERAL[key] ?? key;
}

/** 只取用到的那一个方法，避免依赖 ui-sidebar-right 的类型声明 */
export interface SidebarRightNavigation {
  openTabIn?(sessionId: string, kind: string, options?: unknown): void;
}

/**
 * 入口卡片的 `inject` face：由注册处绑定一个「打开我的标签页」的回调。
 *
 * 为什么不让组件自己点开：`useTabInfo()` 是 React hook，**只能在渲染期调用**；
 * 在点击回调里调会抛 `Invalid hook call`，而这种异常很容易被 catch 吞掉 → 表现成
 * 「点了没反应」（实测踩到）。服务这条路不依赖 hook，作为主路径更稳。
 *
 * @param sessionId - 插槽框架给会话作用域注入的会话 id。
 * @param navigation - `ctx.sidebarRight`（拿不到时，返回的回调只会答"打不开"）。
 * @returns 组件收到的 props 片段。
 */
export function guideEntryInject(
  sessionId: string,
  navigation: SidebarRightNavigation | undefined,
): { openGraph: (kind: string) => boolean } {
  return {
    openGraph: (kind: string): boolean => {
      if (typeof navigation?.openTabIn !== "function") return false;
      try {
        navigation.openTabIn(sessionId, kind, { replaceTab: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export interface GraphTabDefinition {
  id: string;
  kind: string;
  priority: "extension";
  keepMounted: boolean;
  title: () => string;
  /** 标签/菜单里的图标组件（宿主用它在 + 菜单与指南卡片里渲染条目） */
  icon?: unknown;
  guide: Array<{
    id: string;
    order: number;
    title: () => string;
    description: () => string;
    icon?: unknown;
  }>;
}

/**
 * 组装 tab type 定义 ✓。
 *
 * @param localize - 词典取词函数 ✓（默认 {@link graphTabText}：现读宿主语言 + 中文兜底 ✓）。
 *                   传函数而不是布尔"是不是英文" ✓：八种语言都能翻 ✓，而且宿主**调用时**才取值 ⇒
 *                   语言切换后下一次调用就是新语言 ✓。
 * @param icon - 标签图标 ✓（芯片与「开始」页卡片共用同一个 ✓）。
 */
export function graphTabDefinition(
  localize: (key: string) => string = graphTabText,
  icon?: unknown,
): GraphTabDefinition {
  /*
   * **两个名字，用途不同**（照抄宿主「文件 / 工作区文件」那套）：
   * - 标签芯片要**短**（"图谱"）—— 芯片是窄条，全名会把别的标签挤掉 ✗；
   * - 「开始」页入口卡片用**全名**（"知识库图谱"）—— 那里有整行宽度，写清楚更好 ✓。
   * 宿主那边：`definition.title` 是"打开标签时记进 layout 记录的芯片文字"，`guide[].title` 才是卡片标题
   * （`ui-sidebar-files` 就是 `type.label`= 文件 与 `guide.title`= 工作区文件 两份）✓。
   */
  return {
    id: GRAPH_TAB_ID,
    kind: GRAPH_TAB_KIND,
    priority: "extension",
    /*
     * **切走标签页就卸载**（不再 keepMounted）。
     *
     * 代价：切回来会重建场景与面板内状态（相机回默认视角，可用「重新整理」重排；
     * 聚焦节点、提案勾选会重置）。收益：切走后立刻停止三维 requestAnimationFrame 与取数 ✓。
     *
     * 注意：这一条**只覆盖"切换标签页"** ✗ —— DSH 在**侧栏收起**时仍可能保留选中标签的挂载
     * （代码审查指出 ✓）。那种情况由面板内部的 IntersectionObserver 可见性门禁兜住 ✓
     * （不可见时不取数、不渲染三维 ⇒ rAF 一起停 ✓）。
     */
    keepMounted: false,
    // 标签芯片的文字：在打开时被捕获一次（**短名** ✓）；每一版语言都从词典取 ✓
    title: () => localize("tabShort"),
    ...(icon === undefined ? {} : { icon }),
    // 「开始」页上的入口卡片（数组！每条要 id）—— 这里用**全名** ✓
    guide: [{
      id: GRAPH_GUIDE_ENTRY_ID,
      order: GRAPH_GUIDE_ORDER,
      title: () => localize("panel"),
      description: () => localize("panelDescription"),
      /*
       * **同一个字形也要给卡片**（用户要求标签页与「开始」页图标一致 ✓）。
       * 宿主的逻辑是 `entry.icon ?? CubeGlyph`（`GuideBody.tsx:54`）—— 不给就回落到
       * 那个灰色的占位立方体，两处看起来就不是同一个东西 ✗（实测截图就是这样）。
       */
      ...(icon === undefined ? {} : { icon }),
    }],
  };
}
