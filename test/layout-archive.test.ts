import { describe, expect, it } from "vitest";
import { StableLayout } from "../client/layout";
import type { OverviewModel, OverviewNode } from "../shared/model";

function node(id: string, workspaceId: string | null, parentId?: string, native = false): OverviewNode {
  return { id, hostId: "host", workspaceId, parentId, managedAgentId: native ? parentId! : id,
    kind: native ? "provider-subagent" : "agent", label: id, state: native ? "finished" : "idle",
    attention: false };
}

function packagedShape(): OverviewModel {
  const counts = [4, 0, 0, 3, 2, 4, 1];
  const workspaces = counts.flatMap((count, project) => Array.from({ length: count }, (_, index) => ({
    id: `w${project}:${index}`, hostId: "host", projectId: `raw${project}`,
    projectDisplayId: `p${project}`, name: `Workspace ${project}-${index}`,
    projectName: `Project ${project}`, agentIds: [] as string[],
  })));
  const nodes: OverviewNode[] = workspaces.map(workspace => node(`a:${workspace.id}`, workspace.id));
  for (let index = 1; index < 4; index++) nodes.push(node(`a:w0:3:${index}`, "w0:3"));
  const denseAgents = nodes.filter(item => item.workspaceId === "w0:3" && item.kind === "agent");
  [37, 8, 3, 4].forEach((count, branch) => {
    const parent = denseAgents[branch]!;
    for (let index = 0; index < count; index++) {
      nodes.push({ ...node(`n:${branch}:${index}`, "w0:3", parent.id, true),
        state: branch === 0 && index === 36 ? "working" : "finished" });
    }
  });
  nodes.push({ ...node("active-grandchild", "w0:3", "n:0:36", true), state: "working" });
  return {
    hosts: [{ id: "host", label: "Host", connection: "connected", readiness: { projects: true, workspaces: true, agents: true }, freshness: "current" }],
    revision: 1, events: [], edges: [], nodes, workspaces,
    projects: counts.map((_, project) => ({
      id: `p${project}`, hostId: "host", projectId: `raw${project}`, name: `Project ${project}`,
      workspaceIds: workspaces.filter(workspace => workspace.projectId === `raw${project}`).map(workspace => workspace.id),
    })),
  };
}

function archiveDenseWorkspace(model: OverviewModel): OverviewModel {
  const workspaceIds = new Set(model.projects.find(project => project.id === "p0")!.workspaceIds
    .filter(id => id !== "w0:3"));
  return {
    ...model,
    workspaces: model.workspaces.filter(item => item.id !== "w0:3"),
    nodes: model.nodes.filter(item => item.workspaceId !== "w0:3"),
    projects: model.projects.map(project => project.id === "p0" ? { ...project, workspaceIds: [...workspaceIds] } : project),
  };
}

describe("dense workspace archive fitting", () => {
  it("uses the existing fitter when a dense workspace archive changes project bounds", () => {
    const full = packagedShape();
    const remaining = archiveDenseWorkspace(full);
    const engine = new StableLayout();
    const before = engine.update(full, 1440, 944);
    const preserved = engine.update(remaining, 1440, 944);
    const fitted = engine.update(remaining, 1440, 944, null, { framing: "fit" });
    const fresh = new StableLayout().update(remaining, 1440, 944);
    const geometry = (layout: typeof before) => layout.projects.map(project =>
      ({ id: project.id, position: project.position, scale: project.scale }));

    expect(geometry(preserved)).toEqual(geometry(before));
    expect(geometry(fitted)).toEqual(geometry(fresh));
    expect(fitted.projects[0]!.scale).toBeGreaterThan(preserved.projects[0]!.scale + 0.001);
  });
});
