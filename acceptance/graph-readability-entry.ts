import { Scene } from "three";
import { createProjectView } from "../client/project-filter";
import { initialPresentation, parentScope } from "../client/presentation";
import { createOverviewRenderer } from "../client/scene/renderer";
import { GraphOverlay } from "../client/scene/overlay";
import { StableLayout } from "../client/layout";
import { nodeAppearance } from "../client/appearance";
import { graphMetrics } from "../client/scene/metrics";
import { findOwnershipCrossings, findUnrelatedNodeIntersections } from "../client/routing";
import { rectsOverlap } from "../client/geometry";
import { DEFAULT_APPEARANCE, type OverviewAppearance } from "../shared/settings";
import type { OverviewModel, OverviewNode } from "../shared/model";
import type { OverviewRenderer } from "../shared/renderer";
import type { OverviewPresentation, OverviewScope } from "../shared/presentation";
import { darkTheme, lightTheme } from "./fixture";
import {
  addOperationsEdges,
  representativeOperationsAnchors,
  representativeOperationsFixture,
  stressOperationsFixture,
} from "./operations-fixture";
import { graphDensityComposition, graphDensityFixture } from "./graph-density-fixture";

/**
 * Isolated fixture-only observation of the actual main Overview graph.
 * No product debug API or instrumentation hooks are added to product source.
 */
const parent = document.getElementById("graph")!;
const fixtureAnchors = representativeOperationsAnchors();

const telemetry = {
  frames: 0,
  layoutBuilds: 0,
  routeSyncs: 0,
  frameTimes: [] as number[],
  errors: [] as string[],
};

const shaderLogs: string[] = [];
const shaderInfoLog = WebGL2RenderingContext.prototype.getShaderInfoLog;
WebGL2RenderingContext.prototype.getShaderInfoLog = function (shader) {
  const log = shaderInfoLog.call(this, shader);
  if (log?.trim()) shaderLogs.push(log);
  return log;
};

let lastLayout: any = undefined;
const layoutUpdate = StableLayout.prototype.update;
StableLayout.prototype.update = function (this: StableLayout, ...args: any[]) {
  const result = layoutUpdate.apply(this, args as Parameters<typeof layoutUpdate>);
  lastLayout = result;
  telemetry.layoutBuilds++;
  return result;
};

let latestRoutes: Array<Array<{ x: number; y: number }>> = [];
const setRoutes = GraphOverlay.prototype.setRoutes;
GraphOverlay.prototype.setRoutes = function (this: GraphOverlay, routes: any) {
  latestRoutes = routes.map((route: any[]) => route.map((point: any) => ({ x: point.x, y: point.y })));
  telemetry.routeSyncs++;
  return setRoutes.call(this, routes);
};

let observedScene: any = undefined;
let observedRenderer: any = undefined;
let observedCamera: any = undefined;
const beforeRender = (Scene.prototype as any).onBeforeRender;
(Scene.prototype as any).onBeforeRender = function (this: Scene, ...args: any[]) {
  if (typeof beforeRender === "function") beforeRender.apply(this, args);
  if (this.name !== "overview-foreground") return;
  observedScene = this;
  observedRenderer = args[0];
  observedCamera = args[2];
  telemetry.frames++;
  telemetry.frameTimes.push(performance.now());
  if (telemetry.frameTimes.length > 240) telemetry.frameTimes.shift();
};

let renderer: OverviewRenderer | null = null;
let currentModel: OverviewModel | null = null;
let fixtureName = "";
let deriveView = createProjectView();
let presentation: OverviewPresentation = initialPresentation();
let currentTheme = lightTheme;
let themeName: "light" | "dark" = "light";
let appearance: OverviewAppearance = { ...DEFAULT_APPEARANCE };
let motionRequested = false;
let metricsVariant: {
  variant: string;
  agent: { size: number; emojiSize: number };
  subagent: { size: number; backingSize: number; outerSize: number; emojiSize: number; cornerRadius?: number };
} | null = null;
let activityState: {
  nodeIds: string[];
  eventIds: string[];
  startedAt: number;
  startedWall: number;
  eventCount: number;
} | null = null;
let eventSequence = 0;
let focusedScope: OverviewScope = null;
let selectedId: string | null = null;
let backCalls = 0;
let focusHistory: Array<{ at: number; scope: OverviewScope }> = [];
let selectHistory: Array<{ at: number; id: string | null }> = [];
let backHistory: Array<{ at: number; from: OverviewScope; to: OverviewScope }> = [];
let denseInfo: { workspaceId: string; addedAgentIds: string[]; addedCount: number } | null = null;
let interactionLog: Array<{ at: number; kind: string; detail: Record<string, unknown> }> = [];

function renderInput(refit: boolean) {
  return {
    catalog: currentModel!,
    view: deriveView(currentModel!, null),
    refit,
  };
}

function clusterKey(model: OverviewModel, node: OverviewNode): string {
  const workspace = model.workspaces.find(item => item.id === node.workspaceId);
  const project = workspace ? model.projects.find(item => item.id === workspace.projectDisplayId) : undefined;
  return project?.logicalGroupId ?? project?.id ?? `unassigned:${node.hostId}`;
}

function activityNodeIds(model: OverviewModel): string[] {
  const preferred = [
    fixtureAnchors.workingNodeId,
    fixtureAnchors.errorNodeId,
    fixtureAnchors.permissionNodeId,
    fixtureAnchors.unreadNodeId,
    fixtureAnchors.crossHostDelegationTargetId,
    fixtureAnchors.passiveWaitingNodeId,
  ];
  const byId = new Map(model.nodes.map(node => [node.id, node]));
  const chosen: string[] = [];
  const keys = new Set<string>();
  for (const id of preferred) {
    const node = byId.get(id);
    if (!node) continue;
    const key = clusterKey(model, node);
    if (keys.has(key)) continue;
    keys.add(key);
    chosen.push(id);
  }
  for (const node of model.nodes) {
    if (chosen.length >= 6) break;
    if (node.kind !== "agent") continue;
    const key = clusterKey(model, node);
    if (keys.has(key)) continue;
    keys.add(key);
    chosen.push(node.id);
  }
  return chosen;
}

function disposeRenderer() {
  if (renderer) {
    try { renderer.dispose(); } catch { /* isolated harness cleanup */ }
    renderer = null;
  }
  parent.replaceChildren();
  observedScene = undefined;
  observedRenderer = undefined;
  observedCamera = undefined;
  lastLayout = undefined;
  latestRoutes = [];
}

function applyMetricsVariant(variant: "source" | "native-baseline" | "candidate-matched") {
  const dimensions = variant === "native-baseline"
    ? { agent: { size: 32, emojiSize: 22 }, subagent: { size: 24, backingSize: 24, outerSize: 34, emojiSize: 17, cornerRadius: 6 } }
    : variant === "candidate-matched"
      ? { agent: { size: 40, emojiSize: 28 }, subagent: { size: 34, backingSize: 34, outerSize: 48, emojiSize: 24, cornerRadius: 7 } }
      : null;
  if (dimensions) {
    const appearance = nodeAppearance as any;
    appearance.agent.size = dimensions.agent.size;
    appearance.agent.emojiSize = dimensions.agent.emojiSize;
    appearance.subagent.size = dimensions.subagent.size;
    appearance.subagent.backingSize = dimensions.subagent.backingSize;
    appearance.subagent.outerSize = dimensions.subagent.outerSize;
    appearance.subagent.emojiSize = dimensions.subagent.emojiSize;
    if ("cornerRadius" in appearance.subagent) appearance.subagent.cornerRadius = dimensions.subagent.cornerRadius;
    (graphMetrics as any).agent.glyph = dimensions.agent.size;
    (graphMetrics as any).subagent.glyph = dimensions.subagent.size;
  }
  const appearance = nodeAppearance as any;
  metricsVariant = {
    variant,
    agent: { size: appearance.agent.size, emojiSize: appearance.agent.emojiSize },
    subagent: {
      size: appearance.subagent.size,
      backingSize: appearance.subagent.backingSize,
      outerSize: appearance.subagent.outerSize,
      emojiSize: appearance.subagent.emojiSize,
      cornerRadius: appearance.subagent.cornerRadius,
    },
  };
  return metricsVariant;
}

