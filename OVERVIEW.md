# Overview

Find active work and inspect results across your hosts, projects and workspaces.
Overview is read-only and never wakes a provider to discover native children.
A fresh client session opens **Graph**, the readable activity map. **Cards** is the
secondary project and workspace view. **Graph** and **Cards** are adjacent toolbar
controls with a visible, accessible selected state; switching preserves scope, selection and the
graph camera, adds no Back-history step and is remembered only in the current client
session, not in shared appearance settings. Overview adds no plugin search surface
or keyboard shortcut; Paseo's own search and shortcuts remain available.

## Hosts, projects and counts

Choose **All hosts** or one host, then **Projects** to select the whole visible
catalogue. Check projects and **Apply**; Cancel or Escape discards the draft.
**Show all** includes projects discovered later. An explicit empty selection shows
no projects. Changing hosts resets the project filter. The picker search narrows its
rows, and a group checkbox toggles all its known member projects.

Equal names alone never group projects; only authoritative logical grouping links
copies. A linked group appears as one project root with its selected host copies and
host-labelled workspaces, including empty members. Unassigned workspaces and agents
keep their per-host identity and do not borrow a project icon. The first known member
supplies the name and available icon, with a letter fallback.

Project counts include each logical root once plus each ungrouped project; host copies
count selected member records. Workspaces, managed agents and native subagents count
once each before any visual folding. Known states and incomplete or last-known
coverage remain visible, with `?` where zero cannot be confirmed. Offline and stale
hosts retain last-known data.
Focused workspace and Unassigned totals use their owning host's coverage. An
unrelated offline host does not turn a confirmed zero into `?`.

Applying a changed project filter returns to the selected set's view. An agent
selection is retained while visible, and group expansion preferences survive.
**Back** restores the previous location, filters, list or graph focus and graph camera
without changing the current choice of Graph or Cards. **Projects** and the project
breadcrumb navigate directly to ancestors. Escape exits fullscreen first, then closes
an open menu or dialog, the inspector, and finally uses Back. A selected result stays
inspectable if its status stops matching the status filter; explicit filter exclusion
or authoritative removal clears it with a notice, while temporary loss of host data
does not imply deletion.

## Graph

Graph opens at a readable camera scale on a world that may extend beyond the viewport.
Offscreen nodes remain reachable and represented; narrowing the viewport never removes
them from the catalogue. **Reset** restores readable framing at zoom 100% around the
focused scope, or around the busiest project when all projects are shown. **Fit all**
is an explicit schematic orientation that brings every selected project root inside
the viewport. **Zoom in**, **Zoom out**, **Reset** and **Fit all** sit on the graph
with 44-pixel targets and keyboard operation.

Plain wheel over the graph zooms around the pointer. Drag, horizontal wheel or
Shift-wheel pans. Ctrl/Cmd-wheel and browser-generated pinch zoom pass through to the
browser and do not change graph zoom; browser zoom remains distinct from graph zoom
and semantic project/workspace focus. Extreme panning is clamped only enough to keep
the graph recoverable and edge nodes reachable. Selection and repeated status
publications never refit or move the camera.

Click a project or workspace to focus its branch while surrounding projects remain
recognizable context; a workspace focuses its children. Project/workspace focus
preserves the pre-focus camera, expansion state, selected identity and keyboard origin.
Back restores that exact view and camera. Closing the inspector returns focus to its
originating graph node. Arrow keys move between parents, children and siblings; Home
returns to the project root. Tab and Shift+Tab are also supported. Keyboard focus on
an offscreen node pans the graph camera to reveal it without scrolling a second
coordinate system, and a visible focus outline follows keyboard focus.

### Graph key

| Graph element | Meaning |
| --- | --- |
| Pale solid branches | A project connects directly to its workspaces, then to their agents and subagents. |
| Dashed connections | Explicit parent delegation across workspaces, hosts or projects when both endpoints are visible and a clear route exists. |
| Solid directional arrows | Recently observed agent communication, normally green, pointing from sender to recipient. Opposing messages can show arrows in both directions. |
| Highlighted branches | The selected or hovered item's ownership path. |
| Branch pulses and nearby bubbles | Fresh observed activity and bounded previews. |
| **N inactive** | Settled subordinate agents represented by one graph item. Select it to focus the graph and expand the branch. |
| Grid streaks and cloud impacts | Activity feeds and decorative ambient motion, separate from agent relationships. |

