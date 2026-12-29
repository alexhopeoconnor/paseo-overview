import type {
  OverviewCommunication,
  OverviewEdge,
  OverviewHostState,
  OverviewModel,
  OverviewNode,
  OverviewProject,
  OverviewState,
  OverviewWorkspace,
} from "../shared/model";
import { icon } from "./fixture";

export const OPERATIONS_HOST_IDS = ["op-host-alpha", "op-host-beta", "op-host-gamma"] as const;
export type OperationsHostId = (typeof OPERATIONS_HOST_IDS)[number];

export interface OperationsFixtureAnchors {
  readonly hostIds: readonly OperationsHostId[];
  readonly bigProjectGroupId: string;
  readonly emptyMemberGroupId: string;
  readonly emptyGroupId: string;
  readonly equalNameProjectIds: readonly [string, string];
  readonly unrelatedEqualNameProjectId: string;
  readonly unknownGroupingProjectId: string;
  readonly unassignedWorkspaceIds: readonly [string, string];
  readonly orphanAgentId: string;
  readonly denseWorkspaceId: string;
  readonly foldedUnreadNodeId: string;
  readonly crossHostDelegationSourceId: string;
  readonly crossHostDelegationTargetId: string;
  readonly errorNodeId: string;
  readonly permissionNodeId: string;
  readonly passiveWaitingNodeId: string;
  readonly workingNodeId: string;
  readonly unreadNodeId: string;
  readonly recoveryNodeIds: {
    readonly inProgress: string;
    readonly childrenPending: string;
    readonly unresolved: string;
    readonly cleared: string;
  };
}

function qualifyId(hostId: string, kind: string, ...parts: string[]): string {
  return [hostId, kind, ...parts].map(encodeURIComponent).join(":");
}

const HOST_LABELS: Record<OperationsHostId, string> = {
  "op-host-alpha": "Alpha workstation",
  "op-host-beta": "Beta laptop",
  "op-host-gamma": "Gamma builder",
};

function makeHosts(): OverviewHostState[] {
  return OPERATIONS_HOST_IDS.map(id => ({
    id,
    label: HOST_LABELS[id],
    connection: "connected",
    readiness: { projects: true, workspaces: true, agents: true },
    freshness: "current",
  }));
}

interface GroupSpec {
  readonly groupId: string;
  readonly members: readonly {
    readonly hostId: OperationsHostId;
    readonly localId: string;
    readonly name: string;
    readonly iconIndex: number;
    readonly workspaceCount: number;
  }[];
}

interface SoloProjectSpec {
  readonly hostId: OperationsHostId;
  readonly localId: string;
  readonly name: string;
  readonly iconIndex: number;
  readonly workspaceCount: number;
  readonly groupingKnown?: boolean;
}

