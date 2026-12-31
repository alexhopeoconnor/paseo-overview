import type {
  AttentionReason,
  ObservationFreshness,
  OverviewModel,
  OverviewNode,
  OverviewProject,
  OverviewState,
  OverviewWorkspace,
} from "../shared/model";
import type { OverviewScope, TaskFilter } from "../shared/presentation";
import { unassignedScopeId } from "../shared/presentation";
import { hostForDisplayId, isHostAuthoritative } from "../shared/hosts";
import { buildOwnershipIndex } from "./normalize";
import { counted, hostLabel, logicalProjects, logicalProjectScope, memberIssue, type LogicalProject } from "./logical-projects";
import { archiveOperationLabel, hasError, needsInput, statusLabel, unreadFinished } from "./status";

export interface OperationHostCoverage {
  hostId: string;
  hostLabel: string;
  current: boolean;
  issue?: string;
}

export interface OperationCoverage {
  complete: boolean;
  hosts: readonly OperationHostCoverage[];
  unknownRosterIds: readonly string[];
  issues: readonly string[];
  label: string;
}

export interface OperationCounts {
  nodes: number;
  managed: number;
  native: number;
  current: number;
  lastKnown: number;
  errors: number;
  needsInput: number;
  working: number;
  waiting: number;
  unread: number;
  idle: number;
  finished: number;
  closed: number;
  canceled: number;
  unknown: number;
  unknownRosters: number;
}

export interface OperationProjectMember {
  id: string;
  hostId: string;
  hostLabel: string;
  name: string;
  issue?: string;
  workspaceCount: number;
}

export interface OperationProject {
  id: string;
  kind: "logical-project" | "project" | "unassigned";
  name: string;
  iconUrl?: string;
  scope: NonNullable<OverviewScope>;
  hostIds: readonly string[];
  hostLabels: readonly string[];
  hostCount: number;
  workspaceIds: readonly string[];
  workspaceCount: number;
  nodeIds: readonly string[];
  counts: OperationCounts;
  coverage: OperationCoverage;
  coverageLabel: string;
  hostAndWorkspaceSummary: string;
  statusSummary: string;
  accessibleSummary: string;
  members: readonly OperationProjectMember[];
}

export interface OperationWorkspace {
  id: string;
  hostId: string;
  hostLabel: string;
  name: string;
  projectName: string;
  projectScope: NonNullable<OverviewScope>;
  projectMemberId: string | null;
  unassigned: boolean;
  scope: NonNullable<OverviewScope>;
  iconUrl?: string;
  nodeIds: readonly string[];
  counts: OperationCounts;
  coverage: OperationCoverage;
  coverageLabel: string;
  statusSummary: string;
  accessibleSummary: string;
}

export interface OperationRow {
  id: string;
  kind: "agent" | "provider-subagent";
  label: string;
  node: OverviewNode;
  status: OverviewState;
  statusLabel: string;
  freshness: ObservationFreshness;
  lastKnown: boolean;
  attention: boolean;
  attentionReason: AttentionReason;
  urgent: boolean;
  rosterIssue?: string;
  archiveLabel?: string;
  hostId: string;
  hostLabel: string;
  workspaceId: string | null;
  workspaceName: string | null;
  projectName: string;
  projectScope: NonNullable<OverviewScope>;
  scope: NonNullable<OverviewScope>;
  parentId: string | null;
  parentLabel: string | null;
  delegationParentId: string | null;
  delegationParentLabel: string | null;
}

export interface OperationsProjection {
  scope: OverviewScope;
  filter: TaskFilter;
  selectedId: string | null;
  projects: readonly OperationProject[];
  workspaces: readonly OperationWorkspace[];
  rows: readonly OperationRow[];
  /** Full selected catalogue, retained for inspection outside the task filter. */
  allRowsById: ReadonlyMap<string, OperationRow>;
  selectedOutsideFilter: OperationRow | null;
  counts: OperationCounts;
  coverage: OperationCoverage;
  coverageLabel: string;
  statusSummary: string;
  filteredCount: number;
}

