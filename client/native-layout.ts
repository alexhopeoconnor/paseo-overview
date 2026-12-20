import { logicalProjects, logicalProjectDetail, projectMemberLabel, memberCoverage } from "./logical-projects";
import type { OverviewModel, OverviewNode } from "../shared/model";
import { buildOwnershipIndex } from "./normalize";
import { unreadFinished, hasError, needsInput } from "./status";
import { unassignedScopeId, type GroupPreferences, type OverviewScope } from "../shared/presentation";
import { hostForDisplayId } from "../shared/hosts";
import { collapseLabel, inactiveGroups, type CollapseOptions, type InactiveGroup } from "./collapse";
import { agentRole, type AgentRole } from "./identity";
import { nodeAppearance } from "./appearance";

export const nativeUnassignedScope = (hostId: string): OverviewScope => ({ kind: "unassigned", id: unassignedScopeId(hostId) });
export type NativeFocus = OverviewScope;
export interface NativeRect { x: number; y: number; width: number; height: number }
export interface NativeGraphNode {
  id: string; hostId: string; kind: "logical-project" | "project" | "workspace" | "agent" | "provider-subagent" | "completed-group" | "unassigned";
  detail?: string;
  label: string; iconUrl?: string; projectId?: string; workspaceId?: string; parentId?: string;
  memberIds?: readonly string[];
  role?: AgentRole;
  inactiveGroup?: InactiveGroup;
  /** Original owned sources, never already-aggregated activity. */
  activityIds: readonly string[];
  body: NativeRect; bounds: NativeRect; labelBounds?: NativeRect; controlBounds?: NativeRect;
}
export interface NativeGraphEdge {
  id: string; source: string; target: string;
  points: readonly { x: number; y: number }[];
}
export interface NativeGraphLayout {
  width: number; height: number; focus: NativeFocus;
  nodes: readonly NativeGraphNode[]; edges: readonly NativeGraphEdge[];
  groups: readonly InactiveGroup[];
}
export interface NativeSummary { working: number; waiting: number; errors: number; unread: number; managed: number; native: number }

/** Initially show the workspace together with its busiest direct agent. */
export function nativeInitialScrollX(layout: NativeGraphLayout, viewport: number, agents: ReadonlyMap<string, OverviewNode>): number {
  let centre = layout.width / 2;
  if (layout.focus?.kind === "workspace") {
    const workspace = layout.nodes.find(node => node.id === layout.focus!.id);
    const children = layout.nodes.filter(node => node.parentId === workspace?.id && (node.kind === "agent" || node.kind === "provider-subagent"));
    const primary = children.sort((a, b) => nativeSummary(b, agents).working - nativeSummary(a, agents).working || a.id.localeCompare(b.id))[0];
    if (workspace && primary) {
      const left = Math.min(workspace.body.x, primary.body.x);
      const right = Math.max(workspace.body.x + workspace.body.width, primary.body.x + primary.body.width);
      centre = right - left + 24 <= viewport
        ? (left + right) / 2
        : primary.body.x + primary.body.width / 2;
    }
  }
  return Math.max(0, Math.min(layout.width - viewport, centre - viewport / 2));
}

export interface NativeLayoutInputs {
  model: OverviewModel;
  scope: NativeFocus;
  width: number;
  groups: GroupPreferences;
  protectedIds: ReadonlySet<string>;
  hostSignature: string;
}

export function nativeLayoutInputs(
  model: OverviewModel, scope: NativeFocus, width: number, groups: GroupPreferences,
  protectedIds: ReadonlySet<string>,
): NativeLayoutInputs {
  return {
    model, scope, width, groups, protectedIds,
    hostSignature: model.hosts.map(host => `${host.id}\u0000${host.label}\u0000${host.connection}\u0000${host.freshness}\u0000${Object.values(host.readiness).join()}\u0000${host.error ?? ""}`).join("\u0001"),
  };
}

