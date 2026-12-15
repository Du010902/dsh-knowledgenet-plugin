import { patchLatexInlineTooltip } from "./scripts/latex-inline-tooltip-patch.mjs";
import { patchCrepeBlockMenu } from "./scripts/slash-menu-patch.mjs";
import { patchSpaceVisuals } from "./scripts/space-visual-patch.mjs";
import { patchCodeBlockPreview } from "./scripts/code-block-preview-patch.mjs";
import { patchFlatLayoutCore, patchFlatTopology } from "./scripts/space-flat-patch.mjs";
/**
 * 构建四个产物：
 * - `index.js`   Host 半（Node ESM；内联 vendor 的 v2 引擎，external 只有宿主包与 Node 内建）
 * - `client.js`  Client 半（浏览器 CJS → DSH 的 `window.__ModuleLoader__.load({...})` 工厂形态）
 * - `client.mermaid.js`  按需加载的 Mermaid 运行时（浏览器 IIFE + minify；不进 client.js ✓）
 * - 布局 Worker 源码（内联进 client.js 的 Blob Worker ✓）
 *
 * 四个刻意的约束：
 * 1. **自包含**：构建结束会断言没有任何输入模块来自项目源码（`../src/**`）；
 *    第三方 npm 包（three / d3-force-3d）允许，因为它们被**内联进产物**，运行时不依赖它们。
 * 2. **上游副本保持字节一致**：3D 布局 Worker 那条 Vite 专用分支
 *    （`new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })`）
 *    在插件里必须换成 Blob Worker，但**不修改上游副本**——这里用一个只替换那一个表达式的
 *    转换插件，并且表达式一旦变化就直接构建失败（比复制一份 overlay 更安全：不会悄悄偏离）。
 * 3. **打包器来自项目已有依赖**：vite 8 自带 rolldown，不额外安装任何东西；
 *    找不到时给出可操作的错误，而不是静默降级。
 * 4. **客户端包装照抄仓内预设**（packages/client/tsdown.client.ts:618-624 的
 *    banner/intro/footer），React 等基线模块保持 external，由宿主模块表提供。
 *
 * 用法：node build.mjs
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { readdir, readFile, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { patchAnchorSpacing } from "./scripts/layout-anchor-patch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = HERE;
/**
 * 构建只从「父项目」取一样东西：`node_modules/.pnpm` 下的 rolldown（打包器）。
 * 插件从 `<项目>/dsh-plugin` 独立成仓库后，父目录不再是项目 ⇒ 用 `KN_PROJECT` 显式指定：
 *   $env:KN_PROJECT='D:\资料\file_useless\test\KnowledgeNet'; node build.mjs
 */
const PROJECT = path.resolve(process.env.KN_PROJECT ?? path.join(HERE, ".."));
const UPSTREAM = path.join(PLUGIN, "src/vendor/upstream");

const HOST_ENTRY = path.join(PLUGIN, "src/host/index.ts");
const CLIENT_ENTRY = path.join(PLUGIN, "src/client/index.ts");
const WORKER_ENTRY = path.join(UPSTREAM, "graph3d/layout.worker.ts");
/** 按需加载的 Mermaid 运行时入口（单独 IIFE；不进 client.js ✓） */
const MERMAID_RUNTIME_ENTRY = path.join(PLUGIN, "src/client/mermaid-runtime-entry.ts");
const PACKAGE_NAME = "@local/dsh-knowledgenet";

/** 上游 layoutClient.ts 里那条 Vite 专用 worker 构造表达式（补丁点） */
const WORKER_CONSTRUCT =
  'new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })';

/** 上游 navigation.ts 里那处欧拉角拖拽 + 俯仰限位（补丁点）：改成四元数 trackball */
const PITCH_CLAMP = [
  "    this.camera.angle -= dx * 0.006;",
  "    this.camera.pitch = clampPitch(this.camera.pitch + dy * 0.006);",
].join("\n");
/** 替换成绕"当前屏幕轴"旋转（任何方向都连续，没有上下限） */
const TRACKBALL_CALL =
  "    knTrackballStep(this.camera as unknown as never, dx * 0.006, dy * 0.006);";

/** 上游 camera.ts 的环绕基向量（补丁点）：有自由姿态时直接由四元数给出，避开天顶奇点 */
const ORBIT_BASIS_HEAD = [
  "export function orbitBasis(state: CameraState): CameraBasis {",
  "  const cosPitch = Math.cos(state.pitch);",
].join("\n");
const ORBIT_BASIS_PATCHED = [
  "export function orbitBasis(state: CameraState): CameraBasis {",
  "  const free = (state as unknown as { q?: unknown }).q;",
  "  if (free !== undefined && free !== null) {",
  "    return knFreeBasis(state as unknown as never, state.target as unknown as never) as unknown as CameraBasis;",
  "  }",
  "  const cosPitch = Math.cos(state.pitch);",
].join("\n");

/**
 * 选中时沿用原诊断事件。强调边从背景几何中剔除，所以其 baseAlpha 始终为 0。
 * 背景线与强调线的缓冲区由 patchSpaceVisuals 分别维护。
 */
const SELECTION_NEEDLE = [
  "    this.relatedEdges = relatedEdges;",
  "    this.syncArrowPool(relatedEdges.length);",
].join("\n");
const SELECTION_PATCHED = [
  "    this.relatedEdges = relatedEdges;",
  "    this.syncArrowPool(relatedEdges.length);",
  "    try {",
  "      if (typeof window !== \"undefined\") {",
  "        const __ids = this.graph?.ids ?? [];",
  "        const __idOf = (i) => __ids[i] ?? String(i);",
  "        const __edgeList = this.graph?.edges ?? [];",
  "        const __activeColors = this.activeColors;",
  "        const __round = (rgb) => rgb ? [Number(rgb[0].toFixed(4)), Number(rgb[1].toFixed(4)), Number(rgb[2].toFixed(4))] : null;",
  "        const __detail = relatedEdges.map((pair, i) => {",
  "          const rgb = __activeColors ? [__activeColors[i * 6], __activeColors[i * 6 + 1], __activeColors[i * 6 + 2]] : null;",
  "          return { from: __idOf(pair[0]).slice(0, 8), to: __idOf(pair[1]).slice(0, 8), baseAlpha: 0, activeRgb: __round(rgb) };",
  "        });",
  "        window.dispatchEvent(new CustomEvent(\"knowledgenet:selection\", { detail: {",
  "          selected: selected === null ? null : __idOf(selected).slice(0, 8),",
  "          engineEdges: __edgeList.length,",
  "          paletteEdge: __round(this.palette.edgeRgb),",
  "          paletteActive: __round(this.palette.edgeActiveRgb),",
  "          paletteAccent: __round(this.palette.accentRgb),",
  "          lineVertexColors: this.activeMaterial?.vertexColors === true,",
  "          baseVertexColors: this.edgeMaterial?.vertexColors === true,",
  "          activeVisible: this.activeEdges?.visible === true,",
  "          activeCount: this.activeEdges?.geometry?.instanceCount ?? null,",
  "          arrows: this.arrowPool?.length ?? null,",
  "          edges: __detail,",
  "        } }));",
  "      }",
  "    } catch (error) {",
  "      /* 诊断失败绝不能影响渲染 */",
  "    }",
].join("\n");

/**
 * 上游 renderer.ts 的强调层颜色记忆化（补丁点）——**上游 bug**：
 *
 * ```ts
 * const colorKey = `${accent[0]},${accent[1]},${accent[2]}`;
 * if (this.activeColorKey !== colorKey) { …按当时的 length 写逐实例颜色… }
 * ```
 * key 里没有 `length`：第一次只有 1 条相关边时写过颜色，之后强调集合涨到 4 条，
 * 颜色没变 → 这段循环被跳过 → 新增实例保持缓冲初始值 `[0,0,0]`（黑）。
 * 实测：4 条相关边里 1 条是正确强调色、3 条是黑色，正是用户看到的"有的青有的黑"。
 *
 * 修法：把 `length` 并进 key（每实例颜色相同，按条数失效足够）。
 */
const ACTIVE_COLOR_KEY_NEEDLE = "    const colorKey = `${accent[0]},${accent[1]},${accent[2]}`;";
const ACTIVE_COLOR_KEY_PATCHED = "    const colorKey = `${accent[0]},${accent[1]},${accent[2]},${length}`;";

/**
 * 强调色（与选中节点相关的边 + 它们的箭头）按**主题**取色：
 * - 深色背景使用浅蓝，浅色背景使用更沉稳的蓝色。
 * 上游 `edgeActiveRgb` 取 `--accent`（青绿 #24786b），与正常边色（灰绿 ≈ #849995）在小线宽下
 * 不易区分；箭头原本也直接用 `--accent`，所以一并改成同一颜色，避免"线一个色、箭头另一个色"。
 *
 * 想微调只改这两个数组的 0..1 分量（红、绿、蓝）：
 * 更浅 → 三个都抬；更饱和 → 压红、抬蓝；偏青 → 压红、抬绿蓝。
 */
const EMPHASIS_RGB_NEEDLE = '  edgeActiveRgb: parseColor(css("--accent"), "#24786b"),';
const EMPHASIS_RGB_PATCHED =
  "  edgeActiveRgb: isDark ? [0.47, 0.72, 1.0] : [0.19, 0.40, 0.79],";
const ARROW_CREATE_NEEDLE =
  "    this.arrowMaterial = new MeshBasicMaterial({ color: toColor(palette.accentRgb) });";
const ARROW_CREATE_PATCHED =
  "    this.arrowMaterial = new MeshBasicMaterial({ color: toColor(palette.edgeActiveRgb) });";
const ARROW_REFRESH_NEEDLE = "    this.arrowMaterial.color.copy(toColor(palette.accentRgb));";
const ARROW_REFRESH_PATCHED = "    this.arrowMaterial.color.copy(toColor(this.palette.edgeActiveRgb));";

/** 强调线与箭头使用同一色调，宽度用 CSS 像素计算。 */

/** 星尘是装饰性微粒：用户要求不自绘装饰，直接关掉（0 个点等于不渲染） */
const DUST_NEEDLE = "const DUST_COUNT = 95;";
const DUST_PATCHED = "const DUST_COUNT = 0;";
const ACTIVE_WIDTH_NEEDLE = "const ACTIVE_LINE_WIDTH = 2;";
const ACTIVE_WIDTH_PATCHED = "const ACTIVE_LINE_WIDTH = 1.55;";

/*
 * 节点大小（用户要求）：
 * - **统一尺寸**：原来按连接数加权（hub ≤ 1.5×）且根节点 ×1.22 ⇒ 大小不一致；
 *   普通节点一律等大，选中节点略微放大，并由既有光圈区分；
 * - **整体调小**：屏幕半径上限 22px 太大（直径 44px）⇒ 绘制固定为 6px，选中时 6.72px。
 */
const NODE_SIZE_NEEDLE = [
  "    const hub = 1 + Math.min(0.5, 0.055 * Math.log2(1 + degree));",
  "    const root = ids[i] === rootId ? 1.22 : 1;",
  "    radius[i] = baseRadius * hub * root;",
].join("\n");
const NODE_SIZE_PATCHED = [
  "    // 等大：大小不再暗示「枢纽/根」（用户要求），选中靠光圈区分",
  "    const hub = 1;",
  "    const root = 1;",
  "    radius[i] = baseRadius * hub * root;",
].join("\n");
const NODE_PIXELS_NEEDLE = [
  "export const NODE_MIN_PIXELS = 2.6;",
  "export const NODE_MAX_PIXELS = 22;",
].join("\n");
const NODE_PIXELS_PATCHED = [
  "export const NODE_MIN_PIXELS = 2;",
  "export const NODE_MAX_PIXELS = 13;",
].join("\n");

/*
 * **布局收拢**（用户反馈：新建的孤立节点离得太远 ✗）。
 *
 * 上游默认：`centering: 0.02`（居中很弱）+ `chargeStrength: 90`（斥力较强）
 * ⇒ 没有连线的节点会被一路推开、落在大老远 ✓（截图：两个相连节点在中间，孤立节点在很远处 ✓）。
 * 这里只动这两个参数：居中加强、斥力减半 ⇒ 整体更聚拢，孤立节点也落在附近 ✓；
 * **不动**边界/碰撞等参数（那会在大图上带来挤压风险 ✗）。
 */
const LAYOUT_TIGHTEN_NEEDLE = [
  "  centering: 0.02,",
  "  chargeStrength: 90,",
].join("\n");
const LAYOUT_TIGHTEN_PATCHED = [
  "  centering: 0.08,",
  "  chargeStrength: 45,",
].join("\n");

/*
 * **节点屏幕半径固定**（用户要求：看起来一样大）。
 *
 * 只统一"世界半径"不够 ✗：屏幕半径 = 世界半径 × **投影缩放**，而投影缩放随节点离相机远近变化
 * ⇒ 靠前的节点看起来就是更大（再加光圈又大一档）—— 实测反馈"这俩还是不一样大" ✓。
 * 所以直接固定绘制半径：远近与缩放都不再改变大小；命中半径用的是同一个 `node.radius` ⇒ 也统一 ✓。
 */
