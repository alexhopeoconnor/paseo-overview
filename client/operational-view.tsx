import { Children, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  FlatList, Image, Pressable, ScrollView, StyleSheet, Text, View,
  type LayoutChangeEvent,
} from "react-native";
import type { OverviewModel, OverviewNode } from "../shared/model";
import type {
  OverviewPresentation, OverviewScope, TaskFilter,
} from "../shared/presentation";
import type { OverviewTheme } from "../shared/renderer";
import {
  buildOperations,
  operationFilterCount,
  selectOperations,
  type OperationCounts,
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
  /** Screen-owned, bounded session order survives scope and renderer switches. */
  rowOrder?: Map<string, readonly string[]>;
  restoration?: OverviewPresentation["restore"];
  onRestored?(): void;
}

const filterNames: Readonly<Record<TaskFilter, string>> = {
  all: "All statuses",
  errors: "Errors",
  "needs-input": "Needs input",
  working: "Working",
  unread: "Unread",
  waiting: "Waiting",
};
const scopeKey = (scope: OverviewScope): string => scope ? `${scope.kind}:${scope.id}` : "projects";
const sameScope = (left: OverviewScope, right: OverviewScope): boolean =>
  left?.kind === right?.kind && left?.id === right?.id;
const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

function agentTotal(counts: OperationCounts, complete: boolean): string {
  if (!counts.nodes) return complete ? "No agents" : "Agent total unavailable";
  return plural(counts.nodes, "agent");
}

function activitySummary(counts: OperationCounts, summary: string): string {
  if (!counts.nodes) return "";
  return summary
    .replace("No active work observed", "")
    .replace(/^ · /, "");
}

function compactCoverage(coverage: OperationsProjection["coverage"]): string {
  if (coverage.complete) return "";
  const labels: string[] = [];
  for (const issue of coverage.issues) {
    if (issue === "Native roster unknown" || issue === "Native roster not loaded" || issue === "Native roster not current") {
      if (!labels.includes("Roster coverage incomplete")) labels.push("Roster coverage incomplete");
    } else if (issue === "Native roster last known") {
      if (!labels.includes("Roster last known")) labels.push("Roster last known");
    } else if (issue === "Native roster updating") {
      if (!labels.includes("Roster updating")) labels.push("Roster updating");
    } else if (!labels.includes(issue)) labels.push(issue);
  }
  return labels.join(" · ");
}

function activityColour(counts: OperationCounts, theme: OverviewTheme): string {
  if (counts.errors) return theme.error;
  if (counts.needsInput) return theme.waiting;
  if (counts.working || counts.waiting) return theme.working;
  if (counts.unread) return theme.accent;
  return theme.muted;
}

function cardColumns(width: number): number {
  const minCardWidth = 240;
  const gap = 12;
  const sidePadding = 16;
  return Math.max(1, Math.min(4,
    Math.floor((width - 2 * sidePadding + gap) / (minCardWidth + gap))));
}

function projectOwnership(project: OperationProject): string {
  const workspaces = plural(project.workspaceCount, "workspace");
  if (project.hostCount === 1) return `${project.hostLabels[0] ?? "1 host"} · ${workspaces}`;
  return `${plural(project.hostCount, "host")} · ${workspaces}`;
}

function projectAccessibility(project: OperationProject, activity: string): string {
  const hosts = project.hostLabels.join(", ");
  return [
    project.name,
    `${projectOwnership(project)}${project.hostCount > 1 && hosts ? ` · ${hosts}` : ""}`,
    agentTotal(project.counts, project.coverage.complete),
    activity,
    project.coverage.complete ? "" : project.coverageLabel,
  ].filter(Boolean).join(". ");
}

function workspaceAccessibility(workspace: OperationWorkspace, activity: string): string {
  return [
    workspace.name,
    `Host: ${workspace.hostLabel}`,
    workspace.projectName,
    agentTotal(workspace.counts, workspace.coverage.complete),
    activity,
    workspace.coverage.complete ? "" : workspace.coverageLabel,
  ].filter(Boolean).join(". ");
}