export function sameNativeLayoutInputs(left: NativeLayoutInputs, right: NativeLayoutInputs): boolean {
  return left.model.projects === right.model.projects && left.model.workspaces === right.model.workspaces
    && left.model.nodes === right.model.nodes && left.model.edges === right.model.edges
    && left.hostSignature === right.hostSignature && left.scope?.kind === right.scope?.kind
    && left.scope?.id === right.scope?.id && left.width === right.width && left.groups === right.groups
    && left.protectedIds === right.protectedIds;
}

export function nativeSummary(node: NativeGraphNode, agents: ReadonlyMap<string, OverviewNode>): NativeSummary {
  const total: NativeSummary = { working: 0, waiting: 0, errors: 0, unread: 0, managed: 0, native: 0 };
  for (const id of new Set(node.activityIds)) {
    const agent = agents.get(id); if (!agent) continue;
    if (agent.kind === "agent") total.managed++; else total.native++;
    if (agent.freshness && agent.freshness !== "current") continue;
    if (hasError(agent)) total.errors++;
    else if (needsInput(agent)) total.waiting++;
    else if (agent.state === "working") total.working++;
    else if (unreadFinished(agent)) total.unread++;
  }
  return total;
}

type Definition = Omit<NativeGraphNode, "body" | "bounds">;
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

interface TreeEntry { definition: Definition; children: TreeEntry[] }
interface Footprint { body: NativeRect; bounds: NativeRect; labelBounds?: NativeRect; controlBounds?: NativeRect }

function footprint(kind: NativeGraphNode["kind"], role?: AgentRole, expandedCount?: number): Footprint {
  if (kind === "logical-project" || kind === "project" || kind === "unassigned") return {
    body: { x: -36, y: 0, width: 72, height: 72 },
    labelBounds: { x: -76, y: 80, width: 152, height: 84 },
    bounds: { x: -76, y: 0, width: 152, height: 164 },
  };
  if (kind === "workspace") return {
    body: { x: -74, y: 0, width: 148, height: 48 },
    labelBounds: { x: -74, y: 54, width: 148, height: 18 },
    bounds: { x: -74, y: 0, width: 148, height: 72 },
  };
  if (kind === "completed-group") return {
    body: { x: -64, y: 5, width: 128, height: 34 },
    bounds: { x: -64, y: 0, width: 128, height: 44 },
  };
  const subordinate = role ? role === "subagent" : kind === "provider-subagent";
  const size = subordinate ? nodeAppearance.subagent.outerSize : nodeAppearance.agent.size;
  // Reserve a separate touch row below the name/status, clear of the outgoing branch lane.
  const controlWidth = expandedCount ? Math.max(44, Math.ceil(collapseLabel(expandedCount).length * 7.5) + 16) : 0;
  const width = Math.max(124, controlWidth);
  return {
    body: { x: -size / 2, y: (44 - size) / 2, width: size, height: size },
    labelBounds: { x: -62, y: 50, width: 124, height: 60 },
    bounds: { x: -width / 2, y: 0, width, height: controlWidth ? 160 : 110 },
    ...(controlWidth ? { controlBounds: { x: -controlWidth / 2, y: 116, width: controlWidth, height: 44 } } : {}),
  };
}

function positioned(definition: Definition, centreX: number, y: number): NativeGraphNode {
  const metric = footprint(definition.kind, definition.role, definition.inactiveGroup?.expanded ? definition.inactiveGroup.memberIds.length : undefined);
  const translate = (rect: NativeRect): NativeRect => ({ ...rect, x: rect.x + centreX, y: rect.y + y });
  return { ...definition, body: translate(metric.body), bounds: translate(metric.bounds),
    ...(metric.labelBounds ? { labelBounds: translate(metric.labelBounds) } : {}),
    ...(metric.controlBounds ? { controlBounds: translate(metric.controlBounds) } : {}) };
}