function buildDenseWorkspaceFixture(): { model: OverviewModel; info: { workspaceId: string; addedAgentIds: string[]; addedCount: number } } {
  const base = representativeOperationsFixture();
  const workspaceId = fixtureAnchors.denseWorkspaceId;
  const workspace = base.workspaces.find(item => item.id === workspaceId);
  if (!workspace) throw new Error(`Missing dense workspace fixture: ${workspaceId}`);
  const addedAgentIds: string[] = [];
  const addedNodes: OverviewNode[] = Array.from({ length: 72 }, (_, index) => {
    const managedAgentId = `dense-active-${index + 1}`;
    const id = [workspace.hostId, "agent", managedAgentId].map(encodeURIComponent).join(":");
    addedAgentIds.push(id);
    const state = index % 3 === 0 ? "working" : index % 3 === 1 ? "waiting" : "error";
    return {
      id,
      hostId: workspace.hostId,
      kind: "agent",
      workspaceId,
      managedAgentId,
      label: `Dense active agent ${index + 1}`,
      state,
      attention: state !== "working",
      attentionReason: state === "waiting" ? "permission" : state === "error" ? "error" : null,
      provider: "overview-test",
      rosterAvailability: "resident",
      rosterFreshness: "current",
      freshness: "current",
    } as OverviewNode;
  });
  const model = addOperationsEdges({
    ...base,
    revision: base.revision + 1,
    nodes: [...base.nodes, ...addedNodes],
  });
  return { model, info: { workspaceId, addedAgentIds, addedCount: addedAgentIds.length } };
}

function mount(name: "representative" | "stress" | "dense" | "density", options?: { metricsVariant?: "source" | "native-baseline" | "candidate-matched" }) {
  disposeRenderer();
  applyMetricsVariant(options?.metricsVariant ?? "source");
  fixtureName = name;
  if (name === "dense") {
    const dense = buildDenseWorkspaceFixture();
    currentModel = dense.model;
    denseInfo = dense.info;
  } else if (name === "density") {
    currentModel = graphDensityFixture();
    denseInfo = null;
  } else {
    currentModel = name === "stress" ? stressOperationsFixture() : representativeOperationsFixture();
    denseInfo = null;
  }
  deriveView = createProjectView();
  presentation = { ...initialPresentation(), motion: false };
  focusedScope = null;
  selectedId = null;
  backCalls = 0;
  focusHistory = [];
  selectHistory = [];
  backHistory = [];
  interactionLog = [];
  currentTheme = lightTheme;
  themeName = "light";
  appearance = { ...DEFAULT_APPEARANCE };
  motionRequested = false;
  activityState = null;
  eventSequence = 0;
  telemetry.frames = 0;
  telemetry.layoutBuilds = 0;
  telemetry.routeSyncs = 0;
  telemetry.frameTimes = [];
  telemetry.errors = [];
  document.body.style.background = currentTheme.background;
  renderer = createOverviewRenderer(parent, {
    input: renderInput(true),
    theme: currentTheme,
    presentation,
    motion: false,
    appearance,
    onSelect: id => {
      selectedId = id;
      selectHistory.push({ at: round(performance.now(), 2), id });
      presentation = { ...presentation, selectedId: id };
    },
    onFocus: (scope: OverviewScope) => {
      focusedScope = scope;
      focusHistory.push({ at: round(performance.now(), 2), scope });
      presentation = { ...presentation, scope };
    },
    onGroupChange: (id, expanded) => {
      const groups = new Map(presentation.groups);
      groups.set(id, expanded ? "expanded" : "collapsed");
      presentation = { ...presentation, groups };
    },
    onOpenAgent: () => { throw new Error("Renderer inspection must not open chat"); },
    onError: message => { telemetry.errors.push(message); },
    onBack: () => {
      // Mirror the screen's ancestor Back: Escape/background Back must actually
      // change focus rather than being a no-op harness callback.
      const from = focusedScope;
      const to = parentScope(from, currentModel!);
      backCalls += 1;
      backHistory.push({ at: round(performance.now(), 2), from, to });
      presentation = { ...presentation, scope: to };
      focusedScope = to;
      renderer?.setFocus(to);
    },
  });
  return {
    fixture: fixtureName,
    metricsVariant,
    denseWorkspace: denseInfo,
    densityComposition: name === "density" ? graphDensityComposition : null,
    hosts: currentModel.hosts.length,
    projects: currentModel.projects.length,
    workspaces: currentModel.workspaces.length,
    nodes: currentModel.nodes.length,
    edges: currentModel.edges.length,
  };
}

function pushModel(next: OverviewModel, refit = false) {
  if (!renderer || !currentModel) throw new Error("Graph harness is not mounted");
  currentModel = { ...next, revision: currentModel.revision + 1 };
  renderer.update(renderInput(refit));
}

function setMotion(enabled: boolean) {
  motionRequested = enabled;
  presentation = { ...presentation, motion: enabled };
  renderer?.setMotion(enabled);
}

function setModelEvents(nodeIds: readonly string[], kind: "activity" | "tool" = "tool", perNode = 1) {
  if (!currentModel) throw new Error("Graph harness is not mounted");
  const now = Date.now();
  const byId = new Map(currentModel.nodes.map(node => [node.id, node]));
  const events = nodeIds.flatMap(nodeId => {
    const node = byId.get(nodeId);
    if (!node) return [];
    return Array.from({ length: perNode }, () => ({
      hostId: node.hostId,
      id: `graph-readability-event-${++eventSequence}`,
      nodeId,
      kind,
      timestamp: now,
    }));
  });
  const next: OverviewModel = {
    ...currentModel,
    revision: currentModel.revision + 1,
    events: [...currentModel.events, ...events],
  };
  currentModel = next;
  return events.map(event => event.id);
}

function startActivity() {
  if (!renderer || !currentModel) throw new Error("Graph harness is not mounted");
  const nodeIds = activityNodeIds(currentModel);
  const startedWall = Date.now();
  // Motion must be running before admission so the baseline activity path and
  // the candidate activity path are exercised under the same conditions.
  // Eight tool events per selected node (no text, so no transient bubbles)
  // raise activity above the working-agent elevation floor in this fixture.
  setMotion(true);
  const eventIds = setModelEvents(nodeIds, "tool", 8);
  renderer.update(renderInput(false));
  activityState = {
    nodeIds,
    eventIds,
    startedAt: performance.now(),
    startedWall,
    eventCount: eventIds.length,
  };
  return { ...activityState, startedAtPerformanceMs: activityState.startedAt };
}

function elementScale(element: HTMLElement): { x: number; y: number } {
  let x = 1, y = 1;
  let current: HTMLElement | null = element;
  while (current && current !== parent) {
    const transform = getComputedStyle(current).transform;
    if (transform && transform !== "none") {
      try {
        const matrix = new DOMMatrixReadOnly(transform);
        const sx = Math.hypot(matrix.a, matrix.b), sy = Math.hypot(matrix.c, matrix.d);
        if (sx > 0) x *= sx;
        if (sy > 0) y *= sy;
      } catch { /* ignore non-matrix */ }
    }
    current = current.parentElement;
  }
  return { x, y };
}

