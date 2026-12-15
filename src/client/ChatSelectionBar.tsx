/**
 * 对话和工作区文件划词 → 选目标节点（推荐 + 搜索）→ 记疑问或添加前置。
 *
 * 设计要点：
 * - **不碰宿主的业务 DOM**：只读宿主给的稳定标记（`[data-conversation-content]` /
 *   `[data-text-interaction-surface]` 等 ✓），不修改宿主自己的节点与状态 ✓。
 * - **和宿主那条「引用」浮条合流** ✓：宿主划词后本来就会弹一条浮层（`text-interaction` ✓），
 *   我们把自己的胶囊**挂进那条浮层里**（并排、同一套外观 ✓）⇒ 只有一条浮条、一次定位，
 *   不会出现"两条浮条重叠 / 一个显示另一个不显示"✗（用户 2026-11 的反馈 ✓）。
 *   宿主没开浮层时退回"自己浮在选区上方"✓（外观仍是同一颗胶囊 ✓）。
 * - **多选**：点「添加节点」后打开收集弹窗，把这块文字变成第一个标签 ✓；
 *   之后继续在对话里划词就继续追加（同一句重复划只算一条），一个标签 = 一个节点 ✓。
 * - **目标节点**：给 2–3 个推荐（当前聚焦 → 最近加过前置的 → 最近聚焦的），
 *   外加**搜索**（走宿主 `POST {kind:'search-nodes'}`，与模型看到的同一套检索）。
 * - 每一步都上报（`chat-selection/…`），出问题可从 `kn_status` 自证。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { GRAPH_API_ROUTE } from "../shared/routes.ts";
import { makeTranslator } from "./card-model.ts";
import { pickWorkspacePath } from "./workspace-path.ts";
import { CandidateDialog, type PrerequisiteCandidate } from "./ConfirmDialog.tsx";
import { ensureGraphMenuStyle } from "./GraphContextMenu.tsx";
import { duplicateTitles, nodeDetail } from "./node-search.ts";
import {
  defaultTitle,
  keepKnownTargets,
  MAX_SNIPPETS,
  normalizeSnippet,
  readLastSessionId,
  recommendTargets,
  rememberId,
  MRU_KEY,
  type PrereqDraft,
  type StoredMemory,
} from "./chat-selection.ts";
import { notifyLibraryChanged, readCurrentContext, readNodeTitle } from "./current-context.ts";
import { QuestionCapture } from "./QuestionCapture.tsx";
import { QUESTION_ZH } from "./node-questions-client.ts";
import { chatQuestionSource, chatTurnGroup } from "./question-navigation.ts";
import { fileName, previewAnchor, previewStillOpen, selectedFileText, type PreviewSelection } from "./file-selection.ts";
import { MatchText, UiIcon } from "./PanelDetails.tsx";
import type { ChatQuestionSource, QuestionGroupSourceInput } from "../shared/node-questions.ts";
type CaptureSource = ChatQuestionSource | PreviewSelection["source"];

/** 浮条当前的落点与所属浮层（`host` = 宿主的划词浮层；`null` = 自己定位 ✓） */
interface SelectionBarState {
  x: number;
  y: number;
  text: string;
  host: HTMLElement | null;
  file?: PreviewSelection;
  questionSource?: CaptureSource;
  /** 聊天按轮次分组，文件按来源文档分组。 */
  turnGroup?: { title: string; source: QuestionGroupSourceInput };
}

export interface ChatSelectionBarProps {
  copy: {
    addPrereq: string;
    addNode?: string;
    addStandalone?: string;
    createNodeDone?: string;
    createNodeFailed?: string;
    createLibraryFailed?: string;
    noWorkspace?: string;
    nothingSelected?: string;
    /* 注：`multiTitle` / `multiSubtitle` / `multiPlaceholder` 的声明见下面的 @deprecated 区块 */
    multiCount?: (count: number) => string;
    /** 可选：「被添加的知识点」标签 */
    multiLabel?: string;
    /** 可选：标签框下方那行说明（现在只说明"划词会自动追加"） */
    multiDetails?: string;
    /**
     * 以下三项**已不再渲染** ✓（用户要求：去掉标题、删掉副标题、不许手动输入新标签）。
     *
     * 先保留声明（宿主仍在传，删掉会牵动 `index.ts` 与文案文件）；
     * 真正清理时**三处一起删**：本接口、`src/client/index.ts` 的 copy、以及重建后的 `client.js`。
     */
    /** @deprecated 弹窗标题「收集知识点」（用户要求去掉） */
    multiTitle?: string;
    /** @deprecated 标题下的副标题（用户要求删除） */
    multiSubtitle?: string;
    /** @deprecated 手动输入新标签的占位符（输入框已移除） */
    multiPlaceholder?: string;
    /** @deprecated 标签组右侧的「点击标签可修改名称」（已删除） */
    multiHint?: string;
    /** @deprecated 旧第二层弹窗的标题（合并后不再渲染） */
    pickTitle?: string;
    /** @deprecated 旧第二层弹窗的副标题（合并后不再渲染） */
    pickHint?: string;
    /** @deprecated 旧弹窗的"前置名称"输入框标签（合并后不再渲染） */
    titleLabel?: string;
    /** 可选：弹窗里「添加为前置」那个选项的文字（与 `addStandalone` 二选一） */
    multiAsPrereq?: string;
    multi: string;
    selected: (count: number) => string;
    done: string;
    cancel: string;
    recommended: string;
    searchHint: string;
    searching: string;
    noResult: string;
    confirm: string;
    added: string;
    failed: string;
    reuse: string;
    createAnyway: string;
    candidatesTitle: string;
    candidatesMessage: string;
    /** 可选：正在读当前库的节点表（推荐加载中） */
    loadingNodes?: string;
    /** 可选：当前库没有可推荐的最近节点 */
    noRecommend?: string;
    /** 可选：「添加为谁的前置」小节标题 */
    targetSection?: string;
    /** 可选：搜索框上方的标签 */
    searchLabel?: string;
    /** 可选：搜索框里的占位符 */
    searchPlaceholder?: string;
    /** 可选：有输入时的结果区标题（没输入时用 `recommended`） */
    resultsLabel?: string;
    /** 可选：结果行右侧的动作提示（选中时显示 ✓） */
    selectMark?: string;
    /** 可选：底部状态行——还没选目标 */
    statusPick?: string;
    /** 可选：底部状态行——已选目标（设计稿：`添加为 X 的前置`） */
    statusSelected?: (title: string) => string;
  };
  /** 逐步上报 */
  report?: (step: string, detail?: Record<string, unknown> | null) => void;
  /** 宿主 / 插件的翻译函数 ✓（缺 `copy` 的字段时用它补 ✓） */
  t?: unknown;
  /** 标准 props：工作区快照选择器（判断当前工作区是不是知识库） */
  useWorkspaces?: (selector: (snapshot: unknown) => unknown) => unknown;
  /** 标准 props：当前会话 id */
  sessionId?: string;
}

/** 浮条的样式（light DOM，注入 head） */
const STYLE_ID = "knowledgenet-selection-style";

/** 搜索框的 id（`<label htmlFor>` 要指到它上面） */
const PICK_SEARCH_ID = "knowledgenet-pick-search";

/** File selections are rendered independently of the host's chat quote capsule. */
const documentActionCss = `
.kn-sel-bar[data-file] { z-index: 10001; gap: 3px; padding: 3px; box-sizing: border-box;
  color: var(--dsw-alias-label-primary); border-radius: 13px; background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1); box-shadow: 0 1px 4px rgb(0 0 0 / 7%), 0 6px 20px rgb(0 0 0 / 11%); }
.kn-sel-bar[data-file] .kn-sel-action { gap: 5px; padding: 5px 9px; border-radius: 9px; min-height: 28px;
  font-size: 12.5px; line-height: 18px; font-weight: 500; box-shadow: none; background: transparent; }
.kn-sel-bar[data-file]::before { content: ""; order: 1; flex: none; width: 1px; height: 15px; background: var(--dsw-alias-border-l2); }
.kn-sel-bar[data-file] .kn-sel-action:last-child { order: 2; }
.kn-sel-bar[data-file] svg { flex: none; width: 15px; height: 15px; color: var(--dsw-alias-brand-primary); }
[data-question-document-action] { background: transparent; }
.kn-sel-bar[data-file] .kn-sel-action:is(:hover,:focus-visible), [data-question-document-action]:is(:hover,:focus-visible) {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
.kn-sel-bar[data-file] .kn-sel-action:focus-visible { outline: 1px solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
@media (prefers-reduced-motion: no-preference) {
  .kn-sel-bar[data-file] .kn-sel-action, [data-question-document-action] { transition: background-color 100ms ease; }
}
`;