type KeyEvent = { key?: string; preventDefault?(): void };
type RowRef = (instance: View | null) => void;

interface ActionButtonProps {
  label: string;
  testID: string;
  theme: OverviewTheme;
  onPress(): void;
}

function ActionButton({ label, testID, theme, onPress }: ActionButtonProps) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const emphasis = theme.selection ?? theme.accent;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label}
    tabIndex={0} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.action, {
      borderColor: focused ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : theme.surface,
    }]}>
    <Text style={[styles.actionText, { color: emphasis }]}>{label}</Text>
  </Pressable>;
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

function AgentRow({ row, depth, selected, theme, onSelect, rowRef, tabIndex = 0, onFocus, onKeyDown, onLayout }: {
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
  ].filter(Boolean).join(" · ");
  const secondary = [
    `Host: ${row.hostLabel}`,
    location,
    row.kind === "provider-subagent" ? "Native subagent" : "",
  ].filter(Boolean).join(" · ");
  const keyboardProps = onKeyDown ? { onKeyDown } : undefined;
  return <Pressable ref={rowRef} testID={`overview-agent:${row.id}`} nativeID={`overview-agent-${row.id}`}
    accessibilityRole="button" accessibilityState={{ selected }} tabIndex={tabIndex}
    accessibilityLabel={`${row.label}. ${row.statusLabel}. ${secondary}.${relationship ? ` ${relationship}` : ""}${row.rosterIssue ? `. ${row.rosterIssue}` : ""}`}
    onPress={() => onSelect(row.id)} onLayout={onLayout} {...keyboardProps}
    onFocus={() => { setFocused(true); onFocus?.(); }} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.agentRow, {
      marginLeft: Math.min(depth, 6) * 14,
      borderColor: focused ? emphasis : selected ? emphasis : theme.border,
      backgroundColor: pressed || selected ? theme.background : theme.surface,
    }]}>
    <View style={styles.agentTitleRow}>
      {depth > 0 ? <Text accessible={false} style={[styles.hierarchyMark, { color: theme.muted }]}>↳</Text> : null}
      <Text selectable numberOfLines={2} style={[styles.agentTitle, { color: theme.foreground }]}>{row.label}</Text>
      <Text selectable numberOfLines={2} style={[styles.agentStatus, { color: statusColour(row.node, theme) }]}>{row.statusLabel}</Text>
    </View>
    <Text selectable numberOfLines={2} style={[styles.agentMeta, { color: theme.muted }]}>{secondary}</Text>
    {relationship ? <Text selectable numberOfLines={2} style={[styles.agentRelationship, { color: theme.muted }]}>{relationship}</Text> : null}
  </Pressable>;
}

function EmptyAgents({ filter, coverageComplete, emptyLabel, theme, onReset }: {
  filter: TaskFilter;
  coverageComplete: boolean;
  emptyLabel: string;
  theme: OverviewTheme;
  onReset(): void;
}) {
  const filtered = filter !== "all";
  return <View style={styles.emptyAgents}>
    <Text style={[styles.emptyTitle, { color: theme.foreground }]}>
      {filtered ? `No agents match ${filterNames[filter].toLowerCase()}` : coverageComplete ? emptyLabel : "Agent total unavailable"}
    </Text>
    {!filtered && !coverageComplete ? <Text style={[styles.emptyDetail, { color: theme.muted }]}>Coverage is incomplete; zero is not confirmed.</Text> : null}
    {filtered ? <ActionButton label="Clear status filter" testID="overview-clear-status-filter-empty" theme={theme} onPress={onReset} /> : null}
  </View>;
}

