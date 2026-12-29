import { describe, expect, it } from "vitest";
import {
  disconnectedLastKnownVariant,
  partialCoverageVariant,
  representativeOperationsAnchors,
  representativeOperationsFixture,
  stressOperationsFixture,
  unknownRosterVariant,
} from "../acceptance/operations-fixture";
import { inactiveGroups, inactiveGroupId } from "../client/collapse";
import { logicalProjectId, logicalProjects, memberIssue } from "../client/logical-projects";
import { buildOwnershipIndex } from "../client/normalize";
import { initialPresentation, reconcilePresentation } from "../client/presentation";
import { logicalProjectGroups, projectView } from "../client/project-filter";
import { hasError, needsInput, routineCompletion, statusLabel, unreadFinished } from "../client/status";
import { hostForDisplayId, isHostAuthoritative } from "../shared/hosts";
import type { OverviewModel } from "../shared/model";
import { unassignedScopeId } from "../shared/presentation";

function assertOwnershipAndIdentities(model: OverviewModel): void {
  const hostIds = new Set(model.hosts.map(host => host.id));
  expect(hostIds.size).toBe(model.hosts.length);

  const projectById = new Map(model.projects.map(project => [project.id, project]));
  expect(projectById.size).toBe(model.projects.length);
  for (const project of model.projects) {
    expect(hostIds.has(project.hostId)).toBe(true);
    expect(hostForDisplayId(project.id)).toBe(project.hostId);
  }

  const workspaceById = new Map(model.workspaces.map(workspace => [workspace.id, workspace]));
  expect(workspaceById.size).toBe(model.workspaces.length);
  for (const workspace of model.workspaces) {
    expect(hostIds.has(workspace.hostId)).toBe(true);
    expect(hostForDisplayId(workspace.id)).toBe(workspace.hostId);
    if (workspace.projectDisplayId !== null) {
      const owner = projectById.get(workspace.projectDisplayId);
      expect(owner).toBeDefined();
      expect(owner?.hostId).toBe(workspace.hostId);
      expect(owner?.workspaceIds).toContain(workspace.id);
    }
    const expectedAgentIds = model.nodes.filter(node => node.workspaceId === workspace.id).map(node => node.id);
    expect(workspace.agentIds).toEqual(expectedAgentIds);
  }

  for (const project of model.projects) {
    const ownedWorkspaces = model.workspaces.filter(workspace => workspace.projectDisplayId === project.id).map(workspace => workspace.id);
    expect(project.workspaceIds).toEqual(ownedWorkspaces);
  }

  const nodeById = new Map(model.nodes.map(node => [node.id, node]));
  expect(nodeById.size).toBe(model.nodes.length);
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
    }
    if (node.kind === "provider-subagent") {
      expect(node.providerSubagentId).toBeTruthy();
      expect(node.parentId).toBeTruthy();
      const parent = nodeById.get(node.parentId!);
      expect(parent?.managedAgentId).toBe(node.managedAgentId);
    }
  }

  const validTargets = new Set<string>([...projectById.keys(), ...workspaceById.keys(), ...nodeById.keys()]);
  const edgeIds = new Set<string>();
  for (const edge of model.edges) {
    expect(edgeIds.has(edge.id)).toBe(false);
    edgeIds.add(edge.id);
    expect(validTargets.has(edge.source)).toBe(true);
    expect(validTargets.has(edge.target)).toBe(true);
  }
}