function rectOf(element: Element) {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function localStylePx(element: HTMLElement, property: "width" | "height"): number | null {
  const value = parseFloat(element.style[property] || "");
  return Number.isFinite(value) ? value : null;
}

function visibleElement(element: HTMLElement | undefined): boolean {
  if (!element) return false;
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0.01 && rect.height > 0.01;
}

function stats(values: number[]) {
  if (!values.length) return { count: 0, min: null, p50: null, p95: null, max: null, total: null };
  const sorted = [...values].sort((a, b) => a - b);
  const index = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))]!;
  return {
    count: sorted.length,
    min: sorted[0]!,
    p50: index(0.5),
    p95: index(0.95),
    max: sorted[sorted.length - 1]!,
    total: sorted.reduce((sum, value) => sum + value, 0),
  };
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function cleanStats(value: ReturnType<typeof stats>) {
  const out: Record<string, number | null> = { count: value.count };
  for (const key of ["min", "p50", "p95", "max", "total"]) {
    const current = value[key as keyof typeof value];
    out[key] = typeof current === "number" ? round(current) : null;
  }
  return out;
}

function categoryOf(rawKind: string): string {
  if (rawKind === "project" || rawKind === "logical-project") return "project";
  return rawKind || "unknown";
}

function measureNodes() {
  if (!currentModel) return [];
  const modelNodes = new Map(currentModel.nodes.map(node => [node.id, node]));
  const layoutNodes = lastLayout?.nodes as Map<string, any> | undefined;
  const buttons = [...parent.querySelectorAll<HTMLButtonElement>("[data-overview-id]")];
  return buttons.map(button => {
    const rawKind = button.dataset.overviewKind ?? "";
    const kind = categoryOf(rawKind);
    const id = button.dataset.overviewId ?? "";
    const targetRect = rectOf(button);
    const targetScale = elementScale(button);
    const targetLocalWidth = localStylePx(button, "width") ?? (targetScale.x ? targetRect.width / targetScale.x : targetRect.width);
    const targetLocalHeight = localStylePx(button, "height") ?? (targetScale.y ? targetRect.height / targetScale.y : targetRect.height);
    const targetCssWidth = targetLocalWidth * targetScale.x;
    const targetCssHeight = targetLocalHeight * targetScale.y;
    const children = [...button.children] as HTMLElement[];
    const glyph = children.find(child => child.tagName === "SPAN") as HTMLElement | undefined;
    const avatar = children[2] as HTMLElement | undefined;
    const image = button.querySelector("img") as HTMLImageElement | null;
    const label = children[4] as HTMLElement | undefined;
    const iconImage = kind === "project" && image && visibleElement(image) ? image : null;
    const iconElement = iconImage ?? glyph;
    let icon: any = null;
    if (iconElement && visibleElement(iconElement)) {
      const iconScale = elementScale(iconElement);
      const iconRect = rectOf(iconElement);
      const localWidth = localStylePx(iconElement, "width") ?? (iconScale.x ? iconRect.width / iconScale.x : iconRect.width);
      const localHeight = localStylePx(iconElement, "height") ?? (iconScale.y ? iconRect.height / iconScale.y : iconRect.height);
      const cssWidth = localWidth * iconScale.x;
      const cssHeight = localHeight * iconScale.y;
      icon = {
        source: iconImage ? "image" : "glyph",
        cssWidth: round(cssWidth),
        cssHeight: round(cssHeight),
        minCss: round(Math.min(cssWidth, cssHeight)),
        rectWidth: round(iconRect.width),
        rectHeight: round(iconRect.height),
        rect: { x: round(iconRect.x), y: round(iconRect.y), width: round(iconRect.width), height: round(iconRect.height) },
      };
    }
    let labelInfo: any = null;
    if (label) {
      const labelStyle = getComputedStyle(label);
      const labelRect = rectOf(label);
      const labelText = (label.textContent ?? "").trim();
      const labelVisible = labelStyle.display !== "none" && labelStyle.visibility !== "hidden"
        && Number(labelStyle.opacity) > 0 && labelRect.width > 0.01 && labelRect.height > 0.01 && labelText.length > 0;
      if (labelVisible) {
        const pieces = label.childElementCount
          ? ([...label.children] as HTMLElement[]).filter(piece => (piece.textContent ?? "").trim().length > 0)
          : [label];
        const fonts = pieces.map(piece => {
          const pieceScale = elementScale(piece);
          return (parseFloat(getComputedStyle(piece).fontSize) || 0) * pieceScale.y;
        });
        labelInfo = {
          visible: true,
          text: labelText.slice(0, 160),
          primaryFontCssPx: round(fonts[0] ?? 0),
          secondaryFontCssPx: fonts.length > 1 ? round(Math.min(...fonts.slice(1))) : null,
          minFontCssPx: round(Math.min(...fonts)),
          pieces: pieces.length,
          rect: { x: round(labelRect.x), y: round(labelRect.y), width: round(labelRect.width), height: round(labelRect.height) },
        };
      } else {
        labelInfo = { visible: false, text: labelText.slice(0, 160), primaryFontCssPx: null, secondaryFontCssPx: null, minFontCssPx: null, pieces: 0, rect: null };
      }
    }
    let avatarInfo = null;
    if (avatar) {
      const avatarRect = rectOf(avatar);
      const avatarScale = elementScale(avatar);
      avatarInfo = {
        text: avatar.textContent ?? "",
        rectWidth: round(avatarRect.width),
        rectHeight: round(avatarRect.height),
        fontSizeCssPx: round((parseFloat(getComputedStyle(avatar).fontSize) || 0) * avatarScale.y),
      };
    }
    const modelNode = modelNodes.get(id);
    const layoutNode = layoutNodes?.get(id);
    const members = button.dataset.overviewMembers ? JSON.parse(button.dataset.overviewMembers) : [];
    return {
      id,
      rawKind,
      kind,
      role: button.dataset.overviewRole ?? "",
      projectId: button.dataset.overviewProject ?? "",
      workspaceId: button.dataset.overviewWorkspace ?? "",
      visible: targetRect.width > 0.01 && targetRect.height > 0.01 && button.dataset.overviewVisible !== "false",
      interactive: button.dataset.overviewInteractive === "true" || button.tabIndex >= 0,
      center: { x: round(targetRect.x + targetRect.width / 2), y: round(targetRect.y + targetRect.height / 2) },
      rect: { x: round(targetRect.x), y: round(targetRect.y), width: round(targetRect.width), height: round(targetRect.height) },
      targetCssWidth: round(targetCssWidth),
      targetCssHeight: round(targetCssHeight),
      targetMinCss: round(Math.min(targetCssWidth, targetCssHeight)),
      targetMinRect: round(Math.min(targetRect.width, targetRect.height)),
      targetLocalWidth: round(targetLocalWidth),
      targetLocalHeight: round(targetLocalHeight),
      targetLocalMin: round(Math.min(targetLocalWidth, targetLocalHeight)),
      layout: layoutNode ? {
        position: { x: round(layoutNode.position.x), y: round(layoutNode.position.y) },
        bodyWidth: round(layoutNode.body.width),
        bodyHeight: round(layoutNode.body.height),
        boundsWidth: round(layoutNode.bounds.width),
        boundsHeight: round(layoutNode.bounds.height),
        labelWidth: layoutNode.labelBounds ? round(layoutNode.labelBounds.width) : null,
        labelHeight: layoutNode.labelBounds ? round(layoutNode.labelBounds.height) : null,
        controlWidth: layoutNode.controlBounds ? round(layoutNode.controlBounds.width) : null,
        controlHeight: layoutNode.controlBounds ? round(layoutNode.controlBounds.height) : null,
      } : null,
      icon,
      label: labelInfo,
      avatar: avatarInfo,
      badgeText: children[5]?.textContent ?? "",
      members,
      logicalGroup: rawKind === "logical-project",
      modelNode: !!modelNode,
    };
  });
}

