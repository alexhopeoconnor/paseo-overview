import { visibleScope, logicalProjects, logicalScopeRemoved, logicalProjectScope } from "../logical-projects";
import * as THREE from "three";
import type { OverviewEvent, OverviewModel } from "../../shared/model";
import { hostForDisplayId, isHostAuthoritative, isHostLive } from "../../shared/hosts";
import type { OverviewAnchor, OverviewFocus, OverviewMountOptions, OverviewRenderer } from "../../shared/renderer";
import { ActivityTracker, aggregateOwnedActivity, heartbeatBpm, normaliseActivity, PulseLimiter } from "../activity";
import { BubbleStore, type ActivityBubble } from "../bubbles";
import { sameGraph, sameGraphRecord } from "../project-filter";
import { buildOwnershipIndex } from "../normalize";
import { StableLayout, type PositionedNode, type ProjectLayout, type SceneLayout } from "../layout";
import { pointAlongRoute, routeDelegation, type RoutedEdge, type RouteNode } from "../routing";
import { unionRects, type Rect, type Point } from "../geometry";
import { routineCompletion, statusColour } from "../status";
import { GraphOverlay, createCollapseTextMeasure, type NodePresentation } from "./overlay";
import { selectionColour } from "../appearance";
import { unassignedScopeId, type GroupPreferences } from "../../shared/presentation";
import { canRetainSelection, containingScope } from "../presentation";
import { eventRevealsGroup } from "../collapse";
import { createGraphLine, FibreLight } from "./lines";
import { advancePulseJourney, createPulseJourney, type PulseJourney } from "./pulses";
import { Communications, type CommunicationInput } from "./communications";
import type { Line2 } from "three/addons/lines/Line2.js";
import { depthTransform, transformRouteNode, type DepthRange } from "./depth";
import { advanceElevation, elevationTarget, scaleForElevation, type ElevationInput } from "./elevation";
import { fixedDelegations, planDepthDelegations, updateMovingDelegation, type CachedDelegation } from "./delegation";
import { ProceduralAmbientGrid } from "./ambient";
import { viewDepthForScale, type ProjectSpatialPresentation } from "./spatial";
import { DEFAULT_APPEARANCE } from "../../shared/settings";
import { appearancePolicy } from "../appearance-policy";
import { commitProjectTransform, type ProjectTransform } from "./presentation-transform";

interface VisualNode { halo: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; phase: number; colour?: string }
interface Cluster {
  layout: ProjectLayout; group: THREE.Group;
  nodes: Map<string, VisualNode>; lines: Map<string, Line2>;
  signature: string; opacity: number; routedAt: number;
  depth: number; depthHeld: boolean; depthRange: DepthRange;
  elevation: number; fullViewElevation: number; relation: ElevationInput["relation"];
  simulation: ProjectTransform; displayed: ProjectTransform;
  screenRoutes: Point[][];
}
interface Pulse {
  nodeId: string; projectId: string; journey: PulseJourney; light: FibreLight;
}
interface Delegation extends CachedDelegation { line: Line2; arrow: Line2; transforms: Float64Array }
interface ProjectAnchor { x: number; y: number; scale: number }
const phaseFor = (id: string) => { let value = 0; for (const char of id) value = (value * 31 + char.charCodeAt(0)) | 0; return (value >>> 0) / 0xffffffff; };
const beat = (phase: number) => Math.min(1, Math.exp(-Math.pow((phase - 0.12) / 0.055, 2)) + 0.48 * Math.exp(-Math.pow((phase - 0.29) / 0.075, 2)));
const sameFocus = (a: OverviewFocus, b: OverviewFocus) => a?.kind === b?.kind && a?.id === b?.id;

/** Directory models are immutable but may recreate equivalent flat records on each text delta. */
function sameRect(left: Rect | undefined, right: Rect | undefined): boolean {
  return left === right || !!left && !!right && left.x === right.x && left.y === right.y &&
    left.width === right.width && left.height === right.height;
}

interface HostMembership { projects: Set<string>; workspaces: Set<string>; nodes: Set<string> }

/** Managed membership only: native roster unloading is never a confirmed removal. */
function membershipOf(model: OverviewModel, hostId: string): HostMembership {
  return {
    projects: new Set(model.projects.filter(item => item.hostId === hostId).map(item => item.id)),
    workspaces: new Set(model.workspaces.filter(item => item.hostId === hostId).map(item => item.id)),
    nodes: new Set(model.nodes.filter(item => item.hostId === hostId && item.kind === "agent").map(item => item.id)),
  };
}

/** Layout materializes new node records even when only names/status/icons change. */
function sameProjectGeometry(left: ProjectLayout, right: ProjectLayout): boolean {
  return left.edges === right.edges && left.scale === right.scale &&
    left.position.x === right.position.x && left.position.y === right.position.y &&
    sameRect(left.bounds, right.bounds) && left.nodes.length === right.nodes.length &&
    left.nodes.every((node, index) => {
      const next = right.nodes[index]!;
      return node.id === next.id && node.workspaceId === next.workspaceId &&
        node.position.x === next.position.x && node.position.y === next.position.y &&
        sameRect(node.body, next.body) && sameRect(node.bounds, next.bounds) &&
        sameRect(node.labelBounds, next.labelBounds) && sameRect(node.controlBounds, next.controlBounds);
    });
}

/** Reuse the line buffers while attachments move; the expensive spine stays cached. */
function updateLinePoints(line: Line2, points: readonly Point[]): void {
  const starts = line.geometry.getAttribute("instanceStart"), ends = line.geometry.getAttribute("instanceEnd");
  const distanceStarts = line.geometry.getAttribute("instanceDistanceStart"), distanceEnds = line.geometry.getAttribute("instanceDistanceEnd");
  let length = 0;
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index]!, b = points[index + 1]!;
    starts.setXYZ(index, a.x, a.y, 12); ends.setXYZ(index, b.x, b.y, 12);
    distanceStarts?.setX(index, length); length += Math.hypot(b.x - a.x, b.y - a.y); distanceEnds?.setX(index, length);
  }
  starts.needsUpdate = ends.needsUpdate = true;
  if (distanceStarts) distanceStarts.needsUpdate = true;
  if (distanceEnds) distanceEnds.needsUpdate = true;
}