describe("operations acceptance fixtures", () => {
  it("matches exact representative fleet cardinalities and independently derived relationships", () => {
    const model = representativeOperationsFixture();
    const anchors = representativeOperationsAnchors();

    expect(model.hosts).toHaveLength(3);
    expect(model.projects).toHaveLength(50);
    expect(model.workspaces).toHaveLength(49);
    expect(model.nodes).toHaveLength(319);

    const groups = logicalProjects(model);
    const headerGroups = logicalProjectGroups(model.projects);
    const ungroupedProjects = model.projects.filter(project => !project.logicalGroupId);
    const derivedRootCount = model.projects.length - headerGroups.reduce((sum, group) => sum + group.projectIds.length - 1, 0);
    expect(groups.length + ungroupedProjects.length).toBe(30);
    expect(derivedRootCount).toBe(30);

    assertOwnershipAndIdentities(model);

    const ownership = buildOwnershipIndex(model);
    const ownedWorkspaces = model.workspaces.filter(workspace => ownership.projectByNode.has(workspace.id));
    const unassignedWorkspaces = model.workspaces.filter(workspace => !ownership.projectByNode.has(workspace.id));
    expect(ownedWorkspaces.length + unassignedWorkspaces.length).toBe(49);
    expect(unassignedWorkspaces.map(workspace => workspace.id)).toEqual([...anchors.unassignedWorkspaceIds]);

    const ownedAgents = model.nodes.filter(node => ownership.projectByNode.has(node.id));
    const unassignedAgents = model.nodes.filter(node => !ownership.projectByNode.has(node.id));
    expect(ownedAgents.length + unassignedAgents.length).toBe(319);
    expect(unassignedAgents.some(node => node.id === anchors.orphanAgentId)).toBe(true);

    const alphaUnassigned = projectView(model, [unassignedScopeId("op-host-alpha")]).model;
    expect(alphaUnassigned.projects).toHaveLength(0);
    expect(alphaUnassigned.workspaces.map(workspace => workspace.id)).toEqual([anchors.unassignedWorkspaceIds[0]]);
    expect(alphaUnassigned.nodes.length).toBeGreaterThan(0);

    const gammaUnassigned = projectView(model, [unassignedScopeId("op-host-gamma")]).model;
    expect(gammaUnassigned.nodes.map(node => node.id)).toEqual([anchors.orphanAgentId]);
  });

  it("covers uneven big project, aliases, equal names, empty members, cross-host delegation, statuses and unread folding", () => {
    const model = representativeOperationsFixture();
    const anchors = representativeOperationsAnchors();
    const groups = logicalProjects(model);
    const ownership = buildOwnershipIndex(model);

    const bigGroup = groups.find(group => group.id === logicalProjectId(anchors.bigProjectGroupId))!;
    expect(bigGroup.members).toHaveLength(3);
    expect(new Set(bigGroup.members.map(member => member.name)).size).toBe(3);
    expect(new Set(bigGroup.members.map(member => member.projectId)).size).toBe(2);
    const bigMemberIds = new Set(bigGroup.members.map(member => member.id));
    const bigNodeCount = model.nodes.filter(node => bigMemberIds.has(ownership.projectByNode.get(node.id) ?? "")).length;
    expect(bigNodeCount).toBeGreaterThan(100);

    const emptyMemberGroup = groups.find(group => group.id === logicalProjectId(anchors.emptyMemberGroupId))!;
    const emptyMember = emptyMemberGroup.members.find(member => member.workspaceIds.length === 0)!;
    expect(emptyMember).toBeDefined();
    const emptyMemberView = projectView(model, [emptyMember.id]).model;
    expect(logicalProjects(emptyMemberView).map(group => group.id)).toEqual([emptyMemberGroup.id]);
    expect(emptyMemberView.workspaces).toHaveLength(0);

    const emptyGroup = groups.find(group => group.id === logicalProjectId(anchors.emptyGroupId))!;
    expect(emptyGroup.members.every(member => member.workspaceIds.length === 0)).toBe(true);

    const equalProjects = anchors.equalNameProjectIds.map(id => model.projects.find(project => project.id === id)!);
    expect(equalProjects[0]!.name).toBe(equalProjects[1]!.name);
    expect(equalProjects[0]!.id).not.toBe(equalProjects[1]!.id);
    expect(equalProjects[0]!.projectId).not.toBe(equalProjects[1]!.projectId);

    const unrelated = model.projects.find(project => project.id === anchors.unrelatedEqualNameProjectId)!;
    expect(unrelated.name).toBe(bigGroup.name);
    expect(unrelated.logicalGroupId).toBeUndefined();

    const unknownGrouping = model.projects.find(project => project.id === anchors.unknownGroupingProjectId)!;
    expect(unknownGrouping.groupingKnown).toBe(false);

    const source = model.nodes.find(node => node.id === anchors.crossHostDelegationSourceId)!;
    const target = model.nodes.find(node => node.id === anchors.crossHostDelegationTargetId)!;
    expect(source.hostId).not.toBe(target.hostId);
    expect(target.delegationParentId).toBe(source.id);
    expect(model.edges).toContainEqual({
      id: `delegate:${target.id}`,
      source: source.id,
      target: target.id,
      kind: "delegation",
    });
    expect(ownership.projectByNode.get(target.id)).not.toBe(ownership.projectByNode.get(source.id));

    const node = (id: string) => model.nodes.find(item => item.id === id)!;
    expect(hasError(node(anchors.errorNodeId))).toBe(true);
    expect(needsInput(node(anchors.permissionNodeId))).toBe(true);
    expect(node(anchors.passiveWaitingNodeId).state).toBe("waiting");
    expect(needsInput(node(anchors.passiveWaitingNodeId))).toBe(false);
    expect(node(anchors.workingNodeId).state).toBe("working");
    expect(unreadFinished(node(anchors.unreadNodeId))).toBe(true);
    expect(routineCompletion(node(anchors.foldedUnreadNodeId))).toBe(true);
    expect(statusLabel(node(anchors.recoveryNodeIds.inProgress))).toContain("Archiving");
    expect(statusLabel(node(anchors.recoveryNodeIds.childrenPending))).toContain("children pending");
    expect(statusLabel(node(anchors.recoveryNodeIds.unresolved))).toContain("Archive unresolved");
    expect(node(anchors.recoveryNodeIds.cleared).archiveOperation).toBeNull();

    const denseNodes = model.nodes.filter(item => item.workspaceId === anchors.denseWorkspaceId);
    const denseParents = new Map(denseNodes.filter(item => item.parentId).map(item => [item.id, item.parentId!] as const));
    const collapsed = inactiveGroups(model, denseParents);
    const primaryAgentId = model.nodes.find(item => item.workspaceId === anchors.denseWorkspaceId && item.managedAgentId === "big-0-m0" && item.kind === "agent")!.id;
    const denseGroup = collapsed.groups.find(group => group.id === inactiveGroupId(primaryAgentId))!;
    expect(denseGroup.memberIds.length).toBeGreaterThanOrEqual(36);
    expect(denseGroup.unread).toBeGreaterThanOrEqual(1);
    expect(collapsed.hidden.get(anchors.foldedUnreadNodeId)).toBe(denseGroup.id);

    expect(model.recentCommunications?.length).toBeGreaterThanOrEqual(2);
    for (const comm of model.recentCommunications ?? []) {
      expect(model.nodes.some(item => item.id === comm.senderId && item.hostId === comm.senderHostId)).toBe(true);
      expect(model.nodes.some(item => item.id === comm.recipientId && item.hostId === comm.recipientHostId)).toBe(true);
    }
  });

  it("variant helpers preserve known nodes, update host authority, and never mutate inputs", () => {
    const base = representativeOperationsFixture();
    const anchors = representativeOperationsAnchors();
    const snapshot = JSON.stringify(base);

    const partial = partialCoverageVariant(base, "op-host-gamma");
    expect(partial.nodes).toHaveLength(319);
    expect(partial.workspaces).toHaveLength(49);
    expect(partial.projects).toHaveLength(50);
    expect(isHostAuthoritative(partial, "op-host-gamma")).toBe(false);
    expect(isHostAuthoritative(partial, "op-host-alpha")).toBe(true);
    const gammaFocus = { ...initialPresentation(), scope: { kind: "project" as const, id: anchors.unrelatedEqualNameProjectId }, selectedId: anchors.orphanAgentId };
    expect(reconcilePresentation(gammaFocus, partial)).toEqual(gammaFocus);

    const unknownRoster = unknownRosterVariant(base, "op-host-beta");
    expect(unknownRoster.nodes).toHaveLength(319);
    expect(isHostAuthoritative(unknownRoster, "op-host-beta")).toBe(false);
    const betaManaged = unknownRoster.nodes.filter(node => node.hostId === "op-host-beta" && node.kind === "agent");
    expect(betaManaged.every(node => node.rosterAvailability === "unknown")).toBe(true);
    expect(unknownRoster.nodes.filter(node => node.hostId === "op-host-beta" && node.kind === "provider-subagent").length).toBeGreaterThan(0);

    const disconnected = disconnectedLastKnownVariant(base, "op-host-beta");
    expect(disconnected.nodes).toHaveLength(319);
    expect(isHostAuthoritative(disconnected, "op-host-beta")).toBe(false);
    const betaProject = disconnected.projects.find(project => project.hostId === "op-host-beta")!;
    expect(memberIssue(disconnected, betaProject.hostId)).toBe("Offline · last known");
    expect(disconnected.nodes.filter(node => node.hostId === "op-host-beta").every(node => node.freshness === "stale")).toBe(true);

    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it("builds a deterministic 1,000-node stress fleet with valid host-qualified ownership", () => {
    const stress = stressOperationsFixture();
    expect(stress.hosts).toHaveLength(3);
    expect(stress.projects).toHaveLength(50);
    expect(stress.nodes).toHaveLength(1000);
    assertOwnershipAndIdentities(stress);
  });
});
