import { Modal } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { AgentTarget } from "../shared/renderer";
import type { OverviewModel, OverviewNode } from "../shared/model";
import type { OverviewTheme } from "../shared/renderer";
import { agentIdentity, agentRole } from "./identity";
import { buildOwnershipIndex } from "./normalize";
import { inactiveStatusCounts } from "./collapse";
import { statusLabel } from "./status";
import { semanticRoles } from "./visibility";

export interface GroupMembersProps {
  model: OverviewModel;
  theme: OverviewTheme;
  group: { id: string; memberIds: readonly string[] };
  onClose(): void;
  onShowNode(nodeId: string): void;
  onExpand(): void;
  onOpenAgent(target: AgentTarget): void;
}

const memberSearchLimit = 200;
type Focusable = { focus?(options?: { preventScroll?: boolean }): void };

/** A presentation surface only: it never selects a synthetic group as an agent. */
export function GroupMembers({ model, theme, group, onClose, onShowNode, onExpand, onOpenAgent }: GroupMembersProps) {
  const [query, setQuery] = useState("");
  const search = useRef<TextInput | null>(null);
  const agents = useMemo(() => new Map(model.nodes.map(node => [node.id, node])), [model.nodes]);
  const ownership = useMemo(() => buildOwnershipIndex(model), [model.projects, model.workspaces, model.nodes, model.edges]);
  const roles = useMemo(() => semanticRoles(model.nodes, ownership), [model.nodes, ownership]);
  const nodes = useMemo(() => group.memberIds.flatMap(id => {
    const node = agents.get(id);
    return node ? [node] : [];
  }).sort((left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id)), [agents, group.memberIds]);
  const counts = useMemo(() => inactiveStatusCounts(nodes, roles), [nodes, roles]);
  const unread = counts.unreadPrimaryCount + counts.unreadSubagentCount;
  const unreadLabel = [
    counts.unreadPrimaryCount ? `${counts.unreadPrimaryCount} unread primary` : "",
    counts.unreadSubagentCount ? `${counts.unreadSubagentCount} unread subagent` : "",
  ].filter(Boolean).join(" · ");
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => nodes.filter(node => !needle ||
    node.label.toLowerCase().includes(needle) || node.id.toLowerCase().includes(needle)).slice(0, memberSearchLimit), [needle, nodes]);
  const hostLabel = (hostId: string) => model.hosts.find(host => host.id === hostId)?.label ?? hostId;
  const connected = (hostId: string) => model.hosts.find(host => host.id === hostId)?.connection === "connected";

  useEffect(() => {
    // Native acceptance treats browser globals as an error: only touch the DOM
    // inside the web branch.
    let previous: Focusable | null = null;
    if (Platform.OS === "web") {
      previous = (globalThis as unknown as { document?: { activeElement?: Focusable | null } }).document?.activeElement ?? null;
    }
    const timer = setTimeout(() => search.current?.focus(), 0);
    return () => {
      clearTimeout(timer);
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  return <Modal title={`${nodes.length} inactive${unread ? ` · ${unread} unread` : ""}`} open onOpenChange={open => { if (!open) onClose(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0 }}>
      <View testID="overview-group-list" style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={styles.toolbar}>
          <TextInput ref={search} testID="overview-group-search" value={query} onChangeText={setQuery}
            placeholder="Search inactive agents" placeholderTextColor={theme.muted}
            accessibilityLabel="Search inactive agents in this group"
            style={[styles.search, { color: theme.foreground, borderColor: theme.border }]} />
          <Pressable testID="overview-group-close" accessibilityRole="button" accessibilityLabel="Close inactive agents"
            onPress={onClose} style={[styles.button, { borderColor: theme.border }]}>
            <Text style={{ color: theme.foreground }}>Close</Text>
          </Pressable>
        </View>
        <Text style={[styles.summary, { color: theme.muted }]} accessibilityLiveRegion="polite">
          {nodes.length} inactive{unreadLabel ? ` · ${unreadLabel}` : ""}{filtered.length < nodes.length ? ` · showing ${filtered.length}` : ""}
        </Text>
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          {filtered.length ? filtered.map(node => <MemberRow key={node.id} node={node} theme={theme}
            role={agentRole(node.id, ownership, agents)}
            host={hostLabel(node.hostId)} canChat={(node.kind === "agent" || node.kind === "provider-subagent") && connected(node.hostId)}
            onShow={() => onShowNode(node.id)}
            onChat={() => onOpenAgent({ hostId: node.hostId, agentId: node.managedAgentId })} />) :
            <Text testID="overview-group-empty" style={[styles.empty, { color: theme.muted }]}>No matching agents.</Text>}
        </ScrollView>
        <View style={styles.footer}>
          <Pressable testID="overview-group-expand" accessibilityRole="button" accessibilityLabel={`Expand ${nodes.length} inactive agents in graph`}
            onPress={onExpand} style={[styles.button, { borderColor: theme.border }]}>
            <Text style={{ color: theme.foreground }}>Expand branch</Text>
          </Pressable>
        </View>
      </View>
    </Modal.Content>
  </Modal>;
}

function MemberRow({ node, theme, role, host, canChat, onShow, onChat }: {
  node: OverviewNode; theme: OverviewTheme; role: "agent" | "subagent"; host: string; canChat: boolean;
  onShow(): void; onChat(): void;
}) {
  const identity = agentIdentity(node.id);
  const unread = node.attention && node.attentionReason === "finished" && node.state !== "working";
  return <View style={[styles.row, { borderColor: theme.border }]}>
    <Pressable testID={`overview-group-member:${node.id}`} accessibilityRole="button"
      accessibilityLabel={`${node.label}, ${role}, ${host}, ${statusLabel(node)}${unread ? ", unread result" : ""}. Show on graph.`}
      onPress={onShow} style={styles.rowMain}>
      <Text style={styles.avatar}>{identity.emoji}</Text>
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={[styles.label, { color: theme.foreground }]}>{node.label}</Text>
        <Text numberOfLines={1} style={[styles.meta, { color: theme.muted }]}>{role} · {host} · {statusLabel(node)}{unread ? " · unread" : ""}</Text>
      </View>
    </Pressable>
    <Pressable testID={`overview-group-show:${node.id}`} accessibilityRole="button" accessibilityLabel={`Show ${node.label} on graph`}
      onPress={onShow} style={[styles.smallButton, { borderColor: theme.border }]}>
      <Text style={{ color: theme.selection ?? theme.accent }}>Show</Text>
    </Pressable>
    {canChat ? <Pressable testID={`overview-group-chat:${node.id}`} accessibilityRole="button" accessibilityLabel={`${node.kind === "provider-subagent" ? "Open parent chat with" : "Open chat with"} ${node.label}`}
      onPress={onChat} style={[styles.smallButton, { borderColor: theme.border }]}>
      <Text style={{ color: theme.selection ?? theme.accent }}>{node.kind === "provider-subagent" ? "Parent chat" : "Open chat"}</Text>
    </Pressable> : null}
  </View>;
}

const styles = StyleSheet.create({
  // Let the Modal.Content body bound the panel. A percentage max-height that is
  // smaller than the panel content can shrink the member ScrollView below its
  // short empty state and clip that message.
  panel: { minWidth: 240, maxWidth: 560, maxHeight: "100%", minHeight: 0, flexShrink: 1,
    borderWidth: 1, borderRadius: 14, padding: 8, gap: 6 },
  toolbar: { flexDirection: "row", alignItems: "center", gap: 6 },
  search: { flex: 1, minHeight: 44, minWidth: 120, borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, fontSize: 13 },
  button: { minHeight: 44, minWidth: 44, paddingHorizontal: 10, borderWidth: 1, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  summary: { fontSize: 11, lineHeight: 15, paddingHorizontal: 2 },
  scroll: { maxHeight: 420, minHeight: 0, flexShrink: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 4, borderBottomWidth: 1, paddingVertical: 2, minHeight: 44 },
  rowMain: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4, borderRadius: 8 },
  avatar: { fontSize: 20, width: 26, textAlign: "center" },
  rowText: { flex: 1, minWidth: 0, gap: 1 },
  label: { fontSize: 13, fontWeight: "600" },
  meta: { fontSize: 11 },
  smallButton: { minHeight: 44, minWidth: 44, paddingHorizontal: 7, borderWidth: 1, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  empty: { padding: 16, textAlign: "center" },
  footer: { flexDirection: "row", justifyContent: "flex-end" },
});
