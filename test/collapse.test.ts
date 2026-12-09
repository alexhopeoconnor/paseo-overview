import { describe, expect, it } from "vitest";
import type { OverviewModel, OverviewNode } from "../shared/model";
import { eventRevealsGroup, inactiveGroupId, inactiveGroups, inactiveGroupSummary, inactiveStatusCounts } from "../client/collapse";
import { buildOwnershipIndex } from "../client/normalize";
import { unreadFinished } from "../client/status";

function fixture(): OverviewModel {
  const node = (id: string, parentId?: string, state: OverviewNode["state"] = "finished"): OverviewNode => ({
    hostId: "h", id, parentId, workspaceId: "w", managedAgentId: id, kind: "agent", label: id, state, attention: false,
  });
  return { hosts: [{ id: "h", label: "Host", connection: "connected", readiness: { projects: true, workspaces: true, agents: true } }], revision: 1, events: [], edges: [],
    projects: [{ hostId: "h", id: "p", projectId: "raw", name: "Project", workspaceIds: ["w"] }],
    workspaces: [{ hostId: "h", projectDisplayId: "p", id: "w", projectId: "raw", projectName: "Project", name: "Workspace", agentIds: [] }],
    nodes: [node("parent"), node("other-top"), node("a", "parent"), node("b", "parent", "idle"), node("grandchild", "a")] };
}
const compute = (model: OverviewModel, options = {}) => inactiveGroups(model, buildOwnershipIndex(model).parentByNode, options);

function policyFixture(): OverviewModel {
  const node = (id: string, parentId: string | undefined, extra: Partial<OverviewNode> = {}): OverviewNode => ({
    hostId: "h", id, parentId, workspaceId: "w", managedAgentId: id, kind: "agent",
    label: id, state: "idle", attention: false, ...extra,
  });
  return {
    hosts: [{ id: "h", label: "Host", connection: "connected", readiness: { projects: true, workspaces: true, agents: true } }],
    revision: 1, events: [], edges: [],
    projects: [{ hostId: "h", id: "p", projectId: "raw", name: "Project", workspaceIds: ["w"] }],
    workspaces: [{ hostId: "h", projectDisplayId: "p", id: "w", projectId: "raw", projectName: "Project", name: "Workspace", agentIds: [] }],
    nodes: [
      node("parent", undefined, { state: "working" }),
      node("unread-child", "parent", { attention: true, attentionReason: "finished" }),
      node("quiet-child", "parent", { state: "closed" }),
      node("blocked-child", "parent", { state: "working" }),
      node("primary-unread", undefined, { attention: true, attentionReason: "finished" }),
      node("quiet-direct", undefined),
      node("background", "parent", { backgroundWork: { count: 1 } }),
      node("archive", "parent", { archiveOperation: { state: "in_progress", canRetry: true } }),
      node("unknown", "parent", { state: "unknown" }),
      node("permission", "parent", { state: "waiting", attention: true, attentionReason: "permission" }),
      node("error", "parent", { state: "error", attention: true, attentionReason: "error" }),
    ],
  };
}

