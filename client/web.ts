import { Platform } from "react-native";
import type { FloatingCardPositioner, OverviewFullscreen, OverviewMountOptions, OverviewRenderer } from "../shared/renderer";
import type { ReturnPoint } from "../shared/presentation";

declare const require: (path: string) => unknown;
interface NavigationModule {
  mountNavigation(root: unknown, callbacks: { escape(): void }): () => void;
  captureReturnPoint(root: unknown): Omit<ReturnPoint, "location">;
  focusElement(root: unknown, id: string): boolean;
  focusInspector(root: unknown): void;
  restoreListAnchor(root: unknown, anchor: ReturnPoint["listAnchor"]): void;
}
const navigationModule = () => require("./scene/navigation") as NavigationModule;
export function mountOverviewNavigation(root: unknown, callbacks: { escape(): void }): (() => void) | undefined {
  if (Platform.OS === "web" && root) return navigationModule().mountNavigation(root, callbacks);
}
export function captureOverviewReturnPoint(root: unknown): Omit<ReturnPoint, "location"> {
  return Platform.OS === "web" && root ? navigationModule().captureReturnPoint(root) : { focusKey: null };
}
export function focusOverviewElement(root: unknown, id: string): boolean {
  return Platform.OS === "web" && !!root && navigationModule().focusElement(root, id);
}
export function focusOverviewInspector(root: unknown): void {
  if (Platform.OS === "web" && root) navigationModule().focusInspector(root);
}
export function restoreOverviewListAnchor(root: unknown, anchor: ReturnPoint["listAnchor"]): void {
  if (Platform.OS === "web" && root) navigationModule().restoreListAnchor(root, anchor);
}
interface RendererModule {
  createOverviewRenderer(parent: unknown, options: OverviewMountOptions): OverviewRenderer;
}

export function mountGraphFullscreen(root: unknown, changed: (active: boolean) => void): OverviewFullscreen | null {
  if (Platform.OS !== "web" || !root) return null;
  const module = require("./scene/fullscreen") as {
    createGraphFullscreen(root: unknown, changed: (active: boolean) => void): OverviewFullscreen;
  };
  return module.createGraphFullscreen(root, changed);
}

export function mountFloatingCard(parent: unknown, card: unknown, onDismiss: () => void, onReady?: () => void): FloatingCardPositioner | null {
  if (Platform.OS !== "web" || !parent || !card) return null;
  const floating = require("./scene/floating") as {
    createFloatingCardPositioner(parent: unknown, card: unknown, options?: { onDismiss(): void; onReady?: () => void }): FloatingCardPositioner;
  };
  return floating.createFloatingCardPositioner(parent, card, { onDismiss, onReady });
}

/** This conditional require is intentional: Hermes must not initialise Three or DOM code. */
export function mountOverview(parent: unknown, options: OverviewMountOptions): OverviewRenderer | null {
  if (Platform.OS !== "web" || !parent) return null;
  const renderer = require("./scene/renderer") as RendererModule;
  return renderer.createOverviewRenderer(parent, options);
}
