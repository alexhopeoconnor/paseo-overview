import type {
  OverviewHostState,
  OverviewModel,
  OverviewNode,
  OverviewProject,
  OverviewWorkspace,
} from "../shared/model";
import { icon } from "./fixture";
import { addOperationsEdges } from "./operations-fixture";

/**
 * Screenshot-density fixture shaped like the December 2026 fleet screenshot:
 * 31 displayed project roots over 51 real host-local project copies, 52
 * workspaces and 354 displayed agents across three hosts. This reproduces
 * density and hierarchy with sanitised synthetic identities; it is not a
 * reconstruction of live catalogue content.
 *
 * Exact managed/native composition (see `graphDensityComposition`):
 * 104 managed `agent` nodes and 250 `provider-subagent` nodes. Host copies,
 * duplicate names, sparse projects, nested natives, cross-host delegation and
 * unknown/offline coverage are explicit and anchored for tests.
 */

export const DENSITY_HOST_IDS = ["density-host-alpha", "density-host-beta", "density-host-gamma"] as const;
export type DensityHostId = (typeof DENSITY_HOST_IDS)[number];

/** Deliberately disjoint from `OPERATIONS_HOST_IDS` so both fixtures can coexist. */
const HOST_LABELS: Record<DensityHostId, string> = {
  "density-host-alpha": "Alpha workstation",
  "density-host-beta": "Beta laptop",
  "density-host-gamma": "Gamma builder",
};

/** Declared cardinalities; `test/graph-density-fixture.test.ts` verifies the built model against them. */
export const graphDensityComposition = {
  hosts: 3,
  projects: 51,
  logicalGroups: 15,
  ungroupedProjects: 16,
  /** Logical group roots plus ungrouped projects; Unassigned scopes are never counted here. */
  displayedRoots: 31,
  workspaces: 52,
  ownedWorkspaces: 50,
  unassignedWorkspaces: 2,
  nodes: 354,
  managedNodes: 104,
  providerSubagentNodes: 250,
  workspaceLessAgents: 2,
  /**
   * Derived by `addOperationsEdges`: 50 project→workspace membership edges +
   * 102 workspace→agent + 250 parent-child membership + 2 explicit delegation.
   */
  edges: 404,
  perHostNodes: { "density-host-alpha": 208, "density-host-beta": 90, "density-host-gamma": 56 },
} as const;

export interface GraphDensityFixtureAnchors {
  readonly hostIds: readonly DensityHostId[];
  /** Offline host serving last-known stale entities only. */
  readonly offlineHostId: DensityHostId;
  /** Host carrying explicitly unknown passive-roster coverage on one group. */
  readonly unknownRosterHostId: DensityHostId;
  readonly crowdedGroupId: string;
  readonly crowdedProjectIds: {
    readonly alpha: string;
    readonly beta: string;
    readonly gamma: string;
  };
  readonly denseWorkspaceId: string;
  /** Managed parent under which the dense workspace's settled natives fold. */
  readonly denseFoldParentId: string;
  /** Unread finished native inside the folded group. */
  readonly denseFoldedUnreadNativeId: string;
  /** Provider-subagent whose parent is another provider-subagent. */
  readonly nestedNativeId: string;
  readonly nestedNativeParentId: string;
  readonly delegationSourceId: string;
  /** One delegation target on a live host, one on the offline host. */
  readonly delegationTargetIds: readonly [string, string];
  readonly duplicateNameProjectIds: readonly [string, string];
  readonly unrelatedEqualNameProjectId: string;
  readonly unknownGroupingProjectId: string;
  readonly unknownRosterAgentIds: readonly string[];
  readonly notResidentAgentId: string;
  readonly unknownStateNodeId: string;
  readonly statusSampleNodeIds: {
    readonly working: string;
    readonly waitingPermission: string;
    readonly error: string;
    readonly unreadFinished: string;
    readonly canceled: string;
    readonly closed: string;
    readonly idle: string;
  };
  readonly unassignedWorkspaceIds: readonly [string, string];
  readonly orphanAgentIds: readonly [string, string];
  /** Projects with zero workspaces (sparse/quiet density). */
  readonly sparseProjectIds: readonly string[];
}

