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
