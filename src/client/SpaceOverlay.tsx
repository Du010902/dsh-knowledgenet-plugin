import { useLayoutEffect, useRef } from "react";
import type { EdgeHoverInfo, HoverInfo } from "../vendor/upstream/graph3d/engine.ts";
import type { LayoutStatusDetail } from "../vendor/upstream/graph3d/layoutClient.ts";
import type { LayoutStatus } from "../vendor/upstream/graph3d/types.ts";
import { isFlatGraph } from "./space-flat.ts";
import { placeSpaceTooltip } from "./space-labels.ts";
import { UiIcon } from "./PanelDetails.tsx";
import type { makeTranslator } from "./card-model.ts";

export type SpaceTranslator = ReturnType<typeof makeTranslator>;

interface OverlayProps {
  t: SpaceTranslator;
  count: number;
  status: { status: LayoutStatus; detail: LayoutStatusDetail };
  hover: HoverInfo | null;
  edgeHover: EdgeHoverInfo | null;
}

export function spaceDescription(t: SpaceTranslator, count: number): string {
  return [t("space"), t("spaceSelect"), ...(isFlatGraph(count) ? [] : [t("spaceRotate")])].join(" · ");
}

function SpaceTooltip({ t, item }: { t: SpaceTranslator; item: HoverInfo | EdgeHoverInfo }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    const host = tip?.parentElement;
    if (!tip || !host) return;
    const position = () => {
      const frame = host.getBoundingClientRect();
      const labels = Array.from(host.querySelectorAll(".universe-label:not([hidden])"), el => {
        const r = el.getBoundingClientRect();
        return { left: r.left - frame.left, top: r.top - frame.top, right: r.right - frame.left, bottom: r.bottom - frame.top };
      });
      const { left, top } = placeSpaceTooltip(item, frame, { width: tip.offsetWidth, height: tip.offsetHeight }, labels);
      tip.style.left = left + "px";
      tip.style.top = top + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(host);
    observer.observe(tip);
    return () => observer.disconnect();
  }, [item]);
  return "title" in item ? (
    <div ref={ref} className="universe-tooltip" data-understood={item.status === "done"} role="tooltip">
      <strong>{item.title}</strong>
      <span><small>{t(item.status === "done" ? "understood" : "notUnderstood")}</small>
        <small><UiIcon name="link" size={13} />{t("spaceLinks", { count: item.degree })}</small></span>
    </div>
  ) : (
    <div ref={ref} className="universe-tooltip is-edge" data-edge-tooltip={item.id} role="tooltip">
      <strong><bdi>{item.from}</bdi><UiIcon name="arrow" size={15} /><bdi>{item.to}</bdi></strong>
      <span>{t("spaceDisconnect")}</span>
    </div>
  );
}

export function SpaceOverlay({ t, count, status, hover, edgeHover }: OverlayProps) {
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
      <div className="universe-hint" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
          {flat
            ? <path d="m4 3 12 7-5.2 1.2L8 17z" />
            : <><ellipse cx="10" cy="10" rx="7" ry="7" opacity=".55" /><path d="M15.7 7.3c1.9.7 3 1.6 3 2.7 0 2-3.9 3.6-8.7 3.6S1.3 12 1.3 10c0-1.1 1.1-2 3-2.7M11.6 11.5l-2.2 2.1 2.2 2.1" /></>}
        </svg>
        {t(flat ? "spaceSelect" : "spaceRotate")}
      </div>
    </>
  );
}