const GROUP_SPECS: readonly GroupSpec[] = [
  // Root 0: Uneven big project with grouping aliases and duplicate local IDs on alpha & beta.
  {
    groupId: "lpg-platform-core",
    members: [
      { hostId: "op-host-alpha", localId: "platform-core", name: "Platform Core", iconIndex: 0, workspaceCount: 6 },
      { hostId: "op-host-beta", localId: "platform-core", name: "Platform Core (Laptop)", iconIndex: 0, workspaceCount: 4 },
      { hostId: "op-host-gamma", localId: "platform-core-ci", name: "platform-core-ci", iconIndex: 0, workspaceCount: 2 },
    ],
  },
  // Root 1: Grouped project with an empty selected member on op-host-gamma.
  {
    groupId: "lpg-edge-gateway",
    members: [
      { hostId: "op-host-alpha", localId: "edge-gw", name: "Edge Gateway", iconIndex: 1, workspaceCount: 2 },
      { hostId: "op-host-beta", localId: "edge-gw", name: "Edge Gateway Mirror", iconIndex: 1, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "edge-gw-standby", name: "Edge Gateway Standby", iconIndex: 1, workspaceCount: 0 },
    ],
  },
  // Root 2: Quiet three-host empty group.
  {
    groupId: "lpg-archive-sandbox",
    members: [
      { hostId: "op-host-alpha", localId: "archive-sandbox", name: "Archive Sandbox", iconIndex: 2, workspaceCount: 0 },
      { hostId: "op-host-beta", localId: "archive-sandbox", name: "Archive Sandbox", iconIndex: 2, workspaceCount: 0 },
      { hostId: "op-host-gamma", localId: "archive-sandbox", name: "Archive Sandbox", iconIndex: 2, workspaceCount: 0 },
    ],
  },
  // Roots 3-5: Remaining three-host logical groups.
  {
    groupId: "lpg-observability",
    members: [
      { hostId: "op-host-alpha", localId: "observability", name: "Observability", iconIndex: 3, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "observability", name: "Observability", iconIndex: 3, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "observability-ci", name: "Observability CI", iconIndex: 3, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-billing-ledger",
    members: [
      { hostId: "op-host-alpha", localId: "billing-ledger", name: "Billing Ledger", iconIndex: 4, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "billing-ledger", name: "Billing Ledger", iconIndex: 4, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "billing-ledger", name: "Billing Ledger", iconIndex: 4, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-auth-broker",
    members: [
      { hostId: "op-host-alpha", localId: "auth-broker", name: "Auth Broker", iconIndex: 5, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "auth-broker", name: "Auth Broker", iconIndex: 5, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "auth-broker", name: "Auth Broker", iconIndex: 5, workspaceCount: 1 },
    ],
  },
  // Roots 6-13: Eight two-host logical groups.
  {
    groupId: "lpg-search-index",
    members: [
      { hostId: "op-host-alpha", localId: "search-index", name: "Search Index", iconIndex: 6, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "search-index", name: "Search Index", iconIndex: 6, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-design-tokens",
    members: [
      { hostId: "op-host-alpha", localId: "design-tokens", name: "Design Tokens", iconIndex: 0, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "design-tokens", name: "Design Tokens", iconIndex: 0, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-cli-runner",
    members: [
      { hostId: "op-host-beta", localId: "cli-runner", name: "CLI Runner", iconIndex: 1, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "cli-runner", name: "CLI Runner", iconIndex: 1, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-doc-portal",
    members: [
      { hostId: "op-host-alpha", localId: "doc-portal", name: "Docs Portal", iconIndex: 2, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "doc-portal", name: "Docs Portal", iconIndex: 2, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-telemetry-ingest",
    members: [
      { hostId: "op-host-alpha", localId: "telemetry-ingest", name: "Telemetry Ingest", iconIndex: 3, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "telemetry-ingest", name: "Telemetry Ingest", iconIndex: 3, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-schema-registry",
    members: [
      { hostId: "op-host-beta", localId: "schema-registry", name: "Schema Registry", iconIndex: 4, workspaceCount: 1 },
      { hostId: "op-host-gamma", localId: "schema-registry", name: "Schema Registry", iconIndex: 4, workspaceCount: 1 },
    ],
  },
  {
    groupId: "lpg-release-tools",
    members: [
      { hostId: "op-host-alpha", localId: "release-tools", name: "Release Tools", iconIndex: 5, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "release-tools-mirror", name: "Release Tools Mirror", iconIndex: 5, workspaceCount: 0 },
    ],
  },
  {
    groupId: "lpg-media-worker",
    members: [
      { hostId: "op-host-alpha", localId: "media-worker", name: "Media Worker", iconIndex: 6, workspaceCount: 1 },
      { hostId: "op-host-beta", localId: "media-transcoder", name: "Media Transcoder", iconIndex: 6, workspaceCount: 1 },
    ],
  },
];

const SOLO_SPECS: readonly SoloProjectSpec[] = [
  // Roots 14-15: Equal names with different host-local IDs.
  { hostId: "op-host-alpha", localId: "shared-svc-alpha", name: "Shared Service", iconIndex: 0, workspaceCount: 1 },
  { hostId: "op-host-beta", localId: "shared-svc-beta", name: "Shared Service", iconIndex: 1, workspaceCount: 1 },
  // Root 16: Unrelated single-host project sharing the name of Group 0.
  { hostId: "op-host-gamma", localId: "platform-core-solo", name: "Platform Core", iconIndex: 2, workspaceCount: 1 },
  // Roots 17-21: Active single-host projects (Root 20 lacks advertised grouping support).
  { hostId: "op-host-alpha", localId: "local-notes", name: "Local Notes", iconIndex: 3, workspaceCount: 1 },
  { hostId: "op-host-beta", localId: "mobile-shell", name: "Mobile Shell", iconIndex: 4, workspaceCount: 1 },
  { hostId: "op-host-gamma", localId: "build-cache", name: "Build Cache", iconIndex: 5, workspaceCount: 1 },
  { hostId: "op-host-alpha", localId: "queue-inspector", name: "Queue Inspector", iconIndex: 6, workspaceCount: 1, groupingKnown: false },
  { hostId: "op-host-beta", localId: "policy-auditor", name: "Policy Auditor", iconIndex: 0, workspaceCount: 1 },
  // Roots 22-29: Quiet empty single-host projects.
  { hostId: "op-host-gamma", localId: "cold-archive-1", name: "Cold Archive A", iconIndex: 1, workspaceCount: 0 },
  { hostId: "op-host-alpha", localId: "cold-archive-2", name: "Cold Archive B", iconIndex: 2, workspaceCount: 0 },
  { hostId: "op-host-beta", localId: "cold-archive-3", name: "Cold Archive C", iconIndex: 3, workspaceCount: 0 },
  { hostId: "op-host-gamma", localId: "cold-archive-4", name: "Cold Archive D", iconIndex: 4, workspaceCount: 0 },
  { hostId: "op-host-alpha", localId: "cold-archive-5", name: "Cold Archive E", iconIndex: 5, workspaceCount: 0 },
  { hostId: "op-host-beta", localId: "cold-archive-6", name: "Cold Archive F", iconIndex: 6, workspaceCount: 0 },
  { hostId: "op-host-gamma", localId: "cold-archive-7", name: "Cold Archive G", iconIndex: 0, workspaceCount: 0 },
  { hostId: "op-host-alpha", localId: "cold-archive-8", name: "Cold Archive H", iconIndex: 1, workspaceCount: 0 },
];

function populateWorkspace(
  workspace: OverviewWorkspace,
  managedCount: number,
  nativeCount: number,
  nodePrefix: string,
  stateForManaged: (index: number) => Partial<OverviewNode>,
  stateForNative: (index: number) => Partial<OverviewNode>,
): OverviewNode[] {
  const nodes: OverviewNode[] = [];
  const managedNodes: OverviewNode[] = [];
  for (let i = 0; i < managedCount; i++) {
    const managedId = `${nodePrefix}-m${i}`;
    const base: OverviewNode = {
      id: qualifyId(workspace.hostId, "agent", managedId),
      hostId: workspace.hostId,
      kind: "agent",
      workspaceId: workspace.id,
      managedAgentId: managedId,
      label: `${workspace.name} agent ${i + 1}`,
      state: i === 0 ? "working" : "idle",
      attention: false,
      attentionReason: null,
      provider: i % 2 === 0 ? "codex" : "opencode",
      rosterAvailability: "resident",
      rosterFreshness: "current",
      freshness: "current",
      ...stateForManaged(i),
    };
    managedNodes.push(base);
    nodes.push(base);
  }
  for (let j = 0; j < nativeCount; j++) {
    const parent = managedNodes[j % managedNodes.length]!;
    const nativeId = `${nodePrefix}-n${j}`;
    const base: OverviewNode = {
      id: qualifyId(workspace.hostId, "native", parent.managedAgentId, nativeId),
      hostId: workspace.hostId,
      kind: "provider-subagent",
      workspaceId: workspace.id,
      managedAgentId: parent.managedAgentId,
      providerSubagentId: nativeId,
      parentId: parent.id,
      label: `${workspace.name} subtask ${j + 1}`,
      state: "finished",
      attention: false,
      attentionReason: null,
      provider: parent.provider,
      freshness: "current",
      ...stateForNative(j),
    };
    nodes.push(base);
  }
  return nodes;
}

export function addOperationsEdges(model: OverviewModel): OverviewModel {
  const projectIds = new Set(model.projects.map(project => project.id));
  const workspaceMap = new Map(model.workspaces.map(workspace => [workspace.id, workspace]));
  const nodeMap = new Map(model.nodes.map(node => [node.id, node]));
  const edges: OverviewEdge[] = [];
  const edgeIds = new Set<string>();
  const pushEdge = (edge: OverviewEdge) => {
    if (edgeIds.has(edge.id)) return;
    edgeIds.add(edge.id);
    edges.push(edge);
  };

  for (const workspace of model.workspaces) {
    if (workspace.projectDisplayId && projectIds.has(workspace.projectDisplayId)) {
      pushEdge({
        id: `member:${workspace.id}`,
        source: workspace.projectDisplayId,
        target: workspace.id,
        kind: "membership",
      });
    }
  }

  for (const node of model.nodes) {
    const parent = node.parentId ? nodeMap.get(node.parentId) : undefined;
    if (parent && parent.workspaceId === node.workspaceId && node.workspaceId && workspaceMap.has(node.workspaceId)) {
      pushEdge({ id: `member:${node.id}`, source: parent.id, target: node.id, kind: "membership" });
    } else {
      if (node.workspaceId && workspaceMap.has(node.workspaceId)) {
        pushEdge({ id: `member:${node.id}`, source: node.workspaceId, target: node.id, kind: "membership" });
      }
      if (parent) {
        pushEdge({ id: `delegate:${node.id}`, source: parent.id, target: node.id, kind: "delegation" });
      }
    }
    if (node.delegationParentId && node.delegationParentId !== node.id) {
      const remoteParent = nodeMap.get(node.delegationParentId);
      if (remoteParent && remoteParent.kind === "agent") {
        pushEdge({
          id: `delegate:${node.id}`,
          source: remoteParent.id,
          target: node.id,
          kind: "delegation",
        });
      }
    }
  }

  const workspaces = model.workspaces.map(workspace => ({
    ...workspace,
    agentIds: model.nodes.filter(node => node.workspaceId === workspace.id).map(node => node.id),
  }));
  const projects = model.projects.map(project => ({
    ...project,
    workspaceIds: workspaces.filter(workspace => workspace.projectDisplayId === project.id).map(workspace => workspace.id),
  }));

  return { ...model, projects, workspaces, edges };
}

function buildRepresentative(): { model: OverviewModel; anchors: OperationsFixtureAnchors } {
  const hosts = makeHosts();
  const projects: OverviewProject[] = [];
  const workspaces: OverviewWorkspace[] = [];
  const nodes: OverviewNode[] = [];

  // Big-project workspace allocation (12 workspaces -> 124 nodes).
  const bigWorkspaceBudgets: readonly { managed: number; native: number }[] = [
    { managed: 4, native: 45 }, // ws 0 (alpha, dense branch = 49)
    { managed: 3, native: 12 }, // ws 1 (alpha = 15)
    { managed: 2, native: 10 }, // ws 2 (alpha = 12)
    { managed: 2, native: 6 },  // ws 3 (alpha = 8)
    { managed: 2, native: 4 },  // ws 4 (alpha = 6)
    { managed: 2, native: 3 },  // ws 5 (alpha = 5)
    { managed: 3, native: 6 },  // ws 6 (beta = 9)
    { managed: 2, native: 4 },  // ws 7 (beta = 6)
    { managed: 2, native: 2 },  // ws 8 (beta = 4)
    { managed: 1, native: 2 },  // ws 9 (beta = 3)
    { managed: 2, native: 2 },  // ws 10 (gamma = 4)
    { managed: 1, native: 2 },  // ws 11 (gamma = 3)
  ];
  let bigWsCursor = 0;

  // Group 1 budgets (3 workspaces -> 12 nodes).
  const group1Budgets: readonly { managed: number; native: number }[] = [
    { managed: 2, native: 3 },
    { managed: 1, native: 2 },
    { managed: 2, native: 2 },
  ];
  let group1WsCursor = 0;

  let group6To13WsCursor = 0;
  let wsGlobalIndex = 0;

  let denseWorkspaceId = "";
  let foldedUnreadNodeId = "";
  let crossHostDelegationSourceId = "";
  let crossHostDelegationTargetId = "";
  let errorNodeId = "";
  let permissionNodeId = "";
  let passiveWaitingNodeId = "";
  let workingNodeId = "";
  let unreadNodeId = "";
  let recoveryInProgressId = "";
  let recoveryChildrenPendingId = "";
  let recoveryUnresolvedId = "";
  let recoveryClearedId = "";

  for (let groupIndex = 0; groupIndex < GROUP_SPECS.length; groupIndex++) {
    const spec = GROUP_SPECS[groupIndex]!;
    for (const member of spec.members) {
      const projectDisplayId = qualifyId(member.hostId, "project", member.localId);
      const workspaceIds: string[] = [];
      for (let w = 0; w < member.workspaceCount; w++) {
        const idx = wsGlobalIndex++;
        const localWsId =
          spec.groupId === "lpg-billing-ledger" && w === 0
            ? "ws-shared-release"
            : `ws-${idx}`;
        const wsId = qualifyId(member.hostId, "workspace", localWsId);
        workspaceIds.push(wsId);
        const wsName =
          spec.groupId === "lpg-billing-ledger" && w === 0
            ? "Release checks"
            : `${member.name} task ${w + 1}`;
        const workspace: OverviewWorkspace = {
          id: wsId,
          hostId: member.hostId,
          projectId: member.localId,
          projectDisplayId,
          name: wsName,
          projectName: member.name,
          iconUrl: icon(member.iconIndex),
          agentIds: [],
        };
        workspaces.push(workspace);

        if (groupIndex === 0) {
          const budget = bigWorkspaceBudgets[bigWsCursor]!;
          const localBigIndex = bigWsCursor++;
          const wsNodes = populateWorkspace(
            workspace,
            budget.managed,
            budget.native,
            `big-${localBigIndex}`,
            mIdx => {
              if (localBigIndex === 0 && mIdx === 0) {
                return { label: "Primary coordinator task", state: "working" };
              }
              if (localBigIndex === 0 && mIdx === 1) {
                return { label: "Verification runner", state: "working" };
              }
              if (localBigIndex === 0 && mIdx === 2) {
                return { label: "Approval gate check", state: "waiting", attention: true, attentionReason: "permission" };
              }
              if (localBigIndex === 0 && mIdx === 3) {
                return {
                  label: "Failing integration task",
                  state: "error",
                  attention: true,
                  attentionReason: "error",
                  detail: "Exit code 1 in verification step",
                };
              }
              if (localBigIndex === 1 && mIdx === 0) {
                return {
                  label: "Background watcher task",
                  state: "waiting",
                  attention: false,
                  attentionReason: null,
                  backgroundWork: { count: 2, runningCount: 1 },
                  waitingOn: 1,
                };
              }
              if (localBigIndex === 1 && mIdx === 1) {
                return {
                  label: "Archive pending children task",
                  state: "idle",
                  archiveOperation: { state: "children_pending", canRetry: true },
                };
              }
              if (localBigIndex === 2 && mIdx === 0) {
                return {
                  label: "Unread completion task",
                  state: "finished",
                  attention: true,
                  attentionReason: "finished",
                };
              }
              if (localBigIndex === 6 && mIdx === 0) {
                return {
                  label: "Cross-host delegated runner",
                  state: "working",
                  delegationParentId: crossHostDelegationSourceId,
                };
              }
              return {};
            },
            nIdx => {
              if (localBigIndex === 0) {
                // Keep all 45 children under managed agent 0 so 42 settled children fold cleanly.
                const parentId = qualifyId(workspace.hostId, "agent", "big-0-m0");
                if (nIdx < 2) return { parentId, managedAgentId: "big-0-m0", state: "working" };
                if (nIdx === 2) return { parentId, managedAgentId: "big-0-m0", state: "error", attention: true, attentionReason: "error", detail: "Subtask assertion failure" };
                if (nIdx === 3) return { parentId, managedAgentId: "big-0-m0", state: "canceled" };
                if (nIdx === 4) return { parentId, managedAgentId: "big-0-m0", state: "finished", attention: true, attentionReason: "finished" };
                if (nIdx === 5) return { parentId, managedAgentId: "big-0-m0", state: "closed" };
                if (nIdx === 6) return { parentId, managedAgentId: "big-0-m0", state: "idle" };
                return { parentId, managedAgentId: "big-0-m0", state: "finished" };
              }
              return {};
            },
          );
          if (localBigIndex === 0) {
            denseWorkspaceId = workspace.id;
            workingNodeId = wsNodes[0]!.id;
            crossHostDelegationSourceId = wsNodes[0]!.id;
            permissionNodeId = wsNodes[2]!.id;
            errorNodeId = wsNodes[3]!.id;
            foldedUnreadNodeId = wsNodes[4 + 4]!.id; // big-0-n4
          } else if (localBigIndex === 1) {
            // Make big-1-n3 a nested subagent under big-1-n0 (same managedAgentId).
            const firstNative = wsNodes.find(n => n.providerSubagentId === "big-1-n0")!;
            const nestedNative = wsNodes.find(n => n.providerSubagentId === "big-1-n3")!;
            nestedNative.parentId = firstNative.id;
            nestedNative.managedAgentId = firstNative.managedAgentId;
            passiveWaitingNodeId = wsNodes[0]!.id;
            recoveryChildrenPendingId = wsNodes[1]!.id;
          } else if (localBigIndex === 2) {
            unreadNodeId = wsNodes[0]!.id;
          } else if (localBigIndex === 6) {
            crossHostDelegationTargetId = wsNodes[0]!.id;
          }
          nodes.push(...wsNodes);
        } else if (groupIndex === 1) {
          const budget = group1Budgets[group1WsCursor]!;
          const localIdx = group1WsCursor++;
          const wsNodes = populateWorkspace(
            workspace,
            budget.managed,
            budget.native,
            `g1-${localIdx}`,
            mIdx => {
              if (localIdx === 2 && mIdx === 0) {
                return {
                  label: "Archive unresolved task",
                  state: "idle",
                  archiveOperation: { state: "unresolved", canRetry: true },
                };
              }
              return {};
            },
            () => ({}),
          );
          if (localIdx === 2) recoveryUnresolvedId = wsNodes[0]!.id;
          nodes.push(...wsNodes);
        } else if (groupIndex >= 3 && groupIndex <= 5) {
          const localIdx = idx;
          const wsNodes = populateWorkspace(
            workspace,
            2,
            4,
            `g35-${localIdx}`,
            mIdx => {
              if (groupIndex === 3 && mIdx === 0) {
                return {
                  label: "Archiving task",
                  state: "working",
                  archiveOperation: { state: "in_progress", canRetry: false },
                };
              }
              if (groupIndex === 4 && mIdx === 0) {
                return {
                  label: "Archive cleared task",
                  state: "idle",
                  archiveOperation: null,
                  backgroundWork: { count: 0 },
                };
              }
              if (groupIndex === 5 && mIdx === 1) {
                return { label: "Status unknown task", state: "unknown" as OverviewState };
              }
              return {};
            },
            nIdx => (groupIndex === 4 && nIdx === 0 ? { state: "closed" } : {}),
          );
          if (groupIndex === 3 && !recoveryInProgressId) recoveryInProgressId = wsNodes[0]!.id;
          if (groupIndex === 4 && !recoveryClearedId) recoveryClearedId = wsNodes[0]!.id;
          nodes.push(...wsNodes);
        } else {
          const localIdx = group6To13WsCursor++;
          const nativeCount = localIdx < 12 ? 4 : 2;
          const wsNodes = populateWorkspace(
            workspace,
            2,
            nativeCount,
            `g613-${localIdx}`,
            () => ({}),
            () => ({}),
          );
          nodes.push(...wsNodes);
        }
      }
      projects.push({
        id: projectDisplayId,
        hostId: member.hostId,
        projectId: member.localId,
        name: member.name,
        iconUrl: icon(member.iconIndex),
        logicalGroupId: spec.groupId,
        groupingKnown: true,
        workspaceIds,
      });
    }
  }

  let soloWsCursor = 0;
  for (let soloIndex = 0; soloIndex < SOLO_SPECS.length; soloIndex++) {
    const spec = SOLO_SPECS[soloIndex]!;
    const projectDisplayId = qualifyId(spec.hostId, "project", spec.localId);
    const workspaceIds: string[] = [];
    for (let w = 0; w < spec.workspaceCount; w++) {
      const idx = wsGlobalIndex++;
      const wsId = qualifyId(spec.hostId, "workspace", `ws-${idx}`);
      workspaceIds.push(wsId);
      const workspace: OverviewWorkspace = {
        id: wsId,
        hostId: spec.hostId,
        projectId: spec.localId,
        projectDisplayId,
        name: `${spec.name} workspace ${w + 1}`,
        projectName: spec.name,
        iconUrl: icon(spec.iconIndex),
        agentIds: [],
      };
      workspaces.push(workspace);
      const localIdx = soloWsCursor++;
      const nativeCount = localIdx < 2 ? 4 : 2;
      const wsNodes = populateWorkspace(
        workspace,
        2,
        nativeCount,
        `solo-${localIdx}`,
        () => ({}),
        () => ({}),
      );
      nodes.push(...wsNodes);
    }
    projects.push({
      id: projectDisplayId,
      hostId: spec.hostId,
      projectId: spec.localId,
      name: spec.name,
      iconUrl: icon(spec.iconIndex),
      groupingKnown: spec.groupingKnown ?? true,
      workspaceIds,
    });
  }

  // Two projectless / Unassigned workspaces (8 nodes) + 1 workspace-less orphan agent = 9 nodes.
  const unassignedAlpha: OverviewWorkspace = {
    id: qualifyId("op-host-alpha", "workspace", "ws-unassigned-alpha"),
    hostId: "op-host-alpha",
    projectId: null,
    projectDisplayId: null,
    name: "Scratch investigation",
    projectName: "Unassigned",
    agentIds: [],
  };
  const unassignedBeta: OverviewWorkspace = {
    id: qualifyId("op-host-beta", "workspace", "ws-unassigned-beta"),
    hostId: "op-host-beta",
    projectId: "missing-remote-project",
    projectDisplayId: null,
    name: "Orphaned checkout",
    projectName: "Unknown project",
    agentIds: [],
  };
  workspaces.push(unassignedAlpha, unassignedBeta);
  nodes.push(
    ...populateWorkspace(
      unassignedAlpha,
      2,
      3,
      "unassigned-a",
      mIdx => (mIdx === 1 ? { label: "Unassigned unread task", state: "finished", attention: true, attentionReason: "finished" } : {}),
      () => ({}),
    ),
    ...populateWorkspace(
      unassignedBeta,
      1,
      2,
      "unassigned-b",
      () => ({}),
      () => ({}),
    ),
  );

  const orphanAgentId = qualifyId("op-host-gamma", "agent", "orphan-gamma-m0");
  nodes.push({
    id: orphanAgentId,
    hostId: "op-host-gamma",
    kind: "agent",
    workspaceId: null,
    managedAgentId: "orphan-gamma-m0",
    label: "Workspace-less standalone agent",
    state: "idle",
    attention: false,
    attentionReason: null,
    provider: "codex",
    rosterAvailability: "resident",
    rosterFreshness: "current",
    freshness: "current",
  });

  const now = 1_767_000_000_000;
  const recentCommunications: OverviewCommunication[] = [
    {
      id: "comm-cross-host-1",
      senderId: crossHostDelegationSourceId,
      senderHostId: "op-host-alpha",
      recipientId: crossHostDelegationTargetId,
      recipientHostId: "op-host-beta",
      kind: "message",
      observedAt: now - 15_000,
      expiresAt: now + 285_000,
    },
    {
      id: "comm-local-1",
      senderId: workingNodeId,
      senderHostId: "op-host-alpha",
      recipientId: unreadNodeId,
      recipientHostId: "op-host-alpha",
      kind: "finished",
      observedAt: now - 5_000,
      expiresAt: now + 295_000,
    },
  ];

  const model = addOperationsEdges({
    hosts,
    projects,
    workspaces,
    nodes,
    edges: [],
    events: [],
    recentCommunications,
    revision: 1,
  });

  const anchors: OperationsFixtureAnchors = {
    hostIds: OPERATIONS_HOST_IDS,
    bigProjectGroupId: "lpg-platform-core",
    emptyMemberGroupId: "lpg-edge-gateway",
    emptyGroupId: "lpg-archive-sandbox",
    equalNameProjectIds: [
      qualifyId("op-host-alpha", "project", "shared-svc-alpha"),
      qualifyId("op-host-beta", "project", "shared-svc-beta"),
    ],
    unrelatedEqualNameProjectId: qualifyId("op-host-gamma", "project", "platform-core-solo"),
    unknownGroupingProjectId: qualifyId("op-host-alpha", "project", "queue-inspector"),
    unassignedWorkspaceIds: [unassignedAlpha.id, unassignedBeta.id],
    orphanAgentId,
    denseWorkspaceId,
    foldedUnreadNodeId,
    crossHostDelegationSourceId,
    crossHostDelegationTargetId,
    errorNodeId,
    permissionNodeId,
    passiveWaitingNodeId,
    workingNodeId,
    unreadNodeId,
    recoveryNodeIds: {
      inProgress: recoveryInProgressId,
      childrenPending: recoveryChildrenPendingId,
      unresolved: recoveryUnresolvedId,
      cleared: recoveryClearedId,
    },
  };

  return { model, anchors };
}

export function representativeOperationsAnchors(): OperationsFixtureAnchors {
  return buildRepresentative().anchors;
}

export function representativeOperationsFixture(): OverviewModel {
  return buildRepresentative().model;
}

/** 1,000-node deterministic stress fleet built with synthetic host-qualified identities. */
export function stressOperationsFixture(): OverviewModel {
  const base = representativeOperationsFixture();
  const extraWorkspaces: OverviewWorkspace[] = [];
  const extraNodes: OverviewNode[] = [];
  const targetNodes = 1000;
  let remaining = targetNodes - base.nodes.length;
  let batch = 0;

  while (remaining > 0) {
    const hostId = OPERATIONS_HOST_IDS[batch % OPERATIONS_HOST_IDS.length]!;
    const hostProjects = base.projects.filter(project => project.hostId === hostId);
    const owner = hostProjects[batch % hostProjects.length]!;
    const wsId = qualifyId(hostId, "workspace", `stress-ws-${batch}`);
    const workspace: OverviewWorkspace = {
      id: wsId,
      hostId,
      projectId: owner.projectId,
      projectDisplayId: owner.id,
      name: `Stress workspace ${batch + 1}`,
      projectName: owner.name,
      iconUrl: owner.iconUrl,
      agentIds: [],
    };
    extraWorkspaces.push(workspace);

    const take = Math.min(remaining, 25);
    const managedCount = Math.min(take, 5);
    const nativeCount = take - managedCount;
    const states: readonly OverviewState[] = ["working", "waiting", "idle", "finished", "error"];
    const wsNodes = populateWorkspace(
      workspace,
      managedCount,
      nativeCount,
      `stress-${batch}`,
      mIdx => {
        const state = states[(batch + mIdx) % states.length]!;
        return {
          state,
          attention: state === "error" || state === "waiting" || state === "finished",
          attentionReason: state === "error" ? "error" : state === "waiting" ? "permission" : state === "finished" ? "finished" : null,
        };
      },
      nIdx => ({
        state: nIdx % 11 === 0 ? "working" : nIdx % 13 === 0 ? "error" : "finished",
        attention: nIdx % 13 === 0 || nIdx % 17 === 0,
        attentionReason: nIdx % 13 === 0 ? "error" : nIdx % 17 === 0 ? "finished" : null,
      }),
    );
    extraNodes.push(...wsNodes);
    remaining -= wsNodes.length;
    batch++;
  }

  return addOperationsEdges({
    ...base,
    workspaces: [...base.workspaces, ...extraWorkspaces],
    nodes: [...base.nodes, ...extraNodes],
    revision: base.revision + 1,
  });
}

/** Simulates unknown passive provider rosters on one host without erasing already-known nodes. */
export function unknownRosterVariant(
  model: OverviewModel = representativeOperationsFixture(),
  hostId: string = "op-host-beta",
): OverviewModel {
  return {
    ...model,
    revision: model.revision + 1,
    hosts: model.hosts.map(host => host.id === hostId
      ? { ...host, readiness: { ...host.readiness, agents: false }, freshness: "refreshing" }
      : host),
    nodes: model.nodes.map(node => node.hostId !== hostId ? node
      : node.kind === "agent"
        ? { ...node, rosterAvailability: "unknown", rosterFreshness: "refreshing" }
        : { ...node, freshness: "refreshing" }),
  };
}

/** Simulates partial host directory/agent coverage while preserving all known entities. */
export function partialCoverageVariant(
  model: OverviewModel = representativeOperationsFixture(),
  hostId: string = "op-host-gamma",
): OverviewModel {
  return {
    ...model,
    revision: model.revision + 1,
    hosts: model.hosts.map(host => host.id === hostId
      ? { ...host, readiness: { projects: true, workspaces: false, agents: false }, freshness: "refreshing" }
      : host),
    nodes: model.nodes.map(node => node.hostId === hostId
      ? { ...node, freshness: "refreshing", ...(node.kind === "agent" ? { rosterFreshness: "refreshing" as const } : {}) }
      : node),
  };
}

/** Simulates a disconnected host retaining last-known entities and stale coverage markers. */
export function disconnectedLastKnownVariant(
  model: OverviewModel = representativeOperationsFixture(),
  hostId: string = "op-host-beta",
): OverviewModel {
  return {
    ...model,
    revision: model.revision + 1,
    hosts: model.hosts.map(host => host.id === hostId
      ? { ...host, connection: "disconnected", readiness: { projects: false, workspaces: false, agents: false }, freshness: "stale" }
      : host),
    nodes: model.nodes.map(node => node.hostId === hostId
      ? { ...node, freshness: "stale", ...(node.kind === "agent" ? { rosterFreshness: "stale" as const } : {}) }
      : node),
  };
}
