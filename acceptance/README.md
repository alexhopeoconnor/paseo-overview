# Operational acceptance additions

The 0.14.0 default is the readable Overview surface; Spatial is explicitly selected
for existing renderer checks. `operations-fixture.ts` adds a synthetic 30-root,
50-copy, 49-workspace, 319-agent, three-host catalogue and a 1,000-agent stress
case. The older renderer fixtures remain unchanged. Operational checks exercise
actual screen navigation with fixture observation; this is separate from the
prepared payload running on an exact packaged host. Screenshot inspection,
keyboard task completion and actual browser zoom evidence supplement geometry
assertions. RN-Web and Hermes evidence do not establish physical-device acceptance.

The new runners are:

- `operations-native.cjs`: the actual `OverviewScreen` native branch through React Native Web. A fixture-only entry sets `Platform.OS` to iOS before loading the screen. It checks readable startup, native Spatial drill-down/Back history, managed-chat routing and observer/settings preservation. SDK services and Modal are stand-ins; this is not physical-device or DOM-free evidence.
- `operations.cjs`: real `OverviewScreen` with fixture observation, settings and SDK Modal stand-ins. It verifies readable navigation, exact chat targets, return anchors, coverage, responsive panel switching and view disposal. Outputs go to `OVERVIEW_ACCEPTANCE_OUTPUT` (default `/out`). `OVERVIEW_UI_ONLY=1` skips the 1,000-agent stress check; `BUILD_ONLY=1` bundles without opening a browser; `KEEP_BUNDLES=1` retains generated bundles after a browser run; `OVERVIEW_BASELINE_SOURCE` selects an archived source snapshot. Run `operations-zoom.cjs` separately for actual browser zoom verification.
- `operations-zoom.cjs`: invokes `operations.cjs` with `BUILD_ONLY=1 KEEP_BUNDLES=1` to build `operations-candidate.js`, then uses an isolated full Chromium profile (`channel: 'chromium'`), loopback HTTP origin and task-only MV3 extension to set and read actual browser zoom via `chrome.tabs.setZoom/getZoom`. A passing result requires zoom 2, changed CSS viewport/DPR, visible task content, working context/Find/inspector/Back controls and focus return. CSS zoom and page-scale emulation are not substitutes.
- `operations-performance.cjs`: matched baseline/candidate bundles selected by `OVERVIEW_PERF_BASELINE_BUNDLE` (default `/baseline-output/operations-baseline.js`) and `OVERVIEW_PERF_CANDIDATE_BUNDLE` (default `/out/operations-candidate.js`), with `OVERVIEW_PERF_MODE` (`both`, `baseline`, or `candidate`), `OVERVIEW_PERF_REPETITIONS` (`>= 10`, default `12`), `OVERVIEW_PERF_OUTPUT` (default `OVERVIEW_ACCEPTANCE_OUTPUT` or `/out`), and optional source metadata (`OVERVIEW_PERF_BASELINE_SOURCE`, `OVERVIEW_PERF_BASELINE_SOURCE_SHA`, `OVERVIEW_PERF_CANDIDATE_SOURCE`, `OVERVIEW_PERF_CANDIDATE_SOURCE_SHA`). It records the configured number of measured selections after warmup (12 by default), first content, preview-only updates, sparse and 1,000-agent cases, separating in-browser event-to-paint latency from automation time. Run both sequentially without concurrent browser verification. Software-rendered results are diagnostics, not hardware acceptance.

The fixture has the same fleet cardinalities as the review screenshot, with synthetic names and representative statuses; it does not reproduce the screenshot's working/unread distribution. Compact panels and 200% browser zoom need task completion and screenshot inspection, not only overflow checks. Custom non-hex palettes and physical devices remain separate accessibility checks.

# Overview acceptance runners

These runners exercise the real renderer and native components with sanitised
fixtures. They supplement the focused Vitest tests. Fixture project names,
messages and IDs are synthetic; do not copy real chat or roster data here.
Each valid `logicalGroupId` produces one icon-bearing project root. Its direct
children are host-labelled workspaces. Require zero member project hit targets,
including for an empty three-host group. The focused header reports per-host
coverage and unknown counts use `?` where zero cannot be confirmed. The picker
toggles real member project IDs. Applying a changed filter returns to the
filtered overview. Back restores explicit navigation history; Fleet and the project breadcrumb navigate directly to ancestors. Open chat
must target the original host even with duplicate local IDs.
The manifest test asserts the literal
`0.17.6 || 0.19.0 || 0.21.1 || 0.21.2 || 0.21.5 || 0.22.4 || 0.23.0` admission range for
Overview 0.14.0; the host still performs
the semver check, and packaged acceptance remains the evidence that an exact host payload is admitted. The 0.14.0 prepared candidate targets installed `0.22.4-workstation.1`; admission of `0.23.0` is retained from the signed compatibility baseline and is not a claim that 0.23.0 is installed. The older advertised stable cores
remain accepted. Candidate-host acceptance must separately verify passive
snapshot capabilities, projectless directory pages and absent null-ID icon
requests, archive/upsert cursor ordering, rewind, reconnect, replay suppression
and newer reactivation; manifest admission alone does not establish those APIs.

