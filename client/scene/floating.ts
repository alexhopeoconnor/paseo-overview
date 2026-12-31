import { autoUpdate, computePosition, flip, offset, shift, type Placement, type VirtualElement } from "@floating-ui/dom";
import type { Rect } from "../geometry";

export interface FloatingCardPositioner {
  update(anchor: Rect | null): void;
  dispose(): void;
}

const INSET = 12;

/**
 * Owns browser positioning only; React owns the card, its content and accessibility.
 *
 * The card is the non-shrinking measured item in a graph-sized flex track. Its
 * preferred offsets are spacer sizes, so an overflowing stale offset shrinks
 * while the card keeps its measured block size. An absolute probe reproduces
 * the old Floating UI score without being the rendered card.
 */
export function createFloatingCardPositioner(
  parentValue: unknown,
  cardValue: unknown,
  options?: { onDismiss?: () => void; onReady?: () => void },
): FloatingCardPositioner {
  const parent = parentValue as HTMLElement, card = cardValue as HTMLElement;
  const layer = card.closest<HTMLElement>('[data-testid="overview-details-layer"]');
  const topSpacer = layer?.querySelector<HTMLElement>('[data-testid="overview-details-top-spacer"]');
  const leftSpacer = layer?.querySelector<HTMLElement>('[data-testid="overview-details-left-spacer"]');
  if (!layer || !topSpacer || !leftSpacer) throw new Error("Overview details require its bounded flex track.");
  const previousRole = card.getAttribute("role"), previousLabel = card.getAttribute("aria-label");
  const previousStyle = { visibility: card.style.visibility, boxSizing: card.style.boxSizing,
    minWidth: card.style.minWidth, minHeight: card.style.minHeight };
  const previousSpacers = { top: topSpacer.style.height, left: leftSpacer.style.width };
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  Object.assign(probe.style, { position: "absolute", top: "0", left: "0", visibility: "hidden",
    pointerEvents: "none", boxSizing: "border-box" });
  layer.appendChild(probe);
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Agent details");
  let anchor: Rect | null = null, disposed = false, generation = 0, presented = false;
  let preferred: Placement = "right";
  const graphBounds = () => {
    const bounds = parent.getBoundingClientRect();
    const sx = parent.offsetWidth ? bounds.width / parent.offsetWidth : 1;
    const sy = parent.offsetHeight ? bounds.height / parent.offsetHeight : 1;
    return { bounds, sx, sy, usable: {
      x: bounds.x + (parent.clientLeft + INSET) * sx,
      y: bounds.y + (parent.clientTop + INSET) * sy,
      width: Math.max(0, parent.clientWidth - INSET * 2) * sx,
      height: Math.max(0, parent.clientHeight - INSET * 2) * sy,
    } };
  };
  const probeMetrics = () => {
    const bounds = probe.getBoundingClientRect(), style = getComputedStyle(probe);
    const cssWidth = parseFloat(style.width) || probe.offsetWidth || 1;
    const cssHeight = parseFloat(style.height) || probe.offsetHeight || 1;
    const sx = bounds.width / cssWidth || 1, sy = bounds.height / cssHeight || 1;
    return { bounds, sx, sy, originX: bounds.x - (parseFloat(style.left) || 0) * sx,
      originY: bounds.y - (parseFloat(style.top) || 0) * sy };
  };
  const clampBounds = (metrics: ReturnType<typeof probeMetrics>, usable: { x: number; y: number; width: number; height: number }) => {
    const minX = (usable.x - metrics.originX) / metrics.sx;
    const minY = (usable.y - metrics.originY) / metrics.sy;
    const maxX = Math.max(minX, (usable.x + usable.width - metrics.bounds.width - metrics.originX) / metrics.sx);
    const maxY = Math.max(minY, (usable.y + usable.height - metrics.bounds.height - metrics.originY) / metrics.sy);
    return { minX, minY, maxX, maxY };
  };
  const virtual: VirtualElement = {
    contextElement: parent,
    getBoundingClientRect() {
      const { bounds, sx, sy } = graphBounds(), current = anchor ?? { x: 0, y: 0, width: 0, height: 0 };
      return new DOMRect(bounds.x + (parent.clientLeft + current.x) * sx,
        bounds.y + (parent.clientTop + current.y) * sy, current.width * sx, current.height * sy);
    },
  };
  const position = () => {
    if (disposed || !anchor) return;
    const token = ++generation;
    const rect = card.getBoundingClientRect();
    probe.style.width = `${card.offsetWidth || rect.width}px`;
    probe.style.height = `${card.offsetHeight || rect.height}px`;
    const placements: Placement[] = [preferred, ...(["right", "left", "top", "bottom"] as Placement[]).filter(side => side !== preferred)];
    void Promise.all(placements.map(placement => computePosition(virtual, probe, {
      strategy: "absolute", placement,
      middleware: [offset(INSET), flip({ boundary: parent, padding: INSET }), shift({ boundary: parent, padding: INSET, crossAxis: true })],
    }))).then(results => {
      if (disposed || token !== generation || !anchor) return;
      const { usable } = graphBounds(), metrics = probeMetrics();
      // Clamp every candidate BEFORE obstacle scoring. A tall top/bottom card
      // may have no attachment side with enough room; staying inside the graph
      // takes precedence over keeping its original distance from the node.
      const { minX, minY, maxX, maxY } = clampBounds(metrics, usable);
      const bounded = results.map(result => ({ ...result,
        x: Math.max(minX, Math.min(maxX, result.x)),
        y: Math.max(minY, Math.min(maxY, result.y)),
      }));
      const nodes = Array.from(parent.querySelectorAll<HTMLElement>("[data-overview-id]"))
        // Surface fading no longer hides readable labels or status badges.
        .filter(node => node.dataset.overviewVisible !== "false" && node.getClientRects().length > 0)
        .map(node => ({ bounds: node.getBoundingClientRect(), weight: node.dataset.overviewHighlighted === "true" ? 4 : 1 }));
      const obstruction = (result: typeof results[number]) => {
        const left = metrics.originX + result.x * metrics.sx, top = metrics.originY + result.y * metrics.sy;
        const right = left + metrics.bounds.width, bottom = top + metrics.bounds.height;
        return nodes.reduce((score, node) => score + node.weight *
          Math.max(0, Math.min(right, node.bounds.right) - Math.max(left, node.bounds.left)) *
          Math.max(0, Math.min(bottom, node.bounds.bottom) - Math.max(top, node.bounds.top)), 0);
      };
      // Prefer retaining the current side, then the least obstructive bounded
      // candidate. Dense graphs still get a usable card with explicit dismissal.
      const result = bounded.reduce((best, next) => obstruction(next) < obstruction(best) ? next : best);
      preferred = result.placement;
      // The track content starts one INSET inside the graph. A preferred offset
      // below that is already at the safe edge, so the spacer stays empty.
      topSpacer.style.height = `${Math.max(0, result.y - INSET)}px`;
      leftSpacer.style.width = `${Math.max(0, result.x - INSET)}px`;
      card.style.visibility = "visible";
      card.dataset.overviewPlacement = result.placement;
    }).catch(() => {
      // A flex item without a resolved placement is still bounded at the track
      // start. Keep it visible rather than stranding an unhandled task.
      if (!disposed && token === generation) card.style.visibility = "visible";
    });
  };
  const onKey = (event: KeyboardEvent) => {
    if (document.fullscreenElement?.contains(parent)) return;
    if (event.key !== "Escape" || event.defaultPrevented || !options?.onDismiss) return;
    event.preventDefault(); event.stopPropagation(); options.onDismiss();
  };
  card.style.boxSizing = "border-box"; card.style.minWidth = "0"; card.style.minHeight = "0";
  card.style.visibility = "hidden";
  card.addEventListener("keydown", onKey);
  const cleanup = autoUpdate(virtual, card, position, { animationFrame: false });
  return {
    update(next) {
      if (disposed) return;
      if (!next) { anchor = null; generation++; card.style.visibility = "hidden"; return; }
      if (anchor && next.x === anchor.x && next.y === anchor.y && next.width === anchor.width && next.height === anchor.height) return;
      anchor = { ...next };
      // The flex track paints a bounded card before the async score resolves;
      // the first available frame is never the previously stale absolute box.
      card.style.visibility = "visible";
      if (!presented) { presented = true; options?.onReady?.(); }
      position();
    },
    dispose() {
      if (disposed) return;
      disposed = true; generation++; cleanup(); card.removeEventListener("keydown", onKey);
      probe.remove();
      Object.assign(card.style, previousStyle);
      topSpacer.style.height = previousSpacers.top;
      leftSpacer.style.width = previousSpacers.left;
      delete card.dataset.overviewPlacement;
      if (previousRole === null) card.removeAttribute("role"); else card.setAttribute("role", previousRole);
      if (previousLabel === null) card.removeAttribute("aria-label"); else card.setAttribute("aria-label", previousLabel);
    },
  };
}
