import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const threeMocks = vi.hoisted(() => {
  const rendererSizes: Array<[number, number, boolean | undefined]> = [];
  class Vector3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s: number) { this.x = this.y = this.z = s; return this; }
  }
  class Object3D {
    position = new Vector3();
    scale = new Vector3(1, 1, 1);
    children: Object3D[] = [];
    parent: Object3D | null = null;
    userData: Record<string, unknown> = {};
    visible = true;
    name = "";
    type = "Object3D";
    id = 1;
    add(...items: Object3D[]) {
      for (const item of items) { item.parent = this; this.children.push(item); }
    }
    remove(...items: Object3D[]) {
      for (const item of items) {
        const index = this.children.indexOf(item);
        if (index >= 0) this.children.splice(index, 1);
        if (item.parent === this) item.parent = null;
      }
    }
    removeFromParent() { this.parent?.remove(this); }
  }
  class Scene extends Object3D {}
  class Group extends Object3D { override type = "Group"; }
  class OrthographicCamera extends Object3D {
    left = 0; right = 1; top = 0; bottom = 1;
    constructor(left = 0, right = 1, top = 0, bottom = 1, public near = 0.1, public far = 3000) {
      super();
      this.left = left; this.right = right; this.top = top; this.bottom = bottom;
    }
    updateProjectionMatrix() {}
  }
  class PlaneGeometry { dispose() {} }
  class CanvasTexture { constructor(public image?: unknown) {} dispose() {} }
  class Color { set(_value?: unknown) {} }
  class MeshBasicMaterial {
    color = new Color();
    opacity = 1;
    transparent = true;
    constructor(init?: Record<string, unknown>) {
      if (init) {
        const { color, ...rest } = init;
        if (color !== undefined) this.color.set(color);
        Object.assign(this, rest);
      }
    }
    dispose() {}
  }
  class Mesh extends Object3D {
    constructor(public geometry: unknown, public material: unknown) { super(); }
  }
  class WebGLRenderer {
    domElement: unknown;
    info = { autoReset: true, reset: () => {}, render: { calls: 0 }, memory: {}, programs: [] };
    constructor() {
      this.domElement = (globalThis as { document?: { createElement(tag: string): unknown } }).document?.createElement("canvas");
    }
    setPixelRatio() {}
    setClearColor() {}
    setSize(w: number, h: number, updateStyle?: boolean) { rendererSizes.push([w, h, updateStyle]); }
    clear() {}
    clearDepth() {}
    render() {}
    dispose() {}
  }
  return {
    rendererSizes,
    Object3D, Scene, Group, OrthographicCamera, PlaneGeometry, CanvasTexture, MeshBasicMaterial, Mesh, WebGLRenderer, Color,
    DoubleSide: 2,
  };
});

vi.mock("three", () => threeMocks);
vi.mock("../client/scene/lines", () => ({
  createGraphLine: () => {
    const line = new threeMocks.Object3D() as unknown as Record<string, unknown>;
    line.geometry = { dispose() {}, getAttribute: () => ({ setXYZ() {}, setX() {}, needsUpdate: false }) };
    line.material = { color: { set() {} }, linewidth: 1, opacity: 1, dispose() {} };
    line.frustumCulled = false;
    return line;
  },
  FibreLight: class {
    object = new threeMocks.Object3D();
    setColour() {}
    update() {}
    dispose() {}
  },
}));
vi.mock("../client/scene/ambient", () => ({
  ProceduralAmbientGrid: class {
    setAppearance() {}
    updateTheme() {}
    resize() {}
    clearProjects() {}
    clearTransient() {}
    admitActivity() {}
    updateProjects() {}
    advanceTime() {}
    isAnimating() { return false; }
    renderWithBackgroundFallback(renderScene: () => void) { renderScene(); }
    dispose() {}
  },
}));
vi.mock("../client/scene/communications", () => ({
  Communications: class {
    clearHosts() {}
    clear() {}
    update() { return false; }
    advance() { return false; }
    isAnimating() { return false; }
    updateTheme() {}
    dispose() {}
  },
}));

import { addEdges, fixtureHost } from "../acceptance/fixture";
import { StableLayout } from "../client/layout";
import { projectView } from "../client/project-filter";
import { initialPresentation } from "../client/presentation";
import { GraphOverlay } from "../client/scene/overlay";
import { createOverviewRenderer } from "../client/scene/renderer";
import { focusElement, mountNavigation, restoreListAnchor } from "../client/scene/navigation";
import type { OverviewModel, OverviewNode } from "../shared/model";
import type { OverviewTheme } from "../shared/renderer";
import { DEFAULT_APPEARANCE } from "../shared/settings";

