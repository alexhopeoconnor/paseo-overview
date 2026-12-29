import type { OverviewModel, OverviewNode } from "../shared/model";
import type { OverviewScope } from "../shared/presentation";
import { logicalProjects } from "./logical-projects";

export interface FocusView {
  scene: OverviewModel;
  references: readonly OverviewNode[];
  limited: boolean;
}

/** A drawing crop, never a replacement for the selected catalogue. */
export function createFocusView(model: OverviewModel, scope: OverviewScope): FocusView | null {
  if (scope?.kind !== "workspace") return null;
  const workspaces = model.workspaces.filter(workspace => workspace.id === scope.id);
  const nodes = model.nodes.filter(node => node.workspaceId === scope.id);
  const ids = new Set(nodes.map(node => node.id));
  const entityIds = new Set([...ids, ...workspaces.map(workspace => workspace.id)]);
  const groups = logicalProjects(model);
  const projects = model.projects
    .filter(project => workspaces.some(workspace => workspace.projectDisplayId === project.id))
    .map(project => {
      if (!project.logicalGroupId) return project;
      const group = groups.find(candidate => candidate.members.some(member => member.id === project.id));
      if (!group) return { ...project, logicalGroupId: undefined, groupPresentation: undefined };
      return {
        ...project,
        groupPresentation: {
          name: group.name,
          ...(group.iconUrl !== undefined ? { iconUrl: group.iconUrl } : {}),
        },
      };
    });
  projects.forEach(project => entityIds.add(project.id));
  const outside = new Set(model.edges.filter(edge => edge.kind === "delegation" && ids.has(edge.source) !== ids.has(edge.target))
    .map(edge => ids.has(edge.source) ? edge.target : edge.source));
  return {
    scene: { ...model, projects, workspaces, nodes,
      edges: model.edges.filter(edge => entityIds.has(edge.source) && entityIds.has(edge.target)),
      events: model.events.filter(event => ids.has(event.nodeId)),
      recentCommunications: model.recentCommunications?.filter(item => ids.has(item.senderId) && ids.has(item.recipientId)) },
    references: model.nodes.filter(node => outside.has(node.id)),
    // Large scopes remain immediately usable through their named list. Avoid
    // squeezing an arbitrarily large diagram or allocating a giant canvas.
    limited: nodes.length > 60,
  };
}