function summarizeNodeGroup(nodes: any[]) {
  const visible = nodes.filter(node => node.visible);
  const icons = visible.map(node => node.icon?.minCss).filter((value: unknown): value is number => typeof value === "number");
  const iconWidths = visible.map(node => node.icon?.cssWidth).filter((value: unknown): value is number => typeof value === "number");
  const iconHeights = visible.map(node => node.icon?.cssHeight).filter((value: unknown): value is number => typeof value === "number");
  const iconRects = visible.map(node => node.icon ? Math.min(node.icon.rectWidth, node.icon.rectHeight) : null).filter((value: unknown): value is number => typeof value === "number");
  const labels = visible.filter(node => node.label?.visible);
  const primary = labels.map(node => node.label.primaryFontCssPx).filter((value: unknown): value is number => typeof value === "number");
  const secondary = labels.map(node => node.label.secondaryFontCssPx).filter((value: unknown): value is number => typeof value === "number");
  const labelsMin = labels.map(node => node.label.minFontCssPx).filter((value: unknown): value is number => typeof value === "number");
  const targets = visible.map(node => node.targetMinCss);
  const targetRects = visible.map(node => node.targetMinRect);
  const targetLocals = visible.map(node => node.targetLocalMin);
  const avatars = visible.map(node => node.avatar?.fontSizeCssPx).filter((value: unknown): value is number => typeof value === "number");
  return {
    count: nodes.length,
    visibleCount: visible.length,
    iconCssPx: cleanStats(stats(icons)),
    iconWidthCssPx: cleanStats(stats(iconWidths)),
    iconHeightCssPx: cleanStats(stats(iconHeights)),
    iconRectCssPx: cleanStats(stats(iconRects)),
    labelVisibleCount: labels.length,
    labelPrimaryFontCssPx: cleanStats(stats(primary)),
    labelSecondaryFontCssPx: cleanStats(stats(secondary)),
    labelMinFontCssPx: cleanStats(stats(labelsMin)),
    targetCssPx: cleanStats(stats(targets)),
    targetRectCssPx: cleanStats(stats(targetRects)),
    targetLocalPx: cleanStats(stats(targetLocals)),
    avatarFontCssPx: cleanStats(stats(avatars)),
  };
}

function readabilitySummary(nodes: any[]) {
  const byKind: Record<string, any> = {};
  for (const category of ["project", "workspace", "agent", "provider-subagent", "completed-group", "unknown"]) {
    const list = nodes.filter(node => node.kind === category);
    if (list.length) byKind[category] = summarizeNodeGroup(list);
  }
  const categories = new Map<string, any[]>();
  for (const node of nodes) {
    const key = node.kind === "project" ? "project" : node.kind;
    const list = categories.get(key) ?? [];
    list.push(node);
    categories.set(key, list);
  }
  const below = (nodesList: any[], read: (node: any) => number | null, threshold: number) =>
    nodesList.filter(node => {
      const value = read(node);
      return typeof value === "number" && value < threshold - 0.01;
    }).length;
  const projectNodes = nodes.filter(node => node.kind === "project");
  const agentNodes = nodes.filter(node => node.kind === "agent");
  const nativeNodes = nodes.filter(node => node.kind === "provider-subagent");
  const workspaceNodes = nodes.filter(node => node.kind === "workspace");
  const visibleNodes = nodes.filter(node => node.visible);
  const visibleProjectLabels = projectNodes.filter(node => node.label?.visible);
  const visibleWorkspaceLabels = workspaceNodes.filter(node => node.label?.visible);
  return {
    byKind,
    thresholds: {
      projectIconBelow32: below(projectNodes, node => node.icon?.minCss ?? null, 32),
      agentIconBelow28: below(agentNodes, node => node.icon?.minCss ?? null, 28),
      nativeIconBelow24: below(nativeNodes, node => node.icon?.minCss ?? null, 24),
      projectPrimaryLabelBelow14: below(visibleProjectLabels, node => node.label?.primaryFontCssPx ?? null, 14),
      workspacePrimaryLabelBelow14: below(visibleWorkspaceLabels, node => node.label?.primaryFontCssPx ?? null, 14),
      workspaceSecondaryLabelBelow12: below(visibleWorkspaceLabels, node => node.label?.secondaryFontCssPx ?? null, 12),
      targetBelow32: below(visibleNodes, node => node.targetMinCss, 32),
      targetBelow44: below(visibleNodes, node => node.targetMinCss, 44),
      targetLocalBelow44: below(visibleNodes, node => node.targetLocalMin, 44),
    },
    visibleLabelCount: visibleNodes.filter(node => node.label?.visible).length,
    hiddenAgentLabelCount: [...agentNodes, ...nativeNodes].filter(node => !node.label?.visible).length,
  };
}

function edgeLength(points: Array<{ x: number; y: number }>): number {
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    length += Math.hypot(points[index]!.x - points[index - 1]!.x, points[index]!.y - points[index - 1]!.y);
  }
  return length;
}

function rectOverlapCount(items: Array<{ id: string; rect: { x: number; y: number; width: number; height: number } }>, tolerance = 0.5) {
  let count = 0;
  const examples: Array<{ a: string; b: string }> = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i]!, b = items[j]!;
    const width = Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width) - Math.max(a.rect.x, b.rect.x);
    const height = Math.min(a.rect.y + a.rect.height, b.rect.y + b.rect.height) - Math.max(a.rect.y, b.rect.y);
    if (width > tolerance && height > tolerance) {
      count++;
      if (examples.length < 12) examples.push({ a: a.id, b: b.id });
    }
  }
  return { count, examples };
}

