import { describe, expect, it } from "vitest";
import { groupedFixture, groupingId } from "../acceptance/grouped-fixture";
import { logicalProjectId, logicalProjects, logicalProjectDetail, memberCoverage } from "../client/logical-projects";
import { StableLayout } from "../client/layout";
import { nativeGraphLayout } from "../client/native-layout";
import { buildOwnershipIndex } from "../client/normalize";
import { initialPresentation, parentScope, reconcilePresentation, scopedNodes } from "../client/presentation";
import { createProjectView, projectView } from "../client/project-filter";
import { ActivityTracker, aggregateOwnedActivity } from "../client/activity";
import { hostForDisplayId } from "../shared/hosts";

const groupId = logicalProjectId(groupingId);
describe("logical project presentation", () => {
  it("adds one display root and preserves exact ownership and all real IDs", () => {
    const model = groupedFixture(), before = JSON.stringify(model), ownership = buildOwnershipIndex(model);
    const layout = new StableLayout().update(model, 1200, 900);
    expect(layout.projects.map(project => project.id).sort()).toEqual([groupId, "third:project:unrelated"].sort());
    expect(layout.nodes.get("second:workspace:same")?.parentId).toBe("second:project:same");
    expect(layout.nodes.get("second:project:same")?.parentId).toBe(groupId);
    expect(ownership.projectByNode.get("second:agent:same")).toBe("second:project:same");
    expect(ownership.parentByNode.has(groupId)).toBe(false);
    expect(hostForDisplayId(groupId)).toBeUndefined();
    expect(JSON.stringify(model)).toBe(before);
    expect(logicalProjectDetail(model, logicalProjects(model)[0]!)).toBe("3 host copies · 2 workspaces · 2 agents · 2 subagents");
    const totals = aggregateOwnedActivity(model, ownership, new ActivityTracker(), Date.now());
    expect(totals.get(groupId)).toMatchObject({ managed: 2, native: 2, working: 4 });
    expect(totals.get("second:project:same")).toMatchObject({ managed: 1, native: 1, working: 2 });
  });
  it("keeps singleton/empty groups, explicit empty selection and exact member filters", () => {
    const model = groupedFixture();
    const filtered = projectView(model, ["third:project:empty"]).model;
    expect(logicalProjects(filtered)[0]?.id).toBe(groupId);
    expect(logicalProjectDetail(filtered, logicalProjects(filtered)[0]!)).toBe("1 host copy · 0 workspaces · 0 agents");
    expect(new StableLayout().update(filtered, 900, 700).nodes.size).toBe(2);
    expect(nativeGraphLayout(projectView(model, []).model, null, 360).nodes).toEqual([]);
    expect(projectView(model, [groupId]).unavailableProjectIds).toEqual([groupId]);
  });
  it("retains group focus, selection and expansion through partial/offline updates and membership moves", () => {
    const model = groupedFixture();
    const state = { ...initialPresentation(), scope: { kind: "logical-project" as const, id: groupId, memberHostIds: ["first", "second", "third"] }, selectedId: "second:agent:same", groups: new Map([["inactive", "expanded" as const]]) };
    const offline = { ...model, hosts: model.hosts.map(host => host.id === "second" ? { ...host, connection: "disconnected" as const, readiness: { projects: false, workspaces: false, agents: false } } : host) };
    expect(reconcilePresentation(state, offline)).toBe(state);
    expect(memberCoverage(offline, model.projects[1]!)).toBe("Offline · last known");
    expect(logicalProjectDetail(offline, logicalProjects(offline)[0]!)).toContain("partial / last known");
    const moved = { ...model, projects: model.projects.map(project => project.id === "second:project:same" ? { ...project, logicalGroupId: "other" } : project) };
    expect(reconcilePresentation(state, moved).scope?.memberHostIds).toEqual(["first", "third"]);
    expect(scopedNodes(moved, state.scope).map(node => node.id)).not.toContain(state.selectedId);
    expect(reconcilePresentation(state, { ...offline, projects: [], workspaces: [], nodes: [] })).toMatchObject({ scope: state.scope, selectedId: state.selectedId });
    const gone = { ...model, projects: model.projects.map(project => ({ ...project, logicalGroupId: undefined })) };
    expect(reconcilePresentation(state, gone)).toMatchObject({ scope: null, selectedId: state.selectedId, groups: state.groups });
    expect(parentScope({ kind: "workspace", id: "second:workspace:same" }, model)).toEqual({ kind: "project", id: "second:project:same" });
    expect(parentScope({ kind: "project", id: "second:project:same" }, model)).toEqual(state.scope);
  });
  it("keeps conflicting groups separate even when a filter hides the duplicate", () => {
    const model = groupedFixture();
    const conflict = { ...model, projects: model.projects.map(item => ({ ...item, logicalGroupId: groupingId })) };
    expect(logicalProjects(conflict)).toEqual([]);
    const subset = projectView(conflict, ["first:project:same", "third:project:empty"]).model;
    expect(logicalProjects(subset)).toEqual([]);
    expect(subset.projects.map(item => item.id)).toEqual(["first:project:same", "third:project:empty"]);
  });
  it("retains a newly joined host through refresh and distinguishes missing counts from zero", () => {
    const model = groupedFixture();
    const state = { ...initialPresentation(), scope: { kind: "logical-project" as const, id: groupId, memberHostIds: ["first"] } };
    const joined = reconcilePresentation(state, model);
    const loading = { ...model, hosts: model.hosts.map(host => host.id === "third"
      ? { ...host, readiness: { projects: true, workspaces: false, agents: false } } : host) };
    const empty = projectView(loading, ["third:project:empty"]).model;
    expect(logicalProjectDetail(empty, logicalProjects(empty)[0]!)).toContain("? workspaces · ? agents");
    expect(reconcilePresentation(joined, { ...loading, projects: [] }).scope).toEqual(joined.scope);
    expect(reconcilePresentation(joined, { ...model, projects: [] }).scope).toBeNull();
  });
  it("touch navigation drills group → member → workspace without merging equal names", () => {
    const model = groupedFixture();
    expect(nativeGraphLayout(model, null, 360).nodes.map(node => node.id)).toEqual([groupId, "third:project:unrelated"]);
    const group = nativeGraphLayout(model, { kind: "logical-project", id: groupId }, 360);
    expect(group.nodes.map(node => node.id)).toEqual([groupId, "first:project:same", "second:project:same", "third:project:empty"]);
    expect(group.nodes.find(node => node.id === "second:project:same")?.label).toBe("second host · Remote checkout");
    expect(nativeGraphLayout(model, { kind: "project", id: "second:project:same" }, 360).nodes.map(node => node.id)).toEqual(["second:project:same", "second:workspace:same"]);
  });
  it("event-only publications retain filtered graph references and cached geometry", () => {
    const model = groupedFixture(), view = createProjectView(), engine = new StableLayout();
    const first = view(model, null), layout = engine.update(first.model, 1200, 900);
    const second = view({ ...model, revision: 2, events: [{ id: "event", hostId: "second", nodeId: "second:agent:same", kind: "activity", timestamp: Date.now() }] }, null);
    expect(second.model.projects).toBe(first.model.projects);
    expect(second.visibleNodeIds).toBe(first.visibleNodeIds);
    const updated = engine.update(second.model, 1200, 900);
    expect(updated.projects[0]!.edges).toBe(layout.projects[0]!.edges);
    expect(updated.projects.map(project => project.position)).toEqual(layout.projects.map(project => project.position));
    engine.update(view(model, ["third:project:empty"]).model, 1200, 900);
    const restored = engine.update(view(model, null).model, 1200, 900);
    expect(restored.delegationEdges).toBe(layout.delegationEdges);
    expect(restored.projects.find(item => item.id === "third:project:unrelated")!.edges)
      .toBe(layout.projects.find(item => item.id === "third:project:unrelated")!.edges);
  });
});
