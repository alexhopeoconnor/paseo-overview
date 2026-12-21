import type { OverviewScope } from "../shared/presentation";
import type { OverviewModel, OverviewProject } from "../shared/model";
import { isHostAuthoritative } from "../shared/hosts";
import { groupPresentation, logicalProjectGroups } from "./project-filter";

/** Presentation identity only: cannot be parsed as a host-qualified entity. */
export const logicalProjectId = (id: string): string => `logical-project/${encodeURIComponent(id)}`;
export interface LogicalProject {
  id: string;
  name: string;
  iconUrl?: string;
  members: readonly OverviewProject[];
}
export function logicalProjects(model: Pick<OverviewModel, "projects">): readonly LogicalProject[] {
  const projects = new Map(model.projects.map(project => [project.id, project]));
  return logicalProjectGroups(model.projects).map(group => {
    const members = group.projectIds.map(id => projects.get(id)!).sort((a, b) => a.id.localeCompare(b.id));
    return { id: logicalProjectId(group.id), ...groupPresentation(members), members };
  });
}
export function hostLabel(model: OverviewModel, hostId: string): string {
  const label = model.hosts.find(host => host.id === hostId)?.label;
  return label && !model.hosts.some(host => host.id !== hostId && host.label === label) ? label : hostId;
}
export function memberDetails(model: OverviewModel, group: LogicalProject): string {
  return group.members.map(member => [
    hostLabel(model, member.hostId), member.name !== group.name ? member.name : "", memberCoverage(model, member),
  ].filter(Boolean).join(" · ")).join("\n");
}
export function counted(value: number | "?", noun: string, plural = noun + "s"): string {
  return `${value} ${value === 1 ? noun : plural}`;
}
/** Known selected members only; the API does not advertise a global group roster. */
export function logicalProjectDetail(model: OverviewModel, group: LogicalProject): string {
  const ids = new Set(group.members.map(project => project.id));
  const workspaces = model.workspaces.filter(workspace => workspace.projectDisplayId && ids.has(workspace.projectDisplayId));
  const workspaceIds = new Set(workspaces.map(workspace => workspace.id));
  const agents = model.nodes.filter(node => node.workspaceId && workspaceIds.has(node.workspaceId));
  const incomplete = group.members.some(project => !isHostAuthoritative(model, project.hostId));
  const count = (value: number): number | "?" => incomplete && !value ? "?" : value;
  const managed = agents.filter(node => node.kind === "agent").length;
  const native = agents.length - managed;
  return [
    counted(group.members.length, "host"),
    counted(count(workspaces.length), "workspace"), counted(count(managed), "agent"),
    native ? counted(native, "subagent") : "", incomplete ? "partial / last known" : "",
  ].filter(Boolean).join(" · ");
}
export function memberCoverage(model: OverviewModel, project: OverviewProject): string {
  return memberIssue(model, project.hostId) ?? counted(project.workspaceIds.length, "workspace");
}
export function memberIssue(model: OverviewModel, hostId: string): string | undefined {
  const host = model.hosts.find(host => host.id === hostId);
  if (!host) return "Host state unknown";
  if (host.connection === "disconnected") return "Offline · last known";
  if (host.freshness === "stale") return "Stale · last known";
  if (host.connection === "connecting" || !Object.values(host.readiness).every(Boolean) || host.freshness === "refreshing") return "Loading · partial";
  return undefined;
}

/** Retain member-host provenance for focus across partial observations. */
export function logicalProjectScope(group: LogicalProject): NonNullable<OverviewScope> {
  return { kind: "logical-project", id: group.id, memberHostIds: group.members.map(member => member.hostId) };
}
/** Reconcile persisted or live project focus to its visible root without changing the selection. */
export function visibleScope(scope: OverviewScope, groups: readonly LogicalProject[]): OverviewScope {
  if (scope?.kind !== "project") return scope;
  const group = groups.find(group => group.members.some(member => member.id === scope.id));
  return group ? logicalProjectScope(group) : scope;
}
/** Missing members during an initial/partial snapshot are not a confirmed unlink. */
export function logicalScopeRemoved(model: OverviewModel, id: string, memberHostIds?: readonly string[]): boolean {
  return !logicalProjects(model).some(group => group.id === id)
    && model.hosts.length > 0 && (memberHostIds ?? model.hosts.map(host => host.id)).every(id => !model.hosts.some(host => host.id === id) || isHostAuthoritative(model, id));
}