function layoutMetrics(nodes: any[]) {
  if (!lastLayout) return null;
  const projects = lastLayout.projects as any[];
  const allOwnershipEdges = projects.flatMap(project => project.edges.map((edge: any) => ({ projectId: project.id, edge })));
  const ownershipWorldLengths = allOwnershipEdges.map(({ edge }: any) => edge.length as number);
  const ownershipScreenLengths: Array<number | null> = allOwnershipEdges.map((_: any, index: number) => {
    const route = latestRoutes[index];
    return route && route.length > 1 ? edgeLength(route) : null;
  });
  const layoutDelegationWorldLengths = (lastLayout.delegationEdges ?? []).map((edge: any) => edge.length as number);
  const delegationRoutes = latestRoutes.slice(allOwnershipEdges.length);
  const delegationScreenLengths = delegationRoutes.map(route => edgeLength(route));
  const edgeSeriesOwnership = allOwnershipEdges.map(({ projectId, edge }: any, index: number) => ({
    projectId,
    edgeId: edge.id,
    source: edge.source,
    target: edge.target,
    worldLength: round(edge.length),
    screenLength: typeof ownershipScreenLengths[index] === "number" ? round(ownershipScreenLengths[index]!) : null,
  }));
  const edgeSeriesDelegation = delegationRoutes.map((route, index) => ({
    index,
    screenLength: round(edgeLength(route)),
  }));
  const perProject = projects.map((project, index) => {
    const start = projects.slice(0, index).reduce((sum, item) => sum + item.edges.length, 0);
    const world = project.edges.map((edge: any) => edge.length as number);
    const screen = project.edges.map((_: any, offset: number) => ownershipScreenLengths[start + offset]).filter((value): value is number => typeof value === "number");
    return {
      id: project.id,
      name: project.name,
      edgeCount: project.edges.length,
      world: cleanStats(stats(world)),
      screen: cleanStats(stats(screen)),
    };
  });

  const conflicts: {
    unrelatedNodeIntersections: any[];
    ownershipCrossings: any[];
    nodeOverlaps: any[];
    nodeBodyOverlaps: any[];
  } = { unrelatedNodeIntersections: [], ownershipCrossings: [], nodeOverlaps: [], nodeBodyOverlaps: [] };
  for (const project of projects) {
    for (const conflict of findUnrelatedNodeIntersections(project.edges, project.nodes)) {
      conflicts.unrelatedNodeIntersections.push({ projectId: project.id, ...conflict });
    }
    for (const conflict of findOwnershipCrossings(project.edges)) {
      conflicts.ownershipCrossings.push({ projectId: project.id, ...conflict });
    }
    for (let i = 0; i < project.nodes.length; i++) for (let j = i + 1; j < project.nodes.length; j++) {
      const a = project.nodes[i]!, b = project.nodes[j]!;
      if (rectsOverlap(a.bounds, b.bounds)) {
        conflicts.nodeOverlaps.push({ projectId: project.id, a: a.id, b: b.id });
      }
      if (rectsOverlap(a.body, b.body)) {
        conflicts.nodeBodyOverlaps.push({ projectId: project.id, a: a.id, b: b.id });
      }
    }
  }

  const groups = observedScene
    ? observedScene.children.filter((child: any) => child.type === "Group" && !child.userData?.overviewCommunications)
    : [];
  const clusters = projects.map((project, index) => {
    const group = groups[index];
    const matched = !!group;
    const scale = group ? Math.abs(group.scale.x) : project.scale;
    const originX = group ? group.position.x : project.position.x;
    const originY = group ? group.position.y : project.position.y;
    const bounds = {
      x: originX + project.bounds.x * scale,
      y: originY + project.bounds.y * scale,
      width: project.bounds.width * scale,
      height: project.bounds.height * scale,
    };
    return {
      id: project.id,
      name: project.name,
      index,
      matched,
      origin: { x: round(originX), y: round(originY) },
      scale: round(scale, 5),
      layoutScale: round(project.scale, 5),
      bounds: { x: round(bounds.x), y: round(bounds.y), width: round(bounds.width), height: round(bounds.height) },
      worldBounds: { x: round(project.bounds.x), y: round(project.bounds.y), width: round(project.bounds.width), height: round(project.bounds.height) },
      worldArea: round(project.bounds.width * project.bounds.height),
      screenArea: round(bounds.width * bounds.height),
      nodeCount: project.nodes.length,
      edgeCount: project.edges.length,
      workspaceCount: project.workspaceIds?.length ?? 0,
      agentCount: project.agentIds?.length ?? 0,
    };
  });
  const union = clusters.length ? {
    minX: round(Math.min(...clusters.map(cluster => cluster.bounds.x))),
    minY: round(Math.min(...clusters.map(cluster => cluster.bounds.y))),
    maxX: round(Math.max(...clusters.map(cluster => cluster.bounds.x + cluster.bounds.width))),
    maxY: round(Math.max(...clusters.map(cluster => cluster.bounds.y + cluster.bounds.height))),
  } : null;
  if (union) {
    (union as any).width = round((union as any).maxX - (union as any).minX);
    (union as any).height = round((union as any).maxY - (union as any).minY);
  }
  const viewport = { width: parent.clientWidth, height: parent.clientHeight };
  const inside = clusters.filter(cluster => cluster.bounds.x >= -0.5 && cluster.bounds.y >= -0.5
    && cluster.bounds.x + cluster.bounds.width <= viewport.width + 0.5
    && cluster.bounds.y + cluster.bounds.height <= viewport.height + 0.5).length;
  const fullyOffscreen = clusters.filter(cluster => cluster.bounds.x + cluster.bounds.width <= 0
    || cluster.bounds.y + cluster.bounds.height <= 0
    || cluster.bounds.x >= viewport.width || cluster.bounds.y >= viewport.height).length;

  const visibleTargets = nodes.filter(node => node.visible).map(node => ({ id: node.id, rect: node.rect }));
  const visibleLabels = nodes.filter(node => node.visible && node.label?.visible && node.label.rect)
    .map(node => ({ id: node.id, rect: node.label.rect }));
  const targetOverlaps = rectOverlapCount(visibleTargets);
  const labelOverlaps = rectOverlapCount(visibleLabels);
  return {
    layout: {
      width: lastLayout.width,
      height: lastLayout.height,
      projectCount: projects.length,
      nodeCount: lastLayout.nodes?.size ?? 0,
      groupCount: lastLayout.groups?.length ?? 0,
      ownershipEdgeCount: allOwnershipEdges.length,
      layoutDelegationEdgeCount: (lastLayout.delegationEdges ?? []).length,
      sceneGroupCount: groups.length,
      groupsMatchedProjects: clusters.every(cluster => cluster.matched),
    },
    clusters,
    fullClusterBounds: {
      union,
      viewport,
      fullyInsideViewport: inside,
      fullyOffscreen,
      clusterScale: cleanStats(stats(clusters.map(cluster => cluster.scale))),
      branchAreaWorld: cleanStats(stats(clusters.map(cluster => cluster.worldArea))),
      branchAreaScreen: cleanStats(stats(clusters.map(cluster => cluster.screenArea))),
    },
    edges: {
      ownership: {
        count: allOwnershipEdges.length,
        world: cleanStats(stats(ownershipWorldLengths)),
        screen: cleanStats(stats(ownershipScreenLengths.filter((value): value is number => typeof value === "number"))),
      },
      delegation: {
        layoutCount: layoutDelegationWorldLengths.length,
        visibleScreenRouteCount: delegationRoutes.length,
        layoutWorld: cleanStats(stats(layoutDelegationWorldLengths)),
        screen: cleanStats(stats(delegationScreenLengths)),
      },
      routeAssociation: {
        ownershipEdgeCount: allOwnershipEdges.length,
        capturedRouteCount: latestRoutes.length,
        extraRoutesAfterOwnership: Math.max(0, latestRoutes.length - allOwnershipEdges.length),
        missingOwnershipRoutes: allOwnershipEdges.filter((_: any, index: number) => !latestRoutes[index]).length,
      },
      perProject,
      series: {
        ownership: edgeSeriesOwnership,
        delegation: edgeSeriesDelegation,
      },
    },
    conflicts: {
      unrelatedNodeIntersections: { count: conflicts.unrelatedNodeIntersections.length, examples: conflicts.unrelatedNodeIntersections.slice(0, 12) },
      ownershipCrossings: { count: conflicts.ownershipCrossings.length, examples: conflicts.ownershipCrossings.slice(0, 12) },
      nodeOverlaps: { count: conflicts.nodeOverlaps.length, examples: conflicts.nodeOverlaps.slice(0, 12) },
      nodeBodyOverlaps: { count: conflicts.nodeBodyOverlaps.length, examples: conflicts.nodeBodyOverlaps.slice(0, 12) },
      domTargetOverlaps: targetOverlaps,
      domVisibleLabelOverlaps: labelOverlaps,
    },
  };
}