function AgentList({ listLabel, contextLabel, emptyLabel, outsideLabel, header, rowData, knownTotal, workspaceLessOnly, projection, depths, theme, selectedId, onSelect, onTaskFilter, restoration, onRestored }: {
  listLabel: string;
  contextLabel: string;
  emptyLabel: string;
  outsideLabel: string;
  header?: ReactNode;
  rowData?: readonly OperationRow[];
  knownTotal?: number;
  workspaceLessOnly?: boolean;
  projection: OperationsProjection;
  depths: ReadonlyMap<string, number>;
  theme: OverviewTheme;
  selectedId: string | null;
  onSelect(id: string): void;
  onTaskFilter(filter: TaskFilter): void;
  restoration?: OverviewPresentation["restore"];
  onRestored?(): void;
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
  const rows = rowData ?? projection.rows;
  const selectedOutsideFilter = workspaceLessOnly && projection.selectedOutsideFilter?.workspaceId
    ? null : projection.selectedOutsideFilter;
  const total = knownTotal ?? projection.counts.nodes;
  const filtered = projection.filter !== "all";
  const coverage = compactCoverage(projection.coverage);
  const countLabel = filtered
    ? total
      ? `${rows.length} of ${total} known agents`
      : projection.coverage.complete
        ? `${rows.length} of 0 agents`
        : `${rows.length} matching · total unavailable`
    : total ? plural(total, "agent") : projection.coverage.complete ? "No agents" : "Agent total unavailable";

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
      const exists = rows.some(row => row.id === id) || selectedOutsideFilter?.id === id;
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

  return <View style={styles.agentPanel}>
    <FlatList<OperationRow>
      ref={list}
      testID="overview-task-list"
      accessibilityRole="list"
      accessibilityLabel={`${listLabel} in ${contextLabel}. Use up and down arrows to move between agents.`}
      style={styles.agentScroller}
      contentContainerStyle={rows.length === 0 ? styles.emptyList : styles.agentListContent}
      data={rows}
      ListHeaderComponent={<View style={styles.agentHeaderContent}>
        {header}
        <View nativeID="overview-task-heading" tabIndex={-1} style={styles.agentHeading}>
          <View style={styles.agentHeadingRow}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.foreground }]}>{listLabel}</Text>
            <Text style={[styles.sectionMeta, { color: theme.muted }]}>{countLabel}</Text>
          </View>
          {coverage ? <Text accessibilityLabel={projection.coverageLabel}
            style={[styles.coverage, { color: theme.waiting }]}>{coverage}</Text> : null}
        </View>
        {selectedOutsideFilter ? <View style={[styles.selectedStrip, { borderColor: theme.selection ?? theme.accent }]}>
          <View style={styles.selectedHeadingRow}>
            <Text style={[styles.selectedLabel, { color: theme.foreground }]}>
              {filtered ? "Selected agent is excluded by this filter" : outsideLabel}
            </Text>
            {filtered ? <ActionButton label="Clear status filter" testID="overview-clear-status-filter"
              theme={theme} onPress={() => onTaskFilter("all")} /> : null}
          </View>
          <AgentRow row={selectedOutsideFilter} depth={0} selected theme={theme} onSelect={onSelect}
            rowRef={instance => registerRow(selectedOutsideFilter.id, instance)} />
        </View> : null}
      </View>}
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
        const fallback = 96;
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
      renderItem={({ item, index }) => <AgentRow row={item} depth={depths.get(item.id) ?? 0}
        selected={selectedId === item.id} theme={theme} onSelect={onSelect}
        rowRef={instance => registerRow(item.id, instance)}
        tabIndex={index === activeIndex ? 0 : -1}
        onFocus={() => setActiveIndex(index)}
        onKeyDown={event => rowKeyDown(index, event)}
        onLayout={event => rowLayout(item, event)} />}
      ListEmptyComponent={<EmptyAgents filter={projection.filter} coverageComplete={projection.coverage.complete}
        emptyLabel={emptyLabel} theme={theme} onReset={() => onTaskFilter("all")} />}
    />
  </View>;
}

