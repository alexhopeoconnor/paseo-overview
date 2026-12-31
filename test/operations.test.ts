import { describe, expect, it } from "vitest";
import { buildOperations, matchesTaskFilter, operationFilterCount, selectOperations } from "../client/operations";
import { logicalProjectId } from "../client/logical-projects";
import { unassignedScopeId } from "../shared/presentation";
import type {
  OverviewHostState,
  OverviewModel,
  OverviewNode,
  OverviewProject,
  OverviewWorkspace,
} from "../shared/model";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

const host = (id: string, label: string, extra: Partial<OverviewHostState> = {}): OverviewHostState => ({
  id,
  label,
  connection: "connected",
  readiness: { projects: true, workspaces: true, agents: true },
  freshness: "current",
  ...extra,
});

const node = (extra: Partial<OverviewNode> & Pick<OverviewNode, "id" | "hostId" | "label">): OverviewNode => ({
  kind: "agent",
  workspaceId: null,
  managedAgentId: extra.id.split(":").slice(-1)[0] ?? "agent",
  state: "idle",
  attention: false,
  attentionReason: null,
  rosterAvailability: "resident",
  rosterFreshness: "current",
  freshness: "current",
  ...extra,
});

function operationsFixture(): OverviewModel {
  const projects: OverviewProject[] = [
    { id: "h1:project:a", hostId: "h1", projectId: "a", name: "Alpha", logicalGroupId: "group-1", workspaceIds: ["h1:workspace:a"] },
    { id: "h2:project:a", hostId: "h2", projectId: "a", name: "Beta", logicalGroupId: "group-1", workspaceIds: ["h2:workspace:a"] },
    { id: "h1:project:solo", hostId: "h1", projectId: "solo", name: "Solo", workspaceIds: ["h1:workspace:solo"] },
    { id: "h2:project:solo", hostId: "h2", projectId: "solo", name: "Solo", workspaceIds: ["h2:workspace:solo"] },
  ];
  const workspaces: OverviewWorkspace[] = [
    { id: "h1:workspace:a", hostId: "h1", projectId: "a", projectDisplayId: "h1:project:a", name: "Main", projectName: "Alpha", agentIds: [] },
    { id: "h2:workspace:a", hostId: "h2", projectId: "a", projectDisplayId: "h2:project:a", name: "Main", projectName: "Beta", agentIds: [] },
    { id: "h1:workspace:solo", hostId: "h1", projectId: "solo", projectDisplayId: "h1:project:solo", name: "Solo workspace", projectName: "Solo", agentIds: [] },
    { id: "h2:workspace:solo", hostId: "h2", projectId: "solo", projectDisplayId: "h2:project:solo", name: "Solo workspace", projectName: "Solo", agentIds: [] },
    { id: "h1:workspace:loose", hostId: "h1", projectId: null, projectDisplayId: null, name: "Loose workspace", projectName: "Unassigned", agentIds: [] },
  ];
  const nodes: OverviewNode[] = [
    node({ id: "h1:agent:worker", hostId: "h1", workspaceId: "h1:workspace:a", managedAgentId: "worker", label: "Worker", state: "working" }),
    node({ id: "h1:native:worker:child", hostId: "h1", kind: "provider-subagent", workspaceId: "h1:workspace:a", managedAgentId: "worker", providerSubagentId: "child", parentId: "h1:agent:worker", label: "Child", state: "working" }),
    node({ id: "h2:agent:broken", hostId: "h2", workspaceId: "h2:workspace:a", managedAgentId: "broken", label: "Broken", state: "error", attention: true, attentionReason: "error" }),
    node({ id: "h1:agent:permission", hostId: "h1", workspaceId: "h1:workspace:a", managedAgentId: "perm", label: "Permission", state: "waiting", attention: true, attentionReason: "permission" }),
    node({ id: "h1:agent:passive", hostId: "h1", workspaceId: "h1:workspace:a", managedAgentId: "passive", label: "Passive", state: "waiting" }),
    node({ id: "h1:agent:unread", hostId: "h1", workspaceId: "h1:workspace:a", managedAgentId: "unread", label: "Unread", state: "finished", attention: true, attentionReason: "finished" }),
    node({ id: "h2:agent:error-permission", hostId: "h2", workspaceId: "h2:workspace:a", managedAgentId: "ep", label: "Error permission", state: "error", attention: true, attentionReason: "permission" }),
    node({ id: "h1:agent:stale", hostId: "h1", workspaceId: "h1:workspace:a", managedAgentId: "stale", label: "Stale worker", state: "working", freshness: "stale", rosterFreshness: "stale" }),
    node({ id: "h1:agent:loose", hostId: "h1", workspaceId: "h1:workspace:loose", managedAgentId: "loose", label: "Loose agent", state: "idle", rosterAvailability: "unknown", rosterFreshness: "refreshing" }),
    node({ id: "h2:agent:orphan", hostId: "h2", workspaceId: null, managedAgentId: "orphan", label: "Orphan agent", state: "idle" }),
    node({ id: "h2:native:broken:child", hostId: "h2", kind: "provider-subagent", workspaceId: "h2:workspace:a", managedAgentId: "broken", providerSubagentId: "child", parentId: "h2:native:broken:missing", label: "Orphan child", state: "finished" }),
    node({ id: "h1:agent:delegated", hostId: "h1", workspaceId: "h1:workspace:solo", managedAgentId: "delegated", label: "Delegated", state: "working", delegationParentId: "h2:agent:broken" }),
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

describe("operations projection", () => {
  it("preserves task and context identity across selection, including filtered and removed selections", () => {
    const model = deepFreeze(operationsFixture());
    const base = buildOperations(model, null, "errors", null);
    const selected = selectOperations(base, "h2:agent:broken");
    expect(selected.selectedOutsideFilter).toBeNull();
    expect(selected.rows).toBe(base.rows);
    expect(selected.projects).toBe(base.projects);
    expect(selected.workspaces).toBe(base.workspaces);
    expect(selected.counts).toBe(base.counts);
    expect(selected.coverage).toBe(base.coverage);
    expect(selectOperations(selected, selected.selectedId)).toBe(selected);
    const outside = selectOperations(selected, "h1:agent:unread");
    expect(outside.selectedOutsideFilter).toMatchObject({ id: "h1:agent:unread", attentionReason: "finished" });
    expect(outside.rows).toBe(base.rows);
    expect(selectOperations(outside, null).selectedOutsideFilter).toBeNull();
    const removed = buildOperations({ ...model, nodes: model.nodes.filter(node => node.id !== "h1:agent:unread") }, null, "errors", null);
    expect(selectOperations(removed, "h1:agent:unread").selectedOutsideFilter).toBeNull();
    expect(base.selectedId).toBeNull();
  });

  it("projects exact unique counts, grouping, ownership and host labels before folding", () => {
    const model = deepFreeze(operationsFixture());
    const before = JSON.stringify(model);
    const projection = buildOperations(model, null, "all", null);
    const groupId = logicalProjectId("group-1");
    expect(JSON.stringify(model)).toBe(before);

    expect(projection.projects.map(project => project.id)).toEqual([
      "h1:project:solo",
      "h2:project:solo",
      unassignedScopeId("h1"),
      unassignedScopeId("h2"),
      groupId,
    ].sort((left, right) => left.localeCompare(right)));
    expect(projection.projects.filter(project => project.kind === "project")).toHaveLength(2);
    expect(projection.projects.filter(project => project.kind === "logical-project")).toHaveLength(1);
    expect(projection.projects.filter(project => project.kind === "unassigned")).toHaveLength(2);
    expect(projection.workspaces).toHaveLength(5);

    const group = projection.projects.find(project => project.id === groupId)!;
    expect(group).toMatchObject({
      kind: "logical-project",
      name: "Alpha",
      scope: { kind: "logical-project", id: groupId, memberHostIds: ["h1", "h2"] },
      hostIds: ["h1", "h2"],
      hostLabels: ["One host", "Two host"],
      hostCount: 2,
      workspaceIds: ["h1:workspace:a", "h2:workspace:a"],
      workspaceCount: 2,
      coverageLabel: "Native roster last known",
    });
    expect(group.counts).toEqual({
      nodes: 9, managed: 7, native: 2, current: 8, lastKnown: 1,
      errors: 2, needsInput: 1, working: 3, waiting: 1, unread: 1,
      idle: 0, finished: 2, closed: 0, canceled: 0, unknown: 0,
      unknownRosters: 1,
    });
    expect(group.nodeIds).toEqual([
      "h1:agent:passive", "h1:agent:permission", "h1:agent:stale", "h1:agent:unread",
      "h1:agent:worker", "h1:native:worker:child", "h2:agent:broken",
      "h2:agent:error-permission", "h2:native:broken:child",
    ]);
    expect(group.members.map(member => [member.id, member.hostLabel, member.name, member.workspaceCount])).toEqual([
      ["h1:project:a", "One host", "Alpha", 1],
      ["h2:project:a", "Two host", "Beta", 1],
    ]);

    const solo1 = projection.projects.find(project => project.id === "h1:project:solo")!;
    const solo2 = projection.projects.find(project => project.id === "h2:project:solo")!;
    expect(solo1.name).toBe("Solo");
    expect(solo2.name).toBe("Solo");
    expect(solo1.workspaceIds).toEqual(["h1:workspace:solo"]);
    expect(solo1.nodeIds).toEqual(["h1:agent:delegated"]);
    expect(solo1.counts).toMatchObject({ nodes: 1, managed: 1, working: 1 });
    expect(solo2.workspaceIds).toEqual(["h2:workspace:solo"]);
    expect(solo2.nodeIds).toEqual([]);
    expect(solo2.counts.nodes).toBe(0);
    expect(solo2.statusSummary).toBe("No known agents");
    expect(solo2.coverageLabel).toBe("Current");

    const looseWorkspace = projection.workspaces.find(workspace => workspace.id === "h1:workspace:loose")!;
    expect(looseWorkspace).toMatchObject({
      hostLabel: "One host",
      projectName: "Unassigned",
      projectScope: { kind: "unassigned", id: unassignedScopeId("h1") },
      projectMemberId: null,
      unassigned: true,
      scope: { kind: "workspace", id: "h1:workspace:loose" },
      nodeIds: ["h1:agent:loose"],
      coverageLabel: "Native roster unknown",
    });
    expect(looseWorkspace.counts).toMatchObject({ nodes: 1, managed: 1, unknownRosters: 1, current: 1 });

    const main1 = projection.workspaces.find(workspace => workspace.id === "h1:workspace:a")!;
    const main2 = projection.workspaces.find(workspace => workspace.id === "h2:workspace:a")!;
    expect(main1.name).toBe("Main");
    expect(main2.name).toBe("Main");
    expect(main1.hostLabel).toBe("One host");
    expect(main2.hostLabel).toBe("Two host");
    expect(main1.projectScope).toEqual({ kind: "logical-project", id: groupId, memberHostIds: ["h1", "h2"] });
    expect(main2.projectScope).toEqual(main1.projectScope);
    expect(main1.nodeIds).toEqual([
      "h1:agent:passive", "h1:agent:permission", "h1:agent:stale",
      "h1:agent:unread", "h1:agent:worker", "h1:native:worker:child",
    ]);

    expect(projection.counts).toEqual({
      nodes: 12, managed: 10, native: 2, current: 11, lastKnown: 1,
      errors: 2, needsInput: 1, working: 4, waiting: 1, unread: 1,
      idle: 2, finished: 2, closed: 0, canceled: 0, unknown: 0,
      unknownRosters: 2,
    });
    expect(projection.coverage.complete).toBe(false);
    expect(projection.coverage.unknownRosterIds).toEqual(["h1:agent:loose", "h1:agent:stale"]);
    expect(projection.coverageLabel).toBe("Native roster unknown; Native roster last known");
    expect(projection.filteredCount).toBe(12);
    expect(projection.rows).toHaveLength(12);
    expect(projection.selectedOutsideFilter).toBeNull();
  });

  it("keeps status filter precedence and changes rows without altering projects, workspaces or counts", () => {
    const model = operationsFixture();
    const all = buildOperations(model, null, "all", null);
    const errors = buildOperations(model, null, "errors", "h1:agent:worker");
    const needsInput = buildOperations(model, null, "needs-input", null);
    const working = buildOperations(model, null, "working", null);
    const waiting = buildOperations(model, null, "waiting", null);
    const unread = buildOperations(model, null, "unread", null);

    const byId = new Map(model.nodes.map(item => [item.id, item]));
    expect(matchesTaskFilter(byId.get("h2:agent:error-permission")!, "errors")).toBe(true);
    expect(matchesTaskFilter(byId.get("h2:agent:error-permission")!, "needs-input")).toBe(false);
    expect(matchesTaskFilter(byId.get("h2:agent:error-permission")!, "waiting")).toBe(false);
    expect(matchesTaskFilter(byId.get("h1:agent:permission")!, "needs-input")).toBe(true);
    expect(matchesTaskFilter(byId.get("h1:agent:permission")!, "waiting")).toBe(false);
    expect(matchesTaskFilter(byId.get("h1:agent:passive")!, "waiting")).toBe(true);
    expect(matchesTaskFilter(byId.get("h1:agent:passive")!, "needs-input")).toBe(false);
    expect(matchesTaskFilter(byId.get("h1:agent:unread")!, "unread")).toBe(true);
    expect(matchesTaskFilter(byId.get("h1:agent:stale")!, "working")).toBe(true);

    expect(errors.rows.map(row => row.id)).toEqual(["h2:agent:broken", "h2:agent:error-permission"]);
    expect(needsInput.rows.map(row => row.id)).toEqual(["h1:agent:permission"]);
    expect(working.rows.map(row => row.id)).toEqual([
      "h1:agent:delegated", "h1:agent:stale", "h1:agent:worker", "h1:native:worker:child",
    ]);
    expect(waiting.rows.map(row => row.id)).toEqual(["h1:agent:passive"]);
    expect(unread.rows.map(row => row.id)).toEqual(["h1:agent:unread"]);
    expect(errors.filteredCount).toBe(2);

    const groupId = logicalProjectId("group-1");
    const matchingProjects = errors.projects.filter(project => operationFilterCount(project.counts, errors.filter) > 0);
    expect(matchingProjects.map(project => project.id)).toEqual([groupId]);
    expect(matchingProjects[0]).toMatchObject({ workspaceCount: 2, counts: { nodes: 9, errors: 2 } });
    const matchingWorkspaces = errors.workspaces.filter(workspace =>
      matchingProjects[0]!.workspaceIds.includes(workspace.id) && operationFilterCount(workspace.counts, errors.filter) > 0);
    expect(matchingWorkspaces.map(workspace => workspace.id)).toEqual(["h2:workspace:a"]);
    expect(operationFilterCount(matchingProjects[0]!.counts, "all")).toBe(9);
    expect(operationFilterCount(matchingProjects[0]!.counts, "needs-input")).toBe(1);

    for (const projection of [errors, needsInput, working, waiting, unread]) {
      expect(projection.projects).toEqual(all.projects);
      expect(projection.workspaces).toEqual(all.workspaces);
      expect(projection.counts).toEqual(all.counts);
      expect(projection.coverage).toEqual(all.coverage);
      expect(projection.coverageLabel).toEqual(all.coverageLabel);
    }

    expect(errors.selectedOutsideFilter?.id).toBe("h1:agent:worker");
    expect(errors.selectedOutsideFilter?.statusLabel).toBe("Working");
    expect(errors.rows.some(row => row.id === "h1:agent:worker")).toBe(false);
    expect(buildOperations(model, null, "all", "h1:agent:worker").selectedOutsideFilter).toBeNull();
    expect(buildOperations(model, null, "all", "missing").selectedOutsideFilter).toBeNull();
    expect(buildOperations(model, null, "errors", null).selectedOutsideFilter).toBeNull();
  });

  it("orders urgent work first initially and retains prior relative order during events", () => {
    const model = operationsFixture();
    const initial = buildOperations(model, null, "all", null);
    expect(initial.rows.map(row => row.id)).toEqual([
      "h2:agent:broken",
      "h2:agent:error-permission",
      "h1:agent:permission",
      "h1:agent:unread",
      "h1:agent:delegated",
      "h1:agent:passive",
      "h1:agent:stale",
      "h1:agent:worker",
      "h1:native:worker:child",
      "h1:agent:loose",
      "h2:agent:orphan",
      "h2:native:broken:child",
    ]);

    const prior = ["h1:agent:unread", "h1:agent:worker", "h2:agent:broken"];
    const updated: OverviewModel = {
      ...model,
      nodes: model.nodes.map(item => item.id === "h1:agent:worker"
        ? { ...item, state: "error" as const, attention: true, attentionReason: "error" as const }
        : item.id === "h1:agent:unread"
          ? { ...item, state: "working" as const, attention: false, attentionReason: null }
          : item),
    };
    const stable = buildOperations(updated, null, "all", null, prior);
    expect(stable.rows.slice(0, 3).map(row => row.id)).toEqual(prior);
    expect(stable.rows.map(row => row.id).filter(id => !prior.includes(id))).toEqual(
      buildOperations(updated, null, "all", null).rows.map(row => row.id).filter(id => !prior.includes(id)),
    );

    const withNew: OverviewModel = {
      ...updated,
      nodes: [
        ...updated.nodes,
        node({
          id: "h1:agent:new-error",
          hostId: "h1",
          label: "New error",
          state: "error",
          attention: true,
          attentionReason: "error",
        }),
      ],
    };
    const next = buildOperations(withNew, null, "all", null, prior);
    expect(next.rows.slice(0, 3).map(row => row.id)).toEqual(prior);
    expect(next.rows[3]?.id).toBe("h1:agent:new-error");
    expect(next.rows.filter(row => row.id === "h1:agent:worker")).toHaveLength(1);
  });

  it("separates current and last-known status and reports partial hosts without confident zeros", () => {
    const model = operationsFixture();
    const all = buildOperations(model, null, "all", null);
    expect(all.rows.find(row => row.id === "h1:agent:stale")).toMatchObject({
      freshness: "stale",
      lastKnown: true,
      status: "working",
      statusLabel: "Last known · working",
    });
    expect(all.rows.find(row => row.id === "h1:agent:unread")?.statusLabel).toBe("Finished · unread result");
    expect(all.rows.find(row => row.id === "h1:agent:permission")?.statusLabel).toBe("Waiting for permission");
    expect(all.rows.find(row => row.id === "h1:agent:passive")?.statusLabel).toBe("Waiting");
    expect(all.rows.find(row => row.id === "h2:agent:error-permission")?.statusLabel).toBe("Error");

    const loading = {
      ...model,
      hosts: model.hosts.map(item => item.id === "h1"
        ? { ...item, readiness: { ...item.readiness, workspaces: false } }
        : item),
    };
    const loadingGroup = buildOperations(loading, { kind: "logical-project", id: logicalProjectId("group-1") }, "all", null);
    expect(loadingGroup.coverage.complete).toBe(false);
    expect(loadingGroup.coverageLabel).toContain("Loading · partial");
    expect(loadingGroup.coverage.hosts.find(item => item.hostId === "h1")).toMatchObject({ current: false, issue: "Loading · partial" });
    expect(loadingGroup.counts.nodes).toBe(9);

    const offline = {
      ...model,
      hosts: model.hosts.map(item => item.id === "h2"
        ? { ...item, connection: "disconnected" as const, readiness: { projects: false, workspaces: false, agents: false }, freshness: "stale" as const }
        : item),
    };
    const offlineEmpty = buildOperations(offline, { kind: "project", id: "h2:project:solo" }, "all", null);
    expect(offlineEmpty.counts.nodes).toBe(0);
    expect(offlineEmpty.coverage.complete).toBe(false);
    expect(offlineEmpty.coverageLabel).toBe("Offline · last known");
    expect(offlineEmpty.coverage.hosts).toEqual([{ hostId: "h2", hostLabel: "Two host", current: false, issue: "Offline · last known" }]);

    const unknownRoster = {
      ...model,
      nodes: model.nodes.map(item => item.id === "h1:agent:worker"
        ? { ...item, rosterAvailability: "unknown" as const, rosterFreshness: "refreshing" as const }
        : item),
    };
    const groupWithUnknown = buildOperations(unknownRoster, { kind: "logical-project", id: logicalProjectId("group-1") }, "all", null);
    expect(groupWithUnknown.counts.unknownRosters).toBe(2);
    expect(groupWithUnknown.coverage.unknownRosterIds).toEqual(["h1:agent:stale", "h1:agent:worker"]);
    expect(groupWithUnknown.coverageLabel).toBe("Native roster last known; Native roster unknown");
    expect(groupWithUnknown.rows.find(row => row.id === "h1:agent:worker")?.rosterIssue).toBe("Native roster unknown");

    const unloadedRoster = {
      ...model,
      nodes: model.nodes.map(item => item.id === "h1:agent:worker"
        ? { ...item, rosterAvailability: "not_resident" as const, rosterFreshness: "current" as const }
        : item),
    };
    expect(buildOperations(unloadedRoster, { kind: "logical-project", id: logicalProjectId("group-1") }, "all", null).coverageLabel)
      .toBe("Native roster last known; Native roster not loaded");
  });

  it("handles projectless Unassigned scopes, missing parents and explicit delegation facts only", () => {
    const model = operationsFixture();
    const h1Unassigned = buildOperations(model, { kind: "unassigned", id: unassignedScopeId("h1") }, "all", null);
    expect(h1Unassigned.rows.map(row => row.id)).toEqual(["h1:agent:loose"]);
    expect(h1Unassigned.rows[0]).toMatchObject({
      scope: { kind: "workspace", id: "h1:workspace:loose" },
      workspaceId: "h1:workspace:loose",
      workspaceName: "Loose workspace",
      projectName: "Unassigned",
      projectScope: { kind: "unassigned", id: unassignedScopeId("h1") },
      parentId: null,
      parentLabel: null,
      delegationParentId: null,
      delegationParentLabel: null,
    });
    expect(h1Unassigned.counts).toMatchObject({ nodes: 1, managed: 1, current: 1, unknownRosters: 1 });
    expect(h1Unassigned.coverageLabel).toBe("Native roster unknown");

    const h2Unassigned = buildOperations(model, { kind: "unassigned", id: unassignedScopeId("h2") }, "all", null);
    expect(h2Unassigned.rows.map(row => row.id)).toEqual(["h2:agent:orphan"]);
    expect(h2Unassigned.rows[0]).toMatchObject({
      scope: { kind: "unassigned", id: unassignedScopeId("h2") },
      workspaceId: null,
      workspaceName: null,
      projectScope: { kind: "unassigned", id: unassignedScopeId("h2") },
    });

    const solo = buildOperations(model, { kind: "project", id: "h1:project:solo" }, "all", null);
    expect(solo.rows.map(row => row.id)).toEqual(["h1:agent:delegated"]);
    expect(solo.rows[0]).toMatchObject({
      parentId: null,
      parentLabel: null,
      delegationParentId: "h2:agent:broken",
      delegationParentLabel: "Broken",
    });
    expect(Object.keys(solo.rows[0]!)).not.toContain("coordinator");

    const workspace = buildOperations(model, { kind: "workspace", id: "h2:workspace:a" }, "all", null);
    const orphanChild = workspace.rows.find(row => row.id === "h2:native:broken:child")!;
    expect(orphanChild).toMatchObject({
      kind: "provider-subagent",
      parentId: "h2:native:broken:missing",
      parentLabel: null,
      delegationParentId: null,
      delegationParentLabel: null,
      scope: { kind: "workspace", id: "h2:workspace:a" },
    });
    const child = buildOperations(model, { kind: "workspace", id: "h1:workspace:a" }, "all", null)
      .rows.find(row => row.id === "h1:native:worker:child")!;
    expect(child).toMatchObject({ parentId: "h1:agent:worker", parentLabel: "Worker" });
  });

  it("deduplicates model IDs, keeps host-qualified duplicates distinct and disambiguates equal host labels", () => {
    const base = operationsFixture();
    const duplicateNode: OverviewModel = {
      ...base,
      nodes: [
        ...base.nodes,
        { ...base.nodes[0]!, state: "error", attention: true, attentionReason: "error", label: "Duplicate worker" },
      ],
    };
    const deduped = buildOperations(duplicateNode, null, "all", null);
    expect(deduped.counts.nodes).toBe(12);
    expect(deduped.counts.errors).toBe(2);
    expect(deduped.rows.filter(row => row.id === "h1:agent:worker")).toHaveLength(1);
    expect(deduped.rows.find(row => row.id === "h1:agent:worker")).toMatchObject({ label: "Worker", status: "working" });

    const duplicateWorkspace: OverviewModel = {
      ...base,
      workspaces: [...base.workspaces, { ...base.workspaces[0]! }],
    };
    expect(buildOperations(duplicateWorkspace, null, "all", null).workspaces).toHaveLength(5);

    const localDuplicates: OverviewModel = {
      hosts: [host("h1", "Laptop"), host("h2", "Laptop")],
      projects: [
        { id: "h1:project:same", hostId: "h1", projectId: "same", name: "Same", workspaceIds: [] },
        { id: "h2:project:same", hostId: "h2", projectId: "same", name: "Same", workspaceIds: [] },
      ],
      workspaces: [
        { id: "h1:workspace:same", hostId: "h1", projectId: "same", projectDisplayId: "h1:project:same", name: "Same workspace", projectName: "Same", agentIds: [] },
        { id: "h2:workspace:same", hostId: "h2", projectId: "same", projectDisplayId: "h2:project:same", name: "Same workspace", projectName: "Same", agentIds: [] },
      ],
      nodes: [
        node({ id: "h1:agent:same", hostId: "h1", workspaceId: "h1:workspace:same", managedAgentId: "same", label: "Same agent", state: "working" }),
        node({ id: "h2:agent:same", hostId: "h2", workspaceId: "h2:workspace:same", managedAgentId: "same", label: "Same agent", state: "working" }),
      ],
      edges: [],
      events: [],
      revision: 1,
    };
    const distinct = buildOperations(localDuplicates, null, "all", null);
    expect(distinct.counts).toMatchObject({ nodes: 2, managed: 2, current: 2, working: 2 });
    expect(distinct.rows.map(row => row.id)).toEqual(["h1:agent:same", "h2:agent:same"]);
    expect(distinct.projects.map(project => [project.id, project.hostLabels])).toEqual([
      ["h1:project:same", ["h1"]],
      ["h2:project:same", ["h2"]],
    ]);
    expect(distinct.workspaces.map(workspace => [workspace.id, workspace.hostLabel])).toEqual([
      ["h1:workspace:same", "h1"],
      ["h2:workspace:same", "h2"],
    ]);
  });

  it("keeps equal-named unrelated projects separate and empty logical groups visible", () => {
    const model: OverviewModel = {
      hosts: [host("h1", "One host"), host("h2", "Two host")],
      projects: [
        { id: "h1:project:empty-a", hostId: "h1", projectId: "empty-a", name: "Same name", logicalGroupId: "empty-group", workspaceIds: [] },
        { id: "h2:project:empty-b", hostId: "h2", projectId: "empty-b", name: "Other name", logicalGroupId: "empty-group", workspaceIds: [] },
        { id: "h1:project:unrelated", hostId: "h1", projectId: "unrelated", name: "Same name", workspaceIds: [] },
      ],
      workspaces: [],
      nodes: [],
      edges: [],
      events: [],
      revision: 1,
    };
    const projection = buildOperations(deepFreeze(model), null, "all", null);
    expect(projection.projects.map(project => project.id)).toEqual([
      "h1:project:unrelated",
      logicalProjectId("empty-group"),
    ].sort((left, right) => left.localeCompare(right)));
    const emptyGroup = projection.projects.find(project => project.kind === "logical-project")!;
    expect(emptyGroup).toMatchObject({
      name: "Same name",
      hostCount: 2,
      workspaceCount: 0,
      coverageLabel: "Current",
      statusSummary: "No known agents",
      accessibleSummary: "Same name. 2 hosts · 0 workspaces · One host, Two host. 0 known agents. No known agents. Current",
    });
    expect(emptyGroup.counts.nodes).toBe(0);
    expect(projection.projects.find(project => project.id === "h1:project:unrelated")?.coverageLabel).toBe("Current");
  });

  it("preserves logical-project scope rows and counts without mutating frozen inputs or ordering arrays", () => {
    const frozen = deepFreeze(operationsFixture());
    const previous = deepFreeze(["h2:agent:broken", "h1:agent:permission"]);
    const before = JSON.stringify(frozen);
    const groupId = logicalProjectId("group-1");
    const projection = buildOperations(
      frozen,
      { kind: "logical-project", id: groupId, memberHostIds: ["h1", "h2"] },
      "all",
      "h1:agent:permission",
      previous,
    );
    expect(JSON.stringify(frozen)).toBe(before);
    expect(projection.rows.map(row => row.id)).toEqual([
      "h2:agent:broken",
      "h1:agent:permission",
      "h2:agent:error-permission",
      "h1:agent:unread",
      "h1:agent:passive",
      "h1:agent:stale",
      "h1:agent:worker",
      "h1:native:worker:child",
      "h2:native:broken:child",
    ]);
    expect(projection.counts).toMatchObject({
      nodes: 9, managed: 7, native: 2, current: 8, lastKnown: 1,
      errors: 2, needsInput: 1, working: 3, waiting: 1, unread: 1, unknownRosters: 1,
    });
    expect(projection.selectedOutsideFilter).toBeNull();
    expect(projection.coverageLabel).toBe("Native roster last known");
  });
});
