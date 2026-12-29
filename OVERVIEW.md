# Overview

Find active work and inspect results across your hosts, projects and workspaces.
Overview opens with readable project summaries and a named task list. **Spatial**
switches to the existing activity map; **Overview** returns to the readable view.
These choices stay in this client session and do not change shared appearance.

Use **All**, **Errors**, **Needs input**, **Working**, **Unread** or **Waiting**
to filter the task list. Project cards retain their context. Needs input means an
explicit permission request; passive waiting is separate. An unread result is not
an error. Known states and incomplete/last-known coverage remain visible. Counts
include real managed agents and native subagents once, before any graph folding.
Opening an inspector never acknowledges a result or loads a provider.

Choose **All hosts** or one host, then **Projects** to select the whole visible
catalogue. Check projects and **Apply**; Cancel or Escape discards the draft.
**Show all** includes projects discovered later. An explicit empty selection shows
no projects. Changing hosts resets the project filter. Equal names alone never
group projects; linked copies share one root and retain their original identities.
The group shows its selected host copies and host-labelled workspaces, including
empty members. Unassigned workspaces and agents keep their per-host identity.

Open a project, then a workspace to drill down. A workspace shows named agents,
explicit parent relationships and delegation facts. **Parent agent**, **Owning
workspace** and **Delegated by** mean different things; a root is not assumed to
be a human owner or coordinator. Select an agent for details and **Open chat on
…** for its original host. A native subagent opens its containing managed chat.

**Find** (Ctrl/Cmd+K while Overview has focus) searches project/member aliases,
workspaces and agents throughout the selected host/project catalogue, including
agents folded in Spatial. It does not search chat history. Result paths distinguish
duplicate names. Searching does not widen filters; use the explicit Show all
projects action or choose another host when needed.

**Back** restores the previous navigation location, filters, finder query and
available list/focus position. **Fleet** and the project breadcrumb go directly to
an ancestor. Escape exits fullscreen first, otherwise closes the top menu, finder
or inspector before returning. A selected result remains inspectable if its status
stops matching the task filter. Explicit filter exclusion or authoritative removal
clears it with a notice; temporary loss of host data does not imply deletion.

