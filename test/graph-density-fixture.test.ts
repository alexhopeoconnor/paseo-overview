import { describe, expect, it } from "vitest";
import {
  graphDensityAnchors,
  graphDensityComposition,
  graphDensityFixture,
} from "../acceptance/graph-density-fixture";
import { representativeOperationsFixture } from "../acceptance/operations-fixture";
import { inactiveGroupId, inactiveGroups, inactiveStatusCounts } from "../client/collapse";
import { logicalProjectId, logicalProjects } from "../client/logical-projects";
import { buildOwnershipIndex } from "../client/normalize";
import { logicalProjectGroups, projectView } from "../client/project-filter";
import { hasError, needsInput, unreadFinished } from "../client/status";
import { hostForDisplayId, isHostAuthoritative } from "../shared/hosts";
import type { OverviewState } from "../shared/model";
import { unassignedScopeId } from "../shared/presentation";

const ALL_STATES: readonly OverviewState[] = ["working", "waiting", "idle", "finished", "closed", "canceled", "error", "unknown"];

describe("graph density fixture", () => {
  it("matches the declared screenshot-density composition exactly", () => {
    const model = graphDensityFixture();

    expect(model.hosts).toHaveLength(graphDensityComposition.hosts);
    expect(model.projects).toHaveLength(graphDensityComposition.projects);
    expect(model.workspaces).toHaveLength(graphDensityComposition.workspaces);
    expect(model.nodes).toHaveLength(graphDensityComposition.nodes);
    expect(model.nodes.filter(node => node.kind === "agent")).toHaveLength(graphDensityComposition.managedNodes);
    expect(model.nodes.filter(node => node.kind === "provider-subagent"))
      .toHaveLength(graphDensityComposition.providerSubagentNodes);
    expect(model.nodes.filter(node => node.workspaceId === null)).toHaveLength(graphDensityComposition.workspaceLessAgents);
    expect(model.revision).toBe(1);
    expect(model.events).toEqual([]);
    expect(model.recentCommunications).toBeUndefined();

    const perHost: Record<string, number> = {};
    for (const node of model.nodes) perHost[node.hostId] = (perHost[node.hostId] ?? 0) + 1;
    expect(perHost).toEqual({ ...graphDensityComposition.perHostNodes });

    // Derived relationships, counted independently of the builder:
    // project→workspace membership, workspace→agent membership for top-level
    // nodes, parent-child membership, and explicit delegation edges.
    const projectWorkspaceCount = model.workspaces.filter(workspace => workspace.projectDisplayId !== null).length;
    const parentChildCount = model.nodes.filter(node => node.parentId).length;
    const topLevelCount = model.nodes.filter(node => node.workspaceId !== null && !node.parentId).length;
    const delegationCount = model.nodes.filter(node => node.delegationParentId && node.delegationParentId !== node.id).length;
    expect(projectWorkspaceCount).toBe(graphDensityComposition.ownedWorkspaces);
    expect(parentChildCount).toBe(graphDensityComposition.providerSubagentNodes);
    expect(model.edges.filter(edge => edge.kind === "membership"))
      .toHaveLength(projectWorkspaceCount + topLevelCount + parentChildCount);
    expect(model.edges.filter(edge => edge.kind === "delegation")).toHaveLength(delegationCount);
    expect(delegationCount).toBe(2);
    expect(model.edges).toHaveLength(graphDensityComposition.edges);
  });

  it("counts 31 displayed logical roots separately from Unassigned scopes", () => {
    const model = graphDensityFixture();
    const groups = logicalProjects(model);
    const ungrouped = model.projects.filter(project => !project.logicalGroupId);
    const headerGroups = logicalProjectGroups(model.projects);
    const derivedRootCount = model.projects.length - headerGroups.reduce((sum, group) => sum + group.projectIds.length - 1, 0);

    expect(groups).toHaveLength(graphDensityComposition.logicalGroups);
    expect(ungrouped).toHaveLength(graphDensityComposition.ungroupedProjects);
    expect(groups.length + ungrouped.length).toBe(graphDensityComposition.displayedRoots);
    expect(derivedRootCount).toBe(graphDensityComposition.displayedRoots);
    // Unassigned workspaces never appear as projects or roots.
    expect(model.projects.every(project => typeof project.projectId === "string")).toBe(true);
    expect(model.workspaces.filter(workspace => workspace.projectDisplayId === null))
      .toHaveLength(graphDensityComposition.unassignedWorkspaces);

    const anchors = graphDensityAnchors();
    const crowded = groups.find(group => group.id === logicalProjectId(anchors.crowdedGroupId))!;
    expect(crowded.members.map(member => member.id).sort())
      .toEqual([...Object.values(anchors.crowdedProjectIds)].sort());

    const alphaUnassigned = projectView(model, [unassignedScopeId("density-host-alpha")]).model;
    expect(alphaUnassigned.projects).toHaveLength(0);
    expect(alphaUnassigned.workspaces.map(workspace => workspace.id)).toEqual([anchors.unassignedWorkspaceIds[0]]);
    expect(alphaUnassigned.nodes.length).toBeGreaterThan(0);

    const betaUnassigned = projectView(model, [unassignedScopeId("density-host-beta")]).model;
    expect(betaUnassigned.workspaces.map(workspace => workspace.id)).toEqual([anchors.unassignedWorkspaceIds[1]]);

    const gammaUnassigned = projectView(model, [unassignedScopeId("density-host-gamma")]).model;
    expect(gammaUnassigned.nodes.map(node => node.id)).toEqual([anchors.orphanAgentIds[1]]);
  });

  it("keeps host-qualified identities, ownership and edge invariants", () => {
    const model = graphDensityFixture();
    const hostIds = new Set(model.hosts.map(host => host.id));
    expect(hostIds.size).toBe(model.hosts.length);

    const projectById = new Map(model.projects.map(project => [project.id, project]));
    const workspaceById = new Map(model.workspaces.map(workspace => [workspace.id, workspace]));
    const nodeById = new Map(model.nodes.map(node => [node.id, node]));
    expect(projectById.size).toBe(model.projects.length);
    expect(workspaceById.size).toBe(model.workspaces.length);
    expect(nodeById.size).toBe(model.nodes.length);

    for (const project of model.projects) {
      expect(hostIds.has(project.hostId)).toBe(true);
      expect(hostForDisplayId(project.id)).toBe(project.hostId);
      expect(project.workspaceIds).toEqual(
        model.workspaces.filter(workspace => workspace.projectDisplayId === project.id).map(workspace => workspace.id));
    }
    for (const workspace of model.workspaces) {
      expect(hostIds.has(workspace.hostId)).toBe(true);
      expect(hostForDisplayId(workspace.id)).toBe(workspace.hostId);
      if (workspace.projectDisplayId !== null) {
        const owner = projectById.get(workspace.projectDisplayId);
        expect(owner).toBeDefined();
        expect(owner?.hostId).toBe(workspace.hostId);
        expect(owner?.workspaceIds).toContain(workspace.id);
      }
      expect(workspace.agentIds).toEqual(
        model.nodes.filter(node => node.workspaceId === workspace.id).map(node => node.id));
    }
    for (const node of model.nodes) {
      expect(["agent", "provider-subagent"]).toContain(node.kind);
      expect(hostIds.has(node.hostId)).toBe(true);
      expect(hostForDisplayId(node.id)).toBe(node.hostId);
      expect(node.managedAgentId.length).toBeGreaterThan(0);
      if (node.workspaceId !== null) {
        const workspace = workspaceById.get(node.workspaceId);
        expect(workspace).toBeDefined();
        expect(workspace?.hostId).toBe(node.hostId);
      }
      if (node.parentId) {
        const parent = nodeById.get(node.parentId);
        expect(parent).toBeDefined();
        expect(parent?.hostId).toBe(node.hostId);
        expect(parent?.workspaceId).toBe(node.workspaceId);
      }
      if (node.kind === "provider-subagent") {
        expect(node.providerSubagentId).toBeTruthy();
        expect(node.parentId).toBeTruthy();
        expect(nodeById.get(node.parentId!)?.managedAgentId).toBe(node.managedAgentId);
      }
    }

    const validIds = new Set([...projectById.keys(), ...workspaceById.keys(), ...nodeById.keys()]);
    const edgeIds = new Set<string>();
    for (const edge of model.edges) {
      expect(edgeIds.has(edge.id)).toBe(false);
      edgeIds.add(edge.id);
      expect(validIds.has(edge.source)).toBe(true);
      expect(validIds.has(edge.target)).toBe(true);
    }

    const ownership = buildOwnershipIndex(model);
    const ownedWorkspaces = model.workspaces.filter(workspace => ownership.projectByNode.has(workspace.id));
    expect(ownedWorkspaces).toHaveLength(graphDensityComposition.ownedWorkspaces);
    const ownedNodes = model.nodes.filter(node => ownership.projectByNode.has(node.id));
    const unownedNodes = model.nodes.filter(node => !ownership.projectByNode.has(node.id));
    expect(ownedNodes.length + unownedNodes.length).toBe(graphDensityComposition.nodes);
    const anchors = graphDensityAnchors();
    // Unowned = workspace-less agents plus agents inside Unassigned workspaces.
    const unassignedAgentIds = model.nodes
      .filter(node => node.workspaceId !== null && (anchors.unassignedWorkspaceIds as readonly string[]).includes(node.workspaceId))
      .map(node => node.id);
    expect(unownedNodes.map(node => node.id).sort())
      .toEqual([...anchors.orphanAgentIds, ...unassignedAgentIds].sort());
  });

  it("documents crowded, sparse, duplicate-name, nested and unknown/offline coverage", () => {
    const model = graphDensityFixture();
    const anchors = graphDensityAnchors();
    const ownership = buildOwnershipIndex(model);
    const nodeById = new Map(model.nodes.map(node => [node.id, node]));

    // Uneven crowded project: 135 / 33 / 10 displayed nodes per host copy.
    const crowdedCounts = Object.values(anchors.crowdedProjectIds).map(projectId => {
      const project = model.projects.find(item => item.id === projectId)!;
      return {
        workspaces: project.workspaceIds.length,
        nodes: model.nodes.filter(node => ownership.projectByNode.get(node.id) === projectId).length,
      };
    });
    expect(crowdedCounts).toEqual([
      { workspaces: 6, nodes: 135 },
      { workspaces: 3, nodes: 33 },
      { workspaces: 2, nodes: 10 },
    ]);

    // Dense workspace: 8 managed + 87 native; settled natives fold under m0.
    const denseNodes = model.nodes.filter(node => node.workspaceId === anchors.denseWorkspaceId);
    expect(denseNodes).toHaveLength(95);
    const denseParents = new Map(denseNodes.filter(node => node.parentId).map(node => [node.id, node.parentId!] as const));
    const collapsed = inactiveGroups(model, denseParents);
    const foldGroup = collapsed.groups.find(group => group.id === inactiveGroupId(anchors.denseFoldParentId))!;
    expect(foldGroup.memberIds).toHaveLength(83);
    expect(inactiveStatusCounts(foldGroup.memberIds.map(id => nodeById.get(id)!)))
      .toEqual({ finished: 80, idle: 1, closed: 1, canceled: 1, unread: 1 });
    expect(collapsed.hidden.get(anchors.denseFoldedUnreadNativeId)).toBe(foldGroup.id);
    expect(unreadFinished(nodeById.get(anchors.denseFoldedUnreadNativeId)!)).toBe(true);

    // Nested native: a provider-subagent whose parent is another provider-subagent.
    const nested = nodeById.get(anchors.nestedNativeId)!;
    const nestedParent = nodeById.get(anchors.nestedNativeParentId)!;
    expect(nested.kind).toBe("provider-subagent");
    expect(nestedParent.kind).toBe("provider-subagent");
    expect(nested.parentId).toBe(nestedParent.id);
    expect(nested.workspaceId).toBe(nestedParent.workspaceId);

    // Sparse projects: nine zero-workspace quiet roots.
    expect(anchors.sparseProjectIds).toHaveLength(9);
    for (const id of anchors.sparseProjectIds) {
      expect(model.projects.find(project => project.id === id)?.workspaceIds).toEqual([]);
    }

    // Duplicate names across hosts and an unrelated equal name.
    const [dupAlpha, dupBeta] = anchors.duplicateNameProjectIds.map(id => model.projects.find(project => project.id === id)!);
    expect(dupAlpha.name).toBe(dupBeta.name);
    expect(dupAlpha.id).not.toBe(dupBeta.id);
    expect(dupAlpha.projectId).not.toBe(dupBeta.projectId);
    const unrelated = model.projects.find(project => project.id === anchors.unrelatedEqualNameProjectId)!;
    const crowdedAlpha = model.projects.find(project => project.id === anchors.crowdedProjectIds.alpha)!;
    expect(unrelated.name).toBe(crowdedAlpha.name);
    expect(unrelated.logicalGroupId).toBeUndefined();
    expect(unrelated.id).not.toBe(crowdedAlpha.id);

    // Grouping metadata explicitly unknown on one solo project.
    const unknownGrouping = model.projects.find(project => project.id === anchors.unknownGroupingProjectId)!;
    expect(unknownGrouping.groupingKnown).toBe(false);
    expect(unknownGrouping.logicalGroupId).toBeUndefined();

    // Unknown roster coverage is exhaustive: exactly the anchored beta agents.
    expect(model.nodes.filter(node => node.rosterAvailability === "unknown").map(node => node.id).sort())
      .toEqual([...anchors.unknownRosterAgentIds].sort());
    for (const id of anchors.unknownRosterAgentIds) {
      const node = nodeById.get(id)!;
      expect(node.hostId).toBe(anchors.unknownRosterHostId);
      expect(node.rosterFreshness).toBe("refreshing");
    }
    expect(model.nodes.filter(node => node.rosterAvailability === "not_resident").map(node => node.id))
      .toEqual([anchors.notResidentAgentId]);

    // Offline host: disconnected, non-authoritative, entirely last-known.
    const offline = model.hosts.find(host => host.id === anchors.offlineHostId)!;
    expect(offline.connection).toBe("disconnected");
    expect(offline.readiness).toEqual({ projects: false, workspaces: false, agents: false });
    expect(offline.freshness).toBe("stale");
    expect(isHostAuthoritative(model, anchors.offlineHostId)).toBe(false);
    expect(isHostAuthoritative(model, "density-host-alpha")).toBe(true);
    expect(isHostAuthoritative(model, "density-host-beta")).toBe(true);
    const offlineNodes = model.nodes.filter(node => node.hostId === anchors.offlineHostId);
    expect(offlineNodes.length).toBeGreaterThan(0);
    expect(offlineNodes.every(node => node.freshness === "stale")).toBe(true);
    expect(offlineNodes.filter(node => node.kind === "agent").every(node => node.rosterFreshness === "stale")).toBe(true);

    // Cross-host delegation: live beta target and stale gamma target.
    const source = nodeById.get(anchors.delegationSourceId)!;
    expect(source.hostId).toBe("density-host-alpha");
    for (const [index, targetId] of anchors.delegationTargetIds.entries()) {
      const target = nodeById.get(targetId)!;
      expect(target.delegationParentId).toBe(source.id);
      expect(target.hostId).not.toBe(source.hostId);
      expect(target.hostId).toBe(anchors.hostIds[index + 1]);
      expect(model.edges).toContainEqual({
        id: `delegate:${target.id}`, source: source.id, target: target.id, kind: "delegation",
      });
    }
    expect(nodeById.get(anchors.delegationTargetIds[1]!)!.freshness).toBe("stale");

    // Every runtime state appears somewhere in the fleet.
    expect(new Set(model.nodes.map(node => node.state))).toEqual(new Set(ALL_STATES));
    expect(nodeById.get(anchors.unknownStateNodeId)!.state).toBe("unknown");
    expect(hasError(nodeById.get(anchors.statusSampleNodeIds.error)!)).toBe(true);
    expect(needsInput(nodeById.get(anchors.statusSampleNodeIds.waitingPermission)!)).toBe(true);
    expect(unreadFinished(nodeById.get(anchors.statusSampleNodeIds.unreadFinished)!)).toBe(true);
  });

  it("is deterministic, immutable per call, and disjoint from the representative fixture", () => {
    const first = graphDensityFixture();
    const second = graphDensityFixture();
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));

    const before = JSON.stringify(second);
    const tampered = graphDensityFixture();
    tampered.revision = 99;
    (tampered.nodes[0] as { label: string }).label = "tampered";
    expect(JSON.stringify(graphDensityFixture())).toBe(before);
    expect(JSON.stringify(second)).toBe(before);

    const representative = representativeOperationsFixture();
    const densityHosts = new Set(first.hosts.map(host => host.id));
    const representativeHosts = new Set(representative.hosts.map(host => host.id));
    for (const host of densityHosts) expect(representativeHosts.has(host)).toBe(false);
    const representativeIds = new Set<string>([
      ...representative.projects.map(project => project.id),
      ...representative.workspaces.map(workspace => workspace.id),
      ...representative.nodes.map(node => node.id),
    ]);
    for (const entity of [...first.projects, ...first.workspaces, ...first.nodes]) {
      expect(representativeIds.has(entity.id)).toBe(false);
    }

    // Every anchored identity resolves to a real entity of the expected kind.
    const model = graphDensityFixture();
    const anchors = graphDensityAnchors();
    const nodeById = new Map(model.nodes.map(node => [node.id, node]));
    const workspaceById = new Map(model.workspaces.map(workspace => [workspace.id, workspace]));
    const projectById = new Map(model.projects.map(project => [project.id, project]));
    const expectNode = (id: string) => { expect(nodeById.get(id)).toBeDefined(); };
    const expectWorkspace = (id: string) => { expect(workspaceById.get(id)).toBeDefined(); };
    const expectProject = (id: string) => { expect(projectById.get(id)).toBeDefined(); };
    expect(model.hosts.map(host => host.id)).toEqual([...anchors.hostIds]);
    expectWorkspace(anchors.denseWorkspaceId);
    expectNode(anchors.denseFoldParentId);
    expectNode(anchors.denseFoldedUnreadNativeId);
    expectNode(anchors.nestedNativeId);
    expectNode(anchors.nestedNativeParentId);
    expectNode(anchors.delegationSourceId);
    for (const id of anchors.delegationTargetIds) expectNode(id);
    for (const id of anchors.duplicateNameProjectIds) expectProject(id);
    expectProject(anchors.unrelatedEqualNameProjectId);
    expectProject(anchors.unknownGroupingProjectId);
    for (const id of anchors.unknownRosterAgentIds) expectNode(id);
    expectNode(anchors.notResidentAgentId);
    expectNode(anchors.unknownStateNodeId);
    for (const id of Object.values(anchors.statusSampleNodeIds)) expectNode(id);
    for (const id of anchors.unassignedWorkspaceIds) expectWorkspace(id);
    for (const id of anchors.orphanAgentIds) expectNode(id);
    for (const id of anchors.sparseProjectIds) expectProject(id);
    for (const id of Object.values(anchors.crowdedProjectIds)) expectProject(id);
  });
});
