import type { OverviewModel } from "../shared/model";
import { fixtureHost, multiHostFixture } from "./fixture";
export const groupingId = "lpg_11111111-1111-4111-8111-111111111111";
/** Duplicate local IDs, unrelated equal names, differently named members and an empty host copy. */
export function groupedFixture(): OverviewModel {
  const model = multiHostFixture();
  return { ...model, hosts: [...model.hosts, { ...fixtureHost, id: "third", label: "third host" }],
    projects: [...model.projects.map((project, index) => ({ ...project, logicalGroupId: groupingId,
      name: index ? "Remote checkout" : "Shared name" })),
      { id: "third:project:empty", hostId: "third", projectId: "empty", name: "Empty checkout", logicalGroupId: groupingId, workspaceIds: [] },
      { id: "third:project:unrelated", hostId: "third", projectId: "unrelated", name: "Shared name", workspaceIds: [] }],
    edges: [...model.edges, { id: "cross-host-parent", source: "first:agent:same", target: "second:agent:same", kind: "delegation" }],
  };
}

/** Screenshot-shaped group: three hosts, one shared icon and no workspaces. */
export function emptyFacebookGroupFixture(): OverviewModel {
  const source = groupedFixture();
  const members = source.projects.filter(project => project.logicalGroupId === groupingId);
  const iconUrl = members[0]!.iconUrl;
  return {
    ...source,
    hosts: source.hosts.filter(host => ["first", "second", "third"].includes(host.id)),
    projects: members.map(project => ({ ...project, name: "facebook-local", iconUrl, workspaceIds: [] })),
    workspaces: [], nodes: [], edges: [], events: [],
  };
}

/** Two same-named workspaces on different hosts, with an empty third copy. */
export function populatedFacebookGroupFixture(): OverviewModel {
  const source = groupedFixture();
  const iconUrl = source.projects[0]!.iconUrl;
  return {
    ...source,
    hosts: source.hosts.filter(host => ["first", "second", "third"].includes(host.id)),
    projects: source.projects.filter(project => project.logicalGroupId === groupingId)
      .map(project => ({ ...project, name: "facebook-local", iconUrl })),
    workspaces: source.workspaces.map(workspace => ({ ...workspace, projectName: "facebook-local" })),
  };
}
