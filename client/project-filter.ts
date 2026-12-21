import type { OverviewEdge, OverviewEvent, OverviewModel, OverviewNode, OverviewProject, OverviewWorkspace } from "../shared/model";
import type { ProjectView } from "../shared/project-view";
import {
  canonicalProjectFilter, sameProjectFilter, unassignedScopeId, type ProjectFilter,
} from "../shared/presentation";
import { hostForDisplayId } from "../shared/hosts";
import { buildOwnershipIndex } from "./normalize";

const NO_PROJECTS: readonly OverviewProject[] = [];
const NO_WORKSPACES: readonly OverviewWorkspace[] = [];
const NO_NODES: readonly OverviewNode[] = [];
const NO_EDGES: readonly OverviewEdge[] = [];
const NO_EVENTS: readonly OverviewEvent[] = [];
const NO_UNAVAILABLE: readonly string[] = [];

/** A host-provided logical group. Member project IDs remain the only filter identity. */
export interface OverviewLogicalGroup {
  id: string;
  projectIds: readonly string[];
  hostIds: readonly string[];
}

/**
 * Projects sharing a valid logicalGroupId become one display group only when
 * one or more members are present. Conflicting same-host membership stays separate.
 */
export function logicalProjectGroups(projects: readonly OverviewProject[]): readonly OverviewLogicalGroup[] {
  const groups = new Map<string, { projectIds: string[]; hostIds: Set<string> }>();
  for (const project of projects) {
    const id = project.logicalGroupId;
    if (typeof id !== "string" || id.length === 0) continue;
    const group = groups.get(id) ?? { projectIds: [], hostIds: new Set<string>() };
    if (!group.projectIds.includes(project.id)) group.projectIds.push(project.id);
    group.hostIds.add(project.hostId);
    groups.set(id, group);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.hostIds.size === group.projectIds.length)
    .map(([id, group]) => ({ id, projectIds: group.projectIds, hostIds: [...group.hostIds].sort() }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

export function groupPresentation(members: readonly OverviewProject[]) {
  const ordered = [...members].sort((a, b) => a.id.localeCompare(b.id));
  return ordered[0]!.groupPresentation ?? {
    name: ordered[0]!.name, iconUrl: ordered.find(member => member.iconUrl)?.iconUrl,
  };
}

/** Preserve the full catalogue's grouping decision and visual identity across both filters. */
export function projectSubset(visible: readonly OverviewProject[], known: readonly OverviewProject[]) {
  const byId = new Map(known.map(project => [project.id, project]));
  const metadata = new Map(logicalProjectGroups(known).map(group => [
    group.id, groupPresentation(group.projectIds.map(id => byId.get(id)!)),
  ]));
  return visible.map(project => {
    if (!project.logicalGroupId) return project;
    const presentation = metadata.get(project.logicalGroupId);
    return presentation ? { ...project, groupPresentation: presentation }
      : { ...project, logicalGroupId: undefined, groupPresentation: undefined };
  });
}

/** The host of a per-host Unassigned scope ID, without decoding arbitrary text. */
export function unassignedProjectHost(id: string): string | undefined {
  const host = hostForDisplayId(id);
  return host !== undefined && unassignedScopeId(host) === id ? host : undefined;
}

function visibleEvents(events: readonly OverviewEvent[], visibleNodeIds: ReadonlySet<string>): {
  events: readonly OverviewEvent[]; suppressed: readonly OverviewEvent[];
} {
  const shown: OverviewEvent[] = [], hidden: OverviewEvent[] = [];
  for (const event of events) (visibleNodeIds.has(event.nodeId) ? shown : hidden).push(event);
  return {
    events: hidden.length ? shown : events,
    suppressed: hidden.length ? hidden : NO_EVENTS,
  };
}

/**
 * Project membership is decided against the complete catalogue first. This
 * keeps workspaces and nodes owned by a hidden project out of Unassigned.
 */
export function projectView(catalog: OverviewModel, filter: ProjectFilter): ProjectView {
  const canonical = canonicalProjectFilter(filter);
  if (canonical === null) {
    return {
      model: catalog,
      visibleNodeIds: new Set(catalog.nodes.map(node => node.id)),
      suppressedEvents: NO_EVENTS,
      unavailableProjectIds: NO_UNAVAILABLE,
    };
  }

  const projects = new Set(catalog.projects.map(project => project.id));
  const ownership = buildOwnershipIndex(catalog);
  const unassignedHosts = new Set<string>();
  for (const workspace of catalog.workspaces) if (!ownership.projectByNode.has(workspace.id)) unassignedHosts.add(workspace.hostId);
  for (const node of catalog.nodes) if (!ownership.projectByNode.has(node.id)) unassignedHosts.add(node.hostId);
  const selectedProjects = new Set<string>(), selectedUnassigned = new Set<string>(), unavailable: string[] = [];
  for (const id of canonical) {
    if (projects.has(id)) selectedProjects.add(id);
    else {
      const host = unassignedProjectHost(id);
      // An Unassigned selection is available only while its catalogue root is
      // present; otherwise retain the ID as unavailable through partial reads.
      if (host && unassignedHosts.has(host)) selectedUnassigned.add(host);
      else unavailable.push(id);
    }
  }

  // Validate against the whole catalogue. Hiding a conflicting same-host
  // member must never turn the remaining records into a valid display group.
  const visibleProjects = canonical.length
    ? projectSubset(catalog.projects.filter(project => selectedProjects.has(project.id)), catalog.projects) : NO_PROJECTS;
  const visibleWorkspaces = canonical.length ? catalog.workspaces.filter(workspace => {
    const project = ownership.projectByNode.get(workspace.id);
    return project ? selectedProjects.has(project) : selectedUnassigned.has(workspace.hostId);
  }) : NO_WORKSPACES;
  const visibleNodes = canonical.length ? catalog.nodes.filter(node => {
    const project = ownership.projectByNode.get(node.id);
    return project ? selectedProjects.has(project) : selectedUnassigned.has(node.hostId);
  }) : NO_NODES;
  const visibleNodeIds = new Set(visibleNodes.map(node => node.id));
  const visibleIds = new Set<string>();
  for (const project of visibleProjects) visibleIds.add(project.id);
  for (const workspace of visibleWorkspaces) visibleIds.add(workspace.id);
  for (const node of visibleNodes) visibleIds.add(node.id);
  const edges = canonical.length
    ? catalog.edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target))
    : NO_EDGES;
  const events = visibleEvents(catalog.events, visibleNodeIds);
  return {
    model: {
      hosts: catalog.hosts, projects: visibleProjects, workspaces: visibleWorkspaces,
      nodes: visibleNodes, edges, events: events.events,
      recentCommunications: catalog.recentCommunications, revision: catalog.revision,
    },
    visibleNodeIds,
    suppressedEvents: events.suppressed,
    unavailableProjectIds: unavailable.length ? unavailable : NO_UNAVAILABLE,
  };
}

/** Snapshot records contain plain data, including nested recovery and background-work state. */
export function sameGraphRecord(left: object, right: object): boolean {
  if (left === right) return true;
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => {
    const value = a[key], other = b[key];
    return Object.prototype.hasOwnProperty.call(b, key) && (value === other ||
      value !== null && other !== null && typeof value === "object" && typeof other === "object" &&
      Array.isArray(value) === Array.isArray(other) && sameGraphRecord(value, other));
  });
}

