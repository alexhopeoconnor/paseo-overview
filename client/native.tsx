import { logicalScopeRemoved, logicalProjects, logicalProjectScope } from "./logical-projects";
import { AccessibilityInfo, AppState, Pressable, ScrollView, Text, View } from "react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OverviewModel } from "../shared/model";
import type { OverviewPresentation, OverviewScope, PresentationAction } from "../shared/presentation";
import type { OverviewTheme } from "../shared/renderer";
import { buildOwnershipIndex } from "./normalize";
import { hostForDisplayId, isHostAuthoritative } from "../shared/hosts";
import { selectionColour } from "./appearance";
import { nativeGraphLayout, nativeInitialScrollX, nativeLayoutInputs, nativeSummary, type NativeGraphLayout, type NativeGraphNode } from "./native-layout";
import { NativeNode } from "./native-node";
import { containingScope } from "./presentation";

/** Scroll only as far as needed to reveal the selected node, then clamp to content. */
function nativeSelectionScroll(layout: NativeGraphLayout, node: NativeGraphNode,
  viewportWidth: number, viewportHeight: number, current: { x: number; y: number }): { x: number; y: number } | null {
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;
  const margin = 12;
  const maxX = Math.max(0, layout.width - viewportWidth);
  const maxY = Math.max(0, layout.height - viewportHeight);
  const left = node.bounds.x, right = left + node.bounds.width;
  const top = node.bounds.y, bottom = top + node.bounds.height;
  let x = current.x, y = current.y;
  if (node.bounds.width + margin * 2 >= viewportWidth) x = left - margin;
  else if (left - margin < x) x = left - margin;
  else if (right + margin > x + viewportWidth) x = right + margin - viewportWidth;
  if (node.bounds.height + margin * 2 >= viewportHeight) y = top - margin;
  else if (top - margin < y) y = top - margin;
  else if (bottom + margin > y + viewportHeight) y = bottom + margin - viewportHeight;
  x = Math.max(0, Math.min(maxX, x));
  y = Math.max(0, Math.min(maxY, y));
  return x === current.x && y === current.y ? null : { x, y };
}

interface NativeOverviewProps {
  /** Visible projection, not the complete catalogue. */
  model: OverviewModel;
  theme: OverviewTheme;
  presentation: OverviewPresentation;
  onAction(action: PresentationAction): void;
  /** User navigation belongs to screen history; automatic reconciliation does not. */
  onNavigate?(scope: OverviewScope): void;
  visible?: boolean;
  /** Replaces the ordinary empty text when a project selection is empty. */
  emptyMessage?: string;
  onShowAll?(): void;
}

