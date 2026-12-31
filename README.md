# Paseo Overview

> Developed and supported for the [workstation fork](https://github.com/alexhopeoconnor/paseo/tree/workstation).
> Build and install locally from reviewed source. Binary release assets are not published.

Overview is a read-only Paseo plugin for following projects, workspaces and agents
across configured hosts. **Graph** opens by default. **Cards** groups work by
project and host and lets you filter by status. Use [the guide](OVERVIEW.md)
for navigation, controls and the graph key.

View choice, filters and up to 20 return points stay in the client session.
Appearance preferences belong to the host where Overview is installed. Viewing
a different host does not change that owner. Logical project IDs are for
display only. Overview never writes grouping changes or passes a logical ID
to a host API.

## Observation and coverage

Overview borrows the application's existing APIs for the included configured hosts
and reads their projects, workspaces and public agents, including background
workspaces. It opens no additional host connections. Each host owns an independent
observation store and freshness state. Other hosts keep updating when one slows
down or disconnects. Project references, native identities and events include the
host ID.
Cross-host delegation is shown only when explicit parent metadata and both known
endpoints are available. Ownership and activity totals remain local. Overview
observes current activity without fetching chat history.

Overview never prompts, stops or archives agents, answers permissions, changes
metadata or clears attention. **Open chat** deliberately navigates into the normal
Paseo chat screen on the agent's owning host, where that screen's usual behaviour
applies. Missing APIs remain visible as coverage errors.
Overview never loads an agent to fill a coverage gap.

Optional public fields report archive progress, background work and passive
waiting. `waitingOn` takes precedence over counted `backgroundWork`. Neither
implies a permission request. Missing fields on older hosts remain unknown.

Structured `tool_call.agentMessage` deliveries are reduced to identity,
host-qualified sender and recipient, kind, observation time and expiry. No
delivered text is retained. An omitted sender host defaults to the recipient’s
host. Invalid provenance may produce ordinary tool activity only. Timeline
replays are ignored and duplicate deliveries are deduplicated across epochs,
reconnects and store replacements.

- Browser observation keeps up to 512 recent deliveries for about five minutes.
  Native clients collect passive rosters without activity timeline subscriptions.
- Each host store and the coordinator track up to 1,024 semantic identities.
  At capacity they retain unexpired IDs and decline new identities until the
  window expires. A declined delivery can still contribute ordinary message
  activity. This bounds memory and limits duplicate suppression under overload.
- Project filtering affects rendering. Hidden projects keep current roster,
  status and icon information. Showing them again never replays retained events.
- Activity bubbles show at most 240 graphemes. An oversized first response
  publishes a bounded excerpt immediately. Later updates arrive about once
  a second and add no activity.

Native subagent coverage is the daemon's known resident roster. An unloaded parent is
labelled unavailable. Archived subagents stay hidden in passive snapshots and
live updates. Archive updates advance observation cursors without producing
activity. Replayed descriptors and snapshot refreshes also stay quiet. Overview never creates, resumes or loads a provider
session to fill that gap. Quiet working agents retain their reported status. Elapsed
silence is not a failure signal. Suspension retains the last coherent children, icons,
selection and expansion, and resumption reconciles fresh passive snapshots without
briefly removing branches or replaying old activity. Pending reads say **Updating**.
Failed reads retain **Last known** information.

## Performance and update behaviour

Event-only publication reuses normalized graph collections and the composed
multi-host graph. Directory, roster, icon and freshness signals invalidate those
caches. The renderer uses the complete catalogue for lifecycle reconciliation and the
filtered view for geometry, counts and visible effects. Ordinary activity, heartbeat
and status publications preserve layout, node centres, connector lengths, routes and
camera, and unchanged labels, badges and ARIA text avoid DOM writes. Host and project
filter changes request one readable refit. Membership, group expansion, focus and
resize reconcile layout only when their inputs change. Static delegation routes are
reused when the endpoints, obstacle geometry and viewport match.

The background room uses a compact power-of-two texture, starting at 16 project rows
and growing only when needed up to the existing 4,096-row limit. Field updates flush
at most once before each render. Subpixel movement below 0.2 CSS pixels accumulates
before a displayed transform commits, and graph geometry, HTML nodes, anchors, cloud
projection and route endpoints share that resolved camera transform.

Opening a large catalogue or expanding a branch still runs synchronous routing.
Hardware performance and the reported graph-wide green flash remain open verification
items. See the [matched benchmark procedure](acceptance/README.md#graph-comparisons)
for measurement limits.

## Host requirements

The manifest admits stable cores `0.17.6`, `0.19.0`, `0.21.1`, `0.21.2`,
`0.21.5`, `0.22.4` and `0.23.0`, including workstation builds with those cores.
The host must also provide two workstation additions.

- `paseo.projects.getIcon(projectId)` returning the effective project icon.
- `paseo.agents.ref(id).providerSubagents.snapshot()` returning a passive roster, its
  availability and a generation/revision cursor.

The snapshot host advertises `providerSubagentSnapshots`. Descriptor updates carry
their cursor and historical hydration updates carry `replayed: true`. Cursor-less
updates invalidate the snapshot instead of being treated as an ordered stream.

Grouping uses the descriptors returned by `paseo.projects.list({ sync: {} })`
and `project.update`. Explicit `null` means ungrouped. An absent field means
**grouping unknown**. Overview has no independent capability flag for grouping
and cannot infer groups from similar names.

On 0.23.0 hosts enforcing plugin RPC and settings scopes, the `summary` RPC
and host-shared Appearance edits require owner or admin access
(`daemon.manage`).

## Installation

Follow the fork's
[pinned local installation instructions](https://github.com/alexhopeoconnor/paseo/tree/workstation#optional-workstation-plugins).
They select an exact source commit, install locked production dependencies in Docker
and register the prepared directory with `paseo plugin add /absolute/plugin/directory`.
A direct Git-source installation does not prepare those dependencies. Keep the
registered directory in place and use a separate directory for each reviewed update.
No private infrastructure repository or shared artifact registry is required.

## Development and packaging

Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test` in the pinned
Docker builder. The TypeScript projects check the shared screen, web scene
and server separately against the locked `@getpaseo/plugin` SDK. The host
compiler bundles Three.js and Floating UI DOM. Paseo supplies React, React
Native, Zod and the plugin SDK. The browser renderer loads behind a platform
guard.

Follow the [acceptance instructions](acceptance/README.md) for compiler,
Hermes, UI and packaged checks. Record the source revision, prepared directory
digest, host distribution and package hash separately. Keep generated output
outside Git and retain the previous artifact and its approval for rollback.

Managed workstation installs use lock schema 5 and recipe 1 with
`paseo-plugin.sh --plugin overview`. The machine repository owns deployment
locks and recovery instructions. Appearance is the only active settings
document. An older Visibility document remains stored and unused.

No project icons, chat history, provider credentials or generated client bundles are
checked into this repository.