function representedEvidence(nodes: any[]) {
  if (!currentModel) return null;
  const modelNodeIds = new Set(currentModel.nodes.map(node => node.id));
  const modelWorkspaceIds = new Set(currentModel.workspaces.map(node => node.id));
  const domDirectNodes = nodes.filter(node => ["agent", "provider-subagent"].includes(node.kind));
  const groups = nodes.filter(node => node.kind === "completed-group");
  const groupMembers = groups.flatMap(group => group.members as string[]);
  const represented = [...domDirectNodes.map(node => node.id), ...groupMembers];
  const representedSet = new Set(represented);
  const seen = new Set<string>();
  const duplicateRepresentedIds = new Set<string>();
  for (const id of represented) {
    if (seen.has(id)) duplicateRepresentedIds.add(id);
    seen.add(id);
  }
  const modelNodesById = new Map(currentModel.nodes.map(node => [node.id, node]));
  const directAgentIds = new Set(domDirectNodes.map(node => node.id));
  const groupMemberSet = new Set(groupMembers);
  const domWorkspaceIds = new Set(nodes.filter(node => node.kind === "workspace").map(node => node.id));
  const domProjectRootIds = new Set(nodes.filter(node => node.kind === "project").map(node => node.id));
  const domLogicalProjectIds = new Set(nodes.filter(node => node.kind === "project" && node.logicalGroup).map(node => node.id));
  const layoutNodeIds = lastLayout ? [...lastLayout.nodes.keys()] : [];
  const layoutNodeSet = new Set(layoutNodeIds);
  const domIds = new Set(nodes.map(node => node.id));
  const missingLayoutNodeIds = layoutNodeIds.filter(id => !domIds.has(id));
  const unexpectedDomNodeIds = [...domIds].filter(id => !layoutNodeSet.has(id));
  // Logical grouped projects are represented by their logical root; solo
  // projects remain direct roots. Unassigned host areas are layout roots too.
  const expectedModelNodeIds = [...modelNodeIds];
  const missingModelNodeIds = expectedModelNodeIds.filter(id => !representedSet.has(id));
  const unexpectedRepresentedIds = [...represented].filter(id => !modelNodeIds.has(id));
  const missingModelWorkspaceIds = [...modelWorkspaceIds].filter(id => !domWorkspaceIds.has(id));
  const unexpectedWorkspaceIds = [...domWorkspaceIds].filter(id => !modelWorkspaceIds.has(id));
  const completedGroupMemberCounts = groups.map(group => ({ id: group.id, members: group.members.length }));
  return {
    domNodeCount: nodes.length,
    domKinds: nodes.reduce((counts: Record<string, number>, node) => {
      counts[node.rawKind] = (counts[node.rawKind] ?? 0) + 1;
      return counts;
    }, {}),
    domIds: nodes.map(node => node.id),
    directAgentCount: domDirectNodes.length,
    directManagedOrNative: {
      agent: domDirectNodes.filter(node => node.kind === "agent").length,
      providerSubagent: domDirectNodes.filter(node => node.kind === "provider-subagent").length,
    },
    completedGroupCount: groups.length,
    completedGroupMembers: groupMembers.length,
    completedGroups: completedGroupMemberCounts,
    representedModelNodes: representedSet.size,
    modelNodeCount: modelNodeIds.size,
    missingModelNodeIds,
    unexpectedRepresentedIds,
    duplicateRepresentedIds: [...duplicateRepresentedIds],
    directAndGroupIntersection: [...directAgentIds].filter(id => groupMemberSet.has(id)),
    missingModelWorkspaceIds,
    unexpectedWorkspaceIds,
    domWorkspaceCount: domWorkspaceIds.size,
    domProjectRootIds: [...domProjectRootIds],
    domLogicalProjectIds: [...domLogicalProjectIds],
    domRawProjectCount: nodes.filter(node => node.kind === "project").length,
    layoutProjectRootIds: lastLayout ? lastLayout.projects.map((project: any) => project.id) : [],
    layoutNodeIds,
    missingLayoutNodeIds,
    unexpectedDomNodeIds,
    layoutMemberMapSize: lastLayout?.memberToDisplay?.size ?? 0,
    modelNodeKinds: currentModel.nodes.reduce((counts: Record<string, number>, node) => {
      counts[node.kind] = (counts[node.kind] ?? 0) + 1;
      return counts;
    }, {}),
    representedAgentsWithoutModelNode: [...representedSet].filter(id => !modelNodeIds.has(id)),
    modelNodesNotDirectOrGrouped: missingModelNodeIds,
    sampleDirect: domDirectNodes.slice(0, 4).map(node => ({ id: node.id, rawKind: node.rawKind, role: node.role })),
  };
}

function resourceEvidence(nodes: any[]) {
  const canvas = parent.querySelector("canvas") as HTMLCanvasElement | null;
  const gl = canvas ? (canvas.getContext("webgl2") || canvas.getContext("webgl")) : null;
  let webglRenderer: string | null = null;
  let webglVersion: string | null = null;
  if (gl) {
    webglVersion = gl.getParameter(gl.VERSION) ?? null;
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    webglRenderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  }
  const info = observedRenderer?.info;
  const memory = (performance as any).memory;
  const groups = observedScene
    ? observedScene.children.filter((child: any) => child.type === "Group")
    : [];
  return {
    domNodes: document.querySelectorAll("*").length,
    canvases: document.querySelectorAll("canvas").length,
    overlayNodes: nodes.length,
    overlayChildren: parent.children.length,
    sceneChildren: observedScene?.children?.length ?? 0,
    sceneGroups: groups.length,
    webglVersion,
    webglRenderer,
    rendererInfo: info ? {
      calls: info.render?.calls ?? null,
      triangles: info.render?.triangles ?? null,
      points: info.render?.points ?? null,
      lines: info.render?.lines ?? null,
      frame: info.render?.frame ?? null,
      geometries: info.memory?.geometries ?? null,
      textures: info.memory?.textures ?? null,
      programs: info.programs?.length ?? null,
    } : null,
    canvas: canvas ? {
      width: canvas.width,
      height: canvas.height,
      clientWidth: canvas.clientWidth,
      clientHeight: canvas.clientHeight,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    } : null,
    devicePixelRatio: window.devicePixelRatio,
    jsHeap: memory ? { used: memory.usedJSHeapSize, total: memory.totalJSHeapSize, limit: memory.jsHeapSizeLimit } : null,
    frames: telemetry.frames,
    layoutBuilds: telemetry.layoutBuilds,
    routeSyncs: telemetry.routeSyncs,
    errors: [...telemetry.errors],
    shaderLogs: [...shaderLogs],
  };
}

function cameraCapabilities() {
  const methods = renderer ? Object.keys(renderer as any).filter(key => typeof (renderer as any)[key] === "function").sort() : [];
  const candidateMethods = ["getCamera", "setCamera", "cameraState", "zoomAt", "zoomBy", "panBy", "resetView", "fitAll", "navigate"];
  const listed: Record<string, boolean> = {};
  for (const method of candidateMethods) listed[method] = !!renderer && typeof (renderer as any)[method] === "function";
  let camera: any = null;
  if (renderer && typeof (renderer as any).getCamera === "function") {
    try { camera = (renderer as any).getCamera(); } catch (error) { camera = { error: error instanceof Error ? error.message : String(error) }; }
  }
  const controls = [...document.querySelectorAll<HTMLElement>("[data-overview-camera]")].map(element => ({
    action: element.getAttribute("data-overview-camera"),
    rect: rectOf(element),
    ariaLabel: element.getAttribute("aria-label"),
    visible: visibleElement(element),
  }));
  return {
    rendererMethods: methods,
    candidateMethods: listed,
    camera,
    cameraControls: controls,
    cameraNote: camera === null
      ? "No public getCamera() on this source; DOM/scene geometry is measured directly."
      : "Camera read from public renderer.getCamera().",
  };
}

function sceneGroups(): any[] {
  return observedScene
    ? observedScene.children.filter((child: any) => child.type === "Group" && !child.userData?.overviewCommunications)
    : [];
}

function tooltipEvidence() {
  const element = parent.querySelector('[role="tooltip"]') as HTMLElement | null;
  if (!element) return { present: false, visible: false, text: "", fontSize: null, rect: null };
  const style = getComputedStyle(element);
  const box = rectOf(element);
  return {
    present: true,
    visible: style.display !== "none" && style.visibility !== "hidden" && box.width > 0.01 && box.height > 0.01,
    text: element.textContent ?? "",
    fontSize: parseFloat(style.fontSize) || null,
    display: style.display,
    visibility: style.visibility,
    rect: { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) },
  };
}

function collapseControlsEvidence() {
  return [...parent.querySelectorAll<HTMLElement>("[data-overview-collapse]")].map(element => {
    const style = getComputedStyle(element);
    const box = rectOf(element);
    return {
      groupId: element.dataset.overviewCollapse ?? null,
      id: element.id,
      label: element.getAttribute("aria-label"),
      text: element.textContent ?? "",
      fontSize: parseFloat(style.fontSize) || null,
      localWidth: localStylePx(element, "width"),
      localHeight: localStylePx(element, "height"),
      rect: { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) },
      visible: visibleElement(element),
    };
  });
}