/** The screen owns navigation; native owns only its viewport and app visibility. */
export function NativeOverview({ model, theme, presentation, onAction, onNavigate, visible = true, emptyMessage, onShowAll }: NativeOverviewProps) {
  const [width, setWidth] = useState(360);
  const [height, setHeight] = useState(0);
  const [active, setActive] = useState(AppState.currentState == null || AppState.currentState === "active");
  const [reduced, setReduced] = useState(true);
  const scroller = useRef<ScrollView | null>(null), horizontal = useRef<ScrollView | null>(null);
  const scrollOffset = useRef({ x: 0, y: 0 });
  const revealedSelection = useRef<string | null>(null);
  const pendingGroupFocus = useRef<string | null>(null);
  const protectedIds = useMemo(() => new Set(presentation.selectedId ? [presentation.selectedId] : []), [presentation.selectedId]);
  const hostSignature = useMemo(() => model.hosts.map(host => `${host.id}\u0000${host.label}\u0000${host.connection}\u0000${host.freshness}\u0000${Object.values(host.readiness).join()}\u0000${host.error ?? ""}`).join("\u0001"), [model.hosts]);
  // Event-only publications replace the composed model object and host array but
  // keep graph arrays and host labels. Do not rebuild native geometry for them.
  const layoutInputs = useMemo(() => nativeLayoutInputs(model, presentation.scope, width, presentation.groups, protectedIds), [
    model.projects, model.workspaces, model.nodes, model.edges, hostSignature,
    presentation.scope?.kind, presentation.scope?.id, presentation.groups, protectedIds, width,
  ]);
  const layout = useMemo(() => nativeGraphLayout(layoutInputs.model, layoutInputs.scope, layoutInputs.width,
    { groups: layoutInputs.groups, protectedIds: layoutInputs.protectedIds }), [layoutInputs]);
  const ownership = useMemo(() => buildOwnershipIndex(model), [model.projects, model.workspaces, model.nodes, model.edges]);
  const agents = useMemo(() => new Map(model.nodes.map(node => [node.id, node])), [model.nodes]);
  const delegated = useMemo(() => new Set(model.edges.filter(edge => edge.kind === "delegation").flatMap(edge => [edge.source, edge.target])), [model.edges]);
  const highlighted = useMemo(() => {
    const result = new Set<string>();
    const parents = new Map(layout.nodes.map(node => [node.id, node.parentId]));
    let id = presentation.selectedId ?? presentation.scope?.id;
    while (id && !result.has(id)) { result.add(id); id = parents.get(id) ?? ownership.parentByNode.get(id); }
    return result;
  }, [presentation.selectedId, presentation.scope, ownership, layout]);
  const liveHosts = useMemo(() => new Set(model.hosts.filter(host => host.connection === "connected"
    && (!host.freshness || host.freshness === "current")).map(host => host.id)), [model.hosts]);
  const animate = visible && active && presentation.motion && !reduced;
  const scopeHostId = presentation.scope?.kind === "project" ? model.projects.find(project => project.id === presentation.scope!.id)?.hostId
    : presentation.scope?.kind === "workspace" ? model.workspaces.find(workspace => workspace.id === presentation.scope!.id)?.hostId
      : presentation.scope ? hostForDisplayId(presentation.scope.id) : undefined;
  const hostReady = (host: OverviewModel["hosts"][number]) => Object.values(host.readiness).every(Boolean)
    && (!host.freshness || host.freshness === "current");
  const scopeGroup = presentation.scope?.kind === "logical-project"
    ? logicalProjects(model).find(group => group.id === presentation.scope?.id) : undefined;
  const scopeHosts = scopeGroup ? model.hosts.filter(host => scopeGroup.members.some(member => member.hostId === host.id))
    : scopeHostId ? model.hosts.filter(host => host.id === scopeHostId) : model.hosts;
  const loading = scopeGroup ? scopeGroup.members.some(member => !isHostAuthoritative(model, member.hostId)) : !scopeHosts.some(hostReady);
  const offline = scopeHosts.length > 0 && scopeHosts.every(host => host.connection === "disconnected");

  useEffect(() => {
    let alive = true, reducedChanged = false;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (alive && !reducedChanged) setReduced(value); }).catch(() => {});
    const accessibility = AccessibilityInfo.addEventListener("reduceMotionChanged", value => { reducedChanged = true; setReduced(value); });
    const visibility = AppState.addEventListener("change", state => setActive(state === "active"));
    setActive(AppState.currentState == null || AppState.currentState === "active");
    return () => { alive = false; accessibility.remove(); visibility.remove(); };
  }, []);
  useEffect(() => {
    const scope = presentation.scope;
    if (!scope) return;
    // Only an authoritative owning host may remove a saved mobile scope.
    if (scope.kind === "logical-project") {
      if (scope.id !== layout.focus?.id && logicalScopeRemoved(model, scope.id, scope.memberHostIds)) onAction({ type: "focus", scope: layout.focus });
      return;
    }
    const hostId = scope.kind === "project" ? model.projects.find(project => project.id === scope.id)?.hostId
      : scope.kind === "workspace" ? model.workspaces.find(workspace => workspace.id === scope.id)?.hostId
        : hostForDisplayId(scope.id);
    if (!hostId || !isHostAuthoritative(model, hostId)) return;
    if (scope.id !== layout.focus?.id || scope.kind !== layout.focus?.kind) onAction({ type: "focus", scope: layout.focus });
  }, [model, presentation.scope, layout.focus, onAction]);
  useEffect(() => {
    // A visible selection owns horizontal reveal; generic initial framing must
    // not reset its offset when selection protection changes layout.width.
    if (presentation.selectedId) return;
    const x = nativeInitialScrollX(layout, width, agents);
    scrollOffset.current.x = x;
    horizontal.current?.scrollTo({ x, animated: false });
  }, [presentation.scope?.id, layout.width, width, presentation.selectedId]);
  useEffect(() => {
    scrollOffset.current.y = 0;
    scroller.current?.scrollTo({ y: 0, animated: false });
  }, [presentation.scope?.id]);
  useEffect(() => {
    // Reveal a new selection once. Layout/metadata publications after that must
    // not recentre the graph over a manual pan.
    const selectedId = presentation.selectedId;
    if (!selectedId) { revealedSelection.current = null; return; }
    if (selectedId === revealedSelection.current) return;
    if (width <= 0 || height <= 0) return;
    const node = layout.nodes.find(item => item.id === selectedId);
    if (!node) return;
    const target = nativeSelectionScroll(layout, node, width, height, scrollOffset.current);
    revealedSelection.current = selectedId;
    if (!target) return;
    if (target.x !== scrollOffset.current.x) {
      scrollOffset.current.x = target.x;
      horizontal.current?.scrollTo({ x: target.x, animated: false });
    }
    if (target.y !== scrollOffset.current.y) {
      scrollOffset.current.y = target.y;
      scroller.current?.scrollTo({ y: target.y, animated: false });
    }
  }, [presentation.selectedId, layout, width, height]);
  useEffect(() => {
    const focusId = pendingGroupFocus.current;
    if (!focusId || width <= 0 || height <= 0) return;
    const node = layout.nodes.find(item => item.id === focusId);
    if (!node) return;
    pendingGroupFocus.current = null;
    const target = nativeSelectionScroll(layout, node, width, height, scrollOffset.current);
    if (!target) return;
    if (target.x !== scrollOffset.current.x) {
      scrollOffset.current.x = target.x;
      horizontal.current?.scrollTo({ x: target.x, animated: false });
    }
    if (target.y !== scrollOffset.current.y) {
      scrollOffset.current.y = target.y;
      scroller.current?.scrollTo({ y: target.y, animated: false });
    }
  }, [layout, width, height]);

  const activate = (node: NativeGraphNode) => {
    const focus = (scope: OverviewScope) => onNavigate ? onNavigate(scope) : onAction({ type: "focus", scope });
    if (node.kind === "logical-project") focus(logicalProjectScope(logicalProjects(model).find(group => group.id === node.id)!));
    else if (node.kind === "project") focus({ kind: "project", id: node.id });
    else if (node.kind === "unassigned") focus({ kind: "unassigned", id: node.id });
    else if (node.kind === "workspace") focus({ kind: "workspace", id: node.id });
    else if (node.kind === "completed-group") {
      const scope = containingScope(node, model);
      if (scope.kind !== presentation.scope?.kind || scope.id !== presentation.scope?.id) focus(scope);
      pendingGroupFocus.current = node.parentId ?? null;
      onAction({ type: "expand-group", id: node.id });
    }
    else onAction({ type: "select", id: node.id });
  };
  const selection = selectionColour(theme);
  return <View testID="overview-native-graph" onLayout={event => {
    const nextWidth = Math.floor(event.nativeEvent.layout.width);
    if (nextWidth > 0 && nextWidth !== width) setWidth(nextWidth);
    const nextHeight = Math.floor(event.nativeEvent.layout.height);
    if (nextHeight > 0 && nextHeight !== height) setHeight(nextHeight);
  }} style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: theme.background }}>
    <ScrollView ref={scroller} testID="overview-native-scroll" style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }} nestedScrollEnabled
      scrollEventThrottle={16} onScroll={event => { scrollOffset.current.y = event.nativeEvent.contentOffset.y; }}>
      <ScrollView ref={horizontal} horizontal scrollEnabled={layout.width > width + 1} showsHorizontalScrollIndicator={layout.width > width + 1} nestedScrollEnabled contentContainerStyle={{ minWidth: width }}
        scrollEventThrottle={16} onScroll={event => { scrollOffset.current.x = event.nativeEvent.contentOffset.x; }}>
        <View testID="overview-native-canvas" style={{ width: layout.width, height: layout.height, position: "relative" }}>
          {layout.edges.flatMap(edge => edge.points.slice(1).map((point, index) => {
            const previous = edge.points[index]!;
            const emphasized = highlighted.has(edge.source) && highlighted.has(edge.target);
            return <View key={`${edge.id}:${index}`} accessible={false} pointerEvents="none" style={{ position: "absolute", left: Math.min(previous.x, point.x) - 1, top: Math.min(previous.y, point.y) - 1, width: Math.max(2, Math.abs(point.x - previous.x) + 2), height: Math.max(2, Math.abs(point.y - previous.y) + 2), borderRadius: 1, backgroundColor: emphasized ? selection : theme.border, opacity: presentation.selectedId && !emphasized ? 0.55 : 1 }} />;
          }))}
          {layout.nodes.map(node => <NativeNode key={node.id} node={node} summary={nativeSummary(node, agents)} agent={agents.get(node.id)} theme={theme}
            animated={animate && (node.kind === "logical-project" ? node.activityIds.some(id => liveHosts.has(agents.get(id)?.hostId ?? "")) : liveHosts.has(node.hostId))} delegated={delegated.has(node.id)} selected={presentation.selectedId === node.id} highlighted={highlighted.has(node.id)}
            onPress={() => activate(node)} onCollapse={id => onAction({ type: "collapse-group", id })} />)}
          {!layout.nodes.length ? <View style={{ position: "absolute", top: 60, left: 24, right: 24, alignItems: "center", gap: 4 }}>
            <Text style={{ color: theme.muted, textAlign: "center" }}>{emptyMessage ?? (offline ? "No connected hosts" : loading ? "Loading host activity…" : "No projects to show.")}</Text>
            {emptyMessage && onShowAll ? <Pressable testID="overview-native-show-all" accessibilityRole="button" onPress={onShowAll}
              style={{ minHeight: 44, minWidth: 44, justifyContent: "center", paddingHorizontal: 10 }}>
              <Text style={{ color: selection, fontSize: 13, fontWeight: "600" }}>Show all</Text>
            </Pressable> : null}
          </View> : null}
          {layout.focus && layout.nodes.length === 1 ? <Text style={{ position: "absolute", top: 200, left: 24, right: 24, color: theme.muted, textAlign: "center" }}>{offline ? "Host offline · last known project" : loading ? "Loading workspaces…" : "No workspaces in this project"}</Text> : null}
          {layout.focus?.kind === "workspace" && layout.nodes.length === 2 ? <Text style={{ position: "absolute", top: 302, left: 24, right: 24, color: theme.muted, textAlign: "center" }}>{offline ? "Host offline · last known workspace" : loading ? "Loading agents…" : "No agents in this workspace"}</Text> : null}
        </View>
      </ScrollView>
    </ScrollView>
  </View>;
}
