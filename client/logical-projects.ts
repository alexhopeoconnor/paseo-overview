import type { OverviewScope } from "../shared/presentation";
import type { OverviewModel, OverviewProject } from "../shared/model";
import { isHostAuthoritative } from "../shared/hosts";
import { logicalProjectGroups } from "./project-filter";

/** Presentation identity only: cannot be parsed as a host-qualified entity. */
export const logicalProjectId = (id: string): string => `logical-project/${encodeURIComponent(id)}`;
export interface LogicalProject {
  id: string;
  name: string;
  members: readonly OverviewProject[];
}
export function logicalProjects(model: Pick<OverviewModel, "projects">): readonly LogicalProject[] {
  const projects = new Map(model.projects.map(project => [project.id, project]));
  return logicalProjectGroups(model.projects).map(group => {
    const members = group.projectIds.map(id => projects.get(id)!).sort((a, b) => a.id.localeCompare(b.id));
    return { id: logicalProjectId(group.id), name: members[0]!.name, members };
  });
}
export function projectMemberLabel(model: OverviewModel, project: OverviewProject): string {
  return `${model.hosts.find(host => host.id === project.hostId)?.label ?? project.hostId} · ${project.name}`;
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
    counted(group.members.length, "host copy", "host copies"),
    counted(count(workspaces.length), "workspace"), counted(count(managed), "agent"),
    native ? counted(native, "subagent") : "", incomplete ? "partial / last known" : "",
  ].filter(Boolean).join(" · ");
}
export function memberCoverage(model: OverviewModel, project: OverviewProject): string {
  const host = model.hosts.find(host => host.id === project.hostId);
  if (!host) return "Host state unknown";
  if (host.connection === "disconnected") return "Offline · last known";
  if (host.freshness === "stale") return "Stale · last known";
  if (host.connection === "connecting" || !Object.values(host.readiness).every(Boolean) || host.freshness === "refreshing") return "Loading · partial";
  return counted(project.workspaceIds.length, "workspace");
}

/** Retain member-host provenance for focus across partial observations. */
export function logicalProjectScope(group: LogicalProject): NonNullable<OverviewScope> {
  return { kind: "logical-project", id: group.id, memberHostIds: group.members.map(member => member.hostId) };
}
/** Missing members during an initial/partial snapshot are not a confirmed unlink. */
export function logicalScopeRemoved(model: OverviewModel, id: string, memberHostIds?: readonly string[]): boolean {
  return !logicalProjects(model).some(group => group.id === id)
    && model.hosts.length > 0 && (memberHostIds ?? model.hosts.map(host => host.id)).every(id => !model.hosts.some(host => host.id === id) || isHostAuthoritative(model, id));
}