const NODE_SCREEN_RADIUS_NEEDLE = [
  "    const radius = projected",
  "      ? clamp(radii[i]! * projected.scale, NODE_MIN_PIXELS, NODE_MAX_PIXELS)",
  "      : 0;",
].join("\n");
const NODE_SCREEN_RADIUS_PATCHED = [
  "    // 与绘制层一致的固定屏幕半径",
  "    const radius = projected",
  "      ? 6",
  "      : 0;",
].join("\n");

/*
 * 选中光圈：**保持收敛后的紧凑样式**（用户确认不用恢复原样 ✓）。
 * 上游是"外环 +9px / 辉光 +5px" ⇒ 节点半径约 7px 时视觉宽差近 2.3 倍 ✗；
 * 现在外环 +4px、辉光 +2px ⇒ 仍能一眼看出"选中"，但不再把节点衬得很大 ✓。
 */
const RING_NEEDLE = [
  "const RING_OUTER_OFFSET = 9;",
  "const RING_OUTER_HALF = 0.7;",
  "const RING_OUTER_ALPHA = 0.25;",
  "const RING_GLOW_OFFSET = 5;",
  "const RING_GLOW_HALF = 2.5;",
].join("\n");
const RING_PATCHED = [
  "const RING_OUTER_OFFSET = 4;",
  "const RING_OUTER_HALF = 0.78;",
  "const RING_OUTER_ALPHA = 0.85;",
  "const RING_GLOW_OFFSET = 2;",
  "const RING_GLOW_HALF = 1.75;",
].join("\n");

/*
 * **选中/悬停的放大系数**（用户反馈："选中某个节点时会让它变得很大" ✓）。
 *
 * 上游：选中 ×1.35、悬停 ×1.16 ⇒ 再加上外扩 9px 的光环，视觉上大得离谱 ✗。
 * 现在：选中 ×1.12（能看出"大了一点"，但不再夸张 ✓）、悬停 ×1.06 ✓。
 * 注意这两行在 renderer.ts 里，与节点半径（camera.ts）是**两套**逻辑 ⇒ 必须分别补 ✓。
 */
const SELECT_SCALE_NEEDLE = [
  "const SELECTED_SCALE = 1.35;",
  "const HOVER_SCALE = 1.16;",
].join("\n");
const SELECT_SCALE_PATCHED = [
  "const SELECTED_SCALE = 1.12;",
  "const HOVER_SCALE = 1;",
].join("\n");

/** 补丁注入的辅助模块（插件自己的实现，与上游副本无关） */
const TRACKBALL_IMPORT =  'import { freeBasis as knFreeBasis, trackballStep as knTrackballStep } from "../../../client/trackball.ts";\n';

/**
 * `engine.ts` 的导航入口（补丁点）：把上游 `SpaceNavigation` 换成插件自有的
 * **内部导航控制器**（固定球心 C + 相机位置 P + 视角 Q + 图谱旋转 S，
 * 见 `design/knowledgenet-interior-navigation.md` 与 `src/client/interior-controller.ts`）。
 *
 * 只换实现、不换接口：`camera` / `basis()` / `command()` / `fitAll()` / `setFrameContext()` /
 * `update()` / `cancelPointer()` / `dispose()` 全部照旧，引擎侧一行都不用改 ✓。
 * 拖动（抓取点投影约束求解）等相机逻辑都在控制器里，
 * 所以上游 `navigation.ts` 的滚轮/按下补丁**已经全部移除** ✓
 * （`ContextHit` 仍从上游取，但那只是类型，编译期就擦除了 ✓）。
 */
const NAV_IMPORT_NEEDLE = 'import { SpaceNavigation, type ContextHit } from "./navigation.ts";';
const NAV_IMPORT_PATCHED = [
  'import { type ContextHit } from "./navigation.ts";',
  'import { InteriorNavigation as SpaceNavigation } from "../../../client/interior-controller.ts";',
  'import { isFlatGraph as knIsFlatGraph } from "../../../client/space-flat.ts";',
].join("\n");

/** 视图缓存（按库身份分区）的导入：与上面那条导入一起注入 ✓ */
const VIEW_CACHE_IMPORT = 'import { cachedView as knCachedView, storeView as knStoreView } from "../../../client/view-cache.ts";';

/**
 * `engine.ts` 的**平面模式**接线（补丁点，用户 2026-11-11 要求）。
 *
 * 节点数 ≤ `SPACE_FLAT_MAX_NODES`（见 `src/client/space-flat.ts`，补丁里不写死数字 ✗）时：
 * - `syncGraph()`：按节点数设置 `knFlat`，并把开关交给导航控制器
 *   （相机与输入的唯一所有者是控制器，引擎不自己动相机 ✓）；
 * - `startLayout()`：布局参数带上 `flat: true`（Worker 只在 x/y 上迭代、z 恒为 0 ✓）；
 *   **跳过布局缓存**（旧坐标可能来自 3D 视图，压平后节点会互相重叠 ✗）；
 * - **结算后始终自动取景**：平面模式不能旋转，球心/距离应当跟着当前图的几何走 ✓
 *   （否则恢复出来的缓存相机可能对着另一张图 ✗）。
 *
 * 为什么阈值要走 `knIsFlatGraph`：与控制器、单测共用同一份定义 ⇒ 不会出现
 * 「控制器按 ≤3 切平面、引擎按 ≤2 排布局」这种漂移 ✗。
 */
const FLAT_SYNC_NEEDLE = [
  "    this.graph = graph;",
  "    if (structureChanged) {",
].join("\n");
const FLAT_SYNC_PATCHED = [
  "    this.graph = graph;",
  "    /*",
  "     * 平面模式（节点数 ≤ SPACE_FLAT_MAX_NODES）：布局压到 z=0 平面、相机固定正面、",
  "     * 拖动不再旋转图谱 ✓。阈值与控制器共用 `src/client/space-flat.ts` ✓。",
  "     */",
  "    const knFlat = knIsFlatGraph(graph.ids.length);",
  "    if (knFlat !== this.knFlat) {",
  "      this.knFlat = knFlat;",
  "      this.navigation.setFlat(knFlat);",
  "    }",
  "    if (structureChanged) {",
].join("\n");

const FLAT_LAYOUT_HEAD_NEEDLE = [
  "  private startLayout(graph: SpaceGraph): void {",
  "    const count = graph.ids.length;",
].join("\n");
const FLAT_LAYOUT_HEAD_PATCHED = [
  "  private startLayout(graph: SpaceGraph): void {",
  "    const count = graph.ids.length;",
  "    /* 平面模式：布局参数带 flat（Worker 只在 x/y 上迭代、z 恒为 0 ✓） */",
  "    const knParams = this.knFlat ? { ...DEFAULT_LAYOUT_PARAMS, flat: true } : DEFAULT_LAYOUT_PARAMS;",
].join("\n");

/**
 * `startLayout()` 里必须换成「平面参数 / 跳过缓存 / 强制取景」的调用点 ✓。
 *
 * 注意顺序：这批替换要在 `LAYOUT_KEY_SUBSTITUTIONS` **之前**跑 ——
 * 后者会把 `alignedCachedPositions(graph.ids)` 补成带身份的调用，
 * 这里的 needle 用的是带缓存分支的原文 ✓。
 */
const FLAT_SUBSTITUTIONS = [
  [
    "const initial = initialPositions(topology, DEFAULT_LAYOUT_PARAMS);",
    "const initial = initialPositions(topology, knParams);",
  ],
  [
    "const cached = isLayoutCacheUsable(graph.ids) ? alignedCachedPositions(graph.ids) : null;",
    "/* 平面模式跳过布局缓存：旧坐标可能来自 3D 视图，压平后会互相重叠 ✗ */\n"
    + "    const cached = this.knFlat ? null : isLayoutCacheUsable(graph.ids) ? alignedCachedPositions(graph.ids) : null;",
  ],
  [
    "        params: DEFAULT_LAYOUT_PARAMS,",
    "        params: knParams,",
  ],
  [
    "    this.autoFit = !this.cameraRestored;",
    "    /* 平面模式不能旋转 ⇒ 结算后总要按当前几何重新取景（缓存相机可能对着旧图 ✓） */\n"
    + "    this.autoFit = !this.cameraRestored || this.knFlat;",
  ],
];

/**
 * `GraphUniverse.tsx`：把库身份从插件**显式**接过来、交给引擎（补丁点）✓
 * 这样身份不再依赖"渲染期设的全局变量"，A 的引擎绝不会绑到 B 上 ✗。
 *
 * 注意：这个组件的 props 是**解构形参** ✗ —— 作用域里**没有** `props` 这个变量，
 * 所以必须同时改解构列表并使用 `libraryKey`，不能写 `props.libraryKey`。
 * （踩过：写成 `props.libraryKey` ⇒ 引擎构造抛 `ReferenceError: props is not defined`
 *  ⇒ 被上游 try/catch 兜住 ⇒ 面板显示成「三维绘制已中断」，看起来像 GPU 丢了上下文 ✗。）
 */
const UNIVERSE_PROPS_NEEDLE = "  /** 「重新整理布局」指令：数值变一次执行一次（不是相机命令，相机保持不动） */\n  relayoutToken: number;";
const UNIVERSE_PROPS_PATCHED = [
  "  spaceT: SpaceTranslator;",
  "  /** 「重新整理布局」指令：数值变一次执行一次（不是相机命令，相机保持不动） */",
  "  relayoutToken: number;",
  "  /**",
  "   * 知识库身份（插件显式传入）。",
  "   * 视图/布局缓存都按它分区，引擎构造时绑定到实例 ✓。",
  "   */",
  "  libraryKey?: string;",
].join("\n");

/** 解构列表里也要收下它，否则作用域里没有这个变量 ✗ */
const UNIVERSE_DESTRUCTURE_NEEDLE = "  relayoutToken,\n  onEnter,";
const UNIVERSE_DESTRUCTURE_PATCHED = "  relayoutToken,\n  libraryKey,\n  onEnter,\n  spaceT,";

const UNIVERSE_ENGINE_NEEDLE = "      engine = new SpaceEngine({\n        host,";
const UNIVERSE_ENGINE_PATCHED = [
  "      engine = new SpaceEngine({",
  "        host,",
  "        libraryKey: libraryKey ?? \"\",",
].join("\n");

/** 保留上游逐字节副本。构建时移除定位入口和不再使用的逐帧出屏检测。 */
function patchSpaceControls(code, replacements) {
  for (const [pattern, value = ""] of replacements) {
    if (!pattern.test(code)) throw new Error("Space controls changed: " + pattern);
    code = code.replace(pattern, value);
  }
  return code;
}
const UNIVERSE_HINT_NEEDLE =
  "拖动旋转 · 滚轮靠近 · 单击选择节点或关系 · 右键连线可断开 · 双击或 F 定位选中节点";
const SPACE_LABEL_SUBSTITUTIONS = [
  ['import { planLabels } from "./labels.ts";',
    'import { planSpaceLabels, shortSpaceTitle } from "../../../client/space-labels.ts";'],
  ["private retained = new Set<string>();", "private retained = new Map<string, number>();"],
  ["const plan = planLabels(", "const plan = planSpaceLabels("],
  ["slot.element.textContent = placement.text;",
    "slot.element.textContent = placement.text;\n        slot.element.dataset.knLabelId = placement.id;"],
  ['from: this.graph.titles[edge.from] ?? "",',
    'from: this.graph.titles[edge.from] ?? "",\n      segment: a && b ? { ax: a.x, ay: a.y, bx: b.x, by: b.y } : undefined,'],
  ["      this.retained,\n    );", "      this.retained, projected, graph,\n    );"],
  ["font: isSelected ? 14 : important ? 12 : 11,", "font: isSelected ? 13 : important ? 12.5 : 12,"],
  ["this.retained = new Set(plan.placements.map((placement) => placement.id));", "this.retained = plan.sides;"],
  ["node.visible && !this.related.has(node.index)", "node.visible && node.index !== this.hover && node.index !== this.selected && !this.related.has(node.index)"],
  ['text: title.length > 18 ? `${title.slice(0, 17)}…` : title,', "text: shortSpaceTitle(title),"],
  ["translate(-50%, -100%) translateY(3px)", "translate(-50%, -100%)"],
  ["inset: { top: 58, bottom: 56 }", "inset: { top: 62, bottom: 48 }"],
];

const UNIVERSE_ARIA_NEEDLE =
  "aria-label=\"三维知识图：拖动旋转、滚轮靠近远离、Shift 加左键拖动平移；右侧列表、详情与工具栏同样可以定位节点\"";
const UNIVERSE_ARIA_PATCHED =
  "aria-label={spaceDescription(spaceT, graph.nodes.length)}";

/**
 * 兜底页：**去掉"回到二维聚焦"**（补丁点）。
 *
 * 上游组件在渲染失败/上下文丢失时给两条路：重试 + "回到二维聚焦" ✓ ——
 * 但**本插件早已没有二维聚焦视图** ✗（图谱只挂在右侧栏标签页上）。
 * 那句话与那颗按钮照搬过来就是误导：用户点了什么也不会发生 ✗。
 * 这里改成说清"能做什么"（重试 / 刷新面板），并把按钮删掉 ✓。
 */
