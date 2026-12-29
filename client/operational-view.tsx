import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList, Image, Pressable, ScrollView, StyleSheet, Text, View,
  type LayoutChangeEvent,
} from "react-native";
import type { OverviewModel, OverviewNode } from "../shared/model";
import type {
  OverviewPresentation, OverviewScope, OverviewPane, TaskFilter,
} from "../shared/presentation";
import type { OverviewTheme } from "../shared/renderer";
import {
  buildOperations,
  selectOperations,
  type OperationProject,
  type OperationRow,
  type OperationsProjection,
  type OperationWorkspace,
} from "./operations";
import { statusColour } from "./status";

export interface OperationalViewProps {
  model: OverviewModel;
  presentation: OverviewPresentation;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
  onSelect(id: string): void;
  onTaskFilter(filter: TaskFilter): void;
  onPane(pane: OverviewPane): void;
  onRelationships(): void;
  /** Screen-owned, bounded session order survives scope and renderer switches. */
  rowOrder?: Map<string, readonly string[]>;
  restoration?: OverviewPresentation["restore"];
  onRestored?(): void;
}

const filters: readonly { value: TaskFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "errors", label: "Errors" },
  { value: "needs-input", label: "Needs input" },
  { value: "working", label: "Working" },
  { value: "unread", label: "Unread" },
  { value: "waiting", label: "Waiting" },
];
const filterLabel = (filter: TaskFilter): string =>
  filter === "all" ? "All work" : filters.find(item => item.value === filter)?.label ?? filter;
const knownAgentsLabel = (counts: OperationProject["counts"]): string =>
  `${counts.nodes} known ${counts.nodes === 1 ? "agent" : "agents"} · ${counts.managed} managed · ${counts.native} native`;
const scopeKey = (scope: OverviewScope): string => scope ? `${scope.kind}:${scope.id}` : "fleet";
const sameScope = (left: OverviewScope, right: OverviewScope): boolean =>
  left?.kind === right?.kind && left?.id === right?.id;

type KeyEvent = { key?: string; preventDefault?(): void };
type RowRef = (instance: View | null) => void;

interface ActionButtonProps {
  label: string;
  testID: string;
  theme: OverviewTheme;
  onPress(): void;
  selected?: boolean;
  compact?: boolean;
}

function ActionButton({ label, testID, theme, onPress, selected = false, compact = false }: ActionButtonProps) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const emphasis = theme.selection ?? theme.accent;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ selected }} tabIndex={0} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.action, compact ? styles.filterAction : null, {
      borderColor: focused ? emphasis : selected ? emphasis : theme.border,
      backgroundColor: pressed || selected ? theme.background : theme.surface,
    }]}>
    <Text style={[styles.actionText, { color: selected ? emphasis : theme.foreground }]}>{label}</Text>
  </Pressable>;
}

function TaskFilters({ value, theme, onChange, compact }: {
  value: TaskFilter;
  theme: OverviewTheme;
  onChange(filter: TaskFilter): void;
  compact: boolean;
}) {
  const buttons = filters.map(filter => <ActionButton key={filter.value} label={filter.label}
    testID={`overview-task-filter:${filter.value}`} theme={theme}
    selected={value === filter.value} compact onPress={() => onChange(filter.value)} />);
  if (compact) return <ScrollView horizontal accessibilityLabel="Task list filters"
    style={styles.filterScroller} contentContainerStyle={styles.filterRow}>
    {buttons}
  </ScrollView>;
  return <View accessibilityLabel="Task list filters" style={styles.filters}>
    {buttons}
  </View>;
}

function hierarchyDepths(nodes: readonly OverviewNode[]): ReadonlyMap<string, number> {
  const parents = new Map(nodes.map(node => [node.id, node.parentId]));
  const depths = new Map<string, number>();
  for (const node of nodes) {
    let depth = 0;
    let parent = parents.get(node.id);
    const seen = new Set([node.id]);
    while (parent && parents.has(parent) && !seen.has(parent) && depth < 32) {
      depth += 1;
      seen.add(parent);
      parent = parents.get(parent);
    }
    depths.set(node.id, depth);
  }
  return depths;
}