- `renderer.cjs` bundles the actual foreground and perspective-background passes.
  It checks cold loading, grouping, readable nodes, selection, stable depth
  centres and safe growth; matching graph/cloud projection; activity-admitted
  feeds and arrivals; rendered room/cloud structure in both themes; live
  appearance changes; pause/static/off/reduced-motion/visibility; shader
  isolation and disposal. Instrumentation stays in the fixture. Pixel evidence
  accompanies geometry assertions: nonzero attributes alone are not visual
  acceptance. An online empty room may show sparse decorative transit; these
  streams have no cloud destination and never create observed activity.
  Two-host fixtures verify duplicate local IDs, isolated disconnect cleanup,
  retained selection and unchanged overlay geometry during heartbeat-only frames.
  Project-filter checks distinguish the complete catalogue from the rendered
  subset, verify one explicit refit, empty selection, retained eligible details,
  hidden DOM/cloud removal and no event replay on reveal.
  Confirmed removals retain surviving presentation and use fresh fitting when
  visible packing changes. Native roster unloading remains distinct. Structured
  communication routes survive Background Off and are consumed on Pause,
  filtering, hiding and remounting instead of replaying later.
  Geometry comparisons wait for an observed stable reference. The quiet-project
  return check retains its monotonic and final-size assertions after enough
  rendered animation time has elapsed; transform time is capped per frame.
  These bounded readiness checks accommodate slow software-rendered frames.
  They do not establish a 1.4-second wall-clock settling time or a frame within
  150 milliseconds. Retain actual frame times and use the separate performance
  runs to assess responsiveness.
- `performance.cjs` connects to an explicitly supplied isolated hardware-browser
  CDP endpoint. It records frame intervals, browser main-thread/script work,
  resource counts and automated pointer-selection timing. It rejects software
  rendering; its timings are observations of the tested machine, not universal
  performance guarantees. Matching no-event on/off runs remain comparable; a
  separate streaming scenario exercises event admission and bubbles. Counters
  distinguish layout, overlay positioning, transient placement, field rebuilds
  and uploads, committed project transforms and route synchronization. Cloud
  texture upload bytes and content mutations are counted separately. Frame
  intervals include p95/p99, the longest interval, and counts above 33/50 ms;
  the intentional 15 FPS background cadence is reported separately. The fixture
  drives renderer publication directly, so store normalization/composition reuse
  is established by focused store/protocol tests rather than invented renderer
  counters. Filtered-subset measurements are separate from unfiltered comparisons. Compare
  both main-thread work per second and per rendered frame using the same fixture,
  viewport, pixel ratio, activity schedule and settings. Record a source baseline
  before edits; do not compare synthetic fixture totals directly with live-roster
  totals. Counters assert one field flush per render, unchanged-field reuse and
  retained geometry during heartbeat-only frames. Unit tests cover exact field
  equivalence and accumulated subpixel transform commits.
  A separate communication/feed burst checks route bounds and released geometry,
  captures real cloud arrivals and decay, and exercises resize, endpoint removal,
  hiding and remounting. These samples do not replace the matched baseline.
  A same-frame impact/control pair also isolates the local arrival at unchanged
  phase, sustained energy, geometry and room field, recording its committed impact
  texel and changed pixels. These canvas-only crops exclude HTML overlays.
  Distinguish an Overview-local theme update from the current host's global
  appearance boundary: the latter remounts screen contents and reloads passive
  rosters/icons. Renderer identity preservation applies to local appearance
  changes and fullscreen, not an upstream screen remount.
- `native-preview.cjs` renders the actual native graph and shared header through
  React Native Web at a phone viewport, with touch and a device pixel ratio of 2.
  It checks scope/count agreement, avatars, groups, 44-pixel collapse controls and
  initial primary-agent framing. The draft project picker checks checkbox state,
  Apply/Cancel, Show all, explicit empty selection and Back to the filtered root.
  A paired-phone check covers those interactions plus expansion and Open chat.
  The native-only fixture includes a mixed finished/idle/closed/canceled group;
  both native runners check its accessibility summary and the expanded visible
  outcomes and member selection.
  The same runner renders shared agent details with archive recovery, recent
  communication and known/unknown background work, including the Open chat
  touch target. These are rendered component checks, not physical-device results.
  Communication metadata in this component fixture is supplied explicitly; the
  native screen does not enable the browser's activity timeline subscriptions.
- `native-compact-touch.cjs` checks the direct inactive-group interaction at
  320- and 390-pixel widths and the desktop header. Touch and keyboard activation
  must focus the owning workspace and expand its real members without selecting
  a synthetic agent or opening a group dialog. It also checks touch targets and
  that a metadata update preserves a manual pan. This uses React Native Web and
  an SDK UI stand-in; it is not a physical-phone test.
- `native-interaction.cjs` runs the same native components without a DOM or
  Three.js. Native primitives and animation scheduling are mocked so phase
  continuity, obsolete callbacks, visibility, AppState, reduced motion and
  cleanup can be checked deterministically.