function layoutFootprintsEvidence() {
  if (!lastLayout) return null;
  const rows = [...lastLayout.nodes.values()].map((node: any) => ({
    id: node.id,
    kind: node.kind,
    rawKind: node.kind === "project" && node.logicalGroup ? "logical-project" : node.kind,
    bodyWidth: node.body?.width ?? null,
    bodyHeight: node.body?.height ?? null,
    boundsWidth: node.bounds?.width ?? null,
    boundsHeight: node.bounds?.height ?? null,
    labelWidth: node.labelBounds?.width ?? null,
    labelHeight: node.labelBounds?.height ?? null,
    controlWidth: node.controlBounds?.width ?? null,
    controlHeight: node.controlBounds?.height ?? null,
  }));
  const byKind: Record<string, any> = {};
  for (const kind of [...new Set(rows.map((row: any) => row.rawKind))]) {
    const items = rows.filter((row: any) => row.rawKind === kind);
    byKind[kind] = {
      count: items.length,
      bodyWidth: cleanStats(stats(items.map((row: any) => row.bodyWidth).filter(Number.isFinite))),
      bodyHeight: cleanStats(stats(items.map((row: any) => row.bodyHeight).filter(Number.isFinite))),
      boundsWidth: cleanStats(stats(items.map((row: any) => row.boundsWidth).filter(Number.isFinite))),
      boundsHeight: cleanStats(stats(items.map((row: any) => row.boundsHeight).filter(Number.isFinite))),
      labelWidth: cleanStats(stats(items.map((row: any) => row.labelWidth).filter(Number.isFinite))),
      labelHeight: cleanStats(stats(items.map((row: any) => row.labelHeight).filter(Number.isFinite))),
      controlWidth: cleanStats(stats(items.map((row: any) => row.controlWidth).filter(Number.isFinite))),
      controlHeight: cleanStats(stats(items.map((row: any) => row.controlHeight).filter(Number.isFinite))),
    };
  }
  return {
    byKind,
    completedGroupSamples: rows.filter((row: any) => row.rawKind === "completed-group").slice(0, 8),
  };
}

function alignmentEvidence() {
  if (!lastLayout) return null;
  const projects = lastLayout.projects as any[];
  const groups = sceneGroups();
  const camera = renderer && typeof (renderer as any).getCamera === "function" ? (renderer as any).getCamera() : null;
  let maxSceneCameraError: number | null = null;
  let sceneCameraChecked = 0;
  if (camera && groups.length === projects.length) {
    maxSceneCameraError = 0;
    for (let index = 0; index < projects.length; index++) {
      const project = projects[index]!, group = groups[index]!;
      const expectedX = camera.x + project.position.x * camera.zoom;
      const expectedY = camera.y + project.position.y * camera.zoom;
      const expectedScale = project.scale * camera.zoom;
      const error = Math.max(
        Math.abs(group.position.x - expectedX),
        Math.abs(group.position.y - expectedY),
        Math.abs(Math.abs(group.scale.x) - expectedScale),
      );
      maxSceneCameraError = Math.max(maxSceneCameraError, error);
      sceneCameraChecked += 1;
    }
  }
  const buttons = new Map([...parent.querySelectorAll<HTMLButtonElement>("[data-overview-id]")]
    .map(button => [button.dataset.overviewId ?? "", button] as const));
  let maxDomNodeCenterError = 0, domNodesCompared = 0;
  const missingDomNodes: string[] = [];
  for (let index = 0; index < projects.length; index++) {
    const project = projects[index]!, group = groups[index];
    if (!group) continue;
    const scale = group.scale.x;
    for (const node of project.nodes as any[]) {
      const button = buttons.get(node.id);
      if (!button) { missingDomNodes.push(node.id); continue; }
      const expectedX = group.position.x + node.position.x * scale;
      const expectedY = group.position.y + node.position.y * scale;
      const box = button.getBoundingClientRect();
      const centerX = box.x + box.width / 2, centerY = box.y + box.height / 2;
      maxDomNodeCenterError = Math.max(maxDomNodeCenterError, Math.hypot(centerX - expectedX, centerY - expectedY));
      domNodesCompared += 1;
    }
  }
  const ownershipEdges: Array<{ projectIndex: number; edge: any }> = [];
  for (let index = 0; index < projects.length; index++) {
    for (const edge of projects[index]!.edges as any[]) ownershipEdges.push({ projectIndex: index, edge });
  }
  let maxRoutePointError = 0, routePointsCompared = 0, routesCompared = 0, missingRoutes = 0, routeShapeMismatch = 0;
  const missingRouteExamples: string[] = [];
  for (let index = 0; index < ownershipEdges.length; index++) {
    const { projectIndex, edge } = ownershipEdges[index]!;
    const group = groups[projectIndex];
    const route = latestRoutes[index];
    if (!group || !route) { missingRoutes += 1; if (missingRouteExamples.length < 8) missingRouteExamples.push(edge.id); continue; }
    if (route.length !== edge.points.length) { routeShapeMismatch += 1; continue; }
    const scale = group.scale.x;
    for (let pointIndex = 0; pointIndex < edge.points.length; pointIndex++) {
      const point = edge.points[pointIndex]!, screenPoint = route[pointIndex]!;
      const expectedX = group.position.x + point.x * scale;
      const expectedY = group.position.y + point.y * scale;
      maxRoutePointError = Math.max(maxRoutePointError, Math.hypot(screenPoint.x - expectedX, screenPoint.y - expectedY));
      routePointsCompared += 1;
    }
    routesCompared += 1;
  }
  return {
    projects: projects.length,
    groups: groups.length,
    camera,
    sceneCameraTransform: {
      available: maxSceneCameraError !== null,
      checked: sceneCameraChecked,
      maxError: maxSceneCameraError === null ? null : round(maxSceneCameraError),
    },
    overlayDomNodes: {
      compared: domNodesCompared,
      missing: missingDomNodes.length,
      missingExamples: missingDomNodes.slice(0, 8),
      maxCenterError: round(maxDomNodeCenterError),
    },
    overlayRoutes: {
      compared: routesCompared,
      pointsCompared: routePointsCompared,
      missing: missingRoutes,
      missingExamples: missingRouteExamples,
      shapeMismatch: routeShapeMismatch,
      maxPointError: round(maxRoutePointError),
    },
  };
}

function denseWorkspaceEvidence() {
  if (!denseInfo || !currentModel || !lastLayout) return null;
  const workspaceId = denseInfo.workspaceId;
  const added = new Set(denseInfo.addedAgentIds);
  const buttons = [...parent.querySelectorAll<HTMLButtonElement>("[data-overview-id]")];
  const directAgents = buttons.filter(button => button.dataset.overviewWorkspace === workspaceId
    && (button.dataset.overviewKind === "agent" || button.dataset.overviewKind === "provider-subagent"));
  const directAdded = directAgents.filter(button => added.has(button.dataset.overviewId ?? ""));
  const groupMembers = buttons.filter(button => button.dataset.overviewKind === "completed-group")
    .flatMap(button => { try { return JSON.parse(button.dataset.overviewMembers || "[]") as string[]; } catch { return []; } });
  const hiddenAdded = groupMembers.filter(id => added.has(id));
  const layoutAgentIds = [...lastLayout.nodes.values()]
    .filter((node: any) => node.workspaceId === workspaceId && (node.kind === "agent" || node.kind === "provider-subagent"));
  const layoutAdded = layoutAgentIds.filter((node: any) => added.has(node.id));
  const modelWorkspaceNodes = currentModel.nodes.filter(node => node.workspaceId === workspaceId);
  return {
    workspaceId,
    addedCount: denseInfo.addedCount,
    addedIds: [...added],
    addedInLayout: layoutAdded.length,
    addedDirectInDom: directAdded.length,
    addedHiddenInGroupCount: hiddenAdded.length,
    addedHiddenInGroupExamples: hiddenAdded.slice(0, 8),
    directActiveNodesInWorkspace: directAgents.length,
    layoutAgentNodesInWorkspace: layoutAgentIds.length,
    modelNodesInWorkspace: modelWorkspaceNodes.length,
    completedGroupCountInWorkspace: buttons.filter(button => button.dataset.overviewWorkspace === workspaceId
      && button.dataset.overviewKind === "completed-group").length,
    canvasPresent: parent.querySelector("canvas") !== null,
  };
}

