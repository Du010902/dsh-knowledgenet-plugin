import { labelBudget, labelCap, RELATED_LABEL_CAP } from "../vendor/upstream/graph3d/labels.ts";
import type { LabelPlanInput, LabelPlacement, ProjectedNode } from "../vendor/upstream/graph3d/types.ts";

interface Box { left: number; top: number; right: number; bottom: number }
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right + 3 && a.right + 3 > b.left && a.top < b.bottom + 3 && a.bottom + 3 > b.top;
}

/** Index even the unlabeled dots. A name only needs to check two or three horizontal bands. */
function indexDots(nodes: readonly ProjectedNode[]) {
  const band = (y: number) => Math.floor(y / 32);
  const rows = new Map<number, ProjectedNode[]>();
  let margin = 0;
  for (const node of nodes) {
    if (!node.visible) continue;
    margin = Math.max(margin, node.radius + 3);
    const key = band(node.y);
    const row = rows.get(key);
    if (row) row.push(node);
    else rows.set(key, [node]);
  }
  return (box: Box) => {
    const bottom = band(box.bottom + margin);
    for (let y = band(box.top - margin); y <= bottom; y++) {
      const row = rows.get(y);
      if (!row) continue;
      for (const dot of row) {
        const r = dot.radius + 3;
        if (dot.x + r > box.left && dot.x - r < box.right &&
            dot.y + r > box.top && dot.y - r < box.bottom) return true;
      }
    }
    return false;
  };
}

export function shortSpaceTitle(title: string): string {
  if (title.length <= 18) return title;
  const letters = Array.from(title.slice(0, 38));
  return letters.length <= 18 ? title : letters.slice(0, 17).join("") + "…";
}

/** Keep a usable side from the last frame so a tiny movement near a collision
 * doesn't keep flipping the name above and below. Dimensions match panel.css. */
export function planSpaceLabels(input: LabelPlanInput, previous: ReadonlyMap<string, number>, nodes: readonly ProjectedNode[]) {
  const { width, height } = input.viewport;
  const placements: LabelPlacement[] = [];
  const sides = new Map<string, number>();
  const occupied: Box[] = [];
  const top = input.inset.top;
  const bottom = height - input.inset.bottom;
  if (width < 32 || bottom - top < 24) return { placements, sides };
  const hitsDot = indexDots(nodes);
  const all = input.density === "all";
  let normals = input.density === "related" ? 0 : Math.min(labelBudget(width, height), labelCap(width));
  let related = RELATED_LABEL_CAP;
  const ordered = input.candidates.slice().sort((a, b) =>
    b.priority - a.priority + (Number(previous.has(b.id)) - Number(previous.has(a.id))) * 40 || a.depth - b.depth);
  for (const c of ordered) {
    const selected = c.tone === "selected";
    const forced = selected || c.forced;
    if (sides.has(c.id) || (!forced && !all && (c.important ? related : normals) <= 0)) continue;
    if (c.x < 0 || c.x > width || c.y < 0 || c.y > height) continue;
    const w = Math.min(width - 16, 236, Math.ceil(input.measure(c.text, c.font, c.weight)) + (selected ? 20 : 6));
    const h = selected ? 24 : 18;
    const gap = c.radius + (selected ? 8 : 5);
    const last = previous.get(c.id);
    let fallback: Box | undefined;
    let side = 0;
    for (let i = last === undefined ? 0 : -1; i < 4; i++) {
      if (i === last) continue;
      const dir = i === -1 ? last! : i;
      const x = dir === 2 ? c.x + gap : dir === 3 ? c.x - gap - w : c.x - w / 2;
      const y = dir === 0 ? c.y - gap - h : dir === 1 ? c.y + gap : c.y - h / 2;
      const left = Math.round(clamp(x, 8, width - w - 8));
      const t = Math.round(clamp(y, top, bottom - h));
      if ((dir >= 2 && Math.abs(left - x) > 1) || Math.abs(t - y) > 1) continue;
      const box = { left, top: t, right: left + w, bottom: t + h };
      if (occupied.some(other => intersects(box, other))) continue;
      if (!hitsDot(box)) { fallback = box; side = dir; break; }
      if (!fallback && forced) { fallback = box; side = dir; }
    }
    if (!fallback && forced) {
      const left = clamp(c.x - w / 2, 8, width - w - 8);
      const t = clamp(c.y < top + h + gap ? c.y + gap : c.y - gap - h, top, bottom - h);
      fallback = { left, top: t, right: left + w, bottom: t + h };
    }
    if (!fallback) continue;
    if (!forced) { if (c.important) related--; else normals--; }
    occupied.push(fallback);
    sides.set(c.id, side);
    placements.push({ id: c.id, text: c.text, tone: c.tone, font: c.font, weight: c.weight,
      x: fallback.left + w / 2, y: fallback.bottom });
  }
  return { placements, sides };
}
