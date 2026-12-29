import { describe, expect, it } from "vitest";
import { searchEntities, searchRank } from "../client/search";
import { logicalProjectId } from "../client/logical-projects";
import { unassignedScopeId } from "../shared/presentation";
import type { OverviewHostState, OverviewModel, OverviewNode, OverviewProject, OverviewWorkspace } from "../shared/model";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

const host = (id: string, label = id): OverviewHostState => ({
  id,
  label,
  connection: "connected",
  readiness: { projects: true, workspaces: true, agents: true },
  freshness: "current",
});

const node = (extra: Partial<OverviewNode> & Pick<OverviewNode, "id" | "hostId" | "label">): OverviewNode => ({
  kind: "agent",
  workspaceId: null,
  managedAgentId: extra.id.split(":").slice(-1)[0] ?? "agent",
  state: "idle",
  attention: false,
  attentionReason: null,
  ...extra,
});

function searchFixture(): OverviewModel {
  const projects: OverviewProject[] = [
    { id: "h1:project:group", hostId: "h1", projectId: "group", name: "Shared name", logicalGroupId: "group-1", workspaceIds: ["h1:workspace:group"] },
    { id: "h2:project:group", hostId: "h2", projectId: "group", name: "Alias member", logicalGroupId: "group-1", workspaceIds: ["h2:workspace:group"] },
    { id: "h1:project:same", hostId: "h1", projectId: "same", name: "Duplicate name", workspaceIds: [] },
    { id: "h2:project:same", hostId: "h2", projectId: "same", name: "Duplicate name", workspaceIds: [] },
  ];
  const workspaces: OverviewWorkspace[] = [
    { id: "h1:workspace:group", hostId: "h1", projectId: "group", projectDisplayId: "h1:project:group", name: "Shared workspace", projectName: "Shared name", agentIds: [] },
    { id: "h2:workspace:group", hostId: "h2", projectId: "group", projectDisplayId: "h2:project:group", name: "Shared workspace", projectName: "Shared name", agentIds: [] },
    { id: "h1:workspace:loose", hostId: "h1", projectId: null, projectDisplayId: null, name: "Loose workspace", projectName: "Unassigned", agentIds: [] },
  ];
  const nodes: OverviewNode[] = [
    node({ id: "h1:agent:active", hostId: "h1", workspaceId: "h1:workspace:group", managedAgentId: "active", label: "Active agent", state: "working" }),
    node({ id: "h1:native:active:child", hostId: "h1", kind: "provider-subagent", workspaceId: "h1:workspace:group", managedAgentId: "active", providerSubagentId: "child", parentId: "h1:agent:active", label: "Native child", state: "finished" }),
    node({ id: "h2:agent:settled", hostId: "h2", workspaceId: "h2:workspace:group", managedAgentId: "settled", label: "Settled agent", state: "finished", attention: true, attentionReason: "finished" }),
    node({ id: "h1:agent:loose", hostId: "h1", workspaceId: "h1:workspace:loose", managedAgentId: "loose", label: "Loose agent", state: "idle" }),
    node({ id: "h2:agent:orphan", hostId: "h2", workspaceId: null, managedAgentId: "orphan", label: "Orphan agent", state: "closed" }),
  ];
  return {
    hosts: [host("h1", "One host"), host("h2", "Two host")],
    projects,
    workspaces,
    nodes,
    edges: [],
    events: [],
    revision: 1,
  };
}