describe("explicit inactive branches", () => {
  it("groups subordinate managed agents and preserves all original identities exactly once", () => {
    const result = compute(fixture());
    expect(result.groups).toEqual([{ id: inactiveGroupId("parent"), parentId: "parent", memberIds: ["a", "b", "grandchild"], expanded: false, finished: 2, idle: 1, closed: 0, canceled: 0, unread: 0 }]);
    expect([...result.hidden.keys()].sort()).toEqual(["a", "b", "grandchild"]);
    expect(result.hidden.has("parent")).toBe(false);
    expect(result.hidden.has("other-top")).toBe(false);
  });
  it("groups quiet closed and canceled children without counting them as finished", () => {
    const model = fixture();
    model.nodes = model.nodes.map(node => node.id === "a" ? { ...node, state: "closed" as const }
      : node.id === "grandchild" ? { ...node, state: "canceled" as const } : node);
    const group = compute(model).groups[0]!;
    expect(group.memberIds).toEqual(["a", "b", "grandchild"]);
    expect(group).toMatchObject({ finished: 0, idle: 1, closed: 1, canceled: 1, unread: 0 });
    expect(inactiveGroupSummary(group)).toBe("1 idle · 1 closed · 1 canceled");
    // Browser summaries count current model members; native summaries use the group.
    expect(inactiveGroupSummary(inactiveStatusCounts(model.nodes.filter(node => group.memberIds.includes(node.id)))))
      .toBe(inactiveGroupSummary(group));
  });
  it("groups ordinary settled completion unread without mutating or reading it", () => {
    const model = fixture();
    const unread = { ...model, nodes: model.nodes.map(node => node.id === "grandchild" ? { ...node, attention: true, attentionReason: "finished" as const } : node) };
    const before = unread.nodes.map(node => ({ ...node }));
    const result = compute(unread);
    expect(result.hidden.get("grandchild")).toBe(inactiveGroupId("parent"));
    expect(result.hidden.has("a")).toBe(true);
    expect(unread.nodes).toEqual(before);
    expect(unread.nodes.find(node => node.id === "grandchild")!.attention).toBe(true);
  });
  it("preserves stable group identity and explicit expansion when members arrive", () => {
    const model = fixture(), id = inactiveGroupId("parent");
    const expanded = compute(model, { groups: new Map([[id, "expanded"]]) });
    expect(expanded.hidden.size).toBe(0);
    expect(expanded.groups).toHaveLength(1);
    const grown = { ...model, nodes: [...model.nodes, { ...model.nodes[2]!, id: "new" }] };
    const next = compute(grown, { groups: new Map([[id, "expanded"]]) });
    expect(next.groups[0]!.id).toBe(id); expect(next.groups[0]!.memberIds).toHaveLength(4);
    expect(next.hidden.size).toBe(0);
    expect(compute(grown, { groups: new Map([[id, "collapsed"]]) }).hidden.size).toBe(4);
  });
  it("protects inspected descendants, active states and delegation endpoints", () => {
    const model = fixture();
    const inspected = compute(model, { protectedIds: new Set(["grandchild"]) });
    expect(inspected.hidden.has("a")).toBe(false); expect(inspected.hidden.has("grandchild")).toBe(false);
    for (const state of ["working", "waiting", "error", "unknown"] as const) {
      const changed = { ...model, nodes: model.nodes.map(node => node.id === "grandchild" ? { ...node, state } : node) };
      expect(compute(changed).hidden.has("a")).toBe(false);
      expect(compute(changed).hidden.has("grandchild")).toBe(false);
    }
    const delegated = { ...model, edges: [{ id: "delegate", source: "grandchild", target: "other-top", kind: "delegation" as const }] };
    expect(compute(delegated).hidden.has("grandchild")).toBe(false);
  });
  it("keeps known background work visible but treats zero and unknown as quiet", () => {
    const model = fixture();
    const withBackground = { ...model, nodes: model.nodes.map(node =>
      node.id === "a" ? { ...node, backgroundWork: { count: 1 } } : node) };
    const visible = compute(withBackground);
    expect(visible.hidden.has("a")).toBe(false);
    expect(visible.hidden.has("grandchild")).toBe(false);
    expect(visible.groups).toEqual([]);

    const knownEmpty = { ...model, nodes: model.nodes.map(node =>
      node.id === "a" ? { ...node, backgroundWork: { count: 0 } } : node) };
    expect(compute(knownEmpty).hidden.has("a")).toBe(true);
    expect(compute(model).hidden.has("a")).toBe(true);
  });
  it("keeps every archive recovery state visible while null or absent stays quiet", () => {
    const model = fixture();
    for (const state of ["in_progress", "children_pending", "unresolved"] as const) {
      const withArchive = { ...model, nodes: model.nodes.map(node =>
        node.id === "a" ? { ...node, state: "idle" as const, archiveOperation: { state, canRetry: true } } : node) };
      const result = compute(withArchive);
      expect(result.hidden.has("a")).toBe(false);
      expect(result.hidden.has("grandchild")).toBe(false);
      expect(result.groups).toEqual([]);
    }
    const knownNone = { ...model, nodes: model.nodes.map(node =>
      node.id === "a" ? { ...node, archiveOperation: null } : node) };
    expect(compute(knownNone).hidden.has("a")).toBe(true);
    expect(compute(model).hidden.has("a")).toBe(true);
  });
  it("does not fold a previously expanded nested branch into a newly eligible ancestor group", () => {
    const model = fixture();
    model.nodes = [...model.nodes, { ...model.nodes[4]!, id: "second-grandchild" }];
    const result = compute(model, { groups: new Map([[inactiveGroupId("a"), "expanded"]]) });
    expect(result.hidden.has("a")).toBe(false);
    expect(result.hidden.has("grandchild")).toBe(false);
    expect(result.hidden.has("second-grandchild")).toBe(false);
    expect(result.groups.find(group => group.parentId === "a")?.expanded).toBe(true);
  });
});