/** Selection does not change ownership, coverage, ordering or project summaries. */
export function selectOperations(projection: OperationsProjection, selectedId: string | null): OperationsProjection {
  if (projection.selectedId === selectedId) return projection;
  const selected = selectedId ? projection.allRowsById.get(selectedId) : undefined;
  return {
    ...projection,
    selectedId,
    selectedOutsideFilter: selected && !projection.rows.some(row => row.id === selectedId) ? selected : null,
  };
}

/** Matching catalogue totals stay filter-independent so Cards can show matches alongside known totals. */
export function operationFilterCount(counts: OperationCounts, filter: TaskFilter): number {
  switch (filter) {
    case "all": return counts.nodes;
    case "errors": return counts.errors;
    case "needs-input": return counts.needsInput;
    case "working": return counts.working;
    case "waiting": return counts.waiting;
    case "unread": return counts.unread;
  }
}

/** Status-filter precedence mirrors the plan: errors win, then permission, then runtime state. */
export function matchesTaskFilter(node: OverviewNode, filter: TaskFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "errors": return hasError(node);
    case "needs-input": return !hasError(node) && needsInput(node);
    case "working": return !hasError(node) && !needsInput(node) && node.state === "working";
    case "waiting": return !hasError(node) && !needsInput(node) && node.state === "waiting";
    case "unread": return unreadFinished(node);
  }
}

function uniqueById<T extends { id: string }>(values: readonly T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const value of values) {
    if (seen.has(value.id)) continue;
    seen.add(value.id);
    result.push(value);
  }
  return result;
}

function sortedIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort((left, right) => left.localeCompare(right));
}

function emptyCounts(): OperationCounts {
  return {
    nodes: 0, managed: 0, native: 0, current: 0, lastKnown: 0,
    errors: 0, needsInput: 0, working: 0, waiting: 0, unread: 0,
    idle: 0, finished: 0, closed: 0, canceled: 0, unknown: 0,
    unknownRosters: 0,
  };
}

function nodeFreshness(node: OverviewNode): ObservationFreshness {
  return node.freshness ?? "current";
}

/** Explicit unloaded/unknown/not-current native rosters cannot assert a zero. */
function rosterIssue(node: OverviewNode): string | undefined {
  if (node.kind !== "agent") return undefined;
  if (node.rosterAvailability === "unknown") return "Native roster unknown";
  if (node.rosterAvailability === "not_resident") return "Native roster not loaded";
  if (node.rosterFreshness === "stale") return "Native roster last known";
  if (node.rosterFreshness === "refreshing") return "Native roster updating";
  if (node.rosterFreshness && node.rosterFreshness !== "current") return "Native roster not current";
  return undefined;
}

function countNodes(nodes: readonly OverviewNode[]): OperationCounts {
  const counts = emptyCounts();
  for (const node of nodes) {
    counts.nodes++;
    if (node.kind === "agent") {
      counts.managed++;
      if (rosterIssue(node)) counts.unknownRosters++;
    } else {
      counts.native++;
    }
    if (nodeFreshness(node) === "current") counts.current++;
    else counts.lastKnown++;
    if (node.state === "idle") counts.idle++;
    else if (node.state === "finished") counts.finished++;
    else if (node.state === "closed") counts.closed++;
    else if (node.state === "canceled") counts.canceled++;
    else if (node.state === "unknown") counts.unknown++;
    if (matchesTaskFilter(node, "errors")) counts.errors++;
    if (matchesTaskFilter(node, "needs-input")) counts.needsInput++;
    if (matchesTaskFilter(node, "working")) counts.working++;
    if (matchesTaskFilter(node, "waiting")) counts.waiting++;
    if (matchesTaskFilter(node, "unread")) counts.unread++;
  }
  return counts;
}