- `floating.cjs` exercises the actual browser positioner with long scrollable
  cards, short viewports, corner anchors, CSS zoom, a bordered/scrolled offset
  parent, rapid updates and Escape. It asserts graph containment with a 12-pixel
  margin and confirms that opening the card does not change graph dimensions.
- `compile.mjs` uses the Paseo plugin compiler and checks the compiled native
  boundary. It requires the Linux Hermes compiler in the prepared host
  environment, by default at
  `/fork/node_modules/hermes-compiler/hermesc/linux64-bin/hermesc`, and fails if
  that binary is missing or exits nonzero.
- `packaged.cjs` exercises the selected plugin directory on an exact host
  package, including screenshot-based room structure, theme and
  pause checks, host-persisted appearance controls, additive streaming previews, actual element fullscreen,
  preserved selection/expansion, project multi-selection and filtering, explicit exit and navigation cleanup. Fullscreen
  tests use a real user click and inspect `document.fullscreenElement`; controller
  mocks alone are not fullscreen acceptance.
  Its `multi-host.cjs` helper starts a second isolated daemon from that same
  package, with no Overview installation, and checks borrowed remote reads,
  host/project menus, correct-host chat navigation and offline retention.
  The fixture adjusts directory pages and rosters in text WebSocket messages
  and forwards binary frames intact. Its delayed-roster restore check dispatches
  a synthetic visibility event. An actual tab-hide or minimise measurement needs
  an observed browser visibility transition.
  Light-mode movement must change enough composited pixels with a meaningful
  contrast delta; merely changing a few pixel values is insufficient.
  Structured provenance is sent through the real client/daemon path and must
  remain discoverable in recipient details after the transient pulse expires,
  without retaining the message body. A real dense-workspace archive must remove
  its entities, preserve the canvas and a surviving selection, enlarge the
  remaining graph, and match the established explicit-fit result. That comparison
  waits for the fixture's delayed native roster before measuring either layout,
  and retains the compared geometry. Workspace Undo restores the fixture through
  the host API. Recovery failure labels are covered
  with controlled observation/component fixtures; this runner does not introduce
  another host archive-failure implementation or claim to retest its internals.
  A legacy visibility document is seeded in the disposable home and must remain
  untouched and ignored across install, graph use and predecessor restoration.
  The required long-response preview waits for the current timeline subscription
  acknowledgement and requires a visible, hit-testable bounded bubble. Earlier
  preview misses remain evidence; this readiness condition is not a product fix.

Browser screenshots and JSON results go under `/out` in the container, or the
path selected by `OVERVIEW_ACCEPTANCE_OUTPUT`. Keep outputs outside Git. Chromium
uses software rendering for these checks, so its timings do not establish GPU
performance on a user's workstation. Native Web rendering and mocked component
checks do not establish physical-device behaviour. Choose checks for the changed
behaviour: browser-only presentation changes retain native compilation coverage;
repeat native interaction or paired-phone acceptance when native behaviour changes
or a native regression is found. Run focused unit tests while editing and let the
artifact builder perform its final declared checks. Repeat affected checks after
fixes rather than rerunning every runner after documentation or lock-only edits.
Select the relevant browser or native runner for the behaviour under test.
For an Overview-only release, accept the candidate against
the selected current host package. Testing another host release is necessary
only when that compatibility is part of the release promise; two instances of the
current package can establish cross-host identity behavior. Retain the previous
Overview artifact and its current-host approval for plugin rollback.

Inspect the saved full, selected, activity and dark-theme captures after a pass:
the floor/wall, feeds and faint clouds must be noticeable at normal browser zoom while labels, ownership links,
bubbles and details remain readable. Use the normal workstation browser for
hardware frame-time, draw-call and pointer-response conclusions.

Use the existing pinned build environment. Set `OVERVIEW_FORK_CHECKOUT` to its
prepared Paseo source with installed build dependencies, `OVERVIEW_SOURCE` to the
plugin checkout with its locked dependencies installed, and `OVERVIEW_BROWSER_CACHE`
to the matching Playwright cache. Evidence goes in
`/tmp/overview-010` in this example:

```bash
mkdir -p /tmp/overview-010
overview_check_image=$(jq -r .checkBuilderImage "$OVERVIEW_FORK_CHECKOUT/fork-release.json")

docker run --rm --init --user 1000:1000 --network none --shm-size 2g \
  --mount "type=bind,src=$OVERVIEW_FORK_CHECKOUT,dst=/fork,readonly" \
  --mount "type=bind,src=$OVERVIEW_BROWSER_CACHE,dst=/cache/playwright,readonly" \
  --mount "type=bind,src=$OVERVIEW_SOURCE,dst=/plugin,readonly" \
  --mount type=bind,src=/tmp/overview-010,dst=/out \
  --mount type=bind,src=/usr/share/fonts,dst=/usr/share/fonts,readonly \
  --workdir /plugin \
  --env npm_config_cache=/tmp/npm \
  --env XDG_CACHE_HOME=/tmp/cache --env XDG_DATA_HOME=/tmp/data \
  --env PLAYWRIGHT_BROWSERS_PATH=/cache/playwright \
  "$overview_check_image" \
  node /plugin/acceptance/renderer.cjs
```

