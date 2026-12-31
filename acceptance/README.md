# Overview acceptance

Use the [interaction guide](../OVERVIEW.md) for expected behavior. Start with
the source checks, then run the rows affected by your changes. For release,
also test the **exact prepared directory** on the target package with rollback.
Record the source commit, payload digest, package digest, browser, viewport,
results and any untested paths. Keep output outside the repository.

## Isolated setup

Run from the plugin root with locked dependencies installed. Set
`OVERVIEW_FORK_CHECKOUT` to the matching Paseo checkout with build dependencies
and `OVERVIEW_BROWSER_CACHE` to its Playwright cache. The following Bash commands
share a read-only source tree and use a disposable container for each run.

```bash
image=$(jq -r .checkBuilderImage "$OVERVIEW_FORK_CHECKOUT/fork-release.json")
out=$(mktemp -d)
common=(
  --rm --init --network none --shm-size 2g --user "$(id -u):$(id -g)"
  --mount "type=bind,src=$OVERVIEW_FORK_CHECKOUT,dst=/fork,readonly"
  --mount "type=bind,src=$OVERVIEW_BROWSER_CACHE,dst=/cache/playwright,readonly"
  --mount type=bind,src=/usr/share/fonts,dst=/usr/share/fonts,readonly
  --mount "type=bind,src=$out,dst=/out"
  --env PLAYWRIGHT_BROWSERS_PATH=/cache/playwright
  --env XDG_CACHE_HOME=/tmp/cache --env XDG_DATA_HOME=/tmp/data
  --env npm_config_cache=/tmp/npm
)
source_args=(
  "${common[@]}" --workdir /plugin
  --mount "type=bind,src=$PWD,dst=/plugin,readonly"
)
docker run "${source_args[@]}" "$image" npm run typecheck
docker run "${source_args[@]}" "$image" node node_modules/vitest/vitest.mjs run
docker run "${source_args[@]}" "$image" node --import /fork/node_modules/tsx/dist/loader.mjs acceptance/compile.mjs
docker run "${source_args[@]}" "$image" node acceptance/graph-interactions.cjs
```

Compilation checks both bundles, Hermes bytecode and native registration without
a DOM. For browser runs, substitute a runner below in the last command. Mount UI
and emoji fonts. Give concurrent runs separate output directories. To set options,
pass `--env NAME=value` before `"$image"`. Most runners write to
`OVERVIEW_ACCEPTANCE_OUTPUT` (default `/out`).

## Choose the checks

| Runner in `acceptance/` | What to verify |
| --- | --- |
| `graph-readability.cjs` | Paired quiet and activity captures of the ordinary main graph. Check transformed glyphs, labels, targets, route lengths, collisions, missing and duplicate IDs. A successful capture alone only verifies harness health. |
| `graph-interactions.cjs` | Pointer, keyboard, anchored wheel zoom, browser shortcut passthrough, drag, reset, fit, focus, Back, dense workspaces, reduced motion and alignment in both themes. |
| `graph-screen.cjs` | Fresh Graph default, camera controls, selection, Escape, focus and Back at 100% and 200% browser zoom. |
| `graph-firefox.cjs` | Desktop and narrow Firefox graph, camera and keyboard behavior. For software WebGL use `OVERVIEW_FIREFOX_HEADFUL=1`, `LIBGL_ALWAYS_SOFTWARE=1` and `xvfb-run -a node acceptance/graph-firefox.cjs`. |
| `operations.cjs` | Builds the actual screen and runs `cards.cjs` at 1075, 640, 390 and 320 px. Checks project and host ownership, Status, unknown coverage, workspace-less agents, virtualization, selection, keyboard, chat and scroll restoration. |
| `operations-zoom.cjs` | Cards drill-down, filters, inspector, Escape and switching views at real 200% zoom. |
| `renderer.cjs` | Incremental loading, activity, themes, grouping, shader fallback, pause, reconnect and disposal. Set `OVERVIEW_ROUTING_FIXTURE=/plugin/test/fixtures/delegation-routing.json` to replay both sanitized openings. |
| `grouped-projects.cjs` | Empty groups, duplicate local IDs, readable host lines, keyboard parentage, filtering, reconnect, live membership, captured-scale grouping and unchanged-layout reuse. |
| `floating.cjs` | Details placement, clipping, resize, zoom and dismissal. |
| `operations-native.cjs` | Native screen branch through RN-Web. Graph and Cards, navigation, managed chat target, observer lifetime and settings writes. |
| `native-preview.cjs`, `native-compact-touch.cjs` | Native component rendering and touch targets. Run compact with `OVERVIEW_VIEWPORT_WIDTH` of 320 and 390, then 1280 with `OVERVIEW_DESKTOP_HEADER=1`. |
| `native-interaction.cjs` | Mocked native primitives, animation lifecycle, mixed group checkbox, Apply and Cancel, drill-down and chat. |

The zoom runners build their own candidate bundle. They use a temporary Chromium
profile, loopback origin and MV3 extension to set and read tab zoom. Confirm a
1080 × 890 viewport becomes 540 × 445 CSS pixels at DPR 2. The screen harness
stubs provider observation, settings and host modals. Check real host navigation,
approval and modal behavior in the package run. Verify physical keyboard, trackpad,
phone and hardware rendering separately.

