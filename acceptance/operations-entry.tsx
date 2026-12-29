import { createRoot } from "react-dom/client";
import { OverviewScreen } from "../client/screen";
import { DEFAULT_APPEARANCE } from "../shared/settings";
import type { OverviewModel, OverviewNode } from "../shared/model";
import {
  disconnectedLastKnownVariant,
  representativeOperationsAnchors,
  representativeOperationsFixture,
  stressOperationsFixture,
} from "./operations-fixture";

/**
 * Browser-only acceptance controls. Fixtures exist before OverviewScreen mounts.
 * The SDK and passive observer are stubs; production screen/navigation/UI are real.
 */
const initialModel = representativeOperationsFixture();
const initialAnchors = representativeOperationsAnchors();
const hostListeners = new Set<() => void>();
let model = initialModel;
let hostSnapshot = hostSummaries(model);
let observerSequence = 0;
const observers = new Set<ReturnType<typeof makeObserver>>();
const observerCalls: Record<string, unknown>[] = [];
const openedAgents: Record<string, unknown>[] = [];
const settingsCalls: Record<string, unknown>[] = [];
const readableStartedAt = performance.now();

function hostSummaries(value: OverviewModel) {
  return value.hosts.map(host => ({
    serverId: host.id,
    label: host.label,
    status: host.error ? "error" as const : host.connection === "connected" ? "online" as const
      : host.connection === "connecting" ? "connecting" as const : "offline" as const,
  }));
}

function filteredModel(value: OverviewModel, hostId: string | null): OverviewModel {
  if (!hostId) return value;
  const projects = value.projects.filter(project => project.hostId === hostId);
  const workspaces = value.workspaces.filter(workspace => workspace.hostId === hostId);
  const nodes = value.nodes.filter(node => node.hostId === hostId);
  const ids = new Set([...projects, ...workspaces, ...nodes].map(item => item.id));
  return {
    ...value,
    hosts: value.hosts.filter(host => host.id === hostId),
    projects, workspaces, nodes,
    events: value.events.filter(event => event.hostId === hostId),
    edges: value.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)),
    recentCommunications: value.recentCommunications?.filter(item => item.senderHostId === hostId || item.recipientHostId === hostId),
  };
}

function makeObserver(options: {
  onChange(model: OverviewModel, hostFilter: string | null): void;
}) {
  const instance = ++observerSequence;
  let filter: string | null = null;
  let disposed = false;
  const publish = () => {
    if (!disposed) options.onChange(filteredModel(model, filter), filter);
  };
  const api = {
    instance,
    publish,
    setFilter(next: string | null) {
      observerCalls.push({ instance, method: "setFilter", value: next });
      filter = next;
      publish();
    },
    setHosts(hosts: readonly { serverId: string }[]) {
      observerCalls.push({ instance, method: "setHosts", count: hosts.length });
      publish();
    },
    setVisible(visible: boolean) {
      observerCalls.push({ instance, method: "setVisible", value: visible });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      observerCalls.push({ instance, method: "dispose" });
      observers.delete(api);
    },
  };
  observers.add(api);
  return api;
}

function updateModel(next: OverviewModel) {
  model = next;
  hostSnapshot = hostSummaries(model);
  for (const listener of hostListeners) listener();
  for (const observer of observers) observer.publish();
}

const settingsSnapshot = {
  status: "ready" as const,
  values: DEFAULT_APPEARANCE,
  revision: "operations-fixture-revision",
  saving: false,
  saveError: null,
  async save(values: unknown, revision: unknown) {
    settingsCalls.push({ method: "save", values, revision });
    return true;
  },
  async reset() {
    settingsCalls.push({ method: "reset" });
    return true;
  },
  async reload() {
    settingsCalls.push({ method: "reload" });
    return true;
  },
};

const controls = {
  makeObserver,
  subscribeHosts(listener: () => void) {
    hostListeners.add(listener);
    return () => hostListeners.delete(listener);
  },
  hosts: () => hostSnapshot,
  settings: () => settingsSnapshot,
  updateModel,
  updateNode(id: string, patch: Partial<OverviewNode>) {
    updateModel({
      ...model,
      revision: model.revision + 1,
      nodes: model.nodes.map(node => node.id === id ? { ...node, ...patch } : node),
    });
  },
  disconnectHost(hostId: string) {
    updateModel(disconnectedLastKnownVariant(model, hostId));
  },
  stress() {
    updateModel(stressOperationsFixture());
  },
  snapshot() {
    return {
      model, anchors: initialAnchors, openedAgents,
      observerCalls, observerInstances: observerSequence, activeObservers: observers.size,
      settingsCalls, readableStartedAt,
    };
  },
};

Object.assign(globalThis, { __overviewOperations: controls });

const theme = {
  colors: {
    surface0: "#f7f8fb", surface1: "#ffffff", surface2: "#edf1f7",
    border: "#cbd4e2", foreground: "#18223b", foregroundMuted: "#68758b",
    accent: "#566bd8", accentForeground: "#ffffff", statusSuccess: "#16825f",
    statusWarning: "#a66a16", statusDanger: "#b93d55",
  },
};

function App() {
  return <OverviewScreen
    host={{ id: "operations-fixture-installation", label: "Operations fixture" }}
    theme={theme}
    layout={{ compact: false, platform: "web" }}
    params={{}}
    navigation={{
      openAgent(input) { openedAgents.push(input); },
      openWorkspace(input) { openedAgents.push({ kind: "workspace", ...input }); },
    }}
  />;
}

createRoot(document.getElementById("app")!).render(<App />);
