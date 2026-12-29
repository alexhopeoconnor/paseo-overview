import { describe, expect, it } from "vitest";
import { createFocusView } from "../client/focus-view";
import { representativeOperationsAnchors, representativeOperationsFixture, stressOperationsFixture } from "../acceptance/operations-fixture";
import { groupedFixture, groupingId } from "../acceptance/grouped-fixture";
import { logicalProjects } from "../client/logical-projects";

describe("relationship scene projection", () => {
  it("crops only the drawing and keeps external delegation as reference metadata", () => {
    const model = representativeOperationsFixture();
    const anchors = representativeOperationsAnchors();
    const target = model.nodes.find(node => node.id === anchors.crossHostDelegationTargetId)!;
    const focus = createFocusView(model, { kind: "workspace", id: target.workspaceId! })!;
    expect(focus.scene.workspaces.map(workspace => workspace.id)).toEqual([target.workspaceId]);
    expect(focus.scene.nodes.every(node => node.workspaceId === target.workspaceId)).toBe(true);
    expect(focus.references.map(node => node.id)).toContain(anchors.crossHostDelegationSourceId);
    expect(focus.scene.nodes.map(node => node.id)).not.toContain(anchors.crossHostDelegationSourceId);
    expect(model.nodes).toHaveLength(319);
    expect(focus.scene.hosts).toBe(model.hosts);
  });
  it("keeps the full logical group display name and icon when cropping a non-display member host", () => {
    const model = groupedFixture();
    const full = logicalProjects(model).find(group => group.id.endsWith(encodeURIComponent(groupingId)))!;
    expect(full.name).toBe("Shared name");
    expect(full.members.map(member => member.name)).toEqual(["Shared name", "Remote checkout", "Empty checkout"]);

    const focus = createFocusView(model, { kind: "workspace", id: "second:workspace:same" })!;
    expect(focus.scene.projects.map(project => project.id)).toEqual(["second:project:same"]);
    const cropped = logicalProjects(focus.scene).find(group => group.id === full.id)!;
    expect(cropped.id).toBe(full.id);
    expect(cropped.name).toBe(full.name);
    expect(cropped.iconUrl).toBe(full.iconUrl);
  });
  it("leaves large workspaces in the readable list without an unbounded canvas", () => {
    const model = stressOperationsFixture();
    const workspace = model.workspaces.reduce((best, item) => item.agentIds.length > best.agentIds.length ? item : best);
    const focused = createFocusView(model, { kind: "workspace", id: workspace.id })!;
    expect(focused.limited).toBe(focused.scene.nodes.length > 60);
    expect(createFocusView(model, null)).toBeNull();
  });
});