function coverageFor(
  model: OverviewModel,
  hostIds: Iterable<string>,
  nodes: readonly OverviewNode[],
): OperationCoverage {
  const hosts: OperationHostCoverage[] = sortedIds(hostIds).map(hostId => {
    const current = isHostAuthoritative(model, hostId);
    const issue = current ? undefined : memberIssue(model, hostId) ?? "Host state unknown";
    return {
      hostId,
      hostLabel: hostLabel(model, hostId),
      current,
      ...(issue ? { issue } : {}),
    };
  });
  const issues: string[] = [];
  const addIssue = (issue: string | undefined) => {
    if (issue && !issues.includes(issue)) issues.push(issue);
  };
  for (const host of hosts) addIssue(host.issue);
  const unknownRosterIds: string[] = [];
  for (const node of [...nodes].sort((left, right) => left.id.localeCompare(right.id))) {
    const issue = rosterIssue(node);
    if (issue) {
      unknownRosterIds.push(node.id);
      addIssue(issue);
    }
  }
  return {
    complete: issues.length === 0,
    hosts,
    unknownRosterIds,
    issues,
    label: issues.length ? issues.join("; ") : "Current",
  };
}

function statusSummaryFor(counts: OperationCounts): string {
  const parts: string[] = [];
  if (counts.errors) parts.push(counted(counts.errors, "error"));
  if (counts.needsInput) parts.push(`${counts.needsInput} needs input`);
  if (counts.working) parts.push(`${counts.working} working`);
  if (counts.waiting) parts.push(`${counts.waiting} waiting`);
  if (counts.unread) parts.push(`${counts.unread} unread`);
  if (counts.unknown) parts.push(`${counts.unknown} status unavailable`);
  const summary = parts.length ? parts.join(" · ") : counts.nodes ? "No active work observed" : "No known agents";
  return counts.lastKnown ? `${summary} · ${counts.lastKnown} last known` : summary;
}

function hostAndWorkspaceSummary(hostIds: readonly string[], hostLabels: readonly string[], workspaceCount: number): string {
  return [
    counted(hostIds.length, "host"),
    counted(workspaceCount, "workspace"),
    hostLabels.join(", "),
  ].filter(Boolean).join(" · ");
}

function taskPriority(node: OverviewNode): number {
  if (hasError(node)) return 0;
  if (needsInput(node)) return 1;
  if (unreadFinished(node)) return 2;
  if (node.state === "working" || node.state === "waiting") return 3;
  return 4;
}

function initialNodeOrder(left: OverviewNode, right: OverviewNode): number {
  return taskPriority(left) - taskPriority(right) || left.id.localeCompare(right.id);
}

/** Initial display is urgent-first; later projections keep prior relative order. */
function orderNodes(nodes: readonly OverviewNode[], previousIds?: readonly string[]): OverviewNode[] {
  if (previousIds === undefined) return [...nodes].sort(initialNodeOrder);
  const position = new Map<string, number>();
  previousIds.forEach((id, index) => {
    if (!position.has(id)) position.set(id, index);
  });
  const retained: OverviewNode[] = [];
  const added: OverviewNode[] = [];
  for (const node of nodes) (position.has(node.id) ? retained : added).push(node);
  retained.sort((left, right) => position.get(left.id)! - position.get(right.id)!);
  added.sort(initialNodeOrder);
  return [...retained, ...added];
}

interface RootOwner {
  scope: NonNullable<OverviewScope>;
  name: string;
}

