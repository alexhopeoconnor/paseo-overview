import type { OverviewModel, OverviewWorkspace } from "../shared/model";
import type { OverviewScope } from "../shared/presentation";
import { unassignedScopeId } from "../shared/presentation";
import { buildOwnershipIndex } from "./normalize";
import { hostLabel, logicalProjects, logicalProjectScope, type LogicalProject } from "./logical-projects";

export interface SearchResult {
  id: string;
  kind: "project" | "workspace" | "agent";
  title: string;
  context: string;
  scope: OverviewScope;
  selectedId: string | null;
}

const fold = (value: string) => value.normalize("NFKC").toLowerCase();

export function searchRank(
  title: string,
  context: readonly string[],
  query: string,
): number | null {
  const needle = fold(query.trim());
  if (!needle) return null;
  const name = fold(title);
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  return context.some(value => fold(value).includes(needle)) ? 3 : null;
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

function uniqueText(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

interface Candidate {
  result: SearchResult;
  rank: number;
}

export function searchEntities(
  input: OverviewModel,
  query: string,
  limit = 100,
): SearchResult[] {
  const needle = fold(query.trim());
  if (!needle) return [];
  const projects = uniqueById(input.projects);
  const workspaces = uniqueById(input.workspaces);
  const nodes = uniqueById(input.nodes);
  const model: OverviewModel = { ...input, projects, workspaces, nodes };
  const ownership = buildOwnershipIndex(model);
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const projectById = new Map(projects.map(project => [project.id, project]));
  const workspaceById = new Map(workspaces.map(workspace => [workspace.id, workspace]));
  const groups: readonly LogicalProject[] = logicalProjects(model);
  const groupByMember = new Map<string, LogicalProject>();
  for (const group of groups) for (const member of group.members) groupByMember.set(member.id, group);

  const candidates: Candidate[] = [];
  const consider = (
    result: SearchResult,
    searchableContext: readonly (string | null | undefined)[],
  ) => {
    const rank = searchRank(result.title, uniqueText(searchableContext), query);
    if (rank !== null) candidates.push({ result, rank });
  };

  for (const group of groups) {
    const hostLabels = uniqueText(group.members.map(member => hostLabel(model, member.hostId)))
      .sort((left, right) => left.localeCompare(right));
    const aliases = uniqueText(group.members.map(member => member.name).filter(name => name !== group.name))
      .sort((left, right) => left.localeCompare(right));
    const result: SearchResult = {
      id: group.id,
      kind: "project",
      title: group.name,
      context: `Logical project · ${hostLabels.join(", ")}${aliases.length ? ` · ${aliases.join(", ")}` : ""}`,
      scope: logicalProjectScope(group),
      selectedId: null,
    };
    consider(result, [
      ...hostLabels,
      ...group.members.flatMap(member => [
        member.name,
        member.id,
        member.projectId,
        hostLabel(model, member.hostId),
        `${member.name} · ${hostLabel(model, member.hostId)}`,
      ]),
      group.id,
    ]);
  }

  for (const project of projects) {
    if (groupByMember.has(project.id)) continue;
    const label = hostLabel(model, project.hostId);
    const result: SearchResult = {
      id: project.id,
      kind: "project",
      title: project.name,
      context: `Project · ${label} · ${project.id}`,
      scope: { kind: "project", id: project.id },
      selectedId: null,
    };
    consider(result, [project.id, project.projectId, project.hostId, label]);
  }

  const ownerName = (projectId: string | undefined, fallback: string): string => {
    if (!projectId) return "Unassigned";
    const group = groupByMember.get(projectId);
    if (group) return group.name;
    return projectById.get(projectId)?.name ?? fallback;
  };

  for (const workspace of workspaces) {
    const projectId = ownership.projectByNode.get(workspace.id);
    const rootName = ownerName(projectId, workspace.projectName);
    const label = hostLabel(model, workspace.hostId);
    const result: SearchResult = {
      id: workspace.id,
      kind: "workspace",
      title: workspace.name,
      context: `${rootName} · ${label}`,
      scope: { kind: "workspace", id: workspace.id },
      selectedId: null,
    };
    consider(result, [
      rootName,
      label,
      workspace.hostId,
      workspace.projectName,
      workspace.id,
    ]);
  }

  for (const node of nodes) {
    const workspace: OverviewWorkspace | undefined = node.workspaceId ? workspaceById.get(node.workspaceId) : undefined;
    const projectId = ownership.projectByNode.get(node.id);
    const rootName = ownerName(projectId, workspace?.projectName ?? "Unknown project");
    const label = hostLabel(model, node.hostId);
    const parent = node.parentId ? nodeById.get(node.parentId) : undefined;
    const path = [workspace?.name, rootName, label].filter(Boolean).join(" · ");
    const context = node.kind === "provider-subagent"
      ? `${parent ? `Subagent of ${parent.label}` : "Subagent"} · ${path}`
      : path;
    const result: SearchResult = {
      id: node.id,
      kind: "agent",
      title: node.label,
      context,
      scope: workspace ? { kind: "workspace", id: workspace.id } : { kind: "unassigned", id: unassignedScopeId(node.hostId) },
      selectedId: node.id,
    };
    consider(result, [
      label,
      node.hostId,
      workspace?.name,
      workspace?.projectName,
      rootName,
      node.id,
      node.managedAgentId,
      node.providerSubagentId,
    ]);
  }

  candidates.sort((left, right) =>
    left.rank - right.rank
    || left.result.id.localeCompare(right.result.id)
    || left.result.kind.localeCompare(right.result.kind)
    || left.result.title.localeCompare(right.result.title));
  const bounded = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 100;
  return candidates.slice(0, bounded).map(candidate => candidate.result);
}