describe("fixed routine-completion policy", () => {
  it("groups settled ordinary unread subordinates while keeping direct agents and protected states visible", () => {
    const model = policyFixture();
    const result = compute(model);
    const parentGroup = result.groups.find(group => group.parentId === "parent")!;
    expect(parentGroup.memberIds).toEqual(["quiet-child", "unread-child"]);
    expect(parentGroup.unread).toBe(1);
    expect(inactiveGroupSummary(parentGroup)).toBe("1 idle · 1 closed · 1 unread");
    expect(result.groups.some(group => group.parentId === "w")).toBe(false);
    expect(result.hidden.has("parent")).toBe(false);
    expect(result.hidden.has("primary-unread")).toBe(false);
    expect(result.hidden.has("quiet-direct")).toBe(false);
    expect(result.hidden.has("blocked-child")).toBe(false);
    expect(result.hidden.has("background")).toBe(false);
    expect(result.hidden.has("archive")).toBe(false);
    expect(result.hidden.has("unknown")).toBe(false);
    expect(result.hidden.has("permission")).toBe(false);
    expect(result.hidden.has("error")).toBe(false);
  });

  it("keeps delegation endpoints and blocking descendants visible", () => {
    const model = policyFixture();
    model.edges = [{ id: "delegate", source: "unread-child", target: "primary-unread", kind: "delegation" }];
    const result = compute(model);
    expect(result.hidden.has("unread-child")).toBe(false);
    expect(result.hidden.has("primary-unread")).toBe(false);
    expect(result.groups.some(group => group.parentId === "parent")).toBe(false);
  });

  it("uses stable group IDs and exact-once membership", () => {
    const model = policyFixture();
    const first = compute(model);
    const second = compute(model);
    expect(first.groups.map(group => group.id)).toEqual(second.groups.map(group => group.id));
    const members = first.groups.flatMap(group => group.memberIds);
    expect(new Set(members).size).toBe(members.length);
    expect(first.hidden.size).toBe(members.length);
  });

  it("keeps ordinary settled completion unread visible as informational counts", () => {
    const model = policyFixture();
    const find = (id: string) => model.nodes.find(node => node.id === id)!;
    expect(unreadFinished(find("unread-child"))).toBe(true);
    expect(unreadFinished(find("primary-unread"))).toBe(true);
    expect(unreadFinished({ ...find("background"), attention: true, attentionReason: "finished" })).toBe(true);
    expect(unreadFinished({ ...find("archive"), attention: true, attentionReason: "finished" })).toBe(true);
    expect(unreadFinished({ ...find("unknown"), attention: true, attentionReason: "finished" })).toBe(true);
    expect(unreadFinished({ ...find("blocked-child"), attention: true, attentionReason: "finished" })).toBe(false);
    expect(unreadFinished(find("permission"))).toBe(false);
    expect(unreadFinished(find("error"))).toBe(false);
  });

  it("only structured urgent event kinds protect group layout", () => {
    const event = (kind: "message" | "finished" | "error" | "attention") => ({
      id: kind, hostId: "h", nodeId: "a", kind, timestamp: 1,
    });
    expect(eventRevealsGroup(event("message"))).toBe(false);
    expect(eventRevealsGroup(event("finished"))).toBe(false);
    expect(eventRevealsGroup(event("error"))).toBe(true);
    expect(eventRevealsGroup(event("attention"))).toBe(true);
  });
});
