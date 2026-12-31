# Overview

Use **Graph** to follow activity and ownership across hosts. Switch to **Cards**
to scan project summaries or filter for work that needs attention. Both views
share the current project, workspace and selected agent. Switching preserves
the camera and adds no Back step. A fresh session opens Graph.

**Looking for a particular agent?** Use Paseo’s search. To review errors, choose
**Cards → Status → Errors**, open a matching project, then select a workspace
and an agent. Check **Host** in the details before choosing **Open chat**.

## Hosts, projects and counts

Choose **All hosts** or one host. Open **Projects**, check the copies you want,
then choose **Apply**. The search field in this picker narrows the choices.
A group checkbox toggles all its known copies. **Cancel** or Escape discards
the draft. **Show all** includes future projects. Clearing every checkbox and
applying shows no projects. Changing hosts resets the project filter.

- A linked project counts once. **Host copies** counts the selected records
  behind those projects. Equal names alone never join projects. The first known
  member supplies the group name and available icon, with a letter fallback.
- Workspaces stay under their actual host. **Unassigned** areas hold work that
  has no known project. They are separate from the project count.
- Totals count each known workspace, managed agent and native subagent once,
  including agents folded into a group. **?** means the count is unknown.
  A native roster that has not loaded is different from a confirmed empty one.
- **Updating** and **Last known** flag incomplete or stale information. An
  unrelated offline host cannot turn a known zero in a workspace or Unassigned
  area into **?**. Temporary disconnection preserves the last coherent view.

**Back** returns to the previous location and restores the list position or
graph camera. Use **Projects** or the project breadcrumb to go up directly.
A changed project filter reframes the selected set and preserves expansion
preferences. If a filter removes your selected agent from the project set, or
the host confirms its removal, Overview clears the selection with a notice.

## Graph

The graph can extend beyond the screen so icons and labels stay readable.
Select a project or workspace to bring its branch forward. Hover over an agent
or focus it with the keyboard to read its name.

| To | In the browser |
| --- | --- |
| Pan | Drag the background, scroll horizontally or use Shift-wheel. |
| Zoom the graph | Scroll over the graph to zoom around the pointer, or use **Zoom in** and **Zoom out**. |
| Zoom the page | Use the browser’s zoom controls. Overview passes Ctrl/Cmd-wheel and browser pinch gestures through. |
| Return to readable size | **Reset** frames the focused branch. At the top level it centres the project with the most agents at 100% graph zoom. |
| See the whole map | **Fit all** shows all project roots together. Labels may be small at this scale. Use **Reset** to return. |
| Follow a branch by keyboard | Up goes to the parent, Down to the first child, Left and Right cycle siblings, and Home returns to the project root. Tab and Shift+Tab reveal offscreen nodes. |
| Use the entire display | **Fullscreen** keeps Overview and its controls together on supported browsers. Escape exits fullscreen first. |

### Graph key

| Mark | Meaning |
| --- | --- |
| Pale solid branch | Ownership from project to workspace to agent and subagent. |
| Dashed line | Explicit delegation between workspaces, projects or hosts when a clear route exists. The agent stays with its owning workspace. |
| Solid directional arrow | A recent agent message, pointing from sender to recipient. Two-way exchanges can show both directions. |
| Blue highlight | Selected agent and its ownership path. Green activity remains separate. |
| Rounded animal tile or diamond | A workspace-level agent or a subordinate. Each animal stays tied to its host and agent ID. |
| **N inactive** | A folded branch of settled subordinates. Select to expand it and use **Collapse N** to fold it again. |
| Pulses, trails and bubbles | Current activity and short previews. A quiet heartbeat indicates reported work. |
| Grid streaks and clouds | Background effects. They carry no ownership information. |

Activity alone leaves positions, connector lengths and camera settings unchanged.
An archive can remove nodes while keeping the zoom and surviving selection.
Workspace Undo restores the archived work as the host republishes it.

An inactive group can include unread completions. Its summary keeps their unread
count. Direct workspace agents stay separate. Working, blocked, errored, selected
and unavailable agents remain visible, as do delegation endpoints and agents with
pending work or archive recovery.

## Cards

Select a project to see workspaces grouped by host. Open a workspace for named
agent rows, with subagents nested under parents. Agents that lack a workspace
appear under **Agents without a workspace**. Parentage and delegation describe
relationships. The host and workspace identify where the agent runs.

The **Status** menu appears in Cards. Choose **All**, **Errors**, **Needs input**,
**Working**, **Unread** or **Waiting**. The grid keeps projects and workspaces
containing matches. The workspace list shows matching agents. Filtered counts
appear alongside the totals. If the selected agent stops matching, it stays
inspectable until you close it. **Clear status filter** restores the full list.

Use Up and Down to move through agent rows or Home and End to jump to either end.
Enter opens details. On smaller screens the details open in a dialog.

## Inspecting work

- **Needs input** indicates an explicit request such as permission. **Waiting**
  can mean passive waiting or counted background work. Silence alone never
  signals an error. **Unread** indicates a result you have yet to read.
- Archive progress appears separately as **Archiving**, **Archive incomplete ·
  children pending** or **Archive unresolved**. Follow any retry hint in chat.
- The browser shows recent message direction, counterpart, type and count for
  about five minutes. It keeps no delivered message text. Communication arrows
  fade within seconds. Pausing, hiding or filtering the graph never queues a
  replay. Reloading does not reconstruct earlier exchanges from chat history.

Inspection leaves unread state intact and never wakes a provider. **Open chat**
takes you to the normal Paseo chat on the owning host. A native subagent opens
its containing managed chat. Close details with Escape or the close control to
return focus to the original node or row. Clicking the graph background also
closes details. Press Escape again to go Back.

## Appearance, motion and native clients

Graph’s **Appearance** menu offers Follow Paseo, Light or Dark and an Animated,
Static or Off background. **Pause/Resume** controls animation while live status
and previews continue. Use **Settings → Plugins → Overview → Appearance** from
either view for the full controls, including background speed.

**Depth** adjusts the contrast between a focused project and its surroundings.
**Response** adjusts how quickly focus cues change. Neither changes spacing.
Settings are shared by clients of the host where Overview is installed.
Choosing a different host to view leaves the settings owner unchanged.

Reduced motion uses static cues. Hidden tabs and a view with no connected hosts
stop background animation. A background rendering failure leaves the graph usable.

Phones open on a native touch graph. Scroll and tap through projects and
workspaces, then tap an agent for details. Cards offers the same filters and
ownership information. The native graph runs without WebGL, preview bubbles
or communication notices.