With the same mounts, workdir `/plugin`, and writable `/tmp` cache environment variables (`npm_config_cache=/tmp/npm`, `XDG_CACHE_HOME=/tmp/cache`, `XDG_DATA_HOME=/tmp/data`), run `node node_modules/vitest/vitest.mjs run`, `npm run typecheck`, `OVERVIEW_ACCEPTANCE_OUTPUT=/out node /plugin/acceptance/operations.cjs`, and separately `OVERVIEW_ACCEPTANCE_OUTPUT=/out node /plugin/acceptance/operations-zoom.cjs`. For `operations-performance.cjs`, additionally mount the archived baseline checkout read-only at `/baseline` and a writable baseline output directory at `/baseline-output` (using `--cpus 2 --memory 4g` to bound software runs consistently).

For changes to those components, select `native-preview.cjs`, `floating.cjs` or `native-interaction.cjs`. The native
interaction runner needs neither the browser cache nor the font mount. Read
`compile.mjs` for its exact output requirements before running it. With the same
`/fork`, `/plugin` and `/out` mounts, its successful compiler command is:

```bash
node --import /fork/node_modules/tsx/dist/loader.mjs /plugin/acceptance/compile.mjs
```

Mount the host's usable UI and emoji fonts for visual checks. The minimal build
image alone may render fallback boxes for emoji; that is an acceptance environment
problem rather than evidence that the graph's identity glyphs work. Inspect the
saved full, selected, activity and phone screenshots after the assertions pass.

The packaged-plugin acceptance remains separate: install a prepared plugin
directory into a daemon run from an exact package, then verify navigation and RPC
behavior. Set:

- `OVERVIEW_TEST_DEB`: retained exact package file.
- `OVERVIEW_TEST_PLUGIN_DIR`: prepared plugin directory containing
  `paseo-plugin.json`, `package.json`, the entry sources and any production
  `node_modules` the plugin imports.
- `OVERVIEW_EXPECT_RUNTIME_VERSION`: exact daemon version.
- `OVERVIEW_EXPECT_PACKAGE_SHA256`: retained package SHA256.
- `OVERVIEW_EXPECT_CHAT_PREVIEW_SETTINGS`: `required` or `not-applicable`.
- `OVERVIEW_EXPECT_CLIENT_APPROVAL`: `required` for a host with the client-execution approval sheet, or `not-present` for a host without that feature.
- `OVERVIEW_TEST_ROLLBACK_PLUGIN_DIR`: read-only directory containing the previous approved payload. Supply it for release acceptance to exercise both revisions against the same saved Visibility and Appearance documents.
- `OVERVIEW_EXPECT_ROLLBACK`: set to `required` for a release run so a missing predecessor fails the check.

For the supported workstation packages, use `required` for chat previews on
every host. Set client approval to `not-present` on `0.17.6-workstation.2` and
`required` on `0.19.0-workstation.1`, `0.21.1-workstation.N`, `0.21.2-workstation.N`,
`0.21.5-workstation.N`, `0.22.4-workstation.N` and `0.23.0-workstation.N`. On the latter hosts the harness
exercises the approval sheet for the exact plugin and serving host in its isolated
browser. The 0.14.0 candidate targets the retained exact `0.22.4-workstation.1`
package, with the installed 0.13.2 Overview payload as its rollback predecessor.
The manifest also retains `0.23.0` admission through its stable core; testing or
deploying that future host package is a separate operation. Bind each recorded
pass to the exact prepared-payload content identity and package SHA, not just a
version label or source-checkout result.

Every run requires the expectation values. The harness hashes the package before
starting the daemon and fails on mismatch, then reads the prepared directory's
ordinary plugin manifest identity. Missing or invalid inputs fail before the
daemon starts. Do not pass `OVERVIEW_TEST_ARTIFACT` or mount `/artifact`; those
inputs are rejected with a migration message.

Prepare the directory from the reviewed public checkout. Overview needs its locked
production dependencies (`three`, `d3-hierarchy` and `@floating-ui/dom`):

```bash
overview_plugin=$(mktemp -d /tmp/paseo-overview-plugin.XXXXXXXX)
overview_output=$(mktemp -d /tmp/paseo-overview-acceptance.XXXXXXXX)
overview_check_image=$(jq -r .checkBuilderImage "$OVERVIEW_FORK_CHECKOUT/fork-release.json")
git -C "$OVERVIEW_SOURCE" archive HEAD | tar -xf - -C "$overview_plugin"
docker run --rm --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$overview_plugin,dst=/work" --workdir /work \
  --env npm_config_cache=/tmp/npm "$overview_check_image" \
  npm ci --ignore-scripts --omit=dev
```

Then run, after selecting the tested package's version and hash:

```bash
docker run --rm --init --user "$(id -u):$(id -g)" --network none --shm-size 2g \
  --mount "type=bind,src=$OVERVIEW_FORK_CHECKOUT,dst=/fork,readonly" \
  --mount "type=bind,src=$OVERVIEW_BROWSER_CACHE,dst=/cache/playwright,readonly" \
  --mount "type=bind,src=$OVERVIEW_SOURCE,dst=/plugin-source,readonly" \
  --mount "type=bind,src=$OVERVIEW_TEST_DEB,dst=/inputs/package.deb,readonly" \
  --mount "type=bind,src=$overview_plugin,dst=/plugin-dir,readonly" \
  --mount "type=bind,src=$OVERVIEW_PREVIOUS_PAYLOAD,dst=/previous-plugin,readonly" \
  --env OVERVIEW_TEST_PLUGIN_DIR=/plugin-dir \
  --env OVERVIEW_TEST_ROLLBACK_PLUGIN_DIR=/previous-plugin \
  --env OVERVIEW_EXPECT_ROLLBACK=required \
  --env "OVERVIEW_EXPECT_RUNTIME_VERSION=$OVERVIEW_EXPECT_RUNTIME_VERSION" \
  --env "OVERVIEW_EXPECT_PACKAGE_SHA256=$OVERVIEW_EXPECT_PACKAGE_SHA256" \
  --env OVERVIEW_EXPECT_CHAT_PREVIEW_SETTINGS=required \
  --env "OVERVIEW_EXPECT_CLIENT_APPROVAL=$OVERVIEW_EXPECT_CLIENT_APPROVAL" \
  --mount "type=bind,src=$overview_output,dst=/out" \
  --mount type=bind,src=/usr/share/fonts,dst=/usr/share/fonts,readonly \
  --env XDG_CACHE_HOME=/tmp/cache --env PLAYWRIGHT_BROWSERS_PATH=/cache/playwright \
  "$overview_check_image" \
  bash /plugin-source/acceptance/package-container.sh
```

The script extracts the package into a temporary container directory and starts
an isolated daemon home with a fixture provider. It never reads or restarts the
workstation's running Paseo daemon. Omit the `/plugin-dir` mount and
`OVERVIEW_TEST_PLUGIN_DIR` to test the `/plugin-source` checkout instead. Results
report `origin` as `prepared-plugin-directory` or `source-checkout`; neither is an
approval record. Repeat prepared-directory acceptance on each package you select.

A successful `required` run must include both `bounded Overview previews independent
of chat preferences` and `stock chat preview disable/enable and one-way expansion`
in `results.json`'s `checks`. The check turns the isolated browser setting off and
on, verifies full chat text and one-way expansion, and confirms Overview's own
preview remains bounded. The report records the expectation and the checks
actually performed. A new version label does not automatically skip chat
coverage. Do not accept a source-checkout result as evidence for a prepared
directory, or modify the selected package.

Keep completion evidence explicit: source-checkout success, prepared-directory
success, hardware measurements and live visual acceptance are separate results. A
report must identify the exact plugin manifest identity, package hash and daemon
version under test; software-rendered frame timings do not establish real-GPU
performance. The fixture's `?performance=1` mode retains frame timestamps while
skipping expensive diagnostic scene traversal. Its background toggle compares the
background on/off cost under the same foreground load. Off also removes
background scheduling and field updates.

For hardware measurements, start an isolated browser with local remote debugging
and its normal GPU enabled. Use its endpoint in the prepared acceptance environment:

```bash
OVERVIEW_BROWSER_CDP=http://127.0.0.1:9222 \
  node /plugin/acceptance/performance.cjs
```

The browser must reach the fixture HTTP server started by this runner; a container
on the same workstation therefore needs host networking for this check instead of
`--network none`. Keep the normal read-only source/dependency mounts and `/out`
output mount. Never attach this runner to a user's existing browsing profile.
The on/off/on comparison retains the same foreground. Quiet-cloud and empty-room
samples distinguish background animation from an idle scene. Pointer measurements include Playwright and event-loop
latency. Inspect the hardware screenshots as well as `performance-results.json`;
keep live deployed acceptance separate from this sanitised fixture.

## Captured routing comparison

`routing-performance.ts` compares immutable source snapshots using the sanitised
`test/fixtures/delegation-routing.json` workload. The fixture retains numerical
geometry and relationship structure from a catalogue capture. Raw names, messages,
paths, icons and daemon identities do not belong in the retained fixture. Capture
instrumentation belongs in a task-owned browser or fixture bundle, not in the
production renderer, and is excluded from timed runs.

Export each revision with `git archive` into a separate empty directory.
Mount the snapshots at `/baseline` and `/candidate` and the checkout containing
the harness at `/plugin`. Use the same fixture and prepared dependencies for both
commands. Keep all results outside Git.

