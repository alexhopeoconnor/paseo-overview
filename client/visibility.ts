import type { OverviewEvent, OverviewNode, OwnershipIndex } from "../shared/model";
import type { OverviewVisibility } from "../shared/settings";
import { hasError, needsInput } from "./status";

export type SemanticRole = "primary" | "subordinate" | "delegation" | "orphan";

/**
 * Ownership, native identity and explicit delegation are different facts.
 * A missing/filtered owner is never reparented to a workspace or local agent.
 */
export function semanticRole(
  node: OverviewNode,
  ownership: Pick<OwnershipIndex, "parentByNode">,
  nodes: ReadonlyMap<string, OverviewNode>,
  parentOverride?: string,
  scopeIds?: ReadonlySet<string>,
): SemanticRole {
  if (node.delegationParentId) return "delegation";
  const ownerId = ownership.parentByNode.get(node.id) ?? parentOverride;
  let owner = ownerId ? nodes.get(ownerId) : undefined;
  // A filtered ownership index can omit a known same-workspace parent; the
  // explicit node parent is still a fact, never a license to reparent remotely.
  if (!owner && node.parentId) {
    const explicit = nodes.get(node.parentId);
    if (explicit && explicit.workspaceId === node.workspaceId) owner = explicit;
  }
  if (owner && (owner.kind === "agent" || owner.kind === "provider-subagent")) return "subordinate";
  // A provider subagent whose owning parent is filtered/absent must not become a
  // workspace-level primary agent; keep it visible and ungrouped.
  if (node.kind === "provider-subagent") return "orphan";
  if (owner) return "primary";
  if (parentOverride && scopeIds?.has(parentOverride)) return "primary";
  if (ownerId && node.workspaceId && ownerId === node.workspaceId) return "primary";
  // Unassigned direct nodes have no workspace owner; native/remote children do.
  if (!ownerId && !node.workspaceId && !node.delegationParentId) return "primary";
  return "orphan";
}

export function semanticRoles(
  nodes: readonly OverviewNode[],
  ownership: Pick<OwnershipIndex, "parentByNode">,
  parents?: ReadonlyMap<string, string>,
  scopeIds?: ReadonlySet<string>,
): ReadonlyMap<string, SemanticRole> {
  const byId = new Map(nodes.map(node => [node.id, node]));
  return new Map(nodes.map(node => [node.id, semanticRole(node, ownership, byId, parents?.get(node.id), scopeIds)]));
}

export function settledNode(node: OverviewNode): boolean {
  return node.state === "finished" || node.state === "idle" || node.state === "closed" || node.state === "canceled";
}

export function unreadFinished(node: OverviewNode): boolean {
  return node.attention && node.attentionReason === "finished" && node.state !== "working" && !hasError(node) && !needsInput(node);
}

export function routineGroupEligible(node: OverviewNode, role: SemanticRole, visibility: OverviewVisibility): boolean {
  if (visibility.mode !== "compact" || (role !== "primary" && role !== "subordinate")) return false;
  if (!settledNode(node)) return false;
  if (hasError(node) || needsInput(node)) return false;
  if (node.backgroundWork && node.backgroundWork.count > 0) return false;
  if (node.archiveOperation) return false;
  if (node.attention) {
    if (!unreadFinished(node)) return false;
    return role === "subordinate" ? visibility.subagentUnread === "group" : visibility.mainAgentUnread === "group";
  }
  return true;
}

export function routineUnread(node: OverviewNode, role: SemanticRole): boolean {
  return unreadFinished(node) && (role === "primary" || role === "subordinate");
}

/**
 * One prominence rule for every aggregate. Classic/All preserve the historical
 * unread indication. Compact suppresses only routine subordinate/primary unread
 * that its policy folds; delegation/orphan attention and explicit protection stay
 * visible.
 */
export function attentionProminent(
  node: OverviewNode,
  role: SemanticRole,
  visibility?: OverviewVisibility,
  protectedIds?: ReadonlySet<string>,
): boolean {
  if (!unreadFinished(node)) return false;
  if (protectedIds?.has(node.id)) return true;
  if (!visibility || visibility.mode !== "compact") return true;
  if (role === "delegation" || role === "orphan") return true;
  if (role === "subordinate") return visibility.subagentUnread === "visible";
  if (role === "primary") return visibility.mainAgentUnread === "visible";
  return true;
}

export function eventRevealsGroup(event: OverviewEvent, visibility: OverviewVisibility): boolean {
  if (visibility.mode === "classic" || visibility.routineActivity === "reveal") return true;
  if (visibility.mode !== "compact") return false;
  // Structured producers: turn_completed -> finished, permission_requested ->
  // attention, errored -> error. Completion is routine even if attention metadata
  // accompanies the node record; only the structured urgent kinds reveal.
  return event.kind === "error" || event.kind === "attention";
}

export function eventDisplayTarget(memberToDisplay: ReadonlyMap<string, string>, nodeId: string): string {
  return memberToDisplay.get(nodeId) ?? nodeId;
}