For host-client lifecycle changes, also check `test/store.test.ts`. With an
unsaved editor open in an isolated host, exercise both `C1 → null → C2`
and direct `C1 → C2` replacements. Keep one observation per stream. Verify
passive rosters and icon bytes come from C2, a new icon revision replaces the
cached bytes, and removal releases subscriptions without replay.

## Graph comparisons

Archive the comparison revision into an empty directory outside Git and mount it
read-only at `/baseline`. The pre-correction baseline is `8558937`. The current
runner and fixtures stay available at `/plugin`. For both sources, select
`OVERVIEW_GRAPH_FIXTURES=representative,density,stress` and use separate
`OVERVIEW_GRAPH_OUTPUT` directories. Pass `OVERVIEW_GRAPH_MODE=baseline` or
`candidate` and the respective `OVERVIEW_GRAPH_SOURCE_COMMIT`. The baseline
captures both original and matched icon metrics. Compare at the same 1075 × 838
and 1440 × 900 viewports.

- Representative covers 30 project roots, 50 copies, 49 workspaces and 319 agents.
- Density covers 31 roots, 51 copies, 52 workspaces and 354 agents on three hosts,
  including duplicate names, offline coverage, sparse projects and a crowded branch.
- Stress covers 1,000 agents. Confirm every ID is represented once, including folds.

Inspect normal-size Reset, focused, active and dark screenshots. Check readable
labels, clear connectors and 44 px hit areas at Reset. Activity with fixed membership
must leave node positions and connector lengths unchanged. Fit all is schematic.

For matched timing, also mount a writable `/baseline-output`. Run the following
inside the same isolated environment, with other browser jobs stopped.

```bash
BUILD_ONLY=1 OVERVIEW_BENCHMARK_GRAPH=1 OVERVIEW_BASELINE_SOURCE=/baseline \
  OVERVIEW_ACCEPTANCE_OUTPUT=/baseline-output node acceptance/operations.cjs
BUILD_ONLY=1 OVERVIEW_BENCHMARK_GRAPH=1 node acceptance/operations.cjs
OVERVIEW_PERF_REPETITIONS=30 node acceptance/operations-performance.cjs
```

This presets paused Graph in each fixture session. The default run measures
baseline then candidate. Use equal CPU and memory limits and record load and
throttling. Report the 200 ms pointer-to-painted-inspector p95 target even on a
miss. The `readableMs` field measures first content. For hardware profiling,
`performance.cjs` connects to a dedicated browser via `OVERVIEW_BROWSER_CDP`.
The browser must reach the runner's loopback fixture server in the same network
namespace. Keep personal browser sessions separate.

## Exact package and rollback

Use the maintained build's prepared plugin directory with its manifest, entry
sources and locked production dependencies. Hash every file and keep the manifest
outside that directory. Set `OVERVIEW_TEST_DEB`, `OVERVIEW_PAYLOAD` and
`OVERVIEW_PREVIOUS_PAYLOAD` to absolute paths. Retain the predecessor and its
approval. The example pins Overview 0.15.0 to Paseo 0.23.0-workstation.1 and
rolls back to Overview 0.14.0, release
`1d3613e78f670a059727eb55739c3f116b690370176a20fea54b05ec0e854d53`.

```bash
docker run "${common[@]}" \
  --mount "type=bind,src=$PWD,dst=/plugin-source,readonly" \
  --mount "type=bind,src=$OVERVIEW_TEST_DEB,dst=/inputs/package.deb,readonly" \
  --mount "type=bind,src=$OVERVIEW_PAYLOAD,dst=/plugin-dir,readonly" \
  --mount "type=bind,src=$OVERVIEW_PREVIOUS_PAYLOAD,dst=/previous-plugin,readonly" \
  --env OVERVIEW_TEST_PLUGIN_DIR=/plugin-dir \
  --env OVERVIEW_TEST_ROLLBACK_PLUGIN_DIR=/previous-plugin \
  --env OVERVIEW_EXPECT_ROLLBACK=required \
  --env OVERVIEW_EXPECT_RUNTIME_VERSION=0.23.0-workstation.1 \
  --env OVERVIEW_EXPECT_PACKAGE_SHA256=af94cc174739cb2bf391bd2193e4beaf50d5374715439f2ecc9be0ddb449675c \
  --env OVERVIEW_EXPECT_CHAT_PREVIEW_SETTINGS=required \
  --env OVERVIEW_EXPECT_CLIENT_APPROVAL=required \
  "$image" bash /plugin-source/acceptance/package-container.sh
```

The wrapper extracts the DEB into temporary storage. The runner checks the hash
and runtime, starts disposable daemons with a fixture provider and runs
`multi-host.cjs`. On the 0.23 workstation host, verify duplicate-ID grouping,
remote chat, offline isolation and the absence of browser grouping writes.
Require the client approval sheet, bounded Overview previews independent of chat
preferences, chat preview disable/enable and expansion, host search, archive/Undo,
zero unexpected provider wakeups and byte-preserved Appearance and Visibility
through rollback and reselection.

Inspect the run's screenshots and `results.json`. Require `ok: true`, origin
`prepared-plugin-directory`, the expected plugin version, no unexpected errors
and all required checks. Omitting the candidate mount and its environment variable
runs a separate `source-checkout` diagnostic. Compatibility with other admitted
host versions needs its own package evidence. These checks leave live Paseo untouched.