**Show focused relationships** draws only the selected workspace on the web, with
outside delegation references listed separately. Background and automatic depth
are disabled for this drawing without saving appearance changes. Workspaces with
more than 60 real agents retain the named list and finder instead of shrinking an
unbounded diagram. Native clients expose relationships through the named list and
inspector. In readable **Overview**, the quick **Appearance** and **Pause**/**Resume**
toolbar controls are hidden (while **Fullscreen** remains available on supported
browsers); open **Settings → Plugins → Overview → Appearance** for theme choices and
full appearance settings, or switch to **Spatial** for the alternate view and its
saved appearance controls.

Task rows support Up/Down and Home/End; normal text editing keys remain available
in Find. Primary controls have 44-pixel targets and text does not shrink to fit the
fleet. At narrow widths, **Tasks** and **Projects** (or **Workspaces** / **Workspace details**) switch between full-height panels. The task filter row scrolls horizontally; switching panels preserves the filter. Back restores the panel as well as its navigation context. Browser zoom remains
a browser function, semantic navigation changes information scope, and diagram
panning moves the drawing. Reduced motion, hiding and leaving Spatial stop its
animation work. Inspection never writes grouping, agent or appearance state.

## Spatial view

The optional activity map retains its saved appearance and settled-branch controls.

| Graph element | Meaning |
| --- | --- |
| Pale solid branches | A project connects directly to its workspaces, then to their agents and subagents. |
| Dashed connections | Explicit parent delegation across workspaces or hosts, including between projects. The graph draws a link when both endpoints are visible and a clear path is available. |
| Solid directional arrows | Recently observed agent communication, normally green, pointing from sender to recipient. Opposing messages can show arrows in both directions. |
| Highlighted branches | The selected or hovered item's ownership path. |
| Branch pulses and nearby bubbles | Fresh observed activity and bounded previews. |
| **N inactive** | Settled subordinate agents represented by one graph item. Select it to focus the graph and expand the branch. |
| Grid streaks and cloud impacts | Activity feeds and decorative ambient motion, separate from agent relationships. |

Click a project or workspace to focus its graph. Agents use stable animal emoji
nodes: rounded tiles for workspace-level agents and smaller diamond backings for
subagents. Select one for a floating details card and a highlighted ownership
path. **Open chat** opens the normal Paseo chat on that agent's owning host. Escape or a
background click closes details first, then uses the same Back history as the header. Arrow keys
navigate relationships; browser zoom works and the graph has no wheel zoom.

Archive progress appears separately from runtime status: **Archiving**,
**Archive incomplete · children pending** or **Archive unresolved**. A retry hint
only points to **Open chat**. Known background work or passive `waitingOn` work is
shown as **Waiting** without turning a missing count into zero or treating it as a
permission request; only permission attention says **Waiting for permission**. In the browser, recent agent-to-agent notices show their counterpart,
direction, notice kind, last contact and retained-delivery count for a few minutes,
without message text or changes to ownership and delegation.
Fresh deliveries also draw a brief solid directional route between visible
agents in the same or different workspaces/projects. The travelling head takes
about 2.4 seconds; the route fades within eight seconds. Messaging alone never
creates a dashed parent-delegation link. Pause, reduced motion or hiding consumes
communication routes without replaying them later. A collapsed subordinate does
not redirect its communication to the **N inactive** group; expand it before the
exchange to see its arrow.

Confirmed archives re-fit changed visible packing while retaining surviving
focus, selection, filters and expanded groups. Partial refreshes, disconnections
and native roster unloading do not count as archives.

**Fullscreen** fills the display with Overview and its controls. Escape
exits fullscreen first, preserving graph focus, selection and expanded groups.
The button is available on supported browsers.

### Inactive branches

Settled subordinate branches of two or more agents share an **N inactive**
node. Select it to focus the relevant graph and expand the branch, then use
**Collapse N** to fold it again. Direct workspace agents remain individual.
An ordinary unread completion does not keep a settled agent out of its group
or raise working/attention styling. Its unread count stays on the group summary
and accessible label, with full state in agent details; Overview never marks it
read. A newly finished sub-agent can qualify immediately.

Working agents, input and permission requests, errors, selected agents,
agents reporting background work or archive recovery, and delegation
endpoints stay visible. Agents with an unknown runtime state remain
unavailable. Counts include every represented agent.

Ordinary activity from a folded member can appear on the group without
expanding it. Host and project filters continue to control the displayed set.
Appearance controls remain under **Settings → Plugins → Overview → Appearance**.

Light trails follow fresh observed activity along ownership paths, with ancestor
responses on arrival. Quiet heartbeats also indicate reported working state.
Brief, nearby bubbles show bounded activity previews; long text has an ellipsis.
Streaming text is assembled into readable sentences or chunks. A large first
chunk can produce an immediate bounded excerpt, with subsequent updates paced
about once a second. Preview updates do not create work.

Unfocused projects rise proportionally with recent owned activity while quiet
neighbours recede modestly. Centres stay fixed, geometry limits growth and
inspection holds the graph steady. A perspective floor and back wall provide a
stable room behind the graphs. Soft geometric clouds drift behind active graphs
and gently bend the nearby grid. Small binary heads with longer light trails
follow grid lines across both surfaces without retracing a same-surface segment.
Activity feeds produce a localized glow and ripple where they reach their cloud;
a few decorative streams simply cross the grid. These effects never
create additional work or replay missed events.

In **Spatial**, **Appearance** in the toolbar offers Follow Paseo, Light or Dark for Overview,
plus Animated, Static or Off for the browser background. The full Appearance settings under
**Settings → Plugins → Overview → Appearance** also control depth strength, activity response
and background speed, and remain available while using readable Overview. Preferences are saved on the Overview installation's host and shared across
clients; selecting another host does not change their owner.
A local theme choice does not change the rest of Paseo. Turning the background
off keeps graph animations available; turning depth off still permits focus.

In **Spatial**, **Pause**/**Resume** freezes or resumes all graph and background animation while status and
readable previews continue. Reduced motion uses a static background. Hidden tabs
and a view with no connected hosts stop background animation. If background rendering fails, it is
removed independently and the graph remains usable.

On phones, Overview also opens in the readable project-summary and task view with the same checkbox filter; switching to **Spatial** opens the touch graph starting from the selected project roots. Tap into projects and workspaces,
use Back to return, and tap an agent for details. The header follows the current
scope. Animal identities, parent highlighting and group controls match desktop;
the phone graph omits speech bubbles.

Overview is read-only and never wakes a provider to discover native children.
Unavailable native rosters differ from known empty ones. Refresh retains the
last coherent graph while marking pending or stale information, then reconciles
authoritative updates. Returning to a tab does not replay historical activity.
Structured agent-message notices are kept only as bounded metadata for about five
minutes while the browser view observes them. Opening or reloading Overview after
an exchange does not reconstruct it from chat history. Recognized duplicates and
replays do not add activity; retention and overload limits are described in the
[observation notes](README.md#observation-and-coverage). Native mobile views do not
collect these communication notices. Project names and icons update automatically.

Requires a compatible host with passive subagent and public project-icon APIs.