/** One renderer: perspective background followed by the measured orthographic graph. */
export function createOverviewRenderer(parentValue: unknown, options: OverviewMountOptions): OverviewRenderer {
  const parent = parentValue as HTMLElement;
  if (!parent || typeof parent.appendChild !== "function" || typeof parent.getBoundingClientRect !== "function") throw new Error("The browser graph could not attach to its screen.");
  let catalog = options.input.catalog, view = options.input.view, drawnScene = options.input.scene;
  let model = drawnScene ?? view.model, theme = options.theme;
  let fitRequested = options.input.refit;
  let panX = 0, panY = 0;
  let panBounds = { maxX: 0, maxY: 0 };
  let drag: { pointerId: number; startX: number; startY: number; panX: number; panY: number; moved: boolean } | null = null;
  let appearance = options.appearance ?? DEFAULT_APPEARANCE;
  let policy = appearancePolicy(appearance);
  let ownership = buildOwnershipIndex(model);
  let ownershipModel = model;
  let focused: OverviewFocus = options.presentation?.scope ?? null;
  let selected: string | null = options.presentation?.selectedId ?? null, hovered: string | null = null;
  let groupPreferences: GroupPreferences = options.presentation?.groups ?? new Map();
  let lastAnchor: OverviewAnchor | null = null;
  let width = 1, height = 1, pixelRatio = 0, visible = true, disposed = false, failed = false;
  let requestedMotion = options.motion !== false, frame = 0, lastTime = 0;
  let wakeTimer: ReturnType<typeof setTimeout> | undefined;
  let delegationDirty = true, delegationPlanDirty = true, structuralTransition = true;
  let graphDirty = true, eventsDirty = false, graphAnimating = false, nextBubbleExpiry = Infinity, nextActivityUpdate = Infinity;
  let pendingRemoval: { scopes: boolean; nodes: boolean } | null = null;
  let summaries = new Map<string, import("../activity").OwnedActivity>();
  let agentById = new Map(model.nodes.map(node => [node.id, node]));
  let owningHosts = new Map([...catalog.projects, ...catalog.workspaces, ...catalog.nodes].map(node => [node.id, node.hostId]));
  const nodeScores = new Map<string, number>();
  const opacityByNode = new Map<string, number>();
  const presentationByNode = new Map<string, NodePresentation>();
  const bubbleNodes = new Set<string>();
  const ancestry = new Set<string>();
  const inspectedProjects = new Set<string | undefined>();
  const lineColours = new WeakMap<Line2, string>();
  let depthRoutes = new Map<string, CachedDelegation>();
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  const motion = () => requestedMotion && !media.matches;
  const canRender = () => !disposed && !failed && visible && document.visibilityState !== "hidden";
  const layoutEngine = new StableLayout(createCollapseTextMeasure());
  layoutEngine.setDepthReservation(0.1 * policy.depthStrength);
  let layout: SceneLayout = { projects: [], nodes: new Map(), ownershipEdges: [], delegationEdges: [], memberToDisplay: new Map(), groups: [], width, height };
  const activity = new ActivityTracker(), limiter = new PulseLimiter(), bubbles = new BubbleStore();
  const clusters = new Map<string, Cluster>(), delegations = new Map<string, Delegation>();
  const focusAnchors = new Map<string, ProjectAnchor>();
  const geometryDirty = new Set<string>();
  const contentDirty = new Set<string>();
  let screenRoutesDirty = true;
  const pulses: Pulse[] = [], pool: FibreLight[] = [];
  const arrivals = new Map<string, number>(), held = new Map<string, readonly string[]>();
  const authoritativeMembership = new Map<string, HostMembership>();
  for (const host of catalog.hosts) if (isHostAuthoritative(catalog, host.id)) authoritativeMembership.set(host.id, membershipOf(catalog, host.id));
  const liveCommunications = new Map<string, CommunicationInput>();
  const seenCommunicationIds = new Map<string, number>();
  const discardedCommunications = new Set<string>();
  let membershipGraph: Pick<OverviewModel, "projects" | "workspaces" | "nodes"> | undefined, membershipAuthority = "";
  let communicationObstacles: Rect[] = [];
  const communicationObstacleNodes = new Map<string, Array<{ id: string; rect: Rect }>>();
  let communicationViewport: Rect = { x: 8, y: 8, width: 1, height: 1 };
  const scene = new THREE.Scene();
  scene.name = "overview-foreground";
  const communications = new Communications(scene, theme);
  const camera = new THREE.OrthographicCamera(0, 1, 0, 1, 0.1, 3000);
  camera.position.set(0, 0, 1000);
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  renderer.info.autoReset = false;
  renderer.domElement.style.cssText = "position:absolute;inset:0;display:block;width:100%;height:100%;outline:none;";
  renderer.domElement.style.touchAction = drawnScene ? "pinch-zoom" : "auto";
  renderer.domElement.setAttribute("role", "img");
  renderer.domElement.setAttribute("aria-label", "Live project activity. Select a project or workspace to explore.");
  const previousPosition = parent.style.position, previousOverflow = parent.style.overflow;
  if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
  parent.style.overflow = "hidden"; parent.appendChild(renderer.domElement);
  const plane = new THREE.PlaneGeometry(1, 1);
  const glowCanvas = document.createElement("canvas"); glowCanvas.width = 64; glowCanvas.height = 64;
  const glowContext = glowCanvas.getContext("2d")!;
  const gradient = glowContext.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "#ffffffff"); gradient.addColorStop(0.4, "#ffffff88"); gradient.addColorStop(1, "#ffffff00");
  glowContext.fillStyle = gradient; glowContext.fillRect(0, 0, 64, 64);
  const glowTexture = new THREE.CanvasTexture(glowCanvas);
  const ambient = new ProceduralAmbientGrid(scene, renderer, theme);
  ambient.setAppearance(appearance);
  const renderScene = (): void => renderer.render(scene, camera);
  const renderComposite = (): void => {
    renderer.info.reset();
    renderer.clear();
    ambient.renderWithBackgroundFallback(renderScene);
  };
  const material = (colour: string, glow = false) => new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, ...(glow ? { map: glowTexture } : {}) });
  const requestFrame = (dirty = true) => {
    graphDirty ||= dirty;
    if (wakeTimer !== undefined) { clearTimeout(wakeTimer); wakeTimer = undefined; }
    if (canRender() && !frame) frame = requestAnimationFrame(renderFrame);
  };

  function scheduleFrame(now: number): void {
    if (!canRender()) return;
    if (graphAnimating && motion()) { requestFrame(false); return; }
    const delay = Math.min(
      motion() && communications.isAnimating() ? 1000 / 60 : Infinity,
      motion() && anyHostLive() && ambient.isAnimating() ? 1000 / 15 : Infinity,
      Math.min(nextBubbleExpiry, nextActivityUpdate) - now + 1);
    if (Number.isFinite(delay)) wakeTimer = setTimeout(() => { wakeTimer = undefined; requestFrame(false); }, Math.max(16, delay));
  }

  const anyHostLive = () => model.hosts.some(host => host.connection === "connected");
  const ownerHost = (id: string) => owningHosts.get(id) ?? hostForDisplayId(id) ?? "";
  let logicalGroups = logicalProjects(model);
  const groupHosts = (id: string) => logicalGroups.find(group => group.id === id)?.members.map(member => member.hostId);
  const authoritative = (id: string) => groupHosts(id)?.every(host => isHostAuthoritative(catalog, host)) ?? isHostAuthoritative(catalog, ownerHost(id));
  const projectLive = (id: string) => groupHosts(id)?.some(host => isHostLive(model, host)) ?? isHostLive(model, ownerHost(id));
  const MAX_SEEN_COMMUNICATIONS = 512;
  const SEEN_COMMUNICATION_MS = 5 * 60_000;
  function markCommunicationSeen(id: string, now: number, discard = false): void {
    if (!seenCommunicationIds.has(id)) seenCommunicationIds.set(id, now);
    if (discard && !discardedCommunications.has(id)) {
      discardedCommunications.add(id);
      if (discardedCommunications.size > MAX_SEEN_COMMUNICATIONS) discardedCommunications.delete(discardedCommunications.values().next().value!);
    }
    for (const [seenId, at] of seenCommunicationIds) {
      if (now - at > SEEN_COMMUNICATION_MS || seenCommunicationIds.size > MAX_SEEN_COMMUNICATIONS) seenCommunicationIds.delete(seenId);
      else break;
    }
  }
  function consumeCommunicationEvents(events: readonly OverviewEvent[], now: number): void {
    for (const event of events) if (event.communication) markCommunicationSeen(event.communication.id, now, true);
  }
  /** Communications are informative overlays, not collapsed-group aggregates. */
  function communicationPoint(id: string): Point | null {
    if ((layout.memberToDisplay.get(id) ?? id) !== id) return null;
    const node = layout.nodes.get(id), cluster = node ? clusters.get(node.projectId) : undefined;
    if (!node || !cluster) return null;
    return {
      x: cluster.group.position.x + node.position.x * cluster.group.scale.x,
      y: cluster.group.position.y + node.position.y * cluster.group.scale.y,
    };
  }
  function displayedNodeRect(node: PositionedNode, target: Rect): Rect {
    const cluster = clusters.get(node.projectId)!, scale = cluster.group.scale.x, bounds = node.bounds;
    target.x = cluster.group.position.x + bounds.x * scale;
    target.y = cluster.group.position.y + bounds.y * scale;
    target.width = bounds.width * scale;
    target.height = bounds.height * scale;
    return target;
  }
  function rebuildCommunicationObstacles(): void {
    communicationObstacles = [];
    communicationObstacleNodes.clear();
    for (const node of layout.nodes.values()) {
      if (!clusters.has(node.projectId)) continue;
      const rect = displayedNodeRect(node, { x: 0, y: 0, width: 0, height: 0 });
      communicationObstacles.push(rect);
      const entries = communicationObstacleNodes.get(node.projectId) ?? [];
      entries.push({ id: node.id, rect });
      communicationObstacleNodes.set(node.projectId, entries);
    }
    communicationViewport = { x: 8, y: 8, width: Math.max(1, width - 16), height: Math.max(1, height - 16) };
  }
  function updateMovedCommunicationObstacles(movedProjects: ReadonlySet<string>): void {
    for (const id of movedProjects) for (const entry of communicationObstacleNodes.get(id) ?? []) {
      const node = layout.nodes.get(entry.id);
      if (node) displayedNodeRect(node, entry.rect);
    }
  }
  function communicationEmphasis(): ReadonlySet<string> {
    const ids = new Set(ancestry);
    if (selected) ids.add(selected);
    if (hovered) ids.add(hovered);
    if (focused) ids.add(focused.id);
    return ids;
  }
  function clearCommunicationHosts(hostIds: ReadonlySet<string>): void {
    communications.clearHosts(hostIds);
    for (const [id, record] of liveCommunications) {
      if (hostIds.has(record.senderHostId) || hostIds.has(record.recipientHostId)) liveCommunications.delete(id);
    }
  }
  function compareAuthoritativeMembership(next: OverviewModel): { scopes: boolean; nodes: boolean } {
    const authority = next.hosts.map(host => `${host.id}:${host.connection}:${host.readiness.projects ? 1 : 0}${host.readiness.workspaces ? 1 : 0}${host.readiness.agents ? 1 : 0}:${host.freshness ?? ""}`).join("|");
    if (membershipGraph && next.projects === membershipGraph.projects && next.workspaces === membershipGraph.workspaces &&
      next.nodes === membershipGraph.nodes && authority === membershipAuthority) return { scopes: false, nodes: false };
    membershipGraph = { projects: next.projects, workspaces: next.workspaces, nodes: next.nodes };
    membershipAuthority = authority;
    const hostIds = new Set(next.hosts.map(host => host.id));
    for (const id of [...authoritativeMembership.keys()]) if (!hostIds.has(id)) authoritativeMembership.delete(id);
    let scopes = false, nodes = false;
    for (const host of next.hosts) {
      if (!isHostAuthoritative(next, host.id)) continue;
      const current = membershipOf(next, host.id), previous = authoritativeMembership.get(host.id);
      authoritativeMembership.set(host.id, current);
      if (!previous) continue; // Seed the first authoritative snapshot.
      for (const id of previous.projects) if (!current.projects.has(id)) scopes = true;
      for (const id of previous.workspaces) if (!current.workspaces.has(id)) scopes = true;
      for (const id of previous.nodes) if (!current.nodes.has(id)) nodes = true;
    }
    return { scopes, nodes };
  }
  function discardUnavailableCommunications(now: number): void {
    let changed = false;
    for (const [id, record] of liveCommunications) {
      if (!communicationPoint(record.senderId) || !communicationPoint(record.recipientId)) {
        markCommunicationSeen(id, now, true); liveCommunications.delete(id); changed = true;
      }
    }
    if (changed && communications.isAnimating()) syncCommunications(now);
  }
  function syncCommunications(now: number, fresh?: readonly CommunicationInput[]): boolean {
    for (const [id, record] of liveCommunications) {
      if (record.expiresAt <= now || now - record.observedAt > 8_000) liveCommunications.delete(id);
    }
    while (liveCommunications.size > 32) liveCommunications.delete(liveCommunications.keys().next().value!);
    if (!fresh?.length && !communications.isAnimating()) return false;
    const endpoints = new Map<string, Point>();
    for (const record of liveCommunications.values()) {
      for (const id of [record.senderId, record.recipientId]) {
        if (endpoints.has(id)) continue;
        const point = communicationPoint(id);
        if (point) endpoints.set(id, point);
      }
    }
    const changed = communications.update(fresh ?? [], endpoints, discardedCommunications,
      communicationEmphasis(), communicationObstacles, communicationViewport, now);
    // Collapsed, filtered or disappeared endpoints are consumed, never redirected
    // to a group capsule; a later reveal cannot replay their identities.
    for (const [id, record] of liveCommunications) {
      if (!endpoints.has(record.senderId) || !endpoints.has(record.recipientId)) {
        markCommunicationSeen(id, now, true);
        liveCommunications.delete(id);
      }
    }
    return changed;
  }
  function setLineColour(line: Line2, colour: string): void {
    if (lineColours.get(line) === colour) return;
    line.material.color.set(colour); lineColours.set(line, colour);
  }
  function reportAnchor(anchor: OverviewAnchor | null): void {
    if (anchor && lastAnchor && Math.abs(anchor.x - lastAnchor.x) < 0.1 && Math.abs(anchor.y - lastAnchor.y) < 0.1 && anchor.width === lastAnchor.width && anchor.height === lastAnchor.height) return;
    if (!anchor && !lastAnchor) return;
    lastAnchor = anchor ? { ...anchor } : null;
    options.onSelectionAnchor?.(lastAnchor);
  }
  function selectionAllowed(id: string): boolean {
    return canRetainSelection(catalog, id) &&
      (view.visibleNodeIds.has(id) || !catalog.nodes.some(node => node.id === id));
  }
  const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
  function scopedClusterScale(bounds: Rect): number {
    const fit = Math.min((width - 80) / bounds.width, (height - 90) / bounds.height, 1.65);
    return Math.max(1, fit);
  }
  function updatePanBounds(bounds: Rect, scale: number): void {
    panBounds = {
      maxX: Math.max(0, (bounds.width * scale - Math.max(1, width - 80)) / 2),
      maxY: Math.max(0, (bounds.height * scale - Math.max(1, height - 90)) / 2),
    };
    panX = clamp(panX, panBounds.maxX);
    panY = clamp(panY, panBounds.maxY);
    renderer.domElement.style.cursor = drawnScene && (panBounds.maxX > 0 || panBounds.maxY > 0)
      ? (drag?.moved ? "grabbing" : "grab") : "";
  }
  function revealNode(id: string): void {
    if (!drawnScene) return;
    const positioned = layout.nodes.get(id);
    const cluster = positioned ? clusters.get(positioned.projectId) : undefined;
    if (!positioned || !cluster) return;
    const bounds = cluster.layout.bounds;
    const scale = scopedClusterScale(bounds);
    updatePanBounds(bounds, scale);
    if (panBounds.maxX <= 0 && panBounds.maxY <= 0) return;
    const originX = width / 2 - (bounds.x + bounds.width / 2) * scale;
    const originY = height / 2 - (bounds.y + bounds.height / 2) * scale;
    const left = originX + panX + positioned.bounds.x * scale;
    const right = left + positioned.bounds.width * scale;
    const top = originY + panY + positioned.bounds.y * scale;
    const bottom = top + positioned.bounds.height * scale;
    const margin = 24;
    let nextX = panX, nextY = panY;
    if (left < margin) nextX += margin - left;
    else if (right > width - margin) nextX -= right - (width - margin);
    if (top < margin) nextY += margin - top;
    else if (bottom > height - margin) nextY -= bottom - (height - margin);
    nextX = clamp(nextX, panBounds.maxX);
    nextY = clamp(nextY, panBounds.maxY);
    if (nextX !== panX || nextY !== panY) {
      panX = nextX; panY = nextY;
      requestFrame();
    }
  }
  function setSelection(id: string | null): void {
    const next = id && selectionAllowed(id) ? id : null;
    const reveal = !!next && (layout.memberToDisplay.get(next) ?? next) !== next;
    if (next === selected && !reveal) return;
    if (selected && !held.has(selected)) bubbles.hold(selected, false);
    selected = next;
    if (selected) bubbles.hold(selected, true);
    if (!selected) reportAnchor(null);
    if (reveal) {
      // Selecting a real member hidden inside a group protects exactly that node
      // and its visible ancestors; it does not expand the whole branch.
      try { rebuildLayout(); }
      catch (error) { failed = true; options.onError?.(error instanceof Error ? error.message : "The graph layout is unavailable."); }
    }
    if (selected) revealNode(selected);
    options.onSelect(selected); requestFrame();
  }
  function applyFocus(target: OverviewFocus, preserveSelection = false, notify = true): void {
    let next = visibleScope(target, logicalGroups);
    if (!drawnScene && next && authoritative(next.id) && !layout.nodes.has(next.id)) next = null;
    if (sameFocus(next, focused)) {
      // Refresh membership provenance without moving the camera.
      focused = next;
      return;
    }
    if (!focused && next) rememberFocusAnchors();
    if (!next) focusAnchors.clear();
    panX = 0; panY = 0;
    for (const cluster of clusters.values()) cluster.simulation = { ...cluster.displayed };
    focused = next; delegationDirty = true; delegationPlanDirty = true; structuralTransition = true; clearPulses();
    if (!next && !preserveSelection) setSelection(null);
    try { rebuildLayout(); }
    catch (error) { failed = true; options.onError?.(error instanceof Error ? error.message : "The focused graph is unavailable."); }
    if (notify) options.onFocus(next); requestFrame();
  }
  function setFocus(target: OverviewFocus): void { applyFocus(target); }
  function changeGroup(id: string, expanded: boolean): void {
    const group = layout.groups.find(group => group.id === id);
    if (!expanded && group?.memberIds.includes(selected ?? "")) setSelection(null);
    hovered = null;
    groupPreferences = new Map([...groupPreferences, [id, expanded ? "expanded" : "collapsed"]]);
    options.onGroupChange?.(id, expanded);
    rebuildLayout();
    if (group) overlay.focusNode(group.parentId);
    requestFrame();
  }
  function activate(id: string): void {
    const node = layout.nodes.get(id);
    if (!node) return;
    if (node.kind === "completed-group") {
      const scope = containingScope(node, model);
      if (scope.kind !== focused?.kind || scope.id !== focused?.id) applyFocus(scope, true);
      changeGroup(id, true);
      return;
    }
    if (node.kind === "project" || node.kind === "workspace") {
      setSelection(null);
      setFocus(node.logicalGroup ? logicalProjectScope(logicalGroups.find(group => group.id === id)!)
        : { kind: node.kind === "project" && clusters.get(node.id)?.layout.background ? "unassigned" : node.kind, id });
    } else {
      // Selection does not change focus or available graph space.
      setSelection(id);
    }
  }
  const overlay = new GraphOverlay(parent, theme, {
    activate,
    collapse(id) { changeGroup(id, false); },
    hover(id) { hovered = id; requestFrame(); },
    hold(id, hold) {
      const members = held.get(id) ?? layout.nodes.get(id)?.memberIds ?? [id];
      if (hold) held.set(id, members); else held.delete(id);
      for (const member of members) bubbles.hold(member, hold || member === selected);
      requestFrame();
    },
    reveal: revealNode,
  });

  function removeCluster(cluster: Cluster): void {
    for (const node of cluster.nodes.values()) node.halo.material.dispose();
    for (const line of cluster.lines.values()) { line.geometry.dispose(); line.material.dispose(); }
    scene.remove(cluster.group);
  }
  function rememberFocusAnchors(resized = false): void {
    focusAnchors.clear();
    for (const [id, cluster] of clusters) focusAnchors.set(id, resized ? depthTransform(cluster.layout, cluster.depth)
      : { x: cluster.group.position.x, y: cluster.group.position.y, scale: cluster.group.scale.x });
  }
  function delegationViewport(): Rect {
    return { x: 8, y: 8, width: width - 16, height: height - 16 };
  }
  function rebuildLayout(): void {
    const protectedIds = new Set<string>([...held.keys(), ...[selected, hovered].filter((id): id is string => !!id)]);
    const now = Date.now();
    for (const event of model.events) if (event.timestamp >= now - 6500 && eventRevealsGroup(event)) protectedIds.add(event.nodeId);
    const requestedFit = fitRequested;
    const next = layoutEngine.update(model, width, height, focused,
      { groups: groupPreferences, protectedIds, delegationViewport: delegationViewport(), framing: requestedFit ? "fit" : "preserve", agentLabels: !!drawnScene });
    fitRequested = false;
    const removal = pendingRemoval;
    pendingRemoval = null;
    // A confirmed removal that changes any surviving project's packed bounds
    // re-runs the existing fitter so the final packing matches a fresh fit.
    if (!requestedFit && removal) {
      const previousIds = new Set(layout.projects.map(project => project.id));
      const packingChanged = next.projects.length !== layout.projects.length ||
        next.projects.some(project => !previousIds.has(project.id)) ||
        next.projects.some(project => {
          const old = layout.projects.find(item => item.id === project.id);
          return old && !sameRect(old.bounds, project.bounds);
        });
      if (packingChanged) {
        const fitted = layoutEngine.update(model, width, height, focused,
          { groups: groupPreferences, protectedIds, delegationViewport: delegationViewport(), framing: "fit", agentLabels: !!drawnScene });
        return applyLayout(fitted);
      }
    }
    return applyLayout(next);
  }

  function applyLayout(next: SceneLayout): void {
    const routeChanged = next.delegationEdges !== layout.delegationEdges ||
      next.projects.length !== layout.projects.length || next.projects.some(project => {
        const old = layout.projects.find(item => item.id === project.id);
        return !old || old.edges !== project.edges || old.position.x !== project.position.x ||
          old.position.y !== project.position.y || old.scale !== project.scale;
      });
    const ids = new Set(next.projects.map(project => project.id));
    for (const [id, cluster] of clusters) if (!ids.has(id)) { removeCluster(cluster); clusters.delete(id); focusAnchors.delete(id); geometryDirty.delete(id); screenRoutesDirty = true; }
    for (const project of next.projects) {
      let cluster = clusters.get(project.id);
      if (!cluster) {
        const initialScale = drawnScene ? scopedClusterScale(project.bounds) : project.scale;
        const initialPosition = drawnScene
          ? { x: width / 2 - (project.bounds.x + project.bounds.width / 2) * initialScale, y: height / 2 - (project.bounds.y + project.bounds.height / 2) * initialScale }
          : project.position;
        const group = new THREE.Group(); group.position.set(initialPosition.x, initialPosition.y, 0); group.scale.setScalar(initialScale);
        scene.add(group);
        cluster = { layout: project, group, nodes: new Map(), lines: new Map(), signature: "", opacity: 1, routedAt: 0,
          depth: 1, depthHeld: false, depthRange: { min: 1, max: 1 },
          elevation: 0.25, fullViewElevation: 0.25, relation: "full-view",
          simulation: { ...initialPosition, scale: initialScale }, displayed: { ...initialPosition, scale: initialScale },
          screenRoutes: [] }; clusters.set(project.id, cluster);
        geometryDirty.add(project.id);
      }
      if (!sameProjectGeometry(cluster.layout, project)) geometryDirty.add(project.id);
      cluster.layout = project;
      if (focused && !focusAnchors.has(project.id)) focusAnchors.set(project.id, { ...project.position, scale: project.scale });
      const nodeIds = new Set(project.nodes.map(node => node.id));
      for (const [id, visual] of cluster.nodes) if (!nodeIds.has(id)) { cluster.group.remove(visual.halo); visual.halo.material.dispose(); cluster.nodes.delete(id); }
      for (const node of project.nodes) {
        let visual = cluster.nodes.get(node.id);
        if (!visual) { visual = { halo: new THREE.Mesh(plane, material(theme.accent, true)), phase: phaseFor(node.id) }; cluster.group.add(visual.halo); cluster.nodes.set(node.id, visual); }
        visual.halo.position.set(node.position.x, node.position.y, 1);
      }
      const signature = project.edges.map(edge => `${edge.id}:${edge.points.map(point => `${point.x},${point.y}`).join(";")}`).join("|");
      if (signature !== cluster.signature) {
        clearPulses();
        for (const line of cluster.lines.values()) { cluster.group.remove(line); line.geometry.dispose(); line.material.dispose(); }
        cluster.lines.clear();
        for (const edge of project.edges) {
          const line = createGraphLine(edge.points, theme.muted);
          cluster.group.add(line); cluster.lines.set(edge.id, line);
        }
        cluster.signature = signature;
        cluster.routedAt = performance.now();
      }
    }
    layout = next;
    rebuildCommunicationObstacles();
    if (ownershipModel.projects !== model.projects || ownershipModel.workspaces !== model.workspaces || ownershipModel.nodes !== model.nodes) {
      ownership = buildOwnershipIndex(model); ownershipModel = model;
    }
    delegationDirty ||= routeChanged;
    delegationPlanDirty ||= routeChanged; structuralTransition ||= routeChanged;
    if (!focused && !drawnScene && delegationPlanDirty) {
      const plan = policy.depthStrength === 0 ? undefined :
        planDepthDelegations(layout.projects, model.edges, layout.memberToDisplay, delegationViewport(), layout.delegationEdges);
      depthRoutes = plan?.routes ?? fixedDelegations(layout.delegationEdges);
      for (const [id, cluster] of clusters) {
        cluster.depthRange = plan?.ranges.get(id) ?? { min: 1, max: 1 };
        cluster.depth = Math.max(cluster.depthRange.min, Math.min(cluster.depthRange.max, cluster.depth));
      }
      delegationPlanDirty = false;
    }
    for (const id of bubbleNodes) if (!layout.nodes.has(id)) bubbleNodes.delete(id);
    overlay.sync(layout, model);
    for (const [id, members] of held) if (!layout.nodes.has(id)) {
      for (const member of members) bubbles.hold(member, member === selected);
      held.delete(id);
    }
    if (!drawnScene && focused && (focused.kind === "logical-project" ? logicalScopeRemoved(catalog, focused.id, focused.memberHostIds) : authoritative(focused.id)) && !layout.nodes.has(focused.id)) applyFocus(null, true, false);
    if (selected && !selectionAllowed(selected)) setSelection(null);
  }

  function transformNode(node: PositionedNode): RouteNode {
    const group = clusters.get(node.projectId)!.group, scale = group.scale.x;
    return transformRouteNode(node, { x: group.position.x, y: group.position.y, scale });
  }
  function arrowPoints(route: RoutedEdge): Point[] {
    const tip = pointAlongRoute(route, 1), before = pointAlongRoute(route, Math.max(0, 1 - 8 / Math.max(1, route.length)));
    const angle = Math.atan2(tip.y - before.y, tip.x - before.x);
    const back = { x: tip.x - Math.cos(angle) * 7, y: tip.y - Math.sin(angle) * 7 };
    return [
      { x: back.x - Math.sin(angle) * 3, y: back.y + Math.cos(angle) * 3 }, tip,
      { x: back.x + Math.sin(angle) * 3, y: back.y - Math.cos(angle) * 3 },
    ];
  }
  function rebuildDelegations(): void {
    for (const item of delegations.values()) {
      scene.remove(item.line, item.arrow);
      item.line.geometry.dispose(); item.line.material.dispose();
      item.arrow.geometry.dispose(); item.arrow.material.dispose();
    }
    delegations.clear();
    const nodes = new Map([...layout.nodes.values()].map(node => [node.id, transformNode(node)]));
    const dynamic = !!focused || !!drawnScene;
    const routes = dynamic ? new Map<string, CachedDelegation>() : depthRoutes;
    if (dynamic) for (const edge of model.edges) {
      if (edge.kind !== "delegation") continue;
      const source = nodes.get(layout.memberToDisplay.get(edge.source) ?? edge.source);
      const target = nodes.get(layout.memberToDisplay.get(edge.target) ?? edge.target);
      if (!source || !target || source.id === target.id) continue;
      const route = routeDelegation({ id: edge.id, source, target,
        obstacles: [...nodes.values()].filter(node => node.id !== source.id && node.id !== target.id).map(node => node.bounds),
        viewport: delegationViewport() });
      if (route.points.length) routes.set(edge.id, { route });
    }
    for (const [id, cached] of routes) {
      const { route } = cached, source = nodes.get(route.source), target = nodes.get(route.target);
      if (!source || !target) continue;
      updateMovingDelegation(cached, source, target);
      const line = createGraphLine(route.points, theme.accent, 1.35, 12, true);
      const arrow = createGraphLine(arrowPoints(route), theme.accent, 1.35, 12);
      line.frustumCulled = arrow.frustumCulled = false;
      scene.add(line, arrow); delegations.set(id, { ...cached, line, arrow, transforms: new Float64Array(6).fill(NaN) });
    }
    delegationDirty = false;
    screenRoutesDirty = true;
  }
  function clearPulses(): void {
    for (const pulse of pulses) { pulse.light.object.removeFromParent(); pulse.light.object.visible = false; pool.push(pulse.light); }
    pulses.length = 0; limiter.clear(); arrivals.clear();
  }
  function clearHostTransients(hostIds: ReadonlySet<string>): void {
    const nodeIds = new Set(model.nodes.filter(node => hostIds.has(node.hostId)).map(node => node.id));
    const projectIds = new Set([...clusters.keys()].filter(id => (groupHosts(id) ?? [ownerHost(id)]).every(host => hostIds.has(host))));
    for (let index = pulses.length - 1; index >= 0; index--) {
      const pulse = pulses[index]!;
      if (!nodeIds.has(pulse.nodeId)) continue;
      pulse.light.object.removeFromParent(); pulse.light.object.visible = false;
      pool.push(pulse.light); pulses.splice(index, 1);
    }
    for (const id of arrivals.keys()) if (hostIds.has(ownerHost(id))) arrivals.delete(id);
    limiter.clearNodes(nodeIds); activity.clearNodes(nodeIds); bubbles.clearNodes(nodeIds);
    clearCommunicationHosts(hostIds);
    ambient.clearProjects(projectIds);
  }
  function acceptEvents(): void {
    const now = Date.now();
    activity.discard(view.suppressedEvents, now); bubbles.discard(view.suppressedEvents, now);
    consumeCommunicationEvents(view.suppressedEvents, now);
    if (drawnScene) {
      const offScene = view.model.events.filter(event => !agentById.has(event.nodeId));
      if (offScene.length) {
        activity.discard(offScene, now); bubbles.discard(offScene, now);
        consumeCommunicationEvents(offScene, now);
      }
    }
    const events = model.events.filter(event => isHostLive(model, event.hostId));
    const discarded = model.events.filter(event => !isHostLive(model, event.hostId));
    activity.discard(discarded, now); bubbles.discard(discarded, now);
    consumeCommunicationEvents(discarded, now);
    const fresh = activity.ingest(events, now);
    if (!canRender()) { bubbles.discard(events, now); consumeCommunicationEvents(fresh, now); return; }
    // Disconnect clears previews, but inspection itself survives. Restore its
    // hold before admitting new work after that host reconnects.
    for (const members of held.values()) for (const id of members) if (isHostLive(model, ownerHost(id))) bubbles.hold(id, true);
    if (selected && isHostLive(model, ownerHost(selected))) bubbles.hold(selected, true);
    bubbles.ingest(events, agentById, now);
    // Communications are informative overlays independent of the background
    // mode. Paused/reduced motion consumes new notices without replaying them.
    const animate = motion(), freshCommunications: CommunicationInput[] = [];
    for (const event of fresh) {
      const record = event.communication;
      if (!record || seenCommunicationIds.has(record.id)) continue;
      markCommunicationSeen(record.id, now);
      if (!animate || record.expiresAt <= now || !communicationPoint(record.senderId) || !communicationPoint(record.recipientId)) {
        markCommunicationSeen(record.id, now, true);
        continue;
      }
      liveCommunications.set(record.id, record);
      freshCommunications.push(record);
    }
    if (freshCommunications.length) { syncCommunications(now, freshCommunications); requestFrame(); }
    if (!animate) return;
    for (const event of fresh) {
      const node = layout.nodes.get(layout.memberToDisplay.get(event.nodeId) ?? event.nodeId), agent = agentById.get(event.nodeId);
      if (!node || !agent || (agent.freshness && agent.freshness !== "current")) continue;
      // Background feeds share the fresh observed event source, with their own
      // bounded per-project admission. A visual arrival never creates work.
      ambient.admitActivity(node.projectId);
      if (!limiter.admit(node.id, node.workspaceId ?? node.projectId, now)) continue;
      const project = clusters.get(node.projectId)?.layout;
      if (!project) continue;
      const routeIds: string[] = [], seen = new Set<string>();
      let child: string | undefined = node.id;
      while (child && !seen.has(child)) {
        seen.add(child);
        const edge = project.edges.find(edge => edge.target === child);
        if (!edge) break;
        routeIds.push(edge.id); child = edge.source;
      }
      if (!routeIds.length || pulses.length >= 24) continue;
      const light = pool.pop() ?? new FibreLight();
      light.setColour(statusColour(agent, theme)); light.object.visible = true;
      clusters.get(node.projectId)!.group.add(light.object);
      const routes = routeIds.flatMap(id => { const route = project.edges.find(edge => edge.id === id); return route ? [route] : []; });
      const started = performance.now();
      pulses.push({ nodeId: node.id, projectId: node.projectId, journey: createPulseJourney(routes, started, clusters.get(node.projectId)!.group.scale.x), light });
      arrivals.set(node.id, started);
    }
  }

  function renderFrame(time: number): void {
    frame = 0;
    if (wakeTimer !== undefined) { clearTimeout(wakeTimer); wakeTimer = undefined; }
    if (!canRender()) return;
    const now = Date.now();
    const elapsedSeconds = lastTime ? Math.max(0, (time - lastTime) / 1000) : 1 / 60;
    // Keep graph integration bounded without slowing the ambient clock on a
    // busy frame. Visibility restoration resets lastTime before either resumes.
    const dt = Math.min(0.05, elapsedSeconds);
    lastTime = time;
    const animate = motion(), smooth = animate ? 1 - Math.exp(-dt * 12) : 1;
    const live = anyHostLive();
    if (!graphDirty && !eventsDirty && !graphAnimating && now < Math.min(nextBubbleExpiry, nextActivityUpdate)) {
      ambient.advanceTime(elapsedSeconds, animate && live);
      if (animate && communications.advance(elapsedSeconds, true) === false) liveCommunications.clear();
      renderComposite(); scheduleFrame(now); return;
    }
    const dirty = graphDirty;
    const activityChanged = dirty || eventsDirty || now >= nextActivityUpdate;
    const movedProjects = new Set(geometryDirty);
    const paintProjects = new Set<string>(dirty ? clusters.keys() : [...geometryDirty, ...contentDirty]);
    let spatialChanged = dirty;
    const bubblesChanged = dirty || eventsDirty || now >= nextBubbleExpiry;
    graphDirty = false; eventsDirty = false;
    if (activityChanged) {
      summaries = aggregateOwnedActivity(model, ownership, activity, now);
      nodeScores.clear();
      for (const cluster of clusters.values()) for (const node of cluster.layout.nodes) {
        nodeScores.set(node.id, normaliseActivity(node.memberIds
          ? node.memberIds.reduce((sum, member) => sum + activity.score(member, now), 0)
          : summaries.get(node.id)?.score ?? 0));
      }
      nextActivityUpdate = motion() && [...clusters.keys()].some(id => projectLive(id) && normaliseActivity(summaries.get(id)?.score ?? 0) > 0.001)
        ? now + 250 : Infinity;
    }
    const totalProjectActivity = [...clusters.keys()].reduce((sum, id) => sum + normaliseActivity(summaries.get(id)?.score ?? 0), 0);
    const focusNode = focused ? layout.nodes.get(focused.id) : undefined;
    const focusProject = focusNode?.projectId;
    if (dirty || geometryDirty.size) {
      ancestry.clear(); inspectedProjects.clear();
      let ancestor: string | undefined = hovered ?? selected ?? undefined;
      while (ancestor && !ancestry.has(ancestor)) { ancestry.add(ancestor); ancestor = layout.nodes.get(ancestor)?.parentId; }
      for (const id of [...held.keys(), selected, hovered]) if (id) inspectedProjects.add(layout.nodes.get(layout.memberToDisplay.get(id) ?? id)?.projectId);
    }
    let continuous = false, transitioning = false;
    if (dirty) { opacityByNode.clear(); presentationByNode.clear(); bubbleNodes.clear(); }
    const spatialProjects: ProjectSpatialPresentation[] = [];
    if (!clusters.size && drawnScene) {
      panBounds = { maxX: 0, maxY: 0 };
      renderer.domElement.style.cursor = "";
    }
    for (const [id, cluster] of clusters) {
      const clusterLive = projectLive(id);
      const summary = summaries.get(id), intensity = clusterLive ? normaliseActivity(summary?.score ?? 0) : 0;
      const foreground = focusProject === id || (!!drawnScene && clusters.size === 1), background = !!focused && !foreground;
      const heldDepth = inspectedProjects.has(id);
      const relation = foreground ? "foreground" : background ? "background" : "full-view";
      const relationChanged = relation !== cluster.relation;
      const previousElevation = cluster.elevation;
      const targetElevation = elevationTarget({ activity: intensity, working: (summary?.working ?? 0) > 0,
        fresh: clusterLive && authoritative(id), relation,
        otherActivity: 1 - Math.exp(-2 * Math.max(0, totalProjectActivity - intensity)) });
      // One displayed elevation drives scaling and grid deformation. Inspection
      // holds automatic motion; an explicit scope change still takes effect.
      if (relationChanged && relation === "full-view") cluster.elevation = cluster.fullViewElevation;
      else if (relationChanged && !animate) cluster.elevation = targetElevation;
      else if (animate && (clusterLive || relation !== "full-view") && (!heldDepth || relation !== "full-view") &&
        (!structuralTransition || relation !== "full-view")) {
        cluster.elevation = advanceElevation(cluster.elevation, targetElevation, elapsedSeconds, policy.responseRate);
        if (Math.abs(cluster.elevation - targetElevation) > 0.00001) continuous = true;
      }
      cluster.relation = relation;
      spatialChanged ||= previousElevation !== cluster.elevation;
      if (!focused) {
        // Focus has its own elevation. Restore the retained full-view value
        // before the return transform, avoiding a second scale jump afterwards.
        cluster.fullViewElevation = cluster.elevation;
        if (heldDepth && !cluster.depthHeld && !structuralTransition) {
          cluster.depth = cluster.displayed.scale / cluster.layout.scale;
          cluster.simulation = { ...cluster.displayed };
        }
        cluster.depthHeld = heldDepth;
        if (animate && clusterLive && !heldDepth && !structuralTransition) cluster.depth = 1 + (scaleForElevation(cluster.elevation, cluster.depthRange) - 1) * policy.depthStrength;
      }
      let bounds = cluster.layout.bounds;
      if (!drawnScene && foreground && focused?.kind === "workspace") {
        const branch = cluster.layout.nodes.filter(node => node.id === id || node.id === focused!.id ||
          node.workspaceId === focused!.id);
        bounds = unionRects(branch.map(node => node.bounds));
      }
      const limit = focused?.kind === "logical-project" && cluster.layout.nodes.length === 1 ? 1.05 : 1.65;
      const fit = Math.min((width - 80) / bounds.width, (height - 90) / bounds.height, limit);
      // Focus is a presentation transform. Expanding its branch may need a new
      // full-view packing, but distant projects retain their recognisable size
      // and anchors until the user returns to that full view.
      const baseline = background ? focusAnchors.get(id) : undefined;
      const full = depthTransform(cluster.layout, cluster.depth);
      let scale: number, targetX: number, targetY: number;
      if (drawnScene && foreground) {
        scale = Math.max(1, fit);
        updatePanBounds(bounds, scale);
        targetX = width / 2 - (bounds.x + bounds.width / 2) * scale + panX;
        targetY = height / 2 - (bounds.y + bounds.height / 2) * scale + panY;
      } else {
        if (!drawnScene) {
          panBounds = { maxX: 0, maxY: 0 };
          renderer.domElement.style.cursor = "";
        }
        scale = foreground ? Math.max(cluster.layout.scale, fit) : baseline?.scale ?? full.scale;
        targetX = foreground ? width / 2 - (bounds.x + bounds.width / 2) * scale : baseline?.x ?? full.x;
        targetY = foreground ? height / 2 - (bounds.y + bounds.height / 2) * scale : baseline?.y ?? full.y;
      }
      const z = foreground ? 140 : background ? -180 : cluster.elevation * 42;
      const alpha = background ? 0.3 : 1;
      const moving = animate && (Math.abs(cluster.simulation.x - targetX) + Math.abs(cluster.simulation.y - targetY) > 0.25 || Math.abs(cluster.simulation.scale - scale) > 0.001 || Math.abs(cluster.opacity - alpha) > 0.005);
      transitioning ||= structuralTransition && moving;
      continuous ||= moving;
      const transformSmooth = structuralTransition && moving ? smooth : 1;
      const previous = cluster.displayed, previousOpacity = cluster.opacity;
      cluster.simulation = {
        x: cluster.simulation.x + (targetX - cluster.simulation.x) * transformSmooth,
        y: cluster.simulation.y + (targetY - cluster.simulation.y) * transformSmooth,
        scale: cluster.simulation.scale + (scale - cluster.simulation.scale) * transformSmooth,
      };
      const force = geometryDirty.has(id) || relationChanged || structuralTransition || !animate ||
        Math.abs(cluster.elevation - targetElevation) <= 0.00001;
      cluster.displayed = commitProjectTransform(cluster.layout.bounds, previous, cluster.simulation, force);
      cluster.group.position.x = cluster.displayed.x;
      cluster.group.position.y = cluster.displayed.y;
      cluster.group.position.z += (z - cluster.group.position.z) * smooth;
      cluster.group.scale.setScalar(cluster.displayed.scale);
      cluster.opacity += (alpha - cluster.opacity) * smooth;
      if (previous.x !== cluster.displayed.x || previous.y !== cluster.displayed.y || previous.scale !== cluster.displayed.scale) {
        movedProjects.add(id); paintProjects.add(id);
      }
      if (previousOpacity !== cluster.opacity) paintProjects.add(id);
      const presentationChanged = dirty || paintProjects.has(id) || previousOpacity !== cluster.opacity;
      for (const node of cluster.layout.nodes) {
        const visual = cluster.nodes.get(node.id)!, count = summaries.get(node.id), agent = agentById.get(node.id);
        const working = clusterLive && (count?.working ?? 0) > 0;
        const score = clusterLive ? nodeScores.get(node.id) ?? 0 : 0;
        const dimmedBranch = foreground && node.id !== id && node.id !== focused?.id &&
          focused?.kind === "workspace" && node.workspaceId !== focused.id;
        const nodeAlpha = cluster.opacity * (dimmedBranch ? 0.38 : 1);
        const emphasized = ancestry.has(node.id);
        if (presentationChanged) opacityByNode.set(node.id, emphasized ? Math.max(0.85, nodeAlpha) : nodeAlpha);
        const distant = background || dimmedBranch;
        const root = node.kind === "project";
        const important = (agent?.attention && !routineCompletion(agent)) || (count?.errors ?? 0) > 0 || (count?.waiting ?? 0) > 0;
        if (presentationChanged) presentationByNode.set(node.id, {
          surfaceOpacity: emphasized ? 1 : distant ? Math.max(root ? 0.46 : 0.24, nodeAlpha) : 1,
          textOpacity: emphasized ? 1 : distant ? root ? 0.8 : 0.55 : 1,
          badgeOpacity: emphasized ? 1 : distant ? important ? 0.95 : 0.7 : 1,
          edgeOpacity: emphasized ? Math.max(0.85, nodeAlpha) : nodeAlpha,
          interactive: true,
          elevation: distant ? 0.06 : cluster.elevation,
        });
        if (presentationChanged) {
          if (!distant || selected === node.id || hovered === node.id || held.has(node.id)) bubbleNodes.add(node.id);
          else bubbleNodes.delete(node.id);
        }
        if (animate && clusterLive) visual.phase = (visual.phase + dt * heartbeatBpm(working, score) / 60) % 1;
        // A frame timestamp can predate events admitted during a slow frame.
        // Negative age would amplify the halo exponentially across the graph.
        const age = Math.max(0, time - (arrivals.get(node.id) ?? -Infinity));
        const arrival = age < 800 ? Math.exp(-age / 240) : 0;
        const wave = animate ? Math.max(working ? beat(visual.phase) * 0.35 : 0, arrival) : 0;
        const colour = agent ? statusColour(agent, theme) : count?.errors ? theme.error : count?.waiting ? theme.waiting : working ? theme.working : theme.accent;
        if (visual.colour !== colour) { visual.halo.material.color.set(colour); visual.colour = colour; }
        visual.halo.material.opacity = nodeAlpha * (working ? 0.08 + wave * 0.5 : wave * 0.4);
        visual.halo.visible = visual.halo.material.opacity > 0.001;
        visual.halo.scale.set(node.body.width + 14 + wave * 15, node.body.height + 14 + wave * 15, 1);
        if (animate && (working || arrival > 0.02)) continuous = true;
      }
      for (const edge of cluster.layout.edges) {
        const line = cluster.lines.get(edge.id)!;
        const highlighted = ancestry.has(edge.source) && ancestry.has(edge.target);
        const reveal = animate ? Math.max(0, Math.min(1, (time - cluster.routedAt) / 180)) : 1;
        if (reveal < 1) continuous = true;
        setLineColour(line, highlighted ? theme.selection ?? selectionColour(theme) : theme.muted);
        line.material.linewidth = highlighted ? 2.1 : 1.35;
        line.material.opacity = Math.min(opacityByNode.get(edge.source) ?? 1, opacityByNode.get(edge.target) ?? 1) * (highlighted ? 0.9 : 0.36) * reveal;
      }
      const displayedScale = Math.abs(cluster.group.scale.x);
      const displayedBounds = {
        x: cluster.group.position.x + bounds.x * cluster.group.scale.x,
        y: cluster.group.position.y + bounds.y * cluster.group.scale.y,
        width: bounds.width * displayedScale,
        height: bounds.height * displayedScale,
      };
      const workingFloor = clusterLive && authoritative(id) && (summary?.working ?? 0) > 0 ? 0.12 : 0;
      const scaleMultiplier = displayedScale / Math.max(0.01, cluster.layout.scale);
      spatialProjects.push({
        projectId: id,
        screenCentre: { x: displayedBounds.x + displayedBounds.width / 2, y: displayedBounds.y + displayedBounds.height / 2 },
        screenBounds: displayedBounds,
        scaleMultiplier,
        viewDepth: viewDepthForScale(scaleMultiplier),
        energy: Math.max(workingFloor, intensity),
        visibility: cluster.opacity,
        elevation: cluster.elevation,
        inspected: heldDepth,
        focused: foreground,
        live: clusterLive,
      });
    }
    // The field follows the presentation transform rather than the packed layout.
    // An unchanged influence list leaves its typed-array attributes untouched.
    if (movedProjects.size || spatialChanged || activityChanged || paintProjects.size) ambient.updateProjects(spatialProjects, live);
    ambient.advanceTime(elapsedSeconds, animate && live);
    if (structuralTransition && !transitioning) { structuralTransition = false; continuous = true; }
    if (transitioning) { delegationDirty = true; continuous = true; }
    else if (delegationDirty) rebuildDelegations();
    for (const item of delegations.values()) {
      if (item.line.visible === transitioning) screenRoutesDirty = true;
      item.line.visible = item.arrow.visible = !transitioning;
      if (!transitioning && item.sourceSide) {
        const source = layout.nodes.get(item.route.source), target = layout.nodes.get(item.route.target);
        if (source && target) {
          const a = clusters.get(source.projectId)!.group, b = clusters.get(target.projectId)!.group, previous = item.transforms;
          if (previous[0] !== a.position.x || previous[1] !== a.position.y || previous[2] !== a.scale.x ||
            previous[3] !== b.position.x || previous[4] !== b.position.y || previous[5] !== b.scale.x) {
            updateMovingDelegation(item, transformNode(source), transformNode(target));
            updateLinePoints(item.line, item.route.points); updateLinePoints(item.arrow, arrowPoints(item.route));
            screenRoutesDirty = true;
            previous[0] = a.position.x; previous[1] = a.position.y; previous[2] = a.scale.x;
            previous[3] = b.position.x; previous[4] = b.position.y; previous[5] = b.scale.x;
          }
        }
      }
      const highlighted = hovered === item.route.source || hovered === item.route.target || selected === item.route.source || selected === item.route.target;
      setLineColour(item.line, theme.accent); setLineColour(item.arrow, theme.accent);
      item.line.material.opacity = highlighted ? 0.9 : focused ? 0.18 : 0.3;
      item.arrow.material.opacity = highlighted ? 1 : focused ? 0.3 : 0.65;
    }
    for (let i = pulses.length - 1; i >= 0; i--) {
      const pulse = pulses[i]!, cluster = clusters.get(pulse.projectId);
      const permitted = !!cluster && animate && projectLive(pulse.projectId) && !transitioning;
      const complete = permitted && advancePulseJourney(pulse.journey, time, (id, at) => {
        arrivals.set(id, at);
        // Halo evaluation precedes journey advancement. Even a final arrival
        // on an otherwise idle graph needs one frame to reveal its response.
        continuous = true;
      });
      if (!permitted || complete) {
        pulse.light.object.removeFromParent(); pulse.light.object.visible = false; pool.push(pulse.light); pulses.splice(i, 1); continue;
      }
      pulse.light.update(pulse.journey, time, cluster.group.scale.x, cluster.opacity); continuous = true;
    }
    // Endpoint values follow committed cluster transforms; only the active
    // records are resolved, never the catalogue or full event ring per frame.
    if (communications.isAnimating() && (movedProjects.size || paintProjects.size)) {
      updateMovedCommunicationObstacles(movedProjects);
      syncCommunications(now);
    }
    if (animate) {
      if (communications.advance(elapsedSeconds, true)) continuous = true;
      else liveCommunications.clear();
    }
    if (paintProjects.size) {
      overlay.beginPositions();
      for (const [id, cluster] of clusters) if (paintProjects.has(id)) for (const node of cluster.layout.nodes) {
        overlay.positionNode(node.id, cluster.group.position.x + node.position.x * cluster.group.scale.x,
          cluster.group.position.y + node.position.y * cluster.group.scale.x, cluster.group.scale.x,
          presentationByNode.get(node.id)!, selected === node.id, focused?.id === node.id, ancestry.has(node.id), focusProject === cluster.layout.id);
      }
      reportAnchor(selected ? overlay.anchor(selected) : null);
    }
    for (const id of movedProjects) {
      const cluster = clusters.get(id)!;
      cluster.screenRoutes = cluster.layout.edges.map(edge => edge.points.map(location => ({
        x: cluster.displayed.x + location.x * cluster.displayed.scale,
        y: cluster.displayed.y + location.y * cluster.displayed.scale,
      })));
    }
    const routesChanged = screenRoutesDirty || movedProjects.size > 0;
    if (routesChanged) {
      const screenRoutes: (readonly Point[])[] = [...clusters.values()].flatMap(cluster => cluster.screenRoutes);
      for (const item of delegations.values()) if (item.line.visible) screenRoutes.push(item.route.points);
      overlay.setRoutes(screenRoutes);
      screenRoutesDirty = false;
    }
    geometryDirty.clear(); contentDirty.clear();
    if (paintProjects.size || routesChanged || bubblesChanged) {
      const displayedBubbles = new Map<string, ActivityBubble>();
      for (const bubble of bubbles.current(now)) {
        const nodeId = layout.memberToDisplay.get(bubble.nodeId) ?? bubble.nodeId;
        if (!bubbleNodes.has(nodeId)) continue;
        const previous = displayedBubbles.get(nodeId);
        if (!previous || bubble.priority > previous.priority || bubble.priority === previous.priority && bubble.timestamp > previous.timestamp) {
          displayedBubbles.set(nodeId, { ...bubble, nodeId });
        }
      }
      const shown = [...displayedBubbles.values()];
      overlay.finishPositions(shown, width, height);
      nextBubbleExpiry = shown.reduce((expiry, bubble) => selected === bubble.nodeId || held.has(bubble.nodeId)
        ? expiry : Math.min(expiry, bubble.expiresAt), Infinity);
    }
    renderComposite();
    graphAnimating = (continuous || communications.isAnimating()) && animate;
    scheduleFrame(now);
  }

  function resize(): void {
    if (disposed) return;
    const logicalWidth = parent.clientWidth, logicalHeight = parent.clientHeight;
    // A newly mounted or hidden React Native Web view can have no size yet.
    // Wait for ResizeObserver instead of treating that transient state as failure.
    if (logicalWidth < 32 || logicalHeight < 32) return;
    const nextPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const sizeChanged = logicalWidth !== width || logicalHeight !== height;
    if (!sizeChanged && nextPixelRatio === pixelRatio) return;
    width = logicalWidth; height = logicalHeight; pixelRatio = nextPixelRatio;
    camera.left = 0; camera.right = width; camera.top = 0; camera.bottom = height; camera.updateProjectionMatrix();
    renderer.setPixelRatio(pixelRatio); renderer.setSize(width, height, false);
    ambient.resize(width, height, pixelRatio);
    if (sizeChanged) { rebuildLayout(); if (focused) rememberFocusAnchors(true); }
    requestFrame();
  }
  const dismiss = (fromKeyboard = false) => {
    if (selected) {
      const previous = selected;
      setSelection(null);
      if (!overlay.focusNode(previous)) overlay.focusFallback();
      return;
    }
    if (options.onBack) {
      options.onBack();
      if (fromKeyboard && !overlay.hasFocusedNode()) overlay.focusFallback(focused?.id);
      return;
    }
    const previousFocus = focused;
    setFocus(null);
    if (fromKeyboard || document.activeElement === renderer.domElement) {
      overlay.focusFallback(previousFocus?.id);
    }
  };
  const background = (event: PointerEvent) => {
    if (event.button !== 0) return;
    if (drawnScene && (panBounds.maxX > 0 || panBounds.maxY > 0)) {
      drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, panX, panY, moved: false };
      renderer.domElement.setPointerCapture?.(event.pointerId);
      return;
    }
    dismiss(false);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 4) {
      drag.moved = true;
      renderer.domElement.style.cursor = "grabbing";
    }
    if (!drag.moved) return;
    const nextX = clamp(drag.panX + dx, panBounds.maxX);
    const nextY = clamp(drag.panY + dy, panBounds.maxY);
    if (nextX !== panX || nextY !== panY) {
      panX = nextX; panY = nextY;
      requestFrame();
    }
  };
  const onPointerEnd = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const wasMoved = drag.moved;
    drag = null;
    renderer.domElement.style.cursor = drawnScene && (panBounds.maxX > 0 || panBounds.maxY > 0) ? "grab" : "";
    if (!wasMoved && event.type === "pointerup") dismiss(false);
  };
  const onWheel = (event: WheelEvent) => {
    if (!drawnScene || disposed || failed) return;
    // Never intercept browser Ctrl+/Cmd+wheel zoom or trackpad pinch gestures.
    if (event.ctrlKey || event.metaKey) return;
    if (panBounds.maxX <= 0 && panBounds.maxY <= 0) return;
    const nextX = clamp(panX - event.deltaX, panBounds.maxX);
    const nextY = clamp(panY - event.deltaY, panBounds.maxY);
    event.preventDefault();
    if (nextX !== panX || nextY !== panY) {
      panX = nextX; panY = nextY;
      requestFrame();
    }
  };
  const onKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (event.key !== "Escape" || event.defaultPrevented || !target || !parent.contains(target) || target.closest("input,textarea,select,[contenteditable='true'],[role='dialog'],[aria-modal='true']")) return;
    if (document.fullscreenElement?.contains(parent)) return;
    event.preventDefault(); event.stopPropagation(); dismiss(true);
  };
  const onVisibility = () => {
    lastTime = 0;
    if (!canRender()) {
      if (frame) cancelAnimationFrame(frame); frame = 0;
      if (wakeTimer !== undefined) { clearTimeout(wakeTimer); wakeTimer = undefined; }
      clearPulses(); ambient.clearTransient(); bubbles.clear(); bubbles.discard(model.events, Date.now());
      consumeCommunicationEvents(model.events, Date.now());
      communications.clear(); liveCommunications.clear();
    }
    else {
      for (const members of held.values()) for (const id of members) bubbles.hold(id, true);
      if (selected) bubbles.hold(selected, true);
      requestFrame();
    }
  };
  const onMotion = () => {
    if (!motion() && !focused && !structuralTransition) for (const cluster of clusters.values()) cluster.depth = cluster.group.scale.x / cluster.layout.scale;
    lastTime = 0;
    clearPulses(); ambient.clearTransient();
    // Pause and reduced motion both consume travelling notices; recent plain
    // details remain in the graph, but no old route resumes later.
    communications.clear(); liveCommunications.clear();
    requestFrame();
  };
  const onContextLost = (event: Event) => { event.preventDefault(); failed = true; options.onError?.("The graphics context was lost. Showing the simple view."); };
  renderer.domElement.addEventListener("pointerdown", background);
  renderer.domElement.addEventListener("webglcontextlost", onContextLost);
  parent.addEventListener("keydown", onKey);
  parent.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerEnd);
  window.addEventListener("pointercancel", onPointerEnd);
  document.addEventListener("visibilitychange", onVisibility);
  media.addEventListener("change", onMotion);
  const observer = new ResizeObserver(() => {
    if (disposed || failed) return;
    try { resize(); }
    catch (error) { failed = true; options.onError?.(error instanceof Error ? error.message : "The graph could not fit this viewport."); }
  }); observer.observe(parent);
  const dispose = () => {
      if (disposed) return; disposed = true;
      if (frame) cancelAnimationFrame(frame);
      if (wakeTimer !== undefined) clearTimeout(wakeTimer);
      observer.disconnect(); parent.removeEventListener("keydown", onKey); parent.removeEventListener("wheel", onWheel);
      window.removeEventListener("pointermove", onPointerMove); window.removeEventListener("pointerup", onPointerEnd); window.removeEventListener("pointercancel", onPointerEnd);
      document.removeEventListener("visibilitychange", onVisibility); media.removeEventListener("change", onMotion);
      renderer.domElement.removeEventListener("pointerdown", background); renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.domElement.style.cursor = ""; drag = null;
      clearPulses(); for (const light of pool) light.dispose();
      communications.dispose();
      for (const cluster of clusters.values()) removeCluster(cluster);
      for (const item of delegations.values()) {
        item.line.geometry.dispose(); item.line.material.dispose(); item.arrow.geometry.dispose(); item.arrow.material.dispose();
      }
      clusters.clear(); delegations.clear(); overlay.dispose(); ambient.dispose(); plane.dispose(); glowTexture.dispose(); renderer.dispose(); renderer.domElement.remove();
      parent.style.position = previousPosition; parent.style.overflow = previousOverflow;
  };
  try {
    // A remount starts from a retained event ring, not a replay queue.
    consumeCommunicationEvents(catalog.events, Date.now());
    resize(); acceptEvents();
  } catch (error) { dispose(); throw error; }
  return {
    update(input) {
      if (disposed || failed) return;
      const previousScene = drawnScene;
      drawnScene = input.scene;
      renderer.domElement.style.touchAction = drawnScene ? "pinch-zoom" : "auto";
      const next = drawnScene ?? input.view.model;
      const sceneModeChanged = (previousScene !== undefined) !== (drawnScene !== undefined);
      const graphChanged = !sameGraph(model, next) || sceneModeChanged;
      const coverageChanged = !sameGraphRecord(model.hosts, next.hosts);
      const removal = compareAuthoritativeMembership(input.catalog);
      if (graphChanged) {
        const previous = new Map([...model.projects, ...model.workspaces, ...model.nodes].map(node => [node.id, node]));
        const nextOwnership = buildOwnershipIndex(next);
        for (const node of [...next.projects, ...next.workspaces, ...next.nodes]) {
          const old = previous.get(node.id);
          if (!old || !sameGraphRecord(old, node)) {
            contentDirty.add(nextOwnership.projectByNode.get(node.id) ?? unassignedScopeId(node.hostId));
            const oldProject = ownership.projectByNode.get(node.id);
            if (oldProject) contentDirty.add(oldProject);
          }
        }
        ownership = nextOwnership; ownershipModel = next;
      }
      const catalogChanged = catalog.nodes !== input.catalog.nodes || catalog.projects !== input.catalog.projects ||
        catalog.workspaces !== input.catalog.workspaces;
      const protectedGroupChanged = next.events.some(event => event.timestamp >= Date.now() - 6500 &&
        eventRevealsGroup(event) &&
        layout.memberToDisplay.has(event.nodeId) && layout.memberToDisplay.get(event.nodeId) !== event.nodeId);
      const changedHosts = new Set(catalog.hosts.filter(host => input.catalog.hosts.find(candidate => candidate.id === host.id)?.connection !== host.connection).map(host => host.id));
      if (changedHosts.size) {
        clearHostTransients(changedHosts);
        const staleEvents = input.catalog.events.filter(event => changedHosts.has(event.hostId));
        bubbles.discard(staleEvents, Date.now()); activity.discard(staleEvents, Date.now());
        consumeCommunicationEvents(staleEvents, Date.now());
      }
      const nextHostIds = new Set(input.catalog.hosts.map(host => host.id));
      const removedHosts = new Set(catalog.hosts.filter(host => !nextHostIds.has(host.id)).map(host => host.id));
      if (removedHosts.size) clearCommunicationHosts(removedHosts);
      // A view change removes presentation only. Seen event IDs and authoritative
      // catalogue state survive, including observations for excluded projects.
      const hiddenNodes = new Set(view.visibleNodeIds === input.view.visibleNodeIds ? [] :
        [...view.visibleNodeIds].filter(id => !input.view.visibleNodeIds.has(id)));
      if (hiddenNodes.size) {
        bubbles.clearNodes(hiddenNodes); limiter.clearNodes(hiddenNodes);
        for (const [id, members] of held) if (hiddenNodes.has(id) || members.some(member => hiddenNodes.has(member))) held.delete(id);
        if (hovered && (hiddenNodes.has(hovered) || layout.nodes.get(hovered)?.memberIds?.some(id => hiddenNodes.has(id)))) hovered = null;
        discardUnavailableCommunications(Date.now());
      }
      const nextEntities = graphChanged ? new Set([...next.projects, ...next.workspaces, ...next.nodes].map(node => node.id)) : undefined;
      const hiddenProjects = new Set(nextEntities ? [...clusters.values()].filter(cluster =>
        !cluster.layout.nodes.some(node => nextEntities.has(node.id) || node.memberIds?.some(id => nextEntities.has(id))))
        .map(cluster => cluster.layout.id) : []);
      if (hiddenProjects.size) {
        ambient.clearProjects(hiddenProjects);
        for (let index = pulses.length - 1; index >= 0; index--) {
          const pulse = pulses[index]!;
          if (!hiddenProjects.has(pulse.projectId)) continue;
          pulse.light.object.removeFromParent(); pulse.light.object.visible = false;
          pool.push(pulse.light); pulses.splice(index, 1);
        }
        for (const id of arrivals.keys()) if (hiddenNodes.has(id) || hiddenProjects.has(layout.nodes.get(id)?.projectId ?? "")) arrivals.delete(id);
        discardUnavailableCommunications(Date.now());
      }
      const workspaceChanged = !!drawnScene && next.workspaces.map(item => item.id).join("\0") !== model.workspaces.map(item => item.id).join("\0");
      if (input.refit || sceneModeChanged || workspaceChanged) {
        // The retained event ring is a consumed baseline on Apply/reveal, never
        // a queue to replay. Later observations are admitted normally.
        activity.discard(input.catalog.events, Date.now()); bubbles.discard(input.catalog.events, Date.now());
        consumeCommunicationEvents(input.catalog.events, Date.now());
        communications.clear(); liveCommunications.clear(); pendingRemoval = null;
        panX = 0; panY = 0;
        if (input.refit) {
          focused = null; focusAnchors.clear();
          fitRequested = true;
        }
        for (const cluster of clusters.values()) cluster.simulation = { ...cluster.displayed };
        structuralTransition = true; delegationPlanDirty = true; delegationDirty = true;
      }
      if (graphChanged && !input.refit && (removal.scopes || removal.nodes)) pendingRemoval = removal;
      if (anyHostLive() !== next.hosts.some(host => host.connection === "connected")) lastTime = 0;
      const agentsChanged = model.nodes !== next.nodes;
      catalog = input.catalog; view = input.view; model = next;
      if (graphChanged) {
        logicalGroups = logicalProjects(model);
        for (const group of logicalGroups) contentDirty.add(group.id);
        focused = visibleScope(focused, logicalGroups);
      }
      if (agentsChanged) agentById = new Map(model.nodes.map(node => [node.id, node]));
      if (catalogChanged) {
        owningHosts = new Map([...catalog.projects, ...catalog.workspaces, ...catalog.nodes].map(node => [node.id, node.hostId]));
        const nodeIds = new Set(catalog.nodes.map(node => node.id));
        activity.prune(nodeIds); bubbles.prune(nodeIds);
      }
      try {
        if (selected && !selectionAllowed(selected)) setSelection(null);
        if (graphChanged || coverageChanged || protectedGroupChanged || input.refit) rebuildLayout();
        else if (!drawnScene && focused && (focused.kind === "logical-project" ? logicalScopeRemoved(catalog, focused.id, focused.memberHostIds) : authoritative(focused.id)) && !layout.nodes.has(focused.id)) applyFocus(null, true, false);
        acceptEvents(); eventsDirty = true;
        if (graphChanged) discardUnavailableCommunications(Date.now());
        requestFrame(input.refit || sceneModeChanged || changedHosts.size > 0);
      }
      catch (error) { failed = true; options.onError?.(error instanceof Error ? error.message : "The graph layout is unavailable."); }
    },
    updateTheme(next) {
      theme = next; overlay.updateTheme(next); ambient.updateTheme(next); communications.updateTheme(next);
      for (const pulse of pulses) {
        const node = model.nodes.find(candidate => candidate.id === pulse.nodeId);
        if (node) pulse.light.setColour(statusColour(node, next));
      }
      requestFrame();
    },
    setAppearance(next) {
      if (JSON.stringify(next) === JSON.stringify(appearance)) return;
      const previousDepth = policy.depthStrength;
      appearance = next; policy = appearancePolicy(next); ambient.setAppearance(next);
      if (policy.depthStrength !== previousDepth) {
        layoutEngine.setDepthReservation(0.1 * policy.depthStrength);
        delegationPlanDirty = true;
        rebuildLayout();
        // An explicit preference may change the permitted envelope. Resolve it
        // immediately when motion is paused, otherwise use the normal transition.
        for (const cluster of clusters.values()) cluster.depth = 1 +
          (scaleForElevation(cluster.fullViewElevation, cluster.depthRange) - 1) * policy.depthStrength;
        structuralTransition = true;
        if (focused) rememberFocusAnchors(true);
      }
      requestFrame();
    },
    setFocus, setSelection,
    setGroups(next) {
      const same = next.size === groupPreferences.size && [...next].every(([id, state]) => groupPreferences.get(id) === state);
      if (same) return;
      groupPreferences = new Map(next); rebuildLayout(); requestFrame();
    },
    focusNode(id) { return overlay.focusNode(id); },
    setMotion(enabled) { requestedMotion = enabled; onMotion(); },
    setVisible(next) { visible = next; onVisibility(); },
    dispose,
  };
}
