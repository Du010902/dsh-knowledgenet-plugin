import { labelBudget, labelCap, RELATED_LABEL_CAP } from "../vendor/upstream/graph3d/labels.ts";
import type { LabelPlanInput, LabelPlacement, ProjectedNode } from "../vendor/upstream/graph3d/types.ts";

interface Box { left: number; top: number; right: number; bottom: number }
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
const directions = [
  [0, -1], [0, 1], [1, 0], [-1, 0],
  [1, -1], [-1, -1], [1, 1], [-1, 1],
] as const;
const tooltipDirections = [...directions, [2, -1], [-2, -1], [2, 1], [-2, 1]] as const;

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right + 3 && a.right + 3 > b.left && a.top < b.bottom + 3 && a.bottom + 3 > b.top;
}

/** Try each quadrant around the cursor's node or relationship. Keep the
 * pointer clear even after clamping a wide tooltip into a narrow sidebar. */
export function placeSpaceTooltip(
  point: { x: number; y: number; segment?: { ax: number; ay: number; bx: number; by: number } },
  viewport: { width: number; height: number },
  size: { width: number; height: number },
  labels: readonly Box[],
) {
  const { x, y, segment } = point;
  const { width, height } = size;
  const right = viewport.width - 8 - width;
  const bottom = viewport.height - 48 - height;
  const top = Math.max(8, Math.min(64, bottom));
  let best = Infinity;
  let position = { left: 8, top: 8 };
  for (const [sx, sy] of tooltipDirections) {
    // A diagonal edge can leave no room between the line and its two labels.
    // Try a slightly wider offset before covering either endpoint's name.
    const gap = Math.abs(sx) === 2 ? 56 : 16;
    const left = Math.round(clamp(x - width / 2 + Math.sign(sx) * (width / 2 + gap), 8, right));
    const t = Math.round(clamp(y - height / 2 + sy * (height / 2 + 17), top, bottom));
    const box = { left, top: t, right: left + width, bottom: t + height };
    const coversAnchor = x > left - 12 && x < box.right + 12 && y > t - 12 && y < box.bottom + 12;
    let weight = coversAnchor ? 1000 : 0;
    if (segment && crossesLabel(box, { x: segment.ax, y: segment.ay }, { x: segment.bx, y: segment.by })) weight += 4;
    for (const label of labels) {
      if (intersects(box, label)) weight += 1;
    }
    if (weight >= best) continue;
    best = weight;
    position = { left, top: t };
    if (weight === 0) break;
  }
  return position;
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

interface Adjacency {
  indexById: ReadonlyMap<string, number>;
  neighbors: readonly (readonly number[])[];
  edges?: readonly { from: number; to: number }[];
}

/** With a gap around the box, the directed segment should pass to one side
 * of all four corners. Exclude segments which end before reaching the box. */
function crossesLabel(box: Box, a: Pick<ProjectedNode, "x" | "y">, b: Pick<ProjectedNode, "x" | "y">): boolean {
  const x = (box.left + box.right) / 2;
  const y = (box.top + box.bottom) / 2;
  const w = (box.right - box.left) / 2 + 2;
  const h = (box.bottom - box.top) / 2 + 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.abs(a.x + b.x - 2 * x) <= 2 * w + Math.abs(dx)
    && Math.abs(a.y + b.y - 2 * y) <= 2 * h + Math.abs(dy)
    && Math.abs((a.x - x) * dy - (a.y - y) * dx) <= w * Math.abs(dy) + h * Math.abs(dx);
}

/** Keep a usable side from the last frame so a tiny movement near a collision
 * doesn't keep flipping the name above and below. Dimensions match panel.css. */
export function planSpaceLabels(input: LabelPlanInput, previous: ReadonlyMap<string, number>,
  nodes: readonly ProjectedNode[], graph?: Adjacency) {
  const { width, height } = input.viewport;
  const placements: LabelPlacement[] = [];
  const sides = new Map<string, number>();
  const occupied: Box[] = [];
  const top = input.inset.top;
  const bottom = height - input.inset.bottom;
  if (width < 32 || bottom - top < 26) return { placements, sides };
  const hitsDot = indexDots(nodes);
  const all = input.density === "all";
  let normals = input.density === "related" ? 0 : Math.min(labelBudget(width, height), labelCap(width));
  let related = RELATED_LABEL_CAP;
  const ordered = input.candidates.slice().sort((a, b) =>
    b.priority - a.priority + (Number(previous.has(b.id)) - Number(previous.has(a.id))) * 40 || a.depth - b.depth);
  // Unrelated labels can also cover a blue arrow. Check a bounded set so
  // rotating a hub with thousands of dependencies stays responsive.
  const focus = ordered.find(c => c.tone === "selected");
  const center = focus && graph ? graph.indexById.get(focus.id) : undefined;
  const active = center === undefined ? undefined : nodes[center];
  const spokes = center === undefined ? undefined : graph?.neighbors[center]?.slice(0, 48);
  // On smaller graphs also avoid unrelated edges in the background. Keep
  // the work per label bounded on large graphs and while rotating a hub.
  const paths = graph?.edges && graph.edges.length <= 72 ? graph.edges : undefined;
  for (const c of ordered) {
    const selected = c.tone === "selected";
    const forced = selected || c.forced;
    if (sides.has(c.id) || (!forced && !all && (c.important ? related : normals) <= 0)) continue;
    if (c.x < 0 || c.x > width || c.y < 0 || c.y > height) continue;
    // Hover should not change the hit area or push the name to the other
    // side of the dot. Keep label metrics stable for both passive states.
    const font = selected ? 13.5 : width < 385 ? 12 : 13;
    const weight = selected ? 650 : 500;
    const limit = selected ? 236 : clamp(width * 0.45, 100, 222);
    const w = Math.min(width - 16, limit, Math.ceil(input.measure(c.text, font, weight)) + (selected ? 22 : 10));
    const h = selected ? 26 : 20;
    const gap = c.radius + (selected ? 10 : 5);
    const last = previous.get(c.id);
    const index = graph?.indexById.get(c.id) ?? -1;
    const origin = nodes[index];
    const neighbors = graph?.neighbors[index];
    let fallback: Box | undefined;
    let best = Infinity;
    let side = 0;
    // Try above, below, right and left first. On tight screens a diagonally
    // offset name can still fit between the adjacent dots and the arrow.
    for (let i = last === undefined ? 0 : -1; i < directions.length; i++) {
      if (i === last) continue;
      const dir = i === -1 ? last! : i;
      const [sx, sy] = directions[dir]!;
      const distance = sx && sy ? Math.max(c.radius + 4, Math.ceil(gap / Math.SQRT2)) : gap;
      const x = c.x - w / 2 + sx * (w / 2 + distance);
      const y = c.y - h / 2 + sy * (h / 2 + distance);
      const left = Math.round(clamp(x, 8, width - w - 8));
      const t = Math.round(clamp(y, top, bottom - h));
      if ((sx && Math.abs(left - x) > 1) || Math.abs(t - y) > 1) continue;
      const box = { left, top: t, right: left + w, bottom: t + h };
      if (occupied.some(other => intersects(box, other))) continue;
      const coversDot = hitsDot(box);
      if (coversDot && !forced) continue;
      // Prefer a clear direction over drawing a name across its own arrow.
      // Only examine incident edges and stop once this side cannot win.
      let score = coversDot ? 100 : 0;
      if (origin && neighbors) {
        for (const target of neighbors) {
          const other = nodes[target];
          if (other?.visible && crossesLabel(box, origin, other)) score += target === center ? 3 : 1;
          if (score >= best || score >= 12) break;
        }
      }
      if (!selected && active?.visible && spokes && score < best) {
        for (const target of spokes) {
          if (target === index) continue;
          const other = nodes[target];
          if (other?.visible && crossesLabel(box, active, other)) score += 3;
          if (score >= best || score >= 12) break;
        }
      }
      if (paths && score < best) {
        for (const { from, to } of paths) {
          if (from === index || to === index || from === center || to === center) continue;
          const a = nodes[from], b = nodes[to];
          if (a?.visible && b?.visible && crossesLabel(box, a, b)) score += 0.5;
          if (score >= best || score >= 12) break;
        }
      }
      if (score >= best) continue;
      best = score;
      fallback = box;
      side = dir;
      if (score === 0) break;
    }
    if (!fallback && forced) {
      const left = clamp(c.x - w / 2, 8, width - w - 8);
      const t = clamp(c.y < top + h + gap ? c.y + gap : c.y - gap - h, top, bottom - h);
      const box = { left, top: t, right: left + w, bottom: t + h };
      if (!occupied.some(other => intersects(box, other))) fallback = box;
    }
    // A passive name should not obscure a highlighted relationship if it
    // cannot fit anywhere else. The dot is still available for direct hover.
    if (!fallback || (!forced && !all && best >= 3)) continue;
    if (!forced) { if (c.important) related--; else normals--; }
    occupied.push(fallback);
    sides.set(c.id, side);
    placements.push({ id: c.id, text: c.text, tone: c.tone, font, weight,
      x: fallback.left + w / 2, y: fallback.bottom });
  }
  return { placements, sides };
}