const FALLBACK_COPY_NEEDLE = [
  "            {lost",
  "              ? \"图形上下文已经停止。可以重试一次；如果仍然失败，请回到二维聚焦继续使用。\"",
  "              : \"三维空间视图需要 WebGL 2。回到二维聚焦同样能完成定位与关系核对，那里没有这个限制。\"}",
].join("\n");
const FALLBACK_COPY_PATCHED = [
  "            {lost",
  "              ? \"三维空间视图的图形上下文已经停止。可以先点「重试」重建；仍然失败时刷新面板或切换标签页后再试一次。\"",
  "              : initError !== null",
  "                ? `三维视图初始化时出错：${initError}。可以先点「重试」；若一直失败，请把这条消息反馈给插件作者。`",
  "                : \"这个环境不支持 WebGL 2，三维知识图无法显示。数据本身没有问题：搜索、右键菜单与对话里的划词都照常可用。\"}",
].join("\n");

/**
 * 把「初始化异常」与「上下文丢失」分开显示（补丁点）。
 *
 * 上游写的是 `const lost = failure !== "webgl2"` ✗ —— 于是**任何**初始化报错
 * （例如插件补丁引入的 `ReferenceError`）都会被显示成"三维绘制已中断"，
 * 看上去像 GPU 丢了上下文，白白把人引到错方向 ✗（我们就这么绕过一次）。
 * 这里改成三分支：上下文丢失 / 初始化异常（把原因原样显示出来 ✓）/ 不支持 WebGL2 ✓。
 */
const FALLBACK_LOST_NEEDLE = "    const lost = failure !== \"webgl2\";";
const FALLBACK_LOST_PATCHED = [
  "    /* 三种失败要分开：上下文丢失（lost）/ 初始化异常（initError）/ 环境不支持 WebGL2 ✓ */",
  "    const lost = failure === \"lost\";",
  "    const initError = !lost && failure !== \"webgl2\" ? failure : null;",
].join("\n");

const FALLBACK_TITLE_NEEDLE = "          <h3>{lost ? \"三维绘制已中断\" : \"当前环境未能启动 WebGL 2\"}</h3>";
const FALLBACK_TITLE_PATCHED = [
  "          <h3>{lost ? \"三维绘制已中断\" : initError !== null ? \"三维视图初始化失败\" : \"当前环境未能启动 WebGL 2\"}</h3>",
].join("\n");

/** 初始化异常也要能点「重试」（否则用户没有任何出路 ✗） */
const FALLBACK_RETRY_NEEDLE = "            {lost && (";
const FALLBACK_RETRY_PATCHED = "            {(lost || initError !== null) && (";

const FALLBACK_ACTION_NEEDLE = [
  "            <button type=\"button\" className=\"btn primary\" onClick={onFallback}>",
  "              <Icon name=\"focus\" />",
  "              回到二维聚焦",
  "            </button>",
].join("\n");

/** `onFallback` 随之变成可选：本插件没有"另一条视图"可回退 ✓ */
const FALLBACK_PROP_NEEDLE = "  onFallback(): void;";
const FALLBACK_PROP_PATCHED = [
  "  /**",
  "   * 兜底页上的「另一条路」。",
  "   * 本插件没有二维聚焦视图 ⇒ 兜底页不再渲染那颗按钮，这个回调保留为可选 ✓。",
  "   */",
  "  onFallback?(): void;",
].join("\n");

/**
 * `engine.ts` 的**视图缓存接线**（补丁点）：按知识库身份分区读写。
 *
 * 上游 `session.ts` 的 `cameraCache` 是模块级单槽位、没有库身份 ✗
 * （`design/view-navigation-repair-plan.md` P1）：A 库的球心/姿态会被 B 库采用，
 * 两个面板并存时还会互相覆盖。这里把读/写都换成 `src/client/view-cache.ts` 里
 * **按身份分区**的实现（身份优先用稳定 `libraryId`，退回库根路径 ✓）。
 *
 * 身份在**构造时绑定一次**到实例上：之后无论"当前库身份"被谁改，这个引擎都只认自己那一个 ✓
 * ⇒ 多实例天然隔离，不依赖读取那一刻的全局状态 ✓。
 */
const CAMERA_RESTORE_NEEDLE = "    const restored = cachedCamera();";
const CAMERA_RESTORE_PATCHED = [
  "    this.knLibraryKey = this.options.libraryKey ?? \"\";",
  "    const restored = knCachedView(this.knLibraryKey);",
].join("\n");

/**
 * 引擎选项里加一个**显式的库身份**（补丁点）。
 *
 * 之前身份是从一个插件全局变量里读的 ✗ —— 面板在渲染期设置它、引擎在**子组件 effect 里**
 * 才创建，而 React 的效果是"子先父后"⇒ 两个面板先后渲染时，A 的引擎会绑定到 B 的身份 ✗
 * （文档 P1 要求"将身份从 GraphPanel 传入引擎适配层" ✓，不是靠全局约定）。
 */
const ENGINE_OPTIONS_FIELD_NEEDLE = "export interface SpaceEngineOptions {\n  host: HTMLElement;";
const ENGINE_OPTIONS_FIELD_PATCHED = [
  "export interface SpaceEngineOptions {",
  "  host: HTMLElement;",
  "  /**",
  "   * 知识库身份（由插件**显式**传入，构造时绑定到实例）。",
  "   * 视图缓存与布局缓存都按它分区 ⇒ 两个面板并存也不会串库 ✓。",
  "   */",
  "  libraryKey?: string;",
].join("\n");

/** 导航也要知道自己的库身份：重新整理事件要按它认领 ✓ */
const NAV_OPTIONS_NEEDLE = "      element: options.host,\n      initial,";
const NAV_OPTIONS_PATCHED = [
  "      element: options.host,",
  "      initial,",
  "      libraryKey: this.knLibraryKey,",
].join("\n");

/** 布局缓存的读写都要带上实例身份 ✓（**逐处显式传参**，不再读全局 ✗） */
const LAYOUT_KEY_SUBSTITUTIONS = [
  ["storeLayout(this.graph.ids, this.positions, this.graph.signature, this.layoutSettled);",
    "storeLayout(this.graph.ids, this.positions, this.graph.signature, this.layoutSettled, this.knLibraryKey);"],
  ["storeLayout(graph!.ids, this.positions, graph!.signature, this.layoutSettled);",
    "storeLayout(graph!.ids, this.positions, graph!.signature, this.layoutSettled, this.knLibraryKey);"],
  ["alignedCachedPositions(graph.ids)", "alignedCachedPositions(graph.ids, this.knLibraryKey)"],
  ["cachedLayoutReusable(graph.signature)", "cachedLayoutReusable(graph.signature, this.knLibraryKey)"],
  ["cachedSignature: () => cachedLayoutSignature(),", "cachedSignature: () => cachedLayoutSignature(this.knLibraryKey),"],
  ["dropLayoutCache();", "dropLayoutCache(this.knLibraryKey);"],
];

/**
 * **重新整理的完成通知**必须与"自动取景"开关**分开**（补丁点）。
 *
 * 复查指出的漏洞：上游 `relayout()` 会把 `autoFit` 强制清零 ✗，而布局完成的通知
 * 恰恰挂在 `if (status === "settled" && this.autoFit)` 里 ✗ ⇒ 重排之后
 * `pendingSettleFit` 永远不会被立起 ⇒ 插件加的 `"settle"` 取景**一次都不会被调用** ✗
 * —— 球心自然也就永远不更新（按钮的承诺落空 ✗）。
 *
 * 修法：另立一条**与相机无关**的通知链 ✓
 * `relayout()` 立 `knAwaitRelayoutSettle` → 布局真的结算时立 `knPendingRelayoutFit`
 * → 下一帧拿**最新坐标**调 `fitAll(..., true, "settle")` ✓。
 * 相机要不要动仍由控制器决定（用户在重排期间操作过就跳过取景 ✓）。
 */
const SETTLE_FIELD_NEEDLE = "  private pendingSettleFit = false;";
const SETTLE_FIELD_PATCHED = [
  "  private pendingSettleFit = false;",
  "  /** 「重新整理」等新布局结算（与 autoFit 无关 ✓） */",
  "  private knAwaitRelayoutSettle = false;",
  "  /** 新布局已结算、待下一帧用最新坐标通知插件 ✓ */",
  "  private knPendingRelayoutFit = false;",
].join("\n");

const RELAYOUT_ARM_NEEDLE = [
  "    // 只是重排布局：相机是使用者当前的观看位置，不该顺手拉走",
  "    this.autoFit = false;",
].join("\n");
const RELAYOUT_ARM_PATCHED = [
  "    // 只是重排布局：相机是使用者当前的观看位置，不该顺手拉走",
  "    this.autoFit = false;",
  "    /* 但**完成通知**要照发：插件要用它重设球心 ✓（与取景开关无关 ✓） */",
  "    this.knAwaitRelayoutSettle = true;",
].join("\n");

const SETTLE_BRANCH_NEEDLE = [
  "        if (status === \"settled\" && this.autoFit) {",
  "          this.autoFit = false;",
  "          this.autoFitCount += 1;",
  "          this.pendingSettleFit = true;",
  "          this.wake();",
  "        }",
].join("\n");
const SETTLE_BRANCH_PATCHED = [
  "        if (status === \"settled\" && this.autoFit) {",
  "          this.autoFit = false;",
  "          this.autoFitCount += 1;",
  "          this.pendingSettleFit = true;",
  "          this.wake();",
  "        }",
  "        /*",
  "         * 重新整理的完成通知：**不看 autoFit** ✓。",
  "         * 上游把重排后的自动取景关掉是对的（不该抢使用者的视角），",
  "         * 但「新布局结算了」这件事插件必须知道 ⇒ 这里单独通知一次 ✓。",
  "         */",
  "        if (status === \"settled\" && this.knAwaitRelayoutSettle) {",
  "          this.knAwaitRelayoutSettle = false;",
  "          this.knPendingRelayoutFit = true;",
  "          this.wake();",
  "        }",
  "        /*",
  "         * 布局结算后复核**屏幕占比**（用户 2026-10-30：节点至少占可用空间 80%–90% ✓）。",
  "         * 为什么放在这里：相机从缓存恢复时引擎不会自动取景（autoFit=false 且没有重排请求），",
  "         * 旧构图可能过松/过紧；结算时通知控制器，下一帧按真实坐标校正一次距离 ✓。",
  "         */",
  "        if (status === \"settled\") {",
  "          this.navigation.markCoveragePending?.();",
  "          this.wake();",
  "        }",
].join("\n");

const SETTLE_FIT_BLOCK_NEEDLE = [
  "    if (this.pendingSettleFit && count > 0) {",
  "      this.pendingSettleFit = false;",
  "      this.navigation.fitAll(this.positions, count, true);",
  "    }",
].join("\n");
const SETTLE_FIT_BLOCK_PATCHED = [
  "    if (this.pendingSettleFit && count > 0) {",
  "      this.pendingSettleFit = false;",
  "      this.navigation.fitAll(this.positions, count, true, \"settle\");",
  "    }",
  "    /* 重新整理完成：用**这一帧的坐标**通知插件（它据此采新球心并按需取景 ✓） */",
  "    if (this.knPendingRelayoutFit && count > 0) {",
  "      this.knPendingRelayoutFit = false;",
  "      this.navigation.fitAll(this.positions, count, true, \"settle\");",
  "    }",
].join("\n");

/**
 * 取景的**原因**显式传给导航（补丁点）。
 *
 * 上游在三个不同时机调用 `fitAll`：初次取景、布局**收敛后**取景、以及工具栏的"适应窗口/重新整理"
 * 立即取景 ✗ —— 只靠 `smooth` 参数区分不了它们（它只表示要不要动画 ✗），
 * 于是"重新整理"的待办标记会被**按钮那一次立即取景**顺手消费掉，
 * 新布局真正收敛时就不再重设球心 ✗（文档 P2 复现的正是这个）。
 */
const FIT_REASON_SUBSTITUTIONS = [
  ["      this.navigation.fitAll(this.positions, count, false);",
    "      this.navigation.fitAll(this.positions, count, false, \"initial\");"],
  /* 结算那一次由 SETTLE_FIT_BLOCK_PATCHED 一起改（顺带插入"重新整理完成"的通知块 ✓），
     所以这里**不**再单独替换 `..., true);` ✗（否则第二次替换找不到目标 ⇒ 构建期会报错 ✓）。 */
];

const CAMERA_FIELD_NEEDLE = "  private layoutSettled = false;";
const CAMERA_FIELD_PATCHED = [
  "  private layoutSettled = false;",
  "  /** 本实例绑定的知识库身份（构造时取一次）：缓存读写都按它分区 ✓ */",
  "  private knLibraryKey = \"\";",
  "  /** 平面模式（节点数 ≤ 3）：布局在 z=0 平面上、拖动不旋转 ✓ */",
  "  private knFlat = false;",
].join("\n");

const CAMERA_STORE_NEEDLE = "    storeCamera(this.navigation.camera, this.layoutSettled);";
const CAMERA_STORE_PATCHED = "    knStoreView(this.knLibraryKey, this.navigation.camera, this.layoutSettled);";

/**
 * 每帧把**节点坐标**一起交给导航（补丁点）。
 *
 * 关系拾取要在相机空间里按近平面裁剪线段 ⇒ 需要端点的世界坐标 ✗
 * （`getProjected()` 只有屏幕坐标，端点跑到相机后面时那就只是一堆无效值 ✗）。
 * 控制器本来只有 `command()` 时能拿到坐标，频率太低；这里搭上本来就每帧调用的
 * `setFrameContext()` ✓（多传两个参数，上游签名不变，运行期无碍 ✓）。
 */
