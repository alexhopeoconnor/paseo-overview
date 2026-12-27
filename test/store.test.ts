import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOverviewStore } from "../client/store";
import { createOverviewHosts } from "../client/hosts";
import { observeDirectory, ReadGate, ReadQueue, type DirectoryChange, type DirectoryPage, type Observation, type OverviewApi } from "../client/transport";
import { isHostAuthoritative, isHostLive } from "../shared/hosts";
import type { AgentRecord, NativeRecord, ProjectIcon, RosterSnapshot, WorkspaceRecord } from "../shared/observation";
import { BubbleStore } from "../client/bubbles";
import { ActivityTracker } from "../client/activity";
import { COMMUNICATION_TTL_MS, lastContactLabel } from "../client/communications";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}
async function flush() { for (let index = 0; index < 20; index++) await Promise.resolve(); }
class FakeObservation<T> implements Observation<T> {
  private observers = new Set<Parameters<Observation<T>["subscribe"]>[0]>();
  private value?: T;
  readonly ready: Promise<T>;
  release = vi.fn(async () => { this.observers.clear(); });
  constructor(input: T | Promise<T>) {
    this.ready = Promise.resolve(input).then(value => {
      this.value = value;
      for (const observer of this.observers) observer.snapshot(value);
      return value;
    });
  }
  subscribe(observer: Parameters<Observation<T>["subscribe"]>[0]) {
    this.observers.add(observer);
    if (this.value !== undefined) observer.snapshot(this.value);
    return () => { this.observers.delete(observer); };
  }
  emit(message: unknown) { for (const observer of this.observers) observer.update(message); }
  observerCount() { return this.observers.size; }
}
const parent: AgentRecord = { id: "parent", workspaceId: "workspace", provider: "codex", title: "Parent", status: "running" };
const child: NativeRecord = { id: "child", parentAgentId: "parent", provider: "codex", title: "Child", description: null, status: "running", toolCallId: "native-tool" };
const roster: RosterSnapshot = { parentAgentId: "parent", availability: "resident", cursor: { generation: "one", revision: 1 }, subagents: [child] };
const pageInfo = { nextCursor: null, hasMore: false };
const disposals: Array<() => void> = [];

function setup(options: { acknowledgement?: Promise<object>; observeActivity?: boolean; agent?: AgentRecord; workspaces?: WorkspaceRecord[] } = {}) {
  const observations: FakeObservation<unknown>[] = [];
  const directory = new FakeObservation({ entries: [{ agent: options.agent ?? parent }], pageInfo });
  const workspace = new FakeObservation({
    entries: options.workspaces ?? [{ id: "workspace", projectId: "project", name: "Workspace", projectDisplayName: "Project" }], pageInfo,
  });
  const events = new FakeObservation(options.acknowledgement ?? {});
  observations.push(directory, workspace, events);
  const timelineHandlers = new Map<string, (value: unknown) => void>();
  const timelineReleases = new Map<string, ReturnType<typeof vi.fn>>();
  const timelineReadiness: Promise<void>[] = [];
  const mutations = {
    refresh: vi.fn(() => { throw new Error("forbidden refresh"); }),
    refetch: vi.fn(() => { throw new Error("forbidden history read"); }),
    create: vi.fn(() => { throw new Error("forbidden create"); }),
    reload: vi.fn(() => { throw new Error("forbidden reload"); }),
    send: vi.fn(() => { throw new Error("forbidden prompt"); }),
    archive: vi.fn(() => { throw new Error("forbidden archive"); }),
    respondToPermission: vi.fn(() => { throw new Error("forbidden permission response"); }),
  };
  const listAgents = vi.fn(async (_options: unknown) => ({ ...(await directory.ready), subscription: directory }));
  const listWorkspaces = vi.fn(async (_options: unknown): Promise<DirectoryPage<WorkspaceRecord>> => ({ ...(await workspace.ready), subscription: workspace }));
  const subscribeTimeline = vi.fn((id: string, handler: (value: unknown) => void) => {
    timelineHandlers.set(id, handler);
    const release = vi.fn(async () => { if (timelineHandlers.get(id) === handler) timelineHandlers.delete(id); });
    timelineReleases.set(id, release);
    return Object.assign(() => { void release(); }, { ready: timelineReadiness.shift() ?? Promise.resolve(), release });
  });
  const api = {
    observeEvents: vi.fn(() => events),
    agents: { list: listAgents, create: mutations.create, ref: (id: string) => ({
      ...mutations, timeline: { refetch: mutations.refetch, subscribe: (handler: (value: unknown) => void) => subscribeTimeline(id, handler) },
    }) },
    workspaces: { list: listWorkspaces },
    projects: { list: vi.fn(async () => ({ projects: [{ projectId: "project", projectDisplayName: "Project", projectIconRevision: "one" }] })) },
  };
  const changed = vi.fn(), failed = vi.fn();
  const readRoster = vi.fn(async (_parentAgentId: string) => roster), readIcon = vi.fn(async (_projectId: string): Promise<ProjectIcon | null> => null);
  const store = createOverviewStore({
    hostId: "host", paseo: api as unknown as OverviewApi, readRoster, readIcon,
    onChange: changed, onError: failed, observeActivity: options.observeActivity,
  });
  disposals.push(() => store.dispose());
  return { store, api, events, directory, workspace, listAgents, listWorkspaces, readRoster, readIcon, changed, failed, mutations, timelineHandlers, timelineReleases, timelineReadiness, subscribeTimeline, observations };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); vi.useRealTimers(); });