function TaskRow({ row, depth, selected, theme, onSelect, rowRef, tabIndex = 0, onFocus, onKeyDown, onLayout }: {
  row: OperationRow;
  depth: number;
  selected: boolean;
  theme: OverviewTheme;
  onSelect(id: string): void;
  rowRef?: RowRef;
  tabIndex?: 0 | -1;
  onFocus?(): void;
  onKeyDown?(event: KeyEvent): void;
  onLayout?(event: LayoutChangeEvent): void;
}) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const emphasis = theme.selection ?? theme.accent;
  const location = row.workspaceName ? `${row.workspaceName} · ${row.projectName}` : row.projectName;
  const relationship = [
    row.parentId ? `Parent agent: ${row.parentLabel ?? "unavailable"}` : "",
    row.delegationParentId ? `Delegated by: ${row.delegationParentLabel ?? "unavailable"}` : "",
  ].filter(Boolean).join(". ");
  const keyboardProps = onKeyDown ? { onKeyDown } : undefined;
  return <Pressable ref={rowRef} testID={`overview-agent:${row.id}`} nativeID={`overview-agent-${row.id}`}
    accessibilityRole="button" accessibilityState={{ selected }} tabIndex={tabIndex}
    accessibilityLabel={`${row.label}. ${row.statusLabel}. ${row.hostLabel}. ${location}.${relationship ? ` ${relationship}` : ""}`}
    onPress={() => onSelect(row.id)} onLayout={onLayout} {...keyboardProps}
    onFocus={() => { setFocused(true); onFocus?.(); }} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.taskRow, {
      marginLeft: Math.min(depth, 6) * 12,
      borderColor: focused ? emphasis : selected ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : selected ? theme.background : theme.surface,
    }]}>
    <View style={styles.taskTitleRow}>
      <Text selectable style={[styles.taskTitle, { color: theme.foreground }]}>{row.label}</Text>
      <Text style={[styles.taskKind, { color: theme.muted }]}>{row.kind === "agent" ? "Agent" : "Native subagent"}</Text>
    </View>
    <Text style={[styles.taskStatus, { color: statusColour(row.node, theme) }]}>{row.statusLabel}</Text>
    <Text selectable style={[styles.taskMeta, { color: theme.muted }]}>Host: {row.hostLabel}</Text>
    <Text selectable style={[styles.taskMeta, { color: theme.muted }]}>{location}</Text>
    {row.parentId ? <Text selectable style={[styles.taskRelationship, { color: theme.muted }]}>Parent agent: {row.parentLabel ?? "Unavailable"}</Text> : null}
    {row.delegationParentId ? <Text selectable style={[styles.taskRelationship, { color: theme.muted }]}>Delegated by: {row.delegationParentLabel ?? "Unavailable"}</Text> : null}
    <View style={styles.badges}>
      {row.attention && row.attentionReason === "finished" ? <Text style={[styles.badge, { color: emphasis, borderColor: emphasis }]}>Unread result</Text> : null}
      {row.archiveLabel ? <Text style={[styles.badge, { color: theme.muted, borderColor: theme.border }]}>{row.archiveLabel}</Text> : null}
      {row.rosterIssue ? <Text style={[styles.badge, { color: theme.muted, borderColor: theme.border }]}>{row.rosterIssue}</Text> : null}
    </View>
  </Pressable>;
}

function EmptyTasks({ filter, coverageComplete, theme, onReset }: {
  filter: TaskFilter;
  coverageComplete: boolean;
  theme: OverviewTheme;
  onReset(): void;
}) {
  return <View style={styles.emptyTasks}>
    <Text style={[styles.emptyTitle, { color: theme.foreground }]}>
      {filter === "all" ? "No known agents in this scope" : "0 matching agents in this scope"}
    </Text>
    <Text style={[styles.emptyDetail, { color: theme.muted }]}>
      {coverageComplete ? "Try another task filter." : "Known data only; incomplete or stale coverage does not confirm zero work."}
    </Text>
    {filter !== "all" ? <ActionButton label="Show all work" testID="overview-task-reset" theme={theme} onPress={onReset} /> : null}
  </View>;
}

