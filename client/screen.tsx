import { getPaseoClient, useHosts, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { OverviewHostSummary } from "../shared/model";
import { canonicalProjectFilter, type OverviewPresentation, type OverviewScope, type PresentationAction, type ViewMode } from "../shared/presentation";
import type { AgentTarget, GraphCamera, FloatingCardPositioner, OverviewAnchor, OverviewFullscreen, OverviewMountOptions, OverviewRenderInput, OverviewRenderer, OverviewTheme } from "../shared/renderer";
import { DEFAULT_APPEARANCE, overviewAppearance, type OverviewAppearance } from "../shared/settings";
import { emptyOverviewModel, isHostAuthoritative } from "../shared/hosts";
import { AgentDetails } from "./agent-details";
import { resolvedOverviewTheme } from "./appearance-policy";
import { selectionColour } from "./appearance";
import { readableTheme } from "./readable-theme";
import { OverviewHeader } from "./header";
import { createOverviewHosts } from "./hosts";
import { NativeOverview } from "./native";
import { OperationalView } from "./operational-view";
import { Inspector } from "./inspector";
import { parentScope, recallPresentation, reconcilePresentation, reducePresentation, rememberPresentation } from "./presentation";
import { createProjectView } from "./project-filter";
import { captureOverviewReturnPoint, focusOverviewElement, focusOverviewInspector, mountFloatingCard, mountGraphFullscreen, mountOverview, mountOverviewNavigation, restoreOverviewListAnchor } from "./web";

const viewControl = (mode: ViewMode) => mode === "spatial" ? "overview-view-graph" : "overview-view-cards";
const cameraKey = (scope: OverviewScope) => scope ? `${scope.kind}:${scope.id}` : "all";

function sameAppearance(left: OverviewAppearance, right: OverviewAppearance): boolean {
  return left.theme === right.theme && left.background === right.background && left.depth === right.depth
    && left.response === right.response && left.backgroundSpeed === right.backgroundSpeed;
}

export interface OverviewScreenProps extends PluginScreenProps {
  /** Supplied by index.client.tsx from the public client context; absent in older fixtures. */
  openAppearanceSettings?(): void;
}

export function OverviewScreen(props: OverviewScreenProps) {
  const hosts = useHosts();
  const appearanceSettings = useSettings(overviewAppearance);
  const [retainedAppearance, setRetainedAppearance] = useState(() => ({ hostId: props.host.id, value: DEFAULT_APPEARANCE }));
  const [appearanceSettingsHost, setAppearanceSettingsHost] = useState(props.host.id);
  const appearanceHost = useRef(props.host.id);
  const appearanceReload = useRef<string | null>(null);
  const appearanceSettingsRef = useRef(appearanceSettings);
  appearanceSettingsRef.current = appearanceSettings;
  const appearanceTrustedHost = useRef(props.host.id);
  appearanceTrustedHost.current = appearanceSettingsHost;
  const currentHost = useRef(props.host.id);
  currentHost.current = props.host.id;
  const appearanceLock = useRef(false);
  const [appearanceNotice, setAppearanceNotice] = useState("");
  const appearanceHostChanged = appearanceHost.current !== props.host.id;
  if (appearanceHostChanged) {
    appearanceHost.current = props.host.id;
    setRetainedAppearance({ hostId: props.host.id, value: DEFAULT_APPEARANCE });
    setAppearanceSettingsHost("");
    setAppearanceNotice("");
  }
  const appearance = retainedAppearance.hostId === props.host.id ? retainedAppearance.value : DEFAULT_APPEARANCE;
  const appearanceReady = appearanceSettings.status === "ready";
  useEffect(() => {
    const host = props.host.id;
    if (appearanceSettings.status !== "ready" || appearanceSettingsHost === host) return;
    // The first ready snapshot after a host change can still belong to the
    // preceding host. Re-read for this host and adopt only the completed read.
    if (appearanceReload.current === host) return;
    appearanceReload.current = host;
    void appearanceSettingsRef.current.reload().then(() => {
      if (appearanceHost.current === host) setAppearanceSettingsHost(host);
    }).catch(() => undefined).finally(() => { if (appearanceReload.current === host) appearanceReload.current = null; });
  }, [appearanceSettings.status, appearanceSettingsHost, props.host.id]);
  useEffect(() => {
    // A reused screen can render once with the preceding host's settings context.
    if (appearanceHostChanged || appearanceSettings.status !== "ready" || appearanceSettingsHost !== props.host.id) return;
    const next: OverviewAppearance = { ...appearanceSettings.values };
    setRetainedAppearance(previous => previous.hostId === props.host.id && sameAppearance(previous.value, next)
      ? previous : { hostId: props.host.id, value: next });
  }, [appearanceHostChanged, appearanceSettingsHost, props.host.id, appearanceSettings.status,
    appearanceSettings.status === "ready" ? appearanceSettings.values.theme : undefined,
    appearanceSettings.status === "ready" ? appearanceSettings.values.background : undefined,
    appearanceSettings.status === "ready" ? appearanceSettings.values.depth : undefined,
    appearanceSettings.status === "ready" ? appearanceSettings.values.response : undefined,
    appearanceSettings.status === "ready" ? appearanceSettings.values.backgroundSpeed : undefined]);
  const hostChoicesSignature = hosts.map(host => `${host.serverId}\u0000${host.label}\u0000${host.status}`).join("\u0001");
  const hostChoices = useMemo<OverviewHostSummary[]>(() => hosts.map(host => ({
    id: host.serverId, label: host.label, status: host.status,
  })), [hostChoicesSignature]);
  const hostChoicesRef = useRef(hostChoices);
  hostChoicesRef.current = hostChoices;
  const [actionError, setActionError] = useState("");
  const [renderError, setRenderError] = useState("");
  const [screenWidth, setScreenWidth] = useState(0);
  const [fullscreenActive, setFullscreenActive] = useState(false);
  const [fullscreenSupported, setFullscreenSupported] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");
  const [owned, setOwned] = useState(() => ({ hostId: props.host.id, value: recallPresentation(props.host.id) }));
  const presentation: OverviewPresentation = owned.hostId === props.host.id ? owned.value : recallPresentation(props.host.id);
  if (owned.hostId !== props.host.id) setOwned({ hostId: props.host.id, value: presentation });
  // The catalogue is usable only when it was composed by the requested host
  // filter. This stamp, not a host count, makes filter/refit delivery atomic.
  const [observed, setObserved] = useState(() => ({
    installation: props.host.id, model: emptyOverviewModel(),
    appliedHostFilter: undefined as string | null | undefined,
  }));
  const observationReady = observed.installation === props.host.id
    && observed.appliedHostFilter !== undefined
    && observed.appliedHostFilter === presentation.hostFilter;
  // A reused screen can render once with the preceding installation's model.
  const model = useMemo(() => observed.installation === props.host.id && observationReady
    ? observed.model : emptyOverviewModel(), [observed, props.host.id, observationReady]);
  // One memoized projection per render; the catalogue stays authoritative for
  // reconciliation, picker candidates and host state.
  const projectViewFactory = useMemo(() => createProjectView(), [props.host.id]);
  const view = useMemo(() => projectViewFactory(model, presentation.projectFilter), [projectViewFactory, model, presentation.projectFilter]);
  const refitKey = `${props.host.id}\u0000${presentation.hostFilter ?? ""}\u0000${JSON.stringify(canonicalProjectFilter(presentation.projectFilter))}`;
  const lastRefitKey = useRef<string | null>(null);
  // Pending refit survives until a catalogue carrying the requested filter is
  // actually delivered to the renderer.
  const refit = observationReady && lastRefitKey.current !== refitKey;
  const graphVisible = presentation.mode === "spatial";
  const renderInput = useMemo<OverviewRenderInput>(() => ({ catalog: model, view, refit }), [model, view, refit]);
  const appliedInput = useRef<OverviewRenderInput | null>(null);
  const dispatch = useCallback((action: PresentationAction) => {
    if (action.type === "select" && action.id) setActionError("");
    setOwned(previous => {
      const value = reducePresentation(previous.hostId === props.host.id ? previous.value : recallPresentation(props.host.id), action);
      rememberPresentation(props.host.id, value);
      return previous.hostId === props.host.id && previous.value === value ? previous : { hostId: props.host.id, value };
    });
  }, [props.host.id]);
  const hostFilterRef = useRef(presentation.hostFilter);
  hostFilterRef.current = presentation.hostFilter;

  const screen = useRef<View | null>(null);
  const viewReturns = useRef(new Map<string, ReturnType<typeof captureOverviewReturnPoint>>());
  const pendingScopeFocus = useRef<string | null>(null);
  const taskRowOrder = useMemo(() => new Map<string, readonly string[]>(), [props.host.id]);
  const fullscreen = useRef<OverviewFullscreen | null>(null);
  const panel = useRef<View | null>(null);
  const card = useRef<View | null>(null);
  const renderer = useRef<OverviewRenderer | null>(null);
  const retainedCamera = useRef<{ hostId: string; refitKey: string; cameras: ReadonlyMap<string, GraphCamera> } | null>(null);
  const floating = useRef<FloatingCardPositioner | null>(null);
  const anchor = useRef<OverviewAnchor | null>(null);
  const coordinator = useRef<ReturnType<typeof createOverviewHosts> | null>(null);
  const hostTheme = useMemo<OverviewTheme>(() => {
    const colors = props.theme.colors;
    const base = {
      background: colors.surface0, surface: colors.surface1,
      foreground: colors.foreground, muted: colors.foregroundMuted,
      border: colors.border, accent: colors.accent,
      working: colors.statusSuccess, waiting: colors.statusWarning, error: colors.statusDanger,
    };
    return { ...base, selection: selectionColour(base) };
  }, [props.theme]);
  const theme = useMemo(() => {
    const resolved = resolvedOverviewTheme(appearance.theme, hostTheme);
    return presentation.mode === "overview" ? readableTheme(resolved) : resolved;
  }, [appearance.theme, hostTheme, presentation.mode]);
  const updateAppearance = useCallback((patch: Partial<OverviewAppearance>) => {
    const settings = appearanceSettingsRef.current;
    if (appearanceTrustedHost.current !== currentHost.current) return;
    if (settings.status !== "ready" || settings.saving || appearanceLock.current) return;
    appearanceLock.current = true;
    setAppearanceNotice("");
    void settings.save({ ...settings.values, ...patch }, settings.revision).then(saved => {
      if (!saved) setAppearanceNotice("Appearance was not saved. Another client may have changed it; reload or open appearance settings.");
    }).catch(() => {
      setAppearanceNotice("Appearance could not be saved. Reload or open appearance settings, then try again.");
    }).finally(() => { appearanceLock.current = false; });
  }, []);
  useEffect(() => {
    if (appearanceSettings.status === "ready" && !appearanceSettings.saveError) setAppearanceNotice("");
  }, [appearanceSettings.status, appearanceSettings.saveError]);
  const reloadAppearance = useCallback(() => {
    setAppearanceNotice("");
    void appearanceSettingsRef.current.reload().catch(() => undefined);
  }, []);
  const navigation = props.navigation;
  const openAgent = useCallback((target: AgentTarget) => {
    const host = current.current.model.hosts.find(item => item.id === target.hostId);
    if (!host || host.connection !== "connected") {
      setActionError(`${host?.label ?? "This host"} is offline; agent chat is unavailable. Other hosts are unchanged.`);
      return;
    }
    setActionError("");
    void fullscreen.current?.exit().catch(() => {});
    navigation?.openAgent({ agentId: target.agentId, serverId: target.hostId });
  }, [navigation]);
  const current = useRef({ model, view, input: renderInput, refitKey, observationReady, theme, appearance, presentation, openAgent, dispatch });
  current.current = { model, view, input: renderInput, refitKey, observationReady, theme, appearance, presentation, openAgent, dispatch };
  const browser = Platform.OS === "web" && !renderError;
  const selected = view.model.nodes.find(node => node.id === presentation.selectedId);
  const previousSelection = useRef<string | null>(null);
  const closeDetails = useCallback(() => {
    const id = current.current.presentation.selectedId;
    previousSelection.current = null;
    current.current.dispatch({ type: "select", id: null });
    if (id && renderer.current?.focusNode(id)) return;
    if (id && focusOverviewElement(screen.current, `overview-agent-${id}`)) return;
    focusOverviewElement(screen.current, viewControl(current.current.presentation.mode));
  }, []);
  const navigate = useCallback((scope: OverviewScope, selectedId?: string | null) => {
    previousSelection.current = null;
    pendingScopeFocus.current = selectedId ? null : current.current.presentation.mode === "spatial"
      ? `overview-graph-${scope?.id ?? "reset"}` : scope?.kind === "workspace" ? "overview-task-heading" : `overview-scope-${scope?.id ?? "projects"}`;
    const point = captureOverviewReturnPoint(screen.current);
    dispatch({ type: "navigate", scope, selectedId, ...point });
  }, [dispatch]);
  const goBack = useCallback(() => {
    previousSelection.current = null;
    pendingScopeFocus.current = null;
    const state = current.current.presentation;
    current.current.dispatch(state.history.length ? { type: "back" }
      : { type: "focus", scope: parentScope(state.scope, current.current.model) });
  }, []);
  const changeMode = (mode: ViewMode) => {
    const state = current.current.presentation;
    if (state.mode === mode) return;
    const key = `${state.mode}:${state.scope?.id ?? "projects"}`;
    viewReturns.current.set(key, captureOverviewReturnPoint(screen.current));
    while (viewReturns.current.size > 20) viewReturns.current.delete(viewReturns.current.keys().next().value!);
    const point = viewReturns.current.get(`${mode}:${state.scope?.id ?? "projects"}`);
    dispatch({ type: "set-mode", mode });
    dispatch({ type: "restore", focusKey: point?.focusKey ?? viewControl(mode), listAnchor: point?.listAnchor });
  };
  useEffect(() => mountOverviewNavigation(screen.current, {
    escape: () => {
      if (current.current.presentation.selectedId) closeDetails();
      else goBack();
    },
  }), [props.host.id, closeDetails, goBack]);
  useEffect(() => {
    if (selected && !(browser && presentation.mode === "spatial")) focusOverviewInspector(screen.current);
  }, [selected?.id, presentation.mode, browser]);
  useEffect(() => {
    const id = pendingScopeFocus.current;
    if (!id || presentation.restore || graphVisible) return;
    if (!focusOverviewElement(screen.current, id)) focusOverviewElement(screen.current, viewControl(current.current.presentation.mode));
    pendingScopeFocus.current = null;
  }, [presentation.scope, presentation.selectedId, presentation.restore, graphVisible]);
  useEffect(() => {
    if (previousSelection.current && !presentation.selectedId) {
      setActionError("The selected result is outside the current filters or is no longer available.");
      focusOverviewElement(screen.current, viewControl(current.current.presentation.mode));
    }
    previousSelection.current = presentation.selectedId;
  }, [presentation.selectedId]);
  const finishRestore = useCallback(() => {
    const point = current.current.presentation.restore;
    restoreOverviewListAnchor(screen.current, point?.listAnchor);
    if (point?.focusKey && !focusOverviewElement(screen.current, point.focusKey))
      focusOverviewElement(screen.current, viewControl(current.current.presentation.mode));
    current.current.dispatch({ type: "restored" });
  }, []);

  // One coordinator per installation host. Host-list and filter changes feed it
  // without replacing the renderer or its retained presentation session.
  useEffect(() => {
    let mounted = true;
    const installation = props.host.id;
    setObserved({ installation, model: emptyOverviewModel(), appliedHostFilter: undefined });
    const observation = createOverviewHosts({
      acquire: hostId => getPaseoClient(hostId),
      observeActivity: Platform.OS === "web",
      onChange: (next, appliedHostFilter) => {
        if (mounted) setObserved({ installation, model: next, appliedHostFilter });
      },
    });
    coordinator.current = observation;
    // Apply visibility and the saved filter before any host entry can start a
    // passive read; setFilter retains an id until its summary arrives.
    observation.setFilter(hostFilterRef.current);
    observation.setVisible(AppState.currentState == null || AppState.currentState === "active");
    observation.setHosts(hostChoicesRef.current);
    const visibility = AppState.addEventListener("change", state => {
      observation.setVisible(state === "active");
      renderer.current?.setVisible(state === "active");
    });
    return () => {
      mounted = false; visibility.remove(); observation.dispose();
      if (coordinator.current === observation) coordinator.current = null;
    };
  }, [props.host.id]);
  useEffect(() => { coordinator.current?.setHosts(hostChoices); }, [hostChoices, props.host.id]);
  useEffect(() => {
    if (presentation.hostFilter && !hostChoices.some(host => host.id === presentation.hostFilter)) {
      dispatch({ type: "set-host-filter", hostId: null });
    }
  }, [hostChoices, presentation.hostFilter, dispatch]);
  // Apply the filter before the composed model is reconciled against presentation.
  useEffect(() => { coordinator.current?.setFilter(presentation.hostFilter); }, [presentation.hostFilter, props.host.id]);

  useEffect(() => {
    if (!browser) { setFullscreenSupported(false); setFullscreenActive(false); return; }
    let mounted = true;
    const controller = mountGraphFullscreen(screen.current, active => { if (mounted) setFullscreenActive(active); });
    fullscreen.current = controller;
    setFullscreenSupported(!!controller?.supported);
    setFullscreenError("");
    return () => {
      mounted = false; controller?.dispose();
      if (fullscreen.current === controller) fullscreen.current = null;
    };
  }, [props.host.id, browser]);
  const toggleFullscreen = () => {
    const controller = fullscreen.current;
    if (!controller) return;
    setFullscreenError("");
    void (fullscreenActive ? controller.exit() : controller.enter()).catch(cause => {
      if (fullscreen.current === controller) setFullscreenError(cause instanceof Error ? cause.message : "Fullscreen could not be opened.");
    });
  };

  useEffect(() => {
    if (!browser || !graphVisible) return;
    try {
      const initial = current.current;
      const options: OverviewMountOptions = {
        input: initial.input, theme: initial.theme, appearance: initial.appearance,
        presentation: initial.presentation, motion: initial.presentation.motion,
        camera: retainedCamera.current?.hostId === props.host.id && retainedCamera.current.refitKey === initial.refitKey
          ? retainedCamera.current.cameras.get(cameraKey(initial.presentation.scope)) : undefined,
        cameraHistory: retainedCamera.current?.hostId === props.host.id && retainedCamera.current.refitKey === initial.refitKey
          ? retainedCamera.current.cameras : undefined,
        onSelect: id => {
          // A user dismiss/collapse of a still-known node is not a removal.
          if (!id && current.current.view.model.nodes.some(node => node.id === current.current.presentation.selectedId))
            previousSelection.current = null;
          current.current.dispatch({ type: "select", id });
        },
        onFocus: scope => navigate(scope), onBack: goBack,
        onGroupChange: (id, expanded) => current.current.dispatch({ type: expanded ? "expand-group" : "collapse-group", id }),
        onSelectionAnchor: value => { anchor.current = value; floating.current?.update(value); },
        onOpenAgent: target => current.current.openAgent(target), onError: setRenderError,
      };
      const mounted = mountOverview(panel.current, options);
      if (!mounted) { setRenderError("Graph rendering is unavailable on this client."); return; }
      renderer.current = mounted;
      appliedInput.current = initial.input;
      if (initial.observationReady) lastRefitKey.current = initial.refitKey;
      mounted.setAppearance(initial.appearance);
      return () => {
        const cameras = mounted.getCameraHistory?.();
        if (cameras) retainedCamera.current = { hostId: props.host.id, refitKey: current.current.refitKey, cameras };
        mounted.dispose();
        if (appliedInput.current === initial.input) appliedInput.current = null;
        lastRefitKey.current = null;
        if (renderer.current === mounted) renderer.current = null;
      };
    } catch (cause) { setRenderError(cause instanceof Error ? cause.message : "Graph rendering is unavailable."); }
  }, [browser, graphVisible, props.host.id, navigate, goBack]);

  useEffect(() => {
    const mounted = renderer.current;
    if (!mounted || !observationReady || appliedInput.current === renderInput) return;
    mounted.update(renderInput);
    appliedInput.current = renderInput;
    lastRefitKey.current = refitKey;
  }, [renderInput, refitKey, observationReady]);
  useEffect(() => { renderer.current?.updateTheme(theme); }, [theme]);
  useEffect(() => { renderer.current?.setAppearance(appearance); }, [appearance]);
  useEffect(() => { renderer.current?.setMotion(presentation.motion); }, [presentation.motion]);
  useEffect(() => { renderer.current?.setGroups(presentation.groups); }, [presentation.groups]);
  useEffect(() => { renderer.current?.setFocus(presentation.scope); }, [presentation.scope]);
  useEffect(() => { renderer.current?.setSelection(presentation.selectedId); }, [presentation.selectedId]);
  useEffect(() => {
    if (!graphVisible || !browser) return;
    const point = presentation.restore;
    const id = point?.focusKey ?? pendingScopeFocus.current;
    if (id && !focusOverviewElement(screen.current, id)) focusOverviewElement(screen.current, "overview-graph-reset");
    pendingScopeFocus.current = null;
    if (point) dispatch({ type: "restored" });
  }, [graphVisible, browser, presentation.scope, presentation.restore, dispatch]);
  useEffect(() => {
    if (!observationReady) return;
    setOwned(previous => {
      if (previous.hostId !== props.host.id || !model.hosts.length) return previous;
      const value = reconcilePresentation(previous.value, model, presentation.projectFilter);
      if (value === previous.value) return previous;
      rememberPresentation(previous.hostId, value);
      return { ...previous, value };
    });
  }, [model, presentation.scope, presentation.selectedId, presentation.projectFilter, props.host.id, observationReady]);
  useEffect(() => {
    if (!browser || !selected || presentation.mode !== "spatial") return;
    const positioned = mountFloatingCard(panel.current, card.current, closeDetails,
      () => focusOverviewInspector(screen.current));
    floating.current = positioned;
    positioned?.update(anchor.current);
    return () => { positioned?.dispose(); if (floating.current === positioned) floating.current = null; };
  }, [browser, selected?.id, closeDetails, presentation.mode]);

  const anyAuthoritative = model.hosts.some(host => isHostAuthoritative(model, host.id));
  const allOffline = model.hosts.length > 0 && model.hosts.every(host => host.connection === "disconnected");
  const catalogueHasGraph = model.projects.length > 0 || model.workspaces.length > 0 || model.nodes.length > 0;
  const viewHasGraph = view.model.projects.length > 0 || view.model.workspaces.length > 0 || view.model.nodes.length > 0;
  const noProjectsSelected = presentation.projectFilter !== null && !viewHasGraph;
  const loading = !noProjectsSelected && !catalogueHasGraph && !anyAuthoritative && !allOffline;
  const empty = !noProjectsSelected && !loading && !catalogueHasGraph;
  const showAllProjects = () => {
    previousSelection.current = null;
    dispatch({ type: "set-project-filter", projectIds: null });
    // Show all is also the explicit return from a focused graph. It never runs
    // for an ordinary equivalent Apply, so that path keeps focus.
    dispatch({ type: "focus", scope: null });
  };
  const appearanceProblem = appearanceNotice || appearanceSettings.saveError
    || (appearanceSettings.status === "invalid" ? "Stored appearance settings are invalid. Overview is keeping its current appearance; open appearance settings to reload or restore them."
      : appearanceSettings.status === "error" ? "Appearance settings could not be loaded. Overview is keeping its current appearance." : "");
  const detailsFor = (detailsTheme: OverviewTheme) => selected ? <AgentDetails model={view.model} node={selected} theme={detailsTheme} onClose={closeDetails} onOpenAgent={navigation ? openAgent : undefined} /> : null;
  const compact = props.layout.compact || screenWidth > 0 && screenWidth < 760;
  return <View ref={screen} testID="overview-screen" onLayout={event => setScreenWidth(event.nativeEvent.layout.width)} style={[styles.screen, { backgroundColor: theme.background }]}>
    <OverviewHeader model={model} view={view} presentation={presentation} hostChoices={hostChoices} theme={theme} compact={compact}
      onHostFilter={hostId => dispatch({ type: "set-host-filter", hostId })}
      onProjectFilter={projectIds => dispatch({ type: "set-project-filter", projectIds })}
      onProject={scope => navigate(scope)} onBack={goBack}
      onMode={changeMode} onProjects={() => navigate(null)}
      onTaskFilter={filter => dispatch({ type: "set-task-filter", filter })}
      onMotion={() => dispatch({ type: "set-motion", enabled: !presentation.motion })}
      fullscreen={fullscreenSupported ? { active: fullscreenActive, toggle: toggleFullscreen } : undefined}
      appearance={presentation.mode === "spatial" ? appearance : undefined} appearanceDisabled={!appearanceReady || appearanceSettingsHost !== props.host.id || appearanceSettings.saving || Boolean(appearanceSettings.saveError) || Boolean(appearanceNotice)} appearanceError={appearanceProblem}
      onAppearanceTheme={value => updateAppearance({ theme: value })}
      onAppearanceBackground={value => updateAppearance({ background: value })}
      onOpenAppearanceSettings={props.openAppearanceSettings} onReloadAppearance={reloadAppearance} />
    {appearanceProblem ? <View style={styles.notice}>
      <Text accessibilityLiveRegion="polite" style={{ color: theme.waiting, fontSize: 12 }}>{appearanceProblem}</Text>
      <View style={styles.noticeActions}>
        {props.openAppearanceSettings ? <Pressable testID="overview-appearance-settings-link" accessibilityRole="button" onPress={props.openAppearanceSettings}>
          <Text style={{ color: theme.selection, fontSize: 12 }}>Appearance settings</Text>
        </Pressable> : null}
        <Pressable testID="overview-appearance-reload" accessibilityRole="button" onPress={reloadAppearance}>
          <Text style={{ color: theme.waiting, fontSize: 12 }}>Reload</Text>
        </Pressable>
      </View>
    </View> : null}
    {fullscreenError ? <View style={styles.notice}><Text accessibilityLiveRegion="polite" style={{ color: theme.waiting, fontSize: 12 }}>{fullscreenError}</Text></View> : null}
    {actionError ? <View style={styles.notice}><Text accessibilityLiveRegion="polite" selectable style={{ color: theme.waiting, fontSize: 12 }}>{actionError}</Text></View> : null}
    {presentation.selectedId && !selected ? <View style={styles.notice}><Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13 }}>The selected result is awaiting fresh host data. Its selection is retained.</Text></View> : null}
    {!graphVisible && loading ? <View style={styles.notice}><Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13 }}>Loading host activity…</Text></View> : null}
    {!graphVisible && noProjectsSelected ? <View style={styles.notice}><Text style={{ color: theme.foreground, fontSize: 14 }}>No projects selected</Text>
      <Pressable accessibilityRole="button" onPress={showAllProjects} style={styles.emptyAction}><Text style={{ color: theme.foreground, fontSize: 14 }}>Show all projects</Text></Pressable></View> : null}
    {renderError ? <View style={styles.notice}><Text style={{ color: theme.muted, fontSize: 12 }}>{presentation.mode === "spatial" ? "Using the touch graph." : "Cards remain available."} {renderError}</Text>{Platform.OS === "web" ? <Pressable accessibilityRole="button" onPress={() => setRenderError("")}><Text style={{ color: theme.selection, fontSize: 12 }}>Retry graph</Text></Pressable> : null}</View> : null}
    <View style={[styles.canvasArea, { flexDirection: "row" }]}>
      {!graphVisible ? <OperationalView model={view.model} presentation={presentation} theme={theme}
        rowOrder={taskRowOrder}
        onNavigate={navigate} onSelect={id => dispatch({ type: "select", id })}
        onTaskFilter={filter => dispatch({ type: "set-task-filter", filter })}
        restoration={presentation.restore} onRestored={finishRestore} /> : browser ? <>
        <View ref={panel} testID="overview-canvas-host" style={styles.canvas} />
        {noProjectsSelected ? <View style={styles.empty}>
          <Text style={{ color: theme.foreground, fontSize: 17 }}>No projects selected</Text>
          <Pressable testID="overview-no-projects-show-all" accessibilityRole="button" onPress={showAllProjects} style={styles.emptyAction}>
            <Text style={{ color: theme.selection, fontSize: 13, fontWeight: "600" }}>Show all</Text>
          </Pressable>
        </View> : null}
        {loading ? <View pointerEvents="none" style={styles.loading}><Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 12 }}>Loading host activity…</Text></View> : null}
        {empty ? <View pointerEvents="none" style={styles.empty}><Text style={{ color: theme.foreground, fontSize: 17 }}>{allOffline ? "No connected hosts" : "Your projects will appear here"}</Text></View> : null}
        <View pointerEvents="box-none" testID="overview-details-layer" style={styles.detailsLayer}>
          {selected && presentation.mode === "spatial" ? <View pointerEvents="box-none" style={styles.detailsColumn}>
            <View testID="overview-details-top-spacer" pointerEvents="none" style={styles.detailsTopSpacer} />
            <View pointerEvents="box-none" style={styles.detailsRow}>
              <View testID="overview-details-left-spacer" pointerEvents="none" style={styles.detailsLeftSpacer} />
              <View ref={card} testID="overview-details-popover" style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>{detailsFor(theme)}</View>
            </View>
          </View> : null}
        </View>
      </> : <NativeOverview model={view.model} theme={theme} presentation={presentation} onAction={dispatch} onNavigate={navigate}
        emptyMessage={noProjectsSelected ? "No projects selected" : undefined}
        onShowAll={noProjectsSelected ? showAllProjects : undefined} />}
      {selected && presentation.mode === "overview" ? <Inspector model={view.model} node={selected} theme={theme} compact={compact}
        onClose={closeDetails} onOpenAgent={navigation ? openAgent : undefined} /> : null}
    </View>
    {!browser && presentation.mode === "spatial" ? <Modal title="Agent details" open={!!selected} onOpenChange={open => { if (!open) closeDetails(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }}>{detailsFor(hostTheme)}</Modal.Content>
    </Modal> : null}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, minWidth: 0, minHeight: 0 },
  notice: { paddingHorizontal: 16, paddingVertical: 7, gap: 6 },
  noticeActions: { flexDirection: "row", flexWrap: "wrap", gap: 14 },
  canvasArea: { flex: 1, minWidth: 0, minHeight: 0, position: "relative", overflow: "hidden" },
  canvas: { flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" },
  loading: { position: "absolute", top: 12, left: 20 },
  empty: { position: "absolute", top: "40%", left: 20, right: 20, alignItems: "center" },
  emptyAction: { minHeight: 44, minWidth: 44, justifyContent: "center", paddingHorizontal: 10 },
  detailsLayer: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 20 },
  detailsColumn: { flex: 1, minWidth: 0, minHeight: 0, padding: 12, flexDirection: "column" },
  detailsTopSpacer: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  detailsRow: { flexGrow: 0, flexShrink: 0, maxHeight: "100%", minHeight: 0, flexDirection: "row", alignItems: "flex-start", alignSelf: "stretch" },
  detailsLeftSpacer: { flexGrow: 0, flexShrink: 1, minWidth: 0 },
  card: { position: "relative", width: 304, maxWidth: "100%", maxHeight: "100%", flexShrink: 0, borderWidth: 1, borderRadius: 16, overflow: "hidden", zIndex: 20, boxShadow: "0 12px 36px #0000001c" },
});
