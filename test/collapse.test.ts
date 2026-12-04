import { describe, expect, it } from "vitest";
import type { OverviewModel, OverviewNode } from "../shared/model";
import { DEFAULT_VISIBILITY, type OverviewVisibility } from "../shared/settings";
import { unassignedScopeId } from "../shared/presentation";
import { inactiveGroupId, inactiveGroupLabel, inactiveGroups, inactiveGroupSummary, inactiveStatusCounts } from "../client/collapse";
import { buildOwnershipIndex } from "../client/normalize";
import { attentionProminent, eventDisplayTarget, eventRevealsGroup, semanticRole } from "../client/visibility";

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
const compact = (overrides: Partial<OverviewVisibility> = {}): OverviewVisibility => ({ ...DEFAULT_VISIBILITY, ...overrides });

describe("explicit inactive branches", () => {
  it("groups subordinate managed agents and preserves all original identities exactly once", () => {
    const result = compute(fixture());
    expect(result.groups).toEqual([{ id: inactiveGroupId("parent"), parentId: "parent", memberIds: ["a", "b", "grandchild"], expanded: false, finished: 2, idle: 1, closed: 0, canceled: 0, unreadPrimaryCount: 0, unreadSubagentCount: 0 }]);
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
    expect(group).toMatchObject({ finished: 0, idle: 1, closed: 1, canceled: 1 });
    expect(inactiveGroupSummary(group)).toBe("1 idle · 1 closed · 1 canceled");
    // Browser summaries count current model members; native summaries use the group.
    expect(inactiveGroupSummary(inactiveStatusCounts(model.nodes.filter(node => group.memberIds.includes(node.id)))))
      .toBe(inactiveGroupSummary(group));
    const unread = { ...model, nodes: model.nodes.map(node => node.id === "grandchild" ? { ...node, attention: true, attentionReason: "finished" as const } : node) };
    expect(compute(unread).hidden.has("a")).toBe(false);
    expect(compute(unread).hidden.has("grandchild")).toBe(false);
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
  it("protects inspected descendants, active ancestor paths and delegation endpoints", () => {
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
    const unread = { ...model, nodes: model.nodes.map(node => node.id === "a" ? { ...node, attention: true, attentionReason: "finished" as const } : node) };
    expect(compute(unread).hidden.has("a")).toBe(false);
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

describe("Compact visibility policy", () => {
  function policyFixture(): OverviewModel {
    const node = (id: string, workspaceId: string | null, parentId: string | undefined, extra: Partial<OverviewNode> = {}): OverviewNode => ({
      hostId: "h", id, parentId, workspaceId, managedAgentId: id, kind: "agent",
      label: id, state: "idle", attention: false, ...extra,
    });
    return {
      hosts: [{ id: "h", label: "Host", connection: "connected", readiness: { projects: true, workspaces: true, agents: true } }],
      revision: 1, events: [], edges: [],
      projects: [{ hostId: "h", id: "p", projectId: "raw", name: "Project", workspaceIds: ["w"] }],
      workspaces: [{ hostId: "h", projectDisplayId: "p", id: "w", projectId: "raw", projectName: "Project", name: "Workspace", agentIds: [] }],
      nodes: [
        node("parent", "w", undefined, { state: "working" }),
        node("unread-child", "w", "parent", { attention: true, attentionReason: "finished" }),
        node("quiet-child", "w", "parent", { state: "closed" }),
        node("blocked-child", "w", "parent", { state: "working" }),
        node("primary-unread", "w", undefined, { attention: true, attentionReason: "finished" }),
        node("quiet-direct", "w", undefined),
        node("background", "w", "parent", { backgroundWork: { count: 1 } }),
        node("archive", "w", "parent", { archiveOperation: { state: "in_progress", canRetry: true } }),
        node("unknown", "w", "parent", { state: "unknown" }),
        node("permission", "w", "parent", { state: "waiting", attention: true, attentionReason: "permission" }),
        node("error", "w", "parent", { state: "error", attention: true, attentionReason: "error" }),
      ],
    };
  }

  it("groups settled unread subordinates while keeping primary unread and active paths visible", () => {
    const model = policyFixture();
    const result = compute(model, { visibility: compact() });
    const parentGroup = result.groups.find(group => group.parentId === "parent")!;
    expect(parentGroup.memberIds).toEqual(["quiet-child", "unread-child"]);
    expect(parentGroup.unreadSubagentCount).toBe(1);
    expect(parentGroup.unreadPrimaryCount).toBe(0);
    expect(parentGroup).toMatchObject({ idle: 1, closed: 1, unreadSubagentCount: 1 });
    expect(inactiveGroupLabel(parentGroup)).toBe("2 inactive");
    expect(result.hidden.has("parent")).toBe(false);
    expect(result.hidden.has("primary-unread")).toBe(false);
    expect(result.hidden.has("blocked-child")).toBe(false);
    expect(result.hidden.has("background")).toBe(false);
    expect(result.hidden.has("archive")).toBe(false);
    expect(result.hidden.has("unknown")).toBe(false);
    expect(result.hidden.has("permission")).toBe(false);
    expect(result.hidden.has("error")).toBe(false);
    const workspaceGroup = result.groups.find(group => group.parentId === "w")!;
    expect(workspaceGroup.memberIds).toEqual(["quiet-direct"]);
  });

  it("honours subagent/main unread visibility and workspace grouping policy", () => {
    const model = policyFixture();
    const subVisible = compute(model, { visibility: compact({ subagentUnread: "visible" }) });
    expect(subVisible.hidden.has("unread-child")).toBe(false);
    expect(subVisible.groups.find(group => group.parentId === "parent")?.memberIds).toEqual(["quiet-child"]);

    const mainGrouped = compute(model, { visibility: compact({ mainAgentUnread: "group" }) });
    expect(mainGrouped.groups.find(group => group.parentId === "w")?.memberIds).toEqual(["primary-unread", "quiet-direct"]);
    expect(mainGrouped.hidden.has("primary-unread")).toBe(true);

    const noWorkspace = compute(model, { visibility: compact({ groupWorkspaceAgents: false }) });
    expect(noWorkspace.groups.some(group => group.parentId === "w")).toBe(false);
    expect(noWorkspace.hidden.has("quiet-direct")).toBe(false);
  });

  it("keeps delegation endpoints and blocking descendants visible", () => {
    const model = policyFixture();
    model.edges = [{ id: "delegate", source: "unread-child", target: "primary-unread", kind: "delegation" }];
    const result = compute(model, { visibility: compact() });
    expect(result.hidden.has("unread-child")).toBe(false);
    expect(result.hidden.has("primary-unread")).toBe(false);
    expect(result.groups.find(group => group.parentId === "parent")?.memberIds).toEqual(["quiet-child"]);
  });

  it("uses stable group IDs and exact-once membership", () => {
    const model = policyFixture();
    const first = compute(model, { visibility: compact() });
    const second = compute(model, { visibility: compact() });
    expect(first.groups.map(group => group.id)).toEqual(second.groups.map(group => group.id));
    const members = first.groups.flatMap(group => group.memberIds);
    expect(new Set(members).size).toBe(members.length);
    expect(first.hidden.size).toBe(members.length);
  });

  it("keeps Classic exact and All bypasses grouping", () => {
    const model = fixture();
    const classic = compute(model, { visibility: compact({ mode: "classic" }) });
    const historical = compute(model);
    expect(classic.groups).toEqual(historical.groups);
    expect(classic.hidden).toEqual(historical.hidden);
    const all = compute(model, { visibility: compact({ mode: "all" }) });
    expect(all.groups).toEqual([]);
    expect(all.hidden.size).toBe(0);
  });

  it("classifies native, delegation and absent-owner nodes without reparenting", () => {
    const model = policyFixture();
    const nodes = new Map(model.nodes.map(node => [node.id, node]));
    const ownership = buildOwnershipIndex(model);
    expect(semanticRole(nodes.get("unread-child")!, ownership, nodes)).toBe("subordinate");
    expect(semanticRole(nodes.get("quiet-direct")!, ownership, nodes)).toBe("primary");
    const native = { ...nodes.get("unread-child")!, id: "native-child", kind: "provider-subagent" as const, parentId: "parent" };
    nodes.set(native.id, native);
    expect(semanticRole(native, ownership, nodes, "parent")).toBe("subordinate");
    const absent = { ...native, id: "native-absent", parentId: "missing" };
    expect(semanticRole(absent, ownership, nodes)).toBe("orphan");
    const delegated = { ...nodes.get("quiet-direct")!, id: "remote", delegationParentId: "other:agent:parent" };
    expect(semanticRole(delegated, ownership, nodes)).toBe("delegation");
  });

  it("groups a singleton Unassigned direct agent under the per-host scope", () => {
    const model = policyFixture();
    model.nodes = [...model.nodes, { ...model.nodes[0]!, id: "orphan", workspaceId: null, parentId: undefined, state: "idle" as const }];
    const parents = new Map(buildOwnershipIndex(model).parentByNode);
    parents.set("orphan", unassignedScopeId("h"));
    const result = inactiveGroups(model, parents, { visibility: compact() });
    const group = result.groups.find(item => item.parentId === unassignedScopeId("h"))!;
    expect(group.memberIds).toEqual(["orphan"]);
    expect(result.hidden.get("orphan")).toBe(group.id);
  });

  it("maps only display identity and leaves event provenance with the member", () => {
    const event = { id: "host:event:1", hostId: "host", nodeId: "member", kind: "message" as const, timestamp: 1 };
    const mapping = new Map([["member", "group"]]);
    expect(eventDisplayTarget(mapping, event.nodeId)).toBe("group");
    expect(event.nodeId).toBe("member");
    expect(event.id).toBe("host:event:1");
  });

  it("does not mutate node records while grouping unread work", () => {
    const model = policyFixture();
    const before = model.nodes.map(node => ({ ...node }));
    compute(model, { visibility: compact() });
    expect(model.nodes).toEqual(before);
  });

  it("applies one prominence policy across Classic/Compact and keeps protected or delegated unread", () => {
    const node = { ...policyFixture().nodes.find(item => item.id === "unread-child")! };
    expect(attentionProminent(node, "subordinate")).toBe(true);
    expect(attentionProminent(node, "subordinate", compact())).toBe(false);
    expect(attentionProminent(node, "subordinate", compact({ subagentUnread: "visible" }))).toBe(true);
    expect(attentionProminent(node, "delegation", compact())).toBe(true);
    expect(attentionProminent(node, "orphan", compact())).toBe(true);
    expect(attentionProminent(node, "subordinate", compact(), new Set([node.id]))).toBe(true);
    const primary = { ...policyFixture().nodes.find(item => item.id === "primary-unread")! };
    expect(attentionProminent(primary, "primary", compact())).toBe(true);
    expect(attentionProminent(primary, "primary", compact({ mainAgentUnread: "group" }))).toBe(false);
  });

  it("only structured urgent event kinds protect group layout", () => {
    const event = (kind: "message" | "finished" | "error" | "attention") => ({
      id: kind, hostId: "h", nodeId: "a", kind, timestamp: 1,
    });
    expect(eventRevealsGroup(event("message"), compact())).toBe(false);
    expect(eventRevealsGroup(event("finished"), compact())).toBe(false);
    expect(eventRevealsGroup(event("error"), compact())).toBe(true);
    expect(eventRevealsGroup(event("attention"), compact())).toBe(true);
    expect(eventRevealsGroup(event("message"), compact({ routineActivity: "reveal" }))).toBe(true);
    expect(eventRevealsGroup(event("message"), compact({ mode: "classic" }))).toBe(true);
  });
});