/** Spatial touch graph with readable glyphs, separate labels and clear branch lanes. */
export function nativeGraphLayout(model: OverviewModel, requested: NativeFocus, viewportWidth: number, input: CollapseOptions | ReadonlySet<string> = {}): NativeGraphLayout {
  const options: CollapseOptions = "has" in input ? { groups: new Map([...input].map(id => [id, "expanded" as const])) } : input;
  const groups: InactiveGroup[] = [];
  const viewport = Math.max(240, Math.floor(viewportWidth || 360));
  const ownership = buildOwnershipIndex(model);
  const agents = new Map(model.nodes.map(node => [node.id, node]));
  const hosts = new Map(model.hosts.map(host => [host.id, host]));
  const projects = new Map(model.projects.map(project => [project.id, project]));
  const logical = logicalProjects(model);
  const groupedIds = new Set(logical.flatMap(group => group.members.map(member => member.id)));
  const workspaces = new Map(model.workspaces.map(workspace => [workspace.id, workspace]));
  const unknownWorkspaces = model.workspaces.filter(workspace => !ownership.projectByNode.has(workspace.id)).sort(byId);
  const orphans = model.nodes.filter(node => !node.workspaceId || !workspaces.has(node.workspaceId)).sort(byId);
  const unassignedHosts = new Set([...unknownWorkspaces.map(workspace => workspace.hostId), ...orphans.map(node => node.hostId)]);
  const requestedUnassignedHost = requested?.kind === "unassigned" ? hostForDisplayId(requested.id) : undefined;
  const valid = !requested || requested.kind === "logical-project" && logical.some(group => group.id === requested.id) || requested.kind === "project" && projects.has(requested.id)
    || requested.kind === "workspace" && workspaces.has(requested.id)
    || requested.kind === "unassigned" && !!requestedUnassignedHost && unassignedHosts.has(requestedUnassignedHost);
  const focus = valid ? requested : null;
  const projectDefinition = (id: string): Definition => {
    const project = projects.get(id)!;
    return { id, hostId: project.hostId, kind: "project", label: groupedIds.has(id) ? projectMemberLabel(model, project) : project.name, detail: memberCoverage(model, project), iconUrl: project.iconUrl, projectId: id,
      activityIds: model.nodes.filter(node => ownership.projectByNode.get(node.id) === id).map(node => node.id).sort() };
  };
  const logicalDefinition = (id: string): Definition => {
    const group = logical.find(group => group.id === id)!;
    return { id, hostId: "", kind: "logical-project", label: group.name,
      detail: logicalProjectDetail(model, group), activityIds: group.members.flatMap(member => projectDefinition(member.id).activityIds) };
  };
  const unassignedDefinition = (hostId: string): Definition => ({ id: unassignedScopeId(hostId), hostId, kind: "unassigned",
    label: unassignedHosts.size > 1 ? `${hosts.get(hostId)?.label ?? hostId} · Unassigned` : "Unassigned",
    activityIds: model.nodes.filter(node => node.hostId === hostId && !ownership.projectByNode.has(node.id)).map(node => node.id).sort() });
  const workspaceDefinition = (id: string, parentId: string): Definition => {
    const workspace = workspaces.get(id)!;
    return { id, hostId: workspace.hostId, kind: "workspace", label: workspace.name, workspaceId: id, parentId, projectId: ownership.projectByNode.get(id),
      activityIds: model.nodes.filter(node => node.workspaceId === id).map(node => node.id).sort() };
  };
  const agentTrees = (parent: Definition, candidates: readonly OverviewNode[]): TreeEntry[] => {
    const included = new Set(candidates.map(node => node.id));
    const children = new Map<string, OverviewNode[]>();
    for (const node of candidates.slice().sort(byId)) {
      const owner = ownership.parentByNode.get(node.id);
      const parentId = owner && included.has(owner) ? owner : parent.id;
      children.set(parentId, [...(children.get(parentId) ?? []), node]);
    }
    const collect = (id: string, visited = new Set<string>()): string[] => {
      if (visited.has(id)) return [];
      visited.add(id); return [id, ...(children.get(id) ?? []).flatMap(child => collect(child.id, visited))];
    };
    const parents = new Map([...children].flatMap(([owner, values]) => values.map(node => [node.id, owner] as const)));
    const collapsed = inactiveGroups(model, parents, options);
    groups.push(...collapsed.groups);
    const byParent = new Map(collapsed.groups.map(group => [group.parentId, group]));
    const visited = new Set<string>();
    const visit = (owner: Definition): TreeEntry[] => {
      const siblings = children.get(owner.id) ?? [];
      const result: TreeEntry[] = [];
      for (const child of siblings) {
        if (visited.has(child.id) || collapsed.hidden.has(child.id)) continue;
        visited.add(child.id);
        const definition: Definition = { id: child.id, hostId: child.hostId, kind: child.kind, label: child.label, parentId: owner.id,
          role: agentRole(child.id, ownership, agents), inactiveGroup: byParent.get(child.id),
          projectId: owner.projectId, workspaceId: child.workspaceId ?? undefined, activityIds: collect(child.id).sort() };
        result.push({ definition, children: visit(definition) });
      }
      const group = byParent.get(owner.id);
      if (group && !group.expanded) result.push({ definition: { id: group.id, hostId: owner.hostId, kind: "completed-group", label: `${group.memberIds.length} inactive`, parentId: owner.id,
        projectId: owner.projectId, workspaceId: owner.workspaceId, memberIds: group.memberIds, inactiveGroup: group, activityIds: group.memberIds }, children: [] });
      return result.sort((a, b) => a.definition.id.localeCompare(b.definition.id));
    };
    return visit(parent);
  };

  if (!focus) {
    const definitions = [...logical.map(group => logicalDefinition(group.id)), ...model.projects.filter(project => !groupedIds.has(project.id)).sort(byId).map(project => projectDefinition(project.id))];
    for (const hostId of [...unassignedHosts].sort()) definitions.push(unassignedDefinition(hostId));
    const columns = Math.max(1, Math.min(4, Math.floor(viewport / 172)));
    const cell = viewport / columns;
    const nodes = definitions.map((definition, index) => positioned(definition, cell * (index % columns + 0.5), 24 + Math.floor(index / columns) * 174));
    return { width: viewport, height: Math.max(210, 30 + Math.ceil(definitions.length / columns) * 174), focus, nodes, groups, edges: [] };
  }

  if (focus.kind === "logical-project") {
    const group = logical.find(group => group.id === focus.id)!;
    const root = positioned(logicalDefinition(group.id), viewport / 2, 22);
    const columns = viewport >= 344 ? 2 : 1;
    const nodes = [root, ...group.members.map((member, index) => positioned({ ...projectDefinition(member.id), parentId: root.id },
      viewport / columns * (index % columns + 0.5), 218 + Math.floor(index / columns) * 174))];
    const edges = nodes.slice(1).map((child, index) => {
      const right = columns === 2 && index % columns === 1, rail = right ? viewport - 6 : 6;
      const from = { x: root.body.x + (right ? root.body.width : 0), y: root.body.y + root.body.height / 2 };
      const to = { x: child.body.x + (right ? child.body.width : 0), y: child.body.y + child.body.height / 2 };
      return { id: `${root.id}>${child.id}`, source: root.id, target: child.id,
        points: [from, { x: rail, y: from.y }, { x: rail, y: to.y }, to] };
    });
    return { focus, nodes, edges, groups, width: viewport, height: Math.max(...nodes.map(node => node.bounds.y + node.bounds.height + 24)) };
  }
  const projectId = focus.kind === "project" ? focus.id : focus.kind === "workspace" ? ownership.projectByNode.get(focus.id) : undefined;
  const focusHost = focus.kind === "unassigned" ? hostForDisplayId(focus.id)
    : focus.kind === "workspace" ? workspaces.get(focus.id)?.hostId : undefined;
  const definition = projectId ? projectDefinition(projectId) : unassignedDefinition(focusHost!);
  if (focus.kind === "project") {
    const selected = model.workspaces.filter(workspace => ownership.projectByNode.get(workspace.id) === focus.id).sort(byId);
    const columns = viewport >= 344 ? 2 : 1;
    const contentWidth = Math.max(viewport, columns * 172 + 16);
    const root = positioned(definition, contentWidth / 2, 22);
    const cell = contentWidth / columns;
    const nodes = [root, ...selected.map((workspace, index) => positioned(workspaceDefinition(workspace.id, root.id), cell * (index % columns + 0.5), 218 + Math.floor(index / columns) * 108))];
    const edges = nodes.slice(1).map((child, index): NativeGraphEdge => {
      const right = columns === 2 && index % columns === 1;
      const rail = right ? contentWidth - 6 : 6;
      const from = { x: root.body.x + (right ? root.body.width : 0), y: root.body.y + root.body.height / 2 };
      const to = { x: child.body.x + (right ? child.body.width : 0), y: child.body.y + child.body.height / 2 };
      return { id: `${root.id}>${child.id}`, source: root.id, target: child.id,
        points: [from, { x: rail, y: from.y }, { x: rail, y: to.y }, to] };
    });
    return { focus, nodes, groups, edges, width: contentWidth, height: Math.max(240, ...nodes.map(node => node.bounds.y + node.bounds.height + 24)) };
  }

  const root: TreeEntry = { definition, children: [] };
  if (focus.kind === "workspace") {
    const workspace = workspaceDefinition(focus.id, definition.id);
    root.children.push({ definition: workspace, children: agentTrees(workspace, model.nodes.filter(node => node.workspaceId === focus.id)) });
  } else {
    root.children.push(...unknownWorkspaces.filter(workspace => workspace.hostId === definition.hostId).map(workspace => ({ definition: workspaceDefinition(workspace.id, definition.id), children: [] })),
      ...agentTrees(definition, orphans.filter(node => node.hostId === definition.hostId)));
    root.children.sort((a, b) => a.definition.id.localeCompare(b.definition.id));
  }
  const spans = new Map<string, number>(), heights: number[] = [];
  const measure = (entry: TreeEntry, depth: number): number => {
    const { definition } = entry;
    const metric = footprint(definition.kind, definition.role, definition.inactiveGroup?.expanded ? definition.inactiveGroup.memberIds.length : undefined);
    heights[depth] = Math.max(heights[depth] ?? 0, metric.bounds.height);
    const span = Math.max(180, metric.bounds.width + 32, entry.children.reduce((total, child) => total + measure(child, depth + 1), 0));
    spans.set(entry.definition.id, span); return span;
  };
  const span = measure(root, 0), width = Math.max(viewport, span + 32);
  const levels = [22];
  heights.forEach((height, depth) => { levels[depth + 1] = levels[depth]! + height + 56; });
  const nodes: NativeGraphNode[] = [], edges: NativeGraphEdge[] = [];
  const place = (entry: TreeEntry, left: number, depth: number, parent?: NativeGraphNode) => {
    const node = positioned(entry.definition, left + spans.get(entry.definition.id)! / 2, levels[depth]!);
    nodes.push(node);
    if (parent) {
      const from = { x: parent.body.x + parent.body.width, y: parent.body.y + parent.body.height / 2 };
      const rail = parent.bounds.x + parent.bounds.width + 8;
      const lane = levels[depth]! - 28;
      const to = { x: node.body.x + node.body.width / 2, y: node.body.y };
      edges.push({ id: `${parent.id}>${node.id}`, source: parent.id, target: node.id,
        points: [from, { x: rail, y: from.y }, { x: rail, y: lane }, { x: to.x, y: lane }, to] });
    }
    let cursor = left;
    for (const child of entry.children) { place(child, cursor, depth + 1, node); cursor += spans.get(child.definition.id)!; }
  };
  place(root, (width - span) / 2, 0);
  return { focus, nodes, groups, edges, width, height: Math.max(280, ...nodes.map(node => node.bounds.y + node.bounds.height + 24)) };
}
