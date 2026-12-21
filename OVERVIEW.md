# Overview

See where agents are working across your hosts, projects and workspaces.

Choose **All hosts** or one host, then use **Projects** to filter the graph.
Search and check multiple projects, then **Apply** to fit the selected set.
**Cancel**, Escape or dismissing the menu leaves the graph unchanged. **Show all**
includes projects discovered later. Apply with nothing checked to show no projects.
The menus open over the graph without reducing its available space.

Hidden projects stay in the picker and keep receiving status updates; showing
them again does not replay old bubbles or pulses. Empty projects and per-host
Unassigned areas can be selected. Duplicate names include their host. Offline
projects retain their last known state, and unavailable selections stay explicit
until removed. Changing hosts resets the project filter to All projects.
Filter and expansion choices stay in this client's plugin session.

Explicitly linked projects share one root. Equal names alone stay separate.
Click or tap a root to see workspaces directly. Each grouped workspace shows its
host on a separate line. **Open chat** uses that workspace’s original host.
Back goes from workspace → project → overview on desktop and phone.

The first known member by stable ID supplies the title. The first available
member icon in that order supplies the image, with an initial as a fallback.
Filtering keeps this identity. The focused header lists selected hosts, differing
names and coverage, including hosts with no workspaces. An empty group still
has one root. The project count includes each root once. Host copies count the selected
project records. Each workspace, agent and subagent counts once. Offline and stale
counts use last-known data. A question mark indicates an unconfirmed count.

Select whole groups or individual copies in the picker. A mixed checkbox means
some copies are selected. Search narrows the choices. Apply saves the selection
for this session and Cancel discards the draft. Explicit selections follow the
same host projects through grouping changes. Show all includes newly discovered
members. Grouping is read-only.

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
background click closes details first, then returns to the filtered overview. Arrow keys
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

**Fullscreen graph** fills the display with Overview and its controls. Escape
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

**Appearance** offers Follow Paseo, Light or Dark for Overview, plus Animated,
Static or Off for the browser background. The full Appearance settings under
**Settings → Plugins → Overview** also control depth strength, activity response
and background speed. Preferences are saved on the Overview installation's host and shared across
clients; selecting another host does not change their owner.
A local theme choice does not change the rest of Paseo. Turning the background
off keeps graph animations available; turning depth off still permits focus.

**Pause motion** freezes all graph and background animation while status and
readable previews continue. Reduced motion uses a static background. Hidden tabs
and a view with no connected hosts stop background animation. If background rendering fails, it is
removed independently and the graph remains usable.

Phones use the same checkbox filter and start with the selected project roots. Tap into projects and workspaces,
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
