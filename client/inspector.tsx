import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Modal } from "@getpaseo/plugin/client/ui";
import type { OverviewModel, OverviewNode } from "../shared/model";
import type { AgentTarget, OverviewTheme } from "../shared/renderer";
import { AgentDetails } from "./agent-details";
import { hostLabel } from "./logical-projects";

export interface InspectorProps {
  model: OverviewModel;
  node: OverviewNode;
  theme: OverviewTheme;
  compact: boolean;
  onClose(): void;
  onOpenAgent?(target: AgentTarget): void;
}

interface InspectorBodyProps extends Omit<InspectorProps, "compact"> {}

function InspectorBody({ model, node, theme, onClose, onOpenAgent }: InspectorBodyProps) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const destination = hostLabel(model, node.hostId);
  const managed = model.nodes.find(agent => agent.id === node.id)?.managedAgentId ?? node.managedAgentId;
  const containingAgent = node.kind === "provider-subagent"
    ? model.nodes.find(agent => agent.kind === "agent" && agent.hostId === node.hostId && agent.managedAgentId === managed)
    : undefined;
  const emphasis = theme.selection ?? theme.accent;

  return <View testID="overview-inspector-content" nativeID={`overview-inspector-${node.id}`}
    accessibilityLabel={`Agent details for ${node.label}`} style={styles.body}>
    <AgentDetails model={model} node={node} theme={theme} onClose={onClose} />
    {onOpenAgent ? <View style={[styles.destination, { borderTopColor: theme.border, backgroundColor: theme.surface }]}>
      {node.kind === "provider-subagent" ? <Text selectable style={[styles.destinationNote, { color: theme.muted }]}>
        Native subagent. Open chat goes to its containing managed agent{containingAgent ? `, ${containingAgent.label}` : ""}.
      </Text> : null}
      <Pressable testID="overview-open-chat" accessibilityRole="button"
        accessibilityLabel={`Open chat on ${destination}`}
        onPress={() => onOpenAgent({ hostId: node.hostId, agentId: node.managedAgentId })}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
        style={[styles.open, {
          borderColor: focused ? emphasis : theme.border,
          backgroundColor: pressed ? theme.background : theme.surface,
        }]}>
        <Text style={[styles.openText, { color: emphasis }]}>Open chat on {destination} →</Text>
      </Pressable>
    </View> : null}
  </View>;
}

/** A bounded wide panel, or a host-accessible compact sheet with the same read-only details. */
export function Inspector(props: InspectorProps) {
  const { compact, theme } = props;
  if (compact) {
    return <Modal title="Agent details" open onOpenChange={open => { if (!open) props.onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={styles.modalContent}>
        <InspectorBody {...props} />
      </Modal.Content>
    </Modal>;
  }
  return <View testID="overview-inspector"
    style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
    <InspectorBody {...props} />
  </View>;
}

const styles = StyleSheet.create({
  panel: {
    width: 360,
    maxWidth: "100%",
    flexShrink: 0,
    alignSelf: "stretch",
    minHeight: 0,
    borderLeftWidth: 1,
    overflow: "hidden",
  },
  body: { flex: 1, minWidth: 0, minHeight: 0 },
  destination: { flexShrink: 0, gap: 8, borderTopWidth: 1, padding: 12 },
  destinationNote: { fontSize: 12, lineHeight: 17 },
  open: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  openText: { fontSize: 14, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  modalContent: { padding: 0, gap: 0, minWidth: 0, minHeight: 0 },
});