function ProjectIcon({ name, iconUrl, theme }: {
  name: string;
  iconUrl?: string;
  theme: OverviewTheme;
}) {
  if (iconUrl) return <Image source={{ uri: iconUrl }} accessible={false} style={styles.projectIcon} />;
  return <View accessible={false} style={[styles.projectIconFallback, {
    backgroundColor: theme.background, borderColor: theme.border,
  }]}>
    <Text style={[styles.projectIconLetter, { color: theme.accent }]}>{name.trim().slice(0, 1).toUpperCase() || "·"}</Text>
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
  const activity = activitySummary(project.counts, project.statusSummary);
  const coverage = compactCoverage(project.coverage);
  return <Pressable testID={`overview-project-card:${project.id}`} nativeID={`overview-scope-${project.id}`}
    accessibilityRole="button" accessibilityLabel={projectAccessibility(project, activity)} accessibilityState={{ selected }}
    onPress={() => onNavigate(project.scope)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.card, {
      borderColor: focused || selected ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : theme.surface,
    }]}>
    <View style={styles.cardTitleRow}>
      <ProjectIcon name={project.name} iconUrl={project.iconUrl} theme={theme} />
      <Text selectable numberOfLines={2} style={[styles.cardTitle, { color: theme.foreground }]}>{project.name}</Text>
    </View>
    <Text selectable numberOfLines={2} style={[styles.cardMeta, { color: theme.muted }]}>{projectOwnership(project)}</Text>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>{agentTotal(project.counts, project.coverage.complete)}</Text>
    {activity ? <Text selectable numberOfLines={2}
      style={[styles.cardStatus, { color: activityColour(project.counts, theme) }]}>{activity}</Text> : null}
    {coverage ? <Text selectable numberOfLines={2} accessibilityLabel={project.coverageLabel}
      style={[styles.coverage, { color: theme.waiting }]}>{coverage}</Text> : null}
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
  const activity = activitySummary(workspace.counts, workspace.statusSummary);
  const coverage = compactCoverage(workspace.coverage);
  return <Pressable testID={`overview-workspace-card:${workspace.id}`} nativeID={`overview-scope-${workspace.id}`}
    accessibilityRole="button" accessibilityLabel={workspaceAccessibility(workspace, activity)} accessibilityState={{ selected }}
    onPress={() => onNavigate(workspace.scope)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.card, {
      borderColor: focused || selected ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : theme.surface,
    }]}>
    <View style={styles.cardTitleRow}>
      <ProjectIcon name={workspace.name} iconUrl={workspace.iconUrl} theme={theme} />
      <Text selectable numberOfLines={2} style={[styles.cardTitle, { color: theme.foreground }]}>{workspace.name}</Text>
    </View>
    <Text selectable style={[styles.cardMeta, { color: theme.muted }]}>{agentTotal(workspace.counts, workspace.coverage.complete)}</Text>
    {activity ? <Text selectable numberOfLines={2}
      style={[styles.cardStatus, { color: activityColour(workspace.counts, theme) }]}>{activity}</Text> : null}
    {coverage ? <Text selectable numberOfLines={2} accessibilityLabel={workspace.coverageLabel}
      style={[styles.coverage, { color: theme.waiting }]}>{coverage}</Text> : null}
  </Pressable>;
});

function CardGrid({ children, width }: {
  children: ReactNode;
  width: number;
}) {
  const columns = cardColumns(width);
  const items = Children.toArray(children);
  return <View style={styles.cardGrid}>
    {items.map((child, index) => <View key={index} style={{ width: `${100 / columns}%` as `${number}%`, padding: 6 }}>{child}</View>)}
  </View>;
}