describe("entity search", () => {
  it("ranks literal NFKC case-insensitive title exact, prefix, substring and context matches", () => {
    expect(searchRank("Alpha", [], "  ALPHA  ")).toBe(0);
    expect(searchRank("Alpha beta", [], "alpha")).toBe(1);
    expect(searchRank("My alpha task", [], "alpha")).toBe(2);
    expect(searchRank("Task", ["Project Alpha"], "alpha")).toBe(3);
    expect(searchRank("Task", ["Other"], "alpha")).toBeNull();
    expect(searchRank("Alpha", [], "   ")).toBeNull();
    expect(searchRank("Café", [], "cafe\u0301")).toBe(0);
    expect(searchRank("Ｃａｆｅ", [], "cafe")).toBe(0);
    expect(searchRank("ﬁle", [], "file")).toBe(0);
  });

  it("searches logical and member aliases, duplicate names and qualified workspace/project results", () => {
    const model = deepFreeze(searchFixture());
    const groupId = logicalProjectId("group-1");

    const alias = searchEntities(model, "Alias member");
    expect(alias[0]).toEqual({
      id: groupId,
      kind: "project",
      title: "Shared name",
      context: "Logical project · One host, Two host · Alias member",
      scope: { kind: "logical-project", id: groupId, memberHostIds: ["h1", "h2"] },
      selectedId: null,
    });

    const duplicateProjects = searchEntities(model, "Duplicate name");
    expect(duplicateProjects.map(result => result.id)).toEqual(["h1:project:same", "h2:project:same"]);
    expect(duplicateProjects.map(result => result.kind)).toEqual(["project", "project"]);
    expect(duplicateProjects.map(result => result.selectedId)).toEqual([null, null]);
    expect(duplicateProjects.map(result => result.context)).toEqual([
      "Project · One host · h1:project:same",
      "Project · Two host · h2:project:same",
    ]);
    expect(duplicateProjects.map(result => result.scope)).toEqual([
      { kind: "project", id: "h1:project:same" },
      { kind: "project", id: "h2:project:same" },
    ]);

    const workspaces = searchEntities(model, "Shared workspace");
    expect(workspaces.slice(0, 2)).toEqual([
      {
        id: "h1:workspace:group",
        kind: "workspace",
        title: "Shared workspace",
        context: "Shared name · One host",
        scope: { kind: "workspace", id: "h1:workspace:group" },
        selectedId: null,
      },
      {
        id: "h2:workspace:group",
        kind: "workspace",
        title: "Shared workspace",
        context: "Shared name · Two host",
        scope: { kind: "workspace", id: "h2:workspace:group" },
        selectedId: null,
      },
    ]);
    // Context matches for agents are ranked after exact workspace titles.
    expect(workspaces.slice(2).every(result => result.kind === "agent")).toBe(true);
  });

  it("finds managed, native and settled agents with activation scope and original selected IDs", () => {
    const model = searchFixture();
    const active = searchEntities(model, "Active agent");
    expect(active).toHaveLength(1);
    expect(active[0]).toEqual({
      id: "h1:agent:active",
      kind: "agent",
      title: "Active agent",
      context: "Shared workspace · Shared name · One host",
      scope: { kind: "workspace", id: "h1:workspace:group" },
      selectedId: "h1:agent:active",
    });

    const native = searchEntities(model, "Native child");
    expect(native).toEqual([{
      id: "h1:native:active:child",
      kind: "agent",
      title: "Native child",
      context: "Subagent of Active agent · Shared workspace · Shared name · One host",
      scope: { kind: "workspace", id: "h1:workspace:group" },
      selectedId: "h1:native:active:child",
    }]);

    const settled = searchEntities(model, "Settled agent");
    expect(settled).toEqual([{
      id: "h2:agent:settled",
      kind: "agent",
      title: "Settled agent",
      context: "Shared workspace · Shared name · Two host",
      scope: { kind: "workspace", id: "h2:workspace:group" },
      selectedId: "h2:agent:settled",
    }]);
  });

  it("finds Unassigned workspaces and agents without inventing an Unassigned project", () => {
    const model = searchFixture();
    expect(searchEntities(model, "Loose workspace")[0]).toEqual({
      id: "h1:workspace:loose",
      kind: "workspace",
      title: "Loose workspace",
      context: "Unassigned · One host",
      scope: { kind: "workspace", id: "h1:workspace:loose" },
      selectedId: null,
    });
    expect(searchEntities(model, "Loose agent")).toEqual([{
      id: "h1:agent:loose",
      kind: "agent",
      title: "Loose agent",
      context: "Loose workspace · Unassigned · One host",
      scope: { kind: "workspace", id: "h1:workspace:loose" },
      selectedId: "h1:agent:loose",
    }]);
    expect(searchEntities(model, "Orphan agent")).toEqual([{
      id: "h2:agent:orphan",
      kind: "agent",
      title: "Orphan agent",
      context: "Unassigned · Two host",
      scope: { kind: "unassigned", id: unassignedScopeId("h2") },
      selectedId: "h2:agent:orphan",
    }]);

    const unassigned = searchEntities(model, "Unassigned");
    expect(unassigned.length).toBeGreaterThan(0);
    expect(unassigned.every(result => result.kind !== "project")).toBe(true);
    expect(unassigned.map(result => result.id).sort()).toEqual([
      "h1:agent:loose",
      "h1:workspace:loose",
      "h2:agent:orphan",
    ]);
  });

  it("orders rank before ID tie, applies limits and handles duplicate local IDs and duplicate model IDs", () => {
    const rankingModel: OverviewModel = {
      hosts: [host("h", "Alpha host")],
      projects: [],
      workspaces: [],
      nodes: [
        node({ id: "h:agent:sub", hostId: "h", label: "My alpha" }),
        node({ id: "h:agent:exact", hostId: "h", label: "Alpha" }),
        node({ id: "h:agent:context", hostId: "h", label: "Task" }),
        node({ id: "h:agent:prefix", hostId: "h", label: "Alpha beta" }),
        node({ id: "h:agent:tie-b", hostId: "h", label: "Tie" }),
        node({ id: "h:agent:tie-a", hostId: "h", label: "Tie" }),
      ],
      edges: [],
      events: [],
      revision: 1,
    };
    expect(searchEntities(rankingModel, "alpha").map(result => result.id)).toEqual([
      "h:agent:exact",
      "h:agent:prefix",
      "h:agent:sub",
      "h:agent:context",
      "h:agent:tie-a",
      "h:agent:tie-b",
    ]);
    expect(searchEntities(rankingModel, "Tie").map(result => result.id)).toEqual(["h:agent:tie-a", "h:agent:tie-b"]);
    expect(searchEntities(rankingModel, "alpha", 2).map(result => result.id)).toEqual(["h:agent:exact", "h:agent:prefix"]);
    expect(searchEntities(rankingModel, "alpha", 0)).toEqual([]);
    expect(searchEntities(rankingModel, "alpha", -3)).toEqual([]);
    expect(searchEntities(rankingModel, "   ")).toEqual([]);

    const duplicateLocal: OverviewModel = {
      hosts: [host("h1", "One host"), host("h2", "Two host")],
      projects: [],
      workspaces: [
        { id: "h1:workspace:same", hostId: "h1", projectId: null, projectDisplayId: null, name: "Loose", projectName: "Unassigned", agentIds: [] },
        { id: "h2:workspace:same", hostId: "h2", projectId: null, projectDisplayId: null, name: "Loose", projectName: "Unassigned", agentIds: [] },
      ],
      nodes: [
        node({ id: "h1:agent:same", hostId: "h1", workspaceId: "h1:workspace:same", managedAgentId: "same", label: "Same agent" }),
        node({ id: "h2:agent:same", hostId: "h2", workspaceId: "h2:workspace:same", managedAgentId: "same", label: "Same agent" }),
        node({ id: "h1:agent:same", hostId: "h1", workspaceId: "h1:workspace:same", managedAgentId: "same", label: "Duplicate record" }),
      ],
      edges: [],
      events: [],
      revision: 1,
    };
    const found = searchEntities(duplicateLocal, "Same agent");
    expect(found.map(result => result.id)).toEqual(["h1:agent:same", "h2:agent:same"]);
    expect(found.map(result => result.context)).toEqual([
      "Loose · Unassigned · One host",
      "Loose · Unassigned · Two host",
    ]);
    expect(found.map(result => result.scope)).toEqual([
      { kind: "workspace", id: "h1:workspace:same" },
      { kind: "workspace", id: "h2:workspace:same" },
    ]);
    expect(found.map(result => result.selectedId)).toEqual(["h1:agent:same", "h2:agent:same"]);
    expect(searchEntities(duplicateLocal, "Duplicate record")).toEqual([]);
    expect(searchEntities(duplicateLocal, "same", 1)).toHaveLength(1);
  });

  it("supports NFKC normalized queries against entity titles and does not mutate frozen inputs", () => {
    const model = deepFreeze(searchFixture());
    const before = JSON.stringify(model);
    const first = searchEntities(model, "ｓｈａｒｅｄ　ｗｏｒｋｓｐａｃｅ");
    expect(first.slice(0, 2).map(result => result.id)).toEqual(["h1:workspace:group", "h2:workspace:group"]);
    const second = searchEntities(model, "shared");
    expect(second.map(result => result.id)).toEqual(searchEntities(model, "shared").map(result => result.id));
    expect(JSON.stringify(model)).toBe(before);
  });
});
