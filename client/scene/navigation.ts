import type { ReturnPoint } from "../../shared/presentation";

/** Browser-local input only; no global shortcuts or host focus manipulation. */
function editableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return !!element?.closest?.("input,textarea,select,[contenteditable='true'],[role='textbox'],[role='searchbox']");
}

function modalTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return !!element?.closest?.("[role='dialog'],[aria-modal='true']");
}

function scopedElement(root: HTMLElement, id: string): HTMLElement | null {
  if (root.id === id) return root;
  for (const element of root.querySelectorAll<HTMLElement>("[id]")) if (element.id === id) return element;
  return null;
}

export function mountNavigation(rootValue: unknown, callbacks: { escape(): void; find(): void }): () => void {
  const root = rootValue as HTMLElement;
  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (root.ownerDocument.fullscreenElement) return;
      event.preventDefault(); event.stopPropagation(); callbacks.escape();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      // Optional shortcut: keep Escape/modal/menu precedence and editable input behavior.
      if (editableTarget(event.target) || modalTarget(event.target)) return;
      event.preventDefault(); callbacks.find();
    }
  };
  root.addEventListener("keydown", key);
  return () => root.removeEventListener("keydown", key);
}

export function captureReturnPoint(rootValue: unknown): Omit<ReturnPoint, "location"> {
  const root = rootValue as HTMLElement;
  const active = root.ownerDocument.activeElement as HTMLElement | null;
  const focusKey = active && root.contains(active) ? active.id || null : null;
  const scroller = root.querySelector<HTMLElement>('[data-testid="overview-task-list"]');
  const top = scroller?.getBoundingClientRect().top ?? 0;
  const row = scroller && scroller.clientHeight > 0 && [...scroller.querySelectorAll<HTMLElement>('[id^="overview-agent-"]')]
    .find(node => node.getBoundingClientRect().bottom > top);
  return { focusKey, listAnchor: row ? { entityId: row.id.slice("overview-agent-".length), offsetPx: row.getBoundingClientRect().top - top } : undefined };
}

export function focusElement(rootValue: unknown, id: string): boolean {
  const root = rootValue as HTMLElement;
  const target = scopedElement(root, id);
  if (!target) return false;
  target.focus({ preventScroll: true });
  return root.ownerDocument.activeElement === target;
}

export function focusInspector(rootValue: unknown): void {
  const root = rootValue as HTMLElement;
  root.querySelector<HTMLElement>('[data-testid="overview-details-close"]')?.focus({ preventScroll: true });
}

/** Correct variable-height virtual-list estimates after the anchor is mounted. */
export function restoreListAnchor(rootValue: unknown, anchor: ReturnPoint["listAnchor"]): void {
  if (!anchor) return;
  const root = rootValue as HTMLElement;
  const scroller = root.querySelector<HTMLElement>('[data-testid="overview-task-list"]');
  if (!scroller) return;
  const row = scopedElement(scroller, `overview-agent-${anchor.entityId}`);
  if (!row) return;
  scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offsetPx;
}