const theme: OverviewTheme = {
  background: "#ffffff", surface: "#ffffff", foreground: "#111111", muted: "#777777",
  border: "#cccccc", accent: "#2f7d32", working: "#2f7d32", waiting: "#b26a00", error: "#b3261e",
};

class DomElement {
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: DomElement[] = [];
  readonly listeners = new Map<string, Set<(...args: any[]) => void>>();
  textContent = "";
  type = "";
  disabled = false;
  tabIndex?: number;
  clientWidth = 480;
  clientHeight = 360;
  offsetHeight = 38;
  scrollTop = 0;
  rect?: { x: number; y: number; width: number; height: number };
  alt = "";
  draggable = false;
  src = "";
  parent?: DomElement;
  focusCalls = 0;

  constructor(readonly tag: string, readonly ownerDocument: DomDocument) {}
  get id() { return this.attributes.get("id") ?? ""; }
  set id(value: string) { this.attributes.set("id", String(value)); }
  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  addEventListener(type: string, callback: (...args: any[]) => void) {
    const group = this.listeners.get(type) ?? new Set();
    group.add(callback); this.listeners.set(type, group);
  }
  removeEventListener(type: string, callback: (...args: any[]) => void) { this.listeners.get(type)?.delete(callback); }
  appendChild(child: DomElement) { child.parent = this; this.children.push(child); return child; }
  append(...nodes: DomElement[]) { for (const node of nodes) this.appendChild(node); }
  replaceChildren(...nodes: DomElement[]) {
    for (const child of this.children) child.parent = undefined;
    this.children.length = 0;
    this.append(...nodes);
  }
  get childElementCount() { return this.children.length; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children[this.children.length - 1] ?? null; }
  remove() {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = undefined;
  }
  contains(other: unknown): boolean {
    let cursor = other as DomElement | undefined;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parent;
    }
    return false;
  }
  matches(selector = "") {
    return selector.split(",").some(raw => {
      const part = raw.trim();
      if (!part) return false;
      const bracket = /^\[([^\]]+)\]$/.exec(part);
      if (!bracket) return this.tag === part;
      const expression = bracket[1]!;
      const parsed = /^([^=^$*~]+)(?:([~^$*]?=)("[^"]*"|'[^']*'|[^\]]*))?$/.exec(expression.trim());
      if (!parsed) return false;
      const name = parsed[1]!.trim();
      const value = this.attributes.get(name) ?? (name === "id" ? this.id : undefined);
      if (!parsed[2]) return value !== undefined;
      let expected = (parsed[3] ?? "").trim();
      if ((expected.startsWith('"') && expected.endsWith('"')) || (expected.startsWith("'") && expected.endsWith("'"))) {
        expected = expected.slice(1, -1);
      }
      const actual = value ?? "";
      if (parsed[2] === "=") return actual === expected;
      if (parsed[2] === "^=") return actual.startsWith(expected);
      if (parsed[2] === "$=") return actual.endsWith(expected);
      if (parsed[2] === "*=") return actual.includes(expected);
      if (parsed[2] === "~=") return actual.split(/\s+/).includes(expected);
      return false;
    });
  }
  closest(selector = "") {
    let cursor: DomElement | undefined = this;
    while (cursor) {
      if (cursor.matches(selector)) return cursor;
      cursor = cursor.parent;
    }
    return null;
  }
  querySelectorAll(selector: string): DomElement[] {
    const found: DomElement[] = [];
    const visit = (parent: DomElement) => {
      for (const child of parent.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector: string): DomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  getBoundingClientRect() {
    const rect = this.rect ?? { x: 0, y: 0, width: this.clientWidth, height: this.clientHeight };
    return { ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height };
  }
  getContext() {
    return {
      font: "",
      measureText: (value: string) => ({ width: value.length * 7 }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fillStyle: "",
      fillRect() {},
    };
  }
  focus() {
    const changed = this.ownerDocument.activeElement !== this;
    this.focusCalls++;
    this.ownerDocument.activeElement = this;
    if (changed) for (const listener of this.listeners.get("focus") ?? []) listener({ target: this });
  }
  blur() {
    if (this.ownerDocument.activeElement !== this) return;
    this.ownerDocument.activeElement = null;
    for (const listener of this.listeners.get("blur") ?? []) listener({ target: this });
  }
  emit(type: string, event: Record<string, unknown> = {}) {
    const dispatched = {
      target: this, defaultPrevented: false,
      preventDefault() { dispatched.defaultPrevented = true; },
      stopPropagation() {},
      ...event,
    };
    let cursor: DomElement | undefined = this;
    while (cursor) {
      for (const listener of cursor.listeners.get(type) ?? []) listener(dispatched);
      cursor = cursor.parent;
    }
    return dispatched;
  }
}

class DomDocument {
  activeElement: DomElement | null = null;
  fullscreenElement: unknown = null;
  visibilityState = "visible";
  documentElement?: DomElement;
  readonly listeners = new Map<string, Set<(...args: any[]) => void>>();
  createElement = (tag: string) => new DomElement(tag, this);
  getElementById(id: string): DomElement | null {
    const search = (root: DomElement | undefined): DomElement | null => {
      if (!root) return null;
      if (root.id === id) return root;
      for (const child of root.children) {
        const found = search(child);
        if (found) return found;
      }
      return null;
    };
    return search(this.documentElement);
  }
  addEventListener(type: string, cb: (...args: any[]) => void) {
    const group = this.listeners.get(type) ?? new Set();
    group.add(cb); this.listeners.set(type, group);
  }
  removeEventListener(type: string, cb: (...args: any[]) => void) { this.listeners.get(type)?.delete(cb); }
}

function twoWorkspaceModel(w0AgentCount = 4): OverviewModel {
  const hostId = fixtureHost.id;
  const w0Nodes: OverviewNode[] = Array.from({ length: w0AgentCount }, (_, i) => ({
    hostId, id: `${hostId}:agent:w0-${i}`, kind: "agent", workspaceId: `${hostId}:workspace:w0`,
    managedAgentId: `w0-${i}`, parentId: i > 0 ? `${hostId}:agent:w0-0` : undefined,
    label: `Workspace zero task ${i + 1}`, state: i % 5 === 0 ? "waiting" : "working",
    attention: i % 5 === 0, attentionReason: i % 5 === 0 ? "permission" : null,
    rosterAvailability: "resident",
  }));
  const w1Node: OverviewNode = {
    hostId, id: `${hostId}:agent:w1-0`, kind: "agent", workspaceId: `${hostId}:workspace:w1`,
    managedAgentId: "w1-0", label: "Sibling workspace task", state: "working", attention: false,
    rosterAvailability: "resident",
  };
  return addEdges({
    hosts: [fixtureHost], revision: 1, events: [], edges: [],
    projects: [{ hostId, id: `${hostId}:project:p0`, projectId: "p0", name: "Core", workspaceIds: [] }],
    workspaces: [
      { hostId, id: `${hostId}:workspace:w0`, projectId: "p0", projectDisplayId: `${hostId}:project:p0`, name: "Primary branch", projectName: "Core", agentIds: [] },
      { hostId, id: `${hostId}:workspace:w1`, projectId: "p0", projectDisplayId: `${hostId}:project:p0`, name: "Sibling branch", projectName: "Core", agentIds: [] },
    ],
    nodes: [...w0Nodes, w1Node],
  });
}

function installDomEnv() {
  const doc = new DomDocument();
  const winListeners = new Map<string, Set<(...args: any[]) => void>>();
  let rafId = 0;
  const rafQueue = new Map<number, (time: number) => void>();
  const resizeCallbacks = new Set<() => void>();
  const win = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type: string, cb: (...args: any[]) => void) {
      const group = winListeners.get(type) ?? new Set();
      group.add(cb); winListeners.set(type, group);
    },
    removeEventListener(type: string, cb: (...args: any[]) => void) { winListeners.get(type)?.delete(cb); },
  };
  const globals = globalThis as Record<string, unknown>;
  const saved = {
    document: globals.document, window: globals.window, getComputedStyle: globals.getComputedStyle,
    ResizeObserver: globals.ResizeObserver, requestAnimationFrame: globals.requestAnimationFrame,
    cancelAnimationFrame: globals.cancelAnimationFrame,
  };
  globals.document = doc;
  globals.window = win;
  globals.getComputedStyle = () => ({ position: "relative" });
  globals.ResizeObserver = class {
    constructor(private readonly changed: () => void) {}
    observe() { resizeCallbacks.add(this.changed); }
    disconnect() { resizeCallbacks.delete(this.changed); }
  };
  globals.requestAnimationFrame = (cb: (time: number) => void) => { const id = ++rafId; rafQueue.set(id, cb); return id; };
  globals.cancelAnimationFrame = (id: number) => { rafQueue.delete(id); };
  const flushFrame = (time = 16) => {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb(time);
  };
  const restore = () => { Object.assign(globals, saved); };
  return { doc, winListeners, flushFrame, restore, resize: () => { for (const changed of resizeCallbacks) changed(); } };
}