function ensureStyle(): void {
  if (typeof document === "undefined") return;
  const rules = [
    /*
     * 浮条与它的遮罩：浮条是 root 作用域，拿不到面板的 `.kn-modal*` 样式 ⇒ 自带一份 ✓。
     * 遮罩 z-index 要高于浮条（10001）与菜单（10002）✓。
     * （弹窗本体已改成设计稿的 `.kn-pick-dialog` 系列，旧的 `.kn-sel-modal*` / 文本框样式已删 ✓）
     */
    ".kn-sel-mask {",
    "  position: fixed; inset: 0; z-index: 10003; display: flex; align-items: center; justify-content: center;",
    "  background: rgb(0 0 0 / 6%); pointer-events: none; }",
    /*
     * **「添加节点」与宿主自己的划词「引用」用同一套外观** ✓（用户 2026-11 的要求）。
     *
     * 参照物 = 宿主 `message-quotes/src/client/QuoteSelection.module.css` 的 `.action` ✓
     * （对话里划词后那颗「引用」胶囊就是它 ✓）。逐项照抄 ✓：`5px 10px` 内边距、`999px` 胶囊、
     * `corner-shape: round`、`--dsw-alias-button-floating-fill` 底、压边的 `--dsw-elevation-panel` 投影、
     * `--dsw-font-xs-13` 字、悬停/聚焦换成 `--dsw-alias-button-floating-hover` ✓。
     *
     * 为什么不再自造一套（用户实测反馈 ✗）：宿主划词后本来就会弹那颗「引用」胶囊 ✓，
     * 我们那条方角白底浮条又落在同一个位置 ⇒ 两条浮层叠在一起，用户看到的是
     * "浮条重叠 / 一个显示另一个不显示"✗（截图 ✓）。现在形状与配色**完全一致**，
     * 并且直接**挂进宿主那条浮层**里并排显示 ✓（见下面的 `.kn-sel-bar`）。
     * 数值由 `tests/selection-action-style.test.mjs` 与宿主源码逐项比对钉住 ✓。
     */
    ".kn-sel-action {",
    "  padding: 5px 10px; border: none; border-radius: 999px; corner-shape: round;",
    "  background: var(--dsw-alias-button-floating-fill);",
    "  --dsw-elevation-stroke-color: var(--dsw-alias-border-l3);",
    "  box-shadow: var(--dsw-elevation-panel);",
    "  color: var(--dsw-alias-label-primary);",
    "  font: var(--dsw-font-xs-13); cursor: pointer; }",
    ".kn-sel-action:focus-visible { background: var(--dsw-alias-button-floating-hover); }",
    "@media (hover: hover) { .kn-sel-action:hover { background: var(--dsw-alias-button-floating-hover); } }",
    /*
     * **挂进宿主的划词浮层**（`[data-text-interaction-surface]`）✓：
     * 和「引用」胶囊并排、同一条浮条、由宿主统一定位（按选区居中、夹在可视区内、跟着滚动走）✓。
     * 只要一颗按钮 + 左边 6px 间隔，容器本身不画任何底/边/影 —— 视觉上就是宿主那颗胶囊的兄弟 ✓。
     */
    ".kn-sel-bar { display: inline-flex; align-items: center; gap: 6px; vertical-align: middle; }",
    ".kn-sel-bar .kn-sel-action { display: inline-flex; align-items: center; justify-content: center; text-align: center; min-width: 0; }",
    "[data-text-interaction-surface] .kn-sel-bar { margin-left: 6px; }",
    /*
     * 宿主**没有**开浮层时（没装「引用」插件 / 这次不适用 / 还没放好）自己浮在选区上方 ✓ ——
     * 位置还是以前那条：胶囊中心对着选区中心、`bar.y - 40`（见下面的行内 style ✓）。
     */
    ".kn-sel-bar-float { position: fixed; z-index: 10001; transform: translateX(-50%); }",
    ".kn-sel-bar-float { width: max-content; max-width: calc(100vw - 16px); }",
    ".kn-sel-bar-float .kn-sel-action { overflow-wrap: anywhere; }",
    documentActionCss,
    ".kn-ms-label-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }",
    `
    .kn-pick-dialog {
      pointer-events: auto;
      --pick-accent: var(--dsw-alias-brand-primary);
      --pick-tint: color-mix(in srgb, var(--pick-accent) 8%, var(--dsw-alias-bg-layer-1));
      --pick-focus: color-mix(in srgb, var(--pick-accent) 13%, transparent);
      --pick-quiet: var(--dsw-alias-label-secondary);
      --pick-line: var(--dsw-alias-border-l1);
      --pick-pad: clamp(14px, 4vw, 20px);
      display: flex; flex-direction: column; box-sizing: border-box; width: min(462px, calc(100vw - 24px));
      max-height: calc(100dvh - 24px); overflow: hidden; overscroll-behavior: contain; scrollbar-width: thin;
      overflow-wrap: anywhere; font-size: 13px; line-height: 1.5;
      border: 1px solid var(--pick-line); border-radius: 17px;
      background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
      box-shadow: 0 2px 5px rgb(0 0 0 / 5%), 0 10px 25px rgb(0 0 0 / 9%), 0 22px 60px rgb(0 0 0 / 11%);
    }
    .kn-pick-dialog :is(input, button) { box-sizing: border-box; }
    .kn-pick-dialog .kn-glyph { flex: none; }
    .kn-pick-head { flex: none; padding: 10px var(--pick-pad) 8px; }
    .kn-ms-drag { height: 4px; width: 38px; margin-inline: auto; border-radius: 8px; background: var(--dsw-alias-border-l2); }
    .kn-pick-head:hover .kn-ms-drag { background: var(--dsw-alias-state-idle-primary); }
    .kn-pick-content {
      min-height: 0; padding: 0 var(--pick-pad) 16px; overflow: auto; scrollbar-width: thin;
      scroll-padding-block: 10px; overscroll-behavior: contain;
    }
    .kn-pick-label { font-weight: 600; font-size: 15px; }
    .kn-ms-label-row > .kn-glyph { color: var(--pick-accent); }
    .kn-ms-label-row > small { margin-inline-start: auto; color: var(--pick-quiet); font-size: 12px; font-variant-numeric: tabular-nums; }
    .kn-ms-label-row > small[data-full=true] { color: var(--dsw-alias-state-warn-primary); font-weight: 600; }
    .kn-ms-composer {
      display: flex; flex-wrap: wrap; align-content: flex-start; gap: 6px; max-height: clamp(78px, 23dvh, 166px);
      overflow: auto; scrollbar-width: thin; scroll-padding: 6px; padding: 3px; margin: -3px;
    }
    .kn-ms-chip {
      display: inline-flex; align-items: center; gap: 4px; box-sizing: border-box; min-width: 0; max-width: 100%;
      min-height: 32px; padding: 2px 3px 2px 10px; border-radius: 9px;
      border: 1px solid color-mix(in srgb, var(--pick-accent) 17%, transparent);
      background: var(--pick-tint); color: var(--dsw-alias-label-primary);
    }
    .kn-ms-chip:hover { border-color: color-mix(in srgb, var(--pick-accent) 40%, transparent); }
    .kn-ms-chip:focus-within { border-color: var(--pick-accent); background: var(--dsw-alias-bg-layer-1); box-shadow: 0 0 0 3px var(--pick-focus); }
    .kn-ms-chip input {
      field-sizing: content; width: auto; min-width: 1.8em; padding: 0; border: 0; outline: 0; background: transparent;
      color: inherit; font: inherit; text-overflow: ellipsis;
    }
    .kn-ms-chip input:focus { text-overflow: clip; }
    .kn-ms-chip:has([aria-invalid=true]) { border-color: var(--dsw-alias-state-error-primary); }
    .kn-ms-remove {
      display: grid; flex: none; place-items: center; width: 24px; height: 24px; padding: 0;
      border: 0; border-radius: 6px; background: transparent; color: var(--pick-quiet); cursor: pointer;
    }
    .kn-ms-remove:hover { background: var(--pick-focus); color: var(--pick-accent); }
    .kn-ms-placeholder { align-self: center; padding: 7px 0; color: var(--pick-quiet); font-size: 12px; }
    .kn-ms-details { margin-top: 7px; font-size: 12px; color: var(--pick-quiet); }
    .kn-ms-mode {
      display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 3px; margin-top: 16px; padding: 3px;
      background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, var(--dsw-alias-bg-layer-1)); border-radius: 11px;
    }
    .kn-ms-radio {
      display: grid; grid-template-columns: 16px minmax(0,auto); justify-content: center; align-items: center;
      column-gap: 6px; padding: 7px; border-radius: 8px; cursor: pointer; color: var(--pick-quiet);
      font-weight: 500; text-align: center;
    }
    .kn-ms-radio input, .kn-ms-radio svg { grid-area: 1 / 1; }
    .kn-ms-radio input { margin: 0; width: 16px; height: 16px; cursor: pointer; opacity: 0; }
    .kn-ms-radio svg { pointer-events: none; }
    .kn-ms-radio:has(:checked) {
      color: var(--pick-accent); background: var(--dsw-alias-bg-layer-1); font-weight: 600;
      box-shadow: 0 0 0 1px rgb(0 0 0 / 3%), 0 1px 4px rgb(0 0 0 / 9%);
    }
    .kn-ms-radio:hover:not(:has(:checked)) { color: var(--dsw-alias-label-primary); }
    .kn-ms-radio:has(:focus-visible), .kn-pick-dialog button:focus-visible { outline: 2px solid var(--pick-accent); outline-offset: -2px; }
    .kn-pick-target { margin-top: 16px; }
    .kn-pick-section { margin-bottom: 7px; font-size: 13px; font-weight: 600; }
    .kn-pick-group { display: flex; align-items: center; gap: 6px; margin: 12px 0 5px; font-size: 12px; color: var(--pick-quiet); }
    .kn-search-wrap {
      display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 11px; box-sizing: border-box;
      border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1);
    }
    .kn-search-wrap:focus-within { outline: 1px solid var(--pick-accent); outline-offset: -1px; box-shadow: 0 0 0 3px var(--pick-focus); }
    .kn-search-wrap svg { flex: none; width: 16px; height: 16px; color: var(--pick-quiet); }
    .kn-search-input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; }
    .kn-search-input::placeholder { color: var(--pick-quiet); }
    .kn-pick-results {
      display: flex; flex-direction: column; gap: 2px; max-height: min(200px, 31dvh); overflow: auto;
      scrollbar-width: thin; scroll-padding: 4px; overscroll-behavior: contain;
    }
    .kn-pick-row {
      display: flex; flex: none; align-items: center; gap: 9px; width: 100%; min-height: 37px; padding: 6px 10px;
      border: 1px solid transparent; border-radius: 9px; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer;
    }
    .kn-pick-row > svg { color: var(--pick-quiet); }
    .kn-pick-row:hover { background: var(--dsw-alias-bg-layer-2); }
    .kn-pick-row[aria-pressed=true] { background: var(--pick-tint); border-color: color-mix(in srgb, var(--pick-accent) 22%, transparent); }
    .kn-pick-row[aria-pressed=true] > svg, .kn-pick-row[aria-pressed=true] .kn-pick-row-mark { color: var(--pick-accent); }
    .kn-pick-row-name { min-width: 0; flex: 1; }
    .kn-pick-row-name > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .kn-pick-row-name mark { background: transparent; color: var(--pick-accent); font-weight: 600; }
    .kn-pick-row-name small { color: var(--pick-quiet); font-size: 11.5px; }
    .kn-pick-row-mark { display: inline-flex; align-items: center; justify-content: center; flex: none; max-width: 40%; text-align: center; font-size: 12px; color: var(--pick-quiet); }
    .kn-pick-empty { margin: 0; padding: 8px 0; font-size: 12px; color: var(--pick-quiet); }
    .kn-pick-foot {
      flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px;
      padding: 13px var(--pick-pad); border-top: 1px solid var(--pick-line);
    }
    .kn-pick-status { flex: 1 1 116px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--pick-quiet); }
    .kn-pick-actions { display: flex; gap: 8px; max-width: 100%; margin-inline-start: auto; }
    .kn-pick-btn {
      display: inline-flex; align-items: center; justify-content: center; text-align: center; min-width: 0; min-height: 34px;
      padding: 5px 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px;
      background: transparent; color: inherit; font: inherit; cursor: pointer;
    }
    .kn-pick-btn:hover:enabled { background: var(--dsw-alias-bg-layer-2); }
    .kn-pick-btn.is-primary { border-color: transparent; background: var(--pick-accent); color: var(--dsw-alias-bg-layer-1); font-weight: 600; }
    .kn-pick-btn.is-primary:hover:enabled { background: color-mix(in srgb, var(--pick-accent) 90%, var(--dsw-alias-label-primary)); }
    .kn-pick-btn.is-primary:focus-visible { outline-color: var(--dsw-alias-bg-layer-1); outline-offset: -4px; }
    .kn-pick-btn.is-primary:disabled { opacity: .48; cursor: not-allowed; }
    .kn-pick-dialog[aria-busy=true] { cursor: progress; }
    .kn-pick-error { flex: none; max-height: 18dvh; overflow: auto; scrollbar-width: thin; margin: 0 var(--pick-pad) 14px; font-size: 12px; color: var(--dsw-alias-state-error-primary); }
    @media (max-width: 380px) {
      .kn-pick-foot { padding-block: 10px; }
      .kn-pick-status { flex-basis: 100%; }
      .kn-pick-actions { width: 100%; }
      .kn-pick-btn { flex: 1 1 auto; padding-inline: 8px; }
      .kn-ms-radio { font-size: 12px; }
    }
    @media (max-height: 340px) {
      .kn-pick-dialog { display: block; overflow: auto; }
      .kn-pick-content { overflow: visible; }
    }
    @media (forced-colors: active) {
      .kn-ms-radio input { opacity: 1; }
      .kn-ms-radio svg { display: none; }
      .kn-pick-row[aria-pressed=true] { border-color: Highlight; }
    }
    @media (prefers-reduced-motion: no-preference) {
      .kn-pick-dialog, .kn-ms-chip, .kn-pick-target { animation: kn-pick-appear 145ms ease-out; }
      .kn-pick-dialog :is(button, .kn-ms-radio, .kn-ms-drag, .kn-ms-chip, .kn-search-wrap) { transition: color 125ms ease, background-color 125ms ease, border-color 125ms ease, box-shadow 125ms ease; }
      @keyframes kn-pick-appear { from { opacity: 0; } }
    }
    `,
  ].join("\n");
  /*
   * 已经存在同 id 的 `<style>` 时**更新内容，不能直接 return** ✓。
   *
   * 为什么（用户实测 ✗）：插件重新安装/重新加载客户端半时页面并没有整体刷新，
   * 上一版留下的 `<style id="…">` 还在 head 里 ⇒ 直接 return 的话这一版**新增与修改的规则一条都进不去**，
   * 表现为"弹窗只有一半样式、放大镜被撑成巨型" ✗。样式表和代码一样，必须跟着这一版走 ✓。
   */
  const existing = document.getElementById(STYLE_ID);
  if (existing !== null) {
    if (existing.textContent !== rules) existing.textContent = rules;
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = rules;
  document.head.append(style);
}

function readMemory(): StoredMemory {
  try {
    const raw = localStorage.getItem(MRU_KEY);
    if (raw === null) return { recentFocus: [], recentPrereqTargets: [] };
    const parsed = JSON.parse(raw) as Partial<StoredMemory>;
    return {
      recentFocus: Array.isArray(parsed.recentFocus) ? parsed.recentFocus.filter((x): x is string => typeof x === "string") : [],
      recentPrereqTargets: Array.isArray(parsed.recentPrereqTargets)
        ? parsed.recentPrereqTargets.filter((x): x is string => typeof x === "string")
        : [],
    };
  } catch {
    return { recentFocus: [], recentPrereqTargets: [] };
  }
}

function writeMemory(memory: StoredMemory): void {
  try {
    localStorage.setItem(MRU_KEY, JSON.stringify(memory));
  } catch {
    // 存不下就算了
  }
}

/** 供面板侧调用：把"当前聚焦/聊到的节点"记进记忆 */
export function rememberFocusNode(id: string | null | undefined, name?: string): void {
  if (typeof id !== "string" || id.trim() === "") return;
  const memory = readMemory();
  writeMemory({
    recentFocus: rememberId(memory.recentFocus, id),
    recentPrereqTargets: memory.recentPrereqTargets,
  });
  if (typeof name === "string" && name !== "") {
    try {
      const key = "knowledgenet.nodeTitles";
      const raw = localStorage.getItem(key);
      const titles = raw === null ? {} : (JSON.parse(raw) as Record<string, string>);
      titles[id] = name;
      localStorage.setItem(key, JSON.stringify(titles));
    } catch {
      // 标题缓存失败不影响功能
    }
  }
}

/** 记忆里 id → 标题（用于推荐项显示） */
function titleOf(id: string): string {
  // 1) 最近一次发布的 id→标题（库级信息、跨会话保留）——推荐项要显示真名
  const latest = readNodeTitle(id);
  if (latest !== null) return latest;
  try {
    const published = readCurrentContext(domSessionOf());
    const exact = published?.titles?.[id];
    if (typeof exact === "string" && exact !== "") return exact;
  } catch {
    // 读发布失败就退到缓存
  }
  try {
    const raw = localStorage.getItem("knowledgenet.nodeTitles");
    if (raw === null) return id.slice(0, 8);
    const titles = JSON.parse(raw) as Record<string, string>;
    return titles[id] ?? id.slice(0, 8);
  } catch {
    return id.slice(0, 8);
  }
}

/** 当前聊天会话 id（供 titleOf 在渲染期读取发布用） */
function domSessionOf(): string | null {
  try {
    if (typeof document === "undefined") return null;
    const value = document.querySelector("[data-conversation-session]")?.getAttribute("data-conversation-session");
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 宿主自己那条**划词浮层**（对话里那颗「引用」胶囊的容器 ✓）。
 *
 * 为什么需要它（用户实测反馈 ✗）：DSH 本来就有"划词 → 引用"的浮层 ✓，我们以前另起一条
 * `position: fixed` 的方角浮条、还带更高的 z-index ⇒ 两条浮层落在同一位置互相压住 ✗
 * （用户原话："浮条的重叠，或者是一个显示，另外一个不显示"✗）。
 *
 * 现在的做法：**把我们的胶囊挂进宿主这条浮层里** ✓（宿主在 ChatView 里给了稳定的
 * `data-text-interaction-surface` ✓，它就是"这一轮划词的动作条"）。好处一次拿全 ✓：
 * - 一条浮条、一次定位（宿主按选区居中、夹在可视区、跟随滚动 ✓）⇒ 不可能再重叠 ✓；
 * - 宿主把它当"自己的浮层内部" ⇒ 点我们的按钮不会触发它的"点外部收起" ✓（两边一起留着 ✓）；
 * - 视觉上就是「引用」旁边的兄弟胶囊 ✓（同一套样式，见 `ensureStyle` ✓）。
 *
 * @returns 可以挂进去的浮层；宿主没在用（没装引用插件 / 这次不适用 / 还没放好）时返回 `null`，
 *          调用方退回"自己浮在选区上方"那条老路 ✓。
 * @param root - 这段选区所属的对话容器（同一页可能有多个会话视图 ⇒ 只找**这一个**的浮层 ✓）；
 *               没传就退回整页第一个 ✓。
 */
function hostSelectionSurface(root?: Element | null): HTMLElement | null {
  try {
    if (typeof document === "undefined") return null;
    const scoped = root?.querySelector<HTMLElement>("[data-text-interaction-surface]") ?? null;
    const surface = scoped
      ?? document.querySelector<HTMLElement>("[data-conversation-content] [data-text-interaction-surface]")
      ?? document.querySelector<HTMLElement>("[data-text-interaction-surface]");
    if (surface === null) return null;
    /*
     * 浮层里**必须已经有宿主的动作**（那颗「引用」）✓：
     * 宿主自己没开时它是个 `visibility: hidden` 的空壳 ⇒ 挂进去我们的胶囊会跟着一起隐形 ✗。
     */
    if (surface.childElementCount === 0) return null;
    const view = surface.ownerDocument.defaultView;
    if (view !== null && view.getComputedStyle(surface).visibility !== "visible") return null;
    return surface;
  } catch {
    return null;
  }
}

/*
 * **划词浮条 / 收集弹窗的默认文案** ✓（用户实测：英文界面下这里还是中文 ✗）。
 *
 * 这些文案本来由卡片 `copy` 配置提供 ✓（宿主给什么用什么 ✓）；宿主**没给**的那几条
 * 以前直接写中文默认值 ✗ ⇒ 英文界面下漏出来 ✓。
 * 现在：`copy` 里缺哪条就补哪条 ✓（宿主给了的**原样保留** ✗），补的值先走 `t` ✓，
 * 键的英文值在中英词典里 ✓；下面这份只是最后的字面兜底 ✓。
 */
/** 字段名 → 词典键：只有撞车的才需要 ✓ */
const COPY_KEY_ALIAS: Record<string, string> = { searchPlaceholder: "chatSearchPlaceholder" };

const CHAT_LITERAL: Record<string, string> = {
  addNode: "添加节点",
  nothingSelected: "没有选中文字",
  noWorkspace: "找不到当前工作区，无法创建",
  createLibraryFailed: "创建知识库失败",
  createNodeFailed: "创建节点失败",
  createNodeDone: "已创建",
  multiLabel: "所选知识点",
  multiDetails: "继续在对话或文件中划词即可追加",
  multiAsPrereq: "是否添加为前置",
  addStandalone: "创建独立节点",
  targetSection: "目标节点",
  chatSearchPlaceholder: "输入名称搜索",
  resultsLabel: "搜索结果",
  loadingNodes: "正在读取当前知识库…",
  noRecommend: "这个库里还没有可推荐的最近节点，直接搜索吧",
  noResult: "没有匹配的知识点",
  selectMark: "选择",
  statusPick: "请选择目标节点",
  addPrereq: "添加为前置…",
  multiDragHint: "拖动弹窗，继续选取文字",
  multiPlaceholder: "在对话或文件中选中的文字会出现在这里",
  bulkCreateFailed: "创建失败：{done}/{total} 个成功",
  chipNameLabel: "第 {index} 个知识点名称",
  chipRemoveLabel: "移除 {name}",
  statusSelected: "添加为「{title}」的前置",
  chipsCount: "{count} 个知识点",
  needOneChip: "先添加至少一个知识点",
  libraryEmpty: "这个知识库还没有任何节点：请先创建独立节点",
};

/**
 * 划词浮条 + 片段收集 + 目标选择。
 * @param props - 文案与上报回调。
 * @returns portal 出去的小条与弹窗（没有划词时什么都不渲染）。
 */
export function ChatSelectionBar(props: ChatSelectionBarProps): ReactNode {
  const tr = useMemo(() => makeTranslator(props.t, { ...CHAT_LITERAL, ...QUESTION_ZH }), [props.t]);
  /**
   * **补齐 `copy`** ✓：宿主给了的照用 ✗，没给的用 `tr("键")` ✓（英文界面下就是英文 ✓）。
   * 只补字符串字段 ✓（`multiCount` 那种函数型字段原样保留 ✓）。
   */
  const copy = useMemo(() => {
    /* eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- 见下：字段名撞车时换键 ✓ */
    const out: Record<string, unknown> = { ...props.copy };
    for (const key of Object.keys(CHAT_LITERAL)) {
      const value = out[key];
      /* 字段名与词典里别的键同名时（`searchPlaceholder` ✓）用带前缀的键 ✗，别串词 ✓ */
      if (typeof value !== "string" || value.trim() === "") out[key] = tr(COPY_KEY_ALIAS[key] ?? key);
    }
    // The final submit button runs the action immediately.
    if (typeof out.addPrereq === "string") out.addPrereq = out.addPrereq.replace(/(?:…|\.{3})\s*$/u, "");
    return out as typeof props.copy;
  }, [props.copy, tr]);
  /**
   * 浮条当前的落点与所属浮层。
   *
   * `host` = 宿主的划词浮层（有就挂进去、和「引用」并排 ✓）；`null` = 自己浮在选区上方 ✓。
   * 两种形态用的是**同一颗胶囊**（`.kn-sel-action`）⇒ 外观一致 ✓，只是定位的负责人不同 ✓。
   */
  const [bar, setBar] = useState<SelectionBarState | null>(null);
  /**
   * 当前浮条挂进去的那条**宿主浮层**（DOM 节点 ✓；没挂就 null）。
   *
   * 为什么要有 ref：`pointerdown` / `mouseup` 的监听器只在挂载时注册一次（空依赖 ✓），
   * 里面读不到最新的 `bar` state ✓ ⇒ 用 ref 现读 ✓。判定"这一按是不是按在我们**同一条浮层**上"
   * 就靠它（宿主那颗「引用」也在里面 ✓ —— 见 `pressRef.current.hostSurface` 的说明 ✓）。
   */
  const barHostRef = useRef<HTMLElement | null>(null);
  barHostRef.current = bar?.host ?? null;
  const previewRef = useRef<PreviewSelection | undefined>(undefined);
  previewRef.current = bar?.file;
  const [questionCapture, setQuestionCapture] = useState<{
    source: CaptureSource;
    title: string;
    group?: { title: string; source: QuestionGroupSourceInput };
  }>();
  /**
   * 弹窗当前是哪种动作（用户要求 2026-09：**两层弹窗合并成一层** ✓）。
   *
   * - `false`（默认）= 创建独立节点：底部主按钮就是「创建独立节点」；
   * - `true` = 添加为前置：同一个按钮变成「添加为前置」，并**在下面展开**目标选择区。
   *
   * 合并之前这里是两个弹窗（收集弹窗 → 选择弹窗），用户要来回切换、还会丢掉上下文；
   * 现在一个弹窗里切换，标签、搜索词、选中的目标都留在同一份 state 里 ✓。
   */
  const [asPrereq, setAsPrereq] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<{ id: string; title: string; path?: string }>>([]);
  const searchRequest = useRef<AbortController | null>(null);
  const searchComposing = useRef(false);
  const lastQuery = useRef("");
  const libraryRequest = useRef<AbortController | null>(null);
  const [searching, setSearching] = useState(false);
  /**
   * 「相近候选」等用户决定时**挂起的队列**：第 `index` 条命中了候选，
   * 用户决定只作用于第 `index` 条。取消后保留这条和剩余标签，便于修改或重试。
   */
  const [pendingCandidates, setPendingCandidates] = useState<{
    fromId: string;
    queue: PrereqDraft[];
    index: number;
    ambiguous: boolean;
    candidates: PrerequisiteCandidate[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * **当前库**的节点表（id → 标题）。`null` = 还不知道（正在读 / 读失败）。
   *
   * 它同时承担两件事：① 推荐项显示真名；② **充当"哪些节点真的存在"的唯一依据** ——
   * 记忆（MRU）与标题缓存都是跨库的，不能拿它们判断"存在" ✗（否则推荐里会列出别的库的节点 ✓）。
   */
  const [libraryTitles, setLibraryTitles] = useState<Record<string, string> | null>(null);
  /** 这份节点表属于哪个库根（换库即作废，避免把上一个库的表当成本库的） */
  const libraryKeyRef = useRef("");
  /**
   * 选中的目标节点（设计稿的交互：**先选、再点「确认添加」**）。
   * `null` = 还没选，此时确认按钮置灰 ✓（避免误点就把前置挂到别的节点上 ✗）。
   */
  const [selectedTarget, setSelectedTarget] = useState<{ id: string; title: string } | null>(null);
  const collecting = useRef(false);
  const latest = useRef(props);
  latest.current = props;

  /*
   * 门禁：只在知识库工作区出现浮条（与面板同一套判据：登记过 ∧ 该目录本身是知识库）。
   *
   * **Hook 只能在渲染期调用**：`useWorkspaces` 如果是 Hook，放进 mouseup 回调里会抛
   * `Invalid hook call`，被我下面的 catch 吞掉后会变成"一律拒绝、浮条永不出现"（实测踩过）。
   * 所以这里在渲染期把「当前会话 + 当前工作区路径」取好存进 ref，判定时只读 ref + 读登记表。
   */
  const pathRef = useRef<string>("");
  const sessionRef = useRef<string>("");
  const snapCountRef = useRef<number>(-1);
  /** 渲染期拿到的快照：只用来"按 id 查路径"，不用它判断"当前是哪个工作区"（它可能不刷新） */
  const snapRef = useRef<unknown>(undefined);
  const gateAllowedRef = useRef(false);
  const lastScopeRef = useRef("");
  const allowed = (() => {
    try {
      const identity = (snapshot: unknown): unknown => snapshot;
      const snapshot = props.useWorkspaces?.(identity);
      snapRef.current = snapshot;
      const sessionId = props.sessionId ?? readLastSessionId();
      const workspacePath = pickWorkspacePath(snapshot, sessionId ?? undefined) ?? "";
      pathRef.current = workspacePath;
      sessionRef.current = String(sessionId ?? "");
      /*
       * 会话或工作区变了 ⇒ 上一次的门禁结论、浮条、多选态全部作废 ✓。
       * 否则"在知识库会话里选过字，切到没有知识库的仓库"会继续显示浮条（实测反馈 ✓）。
       */
      const scope = `${sessionId ?? ""}|${workspacePath}`;
      if (lastScopeRef.current !== scope) {
        lastScopeRef.current = scope;
        gateAllowedRef.current = false;
        collecting.current = false;
        setBar(null);
        setQuestionCapture(undefined);
      }
      const items = (snapshot as { items?: unknown[] } | undefined)?.items;
      snapCountRef.current = Array.isArray(items) ? items.length : -1;
      // 新模型：只要有工作区路径就继续（真正的判定在 gateNow：面板发布的上下文 / 问宿主）
      return workspacePath.trim() !== "";
    } catch {
      return false;
    }
  })();
  // 每次打开都有独立身份，防止切换会话后旧请求改到新的弹窗。
  const batchRef = useRef<{ scope: string; root: string; fileSession?: string } | null>(null);
  /** 多选弹窗是否打开 */
  const [multiOpen, setMultiOpen] = useState(false);
  /** 每条划词对应一个可改名的标签。 */
  const [chips, setChips] = useState<string[]>([]);
  const busyRef = useRef(false);
  const [writing, setWriting] = useState(false);
  const lockWrites = (locked: boolean) => {
    busyRef.current = locked;
    setWriting(locked);
  };
  useEffect(() => () => {
    batchRef.current = null;
    searchRequest.current?.abort();
    libraryRequest.current?.abort();
  }, []);
  /** 作用域刚变过：此刻不允许再弹浮条（等下一次真正的按下 ✓）—— 彻底消除"一闪" ✓ */
  const suppressBarRef = useRef(false);
  /** 浮条弹出时所在的「会话|工作区」：一变就收起（见下面的轮询）✓ */
  const barScopeRef = useRef("");
  /** 作用域核对函数：只在浮条或多选弹窗打开时才由定时器调用（空闲时不排定时器）。 */
  const scopeCheckRef = useRef<() => void>(() => {});
  /** 正在拖动弹窗：拖动产生的 mouseup 不能当成"划词" ✗ */
  const draggingRef = useRef(false);
  /**
   * 按下那一刻的现场（在**捕获阶段**记下）：松开时用它判断"这一按到底是不是划词"。
   * `inside` = 按在浮条自己身上（那种情况交给浮条自己的 click 处理，不在 mouseup 里重弹 ✓）；
   * `hostSurface` = 按在**宿主那条划词浮层**里（我们的胶囊并排挂在其中 ✓ ——
   * 比如「引用」按钮）。它和我们同一条浮条 ⇒ **不能当成"点别处"收掉胶囊** ✗
   * （收了整条浮层会变窄、宿主重排位置 ⇒ 这一次点击落空 ⇒ 用户要点两次才能引用 ✗）。
   */
  const pressRef = useRef<{
    x: number; y: number; text: string; inside: boolean; insideSelection: boolean; hostSurface: boolean;
  } | null>(null);
  /** 弹窗位置（拖动标题后固定；null = 居中 ✓） */
  const [multiPos, setMultiPos] = useState<{ x: number; y: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const endDragRef = useRef<(() => void) | null>(null);
  const openedWithKeyboard = useRef(false);
  const previousCount = useRef(0);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const composer = dialog?.querySelector<HTMLElement>(".kn-ms-composer");
    if (composer && chips.length > previousCount.current) {
      // 鼠标收集时只滚动标签区，保留正文选区和聊天滚动位置。
      if (batchRef.current?.fileSession && previousCount.current === 0) {
        dialog?.querySelector<HTMLInputElement>(".kn-search-input")?.focus({ preventScroll: true });
      } else if (openedWithKeyboard.current && previousCount.current === 0) {
        composer.querySelector("input")?.focus({ preventScroll: true });
      } else {
        composer.scrollTop = composer.scrollHeight;
      }
      openedWithKeyboard.current = false;
    }
    previousCount.current = chips.length;
  }, [chips.length]);

  useEffect(() => () => endDragRef.current?.(), [multiOpen]);

  /*
   * 多选弹窗打开时，**Esc = 取消** ✓。
   * 遮罩特意设成 `pointer-events: none`（这样还能继续在对话里划词 ✓），代价是"点外面关闭"没了 ✓
   * ⇒ 必须给一个键盘出口 ✓。
   */
  useEffect(() => {
    if (!multiOpen || pendingCandidates) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || event.defaultPrevented || busyRef.current) return;
      closeMulti();
      report("multi-cancel", { reason: "esc" });
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [multiOpen, pendingCandidates]);

  /**
   * 拖动多选弹窗（按住标题拖 ✓）。
   *
   * 为什么需要：弹窗再小也可能压住要选的正文 ✓；能拖开就能在任何位置划词 ✓。
   *
   * **注意**：拖动会在页面上**真的产生一个选区** ✗（浏览器把"拖鼠标"当成划词 ✓），
   * 于是拖动结束时全局 mouseup 会把鼠标划过处的页面文字追加成一行（用户实测 ✓）。
   * 所以拖动期间：① 每帧清掉选区 ✓；② 置 `draggingRef` 让 mouseup 处理器直接跳过 ✓。
   */
  const startDragMulti = (event: React.MouseEvent<HTMLDivElement>): void => {
    const startX = event.clientX;
    const startY = event.clientY;
    const dialog = event.currentTarget.closest(".kn-pick-dialog");
    if (!dialog || event.button !== 0) return;
    event.preventDefault();
    endDragRef.current?.();
    const origin = dialog.getBoundingClientRect();
    draggingRef.current = true;
    const onMove = (move: MouseEvent): void => {
      // 拖动不是划词：把浏览器顺手产生的选区清掉 ✓
      try { window.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
      setMultiPos({
        x: Math.max(8, Math.min(window.innerWidth - origin.width - 8, origin.left + move.clientX - startX)),
        y: Math.max(8, Math.min(window.innerHeight - origin.height - 8, origin.top + move.clientY - startY)),
      });
    };
    const onUp = (): void => {
      draggingRef.current = false;
      endDragRef.current = null;
      try { window.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
    };
    endDragRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
  };

  /**
   * 把一段（可能多行的）文本追加成标签：去空行、去重、有上限（`MAX_SNIPPETS`）✓。
   *
   * 为什么在**标签层**就去重和截断：`draftPrereqs` 也会做一次，但那是在"确定添加"之后 ——
   * 界面上看得见的标签和被创建的节点必须一一对应，不能"显示 12 个、只建 8 个" ✗。
   *
   * @param current - 现有标签。
   * @param raw - 新文本（可含换行 ⇒ 一次加多个）。
   * @returns 新数组（不修改入参）。
   */
  const appendChips = (current: readonly string[], raw: string): string[] => {
    const next = [...current];
    for (const line of raw.split(/\r?\n/)) {
      const text = line.trim();
      if (text === "" || next.includes(text)) continue;
      if (next.length >= MAX_SNIPPETS) break;
      next.push(text);
    }
    return next;
  };

  /** 关掉多选弹窗（顺带清空标签 ✓） */
  const closeMulti = (): void => {
    batchRef.current = null;
    lastQuery.current = "";
    searchComposing.current = false;
    searchRequest.current?.abort();
    libraryRequest.current?.abort();
    setQuery("");
    setResults([]);
    setSearching(false);
    setPendingCandidates(null);
    libraryKeyRef.current = "";
    setLibraryTitles(null);
    setMultiPos(null);
    collecting.current = false;
    setMultiOpen(false);
    setChips([]);
    /*
     * 动作模式与目标选择一起复位 ✓：下次打开弹窗必须回到"创建独立节点"的干净状态，
     * 不能把上一次勾过的「添加为前置」和选中的目标带给下一个知识点 ✗。
     */
    setAsPrereq(false);
    setSelectedTarget(null);
    setError(null);
  };

  /**
   * 把**一条草稿**真正写到某个目标节点下（一次请求）。
   *
   * 为什么返回结果而不是自己收尾：多行时一次要发 N 条请求，中途命中「相近候选」必须**停下来**
   * 问用户 —— 否则后面的行会继续拿同一个标题乱发 ✗（旧实现就是一路发完 ✓）。
   *
   * @param fromId - 目标节点 id（A → B 里的 A）。
   * @param draft - 原文 + 标题（**这条自己的标题**，不是界面上那个共用的标题 ✗）。
   * @param create - true = 明确新建（跳过"相近候选先确认"）。
   * @returns 三种结果：成功 / 命中相近候选 / 失败。
   */
  const postAdd = async (
    fromId: string,
    draft: PrereqDraft,
    create: boolean,
    toId: string | undefined,
    target: { root?: string; sessionId?: string },
  ): Promise<{ kind: "ok"; created: boolean } | { kind: "candidates"; candidates: PrerequisiteCandidate[]; ambiguous: boolean } | { kind: "error"; message: string }> => {
    const batch = batchRef.current;
    report("add", { create, titleChars: draft.title.length });
    /* 标题被清空时回落到默认标题 ✓（不然宿主会回一句"title 不能为空"，用户还得自己找回来 ✗） */
    const nodeTitle = draft.title.trim() === "" ? defaultTitle(draft.text) : draft.title.trim();
    try {
      const response = await fetch(GRAPH_API_ROUTE, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ kind: "add-prerequisite", ...target, fromId, toId, title: nodeTitle, snippet: draft.text, create }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        added?: { created?: boolean; candidates?: PrerequisiteCandidate[]; error?: { code?: string } };
        error?: { code?: string; message?: string };
      };
      if (body.ok !== true) {
        const code = body.error?.code ?? "";
        /*
         * **归属节点在当前库里不存在**（跨库残留的推荐）⇒ 顺手把它从记忆里删掉 ✓，
         * 免得下次又推荐一次、又失败（自愈）。库里节点表的这份也一并剔除 ✓。
         */
        if (batch && isCurrentBatch(batch) && code === "node_not_found") {
          setSelectedTarget(null);
          forgetTarget(fromId);
          setLibraryTitles((prev) => {
            if (prev === null || prev[fromId] === undefined) return prev;
            const next = { ...prev };
            delete next[fromId];
            return next;
          });
          report("add-stale-target", { fromId: fromId.slice(0, 8) });
        }
        report("add-failed", { code, message: body.error?.message ?? "" });
        return { kind: "error", message: body.error?.message ?? props.copy.failed };
      }
      const candidates = (body.added?.candidates ?? []).filter(item => item.title);
      if (create !== true && candidates.length > 0) {
        report("add-candidates", { count: candidates.length });
        return { kind: "candidates", candidates, ambiguous: body.added?.error?.code === "ambiguous_target" };
      }
      report("add-done", { created: body.added?.created === true });
      return { kind: "ok", created: body.added?.created === true };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      report("add-failed", { message: message.slice(0, 120) });
      return { kind: "error", message };
    }
  };

  /** 落地成功后记住这个目标（"最近被加过前置的节点"→下次优先推荐 ✓） */
  const rememberTarget = (fromId: string): void => {
    const memory = readMemory();
    writeMemory({ recentFocus: memory.recentFocus, recentPrereqTargets: rememberId(memory.recentPrereqTargets, fromId) });
  };

  /** 队列全部落地后的收尾：通知面板刷新 + 关掉这一轮的所有界面 ✓ */
  const finishQueue = (): void => {
    closeMulti();
    setBar(null);
    notifyLibraryChanged();
  };

  /**
   * 依次落地队列里的草稿（从 `start` 开始），**把每一行各自建成一个节点** ✓。
   *
   * 两条关键纪律：
   * - **逐条用自己的标题**（见 `draftPrereqs`）：旧实现把 N 行都塞进同一个标题 ✗
   *   ⇒ 只有第一行真的建了点，其余行精确命中同一个节点、又被关系去重吃掉，**静默丢失** ✗；
   * - 命中相近候选就**暂停**队列，把剩下的连 `index` 一起存进 `pendingCandidates` ✓
   *   （用户决定复用/新建后从 `index + 1` 继续 ✓）。
   *
   * @param fromId - 目标节点 id。
   * @param queue - 草稿队列。
   * @param start - 从第几条开始（恢复时用）。
   */
  const runQueue = async (
    fromId: string, queue: readonly PrereqDraft[], start: number,
    decision?: { title: string; create: boolean; toId?: string },
  ): Promise<void> => {
    const batch = batchRef.current;
    if (busyRef.current || !batch || !isCurrentBatch(batch)) return;
    const target = pickerTarget();
    lockWrites(true);
    setError(null);
    try {
      for (let index = start; index < queue.length; index += 1) {
        const choice = index === start ? decision : undefined;
        const draft = queue[index]!;
        const outcome = await postAdd(fromId, choice ? { ...draft, title: choice.title } : draft,
          choice?.create ?? false, choice?.toId, target);
        if (!isCurrentBatch(batch)) {
          if (index > start || outcome.kind === "ok") notifyLibraryChanged();
          return;
        }
        if (outcome.kind === "ok") continue;
        // 已完成的条目从待办移除。取消候选或重试时，只处理剩余部分。
        setChips(queue.slice(index).map(item => item.text));
        if (index > start) notifyLibraryChanged();
        if (outcome.kind === "candidates") {
          setPendingCandidates({ fromId, queue: [...queue], index, candidates: outcome.candidates, ambiguous: outcome.ambiguous });
        } else {
          setError(outcome.message);
        }
        return;
      }
      rememberTarget(fromId);
      report("prereq-create", { count: queue.length - start });
      finishQueue();
    } finally { lockWrites(false); }
  };

  const resolveCandidate = (choice?: PrerequisiteCandidate): void => {
    const pending = pendingCandidates;
    if (!pending || busyRef.current) return;
    setPendingCandidates(null);
    void runQueue(pending.fromId, pending.queue, pending.index, {
      title: choice?.title ?? pending.queue[pending.index]!.title,
      toId: choice?.id,
      create: !choice,
    });
  };

  /**
   * **添加为孤立节点**：不挂任何前置，直接把选中的文字建成一个节点 ✓。
   *
   * 用户要求（2026-09）：还要覆盖两种以前做不到的情况 ——
   * ① 只想单独加一个孤立节点；② 库里**一个节点都没有**（这时"添加前置"无从谈起 ✓）。
   * 所以这里先在需要时**顺手建库**（默认位置 `<工作区>/.dsh_knowledge` ✓），再建节点 ✓。
   *
   * @param text - 选中的文字（已归一化）。
   */
  const createStandalone = async (text: string, batch: NonNullable<typeof batchRef.current>): Promise<string | null> => {
    const title = text.trim();
    if (!title) return copy.nothingSelected ?? copy.failed;
    try {
      if (!batch.root) {
        const { root, createPath } = await resolveWriteTarget();
        if (!isCurrentBatch(batch)) return copy.noWorkspace ?? copy.failed;
        if (root) batch.root = root;
        else if (createPath) {
          const created = await fetch(GRAPH_API_ROUTE, {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ kind: "create-library", root: createPath }),
          });
          const outcome = await created.json();
          if (!outcome?.ok && outcome?.error?.code !== "already_exists") return outcome?.error?.message || copy.createLibraryFailed;
          batch.root = createPath;
        } else return copy.noWorkspace ?? copy.failed;
      }
      if (!isCurrentBatch(batch)) return copy.noWorkspace ?? copy.failed;
      const response = await fetch(GRAPH_API_ROUTE, {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ kind: "create-node", root: batch.root, title }),
      });
      const body = await response.json();
      return body?.ok === true ? null : body?.error?.message || copy.createNodeFailed;
    } catch (cause) {
      return cause instanceof Error ? cause.message : String(cause);
    }
  };

  /**
   * 从 DOM 读"**当前**工作区的路径"。
   *
   * 为什么不用 props：浮条挂在 root 作用域，工作区切换时它可能不重渲染（实测：切到普通工作区后
   * `pathRef` 仍是上一个知识库的路径），于是判定会一直停留在旧值。
   *
   * 依据是宿主稳定的无障碍属性（`ui-workspace/src/client/rows/Rows.tsx`）：
   * - 会话行 `data-row-key="session:<id>"` + `aria-selected="true"` = 当前会话；
   * - 往上找最近的 `data-row-key="workspace:<id>"` = 当前工作区；
   * - 路径从快照里按 id 查（快照只用于查路径，不用于判断"当前是哪台"）。
   *
   * @returns 路径；取不到返回空串。
   */
  const domWorkspacePath = (): string => {
    try {
      if (typeof document === "undefined") return "";
      const row = document.querySelector('[data-row-key^="session:"][aria-selected="true"]');
      const group = row?.closest?.('[data-row-key^="workspace:"]');
      const key = group?.getAttribute?.("data-row-key") ?? "";
      if (!key.startsWith("workspace:")) return "";
      const id = key.slice("workspace:".length);
      const items = (snapRef.current as { items?: Array<Record<string, unknown>> } | undefined)?.items ?? [];
      const hit = items.find((item) => item["workspaceId"] === id || item["id"] === id);
      const path = hit?.["path"];
      return typeof path === "string" ? path : "";
    } catch {
      return "";
    }
  };

  /**
   * 从 DOM 读**当前聊天会话 id**：宿主在对话容器上给了稳定属性
   * （`ui-conversation/src/ConversationContent.tsx:193` → `data-conversation-session={sessionId}`）。
   * 这是"我正在打字的那个会话"的权威来源——不依赖 props 是否刷新、也不依赖侧栏是否折叠。
   *
   * @returns 会话 id；读不到返回 null。
   */
  const domSessionId = (): string | null => {
    try {
      if (typeof document === "undefined") return null;
      const value = document.querySelector("[data-conversation-session]")?.getAttribute("data-conversation-session");
      return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
    } catch {
      return null;
    }
  };

  /** 问宿主：按 sessionId / root 查询库信息（写入目标与归属判定共用 ✓） */
    const ask = async (query: string): Promise<{ ok: boolean; root: string; code: string; createPath: string }> => {
      const response = await fetch(`${GRAPH_API_ROUTE}?${query}`, {
        headers: { accept: "application/json" },
        credentials: "same-origin",
      });
      const body = (await response.json()) as {
        ok?: boolean;
        library?: { root?: string };
        error?: { code?: string; createPath?: string };
      };
      return {
        ok: body.ok === true && typeof body.library?.root === "string" && body.library.root !== "",
        root: typeof body.library?.root === "string" ? body.library.root : "",
        code: body.error?.code ?? (body.ok === true ? "library" : "unknown"),
        createPath: typeof body.error?.createPath === "string" ? body.error.createPath : "",
      };
    };
  /**
   * **现算"该往哪里写"**：现读 DOM 的工作区 → 问宿主 → 有库给库根、没库给"建议建库位置"。
   *
   * 抽出来的原因（真实 bug ✗）：多选分支被提到门禁之前后，创建节点时 `libraryRootRef`/`createPathRef`
   * 还是空的 ⇒ 点"创建"什么都没发生，而提示只写在已隐藏的浮条上 ⇒ **静默失败** ✓。
   * 现在创建动作会自己调一次这里 ✓，不再依赖"门禁刚好跑过" ✓。
   *
   * @returns 库根（有库时）与建议建库位置（没库时）；两个都空表示"这个会话没有工作区归属"。
   */
  const resolveWriteTarget = async (): Promise<{ root: string; createPath: string }> => {
    /*
     * **必须在这里取一次会话 id** ✗→✓：
     * 这段逻辑原来长在 `gateNow` 里，用的 `sessionId` 是它的局部变量 ✓；
     * 抽成独立函数后我漏了声明 ⇒ `ReferenceError: sessionId is not defined` ✗
     * —— 而它抛在 `try` 之前 ⇒ 被上层 catch 成"threw"，节点一个都没建 ✓（用户实测"点了没反应" ✓）。
     */
    const fileSession = batchRef.current?.fileSession;
    const sessionId = fileSession ?? domSessionId();
    /*
     * **工作区路径的三个来源，按可靠度取**（重构时我把第 2 个来源丢了 ⇒ 才会出现"找不到当前工作区" ✗）：
     *  1. DOM 现读（最准：当前选中会话所属的工作区分组 ✓）；
     *  2. **面板发布过的上下文**（`readCurrentContext` —— 面板是按会话发布的 ✓；
     *     诊断里 `source: context-library` 就说明这条路是通的 ✓）；
     *  3. 本会话渲染期写入的快照路径（要求"确实属于当前会话" ✓，避免旧值 ✗）。
     */
    const published = (() => {
      try {
        return readCurrentContext(sessionId);
      } catch {
        return null;
      }
    })();
    /*
     * **0 号来源：面板发布的库根** ✓（最可靠）。
     * 面板取数成功时就知道**确切的库根** ✓ —— 不依赖 DOM 工作区行、不依赖会话 id 是否对得上、
     * 也不用再问宿主 ✓。实测：某些会话里前三种路径都拿不到 ⇒ 出现过"找不到当前工作区" ✗。
     */
    if (typeof published?.libraryRoot === "string" && published.libraryRoot.trim() !== "") {
      return { root: published.libraryRoot, createPath: "" };
    }
    const publishedPath = published?.workspacePath ?? "";
    const workspacePath = fileSession ? "" : domWorkspacePath();
    const sessionKey = `${sessionId ?? ""}|`;
    const snapshotPath = lastScopeRef.current.startsWith(sessionKey) ? pathRef.current : "";
    const effectivePath = [workspacePath, publishedPath, snapshotPath].map((v) => v.trim()).find((v) => v !== "") ?? "";
    if (effectivePath === "" && !fileSession) {
      return { root: "", createPath: "" };
    }
    try {
      let resolvedRoot = "";
      let createPath = "";
      if (sessionId !== null) {
        const bySession = await ask(`sessionId=${encodeURIComponent(sessionId)}`);
        if (bySession.ok) resolvedRoot = bySession.root;
        else createPath = bySession.createPath;
      }
      if (resolvedRoot === "" && effectivePath) {
        const byWorkspace = await ask(`root=${encodeURIComponent(effectivePath)}`);
        if (byWorkspace.ok) resolvedRoot = byWorkspace.root;
        else if (createPath === "") createPath = byWorkspace.createPath;
      }
      return { root: resolvedRoot, createPath };
    } catch {
      return { root: "", createPath: "" };
    }
  };

  const batchScope = () => `${lastScopeRef.current}|${domSessionId() ?? ""}|${domWorkspacePath()}`;
  const isCurrentBatch = (batch: NonNullable<typeof batchRef.current>): boolean => {
    if (batch !== batchRef.current) return false;
    if (batch.scope === batchScope()) return true;
    closeMulti();
    return false;
  };

  /*
   * 门禁判定上报：`shown` 一直不出现时，靠它区分「被门禁挡住」还是「选区没识别到」。
   * 只在结论变化时发，避免刷屏。
   */
  const gateSignature = `${allowed}|${props.sessionId ?? readLastSessionId() ?? ""}|${props.useWorkspaces !== undefined}`;
  const lastGate = useRef("");
  useEffect(() => {
    if (lastGate.current === gateSignature) return;
    lastGate.current = gateSignature;
    report("gate", {
      allowed,
      hasSession: (props.sessionId ?? readLastSessionId()) !== null,
      hasWorkspaces: props.useWorkspaces !== undefined,
    });
  }, [gateSignature, allowed]);

  const report = (step: string, detail: Record<string, unknown> | null = null): void => {
    try {
      latest.current.report?.(step, detail);
    } catch {
      // 上报失败不影响功能
    }
  };

  useEffect(() => {
    if (typeof document === "undefined") return;
    ensureStyle();
    ensureGraphMenuStyle(document);

    const selectionInfo = (): { ok: true; text: string; x: number; y: number; root: Element | null; file?: PreviewSelection } | { ok: false; reason: string } => {
      try {
        const selection = window.getSelection();
        if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return { ok: false, reason: "no-selection" };
        const range = selection.getRangeAt(0);
        const inPreview = (node: Node) => (node instanceof Element ? node : node.parentElement)
          ?.closest("[data-textpreview-url], [data-textpreview-state]");
        if (inPreview(range.startContainer) || inPreview(range.endContainer)) {
          const file = selectedFileText(selection);
          const anchor = file && previewAnchor(file);
          if (!file || !anchor) return { ok: false, reason: "outside-file-body" };
          return { ok: true, file, text: file.text, ...anchor, root: file.preview };
        }
        const text = normalizeSnippet(selection.toString());
        /* 单字也算数：中文里「熵 / 场 / 秩」这种一个字的考点是正常输入 ✓（只有空选区才拒绝） */
        if (text.length === 0) return { ok: false, reason: "too-short" };
        const target = selection.anchorNode;
        const element = target === null ? null : (target.nodeType === 1 ? (target as Element) : target.parentElement);
        // 输入框里的选择不算（那是用户在编辑自己的话）
        if (element !== null && typeof element.closest === "function"
          && element.closest("input, textarea, [contenteditable='true']") !== null) {
          return { ok: false, reason: "in-editable" };
        }
        /*
         * **侧栏里的选中不算划词** ✓（用户反馈：切仓库时浮条"一闪而过" ✗）。
         *
         * 点会话/工作区行时，浏览器常顺手把行内文字选中 ✓ ⇒ 被当成一次划词 ⇒ 浮条弹出、
         * 又被作用域检查收掉 ⇒ 就是你看到的那一闪 ✓。判据用宿主稳定的无障碍属性 ✓。
         */
        if (element !== null && typeof element.closest === "function"
          && element.closest('[data-row-key^="session:"], [data-row-key^="workspace:"]') !== null) {
          return { ok: false, reason: "in-sidebar" };
        }
        /*
         * **在自己弹窗里选中文字不算划词** ✓（用户反馈 2026-09）。
         *
         * 现象：在「收集知识点」弹窗里按住鼠标划一段文字（哪怕只是想复制），
         * 松手就被当成一次划词 ⇒ 那段文字被追加成一个"待建知识点" ✗（用户明确说这不合理）。
         *
         * 对话正文和文件正文都能追加，弹窗里的文字不能再次成为候选。
         * 弹窗本体与浮条都是 portal 到 `document.body` 的 **light DOM**，
         * 选区锚点节点一定在它们内部 ⇒ `closest` 直接可用 ✓（不需要 `composedPath` 那套 Shadow 处理）。
         *
         * 注意：`.kn-pick-dialog` 是唯一弹窗的外壳（两层弹窗已合并），
         * 里面标签、说明、推荐行、按钮的文字都被这一条覆盖 ✓；输入框另有上面的 `in-editable` ✓。
         */
        if (element !== null && typeof element.closest === "function"
          && element.closest(".kn-pick-dialog, .kn-sel-bar") !== null) {
          return { ok: false, reason: "in-own-ui" };
        }
        // 文件已在上方用文档槽位确认。聊天仍按对话容器做白名单。
        const conversation = document.querySelector("[data-conversation-content]");
        if (conversation !== null && (element === null || typeof element.closest !== "function"
          || element.closest("[data-conversation-content]") === null
          || !element.closest("[data-conversation-content]")?.contains(range.commonAncestorContainer))) {
          return { ok: false, reason: "outside-conversation" };
        }
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return { ok: false, reason: "no-rect" };
        /*
         * 记下这段选区属于**哪个对话容器** ✓：同一页可能同时挂着多个会话视图（内嵌 / 分屏 ✓），
         * 找宿主浮层时必须找**这一个**的，不能拿页面里第一个 ✗（否则胶囊会跑到别的会话下面 ✓）。
         */
        const root = (element !== null && typeof element.closest === "function"
          ? element.closest("[data-conversation-content]")
          : null) ?? conversation;
        return { ok: true, text, x: rect.left + rect.width / 2, y: rect.top, root };
      } catch (error) {
        return { ok: false, reason: `throw:${error instanceof Error ? error.message : String(error)}`.slice(0, 60) };
      }
    };

    const onMouseUp = (event: MouseEvent | KeyboardEvent): void => {
      /*
       * **先判"有没有选中文字"，再问宿主**。
       *
       * 顺序很重要：`gateNow()` 在缓存未命中时会**发请求给宿主**并写诊断上报 ✗。
       * 之前它排在 `info.ok` 判断之前 ⇒ 每次普通点击、每次拖拽结束（哪怕没选中任何字）
       * 都会打一次宿主查询 + 几条上报 ⇒ 拖动结束时额外负担（代码审查提出 ✓）。
       * 现在没有有效选区就直接返回，一个请求都不发 ✓。
       */
      // 拖动弹窗产生的那次 mouseup：不是划词，直接忽略 ✗（用户实测：每拖一次就多一行 ✓）
      if (draggingRef.current || (event instanceof MouseEvent && event.button !== 0)) return;
      const info = selectionInfo();
      if (event instanceof KeyboardEvent && (!info.ok || !info.file)) return;
      if (info.ok === false) {
        /*
         * 没选中文字 ⇒ **收起浮条** ✓（但不动弹窗：用户可能正在弹窗里点按钮 ✓）。
         *
         * 实测反馈 ✗："添加节点"浮条总是不及时消失 —— 之前这里只 `return`，浮条会一直赖在屏幕上 ✓
         * （点空白、滚走、松手都留着 ✗）。现在无选区即收起 ✓，配合下面的 mousedown 立即消失 ✓。
         */
        setBar(null);
        return;
      }
      /*
       * **这一次按下没有产生新的选区 ⇒ 不许把浮条弹回来** ✓。
       *
       * 用户实测 ✗：选中文字后点右侧栏的放大按钮（或任何按钮），浮条被这次 `mouseup` 又弹了出来。
       * 判据：按下到松开**没移动**（< 4px）且**选区文字没变** ⇒ 那只是一次点击，不是划词 ✓。
       * 按下点在浮条自己身上（`inside`）时同理：交给它自己的 click 处理，这里不收也不重弹 ✓。
       */
      const press = pressRef.current;
      pressRef.current = null;
      if (press !== null && event instanceof MouseEvent) {
        if (press.inside) {
          report("blocked-by-gate", { source: "press-inside-bar" });
          return;
        }
        const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4;
        const sameText = press.text === info.text;
        /*
         * **按在同一条宿主浮层里（「引用」等）且选区没变 ⇒ 交给宿主自己的点击处理** ✓，
         * 而且**不许收掉我们的胶囊** ✗ —— 用户实测 2026-11："引用"要点两次：
         * 第一次按下时我们把胶囊收掉 ⇒ 浮层变窄 ⇒ 宿主按新宽度重新居中 ⇒ 被点的按钮位移
         * ⇒ 这一次 click 落空（看起来"第一次点击后只剩一个按钮"✓）；第二次才点中。
         * 浮层收起由宿主自己负责（它 dismiss 后我们的 `MutationObserver` 跟着收 ✓）。
         */
        if (press.hostSurface && sameText) {
          report("blocked-by-gate", { source: "press-inside-host-surface" });
          return;
        }
        /*
         * 两种"不是在选新东西"的情况都不许把浮条弹回来：
         *  ① **没移动 + 选区没变** ⇒ 那只是一次点击（老规则 ✓）；
         *  ② **按下点落在已有选区里面 + 选区没变** ⇒ 用户只是在那段**已经选中的文字**上点了一下、
         *     或手抖蹭了几像素（>4px 就会绕过老规则 ✗）—— 用户实测的原话就是
         *     "我什么都没做，它怎么自己弹出来了"：残留选区还在，浮条被这次 `mouseup` 又叫了回来 ✗。
         *
         * 反过来：从选区**外面**起手重新划同一段文字（`sameText` 但 `!insideSelection`）仍然算新划词 ✓，
         * 所以"选一遍 → 点掉 → 再选同一段"这条路没有断 ✓。
         */
        if (sameText && (press.insideSelection || !moved)) {
          report("blocked-by-gate", { source: press.insideSelection ? "press-inside-selection" : "click-not-drag" });
          setBar(null);
          return;
        }
      }
      /*
       * **弹窗已开**：每选一块就追加一个标签 ✓（设计稿：继续划词自动追加 ✓）。
       * 不做门禁、不打宿主 —— 弹窗已经开着，目标在打开时就解析过 ✓。
       */
      if (batchRef.current && !isCurrentBatch(batchRef.current)) return;
      if (collecting.current) {
        const session = info.file?.owner.sessionId ?? info.root?.getAttribute("data-conversation-session");
        const active = batchRef.current?.fileSession ?? domSessionId();
        if (session && active && session !== active) return;
        const text = info.text.trim();
        if (text === "" || busyRef.current) return;
        setChips((current) => appendChips(current, text));
        report("multi-append-line", { chars: text.length });
        return;
      }
      /*
       * **同步判定后就显示** ✓（用户反馈：消失/出现都不够干脆 ✓）。
       *
       * 之前这里是 `await gateNow()`（1~2 次宿主请求 ✓）⇒ 浮条要等往返回来才出现 ✗，
       * 甚至可能在用户已经切走之后才冒出来 ✓（于是表现为"闪一下/不干脆" ✗）。
       * 现在显示只看**同步可得**的两件事：
       *  1. 这个会话有没有工作区归属（DOM 现读 ✓ / 面板发布的路径或库根 ✓）—— 未分组会话不显示 ✓；
       *  2. 库里已知有几个节点（用于"空库时置灰前置按钮" ✓）。
       * 至于"写入目标在哪"，等用户真的点创建时再解析 ✓（`createStandalone` 自己会做 ✓），
       * 所以显示路径上**一次网络请求都不需要** ✓。
       */
      const fileSession = info.file?.owner.sessionId;
      let hasWorkspace = domWorkspacePath().trim() !== "" && (!fileSession || fileSession === domSessionId());
      let published = null as ReturnType<typeof readCurrentContext>;
      try {
        published = readCurrentContext(fileSession ?? domSessionId());
        if (!hasWorkspace) {
          hasWorkspace = (published?.libraryRoot ?? "").trim() !== "" || (published?.workspacePath ?? "").trim() !== "";
        }
      } catch { /* 仍可使用 DOM 判定 */ }
      if (fileSession && !hasWorkspace) {
        // The left sidebar can be collapsed. Only accept a workspace associated
        // with this document's session, never a selected but unrelated workspace.
        const items = (snapRef.current as { items?: Array<{ sessionIds?: string[]; path?: string }> })?.items;
        hasWorkspace = Boolean(items?.some(item => item.path && item.sessionIds?.includes(fileSession)));
      }
      if (!hasWorkspace) {
        report("blocked-by-gate", { source: "no-workspace" });
        setBar(null);
        return;
      }
      /*
       * 上一次交互刚导致作用域变化（切了会话/仓库 ✓）⇒ 那次遗留的选区不该再弹浮条 ✓
       * —— 这是"一闪而过"的最后一道闸门（下一次真正的按下会解除它 ✓）。
       */
      if (suppressBarRef.current) {
        report("blocked-by-gate", { source: "just-switched-scope" });
        setBar(null);
        return;
      }
      gateAllowedRef.current = true;
      report("bar-shown-scope", {
        source: published?.libraryRoot ? "published-root" : "dom-or-published-path",
        pathTail: String(published?.libraryRoot ?? published?.workspacePath ?? domWorkspacePath()).split(/[\\/]/).filter((part) => part !== "").pop() ?? "",
        sessionTail: (domSessionId() ?? "").slice(-6),
        snapCount: snapCountRef.current,
      });
      /*
       * **划词后先出浮条**（用户要求：浮条只有一个「添加节点」✓），点它才打开文本框弹窗 ✓。
       * 弹窗打开后，之后每次划词继续往文本框追加一行（见上面的 collecting 分支 ✓）。
       */
      // 记下浮条属于哪个「会话|工作区」✓ —— 之后只要这个作用域变了就收起（切换会话/仓库 ✓）
      barScopeRef.current = `${domSessionId() ?? ""}|${domWorkspacePath()}`;
      if (info.file) {
        const { owner, source } = info.file;
        setBar({ x: info.x, y: info.y, text: info.text, host: null, file: info.file, questionSource: source,
          turnGroup: { title: fileName(owner.absolutePath), source: owner } });
        return;
      }
      const showBar = (host: HTMLElement | null): void => {
        if (gateAllowedRef.current !== true) return;
        const selection = window.getSelection();
        const questionSource = chatQuestionSource(selection);
        /* 一级（这一轮的提问）✓：记疑问时自动带上；标题 = 用户消息正文，弹窗里还能改 ✓ */
        const turnGroup = chatTurnGroup(selection);
        setBar({
          x: info.x, y: info.y, text: info.text, host,
          ...(questionSource ? { questionSource } : {}),
          ...(turnGroup ? { turnGroup } : {}),
        });
        report("bar-shown", { chars: info.text.length, host: host !== null });
      };
      const host = hostSelectionSurface(info.root);
      if (host !== null) {
        showBar(host);
        return;
      }
      /*
       * **宿主可能比我们晚一拍** ✓：`selectionchange` 是浏览器**异步派发**的，
       * 宿主（`useTextInteraction`）收到它之后才渲染并放出浮层 ✓。
       * 所以"这一帧没看到宿主浮层"不等于"宿主没有浮层" ✗ —— 直接弹自己那条的话，
       * 下一帧宿主又弹一条 ⇒ 又变回两条叠在一起 ✗（正是这次要修的现象 ✓）。
       * 等一帧再确认一次：这一帧宿主还没好，那就真的走兜底 ✓。
       */
      const view = document.defaultView;
      view?.requestAnimationFrame(() => {
        /* 这一帧里用户可能已经换了选区 / 切了会话 ⇒ 原文变了就不再补弹 ✗ */
        let same = false;
        try {
          same = normalizeSnippet(window.getSelection()?.toString() ?? "").trim() === info.text.trim();
        } catch {
          same = false;
        }
        if (!same) return;
        if (window.getSelection()?.anchorNode && info.root?.contains(window.getSelection()?.anchorNode ?? null)) {
          showBar(hostSelectionSurface(info.root));
        } else if (!info.root) showBar(null);
      });
    };

    // Read-only viewers may stop the bubbling mouseup. Never consume their event.
    document.addEventListener("mouseup", onMouseUp, true);
    let extending = false;
    const onSelectionKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return;
      if (event.key !== "Shift" && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")) return;
      if (event.key === "Shift" && !extending) return;
      extending = false;
      if (event.target instanceof Element && event.target.closest("input, textarea, .kn-pick-dialog, [contenteditable=true]")) return;
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const start = selection.getRangeAt(0).startContainer;
      if (!(start instanceof Element ? start : start.parentElement)?.closest("[data-textpreview-url]")) return;
      suppressBarRef.current = false;
      onMouseUp(event);
    };
    document.addEventListener("keyup", onSelectionKey);

    /**
     * 这个事件是不是发生在**浮条自己身上**？
     *
     * 用 `composedPath()` 而不是 `event.target.closest(...)`：宿主侧栏/面板有 Shadow DOM，
     * 事件穿透出来时 `target` 会被**重定向**成宿主元素 ⇒ 拿不到浮条 ⇒ 判断失效 ✓（实测点侧栏按钮收不掉浮条）。
     */
    const insideBar = (event: Event): boolean => {
      try {
        const path = typeof event.composedPath === "function" ? event.composedPath() : [];
        if (path.some((node) => node instanceof Element && node.classList.contains("kn-sel-bar"))) return true;
      } catch {
        // 忽略：退到下面的 closest 判断
      }
      const target = event.target as Element | null;
      return target !== null && typeof target.closest === "function" && target.closest(".kn-sel-bar") !== null;
    };

    /**
     * 这一按是不是落在**我们并排挂进去的那条宿主划词浮层**里？（宿主那颗「引用」就在里面 ✓）
     *
     * 用的同一个 `composedPath()` 判据 ✓：宿主浮层是 light DOM，但侧栏/面板有 Shadow DOM，
     * 事件重定向后 `closest` 不可靠 ✓。
     *
     * @returns 是 ⇒ 按在**同一条浮条**上（不能当成"点别处"把我们的胶囊收掉 ✓）。
     */
    const insideHostSurface = (event: Event): boolean => {
      const host = barHostRef.current;
      if (host === null) return false;
      try {
        const path = typeof event.composedPath === "function" ? event.composedPath() : [];
        if (path.includes(host)) return true;
      } catch {
        // 忽略：退到下面的 contains 判断
      }
      const target = event.target as Node | null;
      return target !== null && host.contains(target);
    };

    /*
     * **点别处 ⇒ 浮条立即消失，而且不许再弹回来** ✓。
     *
     * 两条纪律（都是实测踩出来的）：
     * 1. 用**捕获阶段**的 `pointerdown`/`mousedown`：侧栏/面板可能在自己的（Shadow）树里
     *    `stopPropagation`，冒泡阶段根本收不到 ✗；而且 Shadow DOM 里 `event.target` 会被**重定向**
     *    成宿主元素，靠它判断"点没点在浮条上"不可靠 ✗ ⇒ 用 `composedPath()` 判断 ✓。
     * 2. 记下这一按的**起点与按下时的选区**：`mouseup` 才是显示浮条的地方，而"点别处"的事件序列是
     *    `按下（收浮条）→ 松开（又弹回来）` ✗ —— 用户实测：选中文字后点右侧栏的放大按钮，浮条又冒出来了。
     *    所以【没移动 + 选区文字没变】就不许再弹（那只是一次点击，不是划词）✓。
     *
     * ⚠️ 例外（用户实测 2026-11 ✗，"引用要点两次"）：按在**同一条宿主浮层**里的「引用」上时
     * **绝不能收掉我们的胶囊** ✓ —— 收了这条浮层会瞬间变窄，宿主按浮层宽度重新居中/定位 ✓，
     * 按钮跟着位移 ⇒ 这一次 `click` 落在空处 ⇒ 用户看到的第一次点击"只把浮条变成了一个按钮" ✗，
     * 第二次（浮条已经不在了）才真的引用 ✓。所以这种按下标记成 `hostSurface` ✓（见 `onMouseUp` ✓）。
     */
    /**
     * 这个点（视口坐标）是否落在**当前选区**的包围盒里？
     *
     * 用来区分两种长得一样但意图相反的序列（见 `onMouseUp` 里那条判据）：
     * 在"已经选中的文字"上点一下（`true`）≠ 从选区外面起手重新划一段（`false`）✓。
     */
    const pointInsideSelection = (x: number, y: number): boolean => {
      try {
        const selection = window.getSelection();
        if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return false;
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      } catch {
        return false;
      }
    };

    const selectionTextAtPress = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return "";
      const node = selection.anchorNode;
      return (node instanceof Element ? node : node?.parentElement)?.closest("[data-textpreview-url]")
        ? selectedFileText(selection)?.text ?? "" : normalizeSnippet(selection.toString());
    };
    const onPressCapture = (event: MouseEvent): void => {
      const inside = insideBar(event);      /* 用户开始新的交互 ⇒ 解除"切换后禁止弹出"（这是新的一次划词机会 ✓） */
      /* 按在同一条宿主浮层里（「引用」等）⇒ 也是"同一条浮条"，不能收 ✓（见上面的 ⚠️ 说明） */
      const hostSurface = !inside && insideHostSurface(event);
      suppressBarRef.current = false;
      pressRef.current = {
        x: event.clientX,
        y: event.clientY,
        text: inside ? "" : selectionTextAtPress(),
        inside,
        /* 按下那一刻光标是不是已经在**已有选区**里（两种序列的意图完全不同，见 `onMouseUp`）✓ */
        insideSelection: inside ? false : pointInsideSelection(event.clientX, event.clientY),
        hostSurface,
      };
      /* 只在真的"点别处"时收 ✓ —— 按在宿主浮层里（含「引用」）不收 ✓ */
      if (!inside && !hostSurface) setBar(null);
    };
    document.addEventListener("pointerdown", onPressCapture, true);
    /* 某些环境（老浏览器/合成事件）不发 pointerdown ⇒ 再用 mousedown 兜一次（同一个处理器，幂等 ✓） */
    document.addEventListener("mousedown", onPressCapture, true);

    /*
     * **选区一没，浮条立刻收** ✓（比 200ms 轮询更跟手 ✓）。
     * 注意：拖拽选择的过程中 `selectionchange` 会连续触发，但那时选区**没有折叠**（不是空 ✓）
     * ⇒ 不会误收 ✓；只有点别处/选区被清掉（折叠 ✓）才收起 ✓。
     */
    const onSelectionChange = (): void => {
      try {
        const selection = window.getSelection();
        if (selection === null || selection.isCollapsed) {
          barScopeRef.current = "";
          setBar(null);
        }
      } catch {
        // 忽略
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);

    /*
     * **Esc ⇒ 收起浮条** ✓：宿主那条划词浮层就是这么收的（`text-interaction.ts` 的 `cancel`）✓，
     * 既然我们现在跟它并排显示，键位也得一样 ✓ —— 否则按 Esc 只收掉「引用」、我们的胶囊还留着 ✗。
     */
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Shift" || event.key === "Escape") extending = false;
      if (event.shiftKey && /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(event.key)) extending = true;
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) setBar(null);
    };
    document.addEventListener("keydown", onKeyDown);

    /*
     * **浮条只在它自己的「会话|工作区」里有效** ✓。
     *
     * 实测反馈 ✗：在当前仓库划词弹出浮条后，**点另一个仓库里的会话**，浮条还赖着不走 ✓。
     * 与其枚举所有切换方式（点侧栏 / 键盘 / 程序化切换，还得考虑阴影 DOM ✗），
     * 不如**直接核对作用域**：每 200ms 比一次，作用域变了就收起 ✓ —— 覆盖所有切换方式 ✓。
     */
    const checkScope = (): void => {
      if (batchRef.current) isCurrentBatch(batchRef.current);
      if (previewRef.current && !previewStillOpen(previewRef.current)) setBar(null);
      if (barScopeRef.current === "") return;
      const scope = `${domSessionId() ?? ""}|${domWorkspacePath()}`;
      if (scope !== barScopeRef.current) {
        barScopeRef.current = "";
        // 切换后的这段"余波"里禁止再弹浮条 ✓（直到用户下一次真正按下 ✓）—— 彻底消掉那一闪
        suppressBarRef.current = true;
        setBar(null);
        /*
         * **连选区一起清掉** ✓（否则会"闪一下" ✗）。
         *
         * 实测反馈：切到别的仓库后浮条是"消失→出现→消失" ✓ —— 因为旧会话遗留的选区还在，
         * 紧接着的 mouseup 又把它当成一次新划词 ⇒ 浮条被重新弹出 ⇒ 再被这里收掉 ✓。
         * 清掉选区后，那次 mouseup 根本看不到选区 ⇒ 不会重新弹出 ✓。
         */
        try { window.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
      }
    };
    scopeCheckRef.current = checkScope;
    report("mounted", { ua: typeof navigator === "undefined" ? "" : String(navigator.platform ?? "").slice(0, 12) });
    return () => {
      if (scopeCheckRef.current === checkScope) scopeCheckRef.current = () => {};
      /* **必须成对移除** ✗：漏掉 selectionchange 会让每次卸载都泄漏一个 document 级监听 ✓ */
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mouseup", onMouseUp, true);
      document.removeEventListener("keyup", onSelectionKey);
      document.removeEventListener("pointerdown", onPressCapture, true);
      document.removeEventListener("mousedown", onPressCapture, true);
    };
  }, []);

  /*
   * 作用域核对只在有东西需要保护时运行：浮条出现或多选弹窗打开。
   * 原来无论有没有浮条，都每 200ms 醒一次；关闭后立刻停表，隐藏的页面也不跑。
   */
  const scopeWatchActive = bar !== null || multiOpen;
  useEffect(() => {
    if (!scopeWatchActive) return undefined;
    const check = (): void => {
      if (!document.hidden) scopeCheckRef.current();
    };
    const timer = window.setInterval(check, 200);
    const onVisible = (): void => { if (!document.hidden) check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [scopeWatchActive]);

  const file = bar?.file;
  useLayoutEffect(() => {
    if (!file) return;
    let frame = 0;
    const refresh = () => {
      frame = 0;
      const selection = window.getSelection();
      const current = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
      const anchor = current && current.startContainer === file.range.startContainer
        && current.endContainer === file.range.endContainer && current.startOffset === file.range.startOffset
        && current.endOffset === file.range.endOffset && !current.collapsed && previewAnchor(file);
      setBar(previous => {
        if (previous?.file !== file) return previous;
        if (!anchor) return null;
        return previous.x === anchor.x && previous.y === anchor.y ? previous : { ...previous, ...anchor };
      });
    };
    const schedule = () => { frame ||= requestAnimationFrame(refresh); };
    const resize = new ResizeObserver(schedule);
    resize.observe(file.body);
    resize.observe(file.button);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("selectionchange", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("selectionchange", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [file]);

  /**
   * 挂在宿主浮层里时，**浮条跟着宿主一起收** ✓。
   *
   * 宿主收起浮层不改 DOM（只是把那条浮层的 `visibility` 设成 `hidden` ✓，Esc / 点外部 / 滚出可视区都会这样 ✓）。
   * 不跟着收的话，我们的 `bar` 状态会一直留着 ⇒ 下一次划词之前它都"看不见但还在"✗，
   * 而且宿主的浮层一旦被复用，我们那颗胶囊可能又冒出来 ✓。
   */
  const hostOfBar = bar?.host ?? null;
  useEffect(() => {
    if (hostOfBar === null) return;
    const view = hostOfBar.ownerDocument.defaultView;
    const hide = (): void => {
      setBar((current: SelectionBarState | null) => (current?.host === hostOfBar ? null : current));
    };
    const check = (): void => {
      if (!hostOfBar.isConnected) { hide(); return; }
      if (view !== null && view.getComputedStyle(hostOfBar).visibility !== "visible") hide();
    };
    const observer = new MutationObserver(check);
    observer.observe(hostOfBar, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
    return () => observer.disconnect();
  }, [hostOfBar]);

  /**
   * 调宿主：读一次**当前库**的节点表（id → 标题）。
   *
   * 与旧实现的区别（真实 bug ✗）：旧代码叫 `hydrateTitles`，会先判断
   * 「这个 id 是不是只有前 8 位」，而**跨库的标题缓存**让它以为"标题已经有了" ⇒ 直接 `return`，
   * 于是一次请求都不发、`resolvedTitles` 一直是空的 ⇒ 下面的过滤被跳过
   * ⇒ 推荐里列出别的库的节点（用户实测：推荐项全是当前库里没有的 ✗）。
   *
   * 现在无条件按**当前库**取一次，并把结果当成"什么存在"的**唯一依据** ✓；
   * 取不到就置 `null`，此时一个推荐都不显示 ✓。
   */
  const pickerTarget = (): { root?: string; sessionId?: string } => {
    const fileSession = batchRef.current?.fileSession;
    if (fileSession) return libraryKeyRef.current ? { root: libraryKeyRef.current } : { sessionId: fileSession };
    const sessionId = domSessionId() ?? props.sessionId;
    const context = readCurrentContext(sessionId ?? null);
    const root = libraryKeyRef.current || context?.libraryRoot || domWorkspacePath() || context?.workspacePath
      || (lastScopeRef.current.startsWith(`${sessionId ?? ""}|`) ? pathRef.current : "");
    return root ? { root } : { sessionId };
  };
  const loadLibraryNodes = async (): Promise<void> => {
    libraryRequest.current?.abort();
    const controller = new AbortController();
    libraryRequest.current = controller;
    try {
      /*
       * 取数顺序（可靠度从高到低）：
       * 1. 面板按**当前会话**发布的库根（`readCurrentContext`）—— 最准 ✓；
       * 2. 最近一次发布的工作区路径（`?root=`，实测面板走这条路取数成功 ✓）；
       * 3. 当前聊天会话 id（有些会话里 `?sessionId=` 会答"找不到库" ✗，所以放最后）。
       */
      const { root, sessionId } = pickerTarget();
      const url = root ? `${GRAPH_API_ROUTE}?root=${encodeURIComponent(root)}`
        : (sessionId ? `${GRAPH_API_ROUTE}?sessionId=${encodeURIComponent(sessionId)}` : GRAPH_API_ROUTE);
      const response = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" }, credentials: "same-origin" });
      const body = await response.json() as {
        ok?: boolean; library?: { root?: string }; error?: { message?: string };
        nodes?: Array<{ id?: string; title?: string }>;
      };
      if (controller.signal.aborted) return;
      if (body.ok !== true) throw new Error(body.error?.message ?? props.copy.failed);
      const map: Record<string, string> = {};
      for (const node of body.nodes ?? []) {
        if (typeof node.id === "string" && typeof node.title === "string") map[node.id] = node.title;
      }
      libraryKeyRef.current = String(body.library?.root ?? root ?? "");
      setLibraryTitles(map);
      report("library-nodes", { count: Object.keys(map).length });
    } catch {
      if (controller.signal.aborted) return;
      setLibraryTitles({});
      setError(props.copy.failed);
    }
  };

  /** 推荐项显示用：**当前库**的标题优先 → 发布/缓存 → id */
  const labelOf = (id: string): string => libraryTitles?.[id] ?? titleOf(id);

  /**
   * 把某个 id 从记忆里彻底删掉（跨库残留的推荐：宿主答 `node_not_found` 时自愈 ✓）。
   * @param id - 要忘掉的节点 id。
   */
  const forgetTarget = (id: string): void => {
    const memory = readMemory();
    writeMemory({
      recentFocus: memory.recentFocus.filter((item) => item !== id),
      recentPrereqTargets: memory.recentPrereqTargets.filter((item) => item !== id),
    });
  };

  /**
   * 把弹窗里的**标签**变成写入用的草稿队列。
   *
   * 合并成一层之后 `chips`（界面上看得见的标签）就是唯一事实来源 ✓ —— 不再有第二份草稿副本
   * （两份副本一旦不同步，就会出现"界面上改了名字、写进去的还是旧标题"✗）。
   * 标题为空时回落到 `defaultTitle(text)`，与 `postAdd` 的回落**同一套规则** ✓。
   *
   * @param list - 弹窗里当前的标签（每条标签本身就是它的标题）。
   * @returns 每条草稿：原文 + 标题。
   */
  const draftsOf = (list: readonly string[]): PrereqDraft[] =>
    list.map((text) => ({ text, title: text.trim() === "" ? defaultTitle(text) : text }));

  /** 调宿主：搜索可选目标节点 */
  const doSearch = async (text: string): Promise<void> => {
    // Chromium can send both compositionend and a final input for one word.
    if (searchComposing.current || lastQuery.current === text) return;
    lastQuery.current = text;
    searchRequest.current?.abort();
    setResults([]);
    setError(null);
    if (!text.trim()) { setSearching(false); return; }
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearching(true);
    try {
      const response = await fetch(GRAPH_API_ROUTE, {
        method: "POST", signal: controller.signal,
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ kind: "search-nodes", ...pickerTarget(), query: text }),
      });
      const body = await response.json() as { ok?: boolean; nodes?: Array<{ id: string; title: string; path?: string }>; error?: { message?: string } };
      if (controller.signal.aborted) return;
      if (body.ok !== true) throw new Error(body.error?.message ?? props.copy.failed);
      setResults(body.nodes ?? []);
      report("search", { count: (body.nodes ?? []).length });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : props.copy.failed);
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  };

  // 非知识库工作区：着色/渲染都不做（门禁在划词那一刻现算，这里只保证有文档环境）
  if (typeof document === "undefined") return null;
  const memory = readMemory();
  /*
   * 推荐**只在当前库里筛**，而且**没确认当前库有哪些节点之前一个都不显示**。
   *
   * 实测反馈 ✗：换库之后推荐里出现的是**别的库**的节点（`.git/info/exclude…`、`最短路径算法`、`载噪比` …），
   * 显示的还是别的库的标题 —— 因为记忆与标题缓存都是跨库的最后值；点下去宿主只会答"找不到节点"。
   * 所以这里把 `libraryTitles`（当前库的节点表）当**唯一依据**：
   * `null`（还在读 / 读失败）⇒ 空列表 ✓；有表 ⇒ 只留表里确实有的 ✓。
   */
  const candidates = recommendTargets(
    { recentFocus: memory.recentFocus, recentPrereqTargets: memory.recentPrereqTargets },
    5,
  );
  const recommended = keepKnownTargets(candidates, libraryTitles, 3);
  /*
   * 结果区**只有一份**（设计稿）：没输入时列推荐，有输入时列搜索结果；
   * 行上的「选择 / ✓」由 `selectedTarget` 决定（先选、再确认添加）。
   */
  const pickRows: Array<{ id: string; title: string; path?: string }> = query.trim() === ""
    ? recommended.map((id) => ({ id, title: labelOf(id) }))
    : results;
  const repeated = duplicateTitles(pickRows);

  /** 焦点在搜索框和真实按钮之间移动。选择目标后仍须按底部按钮才写入。 */
  const navigateResults = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { key, currentTarget, target } = event;
    const search = currentTarget.querySelector("input");
    if (searchComposing.current) return;
    if (key === "Escape" && query && target === search) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setSelectedTarget(null);
      void doSearch("");
      return;
    }
    if (key === "Enter" && target === search) {
      event.preventDefault();
      event.stopPropagation();
      // Choose, never write. Repeating Enter in the search box must stay safe.
      const row = pickRows[0];
      if (!event.repeat && row && !selectedTarget) setSelectedTarget({ id: row.id, title: row.title });
      return;
    }
    if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
    const rows = [...currentTarget.querySelectorAll<HTMLButtonElement>(".kn-pick-row")];
    if (rows.length === 0) return;
    const index = rows.findIndex((row) => row === target);
    if (index === -1 && (target !== search || key === "Home" || key === "End")) return;
    const next = key === "Home" ? rows[0] : key === "End" ? rows.at(-1)
      : key === "ArrowDown" ? rows[Math.min(index + 1, rows.length - 1)]
      : index === 0 ? search : index === -1 ? rows.at(-1) : rows[index - 1];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
  };

  /**
   * 切回「创建独立节点」：把上一次的报错清掉 ✓。
   * 不主动清目标选择 —— 用户可能只是来回比较一下模式，切回来时选择还在更省事 ✓。
   */
  const chooseStandaloneMode = (): void => {
    libraryRequest.current?.abort();
    searchRequest.current?.abort();
    searchComposing.current = false;
    setSearching(false);
    setAsPrereq(false);
    setError(null);
    report("prereq-mode", { on: false, chips: chips.length });
  };

  /**
   * 勾选「添加为前置」时先把**当前库的节点表**读回来 ✓。
   *
   * 为什么在切换那一刻读而不是打开弹窗就读：没勾之前推荐区是折叠的，没必要为它多打一次宿主请求 ✓；
   * `libraryTitles` 为 `null` 期间一个推荐都不列（避免把别的库残留的 id 当成本库的推荐 ✗）。
   */
  const choosePrereqMode = (): void => {
    setAsPrereq(true);
    setError(null);
    setLibraryTitles(null);
    void loadLibraryNodes();
    if (query.trim() && results.length === 0) {
      lastQuery.current = "";
      void doSearch(query);
    }
    report("prereq-mode", { on: true, chips: chips.length });
  };

  /**
   * 「添加为前置」：把这一批标签挂到**选中的目标**下 ✓。
   *
   * 与旧的"先选、再确认添加"是同一条纪律：没选目标就什么都不发（按钮此时也是置灰的 ✓）；
   * 点下去才真的写 `runQueue(target.id, draftsOf(chips), 0)` ✓。
   */
  const confirmPrereq = (): void => {
    const target = selectedTarget;
    if (target === null) return;
    report("confirm-prereq", { count: chips.length, target: target.id.slice(0, 8) });
    void runQueue(target.id, draftsOf(chips), 0);
  };

  /**
   * 「创建独立节点」：逐个建，**提示留在弹窗里**（先建、后关 ✗→✓：关闭后再报错就是"点了没反应" ✗）；
   * 部分成功时只保留失败项，避免重试把已完成的节点再建一遍。
   */
  const createStandaloneAll = (): void => {
    const batch = batchRef.current;
    if (busyRef.current || !batch || !isCurrentBatch(batch)) return;
    const list = [...chips];
    if (list.length === 0) return;
    lockWrites(true);
    setError(null);
    void (async () => {
      const failed: string[] = [];
      let reason = "";
      let ok = 0;
      try {
        for (const name of list) {
          const failure = await createStandalone(name, batch);
          if (failure === null) ok++;
          else {
            reason ||= failure;
            failed.push(name);
          }
          if (!isCurrentBatch(batch)) return;
        }
        if (!failed.length) closeMulti();
        else {
          setChips(failed);
          setError([tr("bulkCreateFailed", { done: ok, total: list.length }), reason].join(" · "));
        }
        report("standalone-create", { done: ok, total: list.length });
      } finally {
        if (ok) notifyLibraryChanged();
        lockWrites(false);
      }
    })();
  };

  /**
   * 浮条容器的类名：两种落点、同一个容器 ✓。
   * `kn-sel-bar` 必须一直在 ✓（"选区落在自家浮条里不算划词"与"按在浮条上"两条判据都认它 ✓）；
   * `kn-sel-bar-float` 只标记"宿主没开浮层、由我们自己定位"✓。
   */
  const barClassName = bar !== null && bar.host === null ? "kn-sel-bar kn-sel-bar-float" : "kn-sel-bar";

  return (
    <>
      {/*
        * **浮条**（用户要求：只保留一个「添加节点」✓）。
        * 点它才打开下面的文本框弹窗 ✓ —— 弹窗里再决定"创建独立节点 / 创建前置节点"✓。
        *
        * 两个落点、同一颗胶囊 ✓：
        * - `bar.host !== null` ⇒ portal 进**宿主的划词浮层** ✓，跟在「引用」右边（一条浮条、宿主定位 ✓）；
        * - `bar.host === null` ⇒ 自己浮在选区上方（宿主没装「引用」插件时的兜底 ✓）。
        */}
      {bar === null || gateAllowedRef.current !== true ? null : createPortal(
        <div className={barClassName} data-file={bar.file ? "" : undefined} style={bar.host === null ? {
          left: 0,
          top: bar.file ? bar.y : Math.max(8, bar.y - 40),
          translate: `clamp(50% + 8px, ${bar.x}px, 100vw - 50% - 8px)`,
        } : undefined}>
          <button
            type="button"
            className="kn-sel-action"
            /*
             * **按下时不许动选区** ✗→✓：浏览器默认会在 mousedown 时把选区收掉
             * ⇒ 取消默认行为后，点击那一刻 `getSelection()` 还读得到原文 ✓，
             * 浮条也不会因为 selectionchange 先把自己收掉（表现为"点了没反应" ✗）。
             */
            onMouseDown={(event) => { event.preventDefault(); }}
            onClick={(event) => {
              /*
               * 现读选区优先；**读不到就回落到浮条弹出时记下的原文** ✓
               * （旧实现只现读 ⇒ 选区一旦被清掉就 `return`，用户看到的就是"点了没反应" ✗）。
               */
              if (bar.file && !previewStillOpen(bar.file)) { setBar(null); return; }
              const live = bar.file ? bar.file.text : normalizeSnippet(window.getSelection()?.toString() ?? "").trim();
              const text = live === "" ? bar.text : live;
              if (text === "") return;
              openedWithKeyboard.current = event.detail === 0;
              /* 打开弹窗：当前这段文字就是第一个标签 ✓（之后继续划词会往后追加 ✓） */
              setChips(appendChips([], text));
              batchRef.current = { scope: batchScope(), root: "", ...(bar.file ? { fileSession: bar.file.owner.sessionId } : {}) };
              setError(null);
              if (bar.file) choosePrereqMode();
              collecting.current = true;
              setMultiOpen(true);
              setBar(null);
              report("open-dialog", { chars: text.length });
            }}
          >
            {bar.file ? <><UiIcon name="pre" size={15} />{copy.addPrereq}</> : copy.addNode}
          </button>
          {bar.questionSource ? <button type="button" className="kn-sel-action"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (bar.questionSource && (!bar.file || previewStillOpen(bar.file))) {
                setQuestionCapture({ source: bar.questionSource, title: bar.text, ...(bar.turnGroup ? { group: bar.turnGroup } : {}) });
              }
              setBar(null);
            }}>{bar.file && <UiIcon name="questions" size={15} />}{tr("questionCapture")}</button> : null}
        </div>,
        bar.host ?? document.body,
      )}
      {questionCapture ? <QuestionCapture source={questionCapture.source} title={questionCapture.title}
        group={questionCapture.group} t={props.t} onClose={() => setQuestionCapture(undefined)} /> : null}

      {/*
        * **收集知识点弹窗**（浮条点开后出现）：形态按设计稿 `knowledgenet-multiselect-design.html` ✓
        * —— 头部（可拖动）→ 可改名的知识点标签组 → 说明 → 方式与目标 → 状态和操作。
        * 之后每在对话里划一块文字，就自动追加一个标签 ✓（一个标签 = 一个节点）。
        */}
      {multiOpen ? createPortal(
        <div className="kn-sel-mask" role="presentation">
          <div
            className="kn-pick-dialog"
            ref={dialogRef}
            role="dialog"
            aria-busy={writing}
            {...(writing || pendingCandidates ? { inert: "" } : {})}
            /*
             * 标题已按用户要求去掉 ⇒ 不能再写 `aria-labelledby`（那个 id 已经不存在，
             * 悬空引用会让读屏念不出弹窗名字 ✗）。
             */
            aria-label={copy.multiLabel}
            // 拖动后展开目标区、追加标签或缩放窗口时，用弹窗自身的新宽高重新限位。
            style={multiPos === null ? undefined : {
              position: "fixed", left: 0, top: 0, margin: 0,
              translate: `clamp(8px, ${multiPos.x}px, 100vw - 100% - 8px) clamp(8px, ${multiPos.y}px, 100dvh - 100% - 8px)`,
            }}
          >
            <div
              className="kn-pick-head"
              style={{ cursor: "move", userSelect: "none" }}
              onMouseDown={startDragMulti}
              title={tr("multiDragHint")}
            >
              {/*
                * 用户要求去掉「收集知识点」这个标题 ✓。
                * 但**拖拽把手必须留着**：弹窗压住正文时就靠拖开它继续划词 ✓ ——
                * 所以这里保留一条极简的拖动提示条（`.kn-ms-drag`），而不是留一片空白。
                */}
              <div className="kn-ms-drag" aria-hidden="true" />
            </div>

            <div className="kn-pick-content">
              <div className="kn-ms-label-row">
                <UiIcon name="note" size={17} />
                <span className="kn-pick-label">{copy.multiLabel}</span>
                <small aria-live="polite" data-full={chips.length === MAX_SNIPPETS}>{chips.length} / {MAX_SNIPPETS}</small>
              </div>

              <div className="kn-ms-composer">
                {chips.map((name, index) => (
                  /*
                   * key 只用 index：**别把内容拼进 key** —— 内容一变 key 就变，React 会重挂输入框，
                   * 打字打到一半就丢焦点 ✗（输入框是受控的，按 index 复用 DOM 是正确的 ✓）。
                   */
                  <span className="kn-ms-chip" key={index}>
                    <input
                      value={name}
                      aria-label={tr("chipNameLabel", { index: index + 1 })}
                      aria-invalid={!name.trim()}
                      title={name}
                      size={Math.max(2, Math.min(30, name.length * 2))}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229
                          || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) return;
                        event.preventDefault();
                        event.stopPropagation();
                        const dialog = dialogRef.current;
                        const next = dialog?.querySelectorAll<HTMLInputElement>(".kn-ms-chip input")[index + 1];
                        (next ?? dialog?.querySelector<HTMLInputElement>(asPrereq ? ".kn-search-input" : ".kn-ms-mode :checked"))?.focus();
                      }}
                      onChange={(event) => {
                        const value = event.target.value;
                        setChips((current) => current.map((item, i) => (i === index ? value : item)));
                      }}
                    />
                    <button
                      type="button"
                      className="kn-ms-remove"
                      aria-label={tr("chipRemoveLabel", { name })}
                      /* 按下别动选区/焦点，免得删一个标签就把对话里的选区弄没 ✓ */
                      onMouseDown={(event) => { event.preventDefault(); }}
                      onClick={(event) => {
                        // 按索引复用节点时，删除末项才会卸载已聚焦的按钮。
                        if (event.currentTarget === document.activeElement && index === chips.length - 1) {
                          const dialog = dialogRef.current;
                          const previous = dialog?.querySelectorAll<HTMLButtonElement>(".kn-ms-remove")[index - 1];
                          (previous ?? dialog?.querySelector<HTMLInputElement>(".kn-ms-mode :checked"))?.focus();
                        }
                        setChips((current) => current.filter((_, i) => i !== index));
                      }}
                    >
                      <svg aria-hidden="true" viewBox="0 0 16 16" width={14} height={14} style={{ width: 14, height: 14 }}
                        fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  </span>
                ))}
                {/*
                  * **不再提供"手动新增标签"的那个输入框** ✓（用户要求 2026-09）。
                  *
                  * 知识点必须来自**对话里的划词**：这样"界面上看到的标签"与"用户真的选过的原文"
                  * 一一对应，不会出现手打的标题和出处对不上（`text` 才是出处，`title` 只是名字）。
                  * 标签本身仍然可以就地改名 ✓（见上面的 chip 输入框）—— 用户要求保留这一条。
                  */}
                {chips.length === 0 ? (
                  <span className="kn-ms-placeholder">{tr("multiPlaceholder")}</span>
                ) : null}
              </div>

              {/*
                * 说明行按用户要求**从头部挪到这里**（标签框下面），文案也简化成一句 ✓。
                * 位置在框外：不再暗示"可以在这里输入"，只说明划词会自动追加 ✓。
                */}
              {chips.length > 0 && chips.length < MAX_SNIPPETS && (
                <div className="kn-ms-details">{copy.multiDetails}</div>
              )}

              {/*
                * 「是否添加为前置」开关（用户要求 2026-09：**两层弹窗合并成一层** ✓）。
                *
                * 用**整行 label + 单选按钮**，不是 checkbox：这两个选项是互斥的两种结果
                * （建独立节点 ↔ 加为前置），radio 的语义比"勾选/不勾选"更准 ✓；
                * 而且原生 radio 自动带方向键与 Space 操作，键盘可达性不用自己补 ✓。
                */}
              <div className="kn-ms-mode" role="radiogroup" aria-label={copy.multiAsPrereq}>
                <label className="kn-ms-radio">
                  <input
                    type="radio"
                    name="kn-ms-mode"
                    checked={!asPrereq}
                    onChange={chooseStandaloneMode}
                  />
                  <UiIcon name="plus" size={16} />
                  <span>{copy.addStandalone}</span>
                </label>
                <label className="kn-ms-radio">
                  <input
                    type="radio"
                    name="kn-ms-mode"
                    checked={asPrereq}
                    onChange={choosePrereqMode}
                  />
                  <UiIcon name="pre" size={16} />
                  <span>{copy.addPrereq}</span>
                </label>
              </div>

              {/*
                * 选中「添加为前置」后才展开（未选中时这一整块不渲染 ⇒ 收起来 ✓）。
                * 里面的形态与交互沿用设计稿 `knowledgenet-picker-design.html` 那一套：
                * 搜索框（带放大镜）→ 推荐/搜索结果 → 可选中行 ✓。
                */}
              {asPrereq ? (
                <div className="kn-pick-target" onKeyDown={navigateResults}>
                  <div className="kn-pick-section">{copy.targetSection}</div>

                  {/*
                   * 搜索框上方原本还有一行「搜索知识点」文字，用户要求删掉 ✓。
                   * 去掉可见文字后**可访问性不能跟着掉**：占位符 + `aria-label` 承担搜索框的名字 ✓
                   * （`<label htmlFor>` 也随之撤掉 —— 没有可见文字就不必再占一行）。
                   */}
                  <div className="kn-search-wrap">
                    {/*
                      * 放大镜（设计稿：图标在输入框内部左侧）。
                      * **尺寸写死成属性 + 行内样式**：宿主页面里有大量 `… svg { width: … }` 规则，
                      * 只靠类选择器一旦被压过去，svg 会按 viewBox 撑满整行（实测变成巨型放大镜 ✗）。
                      */}
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      width={16}
                      height={16}
                      aria-hidden="true"
                      style={{ flex: "none", width: 16, height: 16, color: "var(--dsw-alias-label-secondary)" }}
                    >
                      <circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" strokeWidth="1.7" />
                      <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                    </svg>
                    <input
                      id={PICK_SEARCH_ID}
                      className="kn-search-input"
                      type="search"
                      value={query}
                      placeholder={copy.searchPlaceholder ?? tr("chatSearchPlaceholder")}
                      /* 可见标签删掉后，名字改由 aria-label 给（读屏仍能念出"搜索知识点"）✓ */
                      aria-label={props.copy.searchLabel ?? props.copy.searchHint}
                      aria-controls={pickRows.length ? PICK_SEARCH_ID + "-results" : undefined}
                      onCompositionStart={() => {
                        searchComposing.current = true;
                        lastQuery.current = "";
                        searchRequest.current?.abort();
                        setSearching(false);
                        setResults([]);
                      }}
                      onCompositionEnd={(event) => {
                        searchComposing.current = false;
                        setQuery(event.currentTarget.value);
                        void doSearch(event.currentTarget.value);
                      }}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setSelectedTarget(null);
                        void doSearch(event.target.value);
                      }}
                    />
                  </div>

                  {/* 有输入 → 「搜索结果」；没输入 → 「推荐」（与设计稿一致） */}
                  <div className="kn-pick-group">
                    {query.trim() === "" ? props.copy.recommended : copy.resultsLabel}
                    {pickRows.length > 0 && <span>{pickRows.length}</span>}
                  </div>

                  {/*
                    * 还没拿到当前库的节点表（`libraryTitles === null`）时**一个推荐都不列** ——
                    * 免得把别的库残留的 id 当成"本库的推荐" ✗（用户实测过 ✓）。
                    */}
                  {query.trim() === "" && libraryTitles === null ? (
                    <p className="kn-pick-empty">{copy.loadingNodes}</p>
                  ) : null}

                  {searching ? <p className="kn-pick-empty">{props.copy.searching}</p> : null}

                  {pickRows.length === 0 && !searching && !(query.trim() === "" && libraryTitles === null) ? (
                    <p className="kn-pick-empty">
                      {query.trim() === ""
                        ? (copy.noRecommend)
                        : (copy.noResult)}
                    </p>
                  ) : null}

                  {pickRows.length === 0 ? null : (
                    <div className="kn-pick-results" id={PICK_SEARCH_ID + "-results"} role="group"
                      aria-label={query.trim() === "" ? props.copy.recommended : (copy.resultsLabel)}>
                      {pickRows.map((row) => {
                        const active = selectedTarget?.id === row.id;
                        return (
                          <button
                            key={row.id}
                            type="button"
                            className="kn-pick-row"
                            aria-pressed={active}
                            title={repeated.has(row.title) ? row.title + " · " + nodeDetail(row) : row.title}
                            onClick={() => { setSelectedTarget({ id: row.id, title: row.title }); }}
                          >
                            <UiIcon name="note" size={16} />
                            <span className="kn-pick-row-name">
                              <bdi><MatchText text={row.title} query={query} /></bdi>
                              {repeated.has(row.title) ? <small>{nodeDetail(row)}</small> : null}
                            </span>
                            <span className="kn-pick-row-mark" aria-hidden="true">{active ? (
                              <svg width={16} height={16} viewBox="0 0 16 16" style={{ width: 16, height: 16 }}
                                fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M2.75 8.25 6.25 11.75 13.25 4.5" />
                              </svg>
                            ) : copy.selectMark}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="kn-pick-foot">
              <div className="kn-pick-status" role="status" title={asPrereq ? selectedTarget?.title : undefined}>
                {/*
                  * 底部状态行两用（设计稿）：
                  * 建独立节点时说明"有几个知识点"；勾了前置时就说明"挂到哪个节点下" ✓
                  * —— 合并成一层之后只剩这一条状态行，信息必须随模式切换 ✓。
                  */}
                {asPrereq
                  ? (selectedTarget === null
                    ? (copy.statusPick)
                    : (props.copy.statusSelected?.(selectedTarget.title) ?? tr("statusSelected", { title: selectedTarget.title })))
                  : (props.copy.multiCount ? props.copy.multiCount(chips.length) : tr("chipsCount", { count: chips.length }))}
              </div>
              <div className="kn-pick-actions">
                <button
                  type="button"
                  className="kn-pick-btn"
                  onClick={() => { closeMulti(); report("multi-cancel", null); }}
                >
                  {props.copy.cancel}
                </button>
                <button
                  type="button"
                  className="kn-pick-btn is-primary"
                  /*
                   * **合并后的唯一动作按钮**（用户要求 2026-09）：
                   * 没勾「添加为前置」⇒「创建独立节点」；勾了 ⇒「添加为前置」，
                   * 且只有**选了目标**才可点 ✓（避免误点就把前置挂到别的节点上 ✗）。
                   *
                   * 置灰理由写在 title 里：空标签 / 空库 / 还没选目标，三种情况用户都该知道为什么点不动 ✓。
                   */
                  disabled={chips.length === 0 || writing || chips.some(chip => !chip.trim()) || (asPrereq && selectedTarget === null)}
                  title={
                    chips.length === 0 || chips.some(chip => !chip.trim()) ? tr("needOneChip")
                      : asPrereq && libraryTitles !== null && Object.keys(libraryTitles).length === 0
                        ? tr("libraryEmpty")
                        : asPrereq && selectedTarget === null ? copy.statusPick : undefined
                  }
                  onClick={() => {
                    /*
                     * 点按钮才真的写（纪律不变 ✓）：
                     * - 勾了「添加为前置」⇒ 走 `confirmPrereq()`（选中目标 + 这一批标签，每条用自己的标题 ✓）；
                     * - 没勾 ⇒ 走 `createStandaloneAll()`（逐个建独立节点，提示留在弹窗里 ✓）。
                     */
                    if (asPrereq) confirmPrereq();
                    else createStandaloneAll();
                  }}
                >
                  {asPrereq ? (copy.addPrereq) : (copy.addStandalone)}
                </button>
              </div>
            </div>

            {/*
              * 写入失败的提示留在**这个弹窗里**（不能只在底部状态行里闪一下）：
              * 合并成一层之后弹窗不会再被别的层顶掉，所以这条错误看得见、也等得到用户处理 ✓。
              */}
            {error === null ? null : <div className="kn-pick-error" role="alert">{error}</div>}
          </div>
        </div>,
        document.body,
      ) : null}


      {pendingCandidates === null ? null : (
        <CandidateDialog copy={copy} candidates={pendingCandidates.candidates}
          onCancel={() => setPendingCandidates(null)}
          onReuse={candidate => resolveCandidate(candidate)}
          onCreate={pendingCandidates.ambiguous ? undefined : () => resolveCandidate()}
        />
      )}
    </>
  );
}