describe("Overview observations", () => {
  it("observes nullable workspace pages and replays projectless ownership changes without activity", async () => {
    const test = setup();
    const first: DirectoryPage<WorkspaceRecord> = {
      entries: [
        { id: "unowned-snapshot", projectId: null, projectDisplayName: null, projectRootPath: null, name: "Unowned snapshot" },
        ...Array.from({ length: 199 }, (_, index) => ({ id: `owned-${index}`, projectId: "project", projectDisplayName: "Project", name: `Owned ${index}` })),
      ],
      pageInfo: { nextCursor: "second", hasMore: true }, sync: { generation: "directory", headSeq: 1 },
    };
    const observation = new FakeObservation(first), second = deferred<DirectoryPage<WorkspaceRecord>>();
    test.listWorkspaces.mockImplementation(async input => (input as { page?: { cursor?: string } }).page?.cursor
      ? second.promise : { ...first, subscription: observation });
    await test.store.start(); await flush();
    expect(test.store.model.readiness.workspaces).toBe(false);
    observation.emit({ type: "workspace_update", payload: {
      kind: "upsert", workspace: { id: "late", projectId: null, projectDisplayName: null, projectRootPath: null, name: "Unowned" },
      generation: "directory", seq: 2,
    } });
    second.resolve({ entries: [{ id: "late", projectId: "project", projectDisplayName: "Stale project", name: "Stale" }], pageInfo });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.workspaces).toHaveLength(201);
    expect(test.store.model.workspaces.find(item => item.id === "host:workspace:unowned-snapshot")).toMatchObject({
      projectId: null, projectDisplayId: null, projectName: "Unassigned", iconUrl: undefined,
    });
    expect(test.store.model.workspaces.find(item => item.id === "host:workspace:late")).toMatchObject({
      name: "Unowned", projectId: null, projectDisplayId: null, projectName: "Unassigned", iconUrl: undefined,
    });
    expect(test.store.model.projects[0].workspaceIds).toHaveLength(199);
    expect(test.store.model.readiness.workspaces).toBe(true);
    expect(test.readIcon.mock.calls).toEqual([["project"]]);

    observation.emit({ type: "workspace_update", payload: {
      kind: "upsert", workspace: { id: "late", projectId: "project", projectDisplayName: null, name: "Now owned" },
      generation: "directory", seq: 3,
    } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.workspaces.find(item => item.id === "host:workspace:late")).toMatchObject({
      projectId: "project", projectDisplayId: "host:project:project", projectName: "Project",
    });
    expect(test.store.model.projects[0].workspaceIds).toHaveLength(200);
    observation.emit({ type: "workspace_update", payload: {
      kind: "upsert", workspace: { id: "late", projectId: null, projectDisplayName: null, name: "Unowned again" },
      generation: "directory", seq: 4,
    } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.projects[0].workspaceIds).toHaveLength(199);
    expect(test.store.model.workspaces.find(item => item.id === "host:workspace:late")?.projectName).toBe("Unassigned");
    expect(test.readIcon.mock.calls).toEqual([["project"]]);
    expect(test.store.model.events).toEqual([]);
    for (const forbidden of Object.values(test.mutations)) expect(forbidden).not.toHaveBeenCalled();
    expect(test.failed).not.toHaveBeenCalled();
  });

  it.each(["replacement", "subscription_restored", "reconnect"])("keeps archived children absent across %s without false activity or pending previews", async mode => {
    const test = setup();
    let current: RosterSnapshot = { ...roster, subagents: [{ ...child, archivedAt: "2026-12-27T00:00:00Z" }] };
    test.readRoster.mockImplementation(async () => current);
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const nativeChildren = () => test.store.model.nodes.filter(node => node.kind === "provider-subagent");
    const upsert = (revision: number, archivedAt: string | null, status: NativeRecord["status"] = "running") => test.events.emit({
      type: "agent.provider_subagents.update", payload: {
        kind: "upsert", subagent: { ...child, archivedAt, status }, cursor: { generation: "one", revision },
      },
    });
    expect(nativeChildren()).toEqual([]);
    upsert(2, "2026-12-27T00:00:00Z", "failed");
    upsert(1, null); await vi.advanceTimersByTimeAsync(50);
    expect(nativeChildren()).toEqual([]);
    expect(test.store.model.events).toEqual([]);
    upsert(3, null); await vi.advanceTimersByTimeAsync(50);
    expect(nativeChildren()).toHaveLength(1);
    expect(test.store.model.events).toMatchObject([{ kind: "activity", text: "Subagent started" }]);
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 1,
      item: { type: "assistant_message", text: "Pending child text" }, timestamp: "now",
    } });
    await vi.advanceTimersByTimeAsync(50);
    const observed = test.store.model.events.length;
    upsert(4, "2026-12-27T00:00:01Z", "completed");
    upsert(6, "2026-12-27T00:00:01Z", "failed");
    upsert(5, null);
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 2,
      item: { type: "assistant_message", text: "Late archived output" }, timestamp: "now",
    } });
    await vi.advanceTimersByTimeAsync(900);
    expect(nativeChildren()).toEqual([]);
    expect(test.store.model.events).toHaveLength(observed);
    expect(test.store.model.events.some(event => event.displayOnly || event.kind === "finished" || event.kind === "error")).toBe(false);

    current = { ...current, cursor: { generation: "after-refresh", revision: 1 } };
    if (mode === "reconnect") { test.store.setConnection("disconnected"); test.store.setConnection("connected"); }
    else test.timelineHandlers.get("parent")!({ event: { type: mode } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.readRoster).toHaveBeenCalledTimes(2);
    expect(nativeChildren()).toEqual([]);
    expect(test.store.model.events.some(event => event.displayOnly || event.kind === "finished" || event.kind === "error")).toBe(false);
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "upsert", subagent: { ...child, archivedAt: null }, cursor: { generation: "after-refresh", revision: 2 }, replayed: true,
    } });
    const beforeReplay = test.store.model.events.length;
    await vi.advanceTimersByTimeAsync(50);
    expect(nativeChildren()).toHaveLength(1);
    expect(test.store.model.events).toHaveLength(beforeReplay);
    for (const forbidden of Object.values(test.mutations)) expect(forbidden).not.toHaveBeenCalled();
    expect(test.failed).not.toHaveBeenCalled();
  });

  it("waits for event acknowledgement and makes only passive reads", async () => {
    const ack = deferred<object>(), test = setup({ acknowledgement: ack.promise });
    const pending = test.store.start(); await flush();
    expect(test.readRoster).not.toHaveBeenCalled();
    expect(test.listAgents).not.toHaveBeenCalled();
    ack.resolve({}); await pending; await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.workspaces).toHaveLength(1);
    expect(test.store.model.projects).toHaveLength(1);
    expect(test.store.model.readiness).toEqual({ projects: true, workspaces: true, agents: true });
    expect(test.store.model.nodes).toHaveLength(2);
    expect(test.store.model.events).toEqual([]);
    expect(test.listAgents).toHaveBeenCalledWith(expect.objectContaining({ includeBackground: true, scope: "active", page: { limit: 200 } }));
    expect(test.listWorkspaces).toHaveBeenCalledWith(expect.objectContaining({ includeBackground: true }));
    for (const forbidden of Object.values(test.mutations)) expect(forbidden).not.toHaveBeenCalled();
  });

  it("consumes later pages and replays removal over an in-flight page", async () => {
    const test = setup();
    const first = { entries: [{ agent: parent }], pageInfo: { nextCursor: "second", hasMore: true } };
    const initial = new FakeObservation(first);
    const second = deferred<{ entries: Array<{ agent: AgentRecord }>; pageInfo: typeof pageInfo }>();
    test.listAgents.mockImplementation(async (input: unknown) => {
      const query = input as { page?: { cursor?: string } };
      if (query.page?.cursor) return await second.promise as never;
      return { ...first, subscription: initial } as never;
    });
    await test.store.start(); await flush();
    expect(test.store.model.readiness.agents).toBe(false);
    expect(test.store.model.readiness.workspaces).toBe(true);
    expect(test.store.model.readiness.projects).toBe(true);
    initial.emit({ type: "agent_update", payload: { kind: "remove", agentId: "late" } });
    second.resolve({ entries: [{ agent: { ...parent, id: "late" } }], pageInfo });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.listAgents).toHaveBeenCalledTimes(2);
    expect(test.store.model.nodes.filter(node => node.kind === "agent").map(node => node.managedAgentId)).toEqual(["parent"]);
    expect(test.store.model.readiness.agents).toBe(true);
    test.store.dispose(); expect(initial.release).toHaveBeenCalledOnce();
  });

  it("observes empty project roots and live icon/name changes without emitting activity", async () => {
    const test = setup();
    test.api.projects.list.mockResolvedValue({ projects: [
      { projectId: "project", projectDisplayName: "Project", projectIconRevision: "one" },
      { projectId: "empty", projectDisplayName: "Empty project", projectIconRevision: "empty-one" },
    ] });
    test.readIcon.mockImplementation(async projectId => ({ mimeType: "image/png", data: projectId === "empty" ? "ZW1wdHk=" : "cHJvamVjdA==" }));
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.readIcon).toHaveBeenCalledWith("empty");
    expect(test.store.model.projects.find(project => project.projectId === "empty")).toMatchObject({
      id: "host:project:empty", name: "Empty project", workspaceIds: [], iconUrl: "data:image/png;base64,ZW1wdHk=",
    });
    test.events.emit({ type: "project.update", payload: { kind: "upsert", project: {
      projectId: "empty", projectDisplayName: "Renamed", projectIconRevision: "empty-two",
    } } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.projects.find(project => project.projectId === "empty")?.name).toBe("Renamed");
    expect(test.readIcon.mock.calls.filter(([id]) => id === "empty")).toHaveLength(2);
    expect(test.store.model.events).toEqual([]);
    test.events.emit({ type: "project.update", payload: { kind: "remove", projectId: "empty" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.projects.map(project => project.projectId)).toEqual(["project"]);
    expect(test.store.model.events).toEqual([]);
  });

  it("keeps the last coherent graph while reconnect snapshots are incomplete", async () => {
    const test = setup();
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    test.store.setConnection("disconnected");
    const nextProjects = deferred<Awaited<ReturnType<typeof test.api.projects.list>>>();
    test.api.projects.list.mockReturnValue(nextProjects.promise);
    test.store.setConnection("connected");
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.projects).toBe(before.projects);
    expect(test.store.model.workspaces).toBe(before.workspaces);
    expect(test.store.model.nodes).toEqual(before.nodes.map(node => ({ ...node, freshness: "refreshing", ...(node.kind === "agent" ? { rosterFreshness: "refreshing" } : {}) })));
    expect(test.store.model.readiness.projects).toBe(false);
    nextProjects.resolve({ projects: [{ projectId: "project", projectDisplayName: "Fresh name", projectIconRevision: "two" }] });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.readiness).toEqual({ projects: true, workspaces: true, agents: true });
    expect(test.store.model.projects[0].name).toBe("Fresh name");
    expect(test.store.model.events).toEqual([]);
  });

  it("recovers project readiness after a failed snapshot without accepting an incomplete project list", async () => {
    const test = setup();
    test.api.projects.list.mockRejectedValueOnce(new Error("Temporary project read failure"));
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.readiness.projects).toBe(false);
    expect(test.store.model.projects).toEqual([]);
    test.events.emit({ type: "project.update", payload: { kind: "upsert", project: {
      projectId: "another", projectDisplayName: "Another project", projectIconRevision: "new",
    } } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.api.projects.list).toHaveBeenCalledTimes(2);
    expect(test.store.model.readiness.projects).toBe(true);
    expect(new Set(test.store.model.projects.map(project => project.projectId))).toEqual(new Set(["project", "another"]));
    expect(test.store.model.events).toEqual([]);
  });

  it("reuses the normalised graph collections for event-only publications", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    test.timelineHandlers.get("parent")?.({ timestamp: "event", event: { type: "turn_started", turnId: "event" } });
    await vi.advanceTimersByTimeAsync(50);
    const after = test.store.model;
    expect(after).not.toBe(before);
    expect(after.events).toHaveLength(1);
    expect(after.projects).toBe(before.projects);
    expect(after.workspaces).toBe(before.workspaces);
    expect(after.nodes).toBe(before.nodes);
    expect(after.edges).toBe(before.edges);
    expect(after.revision).toBeGreaterThan(before.revision);

    // Preview/event expiry re-publishes without treating the graph as changed.
    await vi.advanceTimersByTimeAsync(9000);
    const expired = test.store.model;
    expect(expired.events).toEqual([]);
    expect(expired.projects).toBe(before.projects);
    expect(expired.workspaces).toBe(before.workspaces);
    expect(expired.nodes).toBe(before.nodes);
    expect(expired.edges).toBe(before.edges);
  });

  it("invalidates graph collections when a directory status changes", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: {
      ...parent, title: "Renamed", status: "idle",
    } } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const after = test.store.model;
    expect(after.projects).not.toBe(before.projects);
    expect(after.workspaces).not.toBe(before.workspaces);
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.edges).not.toBe(before.edges);
    expect(after.nodes.find(node => node.id === "host:agent:parent")).toMatchObject({
      label: "Renamed", state: "idle",
    });
  });

  it("invalidates graph collections when a reused directory record is mutated in place", async () => {
    const mutable: AgentRecord = { ...parent };
    const test = setup({ agent: mutable });
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    mutable.title = "Mutated upstream";
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: mutable } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const after = test.store.model;
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.nodes.find(node => node.id === "host:agent:parent")?.label).toBe("Mutated upstream");
  });

  it("publishes passive waitingOn work without treating it as permission attention", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: {
      ...parent, status: "idle", waitingOn: 2,
    } } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const passive = test.store.model.nodes.find(node => node.kind === "agent")!;
    expect(passive).toMatchObject({ state: "waiting", attention: false, attentionReason: null, waitingOn: 2 });
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: {
      ...parent, status: "idle", requiresAttention: true, attentionReason: "permission",
    } } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.nodes.find(node => node.kind === "agent")).toMatchObject({
      state: "waiting", attention: true, attentionReason: "permission",
    });
  });

  it("invalidates graph collections when a roster callback changes a child", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    expect(before.nodes.find(node => node.id === "host:native:parent:child")?.state).toBe("working");
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "upsert", subagent: { ...child, status: "completed" },
      cursor: { generation: "one", revision: 2 },
    } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const after = test.store.model;
    expect(after.projects).not.toBe(before.projects);
    expect(after.workspaces).not.toBe(before.workspaces);
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.edges).not.toBe(before.edges);
    expect(after.nodes.find(node => node.id === "host:native:parent:child")?.state).toBe("finished");
  });

  it("invalidates graph collections when an icon callback publishes a new URL", async () => {
    const icon = deferred<ProjectIcon | null>();
    const test = setup();
    test.readIcon.mockReturnValue(icon.promise);
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    expect(before.projects[0]?.iconUrl).toBeUndefined();
    icon.resolve({ mimeType: "image/png", data: "aWNvbg==" });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const after = test.store.model;
    expect(after.projects).not.toBe(before.projects);
    expect(after.nodes).not.toBe(before.nodes);
    expect(after.edges).not.toBe(before.edges);
    expect(after.projects[0]?.iconUrl).toBe("data:image/png;base64,aWNvbg==");
  });

  it("overlays freshness on the retained graph without replacing retained collections", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    test.store.setConnection("disconnected");
    const stale = test.store.model;
    expect(stale.nodes).not.toBe(before.nodes);
    expect(stale.projects).toBe(before.projects);
    expect(stale.workspaces).toBe(before.workspaces);
    expect(stale.edges).toBe(before.edges);
    expect(stale.freshness).toBe("stale");
    expect(stale.nodes.every(node => node.freshness === "stale")).toBe(true);
  });

  it("does not animate metadata or replayed native history, and deduplicates mirrored native tools", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: { ...parent, title: "Renamed" } } });
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 1,
      item: { type: "assistant_message", text: "Historical text" }, timestamp: new Date().toISOString(), replayed: true,
    } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toEqual([]);
    test.timelineHandlers.get("parent")?.({ agentId: "parent", epoch: "e", seq: 2, event: {
      type: "timeline", item: { type: "tool_call", callId: "native-tool", name: "agent", status: "running" },
    } });
    const fresh = { type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 2,
      item: { type: "assistant_message", text: "New child output." }, timestamp: new Date().toISOString(),
    } };
    test.events.emit(fresh); test.events.emit(fresh); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toHaveLength(1);
    expect(test.store.model.events[0].text).toBeUndefined();
    expect(test.store.model.events[0].nodeId).toContain(":native:");
    await vi.advanceTimersByTimeAsync(800);
    expect(test.store.model.events.filter(event => event.displayOnly)).toMatchObject([
      { preview: { detail: "New child output." } },
    ]);
  });

  it("releases observations while hidden and ignores RPC completion after disposal", async () => {
    const pending = deferred<RosterSnapshot>(), test = setup();
    test.readRoster.mockReturnValue(pending.promise);
    await test.store.start(); await flush();
    test.store.setVisible(false);
    for (const observation of test.observations) expect(observation.release).toHaveBeenCalledOnce();
    expect(test.timelineReleases.get("parent")).toHaveBeenCalledOnce();
    test.store.dispose(); const count = test.changed.mock.calls.length;
    pending.resolve(roster); await flush(); await vi.advanceTimersByTimeAsync(9000);
    expect(test.changed).toHaveBeenCalledTimes(count);
    expect(test.failed).not.toHaveBeenCalled();
  });

  it("releases a directory whose initial request completes after hiding", async () => {
    const test = setup(), late = deferred<Awaited<ReturnType<typeof test.listAgents>>>();
    test.listAgents.mockReturnValue(late.promise);
    const starting = test.store.start(); await flush(); test.store.setVisible(false);
    late.resolve({ ...(await test.directory.ready), subscription: test.directory });
    await starting; await flush();
    expect(test.directory.release).toHaveBeenCalledOnce();
    expect(test.subscribeTimeline).not.toHaveBeenCalled();
    expect(test.readRoster).not.toHaveBeenCalled();
  });

  it("releases rejected timeline subscriptions and retries only on a later agent update", async () => {
    const test = setup(), ready = deferred<void>();
    test.timelineReadiness.push(ready.promise);
    await test.store.start(); await flush();
    const release = test.timelineReleases.get("parent");
    ready.reject(new Error("Temporary timeline failure")); await flush();
    expect(release).toHaveBeenCalledOnce();
    expect(test.failed).toHaveBeenCalledWith("Temporary timeline failure", "detail");
    expect(test.subscribeTimeline).toHaveBeenCalledOnce();
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: parent } });
    await flush();
    expect(test.subscribeTimeline).toHaveBeenCalledTimes(2);
    test.timelineHandlers.get("parent")?.({ agentId: "parent", timestamp: "fresh", event: { type: "turn_started", turnId: "new" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toHaveLength(1);
  });

  it("does not let a late rejection or callback release a newer timeline subscription", async () => {
    const test = setup(), ready = deferred<void>();
    test.timelineReadiness.push(ready.promise);
    await test.store.start(); await flush();
    const oldHandler = test.timelineHandlers.get("parent")!, oldRelease = test.timelineReleases.get("parent")!;
    oldHandler({ agentId: "parent", event: { type: "error", error: "Observation failed" } });
    expect(oldRelease).toHaveBeenCalledOnce();
    expect(test.subscribeTimeline).toHaveBeenCalledOnce();
    test.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: parent } }); await flush();
    const newHandler = test.timelineHandlers.get("parent"), newRelease = test.timelineReleases.get("parent")!;
    expect(test.subscribeTimeline).toHaveBeenCalledTimes(2);
    ready.reject(new Error("Late readiness rejection")); await flush();
    oldHandler({ agentId: "parent", event: { type: "error", error: "Late callback" } });
    expect(oldRelease).toHaveBeenCalledOnce();
    expect(newRelease).not.toHaveBeenCalled();
    expect(test.timelineHandlers.get("parent")).toBe(newHandler);
    expect(test.failed).toHaveBeenCalledTimes(1);
  });

  it("discards activity on disconnect and starts fresh observations on reconnect", async () => {
    const test = setup(); await test.store.start(); await flush();
    test.timelineHandlers.get("parent")?.({ agentId: "parent", timestamp: "now", event: { type: "turn_started", turnId: "turn" } });
    await vi.advanceTimersByTimeAsync(50); expect(test.store.model.events).toHaveLength(1);
    test.store.setConnection("disconnected"); expect(test.store.model.events).toEqual([]);
    expect(test.store.model.connection).toBe("disconnected");
    test.store.setConnection("connected"); await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.api.observeEvents).toHaveBeenCalledTimes(2);
    expect(test.store.model.events).toEqual([]);
  });

  it("preserves the last native roster and project icons while disconnected", async () => {
    const test = setup();
    test.readIcon.mockResolvedValue({ mimeType: "image/png", data: "aWNvbg==" });
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    expect(before.nodes.filter(node => node.kind === "provider-subagent")).toHaveLength(1);
    expect(before.workspaces[0].iconUrl).toBe("data:image/png;base64,aWNvbg==");
    test.store.setConnection("disconnected");
    expect(test.store.model.nodes).toEqual(before.nodes.map(node => ({ ...node, freshness: "stale", ...(node.kind === "agent" ? { rosterFreshness: "stale" } : {}) })));
    expect(test.store.model.workspaces).toBe(before.workspaces);
    expect(test.store.model.connection).toBe("disconnected");
    expect(test.store.model.events).toEqual([]);
  });

  it("phone metadata mode never subscribes to managed timelines or accepts native activity", async () => {
    const test = setup({ observeActivity: false }); await test.store.start(); await flush();
    expect(test.subscribeTimeline).not.toHaveBeenCalled();
    expect(test.readRoster).toHaveBeenCalledOnce();
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 1,
      item: { type: "assistant_message", text: "Old parser lost replay marker" }, timestamp: "now",
    } });
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "upsert", subagent: { ...child, status: "completed" }, cursor: { generation: "one", revision: 2 },
    } });
    await vi.advanceTimersByTimeAsync(50); expect(test.store.model.events).toEqual([]);
    expect(test.store.model.nodes.find(node => node.kind === "provider-subagent")?.state).toBe("finished");
  });

  it("retains every intermediate identity and icon while resumed passive reads lag directories", async () => {
    const test = setup();
    const oldIcon = { mimeType: "image/png", data: "b2xk" };
    test.readIcon.mockResolvedValue(oldIcon);
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const ids = test.store.model.nodes.map(node => node.id);
    const publication = test.changed.mock.calls.length;
    test.store.suspend();
    const nextRoster = deferred<RosterSnapshot>(), nextIcon = deferred<ProjectIcon | null>();
    test.readRoster.mockReturnValue(nextRoster.promise);
    test.readIcon.mockReturnValue(nextIcon.promise);
    test.api.projects.list.mockResolvedValue({ projects: [{ projectId: "project", projectDisplayName: "Project", projectIconRevision: "two" }] });
    await test.store.resume(); await flush(); await vi.advanceTimersByTimeAsync(50);

    expect(test.store.model.readiness).toEqual({ projects: true, workspaces: true, agents: true });
    expect(test.store.model.nodes.find(node => node.kind === "provider-subagent")?.freshness).toBe("refreshing");
    for (const [model] of test.changed.mock.calls.slice(publication)) {
      expect(model.nodes.map((node: { id: string }) => node.id)).toEqual(ids);
      expect(model.projects[0].iconUrl).toBe("data:image/png;base64,b2xk");
      expect(model.events).toEqual([]);
    }

    nextRoster.resolve(roster);
    nextIcon.resolve({ mimeType: "image/png", data: "bmV3" });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.nodes.map(node => node.id)).toEqual(ids);
    expect(test.store.model.nodes.every(node => node.freshness === "current")).toBe(true);
    expect(test.store.model.projects[0].iconUrl).toBe("data:image/png;base64,bmV3");
    for (const forbidden of Object.values(test.mutations)) expect(forbidden).not.toHaveBeenCalled();
  });

  it("retains cached rosters on failed invalidation and ignores activity until coverage is current", async () => {
    const test = setup();
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    test.readRoster.mockRejectedValue(new Error("Temporary roster failure"));
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "remove", parentAgentId: "parent", subagentId: "child",
    } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.nodes.find(node => node.kind === "provider-subagent")).toMatchObject({
      id: "host:native:parent:child", state: "working", freshness: "stale",
    });
    expect(test.failed).toHaveBeenCalledWith("Temporary roster failure", "detail");
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "new", seq: 4,
      item: { type: "assistant_message", text: "Unverified old child" }, timestamp: "now",
    } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toEqual([]);
  });

  it("waits for resume acknowledgement and does not reload an unchanged icon", async () => {
    const test = setup();
    test.readIcon.mockResolvedValue({ mimeType: "image/png", data: "aWNvbg==" });
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    test.store.suspend();
    const ack = deferred<object>(), resumedEvents = new FakeObservation(ack.promise);
    test.api.observeEvents.mockReturnValue(resumedEvents);
    const pending = test.store.resume();
    resumedEvents.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "remove", parentAgentId: "parent", subagentId: "child",
    } });
    await flush();
    expect(test.readRoster).toHaveBeenCalledOnce();
    ack.resolve({}); await pending; await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.readRoster).toHaveBeenCalledTimes(2);
    expect(test.readIcon).toHaveBeenCalledOnce();
    expect(test.store.model.projects[0].iconUrl).toBe("data:image/png;base64,aWNvbg==");
  });

  it("applies confirmed parent removal without resurrecting a delayed cached roster", async () => {
    const test = setup();
    await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    test.store.suspend();
    const delayed = deferred<RosterSnapshot>();
    test.readRoster.mockReturnValue(delayed.promise);
    await test.store.resume(); await flush();
    test.directory.emit({ type: "agent_update", payload: { kind: "remove", agentId: "parent" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.nodes).toEqual([]);
    delayed.resolve(roster); await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.nodes).toEqual([]);
  });

  it("retains useful structured tool detail and stable streaming source identities", async () => {
    const test = setup();
    await test.store.start(); await flush();
    const emit = (seq: number, item: unknown) => test.timelineHandlers.get("parent")?.({ epoch: "e", seq, event: { type: "timeline", item } });
    emit(1, { type: "tool_call", callId: "shell1", name: "shell", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0 } });
    emit(2, { type: "assistant_message", messageId: "message1", text: "a ".repeat(300) });
    emit(3, { type: "assistant_message", messageId: "message1", text: "a ".repeat(400) });
    await vi.advanceTimersByTimeAsync(50);
    const [tool, first, second] = test.store.model.events;
    expect(tool.preview).toEqual({ title: "Command finished", detail: "npm test · exit 0", truncated: false });
    expect(first.sourceKey).toBe(second.sourceKey);
    expect(first.preview).toBeUndefined();
    await vi.advanceTimersByTimeAsync(800);
    expect(test.store.model.events.find(event => event.displayOnly)?.preview).toMatchObject({ truncated: true });
  });

  it("assembles additive rows once, preserves whitespace, and keeps preview flushes out of activity", async () => {
    const test = setup(); await test.store.start(); await flush();
    const emit = (seq: number, text: string, replayed = false) => test.timelineHandlers.get("parent")?.({ epoch: "e", seq, replayed,
      event: { type: "timeline", item: { type: "assistant_message", messageId: "m", text } } });
    emit(1, "Hel"); emit(1, "Hel"); emit(2, "lo"); emit(3, " "); emit(2, "wrong");
    emit(9, "historical", true); emit(4, "world"); emit(5, ". ");
    await vi.advanceTimersByTimeAsync(50);
    const tracker = new ActivityTracker();
    expect(test.store.model.events).toHaveLength(4); // Whitespace alone is not work.
    expect(test.store.model.events.every(event => !event.preview && !event.text)).toBe(true);
    tracker.ingest(test.store.model.events, Date.now());
    const id = "host:agent:parent", initial = tracker.score(id, Date.now());
    await vi.advanceTimersByTimeAsync(800);
    expect(test.store.model.events.filter(event => event.displayOnly)).toMatchObject([
      { preview: { detail: "Hello world." } },
    ]);
    expect(tracker.ingest(test.store.model.events, Date.now())).toEqual([]);
    expect(tracker.score(id, Date.now())).toBeLessThan(initial);
  });

  it("does not guess delivery identity for legacy assistant chunks without sequence metadata", async () => {
    const test = setup(); await test.store.start(); await flush();
    const handler = test.timelineHandlers.get("parent")!;
    for (let index = 0; index < 2; index++) handler({ timestamp: "legacy", event: {
      type: "timeline", item: { type: "assistant_message", text: "Repeated text." },
    } });
    await vi.advanceTimersByTimeAsync(1500);
    expect(test.store.model.events).toEqual([]);
  });

  it("ignores duplicate turn starts and gives a failure its real error instead of pending text", async () => {
    const test = setup(); await test.store.start(); await flush();
    const handler = test.timelineHandlers.get("parent")!;
    const started = { timestamp: "started", event: { type: "turn_started", turnId: "turn" } };
    handler(started);
    handler({ epoch: "e", seq: 1, event: { type: "timeline", item: { type: "assistant_message", text: "Pending." } } });
    handler(started);
    await vi.advanceTimersByTimeAsync(900);
    expect(test.store.model.events.find(event => event.displayOnly)?.preview?.detail).toBe("Pending.");
    handler({ epoch: "e", seq: 2, event: { type: "timeline", item: { type: "assistant_message", text: "Do not replace the error." } } });
    handler({ timestamp: "failed", event: { type: "turn_failed", turnId: "turn", error: "Provider failed" } });
    await vi.advanceTimersByTimeAsync(1500);
    expect(test.store.model.events.some(event => event.displayOnly)).toBe(false);
    expect(test.store.model.events.find(event => event.kind === "error")?.text).toBe("Provider failed");
  });

  it("preserves equal deltas at distinct positions and attaches the final tail to completion", async () => {
    const test = setup(); await test.store.start(); await flush();
    const handler = test.timelineHandlers.get("parent")!;
    for (const [seq, text] of [[1, "ha"], [2, "ha"], [3, "."]] as const) handler({ epoch: "e", seq,
      event: { type: "timeline", item: { type: "assistant_message", messageId: "m", text } } });
    handler({ timestamp: "finished", event: { type: "turn_completed", turnId: "turn" } });
    await vi.advanceTimersByTimeAsync(50);
    const terminal = test.store.model.events.find(event => event.kind === "finished");
    expect(terminal?.preview).toEqual({ title: "Turn finished", detail: "haha.", truncated: false });
    const bubbles = new BubbleStore();
    bubbles.ingest(test.store.model.events, new Map(test.store.model.nodes.map(node => [node.id, node])), Date.now());
    expect(bubbles.current(Date.now())[0]).toMatchObject({ kind: "finished", preview: terminal?.preview });
    await vi.advanceTimersByTimeAsync(1500);
    expect(test.store.model.events.some(event => event.displayOnly)).toBe(false);
  });

  it("attaches a native final short reply to the one real completion event", async () => {
    const test = setup(); await test.store.start(); await flush();
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 1,
      item: { type: "assistant_message", messageId: "m", text: "Done." }, timestamp: "now",
    } });
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "upsert", subagent: { ...child, status: "completed", updatedAt: "finished" }, cursor: { generation: "one", revision: 2 },
    } });
    await vi.advanceTimersByTimeAsync(900);
    expect(test.store.model.events.filter(event => event.kind === "finished")).toMatchObject([
      { preview: { title: "Subagent finished", detail: "Done." } },
    ]);
    expect(test.store.model.events.some(event => event.displayOnly)).toBe(false);
  });

  it.each(["hidden", "disconnected", "replacement", "subscription_restored", "removed", "disposed"])("cancels pending previews when %s", async mode => {
    const test = setup(); await test.store.start(); await flush();
    const handler = test.timelineHandlers.get("parent")!;
    handler({ epoch: "e", seq: 1, event: { type: "timeline", item: { type: "assistant_message", text: "Pending text" } } });
    if (mode === "hidden") test.store.setVisible(false);
    else if (mode === "disconnected") test.store.setConnection("disconnected");
    else if (mode === "disposed") test.store.dispose();
    else if (mode === "removed") test.directory.emit({ type: "agent_update", payload: { kind: "remove", agentId: "parent" } });
    else handler({ event: { type: mode } });
    await vi.advanceTimersByTimeAsync(1500);
    expect(test.store.model.events.some(event => event.displayOnly)).toBe(false);
  });

  it("drops a removed native child's pending preview and resets assembly across epochs", async () => {
    const test = setup(); await test.store.start(); await flush();
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 1,
      item: { type: "assistant_message", text: "Removed child" }, timestamp: "now",
    } });
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "remove", parentAgentId: "parent", subagentId: "child", cursor: { generation: "one", revision: 2 },
    } });
    const handler = test.timelineHandlers.get("parent")!;
    handler({ epoch: "old", seq: 1, event: { type: "timeline", item: { type: "assistant_message", messageId: "m", text: "Old " } } });
    handler({ epoch: "new", seq: 1, event: { type: "timeline", item: { type: "assistant_message", messageId: "m", text: "New." } } });
    await vi.advanceTimersByTimeAsync(900);
    expect(test.store.model.events.filter(event => event.displayOnly)).toMatchObject([{ nodeId: "host:agent:parent", preview: { detail: "New." } }]);
  });

  it("retains a readable preview through raw ring overflow without renewing it", async () => {
    const test = setup(); await test.store.start(); await flush();
    const handler = test.timelineHandlers.get("parent")!;
    handler({ epoch: "e", seq: 1, event: { type: "timeline", item: { type: "assistant_message", messageId: "m", text: "Readable." } } });
    await vi.advanceTimersByTimeAsync(900);
    const preview = test.store.model.events.find(event => event.displayOnly)!;
    for (let seq = 2; seq <= 90; seq++) handler({ epoch: "e", seq, event: { type: "timeline", item: { type: "reasoning", text: "PRIVATE" } } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events.filter(event => !event.displayOnly)).toHaveLength(64);
    expect(test.store.model.events.find(event => event.displayOnly)).toEqual(preview);
    expect(JSON.stringify(test.store.model.events)).not.toContain("PRIVATE");
    await vi.advanceTimersByTimeAsync(9000);
    expect(test.store.model.events.some(event => event.displayOnly)).toBe(false);
  });
});