export function buildOperations(
  input: OverviewModel,
  scope: OverviewScope,
  filter: TaskFilter,
  selectedId: string | null,
  previousIds?: readonly string[],
): OperationsProjection {
  const projectsInput = uniqueById(input.projects);
  const workspacesInput = uniqueById(input.workspaces);
  const nodes = uniqueById(input.nodes);
  const hostsInput = uniqueById(input.hosts);
  const model: OverviewModel = {
    ...input,
    hosts: hostsInput,
    projects: projectsInput,
    workspaces: workspacesInput,
    nodes,
  };
  const ownership = buildOwnershipIndex(model);
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const workspaceById = new Map(workspacesInput.map(workspace => [workspace.id, workspace]));
  const groups: readonly LogicalProject[] = logicalProjects(model);
  const groupByMember = new Map<string, LogicalProject>();
  for (const group of groups) for (const member of group.members) groupByMember.set(member.id, group);

  const ownerByProjectId = new Map<string, RootOwner>();
  for (const group of groups) {
    const owner: RootOwner = { scope: logicalProjectScope(group), name: group.name };
    for (const member of group.members) ownerByProjectId.set(member.id, owner);
  }
  for (const project of projectsInput) {
    if (groupByMember.has(project.id)) continue;
    ownerByProjectId.set(project.id, { scope: { kind: "project", id: project.id }, name: project.name });
  }

  const ownerForNode = (node: OverviewNode): RootOwner => {
    const projectId = ownership.projectByNode.get(node.id);
    const owner = projectId ? ownerByProjectId.get(projectId) : undefined;
    return owner ?? {
      scope: { kind: "unassigned", id: unassignedScopeId(node.hostId) },
      name: "Unassigned",
    };
  };

  const ownerForWorkspace = (workspace: OverviewWorkspace): RootOwner & { projectMemberId: string | null } => {
    const projectId = ownership.projectByNode.get(workspace.id) ?? null;
    const owner = projectId ? ownerByProjectId.get(projectId) : undefined;
    return owner
      ? { ...owner, projectMemberId: projectId }
      : {
        scope: { kind: "unassigned", id: unassignedScopeId(workspace.hostId) },
        name: "Unassigned",
        projectMemberId: null,
      };
  };

  const unassignedHosts = new Set<string>();
  for (const workspace of workspacesInput) {
    if (!ownership.projectByNode.has(workspace.id)) unassignedHosts.add(workspace.hostId);
  }
  for (const node of nodes) {
    if (!ownership.projectByNode.has(node.id)) unassignedHosts.add(node.hostId);
  }

  const workspacesForMember = (memberId: string): string[] => sortedIds(
    workspacesInput
      .filter(workspace => ownership.projectByNode.get(workspace.id) === memberId)
      .map(workspace => workspace.id),
  );
  const nodesForProjectIds = (memberIds: ReadonlySet<string>): OverviewNode[] => nodes.filter(node => {
    const owner = ownership.projectByNode.get(node.id);
    return owner !== undefined && memberIds.has(owner);
  });

  const makeProjectCard = (
    kind: OperationProject["kind"],
    id: string,
    name: string,
    iconUrl: string | undefined,
    cardScope: NonNullable<OverviewScope>,
    memberProjects: readonly OverviewProject[],
    memberIds: ReadonlySet<string>,
    extraWorkspaceIds: readonly string[],
    extraNodeIds: readonly string[],
  ): OperationProject => {
    const ownedWorkspaces = workspacesInput.filter(workspace => memberIds.has(ownership.projectByNode.get(workspace.id) ?? ""));
    const ownedNodes = memberProjects.length === 0
      ? extraNodeIds.map(nodeId => nodeById.get(nodeId)).filter((node): node is OverviewNode => !!node)
      : nodesForProjectIds(memberIds);
    const workspaceIds = sortedIds([
      ...ownedWorkspaces.map(workspace => workspace.id),
      ...extraWorkspaceIds,
    ]);
    const nodeIds = sortedIds([
      ...ownedNodes.map(node => node.id),
      ...extraNodeIds,
    ]);
    const hostIds = sortedIds([
      ...memberProjects.map(project => project.hostId),
      ...ownedWorkspaces.map(workspace => workspace.hostId),
      ...ownedNodes.map(node => node.hostId),
      ...extraWorkspaceIds.map(workspaceId => workspaceById.get(workspaceId)?.hostId ?? "").filter(Boolean),
      ...extraNodeIds.map(nodeId => nodeById.get(nodeId)?.hostId ?? "").filter(Boolean),
    ]);
    const hostLabels = hostIds.map(hostId => hostLabel(model, hostId));
    const counts = countNodes(ownedNodes);
    const coverage = coverageFor(model, hostIds, ownedNodes);
    const statusSummary = statusSummaryFor(counts);
    const summary = hostAndWorkspaceSummary(hostIds, hostLabels, workspaceIds.length);
    const members: OperationProjectMember[] = memberProjects
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(member => {
        const issue = memberIssue(model, member.hostId);
        return {
          id: member.id,
          hostId: member.hostId,
          hostLabel: hostLabel(model, member.hostId),
          name: member.name,
          ...(issue ? { issue } : {}),
          workspaceCount: workspacesForMember(member.id).length,
        };
      });
    return {
      id,
      kind,
      name,
      ...(iconUrl ? { iconUrl } : {}),
      scope: cardScope,
      hostIds,
      hostLabels,
      hostCount: hostIds.length,
      workspaceIds,
      workspaceCount: workspaceIds.length,
      nodeIds,
      counts,
      coverage,
      coverageLabel: coverage.label,
      hostAndWorkspaceSummary: summary,
      statusSummary,
      accessibleSummary: `${name}. ${summary}. ${counts.nodes} known agents. ${statusSummary}. ${coverage.label}`,
      members,
    };
  };

  const projectionProjects: OperationProject[] = [];
  for (const group of groups) {
    const memberIds = new Set(group.members.map(member => member.id));
    projectionProjects.push(makeProjectCard(
      "logical-project",
      group.id,
      group.name,
      group.iconUrl,
      logicalProjectScope(group),
      group.members,
      memberIds,
      [],
      [],
    ));
  }
  for (const project of projectsInput) {
    if (groupByMember.has(project.id)) continue;
    projectionProjects.push(makeProjectCard(
      "project",
      project.id,
      project.name,
      project.iconUrl,
      { kind: "project", id: project.id },
      [project],
      new Set([project.id]),
      [],
      [],
    ));
  }
  const sortedUnassignedHosts = [...unassignedHosts].sort((left, right) => left.localeCompare(right));
  for (const hostId of sortedUnassignedHosts) {
    const cardId = unassignedScopeId(hostId);
    const name = sortedUnassignedHosts.length > 1 ? `Unassigned — ${hostLabel(model, hostId)}` : "Unassigned";
    const extraWorkspaceIds = sortedIds(
      workspacesInput
        .filter(workspace => workspace.hostId === hostId && !ownership.projectByNode.has(workspace.id))
        .map(workspace => workspace.id),
    );
    const extraNodeIds = sortedIds(
      nodes
        .filter(node => node.hostId === hostId && !ownership.projectByNode.has(node.id))
        .map(node => node.id),
    );
    projectionProjects.push(makeProjectCard(
      "unassigned",
      cardId,
      name,
      undefined,
      { kind: "unassigned", id: cardId },
      [],
      new Set(),
      extraWorkspaceIds,
      extraNodeIds,
    ));
  }
  projectionProjects.sort((left, right) => left.id.localeCompare(right.id));

  const projectionWorkspaces: OperationWorkspace[] = workspacesInput.map(workspace => {
    const owner = ownerForWorkspace(workspace);
    const workspaceNodes = nodes.filter(node => node.workspaceId === workspace.id);
    const nodeIds = sortedIds(workspaceNodes.map(node => node.id));
    const counts = countNodes(workspaceNodes);
    const hostIds = sortedIds([workspace.hostId, ...workspaceNodes.map(node => node.hostId)]);
    const coverage = coverageFor(model, hostIds, workspaceNodes);
    const statusSummary = statusSummaryFor(counts);
    const label = hostLabel(model, workspace.hostId);
    return {
      id: workspace.id,
      hostId: workspace.hostId,
      hostLabel: label,
      name: workspace.name,
      projectName: owner.name,
      projectScope: owner.scope,
      projectMemberId: owner.projectMemberId,
      unassigned: owner.projectMemberId === null,
      scope: { kind: "workspace", id: workspace.id },
      ...(workspace.iconUrl ? { iconUrl: workspace.iconUrl } : {}),
      nodeIds,
      counts,
      coverage,
      coverageLabel: coverage.label,
      statusSummary,
      accessibleSummary: `${workspace.name}. ${owner.name} · ${label}. ${counts.nodes} known agents. ${statusSummary}. ${coverage.label}`,
    };
  });
  projectionWorkspaces.sort((left, right) => left.id.localeCompare(right.id));

  const makeRow = (node: OverviewNode): OperationRow => {
    const workspace = node.workspaceId ? workspaceById.get(node.workspaceId) : undefined;
    const owner = ownerForNode(node);
    const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    const delegationParent = node.delegationParentId ? nodeById.get(node.delegationParentId) : undefined;
    const effectiveFreshness = nodeFreshness(node);
    const issue = rosterIssue(node);
    const archive = archiveOperationLabel(node.archiveOperation);
    return {
      id: node.id,
      kind: node.kind,
      label: node.label,
      node,
      status: node.state,
      statusLabel: statusLabel(node),
      freshness: effectiveFreshness,
      lastKnown: effectiveFreshness !== "current",
      attention: node.attention,
      attentionReason: node.attentionReason ?? null,
      urgent: hasError(node) || needsInput(node),
      ...(issue ? { rosterIssue: issue } : {}),
      ...(archive ? { archiveLabel: archive } : {}),
      hostId: node.hostId,
      hostLabel: hostLabel(model, node.hostId),
      workspaceId: workspace?.id ?? null,
      workspaceName: workspace?.name ?? null,
      projectName: owner.name,
      projectScope: owner.scope,
      scope: workspace ? { kind: "workspace", id: workspace.id } : { kind: "unassigned", id: unassignedScopeId(node.hostId) },
      parentId: node.parentId ?? null,
      parentLabel: parent?.label ?? null,
      delegationParentId: node.delegationParentId ?? null,
      delegationParentLabel: delegationParent?.label ?? null,
    };
  };

  let scopeNodes: readonly OverviewNode[];
  if (!scope) {
    scopeNodes = nodes;
  } else if (scope.kind === "logical-project") {
    const group = groups.find(item => item.id === scope.id);
    const memberIds = new Set(group?.members.map(member => member.id) ?? []);
    scopeNodes = group ? nodesForProjectIds(memberIds) : [];
  } else if (scope.kind === "project") {
    scopeNodes = nodes.filter(node => ownership.projectByNode.get(node.id) === scope.id);
  } else if (scope.kind === "workspace") {
    scopeNodes = nodes.filter(node => node.workspaceId === scope.id);
  } else {
    const hostId = hostForDisplayId(scope.id);
    scopeNodes = hostId
      ? nodes.filter(node => node.hostId === hostId && !ownership.projectByNode.has(node.id))
      : [];
  }

  const scopeHostIds = new Set<string>(scopeNodes.map(node => node.hostId));
  if (!scope) {
    for (const host of hostsInput) scopeHostIds.add(host.id);
    for (const project of projectsInput) scopeHostIds.add(project.hostId);
    for (const workspace of workspacesInput) scopeHostIds.add(workspace.hostId);
  } else if (scope.kind === "logical-project" || scope.kind === "project" || scope.kind === "unassigned") {
    const card = projectionProjects.find(item => item.scope.kind === scope.kind && item.scope.id === scope.id);
    if (card) for (const hostId of card.hostIds) scopeHostIds.add(hostId);
    if (scope.kind === "logical-project") for (const hostId of scope.memberHostIds ?? []) scopeHostIds.add(hostId);
    if (!card && (scope.kind === "project" || scope.kind === "unassigned")) {
      const hostId = hostForDisplayId(scope.id);
      if (hostId) scopeHostIds.add(hostId);
    }
  } else {
    const workspace = workspaceById.get(scope.id);
    if (workspace) scopeHostIds.add(workspace.hostId);
    else {
      const hostId = hostForDisplayId(scope.id);
      if (hostId) scopeHostIds.add(hostId);
    }
  }

  const counts = countNodes(scopeNodes);
  const coverage = coverageFor(model, scopeHostIds, scopeNodes);
  const statusSummary = statusSummaryFor(counts);
  const matching = scopeNodes.filter(node => matchesTaskFilter(node, filter));
  const allRowsById = new Map(nodes.map(node => [node.id, makeRow(node)]));
  const rows = orderNodes(matching, previousIds).map(node => allRowsById.get(node.id)!);
  const rowIds = new Set(rows.map(row => row.id));
  const selectedNode = selectedId ? nodeById.get(selectedId) : undefined;
  const selectedOutsideFilter = selectedNode && !rowIds.has(selectedNode.id) ? allRowsById.get(selectedNode.id)! : null;

  return {
    scope,
    filter,
    selectedId,
    projects: projectionProjects,
    workspaces: projectionWorkspaces,
    rows,
    allRowsById,
    selectedOutsideFilter,
    counts,
    coverage,
    coverageLabel: coverage.label,
    statusSummary,
    filteredCount: rows.length,
  };
}