const FRAME_CONTEXT_NEEDLE = "    this.navigation.setFrameContext(bounds, this.viewport);";
const FRAME_CONTEXT_PATCHED = "    this.navigation.setFrameContext(bounds, this.viewport, this.positions, count);";

/**
 * `session.ts` 的**布局缓存**也带上身份（补丁点）。
 *
 * 布局缓存本来就是按结构签名校验的，但那只能防"结构不同"✗ ——
 * 两个库**共享同一批节点 ID 与连线结构**时签名相同，仍会串用坐标 ✓（文档要求一并隔离）。
 * 这里给缓存项加一个 `key` 字段，读的时候要求与当前身份一致 ✓。
 */
const LAYOUT_CACHE_FIELD_NEEDLE = "  /** 这份坐标是否已经收敛：收敛过就不必再跑一轮布局 */\n  settled: boolean;\n}";
const LAYOUT_CACHE_FIELD_PATCHED = [
  "  /** 这份坐标是否已经收敛：收敛过就不必再跑一轮布局 */",
  "  settled: boolean;",
  "  /** 属于哪个知识库（由插件按身份分区；老缓存缺失时视作空串 ✓） */",
  "  key?: string;",
  "}",
].join("\n");

/** session.ts 的布局缓存：**身份由调用方显式传入**（不再读全局 ✗） */
const LAYOUT_SIGNATURE_NEEDLE = [
  "export function cachedLayoutSignature(): string | null {",
  "  return layoutCache?.signature ?? null;",
  "}",
].join("\n");
const LAYOUT_SIGNATURE_PATCHED = [
  "export function cachedLayoutSignature(key = \"\"): string | null {",
  "  /* 别的库留下的坐标不算（按身份分区 ✓） */",
  "  if ((layoutCache?.key ?? \"\") !== key) return null;",
  "  return layoutCache?.signature ?? null;",
  "}",
].join("\n");

/** 复用判断：签名一致**且**属于同一个库 ✓ */
const LAYOUT_REUSABLE_NEEDLE = [
  "export function cachedLayoutReusable(signature: string): boolean {",
  "  return layoutCache !== null && layoutCache.settled && layoutCache.signature === signature;",
  "}",
].join("\n");
const LAYOUT_REUSABLE_PATCHED = [
  "export function cachedLayoutReusable(signature: string, key = \"\"): boolean {",
  "  return layoutCache !== null && layoutCache.settled && layoutCache.signature === signature",
  "    && (layoutCache.key ?? \"\") === key;",
  "}",
].join("\n");

/** 坐标对齐：别的库留下的坐标一律不用 ✓ */
const LAYOUT_ALIGN_NEEDLE = [
  "export function alignedCachedPositions(ids: string[]): Float32Array | null {",
  "  if (!layoutCache || ids.length === 0) return null;",
].join("\n");
const LAYOUT_ALIGN_PATCHED = [
  "export function alignedCachedPositions(ids: string[], key = \"\"): Float32Array | null {",
  "  if (!layoutCache || ids.length === 0) return null;",
  "  /* 别的库留下的坐标不许拿来对齐（按身份分区）✓ */",
  "  if ((layoutCache.key ?? \"\") !== key) return null;",
].join("\n");

/** 写布局缓存：记下身份 ✓ */
const LAYOUT_STORE_NEEDLE = "  layoutCache = { ids: [...ids], positions: new Float32Array(positions), signature, settled };";
const LAYOUT_STORE_PATCHED = "  layoutCache = { ids: [...ids], positions: new Float32Array(positions), signature, settled, key };";

/** storeLayout 的签名要收下身份 ✓ */
const LAYOUT_STORE_SIGNATURE_NEEDLE = [
  "export function storeLayout(",
  "  ids: string[],",
  "  positions: Float32Array,",
  "  signature: string,",
  "  settled: boolean,",
  "): void {",
].join("\n");
const LAYOUT_STORE_SIGNATURE_PATCHED = [
  "export function storeLayout(",
  "  ids: string[],",
  "  positions: Float32Array,",
  "  signature: string,",
  "  settled: boolean,",
  "  key = \"\",",
  "): void {",
].join("\n");

/** 丢布局缓存：只丢自己那一份 ✓ */
const LAYOUT_DROP_NEEDLE = [
  "/** 只丢布局缓存（「重新整理」用）：相机是使用者的观看状态，不该跟着一起清 */",
  "export function dropLayoutCache(): void {",
  "  layoutCache = null;",
  "}",
].join("\n");
const LAYOUT_DROP_PATCHED = [
  "/** 只丢布局缓存（「重新整理」用）：相机是使用者的观看状态，不该跟着一起清 */",
  "export function dropLayoutCache(key = \"\"): void {",
  "  if (key === \"\" || (layoutCache?.key ?? \"\") === key) layoutCache = null;",
  "}",
].join("\n");


/** 宿主模块表提供的基线模块（packages/client/web/src/platform.ts:8-14），一律 external */
const CLIENT_BASELINE = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "@deepseek-ai/dsh-client-store",
  "@deepseek-ai/dsh-client-ui-slots",
  "@deepseek-ai/dsh-client-ui-primitives",
  "@deepseek-ai/dsh-client-ui-dockkit",
];

async function loadRolldown() {
  // 项目根 node_modules 里没有顶层 rolldown（vite 的依赖在 .pnpm 下），按版本目录解析
  const pnpmDir = path.join(PROJECT, "node_modules/.pnpm");
  const candidates = [];
  try {
    for (const entry of await readdir(pnpmDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("rolldown@")) continue;
      candidates.push(path.join(pnpmDir, entry.name, "node_modules/rolldown/dist/index.mjs"));
    }
  } catch {
    // 交给下面的错误信息
  }
  for (const candidate of candidates) {
    try {
      await stat(candidate);
      return await import(pathToFileURL(candidate).href);
    } catch {
      // 试下一个
    }
  }
  try {
    const require = createRequire(path.join(PROJECT, "package.json"));
    return await import(pathToFileURL(require.resolve("rolldown")).href);
  } catch {
    throw new Error(
      "找不到 rolldown：本插件复用项目里 vite 自带的打包器（node_modules/.pnpm/rolldown@*）。"
      + "先在项目根执行一次 pnpm install，再重跑 node build.mjs。",
    );
  }
}

/**
 * 打包期间把**父项目的 `node_modules`** 挂到插件目录下（Windows 用 junction，其他平台用目录链接）。
 *
 * 为什么需要：插件原来住在 `<项目>/dsh-plugin`，Node 的向上查找自然命中项目的依赖 ✓；
 * 独立成仓库后父目录没有 `node_modules` ⇒ 打包器把 `three` / `d3-force-3d` 静默当成 external ✗
 * （终端只留一行 "Module not found"）⇒ 产物运行时 `require("three")` 直接炸
 * （`tests/selfcontained.test.mjs` 抓的正是这个 ✓）。
 *
 * 为什么不用自定义 `resolveId` 自己解析：手写解析只能拿到 CJS 条件（`three.cjs` 只是个 631 字节的壳），
 * 打包器接着去 require 它的 core ⇒ 产物从 1.76 MB 涨到 2.38 MB（实测）。**原生解析才是对的**，
 * 所以这里只负责让原生向上查找能命中。
 *
 * 只有当插件目录**没有** `node_modules` 时才创建，并且 `finally` 里只删这一个链接（绝不递归删）。
 */
async function withProjectModules(run) {
  const local = path.join(PLUGIN, "node_modules");
  const upstream = path.join(PROJECT, "node_modules");
  if (existsSync(local) || !existsSync(upstream)) return await run();
  let linked = false;
  try {
    await symlink(upstream, local, process.platform === "win32" ? "junction" : "dir");
    linked = true;
    return await run();
  } finally {
    if (linked) {
      try {
        await rmdir(local);
      } catch {
        try {
          await unlink(local);
        } catch {
          // 删不掉就留着（下一次构建会复用），总比删错东西好
        }
      }
    }
  }
}

/** 解析 `@/...`（上游源码里用的路径别名）到 vendor 目录 */
function atAliasPlugin() {
  const tryFiles = async (base) => {
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, path.join(base, "index.ts")]) {
      try {
        const info = await stat(candidate);
        if (info.isFile()) return candidate;
      } catch {
        // 继续
      }
    }
    return null;
  };
  return {
    name: "kn-at-alias",
    async resolveId(source) {
      if (!source.startsWith("@/")) return null;
      return await tryFiles(path.join(UPSTREAM, source.slice(2)));
    },
  };
}

/**
 * 把面板 CSS 作为虚拟模块注入客户端半。
 *
 * 为什么不用 `define`：rolldown 1.2 的 InputOptions 不接受 `define`（会静默忽略），
 * 未知标识符会留在产物里、运行时炸在 ShadowRoot 上。虚拟模块是确定性的做法。
 */
function panelCssPlugin(css) {
  const VIRTUAL = "\0kn-panel-css";
  return {
    name: "kn-panel-css",
    resolveId(source) {
      return source === "kn-panel-css" ? VIRTUAL : null;
    },
    load(id) {
      if (id !== VIRTUAL) return null;
      return `export const KN_PANEL_CSS = ${JSON.stringify(css)};`;
    },
  };
}

/**
 * **分量锚点间距**补丁（上游 `topology.ts`）：孤点不再按 `edgeLength` 铺开。
 *
 * 这里只做"把补丁点替换掉"这一件事，补丁点字符串住在 `scripts/layout-anchor-patch.mjs`
 * —— 同一个文件也被 `tests/layout-spacing.test.mjs` 用来在临时副本上量结果 ✓。
 * 注意它必须挂在**布局 Worker 那次构建**上（`topology.ts` 只被 Worker 的 layoutCore 引用 ✓）。
 */
/**
 * 把 lodash 的 **Node 专用探测**从浏览器产物里清掉 ✓。
 *
 * 背景：Milkdown/Crepe 依赖 lodash-es，里面有这样一段"跑在 Node 里就拿原生 `util.types`"的探测：
 *
 * ```js
 * var nodeUtil = function () {
 *   try { var types = freeModule && freeModule.require && freeModule.require("util").types; ... } catch (e) {}
 * }();
 * ```
 *
 * 它是**纯优化**、浏览器里根本不会执行 ✓，但产物里会出现 `require("util")` ✗ ——
 * 而这份客户端只能请求宿主基线模块（react / react-dom / jsx-runtime ✓），
 * 守卫测试会（正确地）把它当成越界依赖拦下来 ✓。
 * 这里把它替换成 `void 0`：浏览器分支本来就走 `ArrayBuffer.isView` 之类的回退 ✓。
 *
 * 找不到这段就**构建失败**（依赖升级后要么更新补丁、要么确认它已消失 ✓），
 * 与仓库里其它上游补丁一个规矩 ✓。
 */
function blockMenuPatchPlugin() {
  let patched = false;
  return {
    name: "kn-crepe-block-menu",
    transform(code, id) {
      if (!id.replace(/\\/g, "/").endsWith("/@milkdown/crepe/lib/esm/index.js")) return null;
      patched = true;
      /* Crepe 同一个产物文件上的两处补丁：斜杠菜单关闭 + 内联公式编辑框空值守卫 ✓ */
      return { code: patchLatexInlineTooltip(patchCrepeBlockMenu(code)), map: null };
    },
    buildEnd(error) { if (!error && !patched) throw Error("Crepe patches were not applied (block menu / latex inline tooltip)."); },
  };
}

/**
 * **公式块 / 预览型代码块：首次输入时不要把编辑源码界面收起来** ✓（`scripts/code-block-preview-patch.mjs` ✓）。
 *
 * 上游组件在"空块没有预览 ⇒ CodeMirror 可见 ⇒ 输入第一个字符 ⇒ 预览出现 ⇒ 按默认预览态把编辑器藏起来"，
 * 用户看到的是"第一个字符一输入，编辑框就关了" ✗。补丁在预览更新后、若焦点还在 CodeMirror 里，
 * 就把 `previewOnlyMode` 压回 false ✓。匹配不到目标 ⇒ 构建失败 ✓（与其它上游补丁同一规矩 ✓）。
 */
function codeBlockPreviewPatchPlugin() {
  let patched = false;
  return {
    name: "kn-code-block-preview",
    transform(code, id) {
      if (!id.replace(/\\/g, "/").endsWith("/@milkdown/components/lib/code-block/index.js")) return null;
      patched = true;
      return { code: patchCodeBlockPreview(code), map: null };
    },
    buildEnd(error) { if (!error && !patched) throw Error("Code-block preview patch was not applied (formula block first-keystroke)."); },
  };
}

// Milkdown 在列表项挂载后的下一帧恢复光标。快速输入、退出列表或换焦点后，
// 原来的位置已失效，继续恢复会把后续文字插回上一行。
function listItemSelectionPatchPlugin() {
  let patched = false;
  return {
    name: "kn-list-item-selection",
    transform(code, id) {
      if (!id.replace(/\\/g, "/").endsWith("/@milkdown/components/lib/list-item-block/index.js")) return null;
      const capture = "const { anchor, head } = view.state.selection;";
      const restore = "if (view.isDestroyed) return;";
      if (code.split(capture).length !== 2 || code.split(restore).length !== 2
        || code.indexOf(restore) <= code.indexOf(capture) || !code.includes("TextSelection.between(anchorPos, headPos)")) {
        throw new Error("Milkdown list-item selection handling changed. Review the delayed caret restoration patch.");
      }
      patched = true;
      return {
        code: code
          .replace(capture, "const mountedState = view.state; const { anchor, head } = mountedState.selection;")
          .replace(restore, `if (view.isDestroyed || view.composing || !view.hasFocus()
            || view.state.doc !== mountedState.doc || !view.state.selection.eq(mountedState.selection)) return;`),
        map: null,
      };
    },
    buildEnd(error) {
      if (!error && !patched) throw new Error("Milkdown list-item selection patch was not applied.");
    },
  };
}