```bash
node --import /fork/node_modules/tsx/dist/loader.mjs \
  /plugin/acceptance/routing-performance.ts \
  --source /baseline \
  --fixture /plugin/test/fixtures/delegation-routing.json \
  --dependency-root /fork --esbuild /fork/node_modules/esbuild \
  --output /out/baseline/result.json

node --import /fork/node_modules/tsx/dist/loader.mjs \
  /plugin/acceptance/routing-performance.ts \
  --source /candidate \
  --fixture /plugin/test/fixtures/delegation-routing.json \
  --dependency-root /fork --esbuild /fork/node_modules/esbuild \
  --output /out/candidate/result.json
```

Use separate output directories for every source and run so generated bundles
and the raw `categories/*.json` files remain available with the hashes recorded
in the combined result. Each warm depth and layout case includes its timing samples.
Verify a bundle's
hash before consuming it in a later profile; a generic output path may have been
overwritten by another invocation.

Mount `/baseline`, `/candidate`, `/plugin` and `/fork` read-only. Both source
snapshots need the same dependency resolution; do not install dependencies or
edit source between comparison runs. Run baseline and candidate serially, without
concurrent browser captures or other acceptance builds. Record source content,
fixture, harness and dependency identities alongside the runtime and environment.

Keep fresh-process cold results separate from warmed results. Each cold category
starts in a separate process. Warm measurements use one warm-up followed by ten
measured repetitions. For an even sample count, average the two middle values
for the median. Use nearest rank for p95 (the maximum for ten samples). The primary aggregate is
the sum of full depth-delegation planning times
for the fixed captured progression. Raw route-query timings are diagnostics and
are not added again to that aggregate. A layout batch includes layout and any
required depth-route planning; timing layout alone understates blocking work.
Report route availability and correctness as well as speed.

The test-only reference preserves the collision and search implementation from
`c6e4d31cf7e497bb7766aa70d9b409aac6075419`, including its `EPSILON` and unusual
numerical inputs. Blocked routes retain the original candidate order and strict
shortest-path tie rules. A clear straight segment is the canonical direct result;
floating-point near-ties may change a legacy detour's point representation.
Captured blocked-route geometry, depth ranges and availability must still match
the baseline exactly, and returned paths also receive clearance assertions.

The captured layout sequence identifies independent openings explicitly. Reuse
layout caches within one opening and reset the engine at an opening boundary;
the second window cannot inherit the first window's caches. These sequences
begin at the first retained loading state, rather than reproducing the entire
host application's hydration. Report seeded metadata/freshness, resize and group
update diagnostics separately from cold openings and the primary depth aggregate.

The renderer runner can additionally replay this captured workload:

```bash
OVERVIEW_ROUTING_FIXTURE=/plugin/test/fixtures/delegation-routing.json \
  node /plugin/acceptance/renderer.cjs
```

The remediation targets for the reference workstation and captured workload are
at least 90% lower aggregate routing time, layout-batch p95/maximum of 100/250 ms,
and return-interaction p95/maximum of 200/500 ms. Firefox acceptance also checks
that no routing-attributed stall lasts one second and that the complete graph
presents within one second after required inputs arrive. These targets are
acceptance criteria, not guarantees for arbitrary machines or catalogue sizes.

Record first opening, second-window opening, focus-only return and actual
hidden/minimised return separately. Calling the renderer's `setVisible` method is
a lifecycle fixture, not evidence that a real browser window became hidden.
Headless software rendering and Node algorithm timings do not establish hardware
Firefox performance. Keep affected-Firefox acceptance and the transient green
background explicitly pending when they have not been observed. Bind final
evidence to the signed source, prepared plugin payload and exact host package.

### Fixed collapse policy profiling

Use the same revision of the three `compact-profile-*` files for the baseline
and candidate. Build each pair of bundles from the corresponding verified
artifact's `payload/`. Use the original `test/fixtures/delegation-routing.json`
from the signed source. It contains the 210-node managed and 258-node full
catalogues. The runner checks its checksum. The current adapter only supports
the fixed policy; reproduce the historical mode comparison using its retained
historical adapter and bundles, not this version.

```sh
node acceptance/compact-profile-build.cjs \
  --source="$PAYLOAD" --source-id="$ARTIFACT_ID" --fixture="$FIXTURE" \
  --output="$BUNDLE_DIR" --esbuild="$ESBUILD_MODULE"
```

The builder writes separate timing and diagnostic bundles. Run each in a
private browser profile with the same headless browser, CPU and memory limits,
1196 × 996 viewport, DPR 1, paused motion and background off. Keep each result
directory and the bundle manifest. For example, use the following environment
for the candidate timing run.

```sh
OVERVIEW_PROFILE_BUNDLE="$BUNDLE_DIR/timing.js" \
OVERVIEW_PROFILE_BUNDLE_SHA256="$TIMING_SHA" \
OVERVIEW_PROFILE_FIXTURE="$FIXTURE" \
OVERVIEW_PROFILE_BROWSER="$BROWSER" \
OVERVIEW_PROFILE_BROWSER_SHA256="$BROWSER_SHA" \
OVERVIEW_PROFILE_OUTPUT="$NEW_RESULT_DIR" \
OVERVIEW_PROFILE_MODE=fixed OVERVIEW_PROFILE_KIND=timing \
OVERVIEW_PROFILE_WARMUPS=1 OVERVIEW_PROFILE_REPETITIONS=3 \
node acceptance/compact-profile-run.cjs
```