const ProjectGrid = memo(function ProjectGrid({ projects, filter, scope, theme, onNavigate, onTaskFilter }: {
  projects: readonly OperationProject[];
  filter: TaskFilter;
  scope: OverviewScope;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
  onTaskFilter(filter: TaskFilter): void;
}) {
  const [width, setWidth] = useState(0);
  const visible = filter === "all" ? projects
    : projects.filter(project => operationFilterCount(project.counts, filter) > 0);
  const projectCount = projects.filter(project => project.kind !== "unassigned").length;
  const unassignedCount = projects.length - projectCount;
  const visibleProjectCount = visible.filter(project => project.kind !== "unassigned").length;
  const visibleUnassignedCount = visible.length - visibleProjectCount;
  const countLabel = filter === "all"
    ? `${plural(projectCount, "project")}${unassignedCount ? ` · ${plural(unassignedCount, "Unassigned area")}` : ""}`
    : `${visibleProjectCount} of ${projectCount} projects match${unassignedCount ? ` · ${visibleUnassignedCount} of ${unassignedCount} Unassigned areas match` : ""}`;
  return <ScrollView testID="overview-project-cards" style={styles.cardsScroller}
    onLayout={event => setWidth(event.nativeEvent.layout.width)}
    contentContainerStyle={styles.cardsContent}>
    <View nativeID="overview-scope-projects" tabIndex={-1} style={styles.contextHeading}>
      <View style={styles.contextTitleRow}>
        <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>Projects</Text>
        <Text style={[styles.sectionMeta, { color: theme.muted }]}>{countLabel}</Text>
      </View>
    </View>
    <CardGrid width={width}>
      {visible.map(project => <ProjectCard key={project.id} project={project}
        selected={sameScope(scope, project.scope)} theme={theme} onNavigate={onNavigate} />)}
    </CardGrid>
    {!visible.length ? <View style={styles.emptyCatalogue}>
      <Text style={[styles.emptyTitle, { color: theme.foreground }]}>
        {filter === "all" ? "No projects in this catalogue" : `No projects match ${filterNames[filter].toLowerCase()}`}
      </Text>
      {filter !== "all" ? <ActionButton label="Clear status filter" testID="overview-clear-status-filter"
        theme={theme} onPress={() => onTaskFilter("all")} /> : null}
    </View> : null}
  </ScrollView>;
});

interface HostWorkspaces {
  hostId: string;
  hostLabel: string;
  memberNames: readonly string[];
  workspaces: readonly OperationWorkspace[];
}

function ProjectCatalogue({ project, projection, scope, theme, onNavigate, onTaskFilter, width }: {
  project: OperationProject;
  projection: OperationsProjection;
  scope: OverviewScope;
  theme: OverviewTheme;
  onNavigate(scope: OverviewScope): void;
  onTaskFilter(filter: TaskFilter): void;
  width: number;
}) {
  const filter = projection.filter;
  const byId = useMemo(() => new Map(projection.workspaces.map(workspace => [workspace.id, workspace])), [projection.workspaces]);
  const workspaces = project.workspaceIds.map(id => byId.get(id)).filter((workspace): workspace is OperationWorkspace => !!workspace);
  const visible = filter === "all" ? workspaces
    : workspaces.filter(workspace => operationFilterCount(workspace.counts, filter) > 0);
  const hosts: HostWorkspaces[] = useMemo(() => {
    const groups = new Map<string, { hostLabel: string; memberNames: string[]; workspaces: OperationWorkspace[] }>();
    if (filter === "all") {
      for (const member of project.members) {
        const group = groups.get(member.hostId) ?? { hostLabel: member.hostLabel, memberNames: [], workspaces: [] };
        if (!group.memberNames.includes(member.name)) group.memberNames.push(member.name);
        groups.set(member.hostId, group);
      }
    }
    for (const workspace of visible) {
      const group = groups.get(workspace.hostId) ?? { hostLabel: workspace.hostLabel, memberNames: [], workspaces: [] };
      group.workspaces.push(workspace);
      groups.set(workspace.hostId, group);
    }
    return [...groups.entries()].map(([hostId, group]) => ({ hostId, ...group }))
      .sort((left, right) => left.hostLabel.localeCompare(right.hostLabel) || left.hostId.localeCompare(right.hostId));
  }, [filter, project.members, visible]);
  const coverage = compactCoverage(project.coverage);
  const activity = activitySummary(project.counts, project.statusSummary);
  return <>
    <View nativeID={`overview-scope-${project.id}`} tabIndex={-1} style={styles.contextHeading}>
      <Text style={[styles.ancestor, { color: theme.muted }]}>Projects</Text>
      <View style={styles.projectTitleRow}>
        <ProjectIcon name={project.name} iconUrl={project.iconUrl} theme={theme} />
        <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>{project.name}</Text>
      </View>
      <Text selectable style={[styles.sectionMeta, { color: theme.muted }]}>
        {filter === "all" ? plural(project.workspaceCount, "workspace") : `${visible.length} of ${project.workspaceCount} workspaces match`}
        {" · "}{agentTotal(project.counts, project.coverage.complete)}
      </Text>
      {activity ? <Text selectable style={[styles.cardStatus, { color: activityColour(project.counts, theme) }]}>{activity}</Text> : null}
      {coverage ? <Text selectable accessibilityLabel={project.coverageLabel}
        style={[styles.coverage, { color: theme.waiting }]}>{coverage}</Text> : null}
    </View>
    {hosts.map(host => <View key={host.hostId} style={styles.hostGroup}>
      <View style={styles.hostHeading}>
        <Text accessibilityRole="header" style={[styles.hostTitle, { color: theme.foreground }]}>{host.hostLabel}</Text>
        {host.memberNames.length ? <Text selectable style={[styles.sectionMeta, { color: theme.muted }]}>{host.memberNames.join(" · ")}</Text> : null}
      </View>
      {host.workspaces.length ? <CardGrid width={width}>
        {host.workspaces.map(workspace => <WorkspaceCard key={workspace.id} workspace={workspace}
          selected={sameScope(scope, workspace.scope)} theme={theme} onNavigate={onNavigate} />)}
      </CardGrid> : <Text style={[styles.emptyHost, { color: theme.muted }]}>
        {project.coverage.complete ? "No workspaces" : "Workspace total unavailable"}
      </Text>}
    </View>)}
    {!hosts.length ? <View style={styles.emptyCatalogue}>
      <Text style={[styles.emptyTitle, { color: theme.foreground }]}>
        {filter !== "all" ? `No workspaces match ${filterNames[filter].toLowerCase()}`
          : project.coverage.complete ? "No workspaces" : "Workspace total unavailable"}
      </Text>
      {filter !== "all" ? <ActionButton label="Clear status filter" testID="overview-clear-status-filter-workspaces"
        theme={theme} onPress={() => onTaskFilter("all")} /> : null}
    </View> : null}
  </>;
}