function browserUtilProbePatchPlugin() {
  /*
   * lodash（含 Crepe / mermaid 各自内联的那几份）里有一段 **Node 专用探测** ✓：
   * `freeModule && freeModule.require && freeModule.require("util").types` ✓。
   * 浏览器里 `freeModule` 是 undefined ⇒ 永远不会真的调用 ✓，
   * 但**字符串** `require("util")` 会留在产物里 ✗ —— `tests/selfcontained.test.mjs`
   * 会据此判"客户端半请求了非基线模块" ✓；而且真到宿主模块加载器里也只有基线模块 ✓。
   * ⇒ 构建期把这整段表达式换成 `void 0` ✓（保留 `.types` 的语义：拿不到就是 undefined ✓）。
   *
   * 变量名不固定 ✗：lodash 的几份副本分别叫 `freeModule$1` / `freeModule$2` / `freeModule2` … ✓
   * ⇒ 用**同名的反向引用**匹配 ✓，替换后必须一个 `require("util")` 都不剩 ✓（否则直接失败 ✓）。
   */
  /* 引号两种都要认 ✓：未压缩产物是双引号；**minify 之后可能变成单引号** ✗（运行时产物会踩到 ✓） */
  const UTIL_PROBE = /([A-Za-z_$][\w$]*) && \1\.require && \1\.require\((["'])util\2\)\.types/g;
  const hasUtilRequire = (source) => source.includes('require("util")') || source.includes("require('util')");
  return {
    name: "kn-browser-util-probe-patch",
    renderChunk(code) {
      if (!hasUtilRequire(code)) return null;
      const patched = code.replace(UTIL_PROBE, "void 0");
      if (hasUtilRequire(patched)) {
        throw new Error(
          "客户端产物里仍有 require(\"util\")（依赖里的 Node 专用探测换个形状又出现了）"
          + "：请在 build.mjs 的 browserUtilProbePatchPlugin 里补匹配，再重新构建。",
        );
      }
      return { code: patched, map: null };
    },
  };
}

function anchorSpacingPatchPlugin() {  return {
    name: "kn-anchor-spacing",
    transform(code, id) {
      const clean = String(id).split("?")[0].replaceAll("\\", "/");
      if (!clean.endsWith("/vendor/upstream/graph3d/topology.ts")) return null;
      return { code: patchAnchorSpacing(code), map: null };
    },
  };
}

/**
 * **平面模式布局补丁**（用户 2026-11-11）：节点数 ≤ 3 时布局压成 2D
 * （z 恒为 0、d3-force-3d 只在 x/y 上迭代 ✓）。
 *
 * 补丁点住在 `scripts/space-flat-patch.mjs`（测试用**同一份字符串**在临时副本上量 z 坐标 ✓）。
 * `topology.ts` 同时进**布局 Worker**与**客户端主包**（引擎在主线程调 `initialPositions` ✓），
 * `layoutCore.ts` 只进 Worker ⇒ 两个构建都要挂这个插件 ✓；补丁点匹配不到直接抛错 ✓。
 */
function flatLayoutPatchPlugin() {
  return {
    name: "kn-space-flat-layout",
    transform(code, id) {
      const clean = String(id).split("?")[0].replaceAll("\\", "/");
      if (clean.endsWith("/vendor/upstream/graph3d/topology.ts")) {
        return { code: patchFlatTopology(code), map: null };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/layoutCore.ts")) {
        return { code: patchFlatLayoutCore(code), map: null };
      }
      return null;
    },
  };
}

/**
 * **只在布局 Worker 里生效**的补丁：节点半径统一（大小不再由连接数/根节点决定）。
 *
 * 为什么单独一个插件：`adapter.ts`（`buildSpaceGraph` 算半径的地方）只被 **Worker** 构建引用 ✗，
 * 而 Worker 那次构建只挂了 `atAliasPlugin()` ⇒ 之前把补丁点加在主构建里，**永远不会执行** ✓
 * （实测：产物里仍是 `hub = 1 + Math.min(...)` ✗）。窄插件比把整套 free-rotation 搬进 Worker 更安全 ✓。
 */
function nodeSizePatchPlugin() {
  return {
    name: "kn-node-size",
    transform(code, id) {
      const clean = String(id).split("?")[0].replaceAll("\\", "/");
      if (!clean.endsWith("/vendor/upstream/graph3d/adapter.ts")) return null;
      if (!code.includes(NODE_SIZE_NEEDLE)) {
        throw new Error(
          "上游 adapter.ts 的节点半径写法变了：请同步更新 build.mjs 的补丁点。\n"
          + `期望片段：\n${NODE_SIZE_NEEDLE}`,
        );
      }
      return { code: code.replace(NODE_SIZE_NEEDLE, NODE_SIZE_PATCHED), map: null };
    },
  };
}

/** 布局 Worker 的源码以虚拟模块注入（Blob Worker 用），并提供一个构造工厂 */
function layoutWorkerPlugin(source) {
  const VIRTUAL = "\0kn-layout-worker";
  return {
    name: "kn-layout-worker",
    resolveId(source) {
      return source === "kn-layout-worker" ? VIRTUAL : null;
    },
    load(id) {
      if (id !== VIRTUAL) return null;
      return [
        `export const KN_LAYOUT_WORKER_SOURCE = ${JSON.stringify(source)};`,
        "let objectUrl = null;",
        "export function createKnLayoutWorker() {",
        '  if (objectUrl === null) objectUrl = URL.createObjectURL(new Blob([KN_LAYOUT_WORKER_SOURCE], { type: "text/javascript" }));',
        "  return new Worker(objectUrl);",
        "}",
      ].join("\n");
    },
  };
}

/**
 * 只替换上游 `layoutClient.ts` 里的那一条 worker 构造表达式。
 *
 * 关键点：**表达式找不到就抛错**。上游改了写法，这里必须有人来更新补丁点，
 * 而不是让一个静默失效的 Worker 把三维视图变成「布局不可用」。
 */
function layoutClientPatchPlugin() {
  return {
    name: "kn-layout-client-patch",
    transform(code, id) {
      const clean = String(id).split("?")[0].replaceAll("\\", "/");
      if (!clean.endsWith("/vendor/upstream/graph3d/layoutClient.ts")) return null;
      if (!code.includes(WORKER_CONSTRUCT)) {
        throw new Error(
          "上游 layoutClient.ts 的 worker 构造表达式变了：请同步更新 build.mjs 的补丁点。\n"
          + `期望表达式：${WORKER_CONSTRUCT}`,
        );
      }
      return {
        code: `import { createKnLayoutWorker } from "kn-layout-worker";\n`
          + code.replace(WORKER_CONSTRUCT, "createKnLayoutWorker()"),
        map: null,
      };
    },
  };
}

/**
 * 把空间视图的旋转换成**四元数 trackball**（用户要求"任意方向拖拽都无限连贯"）。
 *
 * 两个补丁点，都只替换上游的**原表达式/函数头**，找不到就构建失败：
 * 1. `navigation.ts` 的 `rotate()`：原本是欧拉角 `angle -= …` + `pitch = clampPitch(…)`，
 *    换成绕"当前屏幕轴"的一次四元数旋转；
 * 2. `camera.ts` 的 `orbitBasis()`：有自由姿态时直接由四元数取出 position/forward/right/up，
 *    不再用 `WORLD_UP` 叉乘推 right —— 那个叉乘在天顶会翻转，正是"跳一下"的来源。
 *
 * 辅助实现放在插件自己的 `src/client/trackball.ts`（纯数学、有单测），通过 import 注入被补丁的模块；
 * **上游副本仍然字节一致**。
 */
function freeRotationPatchPlugin() {
  const patch = (code, needle, replacement, what) => {
    if (!code.includes(needle)) {
      throw new Error(
        `上游 ${what} 的写法变了：请同步更新 build.mjs 的补丁点。\n期望片段：\n${needle}`,
      );
    }
    return TRACKBALL_IMPORT + code.replace(needle, replacement);
  };
  return {
    name: "kn-free-rotation",
    transform(code, id) {
      const clean = String(id).split("?")[0].replaceAll("\\", "/");
      if (clean.endsWith("/vendor/upstream/graph3d/engine.ts")) {
        // Read the canvas, brand and status tokens from this shadow tree.
        if (code.split("this.palette = readPalette();").length !== 3) throw new Error("Space palette call sites changed");
        code = code.replaceAll("this.palette = readPalette();", 'this.palette = readPalette(this.options.host.closest<HTMLElement>(".kn-graph"));');
        const statusSync = "    if (this.disposed) return;\n    const graph = buildSpaceGraph";
        if (!code.includes(statusSync)) throw new Error("Space graph sync call site changed");
        code = code.replace(statusSync, "    if (this.disposed) return;\n    this.handleThemeChange();\n    const graph = buildSpaceGraph");
        /* 换导航实现 + 显式库身份 + 分区缓存 + 取景原因 ✓ */
        for (const [needle, what] of [
          [NAV_IMPORT_NEEDLE, "导航导入"],
          [ENGINE_OPTIONS_FIELD_NEEDLE, "选项接口"],
          [CAMERA_FIELD_NEEDLE, "实例字段"],
          [SETTLE_FIELD_NEEDLE, "结算标记字段"],
          [CAMERA_RESTORE_NEEDLE, "相机恢复"],
          [CAMERA_STORE_NEEDLE, "相机保存"],
          [FRAME_CONTEXT_NEEDLE, "每帧上下文"],
          [NAV_OPTIONS_NEEDLE, "导航选项"],
          [RELAYOUT_ARM_NEEDLE, "重排入口"],
          [SETTLE_BRANCH_NEEDLE, "布局结算分支"],
          [SETTLE_FIT_BLOCK_NEEDLE, "结算取景块"],
          [FLAT_SYNC_NEEDLE, "平面模式同步入口"],
          [FLAT_LAYOUT_HEAD_NEEDLE, "平面模式布局参数"],
        ]) {
          if (!code.includes(needle)) {
            throw new Error(
              `上游 engine.ts 的${what}写法变了：请同步更新 build.mjs 的补丁点。\n期望片段：\n${needle}`,
            );
          }
        }
        let patched = code
          .replace(NAV_IMPORT_NEEDLE, `${NAV_IMPORT_PATCHED}\n${VIEW_CACHE_IMPORT}`)
          .replace(ENGINE_OPTIONS_FIELD_NEEDLE, ENGINE_OPTIONS_FIELD_PATCHED)
          .replace(CAMERA_FIELD_NEEDLE, CAMERA_FIELD_PATCHED)
          .replace(SETTLE_FIELD_NEEDLE, SETTLE_FIELD_PATCHED)
          .replace(CAMERA_RESTORE_NEEDLE, CAMERA_RESTORE_PATCHED)
          .replace(CAMERA_STORE_NEEDLE, CAMERA_STORE_PATCHED)
          .replace(FRAME_CONTEXT_NEEDLE, FRAME_CONTEXT_PATCHED)
          .replace(NAV_OPTIONS_NEEDLE, NAV_OPTIONS_PATCHED)
          .replace(RELAYOUT_ARM_NEEDLE, RELAYOUT_ARM_PATCHED)
          .replace(SETTLE_BRANCH_NEEDLE, SETTLE_BRANCH_PATCHED)
          .replace(SETTLE_FIT_BLOCK_NEEDLE, SETTLE_FIT_BLOCK_PATCHED)
          .replace(FLAT_SYNC_NEEDLE, FLAT_SYNC_PATCHED)
          .replace(FLAT_LAYOUT_HEAD_NEEDLE, FLAT_LAYOUT_HEAD_PATCHED);
        for (const [needle, replacement] of [...FLAT_SUBSTITUTIONS, ...LAYOUT_KEY_SUBSTITUTIONS, ...FIT_REASON_SUBSTITUTIONS, ...SPACE_LABEL_SUBSTITUTIONS]) {
          if (!patched.includes(needle)) {
            throw new Error(
              "上游 engine.ts 的缓存、取景或标签调用点写法变了，请同步更新 build.mjs 的补丁点。\n"
              + `期望片段：\n${needle}`,
            );
          }
          patched = patched.split(needle).join(replacement);
        }
        patched = patchSpaceControls(patched, [
          [/^      edgeLength: DEFAULT_LAYOUT_PARAMS\.edgeLength,\n/m],
          [/^  runCommand\(command: CameraCommand, focusId: string \| null\): void \{[\s\S]*?^    this\.autoFit = false;\n    this\.navigation\.command\(command, index,/m,
            "  runCommand(command: CameraCommand, _focusId: string | null): void {\n    if (this.disposed || !this.graph || command.type !== \"fitAll\") return;\n    this.autoFit = false;\n    this.navigation.command(command, null,"],
          [/^const OFFSCREEN_MARGIN = 24;\n/m],
          [/^  onLocateRequest\(\): void;\n  onSelectedOffscreen\(offstage: boolean\): void;\n/m],
          [/^  private selectedOffstage = false;\n/m],
          [/^      onLocate: \(\) => options.onLocateRequest\(\),\n/m],
          [/^    this.syncOffstage\(projected\);\n/m],
          [/^  private syncOffstage\(projected: ProjectedNode\[\]\): void \{[\s\S]*?\n  \}\n/m],
        ]);
        return { code: patched, map: null };
      }
      if (clean.endsWith("/vendor/upstream/components/GraphUniverse.tsx")) {
        /* 库身份从插件显式接进来 + 兜底页去掉"回到二维聚焦" ✓ */
        for (const [needle, what] of [
          [UNIVERSE_PROPS_NEEDLE, "props 定义"],
          [UNIVERSE_DESTRUCTURE_NEEDLE, "props 解构"],
          [UNIVERSE_ENGINE_NEEDLE, "引擎构造"],
          [UNIVERSE_ARIA_NEEDLE, "画布读屏标签"],
          [UNIVERSE_HINT_NEEDLE, "画布提示文案"],
          [FALLBACK_LOST_NEEDLE, "兜底页失败分类"],
          [FALLBACK_TITLE_NEEDLE, "兜底页标题"],
          [FALLBACK_COPY_NEEDLE, "兜底页文案"],
          [FALLBACK_ACTION_NEEDLE, "兜底页按钮"],
          [FALLBACK_RETRY_NEEDLE, "重试按钮条件"],
          [FALLBACK_PROP_NEEDLE, "兜底回调声明"],
        ]) {
          if (!code.includes(needle)) {
            throw new Error(
              `上游 GraphUniverse.tsx 的${what}写法变了：请同步更新 build.mjs 的补丁点。\n期望片段：\n${needle}`,
            );
          }
        }
        const start = code.indexOf('<div className="universe-status" role="status">');
        const end = code.indexOf("{/* 选中变化的播报", start);
        if (start < 0 || end < start || !code.slice(start, end).includes(UNIVERSE_HINT_NEEDLE)) {
          throw new Error("GraphUniverse overlay boundaries changed");
        }
        code = 'import { SpaceOverlay, spaceDescription, type SpaceTranslator } from "../../../client/SpaceOverlay.tsx";\n'
          + code.slice(0, start)
          + `<SpaceOverlay t={spaceT} count={graph.nodes.length} status={status} hover={hover}
          edgeHover={edgeHover} />
      ` + code.slice(end);
        code = patchSpaceControls(code, [
          [/^  const \[offstage, setOffstage\] = useState\(false\);\n/m],
          [/^  const commandSeq = useRef\(0\);\n/m],
          [/^  const issueLocate = useCallback\([\s\S]*?\n  \}, \[\]\);\n/m],
          [/^        onLocateRequest: .*\n        onSelectedOffscreen: .*\n/m],
          [/syncGraph, issueLocate\]\);/, "syncGraph]);"],
        ]);
        return {
          code: code
            .replace(UNIVERSE_PROPS_NEEDLE, UNIVERSE_PROPS_PATCHED)
            .replace(UNIVERSE_DESTRUCTURE_NEEDLE, UNIVERSE_DESTRUCTURE_PATCHED)
            .replace(UNIVERSE_ENGINE_NEEDLE, UNIVERSE_ENGINE_PATCHED)
            .replace(UNIVERSE_ARIA_NEEDLE, UNIVERSE_ARIA_PATCHED)
            .replace(FALLBACK_LOST_NEEDLE, FALLBACK_LOST_PATCHED)
            .replace(FALLBACK_TITLE_NEEDLE, FALLBACK_TITLE_PATCHED)
            .replace(FALLBACK_COPY_NEEDLE, FALLBACK_COPY_PATCHED)
            .replace(FALLBACK_ACTION_NEEDLE, "")
            .replace(FALLBACK_RETRY_NEEDLE, FALLBACK_RETRY_PATCHED)
            .replace(FALLBACK_PROP_NEEDLE, FALLBACK_PROP_PATCHED),
          map: null,
        };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/session.ts")) {
        /* 布局缓存改成**显式传身份**：所有读写都按参数分区，不再依赖全局 ✗ */
        for (const [needle, what] of [
          [LAYOUT_CACHE_FIELD_NEEDLE, "布局缓存结构"],
          [LAYOUT_STORE_SIGNATURE_NEEDLE, "写缓存函数签名"],
          [LAYOUT_SIGNATURE_NEEDLE, "签名读取"],
          [LAYOUT_REUSABLE_NEEDLE, "复用判断"],
          [LAYOUT_ALIGN_NEEDLE, "坐标对齐"],
          [LAYOUT_STORE_NEEDLE, "写布局缓存"],
          [LAYOUT_DROP_NEEDLE, "丢布局缓存"],
        ]) {
          if (!code.includes(needle)) {
            throw new Error(
              `上游 session.ts 的${what}写法变了：请同步更新 build.mjs 的补丁点。\n期望片段：\n${needle}`,
            );
          }
        }
        return {
          code: code
            .replace(LAYOUT_CACHE_FIELD_NEEDLE, LAYOUT_CACHE_FIELD_PATCHED)
            .replace(LAYOUT_STORE_SIGNATURE_NEEDLE, LAYOUT_STORE_SIGNATURE_PATCHED)
            .replace(LAYOUT_SIGNATURE_NEEDLE, LAYOUT_SIGNATURE_PATCHED)
            .replace(LAYOUT_REUSABLE_NEEDLE, LAYOUT_REUSABLE_PATCHED)
            .replace(LAYOUT_ALIGN_NEEDLE, LAYOUT_ALIGN_PATCHED)
            .replace(LAYOUT_STORE_NEEDLE, LAYOUT_STORE_PATCHED)
            .replace(LAYOUT_DROP_NEEDLE, LAYOUT_DROP_PATCHED),
          map: null,
        };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/navigation.ts")) {
        /*
         * 上游导航类已经被 `InteriorNavigation` 取代（引擎的导入被换掉了）⇒
         * 滚轮缩放与按下重设轴心的补丁**全部移除**（文档要求）✓。
         * 这里只剩自由旋转那一处：万一该文件仍被打进产物（例如别的模块引用了它），
         * 它的 `rotate()` 也保持四元数连续、不会退化回欧拉角奇点 ✓。
         */
        return { code: patch(code, PITCH_CLAMP, TRACKBALL_CALL, "navigation.ts 的 rotate()"), map: null };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/types.ts")) {
        if (!code.includes(LAYOUT_TIGHTEN_NEEDLE)) {
          throw new Error(
            "上游 types.ts 的布局参数变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${LAYOUT_TIGHTEN_NEEDLE}`,
          );
        }
        return { code: code.replace(LAYOUT_TIGHTEN_NEEDLE, LAYOUT_TIGHTEN_PATCHED), map: null };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/adapter.ts")) {
        if (!code.includes(NODE_SIZE_NEEDLE)) {
          throw new Error(
            "上游 adapter.ts 的节点半径写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${NODE_SIZE_NEEDLE}`,
          );
        }
        return { code: patch(code, NODE_SIZE_NEEDLE, NODE_SIZE_PATCHED, "adapter.ts 的节点半径"), map: null };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/camera.ts")) {
        if (!code.includes(NODE_PIXELS_NEEDLE)) {
          throw new Error(
            "上游 camera.ts 的节点像素钳制写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${NODE_PIXELS_NEEDLE}`,
          );
        }
        /*
         * 注意：`patch()` 每次都会前置注入 trackball 导入 ⇒ 只能调用一次。
         * 所以像素钳制先用普通 replace，第二处才走 patch ✓（两次调用会导致重复导入 ✗）。
         */
        if (!code.includes(NODE_SCREEN_RADIUS_NEEDLE)) {
          throw new Error(
            "上游 camera.ts 的节点屏幕半径写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${NODE_SCREEN_RADIUS_NEEDLE}`,
          );
        }
        const sized = code
          .replace(NODE_PIXELS_NEEDLE, NODE_PIXELS_PATCHED)
          .replace(NODE_SCREEN_RADIUS_NEEDLE, NODE_SCREEN_RADIUS_PATCHED);
        return { code: patch(sized, ORBIT_BASIS_HEAD, ORBIT_BASIS_PATCHED, "camera.ts 的 orbitBasis()"), map: null };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/renderer.ts")) {
        if (!code.includes(SELECTION_NEEDLE)) {
          throw new Error(
            "上游 renderer.ts 的强调集合写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${SELECTION_NEEDLE}`,
          );
        }
        if (!code.includes(ACTIVE_COLOR_KEY_NEEDLE)) {
          throw new Error(
            "上游 renderer.ts 的强调层颜色记忆化写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${ACTIVE_COLOR_KEY_NEEDLE}`,
          );
        }
        if (!code.includes(SELECT_SCALE_NEEDLE)) {
          throw new Error(
            "上游 renderer.ts 的选中/悬停放大系数变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${SELECT_SCALE_NEEDLE}`,
          );
        }
        if (!code.includes(ARROW_CREATE_NEEDLE) || !code.includes(ARROW_REFRESH_NEEDLE)) {
          throw new Error(
            "上游 renderer.ts 的箭头颜色写法变了：请同步更新 build.mjs 的补丁点。",
          );
        }
        if (!code.includes(ACTIVE_WIDTH_NEEDLE)) {
          throw new Error(
            "上游 renderer.ts 的强调线宽写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${ACTIVE_WIDTH_NEEDLE}`,
          );
        }

        if (!code.includes(RING_NEEDLE)) {
          throw new Error(
            "上游 renderer.ts 的选中光圈参数变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${RING_NEEDLE}`,
          );
        }
        // 这个文件不需要 trackball 的 import
        return {
          code: patchSpaceVisuals(code
            .replace(SELECTION_NEEDLE, SELECTION_PATCHED)
            .replace(ACTIVE_COLOR_KEY_NEEDLE, ACTIVE_COLOR_KEY_PATCHED)
            .replace(ARROW_CREATE_NEEDLE, ARROW_CREATE_PATCHED)
            .replace(ARROW_REFRESH_NEEDLE, ARROW_REFRESH_PATCHED)
            .replace(ACTIVE_WIDTH_NEEDLE, ACTIVE_WIDTH_PATCHED)
            .replace(DUST_NEEDLE, DUST_PATCHED)
            .replace(RING_NEEDLE, RING_PATCHED)
            .replace(SELECT_SCALE_NEEDLE, SELECT_SCALE_PATCHED)),
          map: null,
        };
      }
      if (clean.endsWith("/vendor/upstream/graph3d/palette.ts")) {
        const theme = 'const isDark = element?.dataset.theme === "dark";';
        const watch = 'attributeFilter: ["data-theme"]';
        if (!code.includes(EMPHASIS_RGB_NEEDLE) || !code.includes(theme) || !code.includes(watch)) {
          throw new Error(
            "上游 palette.ts 的 edgeActiveRgb 写法变了：请同步更新 build.mjs 的补丁点。\n"
            + `期望片段：\n${EMPHASIS_RGB_NEEDLE}`,
          );
        }
        return { code: code.replace(EMPHASIS_RGB_NEEDLE, EMPHASIS_RGB_PATCHED)
          .replace(theme, 'const html = typeof document === "undefined" ? null : document.documentElement; const isDark = html?.dataset.theme === "dark" || html?.classList.contains("dark") === true;')
          .replace(watch, 'attributeFilter: ["data-theme", "class"]'), map: null };
      }
      return null;
    },
  };
}

function modulesOf(chunk) {
  if (chunk.modules === undefined) return [];
  return Object.keys(chunk.modules);
}

/**
 * 断言没有引用项目源码。
 *
 * 允许：`dsh-plugin/` 内的文件、以及任意 `node_modules` 下的第三方包（它们被内联进产物）。
 * 拒绝：项目里除 node_modules 之外的任何文件（也就是 `src/**`、`src-tauri/**` 等）。
 */
function assertSelfContained(label, output) {
  const outside = [];
  for (const chunk of output) {
    if (chunk.type !== "chunk") continue;
    for (const id of modulesOf(chunk)) {
      const abs = path.isAbsolute(id) ? id : path.resolve(PLUGIN, id);
      const inPlugin = !path.relative(PLUGIN, abs).startsWith("..");
      const inNodeModules = abs.includes(`${path.sep}node_modules${path.sep}`);
      if (!inPlugin && !inNodeModules) outside.push(id);
    }
  }
  if (outside.length > 0) {
    throw new Error(`${label} 构建引用了项目源码（只允许插件目录 + 内联的第三方包）：\n  ${outside.join("\n  ")}`);
  }
}

async function buildHost(rolldown) {
  const bundle = await rolldown({
    input: HOST_ENTRY,
    platform: "node",
    external: (id) => id.startsWith("@deepseek-ai/") || id.startsWith("node:"),
    plugins: [atAliasPlugin()],
  });
  try {
    const { output } = await bundle.generate({ format: "esm", entryFileNames: "index.js" });
    assertSelfContained("Host 半", output);
    const chunk = output.find((item) => item.type === "chunk");
    if (chunk === undefined) throw new Error("Host 半没有产出 chunk");
    /*
     * `mermaid-runtime.ts` 用 `fileURLToPath(import.meta.url)` 找包根里的 `client.mermaid.js` ✓
     * ⇒ 这条表达式必须原样活到 Host 产物里（被替换 / 摇掉的话运行时路由永远读不到文件 ✗）。
     */
    if (!chunk.code.includes("import.meta.url")) {
      throw new Error("Host 半里丢了 import.meta.url（按需加载的 Mermaid 运行时找不到包根）✗");
    }
    await writeFile(path.join(PLUGIN, "index.js"), chunk.code, "utf8");
    return { bytes: Buffer.byteLength(chunk.code, "utf8"), modules: modulesOf(chunk).length };
  } finally {
    await bundle.close();
  }
}

/** 先单独打包布局 Worker 的源码字符串，供 Blob Worker 使用 */
async function buildWorkerCode(rolldown) {
  const bundle = await rolldown({
    input: WORKER_ENTRY,
    platform: "browser",
    // 上游 engine.ts 里有 `import.meta.env.DEV` 的调试分支；显式置 false（define 的值必须是字符串）
    transform: { define: { "import.meta.env.DEV": "false" } },
    // 节点半径在这里补：adapter.ts 只被 Worker 构建引用（见 nodeSizePatchPlugin 注释）
    // 分量锚点间距也在这里补：topology.ts 只被 Worker 的 layoutCore 引用（见 anchorSpacingPatchPlugin 注释）
    // 平面模式布局（z 恒为 0 / 2D 迭代）同样在 Worker 里生效（layoutCore 只进 Worker ✓）
    plugins: [atAliasPlugin(), nodeSizePatchPlugin(), anchorSpacingPatchPlugin(), flatLayoutPatchPlugin()],
  });
  try {
    const { output } = await bundle.generate({ format: "iife", entryFileNames: "kn-layout-worker.js" });
    assertSelfContained("布局 Worker", output);
    const chunks = output.filter((item) => item.type === "chunk");
    if (chunks.length !== 1) throw new Error(`布局 Worker 应该只有一个 chunk，实际 ${chunks.length} 个`);
    /*
     * **硬断言**：产物里**不得**再出现旧的节点半径公式。
     *
     * 为什么断言"旧公式消失"而不是"新代码存在"：补丁里的 `const hub = 1;` 会被打包器
     * 常量折叠掉（`baseRadius * 1 * 1` ⇒ 直接内联）✗ —— 拿文本找新代码会假失败 ✓。
     * 而"旧公式不存在"是稳定可观测的 ✓，正好把"文件参与了构建但没被补丁"变成构建失败 ✓
     * （这次踩的坑：补丁点挂在了不会执行的构建里，静默失效 ✗）。
     */
    for (const [label, code] of [["布局 Worker", chunks[0].code]]) {
      if (code.includes("0.055 * Math.log2") || code.includes("=== rootId ? 1.22 : 1")) {
        throw new Error(
          `${label} 产物里仍有旧的节点半径公式（按连接数加权 / 根节点 ×1.22）⇒ 补丁没生效。\n`
          + "请检查 nodeSizePatchPlugin 挂在了哪次构建上（adapter.ts 走的是主线程 bundle）。",
        );
      }
    }
    return chunks[0].code;
  } finally {
    await bundle.close();
  }
}

/**
 * 构建**按需加载的 Mermaid 运行时** ✓（`<包根>/client.mermaid.js`）。
 *
 * 为什么单独一个产物 ✗：mermaid 未压缩约 6.8 MB ✓，内联进 `client.js` 会让**每次页面启动**
 * 都多付约 0.45 s 的解析/编译成本 ✗（实测见 `design/mermaid-note-blocks.md` §6）。
 * 拆出去后 `client.js` 回到 ~8.1 MB ✓；只有真的打开含图笔记时，浏览器才用同源 `<script src>`
 * 从宿主路由（`src/host/mermaid-runtime.ts`）取这个 3.4 MB 的 minified IIFE ✓。
 *
 * 几条硬要求：
 * - **IIFE + minify + 单 chunk** ✓（不是模块，不依赖宿主模块表 ✓）；
 * - **自包含** ✓（第三方包内联；不许有 `require("util")` ✓ —— 复用 client 那套补丁 ✓）；
 * - 产物内容 hash 作为 `?v=` 写进 `client.js` ✓ ⇒ 同 URL 内容不变、可 `immutable` 缓存 ✓，
 *   重新构建 URL 自动变化 ✓。
 *
 * @param rolldown - 打包器 ✓。
 * @returns 字节数 + 内容 revision ✓。
 */
async function buildMermaidRuntime(rolldown) {
  const bundle = await rolldown({
    input: MERMAID_RUNTIME_ENTRY,
    platform: "browser",
    transform: { define: { "import.meta.env.DEV": "false" } },
    plugins: [browserUtilProbePatchPlugin()],
  });
  try {
    const { output } = await bundle.generate({
      format: "iife",
      minify: true,
      codeSplitting: false,
      entryFileNames: "client.mermaid.js",
    });
    assertSelfContained("Mermaid 运行时", output);
    const chunks = output.filter((item) => item.type === "chunk");
    if (chunks.length !== 1) {
      throw new Error(`Mermaid 运行时应该只有一个 chunk，实际 ${chunks.length} 个`);
    }
    const code = chunks[0].code;
    if (code.includes('require("util")') || code.includes("require('util')")) {
      throw new Error("Mermaid 运行时里仍有 require(\"util\")：browserUtilProbePatchPlugin 没匹配上 ✗");
    }
    if (/^\s*(?:import|export)\s/m.test(code)) {
      throw new Error("Mermaid 运行时必须是 IIFE：产物里出现了 ESM 的 import/export ✗");
    }
    if (!code.includes("__KN_MERMAID__")) {
      throw new Error("Mermaid 运行时没有导出 __KN_MERMAID__（入口文件被 tree-shake 掉了？）✗");
    }
    const bytes = Buffer.byteLength(code, "utf8");
    if (bytes < 2_000_000 || bytes > 5_000_000) {
      throw new Error(
        `Mermaid 运行时体积异常：${bytes} 字节（minified 预期约 3.4 MB）`
        + " ⇒ 检查 minify 是否生效 / mermaid 是否被漏打包 ✗",
      );
    }
    const rev = createHash("sha1").update(code).digest("hex").slice(0, 12);
    await writeFile(path.join(PLUGIN, "client.mermaid.js"), code, "utf8");
    return { bytes, rev };
  } finally {
    await bundle.close();
  }
}

async function buildClient(rolldown, css, workerSource, mermaidRuntimeRev) {
  const bundle = await rolldown({
    input: CLIENT_ENTRY,
    platform: "browser",
    external: CLIENT_BASELINE,
    // 同上：上游 3D 引擎里的 `import.meta.env.DEV` 分支在插件里应当是关闭的
    transform: {
      define: {
        "import.meta.env.DEV": "false",
        /*
         * **Mermaid 运行时的内容 revision** ✓：client 用它拼 `<script src=…?v=…>` ✓，
         * URL 随构建内容变化 ⇒ 宿主那条路由可以放心 `immutable` 缓存 ✓。
         */
        __KN_MERMAID_RUNTIME_REV__: JSON.stringify(mermaidRuntimeRev),
        /*
         * **Vue 的编译期特性开关**（用户实测：控制台里那条 `Feature flags __VUE_OPTIONS_API__ …` 警告 ✗）。
         *
         * Crepe 内联的是 Vue 的 **esm-bundler** 构建 ✓ ⇒ 它要求这三个全局量在**打包期**被替换掉 ✗，
         * 否则运行时 `initFeatureFlags()` 会 `console.warn` 一遍 —— 值本身有兜底 ✓
         * （`OPTIONS_API` 默认 `true`、另两个默认 `false` ✓），警告纯粹是"没在构建期告诉我" ✗。
         *
         * 这里写的**就是那三个兜底值** ✓ ⇒ 运行时行为一模一样 ✓，只是不再警告 ✓
         * （另两个 `false` 顺带把 devtools / hydration 提示的代码摇掉 ✓，我们不做 SSR ✓）。
         * 将来若确认 Crepe / Milkdown 都没用 Options API，可以把第一个也改成 `false` 换体积 ✓
         * —— 那会**真的删掉** Options API 支持 ✗，所以要单独验证 ✓，别顺手改 ✗。
         */
        __VUE_OPTIONS_API__: "true",
        __VUE_PROD_DEVTOOLS__: "false",
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
      },
    },
    plugins: [
      panelCssPlugin(css),
      layoutWorkerPlugin(workerSource),
      layoutClientPatchPlugin(),
      freeRotationPatchPlugin(),
      /* 客户端这一侧也挂上：万一 topology.ts 也进了主图，锚点间距必须是同一套 ✓ */
      anchorSpacingPatchPlugin(),
      /* 平面模式布局补丁：topology.ts 在主线程被 initialPositions 引用（引擎第一次摆点 ✓） */
      flatLayoutPatchPlugin(),
      atAliasPlugin(),
      /* 浏览器产物里清掉 lodash 的 Node 专用探测（它不是宿主基线模块，见插件注释 ✓） */
      browserUtilProbePatchPlugin(),
      blockMenuPatchPlugin(),
      codeBlockPreviewPatchPlugin(),
      listItemSelectionPatchPlugin(),
    ],
  });
  try {
    const { output } = await bundle.generate({
      format: "cjs",
      /*
       * **不许留动态分块** ✗：DSH 一次请求只取 `<包名>/client.js`，包内 chunk 没有路由支持。
       * 富文本编辑器（Milkdown/Crepe）内部有 `import()`（语言包、特性懒加载 ✗）⇒
       * 这里强制把它们内联进同一个文件，保持"自包含单文件"的既有约定 ✓。
       */
      codeSplitting: false,
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_NAME)}, factory: (require) => {`,
      intro: "var module = { exports: {} }; var exports = module.exports;",
      footer: "return module.exports; } });",
    });
    assertSelfContained("Client 半", output);
  // 节点半径补丁同样要落在客户端产物里（adapter.ts 在主线程 bundle，不在 Worker）
  {
    const text = output.filter((item) => item.type === "chunk").map((item) => item.code).join("\n");
    if (text.includes("0.055 * Math.log2") || text.includes("=== rootId ? 1.22 : 1") || text.includes("* projected.scale, NODE_MIN_PIXELS") || LAYOUT_TIGHTEN_NEEDLE.split("\n").some((line) => text.includes(line))) {
      throw new Error(
        "客户端产物里仍有旧的节点半径公式（按连接数加权 / 根节点 ×1.22）⇒ 节点大小补丁没生效。",
      );
    }
  }    const chunks = output.filter((item) => item.type === "chunk");
    const entry = chunks.find((item) => item.isEntry === true) ?? chunks[0];
    if (entry === undefined) throw new Error("Client 半没有产出 chunk");
    if (chunks.length > 1) {
      throw new Error(
        `Client 半产出了 ${chunks.length} 个 chunk：DSH 的一次请求只取 <包名>/client.js，`
        + "包内动态分块需要额外的 chunk 路由支持，本阶段不支持。",
      );
    }
    const code = entry.code;
    if (!code.startsWith("window.__ModuleLoader__.load(")) {
      throw new Error("Client 半产物开头不是模块加载器注册调用");
    }
    if (!code.trimEnd().endsWith("});")) {
      throw new Error("Client 半产物结尾不是注册调用的收尾");
    }
    /*
     * **只许请求宿主基线模块** ✗：`require("…")` 的每个说明符都必须在基线表里 ✓
     * （`tests/selfcontained.test.mjs` 也断言这条 ✓ —— 这里提前失败，省得构建完才发现 ✓）。
     * 典型坑：第三方包里的 Node 专用探测（见上面 browserUtilProbePatchPlugin ✓）。
     */
    const requests = [...code.matchAll(/require\((["'])([^"']+)\1\)/g)].map((match) => match[2]);
    const unexpected = [...new Set(requests)].filter((id) => !CLIENT_BASELINE.includes(id));
    if (unexpected.length > 0) {
      throw new Error(
        `Client 半请求了宿主基线模块表之外的模块：${unexpected.join(", ")}`
        + " ⇒ 运行时会拿不到它（只能内联，不能 external 到别处）。",
      );
    }
    /*
     * **mermaid 不许再内联进 client.js** ✗：它应该是独立运行时（按需加载 ✓）。
     * 体积上限也钉住 —— 如果哪天打包方式回退，这里先红 ✓。
     */
    const clientBytes = Buffer.byteLength(code, "utf8");
    if (code.includes("init_mermaid_core")) {
      throw new Error("client.js 里仍然内联了 mermaid（应当走按需加载的 client.mermaid.js）✗");
    }
    if (clientBytes > 9_000_000) {
      throw new Error(`client.js 体积 ${clientBytes} 字节，超过 9 MB 上限（mermaid 又被内联进来了？）✗`);
    }
    if (!code.includes("knowledgenet.mermaid.js")) {
      throw new Error("client.js 里缺少按需运行时的路由（shared/routes.ts 常量没被引用？）✗");
    }
    await writeFile(path.join(PLUGIN, "client.js"), code, "utf8");
    return { bytes: Buffer.byteLength(code, "utf8"), modules: modulesOf(entry).length };
  } finally {
    await bundle.close();
  }
}

const rolldownModule = await loadRolldown();
const rolldown = rolldownModule.rolldown ?? rolldownModule.default;
if (typeof rolldown !== "function") {
  throw new Error("rolldown 导出里没有 rolldown() 工厂函数，版本可能不兼容");
}

const panelCss = (await Promise.all(["panel.css", "space-view.css", "note-panels.css", "note-outline.css"]
  .map(name => readFile(path.join(PLUGIN, "src/client", name), "utf8")))).join("\n");
const graphCss = await readFile(path.join(UPSTREAM, "styles/graph.css"), "utf8");
/* 富文本编辑器（Milkdown/Crepe）的样式 + KaTeX 字体，见下面 readEditorCss ✓ */
const editorCss = await readEditorCss();
/*
 * 拼接顺序很关键 ✗：**覆盖样式必须放在最后** ✓。
 * panel.css 里写同样的规则会被后拼进来的 Crepe CSS 压住（权重相同 ⇒ 后者赢 ✗），
 * 那正是"表格看不出是表格"的成因之一 ✓。
 */
const editorOverridesCss = await readFile(path.join(PLUGIN, "src/client/editor-overrides.css"), "utf8");
const css = `${panelCss}\n${graphCss}\n${editorCss}\n${editorOverridesCss}`;

/**
 * 富文本编辑器要用的 CSS：**构建期读文件拼成一份**，随面板 CSS 一起注入 shadowRoot ✓。
 *
 * 为什么必须自己读、自己内联 ✗：
 * - Shadow DOM 里**不会**继承宿主的全局样式，第三方 CSS 必须明确注入 ✓；
 * - 插件产物要求**自包含**（运行时不保证存在额外 chunk / 字体文件 ✗）⇒
 *   KaTeX 的 `url(fonts/*.woff2)` 必须换成 data URI ✓，否则公式会退化成方块 ✓；
 * - rolldown 不处理 CSS 导入（没有 CSS 插件 ✗）⇒ 走 build.mjs 读文件这条既有路径 ✓。
 *
 * @returns 拼好的 CSS 文本 ✓。
 */
async function readEditorCss() {
  const parts = [];
  /** 已经内联过的文件（按绝对路径去重 ✓ —— KaTeX 会被多处引用 ✗） */
  const visited = new Set();
  /**
   * 解析一条 `@import` 的目标 ✓。
   *
   * 策略（按顺序）：
   * 1. 相对路径 ⇒ 按「引用者所在目录」算 ✓；
   * 2. 从引用者所在目录**向上**找 `node_modules`（Node 的解析顺序 ✓）；
   * 3. `@milkdown/kit/...` 是**再导出包** ⇒ 真实文件在它的 `lib/` 下 ✓；
   * 4. 都找不到 ⇒ 用一份**预先建好的 CSS 索引**按路径后缀匹配 ✓
   *    （pnpm 的目录名带哈希 ✗，后缀匹配最稳 ✓）。
   *
   * @param spec - `@import` 里的字符串。
   * @param fromFile - 谁引用的（绝对路径）。
   * @returns 绝对路径，或 undefined（找不到）。
   */
  const cssIndex = [];
  const indexCss = async (dir, depth) => {
    if (depth > 8) return;
    let items = [];
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        await indexCss(full, depth + 1);
      } else if (item.name.endsWith(".css")) {
        cssIndex.push(full.replace(/\\/g, "/"));
      }
    }
  };
  await indexCss(path.join(PLUGIN, "node_modules"), 0);

  const resolveImport = (spec, fromFile) => {
    const candidates = [];
    if (spec.startsWith(".") || spec.startsWith("/")) {
      candidates.push(path.resolve(path.dirname(fromFile), spec));
    } else {
      let dir = path.dirname(fromFile);
      for (let depth = 0; depth < 8; depth += 1) {
        candidates.push(path.join(dir, "node_modules", spec));
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      candidates.push(path.join(PLUGIN, "node_modules", spec));
      if (spec.startsWith("@milkdown/kit/")) {
        candidates.push(path.join(PLUGIN, "node_modules/@milkdown/kit/lib", spec.slice("@milkdown/kit/".length)));
      }
      /*
       * `@milkdown/*` 各包同样把产物放在 `lib/` 下 ✓，且包内的 `view/`、`style/`
       * 中间层在发布产物里**可能被压平** ✗（`@milkdown/prose/view/style/prosemirror.css`
       * 实际是 `@milkdown/prose/lib/style/prosemirror.css` ✓）⇒ 逐个去掉中间层再试 ✓。
       */
      if (spec.startsWith("@milkdown/")) {
        const [scope, pkg, ...rest] = spec.split("/");
        for (let drop = 0; drop < rest.length; drop += 1) {
          candidates.push(path.join(PLUGIN, "node_modules", scope, pkg, "lib", ...rest.slice(drop)));
        }
      }
    }
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    /*
     * 后缀匹配：先试"包内 + 尾部两段"✓（例如 `style/prosemirror.css` ✓），
     * 再退到"包内 + 文件名"✓ —— 发布产物会把中间层压平 ✗
     * （`@milkdown/prose/view/style/prosemirror.css` 实际在 `…/prose/lib/style/prosemirror.css` ✓），
     * 所以不能按完整 spec 后缀找 ✓。
     */
    const normalized = spec.replace(/\\/g, "/");
    const inPackage = (file) => {
      if (normalized.startsWith("@")) {
        const [scope, pkg] = normalized.split("/");
        return file.includes(`/node_modules/${scope}/${pkg}/`);
      }
      const pkg = normalized.split("/")[0];
      return file.includes(`/node_modules/${pkg}/`);
    };
    const tailTwo = normalized.split("/").slice(-2).join("/");
    const base = normalized.split("/").pop();
    const candidatesInPackage = cssIndex.filter(inPackage);
    return (
      candidatesInPackage.find((file) => file.endsWith(`/${tailTwo}`))
      ?? candidatesInPackage.find((file) => file.endsWith(`/${base}`))
    );
  };
  /**
   * **递归展开 `@import`** ✗。
   *
   * 为什么必须做：Crepe 的样式是一棵 `@import` 树（classic 主题导入
   * `./prosemirror.css`、`./reset.css`、…，`cursor.css` 导入 gapcursor 与虚拟光标，
   * `latex.css` 导入 KaTeX ✓）。而我们是**按文本拼接**进一个 `<style>` 的 ✓ ⇒
   * 那些 `@import` 原样留着 ⇒ 浏览器把裸包名当 URL 去请求 ⇒ **拿不到 ⇒ 样式残缺** ✗
   * —— 用户截图里"表格看不出是表格"就是这么来的 ✓。
   *
   * @param css - 待处理文本。
   * @param fromFile - 该文本来自哪个文件。
   * @returns 展开后的文本 ✓。
   */
  const inlineImports = async (css, fromFile) => {
    let out = css;
    const specs = [...out.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)].map((match) => match[1]);
    for (const spec of specs) {
      const file = resolveImport(spec, fromFile);
      if (file === undefined) {
        throw new Error(`样式 @import 解析不到：${spec}（来自 ${path.basename(fromFile)}）✗`);
      }
      let content = "";
      if (!visited.has(file)) {
        visited.add(file);
        content = await inlineImports(await readFile(file, "utf8"), file);
      }
      out = out.replace(
        new RegExp(`@import\\s+['"]${spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]\\s*;`),
        `\n/* 已就地展开：${spec} ✓ */\n${content}\n`,
      );
    }
    return out;
  };
  /**
   * **必需**资源：缺失就构建失败 ✗（复查：`continue` 跳过会让"构建成功但公式/表格没样式"✗）。
   * @param file - 绝对路径。
   * @param label - 报错里用的名字。
   * @returns 文件内容 ✓。
   */
  const required = async (file, label) => {
    if (!existsSync(file)) {
      throw new Error(`富文本编辑器必需的样式缺失：${label}（${file}）⇒ 构建不能继续 ✗`);
    }
    visited.add(file);
    return await inlineImports(await readFile(file, "utf8"), file);
  };
  /*
   * 只取我们用到的 feature 的样式（ai / diff 那些没用上，不塞进产物 ✗）；
   * `style.css`（classic 主题变量）随后覆盖它们 ✓。
   */
  const common = [
    "reset",
    "prosemirror",
    "block-edit",
    "code-mirror",
    "cursor",
    "image-block",
    "latex",
    "link-tooltip",
    "list-item",
    "placeholder",
    "table",
    "toolbar",
    "top-bar",
  ];
  for (const name of common) {
    const file = path.join(PLUGIN, "node_modules/@milkdown/crepe/lib/theme/common", `${name}.css`);
    parts.push(`/* crepe: ${name} */\n${await required(file, `crepe common/${name}.css`)}`);
  }
  parts.push(`/* crepe: classic */\n${await required(
    path.join(PLUGIN, "node_modules/@milkdown/crepe/lib/theme/crepe/style.css"),
    "crepe classic 主题",
  )}`);

  /*
   * KaTeX：CSS + **字体转 data URI** ✓。
   *
   * 复查要求：不能留下未发布的资源请求 ✗ —— KaTeX 的 `src:` 里通常同时列 woff2/woff/ttf，
   * 只换 woff2 的话其余格式仍然是 `url(fonts/…)` ⇒ Shadow DOM 里会去请求不存在的文件 ✓。
   * 所以这里把每个 `@font-face` 的 `src:` **整段重写成唯一的 woff2 data URI** ✓。
   */
  const katexDir = path.join(PLUGIN, "node_modules/katex/dist");
  /* KaTeX 会同时被 latex.css 的 @import 引用 ⇒ 这里先标记，保证只内联一份 ✓ */
  visited.add(path.join(katexDir, "katex.min.css"));
  let text = await required(path.join(katexDir, "katex.min.css"), "katex.min.css");
  const fontDir = path.join(katexDir, "fonts");
  let inlined = 0;
  /* 先把**要用到的** woff2 全部读进内存 ✓（replace 回调里不能 await ✗） */
  const needed = [...new Set([...text.matchAll(/url\((fonts\/[^)]*?\.woff2)\)/g)].map((match) => match[1]))];
  const fontData = new Map();
  for (const relative of needed) {
    const file = path.join(katexDir, relative);
    if (!existsSync(file)) {
      throw new Error(`KaTeX 字体缺失：${relative} ⇒ 公式会显示不全，构建不能继续 ✗`);
    }
    fontData.set(relative, (await readFile(file)).toString("base64"));
  }
  /* 压缩后的 CSS 里 `src:` 后面直接就是 `}`（没有分号 ✗）⇒ 两种终止符都要认 ✓ */
  text = text.replace(/src:([^;}]*)([;}])/g, (whole, body, terminator) => {
    const woff2 = /url\((fonts\/[^)]*?\.woff2)\)/.exec(body);
    if (woff2 === null) return whole;
    const data = fontData.get(woff2[1]);
    if (data === undefined) return whole;
    inlined += 1;
    return `src:url(data:font/woff2;base64,${data}) format("woff2")${terminator}`;
  });
  if (inlined === 0) {
    throw new Error("KaTeX 字体一个都没内联成功 ⇒ 公式字体在 Shadow DOM 里会 404 ✗");
  }
  const leftover = /url\((?!data:)([^)]*?(woff2?|ttf|otf))\)/.exec(text);
  if (leftover !== null) {
    throw new Error(`KaTeX 样式里仍残留在包外请求的字体：${leftover[1]} ✗`);
  }
  parts.push(`/* katex（${inlined} 个字体已内联为 data URI ✓）*/\n${text}`);
  /*
   * **最后再确认一次没有"活着的" @import** ✗。
   * 留一个下来，浏览器就会把它当 URL 去请求（裸包名必然失败 ✗）⇒
   * 那条 `@import` 引入的整套样式（表格 / 光标 / KaTeX 布局 …）都会缺失 ✓，
   * 而构建还会"成功"—— 这正是用户截图那个"表格看不出是表格"的成因 ✓。
   */
  const dangling = parts.find((part) => /@import\s+['"]/.test(part));
  if (dangling !== undefined) {
    throw new Error("注入的样式里仍有未展开的 @import（样式会残缺 ✗）");
  }
  return parts.join("\n");
}

/*
 * 四次构建都在「插件目录下临时挂了父项目 node_modules」的作用域里跑：
 * 这样 `three` / `d3-force-3d` 由打包器**按原生规则**解析并内联，而不是被静默当成 external ✓。
 */
const { host, workerCode, client, mermaidRuntime } = await withProjectModules(async () => {
  const hostHalf = await buildHost(rolldown);
  const workerSource = await buildWorkerCode(rolldown);
  /* 先建运行时 ✓：client 需要用它的内容 hash 做 `?v=`（immutable 缓存 ✓） */
  const runtime = await buildMermaidRuntime(rolldown);
  const clientHalf = await buildClient(rolldown, css, workerSource, runtime.rev);
  return { host: hostHalf, workerCode: workerSource, client: clientHalf, mermaidRuntime: runtime };
});

console.log(`Host 半    index.js  ${host.bytes} 字节，${host.modules} 个模块`);
console.log(`布局 Worker 源码      ${Buffer.byteLength(workerCode, "utf8")} 字节（内联为 Blob）`);
console.log(`Client 半  client.js ${client.bytes} 字节，${client.modules} 个模块`);
console.log(`Mermaid 运行时 client.mermaid.js ${mermaidRuntime.bytes} 字节（rev ${mermaidRuntime.rev}，按需加载）`);
console.log("自包含检查通过：没有引用项目源码（第三方包已内联）");
