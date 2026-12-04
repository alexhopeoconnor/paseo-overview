import type { OverviewModel, OverviewNode } from "../shared/model";
import type { OverviewVisibility } from "../shared/settings";
import { unassignedScopeId } from "../shared/presentation";
import { hasError, needsInput } from "./status";
import { buildOwnershipIndex } from "./normalize";
import { routineGroupEligible, settledNode, semanticRoles, unreadFinished, type SemanticRole } from "./visibility";

export interface CollapseOptions {
  groups?: ReadonlyMap<string, "expanded" | "collapsed">;
  protectedIds?: ReadonlySet<string>;
  /** Omitted means the historical Classic policy. */
  visibility?: OverviewVisibility;
}

export interface InactiveStatusCounts {
  finished: number;
  idle: number;
  closed: number;
  canceled: number;
  unreadPrimaryCount: number;
  unreadSubagentCount: number;
}

export interface InactiveGroup extends InactiveStatusCounts {
  id: string;
  parentId: string;
  memberIds: readonly string[];
  expanded: boolean;
}

export interface InactiveGroups {
  groups: readonly InactiveGroup[];
  /** All original hidden members map to exactly one visible count node. */
  hidden: ReadonlyMap<string, string>;
}

export function inactiveGroupId(parentId: string): string {
  return `overview:inactive:${encodeURIComponent(parentId)}`;
}

export function collapseLabel(count: number): string {
  return `Collapse ${count}`;
}

export function inactiveStatusCounts(nodes: readonly OverviewNode[], roles?: ReadonlyMap<string, SemanticRole>): InactiveStatusCounts {
  const counts: InactiveStatusCounts = {
    finished: 0, idle: 0, closed: 0, canceled: 0, unreadPrimaryCount: 0, unreadSubagentCount: 0,
  };
  for (const node of nodes) {
    if (node.state === "finished" || node.state === "idle" || node.state === "closed" || node.state === "canceled") {
      counts[node.state]++;
    }
    if (!unreadFinished(node)) continue;
    const role = roles?.get(node.id) ?? (node.kind === "provider-subagent" || node.parentId ? "subordinate" : "primary");
    if (role === "subordinate") counts.unreadSubagentCount++;
    else if (role === "primary") counts.unreadPrimaryCount++;
  }
  return counts;
}

export function inactiveGroupSummary(counts: InactiveStatusCounts): string {
  const states = (["finished", "idle", "closed", "canceled"] as const)
    .filter(state => counts[state] > 0)
    .map(state => `${counts[state]} ${state}`);
  if (counts.unreadPrimaryCount > 0) states.push(`${counts.unreadPrimaryCount} unread primary`);
  if (counts.unreadSubagentCount > 0) states.push(`${counts.unreadSubagentCount} unread subagent`);
  return states.join(" · ");
}

export function inactiveGroupLabel(group: InactiveGroup): string {
  // Fixed-width summary nodes keep the historical foreground label; role
  // specific unread counts live in the group inspection/accessibility surfaces.
  return `${group.memberIds.length} inactive`;
}

export function quietAgent(node: OverviewNode): boolean {
  // A cached quiet state stays geometrically quiet during a passive refresh.
  // Status/coverage presentation still identifies its freshness separately.
  // Known live background work and recovery/archive progress are not quiet.
  // An absent background count remains unknown; null archive stays normal.
  return settledNode(node) && !node.attention && !hasError(node) && !needsInput(node) &&
    !(node.backgroundWork && node.backgroundWork.count > 0) && !node.archiveOperation;
}

/**
 * Classic is the historical subordinate-only, attention-excluding behavior.
 * Compact additionally folds settled routine work, including unread finished
 * results when the host policy allows it, and can fold direct workspace or
 * Unassigned agents. All returns no groups.
 */
export function inactiveGroups(
  model: OverviewModel,
  parents: ReadonlyMap<string, string>,
  options: CollapseOptions = {},
): InactiveGroups {
  const visibility = options.visibility;
  const mode = visibility?.mode ?? "classic";
  if (mode === "all") return { groups: [], hidden: new Map() };
  const compact = mode === "compact";

  const agents = new Map(model.nodes.map(node => [node.id, node]));
  const ownership = buildOwnershipIndex(model);
  const workspaceIds = new Set(model.workspaces.map(workspace => workspace.id));
  const unassignedIds = new Set(model.hosts.map(host => unassignedScopeId(host.id)));
  const scopeIds = new Set([...workspaceIds, ...unassignedIds]);
  const roles = semanticRoles(model.nodes, ownership, parents, scopeIds);
  const children = new Map<string, string[]>();
  for (const [child, parent] of parents) children.set(parent, [...children.get(parent) ?? [], child]);
  for (const ids of children.values()) ids.sort();
  const protectedIds = new Set(options.protectedIds);
  for (const edge of model.edges) if (edge.kind === "delegation") {
    protectedIds.add(edge.source); protectedIds.add(edge.target);
  }
  const isScopeParent = (id: string) => scopeIds.has(id);
  const groupWorkspaceAgents = compact && visibility?.groupWorkspaceAgents !== false;

  const eligible = new Map<string, readonly string[] | null>();
  const collecting = new Set<string>();
  function collect(id: string): readonly string[] | null {
    if (eligible.has(id)) return eligible.get(id)!;
    const node = agents.get(id);
    const role = roles.get(id) ?? "orphan";
    const allowed = node && !collecting.has(id) && !protectedIds.has(id) &&
      options.groups?.get(inactiveGroupId(id)) !== "expanded" &&
      (compact ? routineGroupEligible(node, role, visibility!) : quietAgent(node));
    if (!allowed) { eligible.set(id, null); return null; }
    collecting.add(id);
    const members = [id];
    for (const child of children.get(id) ?? []) {
      const descendants = collect(child);
      if (!descendants) { collecting.delete(id); eligible.set(id, null); return null; }
      members.push(...descendants);
    }
    collecting.delete(id); eligible.set(id, members); return members;
  }

  const groups: InactiveGroup[] = [], hidden = new Map<string, string>(), visited = new Set<string>();
  function visit(parent: string, suppressGrouping = false): void {
    if (visited.has(parent)) return;
    visited.add(parent);
    const descendants = children.get(parent) ?? [];
    const groupable = agents.has(parent) || (groupWorkspaceAgents && isScopeParent(parent));
    const members = groupable && !suppressGrouping ? descendants.flatMap(id => collect(id) ?? []).sort() : [];
    const minimum = compact ? 1 : 2;
    const grouped = new Set(members.length >= minimum ? members : []);
    let expanded = false;
    if (grouped.size) {
      const id = inactiveGroupId(parent);
      expanded = options.groups?.get(id) === "expanded";
      groups.push({ id, parentId: parent, memberIds: members, expanded,
        ...inactiveStatusCounts(members.map(id => agents.get(id)!), roles) });
      if (!expanded) for (const member of members) hidden.set(member, id);
    }
    for (const child of descendants) {
      if (!hidden.has(child)) visit(child, suppressGrouping || expanded && grouped.has(child));
    }
  }
  const roots = [...new Set([...parents.values()].filter(id => !parents.has(id)))].sort();
  for (const root of roots) visit(root);
  // Caller-normalized ownership is acyclic; tolerate isolated malformed fixtures too.
  for (const id of [...parents.keys()].sort()) if (!visited.has(id) && !hidden.has(id)) visit(id);
  groups.sort((left, right) => left.id.localeCompare(right.id));
  return { groups, hidden };
}