For planner counts, select
`diagnostic.js`, its hash and `OVERVIEW_PROFILE_KIND=diagnostic` in a separate
invocation. Record the actual target IDs, catalogue size, displayed agents
and groups, synchronous duration and time through two frames. A routine event
on an already folded member must preserve the group and
execute zero layout and delegation-planning calls. Measure metadata updates,
urgent regrouping and explicit expansion separately. Three timing samples
support a small matched comparison and do not characterize tail latency under
live load. Record affected-Firefox observations with the serving host and
browser device.

### Reference measurements

The following historical comparison measured a rejected implementation; it is
not a measurement of the current fixed policy or a claim of user-visible gain.
The 4 December 2026 comparison used the 0.11.4 Classic renderer at
`dc6a7752` and the pre-sign 0.12.0 Compact renderer. Both used the same
sanitized capture, adapter and 141 bundled dependency files. Timing runs used
one warmup and three measured rounds on the same laptop with headless
Chromium, SwiftShader, motion paused and background off. A separate run counted
layout and delegation-planner calls.

| Action                                                | Classic median, synchronous ms | Compact median, synchronous ms | Compact layout / delegation calls |
| ----------------------------------------------------- | -----------------------------: | -----------------------------: | --------------------------------: |
| Open 210-agent managed graph                          |                        6,585.6 |                        1,476.6 |                             1 / 1 |
| Open 258-agent graph including provider-native agents |                        6,507.3 |                        2,460.6 |                             1 / 1 |
| Routine event on the same collapsed member            |                        5,074.2 |                            0.6 |                             0 / 0 |
| Metadata update                                       |                           41.0 |                           38.3 |                             1 / 0 |
| Urgent event on the same hidden member                |                        4,565.7 |                        2,073.5 |                             1 / 1 |

In the 210-agent graph, Compact displayed 52 individual agents and 35 groups,
compared with 205 individual agents and two groups in Classic. In the
258-agent graph the counts were 51 and 39 in Compact, and 206 and 13 in
Classic. The catalogue retained every agent in both modes. Both visible-event
medians were 0.8 ms, using different visible agents. Compact expanded and
collapsed a 16-member group in 2,038.6 and 2,245.7 ms respectively. Classic
expanded and collapsed a two-member group in 4,903.4 and 4,401.2 ms.

Opening and deliberate regrouping still occupied the main thread for seconds.
The Classic metadata samples included a 6,921.8 ms outlier. Load differed
between runs and both runs experienced CPU throttling. Production Firefox,
GPU presentation and time to paint require separate observations.

The 2026-12-02 captured six-state comparison used baseline `c6e4d31` and
deployed source `52834c6`. Both ran serially with the same fixture, harness,
dependencies and Node 22.20.0 environment. The values below are warm medians
across ten measured rounds after one warm-up; cold results remain separate.
These medians average the two middle samples from the saved round totals.

| Six-state aggregate                                | Baseline | Candidate | Reduction |
| -------------------------------------------------- | -------: | --------: | --------: |
| Depth-delegation planning                          | 108.67 s |    8.73 s |    91.96% |
| Layout and planning with a fresh layout per state  | 123.02 s |   11.16 s |    90.93% |
| Layout and planning with reuse within each opening | 132.29 s |   10.98 s |    91.70% |

The six states had 12 eligible delegation relationships apiece. Both versions
found paths for 4, 7, 5, 7, 4 and 5 respectively, with identical route geometry
and depth ranges. All cold/warm layout and retained-update semantics and eight
direct route diagnostics matched. The largest layout batch, including retained
updates, still took 4.75 s: the 100 ms p95 / 250 ms maximum budget remains unmet.
Profiles of the preceding routing candidate (`524c71a`) put most remaining CPU
time in the visibility search around obstacles. These Node measurements describe
the captured workload.

The deployed source also passed 370 tests, three typechecks, native/Hermes,
renderer and exact-package checks. The user reported improved functionality
in the affected Firefox but a slow initial render. That qualitative report does
not establish per-scenario timings, actual hidden/minimised return behaviour or
resolution of the transient green background. The routing reduction is accepted;
the remaining responsiveness work is still open.

### Matched Firefox fixture comparison

On 9 December 2026, signed UX source `72074b3` and routing source `a8927ec`
were compared with the same fixed collapse policy and the historical 210/258-node
fixture. Firefox 162.0 ran in Xvfb with two CPUs and 6 GiB, a 1196 × 996 viewport,
DPR 1, motion paused and background off. Balanced-depth and depth-off runs each
matched 42 cases for IDs, membership, scope, events and geometry within 0.5 CSS
pixels. Timing and invocation-count runs were separate.

| Operation, balanced depth                | Before routing changes, ms | After routing changes, ms |
| ---------------------------------------- | -------------------------: | ------------------------: |
| Full graph update through two frames     |                      1,710 |                       433 |
| Expand the same group through two frames |                        403 |                       240 |
| Apply project filter through two frames  |                         33 |                        29 |
| Clear project filter through two frames  |                      1,621 |                       392 |
| Resize round trip through two frames     |                      3,183 |                       800 |

