/** Presentation choices are independent of observation and provider lifecycle. */
export function unassignedScopeId(hostId: string): string {
  return [hostId, "unassigned"].map(encodeURIComponent).join(":");
}

/** A canonical project selection is sorted, unique and never carries blanks. */
export function canonicalProjectFilter(projectIds: readonly string[] | null): readonly string[] | null {
  if (projectIds === null) return null;
  return [...new Set(projectIds.filter(id => typeof id === "string" && id.length > 0))].sort();
}

export function sameProjectFilter(
  left: readonly string[] | null | undefined,
  right: readonly string[] | null | undefined,
): boolean {
  const a = canonicalProjectFilter(left ?? null), b = canonicalProjectFilter(right ?? null);
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export type ProjectFilter = readonly string[] | null;

export type OverviewScope = null | {
  kind: "logical-project" | "project" | "workspace" | "unassigned";
  id: string;
  /** Last observed member hosts for logical focus reconciliation, never ownership. */
  memberHostIds?: readonly string[];
};

export type GroupPreferences = ReadonlyMap<string, "expanded" | "collapsed">;

export type ViewMode = "overview" | "spatial";
export type TaskFilter = "all" | "errors" | "needs-input" | "working" | "waiting" | "unread";
export type OverviewPane = "tasks" | "context";
export interface ViewLocation {
  mode: ViewMode;
  pane: OverviewPane;
  scope: OverviewScope;
  selectedId: string | null;
  hostFilter: string | null;
  projectFilter: ProjectFilter;
  taskFilter: TaskFilter;
  finderQuery: string;
}
export interface ReturnPoint {
  location: ViewLocation;
  focusKey: string | null;
  listAnchor?: { entityId: string; offsetPx: number };
}

export interface OverviewPresentation {
  mode: ViewMode;
  pane: OverviewPane;
  taskFilter: TaskFilter;
  finderQuery: string;
  history: readonly ReturnPoint[];
  /** A consumed-on-mount request; never an observation or shared setting. */
  restore?: Omit<ReturnPoint, "location">;
  scope: OverviewScope;
  selectedId: string | null;
  groups: GroupPreferences;
  motion: boolean;
  /** A host's display ID, or null for every configured host. */
  hostFilter: string | null;
  /**
   * Explicit visible project IDs (and per-host Unassigned scope IDs), or null
   * for every catalogue project. A new project joins an unfiltered view.
   */
  projectFilter: ProjectFilter;
}

export type PresentationAction =
  | { type: "set-mode"; mode: ViewMode; focusKey?: string | null; listAnchor?: ReturnPoint["listAnchor"] }
  | { type: "set-pane"; pane: OverviewPane }
  | { type: "set-task-filter"; filter: TaskFilter }
  | { type: "set-finder-query"; query: string }
  | { type: "navigate"; scope: OverviewScope; selectedId?: string | null; mode?: ViewMode; focusKey?: string | null; listAnchor?: ReturnPoint["listAnchor"] }
  | { type: "back" }
  | { type: "restored" }
  | { type: "restore"; focusKey: string | null; listAnchor?: ReturnPoint["listAnchor"] }
  | { type: "focus"; scope: OverviewScope }
  | { type: "select"; id: string | null }
  | { type: "expand-group"; id: string }
  | { type: "collapse-group"; id: string }
  | { type: "set-motion"; enabled: boolean }
  | { type: "set-host-filter"; hostId: string | null }
  | { type: "set-project-filter"; projectIds: readonly string[] | null };