function TaskList({ projection, depths, theme, selectedId, onSelect, onTaskFilter, restoration, onRestored, compact }: {
  projection: OperationsProjection;
  depths: ReadonlyMap<string, number>;
  theme: OverviewTheme;
  selectedId: string | null;
  onSelect(id: string): void;
  onTaskFilter(filter: TaskFilter): void;
  restoration?: OverviewPresentation["restore"];
  onRestored?(): void;
  compact: boolean;
}) {
  const list = useRef<FlatList<OperationRow> | null>(null);
  const rowRefs = useRef(new Map<string, View>());
  const rowHeights = useRef(new Map<string, number>());
  const pendingFocus = useRef<string | null>(null);
  const restoreRequest = useRef(restoration);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoreRetries = useRef(0);
  const restoreFailures = useRef(0);
  const restoreRefined = useRef(false);
  const restoreWaits = useRef(0);
  const restoreScrolling = useRef(false);
  const restoreScrolled = useRef(false);
  const restoreNeedsIndexRetry = useRef(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rows = projection.rows;

  function scheduleRestoreCheck(delay = 80) {
    if (restoreTimer.current) clearTimeout(restoreTimer.current);
    restoreTimer.current = setTimeout(verifyRestore, delay);
  }
  function scheduleIndexRetry() {
    if (restoreTimer.current) clearTimeout(restoreTimer.current);
    restoreTimer.current = setTimeout(() => {
      restoreTimer.current = null;
      restoreNeedsIndexRetry.current = false;
      attemptRestore();
    }, 80);
  }
  function finishRestore(): boolean {
    const request = restoreRequest.current;
    if (!request) return true;
    const prefix = "overview-agent-";
    if (request.focusKey?.startsWith(prefix)) {
      const id = request.focusKey.slice(prefix.length);
      const exists = rows.some(row => row.id === id) || projection.selectedOutsideFilter?.id === id;
      if (exists) {
        const target = rowRefs.current.get(id);
        if (!target) {
          pendingFocus.current = id;
          return false;
        }
        target.focus();
        pendingFocus.current = null;
      }
    }
    restoreRequest.current = undefined;
    restoreRetries.current = 0;
    restoreScrolling.current = false;
    onRestored?.();
    return true;
  }
  function verifyRestore() {
    restoreTimer.current = null;
    if (!restoreRequest.current) return;
    if (restoreScrolling.current && !restoreScrolled.current && restoreWaits.current < 4) {
      restoreWaits.current += 1;
      scheduleRestoreCheck();
      return;
    }
    // A bounded fallback hands control back even if a host never emits onScroll.
    restoreScrolling.current = false;
    restoreWaits.current = 0;
    const anchor = restoreRequest.current.listAnchor;
    const anchorIndex = anchor ? rows.findIndex(row => row.id === anchor.entityId) : -1;
    if (anchor && anchorIndex >= 0 && !restoreRefined.current) {
      // The first indexed scroll can reveal unmeasured cells. Repeat once with
      // their actual heights before declaring the relative anchor restored.
      restoreRefined.current = true;
      restoreScrolling.current = true;
      restoreScrolled.current = false;
      list.current?.scrollToIndex({
        index: anchorIndex, viewPosition: 0, viewOffset: anchor.offsetPx, animated: false,
      });
      scheduleRestoreCheck();
      return;
    }
    if (finishRestore()) return;
    if (restoreRetries.current >= 2) {
      // A removed/unmountable row is a safe fallback, not a reason to loop forever.
      restoreRequest.current = undefined;
      pendingFocus.current = null;
      onRestored?.();
      return;
    }
    restoreRetries.current += 1;
    const index = rows.findIndex(row => row.id === pendingFocus.current);
    if (index >= 0) {
      restoreScrolling.current = true;
      restoreScrolled.current = false;
      list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    }
    scheduleRestoreCheck();
  }
  function attemptRestore() {
    const request = restoreRequest.current;
    if (!request || restoreTimer.current || restoreScrolling.current) return;
    const anchor = request.listAnchor;
    const index = anchor ? rows.findIndex(row => row.id === anchor.entityId) : -1;
    if (anchor && index >= 0) {
      restoreScrolling.current = true;
      restoreScrolled.current = index === 0 && anchor.offsetPx === 0;
      restoreWaits.current = 0;
      list.current?.scrollToIndex({
        index, viewPosition: 0, viewOffset: anchor.offsetPx, animated: false,
      });
      scheduleRestoreCheck();
      return;
    }
    // A missing anchor has a safe top-of-list fallback. Focus can still reveal its row.
    if (!finishRestore()) scheduleRestoreCheck(0);
  }

  useEffect(() => {
    restoreRequest.current = restoration;
    restoreRetries.current = 0;
    restoreFailures.current = 0;
    restoreRefined.current = false;
    restoreWaits.current = 0;
    restoreScrolling.current = false;
    restoreScrolled.current = false;
    restoreNeedsIndexRetry.current = false;
    pendingFocus.current = null;
    if (restoreTimer.current) clearTimeout(restoreTimer.current);
    restoreTimer.current = null;
    if (restoration) attemptRestore();
    return () => {
      if (restoreTimer.current) clearTimeout(restoreTimer.current);
      restoreTimer.current = null;
      restoreScrolling.current = false;
    };
  }, [restoration]);
  useEffect(() => {
    setActiveIndex(index => Math.max(0, Math.min(index, rows.length - 1)));
  }, [rows.length]);

  const focusRow = (index: number) => {
    if (!rows.length) return;
    const bounded = Math.max(0, Math.min(index, rows.length - 1));
    const row = rows[bounded]!;
    setActiveIndex(bounded);
    pendingFocus.current = row.id;
    list.current?.scrollToIndex({ index: bounded, viewPosition: 0.5, animated: false });
    const target = rowRefs.current.get(row.id);
    if (target) {
      target.focus();
      pendingFocus.current = null;
    }
  };
  const rowKeyDown = (index: number, event: KeyEvent) => {
    const next = event.key === "ArrowDown" ? index + 1
      : event.key === "ArrowUp" ? index - 1
        : event.key === "Home" ? 0
          : event.key === "End" ? rows.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault?.();
    focusRow(next);
  };
  const rowLayout = (row: OperationRow, event: LayoutChangeEvent) => {
    rowHeights.current.set(row.id, event.nativeEvent.layout.height);
    if (pendingFocus.current === row.id) {
      rowRefs.current.get(row.id)?.focus();
      pendingFocus.current = null;
    }
  };
  const registerRow = (id: string, instance: View | null) => {
    if (instance) rowRefs.current.set(id, instance);
    else rowRefs.current.delete(id);
  };

  return <View style={[styles.taskPanel, compact ? styles.taskPanelCompact : styles.taskPanelWide]}>
    <TaskFilters value={projection.filter} theme={theme} onChange={onTaskFilter} compact={compact} />
    <View nativeID="overview-task-heading" tabIndex={-1} style={styles.taskHeading}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.foreground }]}>Task list: {filterLabel(projection.filter)}{compact ? ` · ${projection.filteredCount} shown` : ""}</Text>
      {!compact ? <Text style={[styles.sectionMeta, { color: theme.muted }]}>{projection.filteredCount} shown · {projection.statusSummary}</Text> : null}
      <Text style={[styles.coverage, { color: projection.coverage.complete ? theme.muted : theme.waiting }]}>{projection.coverageLabel}</Text>
    </View>
    {projection.selectedOutsideFilter ? <View style={[styles.selectedStrip, { borderColor: theme.selection ?? theme.accent }]}>
      <Text style={[styles.selectedLabel, { color: theme.foreground }]}>Selected item retained outside the current task list</Text>
      <TaskRow row={projection.selectedOutsideFilter} depth={0} selected theme={theme} onSelect={onSelect}
        rowRef={instance => registerRow(projection.selectedOutsideFilter!.id, instance)} />
    </View> : null}
    <FlatList<OperationRow>
      ref={list}
      testID="overview-task-list"
      accessibilityRole="list"
      accessibilityLabel={`Task list: ${filterLabel(projection.filter)}. Use up and down arrows to move between agents.`}
      style={styles.taskScroller}
      contentContainerStyle={rows.length === 0 ? styles.emptyList : styles.taskListContent}
      data={rows}
      extraData={{ selectedId, activeIndex, theme }}
      keyExtractor={row => row.id}
      initialNumToRender={16}
      maxToRenderPerBatch={12}
      windowSize={7}
      removeClippedSubviews={false}
      keyboardShouldPersistTaps="handled"
      onScroll={() => {
        if (!restoreRequest.current || !restoreScrolling.current || restoreNeedsIndexRetry.current) return;
        restoreScrolled.current = true;
        scheduleRestoreCheck(0);
      }}
      onScrollToIndexFailed={info => {
        const restoring = !!restoreRequest.current && restoreScrolling.current;
        const anchor = restoring ? restoreRequest.current?.listAnchor : undefined;
        const relativeOffset = anchor?.offsetPx ?? 96;
        if (restoring && restoreFailures.current < 2) {
          restoreFailures.current += 1;
          restoreScrolling.current = false;
          restoreScrolled.current = false;
          restoreNeedsIndexRetry.current = true;
        }
        list.current?.scrollToOffset({
          offset: Math.max(0, info.averageItemLength * info.index - relativeOffset), animated: false,
        });
        if (restoreNeedsIndexRetry.current) scheduleIndexRetry();
        else if (restoreRequest.current && !restoreTimer.current) scheduleRestoreCheck();
      }}
      getItemLayout={(data, index) => {
        const gap = 8;
        const fallback = 136;
        let offset = 0;
        for (let itemIndex = 0; itemIndex < index; itemIndex += 1) {
          const row = data?.[itemIndex];
          offset += (row ? rowHeights.current.get(row.id) : undefined) ?? fallback;
          offset += gap;
        }
        const row = data?.[index];
        const length = ((row ? rowHeights.current.get(row.id) : undefined) ?? fallback) + gap;
        return { length, offset, index };
      }}
      renderItem={({ item, index }) => <TaskRow row={item} depth={depths.get(item.id) ?? 0}
        selected={selectedId === item.id} theme={theme} onSelect={onSelect}
        rowRef={instance => registerRow(item.id, instance)}
        tabIndex={index === activeIndex ? 0 : -1}
        onFocus={() => setActiveIndex(index)}
        onKeyDown={event => rowKeyDown(index, event)}
        onLayout={event => rowLayout(item, event)} />}
      ListEmptyComponent={<EmptyTasks filter={projection.filter} coverageComplete={projection.coverage.complete}
        theme={theme} onReset={() => onTaskFilter("all")} />}
    />
  </View>;
}