function ProjectWorkspaces({ project, projection, depths, scope, theme, selectedId, onNavigate, onSelect, onTaskFilter, restoration, onRestored, listKey }: {
  project: OperationProject;
  projection: OperationsProjection;
  depths: ReadonlyMap<string, number>;
  scope: OverviewScope;
  theme: OverviewTheme;
  selectedId: string | null;
  onNavigate(scope: OverviewScope): void;
  onSelect(id: string): void;
  onTaskFilter(filter: TaskFilter): void;
  restoration?: OverviewPresentation["restore"];
  onRestored?(): void;
  listKey: string;
}) {
  const [width, setWidth] = useState(0);
  const workspaceLess = [...projection.allRowsById.values()].filter(row =>
    !row.workspaceId && sameScope(row.projectScope, project.scope));
  const catalogue = <ProjectCatalogue project={project} projection={projection} scope={scope}
    theme={theme} onNavigate={onNavigate} onTaskFilter={onTaskFilter} width={width} />;
  if (workspaceLess.length) {
    return <View testID="overview-workspace-cards" style={styles.cardsScroller}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <AgentList key={listKey} listLabel="Agents without a workspace" contextLabel={project.name}
        emptyLabel="No agents without a workspace" outsideLabel="Selected agent is outside this project"
        header={catalogue} rowData={projection.rows.filter(row => !row.workspaceId)} knownTotal={workspaceLess.length}
        workspaceLessOnly projection={projection} depths={depths} theme={theme} selectedId={selectedId}
        onSelect={onSelect} onTaskFilter={onTaskFilter} restoration={restoration} onRestored={onRestored} />
    </View>;
  }
  return <ScrollView testID="overview-workspace-cards" style={styles.cardsScroller}
    onLayout={event => setWidth(event.nativeEvent.layout.width)} contentContainerStyle={styles.cardsContent}>
    {catalogue}
  </ScrollView>;
}