interface DensityBudget {
  readonly managed: number;
  readonly native: number;
}

interface MemberSpec {
  readonly hostId: DensityHostId;
  readonly localId: string;
  readonly name: string;
  readonly iconIndex: number;
  /** One entry per workspace, in order; an empty array is a sparse empty project. */
  readonly budgets: readonly DensityBudget[];
  readonly groupingKnown?: boolean;
}

interface GroupSpec {
  readonly groupId: string;
  readonly members: readonly MemberSpec[];
}

function qualifyId(hostId: string, kind: string, ...parts: string[]): string {
  return [hostId, kind, ...parts].map(encodeURIComponent).join(":");
}

function makeHosts(): OverviewHostState[] {
  return DENSITY_HOST_IDS.map(id => ({
    id,
    label: HOST_LABELS[id],
    // Gamma is offline: it keeps last-known entities with stale freshness.
    connection: id === "density-host-gamma" ? "disconnected" : "connected",
    readiness: id === "density-host-gamma"
      ? { projects: false, workspaces: false, agents: false }
      : { projects: true, workspaces: true, agents: true },
    freshness: id === "density-host-gamma" ? "stale" : "current",
  }));
}

function hostCoverage(hostId: string, kind: OverviewNode["kind"]): Partial<OverviewNode> {
  if (hostId !== "density-host-gamma") return {};
  return kind === "agent"
    ? { freshness: "stale", rosterFreshness: "stale" }
    : { freshness: "stale" };
}

/**
 * Mirrors `populateWorkspace` from `operations-fixture.ts` (kept local because
 * that helper is module-private and existing fixtures must not be edited).
 * Managed defaults: first agent working, others idle, alternating providers,
 * resident rosters. Native defaults: finished children under cyclic managed
 * parents. Node callbacks merge last so explicit overrides win, and offline
 * gamma coverage applies before explicit overrides.
 */
function populateDensityWorkspace(
  workspace: OverviewWorkspace,
  workspaceIndex: number,
  managedCount: number,
  nativeCount: number,
  nodePrefix: string,
  stateForManaged: (index: number, workspaceIndex: number) => Partial<OverviewNode>,
  stateForNative: (index: number, workspaceIndex: number) => Partial<OverviewNode>,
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
      ...hostCoverage(workspace.hostId, "agent"),
      ...stateForManaged(i, workspaceIndex),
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
      ...hostCoverage(workspace.hostId, "provider-subagent"),
      ...stateForNative(j, workspaceIndex),
    };
    nodes.push(base);
  }
  return nodes;
}

/**
 * Crowded logical group with deliberately uneven host copies: the alpha
 * member holds the 95-node dense workspace plus five small ones, beta has
 * three medium workspaces, gamma two small ones on the offline host.
 */
const CROWDED_GROUP: GroupSpec = {
  groupId: "lpg-density-core",
  members: [
    {
      hostId: "density-host-alpha", localId: "density-core", name: "Density Core", iconIndex: 0,
      budgets: [
        { managed: 8, native: 87 }, // dense workspace
        { managed: 2, native: 6 }, { managed: 2, native: 6 }, { managed: 2, native: 6 },
        { managed: 2, native: 6 }, { managed: 2, native: 6 },
      ],
    },
    {
      hostId: "density-host-beta", localId: "density-core", name: "Density Core (Laptop)", iconIndex: 0,
      budgets: [{ managed: 3, native: 8 }, { managed: 3, native: 8 }, { managed: 3, native: 8 }],
    },
    {
      hostId: "density-host-gamma", localId: "density-core-ci", name: "density-core-ci", iconIndex: 0,
      budgets: [{ managed: 2, native: 3 }, { managed: 2, native: 3 }],
    },
  ],
};

