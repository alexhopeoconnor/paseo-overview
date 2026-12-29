# Paseo Overview

> Developed and supported for the [workstation fork](https://github.com/alexhopeoconnor/paseo/tree/workstation).
> Build and install locally from reviewed source. Binary release assets are not published.

A read-only view of project, workspace and agent activity, contributed as a separate
**Overview** page in Paseo. The existing workspace, chat and editor surfaces keep
their normal behaviour.

**Overview** defaults to readable logical-project cards and a named task list.
State filters affect the task list while project context stays visible. **Find**
searches project aliases, workspaces and agents within the selected catalogue;
project/workspace navigation changes semantic scope. Inspecting a result preserves
unread state and offers the correct-host chat destination. **Spatial** retains the
existing activity map and saved appearance as an alternate view. See
[the interaction guide](OVERVIEW.md) for navigation, coverage and keyboard behavior.

The following graph descriptions apply to Spatial. Operational text uses ordinary
layout rather than scene scaling. Compact panels give Tasks and project context the available height instead of splitting a small viewport. New mode/filter/panel/history choices are client-session
presentation only, with a bounded 20-entry return history and no settings migration.

**All hosts** and **All projects** are the defaults. The host selector chooses
all configured hosts or one host. The project selector is a separate multi-select
filter: search the complete catalogue, check projects, then **Apply** once to fit
that set into the graph. **Cancel**, Escape and outside dismissal discard the
draft. **Show all** includes every project, including ones discovered later;
unchecking every project and applying shows **No projects selected**.

Excluded projects remain available in the picker. Empty projects and each host's
Unassigned area can be selected, and duplicate names include their host. Visible
counts describe the selected set; Unassigned areas are counted separately.
Workspaces without a project stay in their host's Unassigned area. Their focused
header uses **Unassigned**, and they do not request or borrow a project icon.

Only authoritative `logicalGroupId` metadata links projects. A group appears as
one project with its workspaces directly beneath it. Each workspace shows its
host on a separate line. Even an empty group or a single selected member has
one root. Matching names, paths, repository URLs and icons never establish
membership. Conflicting projects on the same host remain separate.

The first known member by stable display ID supplies the title. The first
available member icon in that order supplies the image, with a letter fallback
if it is absent or fails to load. Both choices use the known catalogue before
filtering. Focus the group to see its selected hosts, differing member names,
workspace counts and coverage. The picker retains the real project records.

The project count includes each logical root once plus each ungrouped project.
**Host copies** counts selected project records. The focused group counts its selected
hosts. Each workspace, agent and native subagent contributes once to its own
total. Offline and stale hosts retain last-known data. Loading and partial
coverage are identified, with `?` when a zero cannot be confirmed.

The picker group checkbox toggles exact member project IDs and shows mixed
selection. Search narrows the rows; a group checkbox still toggles all its known
members. Apply/Cancel, explicit None and Show all keep their existing semantics.
An explicit selection follows those project IDs through membership changes; it
does not automatically select a new member. Show all includes new members.
Overview never writes or republishes grouping. Logical root IDs are presentation
identities only; they are never sent to project, workspace or agent APIs.
Offline projects retain their known state. An explicit selection that is no
longer available stays identified in the picker until removed or Show all is
chosen; it never silently becomes All projects.

Applying a changed filter returns to the overview of that selected set. An agent
selection is retained if still visible, and group expansion preferences survive.
Focus is independent: clicking a displayed graph still brings it forward, and
Back restores explicit navigation history; Fleet and the project breadcrumb navigate directly to ancestors. Changing
the host selection resets the project filter to All projects for those hosts.
These choices belong to the current client session, not the host-shared appearance
settings.

Each ungrouped project uses its own icon and name. Its workspaces,
managed agents and known provider-native subagents branch beneath it. Membership
follows Paseo IDs, not directory nesting or project names. Ownership routes avoid
unrelated nodes and labels. Overview draws a dashed parent-delegation link across
workspaces, hosts or projects when both endpoints are visible and it can route
around intervening nodes and labels. See the [graph key](OVERVIEW.md) for the visual meanings.
Activity produces bounded heartbeats, travelling pulses and short-lived text bubbles.

Click a project or workspace to bring its graph or branch forward. Each agent's
animal emoji is its node, assigned consistently from its host-qualified ID.
Workspace-level agents use rounded tiles; subordinate agents use smaller diamond
backings. Their identity stays the same when their title or status changes.
A delegated agent stays in its owning workspace even when there is no clear path for its link.

Selecting an agent opens a compact floating details card without resizing the
graph. Its node, ancestors and ownership path receive a blue selection treatment,
separate from green working activity. Hover or keyboard focus previews the path;
arrow keys move between parents, children and siblings. Escape or a background
click closes details first; another follows the same Back history as the header. The graph has no
wheel zoom or orbit controls; browser zoom remains available.

Confirmed removals re-fit the graph when visible packing changes, retaining
surviving focus, selection, filters and expanded groups. A partial refresh,
disconnection or unloaded native roster does not imply an archive.

Archive progress is presented separately from the agent's runtime status:
**Archiving**, **Archive incomplete · children pending**, or **Archive unresolved**.
A retryable archive only points back to **Open chat**; Overview never performs it.
Known background work is also informational, and a missing count remains unknown
rather than zero. Recent structured agent-to-agent deliveries to a managed
recipient can add a bounded details readout with the counterpart, direction,
automatic notice kind, last contact and retained-delivery count. It contains no
message text and does not create graph nodes, membership or delegation edges.
In the browser, fresh deliveries draw a short solid directional route between
visible agents, including agents in the same workspace. Dashed lines continue
to mean parent delegation. Each arrow points from sender to recipient; messages
in both directions can produce opposing arrows. Routes are bounded to twelve
directed pairs. A travelling head takes about 2.4 seconds and the route lasts
at most eight seconds. Pausing, reduced motion, hiding or filtering consumes them
without later replay. Collapsed subordinate endpoints are not replaced by a
group-level route. Recent communication details remain available for the longer
observation window, independently of animation. While visible, quiet last-contact
ages refresh once a minute until the retained metadata expires.

**Fullscreen** expands the Overview container, including its header,
bubbles and details, while leaving the surrounding Paseo navigation outside it.
The existing graph stays mounted. **Exit fullscreen** or Escape restores the
normal view with selection, focus and expansion intact. While fullscreen is
active, Escape exits it first. The control is shown only on supported browsers.

Settled subordinate branches of two or more agents share an **N inactive**
node. Clicking or tapping it focuses the relevant graph and expands the branch;
**Collapse N** folds it again. Direct workspace agents remain individual.
Finished, idle, closed and canceled agents can join a group even when an ordinary
completion is unread. Their unread count stays on the group summary and
accessible label, with full state in agent details; Overview never marks
messages read. Routine unread completions alone do not raise working/attention
styling.

Working, input-blocked, errored, permission-requesting, selected and unavailable
agents stay visible, as do delegation endpoints and agents with reported passive
waiting, background work or archive recovery. Permission attention and passive
waiting stay distinct: only `attentionReason === "permission"` is input-blocked,
while `waitingOn` or counted background work is shown as passive **Waiting**.
There is no elapsed-time threshold.
An ordinary event from a folded member can be shown on the group without
expanding it or replanning unchanged geometry. Source identity and communication
endpoints stay with the real agents. Project filters suppress activity from
excluded projects. Opening a large catalogue or expanding a branch still runs
synchronous routing. Matched Firefox fixture measurements show shorter stalls
with the routing changes described below. Performance on the deployed graph and
the reported graph-wide green flash still need verification on the affected PC.

Fresh observed events produce bounded light trails along ownership connections.
Their arrival highlights each ancestor once. A quiet heartbeat also indicates
reported working state; it is not a claim that new output arrived. Events are
coalesced to keep bursts readable. Short nearby bubbles show bounded commands,
paths or message excerpts with explicit truncation. These limits are independent
of Paseo's long-response chat setting. Selection does not create activity.

Assistant text fragments are joined before formatting. Bubbles prefer complete
sentences, paragraphs or lines, with a paced word-boundary fallback for continuous
output. They show at most 240 graphemes. A first response that already overflows
the text buffer publishes a bounded excerpt immediately, so closely delivered
chunks can produce a preview before the turn finishes. Further updates are
paced about once a second, and tiny unfinished fragments keep the readable text
in place. Storage is bounded, final excerpts accompany turn completion, and
preview publication never adds activity.

The browser graph floats in front of a procedural room with a perspective floor
and back wall. Soft particle clouds drift behind the graphs, with their sparse
connecting lines following the same particles. Active clouds gently bend the
grid behind them. Small binary heads and fading light trails follow that same
surface, including the floor/wall seam. Same-surface feeds do not retrace their
segments. Fresh activity admits a bounded feed to a grid junction behind its
cloud; arrival creates one localized ripple and glow at that endpoint, separate
from sustained activity. Particle connections follow the displaced particles.
A few decorative streams also cross the room without a cloud destination. These
are visual summaries and decoration, not byte counters. They never add activity
scores or replay missed events. Selected quiet and empty projects remain visible.

The graph and room share one resolved depth projection. Recent owned activity
brings a graph forward while quieter neighbours recede modestly. Packing reserves
space for growth; viewport edges, readable text and delegation corridors can
reduce its range. Centres stay fixed, and hover or inspection holds movement.
Project/workspace focus is explicit and still works when automatic depth is off.
Selection, ownership links, labels and attention badges stay in the foreground.

In **Spatial**, use **Appearance** for quick theme/background choices and
**Pause**/**Resume** to freeze or resume animation. In readable **Overview**,
those graph-toolbar controls are omitted while **Fullscreen** remains available
on supported browsers; open **Settings → Plugins → Overview → Appearance** for
theme choices and the full controls:

- **Theme:** Follow Paseo, Light or Dark. The override affects Overview only;
  Follow Paseo uses the application's effective theme, including custom themes.
- **Background:** Animated, Static or Off. Turning it off leaves graph activity
  animations available.
- **Depth:** Off, Subtle, Balanced or Strong, always within safe geometric limits.
- **Response:** Relaxed, Balanced or Responsive activity-depth changes.
- **Background speed:** Slow, Normal or Fast without changing observed activity.

These appearance preferences are saved on the host where Overview is installed
and shared by its clients. Filtering to another host does not change the settings
owner. They update the existing view without losing focus, selection or group choices.
The phone graph uses the theme and compact controls; the spatial background and
its speed/depth settings apply to the browser graph.

The current Paseo host remounts screen contents when its application/system theme
changes. Overview restores presentation choices, but icons and subagent rosters
briefly reload with that new screen. Overview's own Light/Dark controls update the
existing renderer without that host-level remount.

**Pause motion** is a temporary master control: it freezes graph and background
animation while live status and readable previews continue. Reduced motion uses
a static background. Hidden tabs and a view with no connected hosts schedule no
background animation. A disconnected host retains its last coherent graph and
frozen cloud while other hosts continue; returning does not replay missed feeds. Theme, resize and explicit
navigation can still redraw. Background rendering shares the graph's WebGL
renderer and fails independently, leaving the graph usable if a shader fails.

Phones also open in the readable project-summary and task view; switching to
**Spatial** opens the touch graph of collapsed logical-project and ungrouped
project roots with live icons and activity halos. Tap a project to see its
workspaces, then a workspace to reveal its connected branches. The header
follows the current scope, with Back navigation and scoped counts. Agent
identity, selection and explicit inactive groups match desktop; details open in
the host modal. The native graph uses React Native views and animation, without
WebGL or speech bubbles. The same touch graph is available in Spatial if browser
graphics are unavailable. **Pause**/**Resume**, backgrounding and reduced-motion
preferences stop animations while status remains readable.

## Observation and coverage

Overview borrows the application's existing APIs for the included configured
hosts and reads their projects, workspaces and public agents, including background
workspaces. It opens no additional host connections. Each host owns an independent
observation store and freshness state; one slow or offline host does not block the
others. Project references, native identities and events are host-qualified.
Cross-host delegation is shown only when explicit parent metadata and both
known endpoints are available; ownership and activity totals remain local. It observes current activity without fetching
chat history. It does not prompt, stop, archive, answer permissions, change
metadata or clear attention. **Open chat** deliberately navigates into the normal
Paseo chat screen on the agent's owning host, where that screen's usual behaviour applies.

Optional public agent fields carry archive progress, live background-work counts
and passive `waitingOn` work without changing permission semantics. `waitingOn`
takes precedence over background work when both are present; older daemons omit
it and Overview uses counted background work. A recognized structured delivery on a
managed recipient's timeline is reduced at observation time to bounded
metadata: semantic identity, host-qualified sender and recipient, notice kind,
observation time and expiry after about five minutes. The delivered text is never
retained or displayed. Timeline replay is rejected; malformed provenance does
not become communication metadata but can still produce ordinary tool activity.
Missing sender host metadata is treated as the recipient's local host, while an
explicitly invalid value is rejected rather than guessed. Duplicate deliveries
are deduplicated across epochs, reconnects and store replacements, and the
bounded recent-history collection never displaces ordinary event activity. The
readout says **last known** when its counterpart host is unavailable and shows an
exact identity instead of inventing a node when the counterpart is outside the
current view.

Recent communication is collected by the browser view's existing activity
subscriptions while Overview is observing. It is not reconstructed from chat
history: opening or reloading Overview after an exchange does not recover it.
The native view keeps its passive roster behavior and does not subscribe to
activity timelines. Rendered native component checks establish how
shared details present supplied metadata, not live communication observation on
a phone.

The retained history is capped at 512 deliveries for about five minutes, with a
finite semantic-identity ceiling of 1,024 in each host store and the coordinator.
At that ceiling Overview stops admitting new communication identities for the
rest of the current identity window instead of evicting unexpired identities and
later re-admitting their replays. Deliveries declined by saturation still appear as one
ordinary message event with its normal activity weight; only their communication
metadata/history is omitted. Once the window expires, a later delivery is treated
as a new observation. Overview does not claim strict once-only scoring for an
unlimited number of unique communication IDs under bounded memory.

Project filtering changes rendering, not host observation. Hidden projects keep
current roster, status and icon information in the complete catalogue. Their
bubbles, pulses, clouds and feeds are removed, and excluded event IDs are consumed.
Showing a project again displays current state without replaying retained events.

Native subagent coverage is the daemon's known resident roster. An unloaded
parent is labelled unavailable, rather than shown as an empty known roster.
Archived provider subagents stay hidden in passive snapshots and live updates.
Archive updates advance observation cursors without producing activity; a newer
unarchived descriptor can make the child visible again. Replayed descriptors and
snapshot refreshes do not produce activity.
Overview never creates, resumes or loads a provider session to fill that gap.
Quiet working agents retain their reported status; elapsed silence is not a
failure signal. Suspension retains the last coherent children, icons, selection
and expansion. Resumption reconciles fresh passive snapshots without briefly
removing branches or replaying old activity. Pending reads say **Updating**;
failed reads retain **Last known** information. Confirmed empty/nonresident
snapshots and removals still replace the prior state truthfully.

## Update boundaries

Event-only publication reuses normalized graph collections and the composed
multi-host graph. Directory, roster, icon and freshness signals invalidate those
caches. The renderer uses the complete catalogue for lifecycle reconciliation and
the filtered view for geometry, counts and visible effects. Changed content and
geometry are handled separately; unchanged labels, badges and ARIA text avoid
DOM writes. A filter Apply requests one explicit fit while ordinary updates
preserve stable placement.

Static delegation routes are reused when the endpoints, obstacle geometry and
viewport match. Automatic depth planning runs only with depth enabled and
repeats its corridor search when the permitted movement ranges change. Route
searches use an existing clear path to bound further work while retaining the
original deterministic route choices. Ordinary collapsed-member events and
equivalent nested status records preserve layout and delegation caches.

The matched Firefox fixture comparison covers the same graph content and
settings before and after these changes. Full graph updates fell from 1,710 ms
to 433 ms through two frames, and expanding the same group fell from 403 ms to
240 ms. These are two-run medians in a virtual display with a historical fixture.
See the [comparison and its limits](acceptance/README.md#matched-firefox-fixture-comparison)
for inputs, first-navigation measurements and remaining live-browser checks.

Cloud state uses a compact power-of-two texture, starting at 16 project rows and
growing only when needed, up to the existing 4,096-row limit. Filtering does not
repeatedly allocate and dispose it. This changes storage and upload size, not
particle density, cloud motion or visual quality. Field updates still flush at
most once before each render, and graph, labels and clouds share the same
committed transform.

## Host requirements

Source verification checks all three TypeScript configurations against the
locked `@getpaseo/plugin` `0.16.1` SDK; unit tests use that same pin. Prepared
0.23.0 fork tooling supplies the source compiler/Hermes check. Exact packaged
0.22.4-workstation.1 interoperability is a separate acceptance gate; neither
source tooling nor manifest admission implies that a newer host is installed.

The manifest admits the exact stable cores `0.17.6`, `0.19.0`, `0.21.1`,
`0.21.2`, `0.21.5`, `0.22.4` and `0.23.0`, so a `0.23.0-workstation.N` host is admitted
through its stable core. All earlier advertised cores remain accepted.
Admission is not capability support. The plugin uses the public plugin SDK; its
development pin remains `0.16.1`, and its `zod` 4.6.7 already matches the v0.21.5
plugin peer. Two maintained host additions are used:

- `paseo.projects.getIcon(projectId)` returning the effective project icon.
- `paseo.agents.ref(id).providerSubagents.snapshot()` returning a passive roster,
  its availability and a generation/revision cursor.

The snapshot host advertises `providerSubagentSnapshots`. Descriptor updates
carry their cursor, and historical hydration updates carry `replayed: true`.
An older native client's parser may omit new optional fields; cursor-less
updates invalidate the snapshot instead of being treated as an ordered stream.
Optional public agent `archiveOperation` and `backgroundWork` fields, plus
structured `tool_call.agentMessage` provenance on managed recipient timelines,
are used when present. Older hosts omit them; Overview keeps those values
unknown rather than inventing archive, background or message state.

Grouping reads the existing borrowed `paseo.projects.list({ sync: {} })` result
and `project.update` subscription. The workstation.6 client forwards the full
project descriptor, including optional grouping metadata. Explicit `null` is
known ungrouped; omitted metadata is **grouping unknown** in the picker. The
borrowed API does not expose the daemon's grouping capability or a global group
roster. Therefore Overview cannot distinguish an unsupported host from one whose
metadata is unknown, or invent groups with no known project records. A minimal
future host addition would expose a read-only `groupingSupported?: boolean` in
the project-list response (including empty lists), preserved by the borrowed
client API. No host change is required for grouped rendering on workstation.6;
no host source was changed for this implementation.

The broad manifest SDK requirement does not assert that an unmodified stock
host provides these additions. The managed deployment lock records exact tested
host distribution, source revision and package hash. Missing APIs remain visible
as coverage errors; there is no fallback to an operation that loads an agent.

On Paseo `0.23.0` hosts enforcing plugin RPC and settings scopes, Overview's
`summary` RPC retains the upstream `daemon.manage` owner/admin default and host
Appearance settings remain owner/admin-scoped; collaborator/scoped clients without
`daemon.manage` do not receive the server summary RPC or edit host-shared
Appearance settings.

Accept a new payload against the exact packaged host, not the manifest literal
alone. Record the plugin source commit, payload hash and package hash separately,
then confirm both app and daemon admission. With a dirty Codium editor and
Overview subscribed, exercise `C1 -> null -> C2` and direct `C1 -> C2` client
swaps: exactly one event and timeline observation may remain, the passive roster
and `projects.getIcon` bytes must come from the current host client, and an icon
revision must replace the cached bytes. Real host removal must release those
subscriptions and must not replay the old host. The exact packaged-plugin runner
remains `acceptance/packaged.cjs`; the 0.14.0 candidate targets the retained exact
`0.22.4-workstation.1` package and uses `required` for chat previews, client approval
and predecessor rollback. Source verification does not replace this packaged-host
acceptance. The installed Overview 0.13.2 payload is the current rollback input;
future host upgrades need their own exact package/plugin validation.

Historical rollback: to roll back Overview 0.13.1 on workstation.6, select the retained 0.13.0
payload on that same host version. Keep 0.12.9 for earlier recovery. The older 0.12.8 payload belongs to the
0.21.2 host rollback. Verify the exact package and plugin pair before switching.

## Installation

Follow the fork's
[pinned local installation instructions](https://github.com/alexhopeoconnor/paseo/tree/workstation#optional-workstation-plugins).
They select an exact source commit, install locked production dependencies in Docker
and register the prepared directory with `paseo plugin add /absolute/plugin/directory`.
A direct Git-source installation does not prepare those dependencies. Keep the
registered directory in place and use a separate directory for each reviewed update.
No private infrastructure repository or shared artifact registry is required.

## Development and packaging

Three.js, D3 hierarchy and Floating UI DOM are locked production dependencies. Paseo's
existing compiler bundles them; the host supplies React, React Native, Zod and
the plugin SDK. The browser renderer loads behind a platform guard. There is no
separate website, renderer build step or native companion.

Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test` in the reviewed
plugin Docker builder. The TypeScript configurations separately check the
cross-platform screen, browser-only scene and server handlers. The tests cover
ownership, passive host reads, snapshot races, icon revisions, activity bounds,
empty-to-populated loading, suspension, stable identity, explicit grouping,
operational projection, search/finder ranking, contrast adjustment, scoped
workspace views, representative 319/1,000-agent fixtures,
branch layout, routed geometry, preview assembly, fullscreen ownership, bounded
depth, once-only pulse/feed arrivals, persisted appearance, multi-host isolation,
archive/background presentation, structured communication dedup and room
projection. Activity and icon updates preserve packed positions.
Heartbeat-only frames reuse node presentation, routes and activity aggregation;
unchanged overlay properties are not rewritten. Cloud particle motion runs in
GPU shaders from cached offsets and per-project state. Cloud targets, clock
advancement and arrivals are combined before drawing, with at most one room-field
calculation per render. Particle phase alone does not rebuild the field; its
working buffers and unchanged inputs are retained.

Automatic depth continues simulating smoothly, but changes smaller than 0.2 CSS
pixels at the graph's bounds accumulate before being displayed. Graph geometry,
HTML nodes, anchors, cloud projection and route endpoints share that displayed
transform. Only moved projects refresh their screen geometry and routes;
selection and explicit navigation remain immediate. Background-only frames reuse
the field without layout or route work. Structural changes may expand an affected branch.

An optional managed workstation installation uses lock schema 5 and recipe 1: signed source,
pinned Docker inputs, normal production dependencies and exact host validation.
Build, deploy, status and rollback use the existing `paseo-plugin.sh --plugin
overview` workflow. The plugin has no required persisted settings or companion.
Appearance is its only settings document. An older saved Visibility document
is unused and remains stored without migration or deletion.
The machine repository owns deployment locks and recovery instructions; completed
artifacts are immutable.

Compatible rendering updates reload only this plugin on the existing host.
Retain the previous artifact for rollback and use the ordinary application backup
schedule. They do not require a host/Codium cutover or additional full backups.
Artifact integrity and visual acceptance are verified separately.

Reusable compiled browser, native-component and exact-package checks live in
[`acceptance/`](acceptance/README.md). Run them in the pinned build environment;
fixtures are sanitised and evidence stays outside Git. Native JavaScript and Hermes checks guard the browser/native boundary. Repeat
physical-phone acceptance when native behaviour changes or a native regression
is found; browser-only rendering changes do not add an unrelated device gate.

## Source layout

- `index.client.tsx`, `client/screen.tsx`, `client/native.tsx`: contributed UI, default readable overview wiring and Spatial/native switching.
- `client/header.tsx`, `agent-details.tsx`, `shared/presentation.ts`, `client/presentation.ts`, `client/scene/navigation.ts`: toolbar, agent details, session navigation/history and keyboard focus/anchor restoration.
- `client/operations.ts`, `client/search.ts`, `client/operational-view.tsx`, `client/finder.tsx`, `client/inspector.tsx`, `client/readable-theme.ts`: readable fleet/project/workspace surfaces, status filtering, catalogue search, contrast adjustments and read-only inspector.
- `client/focus-view.ts`, `shared/renderer.ts`: scoped workspace relationship projection (diagram cap above 60 agents) and renderer contracts.
- `client/logical-projects.ts`, `client/project-filter.ts`, `client/appearance-policy.ts`: logical-root grouping, multi-project filter projection and effective appearance policy.
- `client/native-layout.ts`, `native-node.tsx`, `native-motion.ts`: touch graph.
- `client/identity.ts` and `client/appearance.ts` define visual identity and styling.
- `client/status.ts` and `client/collapse.ts` classify routine completion attention and group settled branches.
- `shared/settings.ts` defines the host's Appearance document. `client/settings.tsx` reads and edits it.
- `client/hosts.ts`, `host-api.ts`, `transport.ts`, `store.ts`, `rosters.ts`, `icons.ts`: independent passive host observation.
- `client/communications.ts`, `activity.ts`, `assistant-preview.ts`, `event-preview.ts`, `bubbles.ts`, `status.ts`: bounded provenance, activity and previews.
- `shared/hosts.ts`, `shared/model.ts`: host-qualified composition and freshness contracts.
- `client/normalize.ts`: ownership and display model.
- `client/layout.ts`, `geometry.ts`, `routing.ts`, `routing-scene.ts`: branch layout, collision checks and obstacle-aware route search.
- `client/scene/delegation.ts`: delegation routes and attachment points across project depth changes.
- `client/web.ts`, `client/scene/`: browser rendering and accessible overlays.
- `index.server.ts`, `server/api.ts`, `shared/rpc.ts`: read-only host bridge.

No project icons, chat history, provider credentials or generated client bundles
are checked into this repository.
