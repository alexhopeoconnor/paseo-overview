import { getPaseoClient, useHosts, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { OverviewHostSummary } from "../shared/model";
import { canonicalProjectFilter, type OverviewPresentation, type OverviewScope, type PresentationAction } from "../shared/presentation";
import type { AgentTarget, FloatingCardPositioner, OverviewAnchor, OverviewFullscreen, OverviewMountOptions, OverviewRenderInput, OverviewRenderer, OverviewTheme } from "../shared/renderer";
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
import { Finder } from "./finder";
import { Inspector } from "./inspector";
import type { SearchResult } from "./search";
import { createFocusView } from "./focus-view";
import { parentScope, recallPresentation, reconcilePresentation, reducePresentation, rememberPresentation } from "./presentation";
import { createProjectView } from "./project-filter";
import { captureOverviewReturnPoint, focusOverviewElement, focusOverviewInspector, mountFloatingCard, mountGraphFullscreen, mountOverview, mountOverviewNavigation, restoreOverviewListAnchor } from "./web";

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
  const [finderOpen, setFinderOpen] = useState(false);
  const [relationships, setRelationships] = useState(false);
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
  const focusView = useMemo(() => createFocusView(view.model, presentation.scope), [view.model, presentation.scope]);
  const relationshipGraph = Platform.OS === "web" && !renderError && presentation.mode === "overview" && relationships && !!focusView && !focusView.limited;
  const graphVisible = presentation.mode === "spatial" || relationshipGraph;
  const effectiveAppearance = useMemo(() => relationshipGraph ? { ...appearance, background: "off" as const, depth: "off" as const } : appearance, [appearance, relationshipGraph]);
  const renderInput = useMemo<OverviewRenderInput>(() => ({ catalog: model, view, refit,
    scene: relationshipGraph ? focusView!.scene : undefined }), [model, view, refit, relationshipGraph, focusView]);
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
  const finderOrigin = useRef<ReturnType<typeof captureOverviewReturnPoint>>({ focusKey: "overview-find" });
  const relationshipOrigin = useRef<ReturnType<typeof captureOverviewReturnPoint>>({ focusKey: "overview-task-heading" });
  const pendingScopeFocus = useRef<string | null>(null);
  const taskRowOrder = useMemo(() => new Map<string, readonly string[]>(), [props.host.id]);
  const fullscreen = useRef<OverviewFullscreen | null>(null);
  const panel = useRef<View | null>(null);
  const card = useRef<View | null>(null);
  const renderer = useRef<OverviewRenderer | null>(null);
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
  const current = useRef({ model, view, input: renderInput, refitKey, observationReady, theme, appearance: effectiveAppearance, presentation, openAgent, dispatch, finderOpen, relationships });
  current.current = { model, view, input: renderInput, refitKey, observationReady, theme, appearance: effectiveAppearance, presentation, openAgent, dispatch, finderOpen, relationships };
  const browser = Platform.OS === "web" && !renderError;
  const selected = view.model.nodes.find(node => node.id === presentation.selectedId);
  const previousSelection = useRef<string | null>(null);
  const closeDetails = useCallback(() => {
    const id = current.current.presentation.selectedId;
    previousSelection.current = null;
    current.current.dispatch({ type: "select", id: null });
    if (id && renderer.current?.focusNode(id)) return;
    if (id && focusOverviewElement(screen.current, `overview-reference-${id}`)) return;
    if (id && focusOverviewElement(screen.current, `overview-agent-${id}`)) return;
    if (current.current.relationships && focusOverviewElement(screen.current, "overview-relationships-back")) return;
    focusOverviewElement(screen.current, "overview-find");
  }, []);
  const leaveRelationships = useCallback(() => {
    setRelationships(false);
    current.current.dispatch({ type: "restore", ...relationshipOrigin.current });
  }, []);
  const navigate = useCallback((scope: OverviewScope, selectedId?: string | null) => {
    previousSelection.current = null;
    pendingScopeFocus.current = selectedId ? null : scope?.kind === "workspace" ? "overview-task-heading" : `overview-scope-${scope?.id ?? "fleet"}`;
    const point = captureOverviewReturnPoint(screen.current);
    dispatch({ type: "navigate", scope, selectedId, ...point });
    setRelationships(false);
  }, [dispatch]);
  const goBack = useCallback(() => {
    if (current.current.relationships) { leaveRelationships(); return; }
    previousSelection.current = null;
    pendingScopeFocus.current = null;
    const state = current.current.presentation;
    setRelationships(false);
    current.current.dispatch(state.history.length ? { type: "back" }
      : { type: "focus", scope: parentScope(state.scope, current.current.model) });
  }, [leaveRelationships]);
  const chooseResult = (result: SearchResult) => {
    previousSelection.current = null;
    pendingScopeFocus.current = result.selectedId ? null : result.scope?.kind === "workspace" ? "overview-task-heading" : `overview-scope-${result.scope?.id ?? "fleet"}`;
    setActionError("");
    dispatch({ type: "navigate", scope: result.scope, selectedId: result.selectedId, ...finderOrigin.current });
    setRelationships(false);
    setFinderOpen(false);
  };
  const openFinder = useCallback(() => {
    finderOrigin.current = captureOverviewReturnPoint(screen.current);
    finderOrigin.current.focusKey ??= "overview-find";
    setFinderOpen(true);
  }, []);
  useEffect(() => mountOverviewNavigation(screen.current, {
    find: openFinder,
    escape: () => {
      if (current.current.finderOpen) { setFinderOpen(false); focusOverviewElement(screen.current, "overview-find"); }
      else if (current.current.presentation.selectedId) closeDetails();
      else if (current.current.relationships) leaveRelationships();
      else goBack();
    },
  }), [props.host.id, closeDetails, goBack, openFinder, leaveRelationships]);
  useEffect(() => {
    if (relationships && presentation.scope?.kind !== "workspace") setRelationships(false);
  }, [relationships, presentation.scope]);
  useEffect(() => {
    if (selected) focusOverviewInspector(screen.current);
  }, [selected?.id, presentation.mode, relationshipGraph]);
  useEffect(() => {
    const id = pendingScopeFocus.current;
    if (!id || presentation.restore) return;
    if (!focusOverviewElement(screen.current, id)) focusOverviewElement(screen.current, "overview-find");
    pendingScopeFocus.current = null;
  }, [presentation.scope, presentation.selectedId, presentation.restore]);
  useEffect(() => {
    if (previousSelection.current && !presentation.selectedId) {
      setActionError("The selected result is outside the current filters or is no longer available.");
      focusOverviewElement(screen.current, "overview-find");
    }
    previousSelection.current = presentation.selectedId;
  }, [presentation.selectedId]);
  const finishRestore = useCallback(() => {
    const point = current.current.presentation.restore;
    restoreOverviewListAnchor(screen.current, point?.listAnchor);
    if (point?.focusKey && !focusOverviewElement(screen.current, point.focusKey))
      focusOverviewElement(screen.current, "overview-find");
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
        onSelect: id => {
          // A user dismiss/collapse of a still-known node is not a removal.
          if (!id && current.current.view.model.nodes.some(node => node.id === current.current.presentation.selectedId))
            previousSelection.current = null;
          current.current.dispatch({ type: "select", id });
        },
        onFocus: scope => navigate(scope), onBack: () => {
          if (current.current.relationships) leaveRelationships();
          else goBack();
        },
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
      if (relationshipGraph && !mounted.focusNode(initial.presentation.scope!.id))
        focusOverviewElement(screen.current, "overview-relationships-back");
      return () => {
        mounted.dispose();
        if (appliedInput.current === initial.input) appliedInput.current = null;
        lastRefitKey.current = null;
        if (renderer.current === mounted) renderer.current = null;
      };
    } catch (cause) { setRenderError(cause instanceof Error ? cause.message : "Graph rendering is unavailable."); }
  }, [browser, graphVisible, relationshipGraph, props.host.id, navigate, goBack, leaveRelationships]);

  useEffect(() => {
    const mounted = renderer.current;
    if (!mounted || !observationReady || appliedInput.current === renderInput) return;
    mounted.update(renderInput);
    appliedInput.current = renderInput;
    lastRefitKey.current = refitKey;
  }, [renderInput, refitKey, observationReady]);
  useEffect(() => { renderer.current?.updateTheme(theme); }, [theme]);
  useEffect(() => { renderer.current?.setAppearance(effectiveAppearance); }, [effectiveAppearance]);
  useEffect(() => { renderer.current?.setMotion(presentation.motion); }, [presentation.motion]);
  useEffect(() => { renderer.current?.setGroups(presentation.groups); }, [presentation.groups]);
  useEffect(() => { renderer.current?.setFocus(presentation.scope); }, [presentation.scope]);
  useEffect(() => { renderer.current?.setSelection(presentation.selectedId); }, [presentation.selectedId]);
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
    const positioned = mountFloatingCard(panel.current, card.current, closeDetails);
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
    setRelationships(false);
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
      onHostFilter={hostId => { setRelationships(false); dispatch({ type: "set-host-filter", hostId }); }}
      onProjectFilter={projectIds => { setRelationships(false); dispatch({ type: "set-project-filter", projectIds }); }}
      onProject={scope => navigate(scope)} onBack={goBack}
      onMode={mode => { setRelationships(false); dispatch({ type: "set-mode", mode, ...captureOverviewReturnPoint(screen.current) }); }}
      onFind={openFinder} onFleet={() => navigate(null)}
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
    {renderError ? <View style={styles.notice}><Text style={{ color: theme.muted, fontSize: 12 }}>{presentation.mode === "spatial" ? "Using the touch graph." : "The named task list remains available."} {renderError}</Text>{Platform.OS === "web" ? <Pressable accessibilityRole="button" onPress={() => setRenderError("")}><Text style={{ color: theme.selection, fontSize: 12 }}>Retry graph</Text></Pressable> : null}</View> : null}
    {relationships && presentation.mode === "overview" ? <View style={styles.notice}>
      <Pressable nativeID="overview-relationships-back" testID="overview-relationships-back" accessibilityRole="button" onPress={leaveRelationships} style={styles.emptyAction}><Text style={{ color: theme.foreground, fontSize: 14 }}>Back to named task list</Text></Pressable>
      {focusView?.limited ? <Text style={{ color: theme.muted, fontSize: 13 }}>This workspace has more than 60 agents. Use the named list and finder to inspect its relationships.</Text> : null}
      {Platform.OS !== "web" ? <Text style={{ color: theme.muted, fontSize: 13 }}>Parent and delegation relationships are shown in the named list and agent details.</Text> : null}
      {focusView?.references.map(node => <Pressable key={node.id} nativeID={`overview-reference-${node.id}`} testID={`overview-reference:${node.id}`}
        accessibilityRole="button" style={styles.emptyAction} onPress={() => dispatch({ type: "select", id: node.id })}>
        <Text style={{ color: theme.foreground, fontSize: 14 }}>Delegation outside this workspace: {node.label}</Text>
      </Pressable>)}
    </View> : null}
    <View style={[styles.canvasArea, { flexDirection: "row" }]}>
      {!graphVisible ? <OperationalView model={view.model} presentation={presentation} theme={theme}
        rowOrder={taskRowOrder}
        onNavigate={navigate} onSelect={id => {
          dispatch({ type: "set-pane", pane: "tasks" }); dispatch({ type: "select", id });
        }}
        onTaskFilter={filter => dispatch({ type: "set-task-filter", filter })} onRelationships={() => {
          relationshipOrigin.current = { ...captureOverviewReturnPoint(screen.current), focusKey: "overview-task-heading" };
          dispatch({ type: "set-pane", pane: "tasks" }); setRelationships(true);
        }}
        onPane={pane => dispatch({ type: "set-pane", pane })}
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
    {finderOpen ? <Modal title="Find projects, workspaces and agents" open onOpenChange={open => { if (!open) { setFinderOpen(false); focusOverviewElement(screen.current, "overview-find"); } }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }}><Finder model={view.model} query={presentation.finderQuery} theme={theme}
        filtered={presentation.projectFilter !== null} onShowAllProjects={showAllProjects}
        onQuery={query => dispatch({ type: "set-finder-query", query })} onChoose={chooseResult}
        onClose={() => { setFinderOpen(false); focusOverviewElement(screen.current, "overview-find"); }} /></Modal.Content>
    </Modal> : null}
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