These are medians of two measured samples after warm-up. A separate single
navigation reached the first hit-testable group in 2,444 versus 1,407 ms, with
the same 164 rendered IDs and group. Its largest animation-frame gap fell from
2,029 to 908 ms. A real pointer click then focused and expanded the group.
These small samples leave live workload variation and tail latency open.

Unchanged publication, ordinary visible events and ordinary collapsed-member
events each caused zero layout and delegation replans in both versions.
Depth Off invoked no moving-depth planner in the candidate cases. Both captured
graph stages also retained identical delegation route geometry and depth ranges.
All 38 measured production source inputs byte-match the signed `4663674`
candidate. Its additional preview fix is covered by the package tests.

The Long Tasks API was unavailable in this Firefox run. Frame gaps therefore
remain the observed blocking proxy. Hardware acceleration and the real graph's
first usable frame require PC verification. The graph-only green flash remains
unresolved. Keep the raw timings, diagnostics, navigation result and manifests
in private evidence with the source and artifact binding.

`firefox-profile-run.py` runs a timing or separately instrumented diagnostic
bundle in a task-owned, headed Firefox profile against the captured fixture.
`compact-profile-build.cjs --source-kind=snapshot` records a snapshot digest
without labeling that snapshot as a managed artifact. Use the same builder,
entry, dependencies, fixture, Firefox binary, driver, viewport and settings for
the fixed-policy baseline and candidate. Record source hashes before and after
each run. Never point this runner at a live Paseo page or a user profile.

The runner records stage, unchanged publication, ordinary visible and grouped
events, metadata, urgent reveal, one real pointer expansion, collapse, filter
and resize. Diagnostic runs count layout and delegation planning separately;
`--depth off --require-no-depth-plan` makes unexpected candidate planning fail.
Firefox long-task entries are recorded only if the browser supports them; frame
gaps are observations, not proof of the responsible main-thread task. Expansion
timings include the driver round trip. Two frames with rendered fixture nodes
provide a bounded fixture observation, not full-app time to interactivity.

Run each timing and diagnostic sample serially with an isolated output directory
and explicit bundle, fixture, driver and Firefox paths:

```bash
python3 acceptance/firefox-profile-run.py \
  --bundle "$profile_bundle" --bundle-sha "$profile_bundle_sha" \
  --source "$profile_source" --source-id "$snapshot_sha" --fixture "$profile_fixture" \
  --driver "$firefox_driver" --firefox "$firefox_binary" \
  --output "$profile_output" --kind timing --depth balanced
```

Use the diagnostic bundle with `--kind diagnostic`; use separate baseline and
candidate directories for both balanced and off depth. Compare each matched
pair with `firefox-profile-compare.py --baseline ... --candidate ...
--baseline-manifest ... --candidate-manifest ...` and, when available, both
`--baseline-diagnostic` and `--candidate-diagnostic`. Obtain each snapshot
identity with `python3 acceptance/snapshot-digest.py /absolute/snapshot/path`.
The comparator rejects different fixture or browser identities, settings,
viewport, event targets, node membership and layout geometry. It reports raw
samples and medians without asserting a performance threshold. Browser-reported
WebGL identities may be masked and do not by themselves prove GPU use.

## Grouped projects across hosts

`grouped-projects.cjs` uses the same pinned container and read-only mounts as
`renderer.cjs`. It drives actual desktop pointer and keyboard interaction over
`grouped-fixture.ts`: three host members, duplicate local IDs, different member
names, an empty member and an unrelated equal name. It checks group and workspace
focus, selection through disconnect/reconnect and live movement, singleton and
empty filters, and zero layout rebuilds for an ordinary event or unchanged
publication. It also layers explicitly synthetic group IDs onto the sanitized
258-agent capture and records synchronous update timings. This pairing is fixture
construction only, never a production membership rule. Inspect the empty and populated focus captures at normal zoom. Verify the member icon, separate readable host lines and direct edges.

`native-interaction.cjs` additionally covers actual grouped components, scoped
counts, direct workspace drilldown and Back, mixed checkbox state, Apply/Cancel,
live membership, single-host filtering and correct-host Open chat using a grouped
catalogue. Native primitives are mocked; this does not establish physical-phone
rendering. `test/logical-projects.test.ts` covers canonical ownership, once-only
counts, partial focus retention and topology-cache reuse. No fixture contacts the
live daemon, loads a provider or changes real project membership.

On workstation.6 the packaged runner seeds a duplicate local project ID in the
second disposable host before it boots. The fixture clients link both projects,
verify direct keyboard parentage and Back, unlink the local member, open chat on the remaining remote copy and remove the
last link. Browser requests must never include a grouping write.

The borrowed API has no definitive grouping-support flag. Missing descriptors
remain unknown rather than being labelled unsupported or ungrouped. Exact-package
acceptance and affected-PC Firefox performance remain separate deployment gates.