describe("managed communication provenance", () => {
  type Store = ReturnType<typeof setup>;
  const message = (overrides: Record<string, unknown> = {}) => ({
    event: "message", sender: { id: "sender", title: "Parent" }, text: "PRIVATE BODY", ...overrides,
  });
  function emit(test: Store, seq: number, callId: string, payload: unknown, epoch = "epoch", replayed = false) {
    test.timelineHandlers.get("parent")?.({ epoch, seq, replayed, event: { type: "timeline", item: {
      type: "tool_call", callId, name: "agent_message", status: "completed", agentMessage: payload,
    } } });
  }

  it("produces one metadata-only message event for a managed recipient, with no tool duplicate or body", async () => {
    const test = setup(); await test.store.start(); await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = test.store.model;
    emit(test, 1, "paseo-agent-message:one", message());
    await vi.advanceTimersByTimeAsync(50);
    const events = test.store.model.events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      hostId: "host", nodeId: "host:agent:parent", kind: "message",
      preview: { title: "Message received", truncated: false },
    });
    expect(events[0].text).toBeUndefined();
    expect(events[0].communication).toEqual({
      id: "host:communication:parent:paseo-agent-message%3Aone",
      senderId: "host:agent:sender", senderHostId: "host",
      recipientId: "host:agent:parent", recipientHostId: "host",
      kind: "message", observedAt: expect.any(Number), expiresAt: expect.any(Number),
    });
    expect(events[0].communication!.expiresAt - events[0].communication!.observedAt).toBe(300_000);
    expect(JSON.stringify(events)).not.toContain("PRIVATE BODY");
    expect(events.filter(event => event.kind === "tool")).toEqual([]);
    expect(test.store.model.nodes.some(node => node.id === "host:agent:sender")).toBe(false);
    expect(test.store.model.edges).toBe(before.edges);
    const tracker = new ActivityTracker();
    expect(tracker.ingest(events, Date.now())).toHaveLength(1);
    expect(tracker.score("host:agent:parent", Date.now())).toBe(1);
  });

  it("deduplicates across epochs and replay, and rejects malformed or unknown structured payloads", async () => {
    const test = setup(); await test.store.start(); await flush();
    emit(test, 1, "duplicate", message());
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toHaveLength(1);

    emit(test, 1, "duplicate", message(), "other-epoch");
    emit(test, 2, "duplicate", message(), "epoch");
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toHaveLength(1);

    emit(test, 3, "replayed", message(), "epoch", true);
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events).toHaveLength(1);

    const malformed = [
      message({ sender: { id: "sender", serverId: "" } }),
      message({ sender: { id: "sender", serverId: 42 } }),
      message({ event: "later" }),
      message({ sender: {} }),
      message({ text: 42 }),
      message({ sender: { id: "sender", title: "Parent" }, extra: true, event: "unknown" }),
      null,
    ];
    for (const [index, payload] of malformed.entries()) {
      emit(test, 10 + index, `malformed-${index}`, payload);
    }
    await vi.advanceTimersByTimeAsync(50);
    const communications = test.store.model.events.filter(event => event.communication);
    expect(communications).toHaveLength(1);
    const tools = test.store.model.events.filter(event => event.kind === "tool");
    expect(tools).toHaveLength(malformed.length);
    expect(tools.every(event => !event.communication)).toBe(true);
    expect(JSON.stringify(tools)).not.toContain("PRIVATE BODY");

    emit(test, 20, "remote", message({ sender: { id: "sender", serverId: "remote", title: "Parent", extra: true }, ignored: true }));
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events.filter(event => event.communication)).toHaveLength(2);
    expect(test.store.model.events.filter(event => event.communication).at(-1)?.communication).toMatchObject({
      senderId: "remote:agent:sender", senderHostId: "remote",
      recipientId: "host:agent:parent", recipientHostId: "host",
    });
    expect(test.store.model.nodes.some(node => node.id === "host:agent:parent")).toBe(true);
  });

  it("does not parse provider-native timeline rows as managed recipient provenance", async () => {
    const test = setup(); await test.store.start(); await flush();
    test.events.emit({ type: "agent.provider_subagents.update", payload: {
      kind: "timeline", parentAgentId: "parent", subagentId: "child", epoch: "e", seq: 1,
      item: { type: "tool_call", callId: "native", name: "agent_message", status: "completed",
        agentMessage: message() }, timestamp: "now",
    } });
    await vi.advanceTimersByTimeAsync(50);
    expect(test.store.model.events.every(event => !event.communication)).toBe(true);
    expect(test.store.model.events).toMatchObject([{ kind: "tool", nodeId: "host:native:parent:child" }]);
  });
});

