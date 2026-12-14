import { useLayoutEffect, useRef } from "react";
import type { EdgeHoverInfo, HoverInfo } from "../vendor/upstream/graph3d/engine.ts";
import type { LayoutStatusDetail } from "../vendor/upstream/graph3d/layoutClient.ts";
import type { LayoutStatus } from "../vendor/upstream/graph3d/types.ts";
import { isFlatGraph } from "./space-flat.ts";
import type { makeTranslator } from "./card-model.ts";

export type SpaceTranslator = ReturnType<typeof makeTranslator>;

interface OverlayProps {
  t: SpaceTranslator;
  count: number;
  status: { status: LayoutStatus; detail: LayoutStatusDetail };
  hover: HoverInfo | null;
  edgeHover: EdgeHoverInfo | null;
  offstage: boolean;
  onLocate(): void;
}

export function spaceDescription(t: SpaceTranslator, count: number): string {
  return [t("space"), t("spaceSelect"), ...(isFlatGraph(count) ? [] : [t("spaceRotate")]),
    "Shift + " + t("spacePan"), t("spaceLocateHint")].join(" · ");
}

function SpaceTooltip({ t, item }: { t: SpaceTranslator; item: HoverInfo | EdgeHoverInfo }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    const host = tip?.parentElement;
    if (!tip || !host) return;
    const position = () => {
      const maxX = host.clientWidth - tip.offsetWidth - 8;
      const maxY = host.clientHeight - tip.offsetHeight - 8;
      const x = item.x + 15 > maxX ? item.x - 15 - tip.offsetWidth : item.x + 15;
      const y = item.y + 18 > maxY - 38 ? item.y - 18 - tip.offsetHeight : item.y + 18;
      tip.style.left = Math.round(Math.max(8, Math.min(x, maxX))) + "px";
      tip.style.top = Math.round(Math.min(maxY, Math.max(Math.min(62, maxY), y))) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(host);
    observer.observe(tip);
    return () => observer.disconnect();
  }, [item.x, item.y]);
  return "title" in item ? (
    <div ref={ref} className="universe-tooltip" role="tooltip">
      <strong>{item.title}</strong>
      <span>{t(item.status === "done" ? "understood" : "notUnderstood")} · {t("spaceLinks", { count: item.degree })}</span>
    </div>
  ) : (
    <div ref={ref} className="universe-tooltip is-edge" data-edge-tooltip={item.id} role="tooltip">
      <strong><bdi>{item.from}</bdi> → <bdi>{item.to}</bdi></strong>
      <span>{t("spaceDisconnect")}</span>
    </div>
  );
}

export function SpaceOverlay({ t, count, status, hover, edgeHover, offstage, onLocate }: OverlayProps) {
  const flat = isFlatGraph(count);
  const item = hover ?? edgeHover;
  const error = status.status === "unavailable" || status.detail.reason === "error";
  const busy = status.status === "forming" || status.status === "settling";
  const paused = status.detail.reason === "cancelled" || status.detail.reason === "budget";
  const message = error ? "spaceLayoutError" : busy ? "spaceLayout" : paused ? "spaceLayoutPaused" : null;
  return (
    <>
      {message && (
        <div className="universe-status" role="status" data-state={error ? "error" : busy ? "busy" : "paused"}>
          <span className="statuslight" aria-hidden="true" />
          {t(message)}
        </div>
      )}
      {item && <SpaceTooltip t={t} item={item} />}
      {offstage ? (
        <button type="button" className="universe-offstage" onClick={onLocate}>
          <kbd>F</kbd>{t("spaceReturn")}
        </button>
      ) : (
        <div className="universe-hint" aria-hidden="true">
          <span>
            <svg width="13" height="16" viewBox="0 0 16 20" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2.25" y="1.75" width="11.5" height="16.5" rx="5.75" /><path d="M8 5v3" strokeLinecap="round" />
            </svg>
            {t(flat ? "spaceSelect" : "spaceRotate")}
          </span>
          <span><kbd>Shift</kbd>{t("spacePan")}</span>
          <span><kbd>F</kbd>{t("spaceLocate")}</span>
        </div>
      )}
    </>
  );
}