/** Quiet three-host groups and pairs; single-workspace members use standard/tiny budgets. */
const QUIET_GROUPS: readonly GroupSpec[] = [
  {
    groupId: "lpg-density-edge",
    members: [
      { hostId: "density-host-alpha", localId: "density-edge", name: "Density Edge", iconIndex: 1, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "density-edge", name: "Density Edge", iconIndex: 1, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "density-edge-ci", name: "Density Edge CI", iconIndex: 1, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  {
    groupId: "lpg-density-observability",
    members: [
      { hostId: "density-host-alpha", localId: "observability", name: "Observability", iconIndex: 2, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "observability", name: "Observability", iconIndex: 2, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "observability-ci", name: "Observability CI", iconIndex: 2, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  {
    groupId: "lpg-density-billing",
    members: [
      { hostId: "density-host-alpha", localId: "billing-ledger", name: "Billing Ledger", iconIndex: 3, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "billing-ledger", name: "Billing Ledger", iconIndex: 3, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "billing-ledger", name: "Billing Ledger", iconIndex: 3, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  // Quiet empty three-host group: sparse density with zero workspaces.
  {
    groupId: "lpg-density-archive",
    members: [
      { hostId: "density-host-alpha", localId: "archive-sandbox", name: "Archive Sandbox", iconIndex: 4, budgets: [] },
      { hostId: "density-host-beta", localId: "archive-sandbox", name: "Archive Sandbox", iconIndex: 4, budgets: [] },
      { hostId: "density-host-gamma", localId: "archive-sandbox", name: "Archive Sandbox", iconIndex: 4, budgets: [] },
    ],
  },
  {
    groupId: "lpg-density-search",
    members: [
      { hostId: "density-host-alpha", localId: "search-index", name: "Search Index", iconIndex: 5, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "search-index", name: "Search Index", iconIndex: 5, budgets: [{ managed: 1, native: 1 }] },
    ],
  },
  {
    groupId: "lpg-density-design",
    members: [
      { hostId: "density-host-alpha", localId: "design-tokens", name: "Design Tokens", iconIndex: 6, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "design-tokens", name: "Design Tokens", iconIndex: 6, budgets: [{ managed: 1, native: 1 }] },
    ],
  },
  {
    groupId: "lpg-density-cli",
    members: [
      { hostId: "density-host-beta", localId: "cli-runner", name: "CLI Runner", iconIndex: 0, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "cli-runner", name: "CLI Runner", iconIndex: 0, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  {
    groupId: "lpg-density-docs",
    members: [
      { hostId: "density-host-alpha", localId: "doc-portal", name: "Docs Portal", iconIndex: 1, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "doc-portal", name: "Docs Portal", iconIndex: 1, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  {
    groupId: "lpg-density-telemetry",
    members: [
      { hostId: "density-host-alpha", localId: "telemetry-ingest", name: "Telemetry Ingest", iconIndex: 2, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "telemetry-ingest", name: "Telemetry Ingest", iconIndex: 2, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  // Unknown passive-roster coverage lives on the beta member of this group.
  {
    groupId: "lpg-density-schema",
    members: [
      { hostId: "density-host-beta", localId: "schema-registry", name: "Schema Registry", iconIndex: 3, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "schema-registry", name: "Schema Registry", iconIndex: 3, budgets: [{ managed: 2, native: 3 }] },
    ],
  },
  {
    groupId: "lpg-density-release",
    members: [
      { hostId: "density-host-alpha", localId: "release-tools", name: "Release Tools", iconIndex: 4, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "release-tools-mirror", name: "Release Tools Mirror", iconIndex: 4, budgets: [{ managed: 1, native: 1 }] },
    ],
  },
  {
    groupId: "lpg-density-media",
    members: [
      { hostId: "density-host-alpha", localId: "media-worker", name: "Media Worker", iconIndex: 5, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-beta", localId: "media-transcoder", name: "Media Transcoder", iconIndex: 5, budgets: [{ managed: 1, native: 1 }] },
    ],
  },
  {
    groupId: "lpg-density-cache",
    members: [
      { hostId: "density-host-beta", localId: "build-cache", name: "Build Cache", iconIndex: 6, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "build-cache-ci", name: "Build Cache CI", iconIndex: 6, budgets: [{ managed: 1, native: 1 }] },
    ],
  },
  {
    groupId: "lpg-density-policy",
    members: [
      { hostId: "density-host-alpha", localId: "policy-auditor", name: "Policy Auditor", iconIndex: 0, budgets: [{ managed: 2, native: 3 }] },
      { hostId: "density-host-gamma", localId: "policy-auditor", name: "Policy Auditor", iconIndex: 0, budgets: [{ managed: 1, native: 1 }] },
    ],
  },
];

/** Ungrouped solo projects: duplicate names, an unrelated equal name, quiet empties. */
const SOLO_SPECS: readonly MemberSpec[] = [
  // Duplicate display names across hosts with different host-local IDs.
  { hostId: "density-host-alpha", localId: "shared-svc-alpha", name: "Shared Service", iconIndex: 0, budgets: [{ managed: 2, native: 3 }] },
  { hostId: "density-host-beta", localId: "shared-svc-beta", name: "Shared Service", iconIndex: 1, budgets: [{ managed: 2, native: 3 }] },
  // Unrelated single-host project sharing the crowded project's name.
  { hostId: "density-host-gamma", localId: "density-core-solo", name: "Density Core", iconIndex: 2, budgets: [{ managed: 1, native: 1 }] },
  // Grouping metadata not advertised: unknown, not confirmed ungrouped.
  { hostId: "density-host-alpha", localId: "queue-inspector", name: "Queue Inspector", iconIndex: 3, budgets: [{ managed: 2, native: 3 }], groupingKnown: false },
  { hostId: "density-host-alpha", localId: "local-notes", name: "Local Notes", iconIndex: 4, budgets: [{ managed: 2, native: 3 }] },
  { hostId: "density-host-beta", localId: "mobile-shell", name: "Mobile Shell", iconIndex: 5, budgets: [{ managed: 2, native: 3 }] },
  { hostId: "density-host-gamma", localId: "doc-cache", name: "Doc Cache", iconIndex: 6, budgets: [{ managed: 1, native: 1 }] },
  { hostId: "density-host-alpha", localId: "web-gateway", name: "Web Gateway", iconIndex: 0, budgets: [{ managed: 1, native: 1 }] },
  { hostId: "density-host-beta", localId: "sync-daemon", name: "Sync Daemon", iconIndex: 1, budgets: [{ managed: 1, native: 1 }] },
  { hostId: "density-host-gamma", localId: "metrics-store", name: "Metrics Store", iconIndex: 2, budgets: [{ managed: 2, native: 3 }] },
  // Sparse quiet projects with zero workspaces.
  { hostId: "density-host-gamma", localId: "cold-vault-1", name: "Cold Vault A", iconIndex: 3, budgets: [] },
  { hostId: "density-host-alpha", localId: "cold-vault-2", name: "Cold Vault B", iconIndex: 4, budgets: [] },
  { hostId: "density-host-beta", localId: "cold-vault-3", name: "Cold Vault C", iconIndex: 5, budgets: [] },
  { hostId: "density-host-gamma", localId: "cold-vault-4", name: "Cold Vault D", iconIndex: 6, budgets: [] },
  { hostId: "density-host-alpha", localId: "cold-vault-5", name: "Cold Vault E", iconIndex: 0, budgets: [] },
  { hostId: "density-host-beta", localId: "cold-vault-6", name: "Cold Vault F", iconIndex: 1, budgets: [] },
];

const DENSE_PREFIX = "density-core-w0";
const DENSE_MANAGED_ID = `${DENSE_PREFIX}-m0`;
/** Explicit cross-host delegation source: the dense workspace coordinator on alpha. */
const DELEGATION_SOURCE_ID = qualifyId("density-host-alpha", "agent", DENSE_MANAGED_ID);

function denseManagedState(index: number): Partial<OverviewNode> {
  if (index === 0) return { label: "Density coordinator task", state: "working" };
  if (index === 1) return { label: "Density verification runner", state: "working" };
  if (index === 2) return { label: "Density approval gate", state: "waiting", attention: true, attentionReason: "permission" };
  if (index === 3) {
    return {
      label: "Failing density integration task", state: "error",
      attention: true, attentionReason: "error", detail: "Exit code 1 in density verification step",
    };
  }
  if (index === 4) return { label: "Density unread completion", state: "finished", attention: true, attentionReason: "finished" };
  if (index === 6) return { label: "Density unknown-state task", state: "unknown" };
  if (index === 7) return { label: "Density closed task", state: "closed" };
  return {};
}

function denseNativeState(index: number): Partial<OverviewNode> {
  const foldParent = { parentId: DELEGATION_SOURCE_ID, managedAgentId: DENSE_MANAGED_ID };
  if (index < 2) return { ...foldParent, state: "working" };
  if (index === 2) {
    return { ...foldParent, state: "error", attention: true, attentionReason: "error", detail: "Density subtask assertion failure" };
  }
  if (index === 3) return { ...foldParent, state: "canceled" };
  // Unread finished result that stays folded inside the settled group.
  if (index === 4) return { ...foldParent, state: "finished", attention: true, attentionReason: "finished" };
  if (index === 5) return { ...foldParent, state: "closed" };
  if (index === 6) return { ...foldParent, state: "idle" };
  return { ...foldParent, state: "finished" };
}

function buildDensity(): { model: OverviewModel; anchors: GraphDensityFixtureAnchors } {
  const hosts = makeHosts();
  const projects: OverviewProject[] = [];
  const workspaces: OverviewWorkspace[] = [];
  const nodes: OverviewNode[] = [];
  const sparseProjectIds: string[] = [];

  let denseWorkspaceId = "";
  let denseFoldedUnreadId = "";
  let nestedNativeId = "";
  let nestedNativeParentId = "";
  const delegationTargetIds: string[] = [];
  const unknownRosterAgentIds: string[] = [];
  let notResidentAgentId = "";
  const statusSampleNodeIds: { -readonly [K in keyof GraphDensityFixtureAnchors["statusSampleNodeIds"]]: string } = {
    working: "", waitingPermission: "", error: "", unreadFinished: "", canceled: "", closed: "", idle: "",
  };

  const buildMember = (member: MemberSpec, prefix: string, logicalGroupId: string | undefined,
    managedState: (i: number, workspaceIndex: number) => Partial<OverviewNode>,
    nativeState: (j: number, workspaceIndex: number) => Partial<OverviewNode>): string[] => {
    const projectDisplayId = qualifyId(member.hostId, "project", member.localId);
    const workspaceIds: string[] = [];
    member.budgets.forEach((budget, w) => {
      const wsId = qualifyId(member.hostId, "workspace", `${member.localId}-w${w}`);
      workspaceIds.push(wsId);
      const workspace: OverviewWorkspace = {
        id: wsId,
        hostId: member.hostId,
        projectId: member.localId,
        projectDisplayId,
        name: `${member.name} task ${w + 1}`,
        projectName: member.name,
        iconUrl: icon(member.iconIndex),
        agentIds: [],
      };
      workspaces.push(workspace);
      nodes.push(...populateDensityWorkspace(workspace, w, budget.managed, budget.native, `${prefix}-w${w}`, managedState, nativeState));
    });
    projects.push({
      id: projectDisplayId,
      hostId: member.hostId,
      projectId: member.localId,
      name: member.name,
      iconUrl: icon(member.iconIndex),
      groupingKnown: member.groupingKnown ?? true,
      ...(logicalGroupId ? { logicalGroupId } : {}),
      workspaceIds,
    });
    if (member.budgets.length === 0) sparseProjectIds.push(projectDisplayId);
    return workspaceIds;
  };

  // Crowded group: dense workspace composition, delegation targets, anchors.
  {
    const spec = CROWDED_GROUP;
    for (const [memberIndex, member] of spec.members.entries()) {
      const prefix = memberIndex === 0 ? "density-core" : memberIndex === 1 ? "core-beta" : "core-gamma";
      const managedState = (i: number, w: number): Partial<OverviewNode> => {
        if (memberIndex === 0) return w === 0 ? denseManagedState(i) : {};
        // One explicit cross-host delegated runner per copy's first workspace:
        // beta target is live; gamma target is stale last-known on the offline host.
        if (w === 0 && i === 0) {
          const label = memberIndex === 1 ? "Cross-host delegated runner" : "Offline delegated runner";
          return { label, state: "working", delegationParentId: DELEGATION_SOURCE_ID };
        }
        return {};
      };
      const nativeState = (j: number, w: number) => (memberIndex === 0 && w === 0 ? denseNativeState(j) : {});
      const workspaceIds = buildMember(member, prefix, spec.groupId, managedState, nativeState);
      if (memberIndex === 0) {
        denseWorkspaceId = workspaceIds[0]!;
        const denseNodes = nodes.filter(node => node.workspaceId === denseWorkspaceId);
        const denseBySubagent = (subagentId: string) => denseNodes.find(node => node.providerSubagentId === subagentId)!;
        const denseByManaged = (managedId: string) => denseNodes.find(node => node.managedAgentId === managedId && node.kind === "agent")!;
        const firstNative = denseBySubagent(`${DENSE_PREFIX}-n0`);
        nestedNativeParentId = firstNative.id;
        // Nested native: a provider-subagent whose parent is another native.
        const nested = denseBySubagent(`${DENSE_PREFIX}-n50`);
        nested.parentId = nestedNativeParentId;
        nested.managedAgentId = firstNative.managedAgentId;
        nestedNativeId = nested.id;
        statusSampleNodeIds.working = denseByManaged(DENSE_MANAGED_ID).id;
        statusSampleNodeIds.waitingPermission = denseByManaged(`${DENSE_PREFIX}-m2`).id;
        statusSampleNodeIds.error = denseByManaged(`${DENSE_PREFIX}-m3`).id;
        statusSampleNodeIds.unreadFinished = denseByManaged(`${DENSE_PREFIX}-m4`).id;
        statusSampleNodeIds.canceled = denseBySubagent(`${DENSE_PREFIX}-n3`).id;
        statusSampleNodeIds.closed = denseByManaged(`${DENSE_PREFIX}-m7`).id;
        statusSampleNodeIds.idle = denseBySubagent(`${DENSE_PREFIX}-n6`).id;
        denseFoldedUnreadId = denseBySubagent(`${DENSE_PREFIX}-n4`).id;
      } else {
        const firstWorkspace = qualifyId(member.hostId, "workspace", `${member.localId}-w0`);
        delegationTargetIds.push(nodes.find(node => node.workspaceId === firstWorkspace && node.kind === "agent")!.id);
      }
    }
  }

  for (const [groupIndex, spec] of QUIET_GROUPS.entries()) {
    for (const member of spec.members) {
      const isUnknownRosterMember = spec.groupId === "lpg-density-schema" && member.hostId === "density-host-beta";
      const managedState = () => (isUnknownRosterMember
        ? { rosterAvailability: "unknown" as const, rosterFreshness: "refreshing" as const }
        : {});
      buildMember(member, `q${groupIndex}`, spec.groupId, managedState, () => ({}));
      if (isUnknownRosterMember) {
        unknownRosterAgentIds.push(...[0, 1].map(i => qualifyId(member.hostId, "agent", `q${groupIndex}-w0-m${i}`)));
      }
    }
  }

  for (const [soloIndex, member] of SOLO_SPECS.entries()) {
    const isNotResident = member.localId === "mobile-shell";
    const managedState = (i: number) => (isNotResident && i === 1
      ? { rosterAvailability: "not_resident" as const }
      : {});
    buildMember(member, `solo${soloIndex}`, undefined, managedState, () => ({}));
    if (isNotResident) notResidentAgentId = qualifyId(member.hostId, "agent", `solo${soloIndex}-w0-m1`);
  }

  // Two projectless/Unassigned workspaces (never counted as project roots).
  const unassignedAlpha: OverviewWorkspace = {
    id: qualifyId("density-host-alpha", "workspace", "ws-unassigned-alpha"),
    hostId: "density-host-alpha",
    projectId: null,
    projectDisplayId: null,
    name: "Scratch investigation",
    projectName: "Unassigned",
    agentIds: [],
  };
  const unassignedBeta: OverviewWorkspace = {
    id: qualifyId("density-host-beta", "workspace", "ws-unassigned-beta"),
    hostId: "density-host-beta",
    projectId: "missing-remote-project",
    projectDisplayId: null,
    name: "Orphaned checkout",
    projectName: "Unknown project",
    agentIds: [],
  };
  workspaces.push(unassignedAlpha, unassignedBeta);
  nodes.push(
    ...populateDensityWorkspace(unassignedAlpha, 0, 2, 3, "unassigned-a", () => ({}), () => ({})),
    ...populateDensityWorkspace(unassignedBeta, 0, 1, 3, "unassigned-b", () => ({}), () => ({})),
  );

  // Workspace-less agents on a live host and on the offline host.
  const orphanAlphaId = qualifyId("density-host-alpha", "agent", "orphan-alpha-m0");
  const orphanGammaId = qualifyId("density-host-gamma", "agent", "orphan-gamma-m0");
  nodes.push(
    {
      id: orphanAlphaId,
      hostId: "density-host-alpha",
      kind: "agent",
      workspaceId: null,
      managedAgentId: "orphan-alpha-m0",
      label: "Workspace-less standalone agent",
      state: "idle",
      attention: false,
      attentionReason: null,
      provider: "codex",
      rosterAvailability: "resident",
      rosterFreshness: "current",
      freshness: "current",
    },
    {
      id: orphanGammaId,
      hostId: "density-host-gamma",
      kind: "agent",
      workspaceId: null,
      managedAgentId: "orphan-gamma-m0",
      label: "Offline workspace-less agent",
      state: "idle",
      attention: false,
      attentionReason: null,
      provider: "codex",
      rosterAvailability: "resident",
      rosterFreshness: "stale",
      freshness: "stale",
    },
  );

  const model = addOperationsEdges({
    hosts,
    projects,
    workspaces,
    nodes,
    edges: [],
    events: [],
    revision: 1,
  });

  const anchors: GraphDensityFixtureAnchors = {
    hostIds: DENSITY_HOST_IDS,
    offlineHostId: "density-host-gamma",
    unknownRosterHostId: "density-host-beta",
    crowdedGroupId: CROWDED_GROUP.groupId,
    crowdedProjectIds: {
      alpha: qualifyId("density-host-alpha", "project", "density-core"),
      beta: qualifyId("density-host-beta", "project", "density-core"),
      gamma: qualifyId("density-host-gamma", "project", "density-core-ci"),
    },
    denseWorkspaceId,
    denseFoldParentId: DELEGATION_SOURCE_ID,
    denseFoldedUnreadNativeId: denseFoldedUnreadId,
    nestedNativeId,
    nestedNativeParentId,
    delegationSourceId: DELEGATION_SOURCE_ID,
    delegationTargetIds: [delegationTargetIds[0]!, delegationTargetIds[1]!],
    duplicateNameProjectIds: [
      qualifyId("density-host-alpha", "project", "shared-svc-alpha"),
      qualifyId("density-host-beta", "project", "shared-svc-beta"),
    ],
    unrelatedEqualNameProjectId: qualifyId("density-host-gamma", "project", "density-core-solo"),
    unknownGroupingProjectId: qualifyId("density-host-alpha", "project", "queue-inspector"),
    unknownRosterAgentIds,
    notResidentAgentId,
    unknownStateNodeId: qualifyId("density-host-alpha", "agent", `${DENSE_PREFIX}-m6`),
    statusSampleNodeIds,
    unassignedWorkspaceIds: [unassignedAlpha.id, unassignedBeta.id],
    orphanAgentIds: [orphanAlphaId, orphanGammaId],
    sparseProjectIds,
  };

  return { model, anchors };
}

export function graphDensityAnchors(): GraphDensityFixtureAnchors {
  return buildDensity().anchors;
}

/** A fresh, immutable, deterministic screenshot-density model on every call. */
export function graphDensityFixture(): OverviewModel {
  return buildDensity().model;
}