describe("directory resynchronization", () => {
  type Value = { id: string; name: string; seq?: number };
  const snapshot = (name: string, generation: string, headSeq: number): DirectoryPage<Value> => ({
    entries: [{ id: "item", name }], pageInfo, sync: { generation, headSeq },
  });
  async function directory(first: DirectoryPage<Value>, readNext: () => Promise<DirectoryPage<Value>>) {
    const observation = new FakeObservation(first), changed = vi.fn(), failed = vi.fn(), freshness = vi.fn();
    const read = vi.fn(async (_cursor?: string, subscribe?: boolean) => subscribe
      ? { ...first, subscription: observation } : readNext());
    const cleanup = await observeDirectory<Value>({
      read, id: value => value.id, version: value => value.seq,
      change: value => value as DirectoryChange<Value>, changed, freshness, failed, alive: () => true,
    });
    disposals.push(cleanup); await flush();
    return { observation, changed, failed, freshness, read };
  }

  it("replays updates arriving during a generation-change snapshot request", async () => {
    const pending = deferred<DirectoryPage<Value>>();
    const test = await directory(snapshot("old", "old", 1), () => pending.promise);
    test.observation.emit({ id: "item", value: { id: "item", name: "at snapshot" }, generation: "new", seq: 1 });
    test.observation.emit({ id: "item", value: { id: "item", name: "newest" }, generation: "new", seq: 2 });
    pending.resolve(snapshot("at snapshot", "new", 1)); await flush();
    expect(test.changed).toHaveBeenLastCalledWith([{ id: "item", name: "newest" }]);
  });

  it("preserves updates arriving during the fresh read after buffer overflow", async () => {
    const page = deferred<DirectoryPage<Value>>(), retry = deferred<DirectoryPage<Value>>();
    const readNext = vi.fn().mockReturnValueOnce(page.promise).mockReturnValueOnce(retry.promise);
    const first = { ...snapshot("old", "one", 1), pageInfo: { hasMore: true, nextCursor: "page-2" } };
    const test = await directory(first, readNext);
    for (let seq = 2; seq < 520; seq++) test.observation.emit({ id: "item", value: { id: "item", name: "busy" }, generation: "one", seq });
    page.resolve({ entries: [], pageInfo }); await flush();
    expect(readNext).toHaveBeenCalledTimes(2);
    test.observation.emit({ id: "item", generation: "one", seq: 521 });
    retry.resolve(snapshot("must be removed", "one", 520)); await flush();
    expect(test.changed).toHaveBeenLastCalledWith([]);
  });

  it("can resynchronize after the generation refresh rejects", async () => {
    const failedRead = deferred<DirectoryPage<Value>>(), retry = deferred<DirectoryPage<Value>>();
    const readNext = vi.fn().mockReturnValueOnce(failedRead.promise).mockReturnValueOnce(retry.promise);
    const test = await directory(snapshot("old", "old", 1), readNext);
    expect(test.freshness).toHaveBeenLastCalledWith("current");
    test.observation.emit({ id: "item", value: { id: "item", name: "new" }, generation: "new", seq: 1 });
    expect(test.freshness).toHaveBeenLastCalledWith("refreshing");
    failedRead.reject(new Error("temporary read failure")); await flush();
    expect(test.failed).toHaveBeenCalledOnce();
    expect(test.freshness).toHaveBeenLastCalledWith("stale");
    expect(test.changed).toHaveBeenLastCalledWith([{ id: "item", name: "old" }]);
    test.observation.emit({ id: "item", value: { id: "item", name: "recovered" }, generation: "new", seq: 2 });
    expect(readNext).toHaveBeenCalledTimes(2);
    retry.resolve(snapshot("recovered", "new", 2)); await flush();
    expect(test.changed).toHaveBeenLastCalledWith([{ id: "item", name: "recovered" }]);
    expect(test.freshness).toHaveBeenLastCalledWith("current");
  });
});