function sameRecords(left: readonly object[], right: readonly object[]): boolean {
  return left === right || left.length === right.length && left.every((record, index) => sameGraphRecord(record, right[index]!));
}

export function sameGraph(left: OverviewModel, right: OverviewModel): boolean {
  return sameRecords(left.projects, right.projects) && sameRecords(left.workspaces, right.workspaces)
    && sameRecords(left.nodes, right.nodes) && sameRecords(left.edges, right.edges);
}

/**
 * Memoized view factory. A new event snapshot keeps the previous filtered graph
 * arrays and visible identity set, so downstream node caches stay valid.
 */
export function createProjectView(): (catalog: OverviewModel, filter: ProjectFilter) => ProjectView {
  let previous: { catalog: OverviewModel; filter: readonly string[] | null; view: ProjectView } | undefined;
  return (catalog, filter) => {
    const canonical = canonicalProjectFilter(filter);
    if (previous && previous.catalog === catalog && sameProjectFilter(previous.filter, canonical)) return previous.view;
    if (previous && sameProjectFilter(previous.filter, canonical) && sameGraph(previous.catalog, catalog)) {
      const view = previous.view;
      const events = visibleEvents(catalog.events, view.visibleNodeIds);
      const model: OverviewModel = {
        hosts: catalog.hosts,
        projects: view.model.projects, workspaces: view.model.workspaces,
        nodes: view.model.nodes, edges: view.model.edges,
        events: events.events, recentCommunications: catalog.recentCommunications,
        revision: catalog.revision,
      };
      const next: ProjectView = {
        model, visibleNodeIds: view.visibleNodeIds,
        suppressedEvents: events.suppressed, unavailableProjectIds: view.unavailableProjectIds,
      };
      previous = { catalog, filter: canonical, view: next };
      return next;
    }
    const view = projectView(catalog, canonical);
    previous = { catalog, filter: canonical, view };
    return view;
  };
}