function nodeInfo(id: string) {
  const node = currentModel?.nodes.find(item => item.id === id);
  const button = [...parent.querySelectorAll<HTMLButtonElement>("[data-overview-id]")]
    .find(item => item.dataset.overviewId === id);
  const layoutNode = lastLayout?.nodes?.get(id);
  if (!node && !layoutNode) return null;
  return {
    id,
    label: node?.label ?? layoutNode?.label ?? "",
    kind: node?.kind ?? (layoutNode?.logicalGroup ? "logical-project" : layoutNode?.kind ?? ""),
    layoutKind: layoutNode?.kind ?? node?.kind ?? "",
    state: node?.state ?? null,
    workspaceId: node?.workspaceId ?? layoutNode?.workspaceId ?? null,
    hostId: node?.hostId ?? null,
    domId: button?.id ?? null,
    rect: button ? rectOf(button) : null,
    layout: layoutNode ? { position: { ...layoutNode.position }, body: { ...layoutNode.body }, bounds: { ...layoutNode.bounds } } : null,
  };
}

function snapshot(state = "snapshot") {
  if (!currentModel || !renderer) throw new Error("Graph harness is not mounted");
  const startedSnapshot = performance.now();
  const nodes = measureNodes();
  const typography = readabilitySummary(nodes);
  const represented = representedEvidence(nodes);
  const layoutEvidence = layoutMetrics(nodes);
  const resources = resourceEvidence(nodes);
  const rect = parent.getBoundingClientRect();
  const activity = activityState ? {
    nodeIds: activityState.nodeIds,
    eventIds: activityState.eventIds,
    eventCount: activityState.eventCount,
    startedWall: activityState.startedWall,
    startedAtPerformanceMs: round(activityState.startedAt, 1),
    elapsedMs: round(performance.now() - activityState.startedAt, 1),
    motionRequested,
  } : null;
  return {
    state,
    fixture: {
      name: fixtureName,
      hosts: currentModel.hosts.length,
      projects: currentModel.projects.length,
      workspaces: currentModel.workspaces.length,
      nodes: currentModel.nodes.length,
      edges: currentModel.edges.length,
      events: currentModel.events.length,
      nodeKinds: currentModel.nodes.reduce((counts: Record<string, number>, node) => {
        counts[node.kind] = (counts[node.kind] ?? 0) + 1;
        return counts;
      }, {}),
      stateCounts: currentModel.nodes.reduce((counts: Record<string, number>, node) => {
        counts[node.state] = (counts[node.state] ?? 0) + 1;
        return counts;
      }, {}),
      attentionCount: currentModel.nodes.filter(node => node.attention).length,
    },
    viewport: {
      width: parent.clientWidth,
      height: parent.clientHeight,
      hostRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      devicePixelRatio: window.devicePixelRatio,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    },
    theme: { name: themeName, colors: currentTheme },
    appearance: { ...appearance },
    appearanceMetrics: metricsVariant,
    motion: { requested: motionRequested, reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches },
    activity,
    focusedScope,
    selectedId,
    backCalls,
    focusHistory: [...focusHistory],
    selectHistory: [...selectHistory],
    backHistory: [...backHistory],
    denseWorkspace: denseInfo,
    denseWorkspaceEvidence: denseWorkspaceEvidence(),
    interactionLog: [...interactionLog],
    layoutFootprints: layoutFootprintsEvidence(),
    alignment: alignmentEvidence(),
    tooltip: tooltipEvidence(),
    collapseControls: collapseControlsEvidence(),
    timing: {
      wallTime: new Date().toISOString(),
      performanceNowMs: round(performance.now(), 1),
      snapshotDurationMs: round(performance.now() - startedSnapshot, 2),
    },
    typography,
    represented,
    bounds: layoutEvidence?.clusters ?? [],
    fullClusterBounds: layoutEvidence?.fullClusterBounds ?? null,
    edges: layoutEvidence?.edges ?? null,
    conflicts: layoutEvidence?.conflicts ?? null,
    layout: layoutEvidence?.layout ?? null,
    resources,
    camera: cameraCapabilities(),
    nodes,
  };
}

function ready() {
  return !!renderer && !!currentModel && telemetry.frames >= 1 && telemetry.layoutBuilds >= 1
    && !!lastLayout && parent.querySelector("canvas") !== null
    && parent.querySelectorAll("[data-overview-id]").length > 0;
}

const api = {
  mount,
  ready,
  snapshot,
  startActivity,
  setMotion,
  motion: setMotion,
  setAppearance(patch: Partial<OverviewAppearance>) {
    appearance = { ...appearance, ...patch };
    renderer?.setAppearance(appearance);
  },
  theme(next: "light" | "dark") {
    themeName = next;
    currentTheme = next === "dark" ? darkTheme : lightTheme;
    document.body.style.background = currentTheme.background;
    renderer?.updateTheme(currentTheme);
  },
  focus(scope: OverviewScope) {
    focusedScope = scope;
    presentation = { ...presentation, scope };
    renderer?.setFocus(scope);
  },
  selection(id: string | null) {
    selectedId = id;
    presentation = { ...presentation, selectedId: id };
    renderer?.setSelection(id);
  },
  groups(entries: Array<[string, "expanded" | "collapsed"]>) {
    presentation = { ...presentation, groups: new Map(entries) };
    renderer?.setGroups(presentation.groups);
  },
  callRenderer(method: string, ...args: any[]) {
    const target = renderer as any;
    if (!target || typeof target[method] !== "function") return { ok: false, method, available: false };
    try { return { ok: true, method, available: true, result: target[method](...args) }; }
    catch (error) { return { ok: false, method, available: true, error: error instanceof Error ? error.message : String(error) }; }
  },
  navigate(action: "zoom-in" | "zoom-out" | "reset" | "fit-all") {
    if (!renderer || typeof (renderer as any).navigate !== "function") return { ok: false, action, available: false };
    try { (renderer as any).navigate(action); return { ok: true, action, available: true }; }
    catch (error) { return { ok: false, action, available: true, error: error instanceof Error ? error.message : String(error) }; }
  },
  getCamera() {
    if (!renderer || typeof (renderer as any).getCamera !== "function") return null;
    try { return (renderer as any).getCamera(); } catch { return null; }
  },
  state() {
    return {
      focusedScope,
      selectedId,
      backCalls,
      focusHistory: [...focusHistory],
      selectHistory: [...selectHistory],
      backHistory: [...backHistory],
      denseWorkspace: denseInfo,
      interactionLog: [...interactionLog],
    };
  },
  nodeInfo,
  denseWorkspaceEvidence,
  alignmentEvidence,
  tooltipEvidence,
  collapseControlsEvidence,
  log(kind: string, detail: Record<string, unknown> = {}) {
    interactionLog.push({ at: round(performance.now(), 2), kind, detail });
  },
  fixtureAnchors,
  telemetry,
  frameCount() { return telemetry.frames; },
  errors() { return [...telemetry.errors]; },
  dispose: disposeRenderer,
};

(globalThis as any).overviewGraphReadability = api;