describe("multi-host coordinator", () => {
  function coordinatorHost(hostId: string, input: {
    title?: string; directory?: FakeObservation<any>; workspace?: FakeObservation<any>; events?: FakeObservation<unknown>;
  } = {}) {
    const title = input.title ?? `Agent ${hostId}`;
    const directory = input.directory ?? new FakeObservation({ entries: [{
      agent: { id: "same", workspaceId: "same", provider: "codex", title, status: "idle" } as AgentRecord,
    }], pageInfo });
    const workspace = input.workspace ?? new FakeObservation({ entries: [{
      id: "same", projectId: "project", name: `Workspace ${hostId}`, projectDisplayName: `Project ${hostId}`,
    }], pageInfo });
    const events = input.events ?? new FakeObservation<unknown>({});
    const timelineHandlers = new Map<string, (value: unknown) => void>();
    const timelineReleases = new Map<string, ReturnType<typeof vi.fn>>();
    const roster: RosterSnapshot = { parentAgentId: "same", availability: "resident",
      cursor: { generation: hostId, revision: 1 }, subagents: [] };
    const providerSnapshot = vi.fn(async () => roster);
    const getIcon = vi.fn(async (_projectId: string): Promise<ProjectIcon | null> => null);
    const api = {
      observeEvents: vi.fn(() => events),
      agents: {
        list: vi.fn(async () => ({ ...(await directory.ready), subscription: directory })),
        ref: vi.fn((id: string) => {
          const subscribe = vi.fn((handler: (value: unknown) => void) => {
            timelineHandlers.set(id, handler);
            const release = vi.fn(async () => { if (timelineHandlers.get(id) === handler) timelineHandlers.delete(id); });
            timelineReleases.set(id, release);
            return Object.assign(() => { void release(); }, { ready: Promise.resolve(), release });
          });
          return { timeline: { subscribe, refetch: vi.fn() },
            providerSubagents: { snapshot: providerSnapshot } };
        }),
      },
      workspaces: { list: vi.fn(async () => ({ ...(await workspace.ready), subscription: workspace })) },
      projects: {
        list: vi.fn(async () => ({ projects: [{ projectId: "project", projectDisplayName: `Project ${hostId}`, projectIconRevision: "one" }] })),
        getIcon,
      },
    };
    return { api: api as unknown as OverviewApi, observations: [directory, workspace, events],
      directory, workspace, events, timelineHandlers, timelineReleases, providerSnapshot, getIcon };
  }

  it("retries failed startup on a later online reconciliation without disturbing other hosts", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    vi.mocked(one.api.agents.list).mockRejectedValueOnce(new Error("Temporary initial directory failure"));
    const hosts = createOverviewHosts({
      acquire: id => id === "one" ? one.api : two.api, observeActivity: true, onChange: vi.fn(),
    });
    const summaries = [{ id: "one", label: "One", status: "online" as const }, { id: "two", label: "Two", status: "online" as const }];
    hosts.setHosts(summaries); await flush();
    expect(hosts.model.hosts.find(host => host.id === "one")?.connection).toBe("disconnected");
    expect(hosts.model.hosts.find(host => host.id === "one")?.error).toBe("Temporary initial directory failure");
    expect(hosts.model.hosts.find(host => host.id === "two")?.connection).toBe("connected");
    const otherReads = vi.mocked(two.api.agents.list).mock.calls.length;
    vi.mocked(one.api.agents.list).mockRejectedValueOnce(new Error("Second transient failure"));
    hosts.setHosts(summaries); await flush();
    expect(hosts.model.hosts.find(host => host.id === "one")?.connection).toBe("disconnected");
    expect(hosts.model.hosts.find(host => host.id === "one")?.error).toBe("Second transient failure");
    hosts.setHosts(summaries); await flush();
    expect(hosts.model.hosts.find(host => host.id === "one")?.connection).toBe("connected");
    expect(hosts.model.hosts.find(host => host.id === "one")?.error).toBeUndefined();
    expect(hosts.model.nodes.some(node => node.hostId === "one")).toBe(true);
    expect(vi.mocked(two.api.agents.list).mock.calls.length).toBe(otherReads);
    hosts.dispose();
  });

  it("keeps roster and icon detail failures as diagnostics without a host-wide error", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const child: NativeRecord = { id: "child", parentAgentId: "same", provider: "codex",
      title: "Child", description: null, status: "running" };
    one.providerSnapshot.mockResolvedValueOnce({ parentAgentId: "same", availability: "resident",
      cursor: { generation: "one", revision: 1 }, subagents: [child] })
      .mockRejectedValue(new Error("Temporary roster failure"));
    one.getIcon.mockRejectedValue(new Error("Temporary icon failure"));
    const changed = vi.fn(), failed = vi.fn();
    const hosts = createOverviewHosts({
      acquire: id => id === "one" ? one.api : two.api, observeActivity: false,
      onChange: changed, onError: failed,
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts.find(host => host.id === "one")?.error).toBeUndefined();
    expect(hosts.model.nodes.find(node => node.id === "one:native:same:child")).toMatchObject({
      state: "working", freshness: "current",
    });
    expect(failed).toHaveBeenCalledWith("one", "Temporary icon failure");

    const invalidate = { type: "agent.provider_subagents.update", payload: {
      kind: "remove", parentAgentId: "same", subagentId: "missing",
    } };
    one.events.emit(invalidate); await flush(); await vi.advanceTimersByTimeAsync(50);
    one.events.emit(invalidate); await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.nodes.find(node => node.id === "one:native:same:child")).toMatchObject({
      state: "working", freshness: "stale",
    });
    expect(hosts.model.hosts.find(host => host.id === "one")?.error).toBeUndefined();
    expect(failed.mock.calls).toEqual(expect.arrayContaining([
      ["one", "Temporary roster failure"], ["one", "Temporary icon failure"],
    ]));
    for (const [model] of changed.mock.calls) {
      expect(model.hosts.find((host: { id: string }) => host.id === "one")?.error).toBeUndefined();
    }
    expect(hosts.model.hosts.find(host => host.id === "two")).toMatchObject({ connection: "connected" });
    expect(hosts.model.nodes.some(node => node.hostId === "two")).toBe(true);
    expect(hosts.model.hosts.find(host => host.id === "two")?.error).toBeUndefined();
  });

  it("isolates duplicate raw IDs and event sequences across two hosts", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const changed = vi.fn(), failed = vi.fn();
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: true,
      onChange: changed, onError: failed,
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);

    expect(hosts.model.hosts.map(host => host.id)).toEqual(["one", "two"]);
    expect(hosts.model.projects.map(project => project.id)).toEqual(["one:project:project", "two:project:project"]);
    expect(hosts.model.nodes.map(node => node.id)).toEqual(["one:agent:same", "two:agent:same"]);
    expect(hosts.model.nodes.map(node => node.label)).toEqual(["Agent one", "Agent two"]);
    expect(hosts.model.nodes.every(node => node.workspaceId === `${node.hostId}:workspace:same`)).toBe(true);
    expect(isHostAuthoritative(hosts.model, "one")).toBe(true);
    expect(isHostAuthoritative(hosts.model, "two")).toBe(true);

    expect(one.timelineHandlers.has("same")).toBe(true);
    expect(two.timelineHandlers.has("same")).toBe(true);
    one.timelineHandlers.get("same")?.({ timestamp: "same", event: { type: "turn_started", turnId: "same" } });
    two.timelineHandlers.get("same")?.({ timestamp: "same", event: { type: "turn_started", turnId: "same" } });
    await vi.advanceTimersByTimeAsync(50);
    const events = hosts.model.events;
    expect(events).toHaveLength(2);
    expect(new Set(events.map(event => event.id)).size).toBe(2);
    expect(events.map(event => event.hostId).sort()).toEqual(["one", "two"]);
    expect(events.every(event => event.nodeId.startsWith(`${event.hostId}:agent:`))).toBe(true);
    expect(failed).not.toHaveBeenCalled();
  });

  it("reuses composed graph collections for host events and rebuilds them for graph changes", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = hosts.model;

    one.timelineHandlers.get("same")?.({ timestamp: "event-one", event: { type: "turn_started", turnId: "event-one" } });
    await vi.advanceTimersByTimeAsync(50);
    const afterEvent = hosts.model;
    expect(afterEvent.events.some(event => event.hostId === "one")).toBe(true);
    expect(afterEvent.projects).toBe(before.projects);
    expect(afterEvent.workspaces).toBe(before.workspaces);
    expect(afterEvent.nodes).toBe(before.nodes);
    expect(afterEvent.edges).toBe(before.edges);

    two.timelineHandlers.get("same")?.({ timestamp: "event-two", event: { type: "turn_started", turnId: "event-two" } });
    await vi.advanceTimersByTimeAsync(50);
    const afterSecondEvent = hosts.model;
    expect(afterSecondEvent.events.some(event => event.hostId === "two")).toBe(true);
    expect(afterSecondEvent.projects).toBe(before.projects);
    expect(afterSecondEvent.workspaces).toBe(before.workspaces);
    expect(afterSecondEvent.nodes).toBe(before.nodes);
    expect(afterSecondEvent.edges).toBe(before.edges);

    one.directory.emit({ type: "agent_update", payload: { kind: "upsert", agent: {
      id: "same", workspaceId: "same", provider: "codex", title: "Changed one", status: "idle",
    } } });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const afterDirectory = hosts.model;
    expect(afterDirectory.projects).not.toBe(before.projects);
    expect(afterDirectory.workspaces).not.toBe(before.workspaces);
    expect(afterDirectory.nodes).not.toBe(before.nodes);
    expect(afterDirectory.edges).not.toBe(before.edges);
    expect(afterDirectory.nodes.find(node => node.hostId === "one")?.label).toBe("Changed one");
    expect(afterDirectory.nodes.find(node => node.hostId === "two")?.label).toBe("Agent two");
  });

  it("filters hosts without replaying their retained events or entities", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    two.timelineHandlers.get("same")?.({ timestamp: "before", event: { type: "turn_started", turnId: "before" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events.some(event => event.hostId === "two")).toBe(true);

    hosts.setFilter("one");
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts.map(host => host.id)).toEqual(["one"]);
    expect(hosts.model.nodes.map(node => node.hostId)).toEqual(["one"]);
    expect(hosts.model.projects.map(project => project.hostId)).toEqual(["one"]);
    expect(two.observations.every(observation => observation.release.mock.calls.length > 0)).toBe(true);

    hosts.setFilter(null);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts.map(host => host.id)).toEqual(["one", "two"]);
    expect(hosts.model.nodes.map(node => node.hostId)).toEqual(["one", "two"]);
    expect(hosts.model.events.filter(event => event.hostId === "two")).toEqual([]);
  });

  it("stamps each emitted catalogue with the filter that composed it, including an empty host set", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const changed = vi.fn();
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: false, onChange: changed,
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    changed.mockClear();

    hosts.setFilter("one");
    expect(hosts.hostFilter).toBe("one");
    expect(changed).toHaveBeenCalled();
    let [model, filter] = changed.mock.calls.at(-1)!;
    expect(filter).toBe("one");
    expect(model.hosts.map((host: { id: string }) => host.id)).toEqual(["one"]);

    hosts.setFilter("missing");
    [model, filter] = changed.mock.calls.at(-1)!;
    expect(hosts.hostFilter).toBe("missing");
    expect(filter).toBe("missing");
    expect(model.hosts).toEqual([]);
    expect(model.projects).toEqual([]);

    hosts.setFilter(null);
    [model, filter] = changed.mock.calls.at(-1)!;
    expect(hosts.hostFilter).toBeNull();
    expect(filter).toBeNull();
    expect(model.hosts.map((host: { id: string }) => host.id)).toEqual(["one", "two"]);
  });

  it("retains a coherent snapshot while a replacement borrowed API starts reading", async () => {
    const first = coordinatorHost("one", { title: "Old agent" });
    let current = first.api;
    const directories = deferred<{ entries: Array<{ agent: AgentRecord }>; pageInfo: typeof pageInfo }>();
    const workspaces = deferred<{ entries: Array<{ id: string; projectId: string; name: string; projectDisplayName: string }>; pageInfo: typeof pageInfo }>();
    const replacement = coordinatorHost("one", {
      title: "New agent", directory: new FakeObservation(directories.promise), workspace: new FakeObservation(workspaces.promise),
    });
    const hosts = createOverviewHosts({
      acquire: () => current, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.nodes[0]?.label).toBe("Old agent");
    const oldHandler = first.timelineHandlers.get("same");
    const before = hosts.model.events.length;

    current = replacement.api;
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    // The replacement has not finished its directory reads, but the previous
    // coherent graph remains visible instead of collapsing to an empty host.
    expect(hosts.model.projects.map(project => project.id)).toEqual(["one:project:project"]);
    expect(hosts.model.nodes[0]).toMatchObject({ id: "one:agent:same", label: "Old agent" });
    expect(first.observations.every(observation => observation.release.mock.calls.length > 0)).toBe(true);
    oldHandler?.({ timestamp: "late", event: { type: "turn_started", turnId: "late" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events).toHaveLength(before);

    directories.resolve({ entries: [{ agent: {
      id: "same", workspaceId: "same", provider: "codex", title: "New agent", status: "idle",
    } }], pageInfo });
    workspaces.resolve({ entries: [{ id: "same", projectId: "project", name: "Workspace one", projectDisplayName: "Project one" }], pageInfo });
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.nodes[0]?.label).toBe("New agent");
    expect(isHostAuthoritative(hosts.model, "one")).toBe(true);
  });

  it("keeps one live observation and reattaches passive fork reads across C1 -> null -> C2 and direct swaps", async () => {
    const first = coordinatorHost("one", { title: "First" });
    const second = coordinatorHost("one", { title: "Second" });
    const third = coordinatorHost("one", { title: "Third" });
    first.getIcon.mockResolvedValue({ mimeType: "image/png", data: "b2xk" });
    second.getIcon.mockResolvedValue({ mimeType: "image/png", data: "bmV3" });
    third.getIcon.mockResolvedValue({ mimeType: "image/png", data: "dGhpcmQ=" });
    const roster = (id: string, generation: string): RosterSnapshot => ({
      parentAgentId: "same", availability: "resident", cursor: { generation, revision: 1 },
      subagents: [{ id, parentAgentId: "same", provider: "codex", title: id, description: null, status: "running" }],
    });
    second.providerSnapshot.mockResolvedValue(roster("second-child", "second"));
    third.providerSnapshot.mockResolvedValue(roster("third-child", "third"));
    let current: OverviewApi | null = first.api;
    const acquire = vi.fn(() => {
      if (!current) throw new Error("Borrowed host unavailable");
      return current;
    });
    const hosts = createOverviewHosts({ acquire, observeActivity: true, onChange: vi.fn(), onError: vi.fn() });
    disposals.push(() => hosts.dispose());
    const online = { id: "one", label: "One", status: "online" as const };
    hosts.setHosts([online]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.nodes.find(node => node.kind === "agent")).toMatchObject({ label: "First" });
    expect(hosts.model.projects[0]?.iconUrl).toBe("data:image/png;base64,b2xk");
    expect(first.events.observerCount()).toBe(1);
    expect(first.directory.observerCount()).toBe(1);
    expect(first.timelineHandlers.size).toBe(1);
    expect(first.providerSnapshot).toHaveBeenCalled();
    expect(first.getIcon).toHaveBeenCalled();

    // C1 -> null: every live observation is released, but the last coherent
    // graph stays visible and stale rather than becoming an empty host.
    current = null;
    hosts.setHosts([{ ...online, status: "offline" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(first.events.observerCount()).toBe(0);
    expect(first.directory.observerCount()).toBe(0);
    expect(first.timelineHandlers.size).toBe(0);
    expect(hosts.model.nodes.find(node => node.kind === "agent")).toMatchObject({ label: "First", freshness: "stale" });

    // null -> C2: one new observation and the fork reads now use C2.
    current = second.api;
    hosts.setHosts([online]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.nodes.find(node => node.kind === "agent")?.label).toBe("Second");
    expect(hosts.model.projects[0]?.iconUrl).toBe("data:image/png;base64,bmV3");
    expect(hosts.model.nodes.some(node => node.id === "one:native:same:second-child")).toBe(true);
    expect(second.events.observerCount()).toBe(1);
    expect(second.directory.observerCount()).toBe(1);
    expect(second.workspace.observerCount()).toBe(1);
    expect(second.timelineHandlers.size).toBe(1);
    expect(second.providerSnapshot).toHaveBeenCalled();
    expect(second.getIcon).toHaveBeenCalled();
    expect(first.events.observerCount()).toBe(0);
    expect(first.directory.observerCount()).toBe(0);
    expect(first.timelineHandlers.size).toBe(0);

    // Direct C1 -> C2 (second -> third): no duplicate listeners on the old or
    // new client, and stale timers from the replaced store cannot publish.
    const firstRosterCalls = first.providerSnapshot.mock.calls.length;
    const firstIconCalls = first.getIcon.mock.calls.length;
    current = third.api;
    hosts.setHosts([online]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.nodes.find(node => node.kind === "agent")?.label).toBe("Third");
    expect(hosts.model.projects[0]?.iconUrl).toBe("data:image/png;base64,dGhpcmQ=");
    expect(hosts.model.nodes.some(node => node.id === "one:native:same:third-child")).toBe(true);
    expect(third.events.observerCount()).toBe(1);
    expect(third.directory.observerCount()).toBe(1);
    expect(third.workspace.observerCount()).toBe(1);
    expect(third.timelineHandlers.size).toBe(1);
    expect(second.events.observerCount()).toBe(0);
    expect(second.directory.observerCount()).toBe(0);
    expect(second.workspace.observerCount()).toBe(0);
    expect(second.timelineHandlers.size).toBe(0);
    expect(first.providerSnapshot.mock.calls.length).toBe(firstRosterCalls);
    expect(first.getIcon.mock.calls.length).toBe(firstIconCalls);

    // Real host removal is not a transient swap: it disposes the store, releases
    // every observation, and a retained callback cannot publish afterwards.
    const staleHandler = third.timelineHandlers.get("same");
    hosts.setHosts([]);
    await flush();
    expect(hosts.model.hosts).toEqual([]);
    expect(hosts.model.nodes).toEqual([]);
    expect(third.events.observerCount()).toBe(0);
    expect(third.directory.observerCount()).toBe(0);
    expect(third.workspace.observerCount()).toBe(0);
    staleHandler?.({ timestamp: "late", event: { type: "turn_started", turnId: "late" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events).toEqual([]);
  });

  it("marks an obsolete borrowed store stale on reacquire failure and reconnects safely", async () => {
    const fixture = coordinatorHost("one");
    let fail = false;
    const failed = vi.fn();
    const hosts = createOverviewHosts({
      acquire: () => { if (fail) throw new Error("Borrowed host unavailable"); return fixture.api; },
      observeActivity: false, onChange: vi.fn(), onError: failed,
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(isHostLive(hosts.model, "one")).toBe(true);

    fail = true;
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(failed).toHaveBeenCalledWith("one", "Borrowed host unavailable");
    expect(hosts.model.hosts[0]).toMatchObject({ id: "one", connection: "disconnected", error: "Borrowed host unavailable" });
    expect(isHostLive(hosts.model, "one")).toBe(false);
    expect(isHostAuthoritative(hosts.model, "one")).toBe(false);
    expect(hosts.model.nodes.map(node => node.id)).toEqual(["one:agent:same"]);

    fail = false;
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts[0]).toMatchObject({ id: "one", connection: "connected" });
    expect(isHostAuthoritative(hosts.model, "one")).toBe(true);
  });

  it("disconnects one host without disturbing the other and does not replay its history", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    const summaries = [
      { id: "one", label: "One", status: "online" as const },
      { id: "two", label: "Two", status: "online" as const },
    ];
    hosts.setHosts(summaries);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    one.timelineHandlers.get("same")?.({ timestamp: "old", event: { type: "turn_started", turnId: "old" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events.some(event => event.hostId === "one")).toBe(true);

    hosts.setHosts([{ ...summaries[0]!, status: "offline" }, summaries[1]!]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts.map(host => [host.id, host.connection])).toEqual([["one", "disconnected"], ["two", "connected"]]);
    expect(isHostAuthoritative(hosts.model, "two")).toBe(true);
    expect(hosts.model.nodes.filter(node => node.hostId === "two")).toHaveLength(1);
    expect(hosts.model.events.filter(event => event.hostId === "one")).toEqual([]);
    two.timelineHandlers.get("same")?.({ timestamp: "still-live", event: { type: "turn_started", turnId: "still-live" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events.some(event => event.hostId === "two")).toBe(true);

    hosts.setHosts(summaries);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts.find(host => host.id === "one")?.connection).toBe("connected");
    expect(hosts.model.events.filter(event => event.hostId === "one")).toEqual([]);
    one.timelineHandlers.get("same")?.({ timestamp: "fresh", event: { type: "turn_started", turnId: "fresh" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events.filter(event => event.hostId === "one")).toHaveLength(1);
  });

  function emitCommunication(host: ReturnType<typeof coordinatorHost>, seq: number, callId: string, input: {
    kind?: "message" | "finished" | "errored" | "permission-required" | "closed";
    senderId?: string; serverId?: string; text?: string; epoch?: string; replayed?: boolean; agentId?: string;
  } = {}) {
    host.timelineHandlers.get(input.agentId ?? "same")?.({ epoch: input.epoch ?? "epoch", seq, replayed: input.replayed,
      event: { type: "timeline", item: {
        type: "tool_call", callId, name: "agent_message", status: "completed",
        agentMessage: { event: input.kind ?? "message", sender: {
          id: input.senderId ?? "sender", ...(input.serverId ? { serverId: input.serverId } : {}),
        }, text: input.text ?? "PRIVATE BODY" },
      } } });
  }

  it("keeps cross-host communication identities distinct and never turns provenance into nodes or edges", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    const before = hosts.model;
    emitCommunication(one, 1, "same-call", { serverId: "two" });
    emitCommunication(two, 1, "same-call");
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.recentCommunications?.map(communication => communication.id)).toEqual([
      "one:communication:same:same-call", "two:communication:same:same-call",
    ]);
    expect(hosts.model.events.filter(event => event.kind === "message")).toHaveLength(2);
    expect(hosts.model.nodes.some(node => node.id.endsWith(":agent:sender"))).toBe(false);
    expect(hosts.model.edges.some(edge => edge.id.includes("communication"))).toBe(false);
    expect(hosts.model.projects).toBe(before.projects);
    expect(hosts.model.workspaces).toBe(before.workspaces);
    expect(hosts.model.nodes).toBe(before.nodes);
    expect(hosts.model.edges).toBe(before.edges);
  });

  it("suppresses a duplicate communication event before scoring across a store replacement", async () => {
    const first = coordinatorHost("one"), replacement = coordinatorHost("one");
    let current = first.api;
    const hosts = createOverviewHosts({
      acquire: () => current, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    emitCommunication(first, 1, "replacement-call");
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.recentCommunications).toHaveLength(1);
    expect(hosts.model.events.filter(event => event.communication)).toHaveLength(1);

    current = replacement.api;
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    emitCommunication(replacement, 1, "replacement-call", { epoch: "new" });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.recentCommunications).toHaveLength(1);
    expect(hosts.model.events.filter(event => event.communication)).toEqual([]);
    expect(hosts.model.events.some(event => event.kind === "tool")).toBe(false);
  });

  it("refreshes quiet recent-contact ages without replay or graph changes and stops when hidden or disposed", async () => {
    const one = coordinatorHost("one");
    let displayedAge: string | undefined;
    const changed = vi.fn(model => {
      const contact = model.recentCommunications?.[0];
      displayedAge = contact ? lastContactLabel(contact.observedAt) : undefined;
    });
    const hosts = createOverviewHosts({
      acquire: () => one.api, observeActivity: true, onChange: changed,
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    emitCommunication(one, 1, "quiet-contact");
    await vi.advanceTimersByTimeAsync(50);
    expect(displayedAge).toBe("just now");
    const before = hosts.model;
    const tracker = new ActivityTracker();
    expect(tracker.ingest(before.events, Date.now())).toHaveLength(1);

    // Once the short event ring expires, no source activity drives the UI.
    await vi.advanceTimersByTimeAsync(70_000);
    expect(displayedAge).toBe("1 min ago");
    expect(hosts.model.events).toEqual([]);
    expect(tracker.ingest(hosts.model.events, Date.now())).toEqual([]);
    expect(hosts.model.projects).toBe(before.projects);
    expect(hosts.model.workspaces).toBe(before.workspaces);
    expect(hosts.model.nodes).toBe(before.nodes);
    expect(hosts.model.edges).toBe(before.edges);
    const emissions = changed.mock.calls.length;
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(displayedAge).toBe("2 min ago");
    expect(changed).toHaveBeenCalledTimes(emissions + 1);

    hosts.setVisible(false);
    const hiddenEmissions = changed.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(changed).toHaveBeenCalledTimes(hiddenEmissions);
    expect(vi.getTimerCount()).toBe(0);
    hosts.setVisible(true);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(displayedAge).toBe("3 min ago");
    expect(vi.getTimerCount()).toBe(1);
    hosts.dispose();
    const disposedEmissions = changed.mock.calls.length;
    await vi.advanceTimersByTimeAsync(COMMUNICATION_TTL_MS);
    expect(changed).toHaveBeenCalledTimes(disposedEmissions);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retains metadata through transient expiry and disconnect, then re-ages it while hidden", async () => {
    const one = coordinatorHost("one");
    const changed = vi.fn();
    const hosts = createOverviewHosts({
      acquire: () => one.api, observeActivity: true, onChange: changed,
    });
    disposals.push(() => hosts.dispose());
    const online = { id: "one", label: "One", status: "online" as const };
    hosts.setHosts([online]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    emitCommunication(one, 1, "retained");
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.recentCommunications).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(9000);
    expect(hosts.model.events).toEqual([]);
    expect(hosts.model.recentCommunications).toHaveLength(1);

    hosts.setHosts([{ ...online, status: "offline" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.hosts[0]?.connection).toBe("disconnected");
    expect(hosts.model.recentCommunications).toHaveLength(1);

    hosts.setVisible(false);
    const emissions = changed.mock.calls.length;
    await vi.advanceTimersByTimeAsync(COMMUNICATION_TTL_MS + 1000);
    expect(changed).toHaveBeenCalledTimes(emissions);
    expect(hosts.model.recentCommunications).toHaveLength(1);

    hosts.setVisible(true);
    await flush();
    expect(hosts.model.recentCommunications).toEqual([]);
  });

  it("keeps ordinary activity and one full-weight event when retained history saturates", async () => {
    const one = coordinatorHost("one");
    const hosts = createOverviewHosts({
      acquire: () => one.api, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);

    for (let seq = 1; seq <= 1100; seq++) {
      emitCommunication(one, seq, `call-${seq}`);
      if (seq % 60 === 0) await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(50);
    const retained = hosts.model.recentCommunications ?? [];
    expect(retained).toHaveLength(512);
    expect(new Set(retained.map(communication => communication.id)).size).toBe(512);
    expect(retained.some(communication => communication.id.includes("call-1100"))).toBe(false);

    const limited = hosts.model.events.filter(event => event.kind === "message" && !event.communication);
    expect(limited.length).toBeGreaterThan(0);
    const tracker = new ActivityTracker();
    expect(tracker.ingest(hosts.model.events, Date.now())).toEqual(hosts.model.events);
    expect(tracker.score("one:agent:same", Date.now())).toBeGreaterThan(0);

    one.timelineHandlers.get("same")?.({ timestamp: "ordinary", event: { type: "turn_started", turnId: "ordinary" } });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.events.some(event => event.kind === "activity" && !event.communication)).toBe(true);
  });

  it("drops metadata touching a removed host but keeps metadata for an offline recipient host", async () => {
    const one = coordinatorHost("one"), two = coordinatorHost("two");
    const hosts = createOverviewHosts({
      acquire: hostId => hostId === "one" ? one.api : two.api, observeActivity: true, onChange: vi.fn(),
    });
    disposals.push(() => hosts.dispose());
    hosts.setHosts([
      { id: "one", label: "One", status: "online" },
      { id: "two", label: "Two", status: "online" },
    ]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    emitCommunication(one, 1, "from-two", { serverId: "two" });
    await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.recentCommunications).toHaveLength(1);

    hosts.setHosts([{ id: "one", label: "One", status: "online" }]);
    await flush(); await vi.advanceTimersByTimeAsync(50);
    expect(hosts.model.recentCommunications).toEqual([]);
  });
});

describe("shared passive read gate", () => {
  it("leaves global read capacity available when one host's reads stall", async () => {
    const gate = new ReadGate(6), slow = new ReadQueue(4, gate), healthy = new ReadQueue(4, gate);
    const pending = deferred<void>();
    let slowStarted = 0;
    const slowReads = Array.from({ length: 12 }, () => slow.run(async () => { slowStarted++; await pending.promise; }));
    const completed = healthy.run(async () => "healthy host");
    await flush();
    expect(slowStarted).toBe(4);
    await expect(completed).resolves.toBe("healthy host");
    pending.resolve();
    await Promise.all(slowReads);
    slow.dispose(); healthy.dispose(); gate.close();
  });
  it("bounds reads across queues and cancels only the disposing owner's pending work", async () => {
    const gate = new ReadGate(1);
    const firstQueue = new ReadQueue(4, gate), secondQueue = new ReadQueue(4, gate);
    const first = deferred<void>(), second = deferred<void>(), third = deferred<void>();
    const started: string[] = [];
    const one = firstQueue.run(async () => { started.push("one"); await first.promise; });
    const cancelled = firstQueue.run(async () => { started.push("cancelled"); await second.promise; });
    const other = secondQueue.run(async () => { started.push("other"); await third.promise; });
    await flush();
    expect(started).toEqual(["one"]);
    firstQueue.dispose();
    await expect(cancelled).rejects.toThrow("Observation closed");
    first.resolve(); await flush();
    expect(started).toEqual(["one", "other"]);
    third.resolve(); await expect(other).resolves.toBeUndefined();
    await expect(one).resolves.toBeUndefined();
  });
});
