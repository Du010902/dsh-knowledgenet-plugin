/**
 * 标题栏始终提供文件定位按钮。点击时由 DSH 验证并定位当前节点对应的文件。
 * 桌面能力随插件和运行环境而变，失败时保留重试入口。
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderOpenIcon } from "./PanelIcon.tsx";
import { makeTranslator } from "./card-model.ts";
import type { DocumentTarget, FetchLike } from "./node-document-client.ts";
import { reportRevealDiag, revealNoteInFileManager, type RevealOutcome } from "./reveal-note.ts";

const LITERAL: Record<string, string> = {
  revealInExplorer: "在资源管理器中显示",
  revealFailed: "无法在资源管理器中显示",
  revealUnavailable: "当前 DSH 无法使用桌面文件管理器",
  revealMissing: "找不到笔记文件，请刷新图谱",
  revealPathUnavailable: "DSH 无法确认这篇笔记的本机路径",
  revealRestart: "请重启 DSH 以加载插件更新",
  libraryUnavailable: "找不到知识库",
  loadFailed: "读取正文失败",
};

function failureKey(code: string): string {
  switch (code) {
    case "reveal_unavailable": return "revealUnavailable";
    case "reveal_path_unavailable": return "revealPathUnavailable";
    case "unknown_kind": return "revealRestart";
    case "node_missing": return "revealMissing";
    case "library_unavailable": return "libraryUnavailable";
    case "read_failed": return "loadFailed";
    default: return "revealFailed";
  }
}

function sameOriginFetcher(input: string, init?: RequestInit): Promise<{ json(): Promise<unknown> }> {
  return fetch(input, init);
}

export function RevealInFileManager(props: {
  nodeId: string;
  target?: DocumentTarget | undefined;
  t?: unknown;
  fetcher?: FetchLike | undefined;
}): ReactNode {
  const t = useMemo(() => makeTranslator(props.t, LITERAL), [props.t]);
  const errorId = useId();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Extract<RevealOutcome, { ok: false }> | null>(null);

  useEffect(() => {
    setFailure(null);
    setBusy(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [props.nodeId, props.target?.root, props.target?.sessionId]);

  const run = async (): Promise<void> => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    // 宿主交接最多等待 15 秒，额外给传输留出时间。重试期间保留原提示，避免标题栏跳动。
    const timeout = setTimeout(() => request.abort(), 20_000);
    try {
      const outcome = await revealNoteInFileManager({
        fetcher: props.fetcher ?? sameOriginFetcher,
        nodeId: props.nodeId,
        target: props.target,
        signal: request.signal,
      });
      if (active.current !== request) return;
      if (outcome.ok) {
        setFailure(null);
        reportRevealDiag({ outcome: "revealed" });
      } else {
        setFailure(outcome);
        reportRevealDiag({ outcome: "failed", code: outcome.code });
      }
    } finally {
      clearTimeout(timeout);
      if (active.current === request) {
        active.current = null;
        setBusy(false);
      }
    }
  };

  if (props.nodeId.trim() === "") return null;
  return (
    <>
      <span className="kn-reveal-control">
        <button
          type="button"
          className="kn-editor-reveal"
          aria-label={t("revealInExplorer")}
          title={t("revealInExplorer")}
          aria-describedby={failure ? errorId : undefined}
          aria-busy={busy}
          disabled={busy}
          onClick={() => { void run(); }}
        >
          <FolderOpenIcon size={15} />
        </button>
      </span>
      {failure && (
        <span id={errorId} role="alert" className="kn-reveal-error" title={failure.message || undefined}>
          {t(failureKey(failure.code))}
        </span>
      )}
    </>
  );
}