const ProjectCard = memo(function ProjectCard({ project, selected, theme, onNavigate }: {
  project: OperationProject;
  selected: boolean;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
}) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const emphasis = theme.selection ?? theme.accent;
  return <Pressable testID={`overview-project-card:${project.id}`} nativeID={`overview-scope-${project.id}`}
    accessibilityRole="button" accessibilityLabel={project.accessibleSummary} accessibilityState={{ selected }}
    onPress={() => onNavigate(project.scope)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.card, {
      borderColor: focused ? emphasis : selected ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : theme.surface,
    }]}>
    <View style={styles.cardTitleRow}>
      {project.iconUrl ? <Image source={{ uri: project.iconUrl }} accessible={false} style={styles.projectIcon} /> : null}
      <Text selectable style={[styles.cardTitle, { color: theme.foreground }]}>{project.name}</Text>
    </View>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>{project.hostAndWorkspaceSummary}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>{knownAgentsLabel(project.counts)}</Text>
    <Text selectable style={[styles.cardStatus, { color: theme.foreground }]}>{project.statusSummary}</Text>
    <Text selectable style={[styles.coverage, { color: project.coverage.complete ? theme.muted : theme.waiting }]}>{project.coverageLabel}</Text>
  </Pressable>;
});

const WorkspaceCard = memo(function WorkspaceCard({ workspace, selected, theme, onNavigate }: {
  workspace: OperationWorkspace;
  selected: boolean;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
}) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const emphasis = theme.selection ?? theme.accent;
  return <Pressable testID={`overview-workspace-card:${workspace.id}`} nativeID={`overview-scope-${workspace.id}`}
    accessibilityRole="button" accessibilityLabel={workspace.accessibleSummary} accessibilityState={{ selected }}
    onPress={() => onNavigate(workspace.scope)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.card, {
      borderColor: focused ? emphasis : selected ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : theme.surface,
    }]}>
    <Text selectable style={[styles.cardTitle, { color: theme.foreground }]}>{workspace.name}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>Host: {workspace.hostLabel}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>{workspace.projectName}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>{knownAgentsLabel(workspace.counts)}</Text>
    <Text selectable style={[styles.cardStatus, { color: theme.foreground }]}>{workspace.statusSummary}</Text>
    <Text selectable style={[styles.coverage, { color: workspace.coverage.complete ? theme.muted : theme.waiting }]}>{workspace.coverageLabel}</Text>
  </Pressable>;
});

