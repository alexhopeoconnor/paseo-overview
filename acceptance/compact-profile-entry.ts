// Shared benchmark adapter. The builder resolves these imports against the
// chosen immutable Overview payload; no production source is modified.
import { createOverviewRenderer } from "../client/scene/renderer";
import { createProjectView } from "../client/project-filter";
import { initialPresentation, reducePresentation } from "../client/presentation";
import { StableLayout } from "../client/layout";

declare const __OVERVIEW_DIAGNOSTIC__: boolean;

const counters = { layout: 0, delegation: 0 };
if (__OVERVIEW_DIAGNOSTIC__) {
  (globalThis as any).__overviewPlannerDiagnostics = counters;
  const original = StableLayout.prototype.update;
  StableLayout.prototype.update = function (...args: Parameters<typeof original>) {
    counters.layout++;
    return original.apply(this, args);
  };
}

const mode = new URLSearchParams(location.search).get("mode") ?? "classic";
if (!["classic", "compact", "all"].includes(mode)) throw new Error(`Unknown visibility mode ${mode}`);
const visibility = { mode, groupWorkspaceAgents: true, subagentUnread: "group", mainAgentUnread: "visible", routineActivity: "group" };
const appearance = { theme: "paseo", background: "off", depth: "balanced", response: "balanced", backgroundSpeed: "normal" };
const theme = { background: "#f7f8fb", surface: "#ffffff", foreground: "#18223b", muted: "#758096", border: "#d2d9e5", accent: "#566bd8", working: "#1c9b75", waiting: "#bc7a2d", error: "#c34d60" };
let presentation: any = initialPresentation();
presentation = { ...presentation, motion: false, visibilityMode: mode };
let current: any = { revision: 0, hosts: [], projects: [], workspaces: [], nodes: [], edges: [], events: [] };
let sequence = 0;
const errors: string[] = [];
const derive = createProjectView();
const input = (refit = false) => ({ catalog: current, view: derive(current, null), visibility, refit });
const parent = document.getElementById("graph")!;
let renderer: any;
renderer = createOverviewRenderer(parent, {
  input: input(true), theme, presentation, motion: false, appearance,
  onSelect: id => { presentation = reducePresentation(presentation, { type: "select", id }); renderer.setSelection(id); },
  onFocus: scope => { presentation = reducePresentation(presentation, { type: "focus", scope }); renderer.setFocus(scope); },
  onGroupChange: (id, expanded) => {
    presentation = reducePresentation(presentation, { type: expanded ? "expand-group" : "collapse-group", id });
    renderer.setGroups(presentation.groups);
  },
  onInspectGroup: () => {}, onOpenAgent: () => { throw new Error("Performance fixture cannot open chat"); },
  onError: error => errors.push(String(error)),
} as any);

function captured(stage: any) {
  const model = structuredClone(stage.model);
  model.events = (stage.options?.protectedIds ?? []).map((id: string, index: number) => ({
    id: `captured-protection-${index}`, nodeId: id,
    hostId: model.nodes.find((node: any) => node.id === id)?.hostId ?? model.hosts[0]?.id ?? "",
    kind: "activity", displayOnly: true, timestamp: Date.now(),
  }));
  model.revision = ++sequence;
  current = model;
  presentation = { ...presentation, groups: new Map(stage.options?.groups ?? []) };
  renderer.setGroups(presentation.groups);
  renderer.update(input(stage.options?.framing === "fit"));
}

function targets() {
  const ids = new Set([...document.querySelectorAll<HTMLElement>("[data-overview-id]")].filter(element => {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0;
  }).map(element => element.dataset.overviewId));
  const grouped = [...document.querySelectorAll<HTMLElement>("[data-overview-members]")]
    .flatMap(element => { try { return JSON.parse(element.dataset.overviewMembers || "[]") as string[]; } catch { return []; } });
  return { visible: current.nodes.find((node: any) => node.kind === "agent" && ids.has(node.id))?.id ?? null,
    collapsed: grouped.find(id => !ids.has(id) && current.nodes.some((node: any) => node.id === id)) ?? null };
}

function displayed(id: string) {
  return [...document.querySelectorAll<HTMLElement>("[data-overview-id]")].some(element => {
    if (element.dataset.overviewId !== id) return false;
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0;
  });
}

function groupCandidates() {
  return [...document.querySelectorAll<HTMLElement>("[data-overview-members]")].flatMap(element => {
    try {
      const id = element.dataset.overviewId, members = JSON.parse(element.dataset.overviewMembers || "[]") as string[];
      return id && members.length > 1 ? [{ id, members, visibleMembers: members.filter(displayed) }] : [];
    } catch { return []; }
  });
}

function eventFor(id: string, kind: "tool" | "attention") {
  const node = current.nodes.find((value: any) => value.id === id);
  if (!node) throw new Error(`Missing fixture target ${id}`);
  current = { ...current, revision: ++sequence,
    nodes: kind === "attention" ? current.nodes.map((value: any) => value.id === id
      ? { ...value, attention: true, attentionReason: "permission" } : value) : current.nodes,
    events: [...current.events.slice(-127), { id: `compact-profile-${sequence}`, hostId: node.hostId, nodeId: id,
      kind, text: "Synthetic captured workload", timestamp: Date.now() }] };
  renderer.update(input());
}

(globalThis as any).compactProfile = {
  mode,
  diagnostic: __OVERVIEW_DIAGNOSTIC__,
  captured,
  targets,
  groupCandidates,
  memberVisibility(members: readonly string[]) { return members.filter(displayed); },
  eventFor,
  metadata(id: string) {
    if (!current.nodes.some((node: any) => node.id === id)) throw new Error(`Missing fixture target ${id}`);
    current = { ...current, revision: ++sequence, nodes: current.nodes.map((node: any) => node.id === id
      ? { ...node, detail: `synthetic metadata ${sequence}` } : node) };
    renderer.update(input());
  },
  group(id: string, expanded: boolean) {
    presentation = reducePresentation(presentation, { type: expanded ? "expand-group" : "collapse-group", id });
    renderer.setGroups(presentation.groups);
  },
  resetCounters() { counters.layout = 0; counters.delegation = 0; },
  displayed,
  evidence() {
    const elements = [...document.querySelectorAll<HTMLElement>("[data-overview-id]")];
    const groups = [...document.querySelectorAll<HTMLElement>("[data-overview-members]")];
    return { mode, counters: __OVERVIEW_DIAGNOSTIC__ ? { ...counters } : null,
      cacheHits: null, cacheMisses: null, cacheNote: "Cache hits/misses are not separately instrumented", errors: [...errors],
      model: { projects: current.projects.length, workspaces: current.workspaces.length, nodes: current.nodes.length, edges: current.edges.length },
      rendered: { nodes: elements.length, groups: groups.length,
        members: groups.map(element => { try { return JSON.parse(element.dataset.overviewMembers || "[]").length; } catch { return -1; } }) } };
  },
  dispose() { renderer.dispose(); },
};