describe("main graph readability, stable camera and keyboard dismiss", () => {
  let env: ReturnType<typeof installDomEnv>;
  beforeEach(() => {
    threeMocks.rendererSizes.length = 0;
    env = installDomEnv();
  });
  afterEach(() => { env.restore(); });

  it.each([false, true])("frames staged loading without overriding user navigation (%s)", userNavigated => {
    const catalog = twoWorkspaceModel(72);
    const empty = { ...catalog, projects: [], workspaces: [], nodes: [], edges: [], events: [] };
    const parent = new DomElement("div", env.doc);
    const mounted = createOverviewRenderer(parent, { input: { catalog: empty, view: projectView(empty, null), refit: false },
      theme, motion: false, onSelect() {}, onFocus() {}, onOpenAgent() {} });
    env.flushFrame(16);
    let manuallyChosen: { x: number; y: number; zoom: number } | undefined;
    for (const stage of [ { ...catalog, workspaces: [], nodes: [], edges: [] }, { ...catalog, nodes: [], edges: [] }, catalog ]) {
      if (stage.nodes.length && userNavigated) { mounted.navigate!("zoom-out"); manuallyChosen = mounted.getCamera!(); }
      mounted.update({ catalog: stage, view: projectView(stage, null), refit: false }); env.flushFrame(32);
    }
    if (manuallyChosen) expect(mounted.getCamera!()).toEqual(manuallyChosen);
    else {
      const root = parent.children[1]!.children.find(button => button.dataset.overviewKind === 'project')!;
      expect(parseFloat(root.style.left)).toBeGreaterThanOrEqual(0);
      expect(parseFloat(root.style.left)).toBeLessThan(parent.clientWidth);
      expect(parseFloat(root.style.top)).toBeGreaterThanOrEqual(0);
      expect(parseFloat(root.style.top)).toBeLessThan(parent.clientHeight);
      expect(mounted.getCamera!().zoom).toBeGreaterThanOrEqual(1);
    }
    mounted.dispose();
  });

  it("keeps the ordinary graph geometry fixed during activity and restores its camera through focus", () => {
    const catalog = twoWorkspaceModel(72), parent = new DomElement("div", env.doc);
    const input = { catalog, view: projectView(catalog, null), refit: true };
    const mounted = createOverviewRenderer(parent, { input, theme, motion: false,
      onSelect() {}, onFocus() {}, onOpenAgent() {} });
    env.flushFrame(16);
    const buttons = () => parent.children[1]!.children.filter(child => child.dataset.overviewId);
    expect(buttons().filter(button => button.dataset.overviewKind === "agent")).toHaveLength(73);
    expect(mounted.getCamera!().zoom).toBe(1);
    const geometry = () => buttons().map(button => [button.dataset.overviewId, button.style.left, button.style.top, button.style.transform]);
    const before = geometry(), camera = mounted.getCamera!();
    const updated = { ...catalog, revision: 2, nodes: catalog.nodes.map(node => ({ ...node, state: "working" as const })),
      events: [{ id: "fixed-geometry", hostId: fixtureHost.id, nodeId: catalog.nodes[1]!.id, kind: "tool" as const, text: "Progress", timestamp: Date.now() }] };
    mounted.update({ catalog: updated, view: projectView(updated, null), refit: false });
    env.flushFrame(32);
    expect(geometry()).toEqual(before);
    expect(mounted.getCamera!()).toEqual(camera);
    mounted.navigate!("zoom-in"); env.flushFrame(48);
    const zoomed = mounted.getCamera!();
    expect(zoomed.zoom).toBe(1.25);
    mounted.setFocus({ kind: "project", id: catalog.projects[0]!.id }); env.flushFrame(64);
    const projectCamera = mounted.getCamera!();
    mounted.setFocus({ kind: "workspace", id: catalog.workspaces[0]!.id }); env.flushFrame(80);
    mounted.setFocus({ kind: "project", id: catalog.projects[0]!.id }); env.flushFrame(96);
    expect(mounted.getCamera!()).toEqual(projectCamera);
    mounted.setFocus(null); env.flushFrame(112);
    expect(mounted.getCamera!()).toEqual(zoomed);
    mounted.navigate!("fit-all"); env.flushFrame(128);
    expect(mounted.getCamera!().zoom).toBeLessThan(1);
    mounted.navigate!("reset"); env.flushFrame(144);
    expect(mounted.getCamera!().zoom).toBe(1);
    const beforeResize = mounted.getCamera!();
    parent.clientWidth = 390; parent.clientHeight = 320;
    env.resize(); env.flushFrame(152);
    expect(mounted.getCamera!()).toEqual({ ...beforeResize, x: beforeResize.x - 45, y: beforeResize.y - 20 });
    mounted.setFocus({ kind: "project", id: catalog.projects[0]!.id }); env.flushFrame(156);
    expect(mounted.getCamera!()).toEqual({ ...projectCamera, x: projectCamera.x - 45, y: projectCamera.y - 20 });
    const far = buttons().find(button => button.dataset.overviewId === catalog.nodes[71]!.id)!;
    far.focus(); env.flushFrame(160);
    expect(env.doc.activeElement).toBe(far);
    expect(parseFloat(far.style.top)).toBeGreaterThan(0);
    expect(parseFloat(far.style.top)).toBeLessThan(parent.clientHeight);
    mounted.dispose();
    expect(parent.children).toHaveLength(0);
    expect(env.winListeners.get("pointermove")?.size).toBe(0);
  });

  it("delegates Escape to onBack after clearing selection, and never traps focus on canvas in standalone mode", () => {
    const catalog = twoWorkspaceModel(4);
    const view = projectView(catalog, null);
    const w0Id = `${fixtureHost.id}:workspace:w0`;
    const agentId = `${fixtureHost.id}:agent:w0-0`;

    // 1. Screen-owned onBack path.
    const parent1 = new DomElement("div", env.doc);
    const onSelect1 = vi.fn();
    const onBack1 = vi.fn();
    const r1 = createOverviewRenderer(parent1, {
      input: { catalog, view, refit: false },
      theme,
      presentation: { ...initialPresentation(), scope: { kind: "workspace", id: w0Id }, selectedId: agentId },
      onSelect: onSelect1, onFocus() {}, onBack: onBack1, onOpenAgent() {},
    });
    env.flushFrame(16);
    const canvas1 = parent1.children[0]!;
    expect(canvas1.tabIndex).toBeUndefined();

    const agentBtn1 = parent1.children[1]!.children.find(child => child.dataset.overviewId === agentId)!;
    agentBtn1.focus();
    agentBtn1.emit("keydown", { key: "Escape" });
    expect(onSelect1).toHaveBeenCalledWith(null);
    expect(onBack1).not.toHaveBeenCalled();

    agentBtn1.emit("keydown", { key: "Escape" });
    expect(onBack1).toHaveBeenCalledOnce();
    expect(env.doc.activeElement).not.toBe(canvas1);
    r1.dispose();

    // 2. Standalone fixture fallback (no onBack): clears focus and moves focus to a valid overlay node.
    const parent2 = new DomElement("div", env.doc);
    const onFocus2 = vi.fn();
    const r2 = createOverviewRenderer(parent2, {
      input: { catalog, view, refit: false },
      theme,
      presentation: { ...initialPresentation(), scope: { kind: "workspace", id: w0Id } },
      onSelect() {}, onFocus: onFocus2, onOpenAgent() {},
    });
    env.flushFrame(16);
    const canvas2 = parent2.children[0]!;
    const agentBtn2 = parent2.children[1]!.children.find(child => child.dataset.overviewId === agentId)!;
    agentBtn2.focus();
    agentBtn2.emit("keydown", { key: "Escape" });

    expect(onFocus2).toHaveBeenCalledWith(null);
    expect(canvas2.focusCalls).toBe(0);
    expect(env.doc.activeElement).not.toBe(canvas2);
    expect(env.doc.activeElement?.dataset.overviewId).toBe(w0Id);
    r2.dispose();
  });

  it("refreshes a focused overlay node outline when the theme changes", () => {
    const catalog = twoWorkspaceModel(2);
    const scoped = new StableLayout().update(catalog, 480, 360, { kind: "workspace", id: `${fixtureHost.id}:workspace:w0` }, { readable: true });
    const parent = new DomElement("div", env.doc);
    const overlay = new GraphOverlay(parent as unknown as HTMLElement, theme, {
      activate() {}, hover() {}, hold() {}, collapse() {},
    });
    overlay.sync(scoped, catalog);
    const button = parent.children[0]!.children.find(child => child.dataset.overviewId === `${fixtureHost.id}:agent:w0-0`)!;
    button.focus();
    expect(button.style.outline).toBe(`2px solid ${theme.accent}`);
    const updated = { ...theme, accent: "#0f5f3f", selection: "#3355ff" };
    overlay.updateTheme(updated);
    expect(button.style.outline).toBe("2px solid #3355ff");
    button.blur();
    expect(button.style.outline).toBe("none");
    overlay.dispose();
  });

  it("scopes retained-screen focus and list-anchor restoration to the current root", () => {
    const doc = env.doc;
    const documentRoot = new DomElement("div", doc);
    doc.documentElement = documentRoot;
    const priorRoot = new DomElement("div", doc), currentRoot = new DomElement("div", doc);
    documentRoot.append(priorRoot, currentRoot);

    const priorFind = new DomElement("button", doc); priorFind.id = "overview-find";
    const currentFind = new DomElement("button", doc); currentFind.id = "overview-find";
    priorRoot.appendChild(priorFind); currentRoot.appendChild(currentFind);
    expect(focusElement(currentRoot, "overview-find")).toBe(true);
    expect(doc.activeElement).toBe(currentFind);
    expect(priorFind.focusCalls).toBe(0);

    const priorScroller = new DomElement("div", doc);
    priorScroller.setAttribute("data-testid", "overview-task-list"); priorScroller.clientHeight = 200;
    priorScroller.rect = { x: 0, y: 50, width: 300, height: 200 };
    const priorRow = new DomElement("div", doc); priorRow.id = "overview-agent-a";
    priorRow.rect = { x: 0, y: 120, width: 200, height: 60 };
    priorScroller.appendChild(priorRow); priorRoot.appendChild(priorScroller);

    const currentScroller = new DomElement("div", doc);
    currentScroller.setAttribute("data-testid", "overview-task-list"); currentScroller.clientHeight = 200;
    currentScroller.rect = { x: 0, y: 50, width: 300, height: 200 };
    const currentRow = new DomElement("div", doc); currentRow.id = "overview-agent-a";
    currentRow.rect = { x: 0, y: 120, width: 200, height: 60 };
    currentScroller.appendChild(currentRow); currentRoot.appendChild(currentScroller);

    restoreListAnchor(currentRoot, { entityId: "a", offsetPx: 20 });
    expect(currentScroller.scrollTop).toBe(50);
    expect(priorScroller.scrollTop).toBe(0);
  });

  it("leaves host Ctrl/Cmd+K shortcuts untouched in all targets while preserving Escape precedence", () => {
    const root = new DomElement("div", env.doc);
    const escape = vi.fn();
    const cleanup = mountNavigation(root as unknown as HTMLElement, { escape });

    const rootKey = root.emit("keydown", { key: "k", ctrlKey: true, metaKey: false });
    expect(rootKey.defaultPrevented).toBe(false);

    const input = new DomElement("input", env.doc);
    root.appendChild(input);
    const editableCtrlK = input.emit("keydown", { key: "k", ctrlKey: true, metaKey: false });
    expect(editableCtrlK.defaultPrevented).toBe(false);
    const editableMetaK = input.emit("keydown", { key: "K", metaKey: true });
    expect(editableMetaK.defaultPrevented).toBe(false);

    const editableEscape = input.emit("keydown", { key: "Escape" });
    expect(editableEscape.defaultPrevented).toBe(true);
    expect(escape).toHaveBeenCalledOnce();
    escape.mockClear();

    const dialog = new DomElement("div", env.doc);
    dialog.setAttribute("role", "dialog");
    const dialogButton = new DomElement("button", env.doc);
    dialog.appendChild(dialogButton); root.appendChild(dialog);
    const dialogK = dialogButton.emit("keydown", { key: "k", ctrlKey: true });
    expect(dialogK.defaultPrevented).toBe(false);

    const prevented = root.emit("keydown", { key: "Escape", defaultPrevented: true });
    expect(prevented.defaultPrevented).toBe(true);
    expect(escape).not.toHaveBeenCalled();

    env.doc.fullscreenElement = root;
    const fullscreenEscape = root.emit("keydown", { key: "Escape" });
    expect(fullscreenEscape.defaultPrevented).toBe(false);
    expect(escape).not.toHaveBeenCalled();
    env.doc.fullscreenElement = null;

    cleanup();
    root.emit("keydown", { key: "k", ctrlKey: true });
  });
});