const FleetCards = memo(function FleetCards({ projects, scope, theme, onNavigate }: {
  projects: readonly OperationProject[];
  scope: OverviewScope;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
}) {
  const [width, setWidth] = useState(0);
  const columns = width >= 960 ? 3 : width >= 560 ? 2 : 1;
  return <ScrollView testID="overview-project-cards" style={styles.cardsScroller}
    onLayout={event => setWidth(event.nativeEvent.layout.width)}
    contentContainerStyle={styles.cardsContent}>
    <View nativeID="overview-scope-fleet" tabIndex={-1} style={styles.contextHeading}>
      <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>Fleet</Text>
      <Text style={[styles.sectionMeta, { color: theme.muted }]}>Logical projects retain their context when the task filter changes.</Text>
    </View>
    <View style={styles.cardGrid}>
      {projects.map(project => <View key={project.id} style={{ width: `${100 / columns}%` as `${number}%`, padding: 6 }}>
        <ProjectCard project={project} selected={sameScope(scope, project.scope)} theme={theme} onNavigate={onNavigate} />
      </View>)}
    </View>
    {projects.length === 0 ? <Text style={[styles.emptyDetail, { color: theme.muted }]}>No known project cards in the selected catalogue.</Text> : null}
  </ScrollView>;
});

function ProjectWorkspaces({ project, projection, scope, theme, onNavigate }: {
  project: OperationProject;
  projection: OperationsProjection;
  scope: OverviewScope;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
}) {
  const byId = useMemo(() => new Map(projection.workspaces.map(workspace => [workspace.id, workspace])), [projection.workspaces]);
  const [width, setWidth] = useState(0);
  const columns = width >= 720 ? 2 : 1;
  return <ScrollView testID="overview-workspace-cards" style={styles.cardsScroller}
    onLayout={event => setWidth(event.nativeEvent.layout.width)} contentContainerStyle={styles.cardsContent}>
    <View nativeID={`overview-scope-${project.id}`} tabIndex={-1} style={styles.contextHeading}>
      <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>{project.name}</Text>
      <Text selectable style={[styles.sectionMeta, { color: theme.muted }]}>{project.hostAndWorkspaceSummary}</Text>
      <Text selectable style={[styles.cardStatus, { color: theme.foreground }]}>{project.statusSummary}</Text>
      <Text selectable style={[styles.coverage, { color: project.coverage.complete ? theme.muted : theme.waiting }]}>{project.coverageLabel}</Text>
    </View>
    {project.kind === "logical-project" ? <View style={styles.members}>
      <Text style={[styles.memberHeading, { color: theme.foreground }]}>Selected project members</Text>
      {project.members.map(member => <Text key={member.id} selectable style={[styles.member, { color: theme.muted }]}>
        {member.hostLabel} · {member.name}{member.issue ? ` · ${member.issue}` : ` · ${member.workspaceCount} known ${member.workspaceCount === 1 ? "workspace" : "workspaces"}`}
      </Text>)}
    </View> : null}
    <Text accessibilityRole="header" style={[styles.workspaceHeading, { color: theme.foreground }]}>Workspaces</Text>
    <View style={styles.cardGrid}>
      {project.workspaceIds.map(id => {
        const workspace = byId.get(id);
        return workspace ? <View key={id} style={{ width: `${100 / columns}%` as `${number}%`, padding: 6 }}>
          <WorkspaceCard workspace={workspace} selected={sameScope(scope, workspace.scope)} theme={theme} onNavigate={onNavigate} />
        </View> : null;
      })}
    </View>
    {project.workspaceIds.length === 0 ? <Text style={[styles.emptyDetail, { color: theme.muted }]}>No known workspaces. Coverage describes whether this is a confirmed empty project.</Text> : null}
  </ScrollView>;
}