Each agent's stable animal emoji is its node, assigned from its host-qualified ID.
Workspace-level agents use rounded tiles; subordinate agents use smaller diamond
backings. Identity stays the same when a title or status changes. Icons, labels and
hit targets keep readable natural sizes; primary project/workspace labels stay
visible while agent names appear on hover or keyboard focus. Cards shows named agent rows
inside the selected workspace. A
delegated agent remains in its owning workspace even when no clear route exists for
its link.

Selecting an agent opens the floating details card without resizing the graph or
moving the camera. Its node, ancestors and ownership path receive a blue selection
treatment, separate from green working activity. **Open chat** opens the normal Paseo
chat on that agent's owning host. A native subagent opens its containing managed chat.
Escape or a background click closes details first and returns focus to the originating
node; another Escape uses Back. A drag release beyond the movement threshold pans
without deselecting.

Confirmed archives reconcile remaining packing in place without automatically
enlarging or refitting the camera. The renderer canvas, current readable zoom,
surviving identity and selection, focus, filters and expanded groups remain; workspace
Undo restores the archived work. Partial refreshes, disconnections and native roster
unloading do not count as archives.

Activity is visual feedback only: status pips, outlines, halos, restrained pulses,
trails, nearby bubbles and contrast. It never expands clusters, moves node centres,
changes connector lengths, alters ownership or delegation routes or moves the camera. Depth expresses explicit
focus and context: the focused project comes forward, surrounding projects recede
modestly and the perspective room stays subtle behind the graph. Depth strength does
not change spacing or layout capacity, and the response setting changes how quickly
explicit focus depth changes. Hover or inspection holds the project steady. Selection,
ownership links, labels and attention badges stay in the foreground.

### Inactive branches and status

Settled subordinate branches of two or more agents share an **N inactive** node.
Select it to focus the relevant graph and expand the branch, then use **Collapse N**
to fold it again. Direct workspace agents remain individual. A dense workspace stays
on the ordinary main graph, using pan, zoom and the existing collapse controls rather
than diverting to a separate task view.

Finished, idle, closed and canceled agents can join an inactive group even when an
ordinary completion is unread. Their unread count stays on the group summary and
accessible label, with full state in agent details; Overview never marks a result
read. Routine unread completions alone do not raise working or attention styling.
Working, input-blocked, errored, permission-requesting, selected and unavailable
agents stay visible, as do delegation endpoints and agents with passive waiting,
background work or archive recovery.

An explicit permission request is **Needs input** or **Waiting for permission**;
passive `waitingOn` or counted background work is **Waiting**, without an elapsed-time
threshold. An unread result is not an error. Known states and incomplete or last-known
coverage remain visible.

Archive progress appears separately from runtime status: **Archiving**,
**Archive incomplete · children pending** or **Archive unresolved**. A retry hint only
points to **Open chat**; Overview never performs an archive. In the browser, recent
agent-to-agent notices show their counterpart, direction, notice kind, last contact
and retained-delivery count for a few minutes, without message text or changes to
ownership and delegation. Fresh deliveries also draw a brief solid directional route
between visible agents, including agents in the same workspace. A travelling head
takes about 2.4 seconds and the route fades within eight seconds. Messaging alone
never creates a dashed parent-delegation link. Pause, reduced motion, hiding or
filtering consumes communication routes without replaying them later. A collapsed
subordinate does not redirect its communication to the **N inactive** group.

Light trails follow fresh observed activity along ownership paths, with ancestor
highlights on arrival. Quiet heartbeats also indicate reported working state. Brief,
nearby bubbles show bounded activity previews; long text is truncated with an
ellipsis. Streaming text is assembled into readable sentences or chunks. A large
first chunk can produce an immediate bounded excerpt, with later updates paced about
once a second. Preview updates never create work.

**Fullscreen** fills the display with Overview and its controls while leaving the
surrounding Paseo navigation outside it. The existing graph stays mounted. Escape
exits fullscreen first, preserving graph focus, selection and expanded groups. The
control is available on supported browsers.