function WorkspaceDetails({ workspace, projection, depths, theme, selectedId, onSelect, onTaskFilter, restoration, onRestored, listKey }: {
  workspace: OperationWorkspace;
  projection: OperationsProjection;
  depths: ReadonlyMap<string, number>;
  theme: OverviewTheme;
  selectedId: string | null;
  onSelect(id: string): void;
  onTaskFilter(filter: TaskFilter): void;
  restoration?: OverviewPresentation["restore"];
  onRestored?(): void;
  listKey: string;
}) {
  const activity = activitySummary(workspace.counts, workspace.statusSummary);
  return <View style={styles.workspacePage}>
    <View nativeID={`overview-scope-${workspace.id}`} tabIndex={-1}
      style={[styles.workspaceHeader, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <Text style={[styles.ancestor, { color: theme.muted }]}>Projects / {workspace.projectName}</Text>
      <View style={styles.projectTitleRow}>
        <ProjectIcon name={workspace.name} iconUrl={workspace.iconUrl} theme={theme} />
        <Text accessibilityRole="header" numberOfLines={2}
          style={[styles.contextTitle, { color: theme.foreground }]}>{workspace.name}</Text>
      </View>
      <Text selectable style={[styles.sectionMeta, { color: theme.muted }]}>Host: {workspace.hostLabel}</Text>
      {activity ? <Text selectable style={[styles.cardStatus, { color: activityColour(workspace.counts, theme) }]}>{activity}</Text> : null}
    </View>
    <AgentList key={listKey} listLabel="Agents" contextLabel={workspace.name}
      emptyLabel="No agents in this workspace" outsideLabel="Selected agent is outside this workspace"
      projection={projection} depths={depths} theme={theme}
      selectedId={selectedId} onSelect={onSelect} onTaskFilter={onTaskFilter}
      restoration={restoration} onRestored={onRestored} />
  </View>;
}

/** Full-width, read-only project, workspace and agent Cards over the operational projection. */
export function OperationalView({
  model, presentation, theme, onNavigate, onSelect, onTaskFilter,
  restoration, onRestored, rowOrder,
}: OperationalViewProps) {
  const localOrder = useRef(new Map<string, readonly string[]>());
  const order = rowOrder ?? localOrder.current;
  const listKey = `${presentation.hostFilter ?? "all"}:${JSON.stringify(presentation.projectFilter)}:${scopeKey(presentation.scope)}`;
  const orderKey = `${listKey}:${presentation.taskFilter}`;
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
  const selectedProject = presentation.scope && presentation.scope.kind !== "workspace"
    ? projection.projects.find(project => sameScope(presentation.scope, project.scope))
    : undefined;
  const selectedWorkspace = presentation.scope?.kind === "workspace"
    ? projection.workspaces.find(workspace => workspace.id === presentation.scope?.id)
    : undefined;
  const selectedProjectHasInlineAgents = !!selectedProject && [...projection.allRowsById.values()]
    .some(row => !row.workspaceId && sameScope(row.projectScope, selectedProject.scope));

  // Catalogue-only restoration targets are cards/headings. Scoped agent lists
  // consume their own requests so row focus and anchors survive representation changes.
  useEffect(() => {
    if (restoration && !selectedWorkspace && !selectedProjectHasInlineAgents) onRestored?.();
  }, [restoration, selectedWorkspace, selectedProjectHasInlineAgents, onRestored]);

  if (!presentation.scope) {
    return <View testID="overview-operational" style={[styles.root, { backgroundColor: theme.background }]}>
      <ProjectGrid projects={projection.projects} filter={projection.filter} scope={presentation.scope}
        theme={theme} onNavigate={onNavigate} onTaskFilter={onTaskFilter} />
    </View>;
  }
  if (selectedProject) {
    return <View testID="overview-operational" style={[styles.root, { backgroundColor: theme.background }]}>
      <ProjectWorkspaces project={selectedProject} projection={projection} depths={depths} scope={presentation.scope}
        theme={theme} selectedId={presentation.selectedId} onNavigate={onNavigate} onSelect={onSelect}
        onTaskFilter={onTaskFilter} restoration={restoration} onRestored={onRestored} listKey={listKey} />
    </View>;
  }
  if (selectedWorkspace) {
    return <View testID="overview-operational" style={[styles.root, { backgroundColor: theme.background }]}>
      <WorkspaceDetails workspace={selectedWorkspace} projection={projection} depths={depths} theme={theme}
        selectedId={presentation.selectedId} onSelect={onSelect} onTaskFilter={onTaskFilter}
        restoration={restoration} onRestored={onRestored} listKey={listKey} />
    </View>;
  }
  return <View testID="overview-operational" style={[styles.root, { backgroundColor: theme.background }]}>
    <View nativeID={`overview-scope-${presentation.scope.id}`} tabIndex={-1} style={styles.unavailableScope}>
      <Text accessibilityRole="header" style={[styles.contextTitle, { color: theme.foreground }]}>Scope unavailable</Text>
      <Text style={[styles.emptyDetail, { color: theme.muted }]}>This scope is not available in the current data.</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minWidth: 0, minHeight: 0 },
  cardsScroller: { flex: 1, minWidth: 0, minHeight: 0 },
  cardsContent: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 12 },
  contextHeading: { gap: 5, paddingHorizontal: 6, paddingVertical: 8 },
  contextTitleRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 8 },
  projectTitleRow: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 },
  ancestor: { fontSize: 12, lineHeight: 17, fontWeight: "600" },
  contextTitle: { flexShrink: 1, minWidth: 0, fontSize: 20, lineHeight: 26, fontWeight: "600" },
  cardGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -6 },
  card: { minHeight: 124, borderWidth: 1, borderRadius: 12, padding: 14, gap: 7 },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 },
  projectIcon: { width: 32, height: 32, borderRadius: 8, flexShrink: 0 },
  projectIconFallback: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, flexShrink: 0, alignItems: "center", justifyContent: "center" },
  projectIconLetter: { fontSize: 16, lineHeight: 20, fontWeight: "700" },
  cardTitle: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 21, fontWeight: "600" },
  cardMeta: { fontSize: 12, lineHeight: 17 },
  cardStatus: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  coverage: { fontSize: 12, lineHeight: 17 },
  hostGroup: { gap: 6 },
  hostHeading: { paddingHorizontal: 6, gap: 2 },
  hostTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  emptyHost: { paddingHorizontal: 6, paddingBottom: 8, fontSize: 12, lineHeight: 17 },
  emptyCatalogue: { alignItems: "flex-start", gap: 10, paddingHorizontal: 6, paddingVertical: 12 },
  workspacePage: { flex: 1, minWidth: 0, minHeight: 0 },
  workspaceHeader: { flexShrink: 0, borderBottomWidth: 1, paddingHorizontal: 16, paddingVertical: 12, gap: 5 },
  agentPanel: { flex: 1, minWidth: 0, minHeight: 0, paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  agentHeading: { flexShrink: 0, gap: 3 },
  agentHeadingRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 8 },
  sectionTitle: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  sectionMeta: { fontSize: 12, lineHeight: 17 },
  selectedStrip: { flexShrink: 0, borderWidth: 1, borderRadius: 10, padding: 8, gap: 8 },
  selectedHeadingRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 },
  selectedLabel: { fontSize: 12, lineHeight: 17, fontWeight: "600" },
  agentScroller: { flex: 1, minHeight: 0 },
  agentHeaderContent: { gap: 10, paddingBottom: 10 },
  agentListContent: { gap: 8, paddingBottom: 16 },
  emptyList: { flexGrow: 1 },
  agentRow: { minHeight: 78, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, gap: 5 },
  agentTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, minWidth: 0 },
  hierarchyMark: { flexShrink: 0, fontSize: 14, lineHeight: 20 },
  agentTitle: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  agentStatus: { flexShrink: 1, maxWidth: "50%", fontSize: 12, lineHeight: 17, textAlign: "right" },
  agentMeta: { fontSize: 12, lineHeight: 17 },
  agentRelationship: { fontSize: 12, lineHeight: 17 },
  emptyAgents: { alignItems: "flex-start", gap: 10, paddingVertical: 12 },
  emptyTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  emptyDetail: { fontSize: 12, lineHeight: 17 },
  action: { minWidth: 44, minHeight: 44, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, alignItems: "center", justifyContent: "center" },
  actionText: { fontSize: 14, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  unavailableScope: { flex: 1, padding: 24, gap: 8 },
});