function WorkspaceContext({ workspace, theme, onRelationships }: {
  workspace: OperationWorkspace;
  theme: OverviewTheme;
  onRelationships(): void;
}) {
  return <View nativeID={`overview-scope-${workspace.id}`} tabIndex={-1}
    style={[styles.workspaceContext, { backgroundColor: theme.surface, borderColor: theme.border }]}>
    <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>{workspace.name}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>Host: {workspace.hostLabel}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>Project: {workspace.projectName}</Text>
    <Text selectable style={[styles.cardStatus, { color: theme.foreground }]}>{workspace.statusSummary}</Text>
    <Text selectable style={[styles.coverage, { color: workspace.coverage.complete ? theme.muted : theme.waiting }]}>{workspace.coverageLabel}</Text>
    <ActionButton label="Show focused relationships" testID="overview-relationships" theme={theme} onPress={onRelationships} />
  </View>;
}

/** Readable, read-only fleet/project/workspace surfaces over the operational projection. */
export function OperationalView({
  model, presentation, theme, onNavigate, onSelect, onTaskFilter, onPane, onRelationships,
  restoration, onRestored, rowOrder,
}: OperationalViewProps) {
  const [width, setWidth] = useState(640);
  const compact = width < 760;
  const localOrder = useRef(new Map<string, readonly string[]>());
  const order = rowOrder ?? localOrder.current;
  const orderKey = `${presentation.hostFilter ?? "all"}:${JSON.stringify(presentation.projectFilter)}:${scopeKey(presentation.scope)}:${presentation.taskFilter}`;
  const catalogueProjection = useMemo(() => {
    const previousIds = order.get(orderKey);
    return buildOperations(model, presentation.scope, presentation.taskFilter, null, previousIds);
  }, [model.hosts, model.projects, model.workspaces, model.nodes, model.edges,
    presentation.scope, presentation.taskFilter, orderKey, order]);
  const projection = useMemo(() => selectOperations(catalogueProjection, presentation.selectedId),
    [catalogueProjection, presentation.selectedId]);
  useEffect(() => {
    order.delete(orderKey);
    order.set(orderKey, projection.rows.map(row => row.id));
    while (order.size > 20) order.delete(order.keys().next().value!);
  }, [order, orderKey, projection.rows]);

  const depths = useMemo(() => hierarchyDepths(model.nodes), [model.nodes]);
  const taskList = <TaskList key={orderKey} projection={projection} depths={depths} theme={theme}
    selectedId={presentation.selectedId} onSelect={onSelect} onTaskFilter={onTaskFilter}
    restoration={restoration} onRestored={onRestored} compact={compact} />;
  const selectedProject = presentation.scope && presentation.scope.kind !== "workspace"
    ? projection.projects.find(project => sameScope(presentation.scope, project.scope))
    : undefined;
  const selectedWorkspace = presentation.scope?.kind === "workspace"
    ? projection.workspaces.find(workspace => workspace.id === presentation.scope?.id)
    : undefined;

  let content;
  if (!presentation.scope) {
    content = <FleetCards projects={projection.projects} scope={presentation.scope} theme={theme} onNavigate={onNavigate} />;
  } else if (selectedProject) {
    content = <ProjectWorkspaces project={selectedProject} projection={projection} scope={presentation.scope}
      theme={theme} onNavigate={onNavigate} />;
  } else if (selectedWorkspace) {
    content = <ScrollView style={styles.cardsScroller} contentContainerStyle={styles.cardsContent}>
      <WorkspaceContext workspace={selectedWorkspace} theme={theme} onRelationships={onRelationships} />
    </ScrollView>;
  } else {
    content = <View style={styles.unavailableScope}>
      <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>Scope currently unavailable</Text>
      <Text style={[styles.emptyDetail, { color: theme.muted }]}>Known data is retained while host coverage is incomplete. Use Back or Fleet to choose another scope.</Text>
    </View>;
  }

  return <View testID="overview-operational" onLayout={event => setWidth(event.nativeEvent.layout.width)}
    style={[styles.root, { backgroundColor: theme.background }]}>
    {compact ? <View accessibilityLabel="Overview panels" style={styles.paneSwitch}>
      <ActionButton label="Tasks" testID="overview-pane:tasks" theme={theme}
        selected={presentation.pane === "tasks"} onPress={() => onPane("tasks")} />
      <ActionButton label={!presentation.scope ? "Projects" : selectedWorkspace ? "Workspace details" : "Workspaces"}
        testID="overview-pane:context" theme={theme} selected={presentation.pane === "context"} onPress={() => onPane("context")} />
    </View> : null}
    <View style={[styles.content, compact ? styles.contentCompact : styles.contentWide]}>
      {/* Keep the virtual list mounted when an inspector changes the available
          width. Replacing this subtree discards its scroll and focused row. */}
      <View style={[styles.compactPanel, compact && presentation.pane !== "context" && styles.hidden]}>{content}</View>
      <View style={[compact ? styles.compactPanel : styles.wideTaskPanel, compact && presentation.pane !== "tasks" && styles.hidden]}>{taskList}</View>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minWidth: 0, minHeight: 0 },
  content: { flex: 1, minWidth: 0, minHeight: 0 },
  contentWide: { flexDirection: "row", alignItems: "stretch" },
  contentCompact: { flexDirection: "column" },
  compactPanel: { flex: 1, minWidth: 0, minHeight: 0 },
  hidden: { display: "none" },
  paneSwitch: { flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingTop: 8, flexShrink: 0 },
  cardsScroller: { flex: 1, minWidth: 0, minHeight: 0 },
  cardsContent: { padding: 12, gap: 8 },
  contextHeading: { gap: 5, paddingHorizontal: 6, paddingVertical: 8 },
  contextTitle: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  cardGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -6 },
  card: { minHeight: 132, borderWidth: 1, borderRadius: 12, padding: 16, gap: 8 },
  cardTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  projectIcon: { width: 30, height: 30, borderRadius: 8, flexShrink: 0 },
  cardTitle: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  cardMeta: { fontSize: 13, lineHeight: 18 },
  cardStatus: { fontSize: 14, lineHeight: 20 },
  coverage: { fontSize: 12, lineHeight: 17 },
  members: { gap: 5, paddingHorizontal: 6, paddingVertical: 8 },
  memberHeading: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  member: { fontSize: 12, lineHeight: 17 },
  workspaceHeading: { fontSize: 15, lineHeight: 21, fontWeight: "600", paddingHorizontal: 6, paddingTop: 8 },
  workspaceContext: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 10 },
  taskPanel: { minWidth: 0, minHeight: 0, padding: 12, gap: 10 },
  wideTaskPanel: { width: 380, flexShrink: 0, minHeight: 0 },
  taskPanelWide: { flex: 1, minHeight: 0 },
  taskPanelCompact: { flex: 1 },
  filterScroller: { flexGrow: 0, flexShrink: 0, minHeight: 44 },
  filterRow: { flexDirection: "row", gap: 6 },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 6, flexShrink: 0 },
  action: { minWidth: 44, minHeight: 44, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, alignItems: "center", justifyContent: "center" },
  filterAction: { paddingHorizontal: 10, flexGrow: 1 },
  actionText: { fontSize: 14, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  taskHeading: { flexShrink: 0, gap: 3 },
  sectionTitle: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  sectionMeta: { fontSize: 12, lineHeight: 17 },
  selectedStrip: { flexShrink: 0, borderWidth: 1, borderRadius: 10, padding: 8, gap: 6 },
  selectedLabel: { fontSize: 12, lineHeight: 17, fontWeight: "600" },
  taskScroller: { flex: 1, minHeight: 0 },
  taskListContent: { gap: 8, paddingBottom: 12 },
  emptyList: { flexGrow: 1 },
  taskRow: { minHeight: 88, borderWidth: 1, borderRadius: 10, padding: 12, gap: 5 },
  taskTitleRow: { flexDirection: "row", alignItems: "flex-start", flexWrap: "wrap", gap: 8 },
  taskTitle: { flex: 1, minWidth: 160, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  taskKind: { flexShrink: 0, fontSize: 12, lineHeight: 20 },
  taskStatus: { fontSize: 14, lineHeight: 20 },
  taskMeta: { fontSize: 12, lineHeight: 17 },
  taskRelationship: { fontSize: 12, lineHeight: 17 },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  badge: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, fontSize: 12, lineHeight: 17 },
  emptyTasks: { alignItems: "flex-start", gap: 10, paddingVertical: 12 },
  emptyTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  emptyDetail: { fontSize: 12, lineHeight: 17 },
  unavailableScope: { flex: 1, padding: 24, gap: 8 },
});