## Cards

Cards fills the available content width with a responsive project grid and no
permanent task sidebar. A project card shows its icon and name, compact host/workspace
ownership, agent total, useful activity/error/input/unread indicators and a coverage
warning only when applicable. Unknown coverage stays distinguishable from confirmed
zero.

Select a project card to open its contents in the same main content area with the
project heading and an obvious return to **Projects**. Workspaces are grouped under
their actual host and shown as host-labelled cards. Select a workspace card to open
its named agent rows. Rows show status and host-qualified ownership, with nesting for
subagents and explicit parent/delegation facts. **Parent agent**, **Owning workspace**
and **Delegated by** mean different things; a root is not assumed to be a human owner
or coordinator.

Select a row to open the read-only inspector without remounting the active list.
The inspector shows agent details and **Open chat on …** for the original host; a
native subagent opens its containing managed chat. On compact widths it uses the host
modal. Closing it returns focus to the originating row. Opening an inspector never
acknowledges a result, loads a provider or writes grouping or appearance state.

The **Status** dropdown appears only in Cards. Graph keeps its host and project
controls without an inert Status control. Cards offers **All statuses**, **Errors**,
**Needs input**, **Working**, **Unread** and **Waiting**:

- At the project grid, it keeps projects containing matching agents.
- Inside a project, it keeps workspaces containing matching content.
- Inside a workspace, it filters the agent rows.

Matching counts are shown separately from known totals, while the header's catalogue
counts remain unchanged. A selected agent excluded by the status filter stays
inspectable with a clear **Clear status filter** action. Agent rows support Up/Down
and Home/End keyboard navigation. Primary controls have 44-pixel targets and text
does not shrink to fit the view.

## Appearance, motion and native clients

In **Graph**, **Appearance** in the toolbar offers Follow Paseo, Light or Dark for
Overview, plus Animated, Static or Off for the browser background. **Pause/Resume**
freezes or resumes all graph and background animation while live status and readable
previews continue. Cards hides those quick graph-toolbar controls; the full settings
under **Settings → Plugins → Overview → Appearance** remain available in either view:

- **Theme:** Follow Paseo keeps the host theme; Light and Dark repaint only Overview.
- **Background:** Off removes only the plugin background; native and foreground motion
  continue. Background speed applies while the background is Animated.
- **Depth:** Off, Subtle, Balanced or Strong controls the depth contrast between the
  focused project and its surroundings. Graph spacing stays fixed.
- **Response:** Relaxed, Balanced or Responsive controls how quickly focus depth
  changes. Activity never stretches the graph.

Preferences are saved on the Overview installation's host and shared across clients;
selecting another host does not change their owner. A local theme choice does not
change the rest of Paseo. Turning depth off still permits explicit focus.

Reduced motion uses static transitions and cues. Hidden tabs and a view with no
connected hosts stop background animation. If background rendering fails, it is
removed independently and the graph remains usable.

On phones, Overview also opens on **Graph** using the native touch graph starting from
the selected project roots. It uses React Native views and scrolling, without WebGL
or speech bubbles. Tap into projects and workspaces, use Back to return, and tap an
agent for details in the host modal. The header follows the current scope and exposes
the same direct Graph/Cards controls. Animal identities, parent highlighting, explicit
inactive groups and touch targets match desktop. **Cards** uses the same full-width
project grid, host-grouped workspaces, agent rows, Status dropdown and read-only
inspector/modal. Switching views preserves scope and selection and adds no history.

Overview is read-only and never wakes a provider. Unavailable native rosters differ
from known empty ones. Refresh retains the last coherent graph while marking pending
or stale information, then reconciles authoritative updates. Returning to a tab does
not replay historical activity. Structured agent-message notices are kept only as
bounded metadata for about five minutes while the browser view observes them; opening
or reloading Overview after an exchange does not reconstruct them from chat history.
Recognized duplicates and replays do not add activity. Project names and icons update
automatically. See the [observation notes](README.md#observation-and-coverage) for
retention and overload limits; native mobile views do not collect those communication
notices.

Requires a compatible host with passive subagent and public project-icon APIs.
