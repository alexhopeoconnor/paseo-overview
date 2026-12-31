'use strict';

/**
 * Main-graph readability capture harness.
 *
 * Builds acceptance/graph-readability-entry.ts against an explicit source
 * snapshot (the clean baseline archive or a candidate checkout), mounts the
 * actual createOverviewRenderer with representativeOperationsFixture (319
 * agents, 3 hosts) and stressOperationsFixture (1,000 agents), then saves
 * snapshots and screenshots for 1075x838 and 1440x900 in quiet and current
 * activity states.
 *
 * This runner is intentionally capture-only until the candidate contract is
 * frozen. It validates harness health, not candidate thresholds.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const output = process.env.OVERVIEW_GRAPH_OUTPUT || process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const mode = process.env.OVERVIEW_GRAPH_MODE || (process.env.OVERVIEW_GRAPH_SOURCE === '/baseline' ? 'baseline' : 'candidate');
const label = process.env.OVERVIEW_GRAPH_LABEL || mode;
const sourceRoot = process.env.OVERVIEW_GRAPH_SOURCE || (mode === 'baseline' ? '/baseline' : '/plugin');
const entry = path.resolve(process.env.OVERVIEW_GRAPH_ENTRY || '/plugin/acceptance/graph-readability-entry.ts');
const activityWaitMs = Number(process.env.OVERVIEW_GRAPH_ACTIVITY_WAIT_MS || 700);
const sourceCommit = process.env.OVERVIEW_GRAPH_SOURCE_COMMIT || process.env.OVERVIEW_GRAPH_SOURCE_SHA || null;
const sourceDescription = process.env.OVERVIEW_GRAPH_SOURCE_LABEL || (mode === 'baseline' ? 'clean archived baseline' : 'candidate source snapshot');
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH || '/cache/playwright';

assert.ok(Number.isFinite(activityWaitMs) && activityWaitMs >= 100, 'OVERVIEW_GRAPH_ACTIVITY_WAIT_MS must be >= 100ms');

const fixtureSpecs = (process.env.OVERVIEW_GRAPH_FIXTURES || 'representative,stress')
  .split(',').map(value => value.trim()).filter(Boolean)
  .map(value => value.startsWith('stress')
    ? { entryName: 'stress', file: 'stress-1000', expectedNodes: 1000 }
    : value === 'density'
    ? { entryName: 'density', file: 'density-354', expectedNodes: 354 }
    : { entryName: 'representative', file: 'representative-319', expectedNodes: 319 });

const variantSpecs = (process.env.OVERVIEW_GRAPH_VARIANTS || (mode === 'baseline' ? 'native,matched' : 'source'))
  .split(',').map(value => value.trim()).filter(Boolean)
  .map(value => value === 'native' || value === 'native-baseline'
    ? {
        name: 'native', entryVariant: 'native-baseline',
        description: 'Baseline native metrics: agent 32/emoji 22, subagent size/backing 24, outer 34, emoji 17.',
      }
    : value === 'matched' || value === 'candidate-matched'
      ? {
          name: 'matched', entryVariant: 'candidate-matched',
          description: 'Baseline harness-only metrics matching candidate appearance: agent 40/emoji 28, subagent size/backing 34, outer 48, emoji 24. No product files edited.',
        }
      : {
          name: 'source', entryVariant: 'source',
          description: 'Use the built source metrics without harness mutation.',
        });

const viewports = (process.env.OVERVIEW_GRAPH_VIEWPORTS || '1075x838,1440x900')
  .split(',').map(value => value.trim()).filter(Boolean)
  .map(value => {
    const match = /^(\d+)x(\d+)$/.exec(value);
    assert.ok(match, `Invalid graph readability viewport: ${value}`);
    return { width: Number(match[1]), height: Number(match[2]) };
  });

const browserArgs = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Arial,sans-serif;background:#f7f8fb}#graph{position:relative;width:100%;height:100%;overflow:hidden}</style><div id="graph"></div></html>';

const sha256Buffer = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const sha256File = file => sha256Buffer(fs.readFileSync(file));
const round = (value, digits = 3) => typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : value;

function resolveSourceImport(target) {
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts'), path.join(target, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return target;
}

async function buildBundle() {
  const { build } = require('/fork/node_modules/esbuild');
  await fsp.mkdir(output, { recursive: true });
  const bundle = path.join(output, `graph-readability-${label}.js`);
  const nodePaths = [
    ...(process.env.OVERVIEW_GRAPH_NODE_PATHS ? process.env.OVERVIEW_GRAPH_NODE_PATHS.split(path.delimiter) : []),
    '/plugin/node_modules',
    path.join(sourceRoot, 'node_modules'),
    '/fork/node_modules',
  ].filter((value, index, list) => value && list.indexOf(value) === index);
  await build({
    entryPoints: [entry],
    nodePaths,
    plugins: [{
      name: 'graph-readability-source-alias',
      setup(builder) {
        builder.onResolve({ filter: /^\.\.?\// }, args => {
          if (path.resolve(args.importer) !== entry) return undefined;
          const target = path.resolve(sourceRoot, 'acceptance', args.path);
          const resolved = resolveSourceImport(target);
          if (fs.existsSync(resolved)) return { path: resolved };
          // New acceptance fixtures stay current while product imports bind to sourceRoot.
          return { path: resolveSourceImport(path.resolve('/plugin/acceptance', args.path)) };
        });
      },
    }],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    define: { global: 'globalThis' },
    outfile: bundle,
  });
  return bundle;
}

const settleFrames = (page, count) => page.evaluate(n => new Promise(resolve => {
  let seen = 0;
  const tick = () => {
    seen += 1;
    if (seen >= n) resolve(); else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), count);

function sourceFileHashes() {
  const files = [
    'package.json',
    'paseo-plugin.json',
    'shared/settings.ts',
    'shared/renderer.ts',
    'shared/presentation.ts',
    'client/appearance.ts',
    'client/appearance-policy.ts',
    'client/layout.ts',
    'client/routing.ts',
    'client/scene/renderer.ts',
    'client/scene/overlay.ts',
    'client/scene/metrics.ts',
    'client/scene/depth.ts',
    'client/scene/elevation.ts',
    'client/scene/viewport.ts',
    'acceptance/operations-fixture.ts',
  ];
  const hashes = {};
  for (const relative of files) {
    const file = path.join(sourceRoot, relative);
    if (fs.existsSync(file)) hashes[relative] = sha256File(file);
  }
  return hashes;
}

function sourceMetadata() {
  let version = null;
  const packageFile = path.join(sourceRoot, 'package.json');
  if (fs.existsSync(packageFile)) {
    try { version = JSON.parse(fs.readFileSync(packageFile, 'utf8')).version ?? null; } catch { /* provenance only */ }
  }
  return {
    mode,
    label,
    description: sourceDescription,
    sourceRoot,
    sourceCommit,
    version,
    entry,
    entrySha256: fs.existsSync(entry) ? sha256File(entry) : null,
    runnerSha256: sha256File(__filename),
    sourceFilesSha256: sourceFileHashes(),
    testFixtures: {
      operations: {
        path: path.join(sourceRoot, 'acceptance/operations-fixture.ts'),
        sha256: fs.existsSync(path.join(sourceRoot, 'acceptance/operations-fixture.ts'))
          ? sha256File(path.join(sourceRoot, 'acceptance/operations-fixture.ts')) : null,
      },
      density: {
        path: '/plugin/acceptance/graph-density-fixture.ts',
        sha256: fs.existsSync('/plugin/acceptance/graph-density-fixture.ts')
          ? sha256File('/plugin/acceptance/graph-density-fixture.ts') : null,
      },
    },
  };
}

function compactStats(stats) {
  if (!stats) return null;
  const out = { count: stats.count };
  for (const key of ['min', 'p50', 'p95', 'max', 'total']) out[key] = typeof stats[key] === 'number' ? round(stats[key], 2) : null;
  return out;
}

function summarizeTypography(typography) {
  if (!typography) return null;
  const kinds = {};
  for (const [kind, values] of Object.entries(typography.byKind)) {
    kinds[kind] = {
      count: values.count,
      visibleCount: values.visibleCount,
      iconCssPx: compactStats(values.iconCssPx),
      iconRectCssPx: compactStats(values.iconRectCssPx),
      labelVisibleCount: values.labelVisibleCount,
      labelPrimaryFontCssPx: compactStats(values.labelPrimaryFontCssPx),
      labelSecondaryFontCssPx: compactStats(values.labelSecondaryFontCssPx),
      targetCssPx: compactStats(values.targetCssPx),
      targetRectCssPx: compactStats(values.targetRectCssPx),
      avatarFontCssPx: compactStats(values.avatarFontCssPx),
    };
  }
  return {
    thresholds: typography.thresholds,
    visibleLabelCount: typography.visibleLabelCount,
    hiddenAgentLabelCount: typography.hiddenAgentLabelCount,
    byKind: kinds,
  };
}

function summarizeSnapshot(snapshot) {
  const represented = snapshot.represented;
  const edges = snapshot.edges;
  return {
    state: snapshot.state,
    fixture: snapshot.fixture,
    viewport: snapshot.viewport,
    theme: snapshot.theme,
    appearance: snapshot.appearance,
    appearanceMetrics: snapshot.appearanceMetrics,
    motion: snapshot.motion,
    activity: snapshot.activity,
    timing: snapshot.timing,
    typography: summarizeTypography(snapshot.typography),
    represented: represented ? {
      domNodeCount: represented.domNodeCount,
      domKinds: represented.domKinds,
      directManagedOrNative: represented.directManagedOrNative,
      completedGroupCount: represented.completedGroupCount,
      completedGroupMembers: represented.completedGroupMembers,
      representedModelNodes: represented.representedModelNodes,
      modelNodeCount: represented.modelNodeCount,
      missingModelNodeCount: represented.missingModelNodeIds.length,
      missingModelNodeIds: represented.missingModelNodeIds.slice(0, 12),
      unexpectedRepresentedCount: represented.unexpectedRepresentedIds.length,
      duplicateRepresentedCount: represented.duplicateRepresentedIds.length,
      directAndGroupIntersectionCount: represented.directAndGroupIntersection.length,
      domWorkspaceCount: represented.domWorkspaceCount,
      missingModelWorkspaceIds: represented.missingModelWorkspaceIds.slice(0, 12),
      unexpectedWorkspaceIds: represented.unexpectedWorkspaceIds.slice(0, 12),
      domRawProjectCount: represented.domRawProjectCount,
      domLogicalProjectIds: represented.domLogicalProjectIds,
      layoutProjectRootIds: represented.layoutProjectRootIds,
      layoutNodeCount: represented.layoutNodeIds.length,
      missingLayoutNodeIds: represented.missingLayoutNodeIds.slice(0, 12),
      unexpectedDomNodeIds: represented.unexpectedDomNodeIds.slice(0, 12),
      modelNodeKinds: represented.modelNodeKinds,
    } : null,
    fullClusterBounds: snapshot.fullClusterBounds,
    boundsCount: Array.isArray(snapshot.bounds) ? snapshot.bounds.length : null,
    edges: edges ? {
      ownership: {
        count: edges.ownership.count,
        world: compactStats(edges.ownership.world),
        screen: compactStats(edges.ownership.screen),
      },
      delegation: {
        layoutCount: edges.delegation.layoutCount,
        visibleScreenRouteCount: edges.delegation.visibleScreenRouteCount,
        layoutWorld: compactStats(edges.delegation.layoutWorld),
        screen: compactStats(edges.delegation.screen),
      },
      routeAssociation: edges.routeAssociation,
    } : null,
    conflicts: snapshot.conflicts ? {
      unrelatedNodeIntersections: snapshot.conflicts.unrelatedNodeIntersections.count,
      ownershipCrossings: snapshot.conflicts.ownershipCrossings.count,
      nodeOverlaps: snapshot.conflicts.nodeOverlaps.count,
      nodeBodyOverlaps: snapshot.conflicts.nodeBodyOverlaps?.count ?? 0,
      domTargetOverlaps: snapshot.conflicts.domTargetOverlaps.count,
      domVisibleLabelOverlaps: snapshot.conflicts.domVisibleLabelOverlaps.count,
      examples: {
        unrelatedNodeIntersections: snapshot.conflicts.unrelatedNodeIntersections.examples.slice(0, 4),
        ownershipCrossings: snapshot.conflicts.ownershipCrossings.examples.slice(0, 4),
        nodeOverlaps: snapshot.conflicts.nodeOverlaps.examples.slice(0, 4),
        nodeBodyOverlaps: (snapshot.conflicts.nodeBodyOverlaps?.examples ?? []).slice(0, 4),
      },
    } : null,
    layout: snapshot.layout,
    resources: snapshot.resources,
    camera: snapshot.camera,
  };
}

function compareCaptures(quiet, active) {
  const quietNodes = new Map(quiet.nodes.map(node => [node.id, node]));
  let maxCenterDeltaCss = 0, maxTargetDeltaCss = 0, maxIconDeltaCss = 0, maxLabelFontDeltaCss = 0;
  let movedNodeCount = 0, changedTargetCount = 0, changedIconCount = 0, changedLabelFontCount = 0;
  let comparedNodes = 0;
  for (const node of active.nodes) {
    const prior = quietNodes.get(node.id);
    if (!prior) continue;
    comparedNodes += 1;
    const centerDelta = Math.hypot(node.center.x - prior.center.x, node.center.y - prior.center.y);
    const targetDelta = Math.max(Math.abs(node.targetCssWidth - prior.targetCssWidth), Math.abs(node.targetCssHeight - prior.targetCssHeight));
    const iconDelta = typeof node.icon?.minCss === 'number' && typeof prior.icon?.minCss === 'number'
      ? Math.abs(node.icon.minCss - prior.icon.minCss) : 0;
    const fontDelta = typeof node.label?.primaryFontCssPx === 'number' && typeof prior.label?.primaryFontCssPx === 'number'
      ? Math.abs(node.label.primaryFontCssPx - prior.label.primaryFontCssPx) : 0;
    maxCenterDeltaCss = Math.max(maxCenterDeltaCss, centerDelta);
    maxTargetDeltaCss = Math.max(maxTargetDeltaCss, targetDelta);
    maxIconDeltaCss = Math.max(maxIconDeltaCss, iconDelta);
    maxLabelFontDeltaCss = Math.max(maxLabelFontDeltaCss, fontDelta);
    if (centerDelta > 0.5) movedNodeCount += 1;
    if (targetDelta > 0.5) changedTargetCount += 1;
    if (iconDelta > 0.5) changedIconCount += 1;
    if (fontDelta > 0.5) changedLabelFontCount += 1;
  }

  const quietClusters = new Map((quiet.bounds || []).map(cluster => [cluster.id, cluster]));
  let maxClusterOriginDeltaCss = 0, maxClusterScaleDelta = 0, maxClusterBoundsDeltaCss = 0;
  let changedClusterCount = 0;
  for (const cluster of active.bounds || []) {
    const prior = quietClusters.get(cluster.id);
    if (!prior) continue;
    const originDelta = Math.hypot(cluster.origin.x - prior.origin.x, cluster.origin.y - prior.origin.y);
    const scaleDelta = Math.abs(cluster.scale - prior.scale);
    const boundsDelta = Math.max(
      Math.abs(cluster.bounds.x - prior.bounds.x), Math.abs(cluster.bounds.y - prior.bounds.y),
      Math.abs(cluster.bounds.width - prior.bounds.width), Math.abs(cluster.bounds.height - prior.bounds.height),
    );
    maxClusterOriginDeltaCss = Math.max(maxClusterOriginDeltaCss, originDelta);
    maxClusterScaleDelta = Math.max(maxClusterScaleDelta, scaleDelta);
    maxClusterBoundsDeltaCss = Math.max(maxClusterBoundsDeltaCss, boundsDelta);
    if (originDelta > 0.5 || boundsDelta > 0.5 || scaleDelta > 0.0001) changedClusterCount += 1;
  }

  const quietEdges = new Map((quiet.edges?.series?.ownership || []).map(edge => [`${edge.projectId}\u0000${edge.edgeId}`, edge]));
  let maxEdgeWorldDelta = 0, maxEdgeScreenDelta = 0;
  let changedEdgeWorldCount = 0, changedEdgeScreenCount = 0, comparedEdges = 0;
  for (const edge of active.edges?.series?.ownership || []) {
    const prior = quietEdges.get(`${edge.projectId}\u0000${edge.edgeId}`);
    if (!prior) continue;
    comparedEdges += 1;
    const worldDelta = Math.abs(edge.worldLength - prior.worldLength);
    const screenDelta = typeof edge.screenLength === 'number' && typeof prior.screenLength === 'number'
      ? Math.abs(edge.screenLength - prior.screenLength) : 0;
    maxEdgeWorldDelta = Math.max(maxEdgeWorldDelta, worldDelta);
    maxEdgeScreenDelta = Math.max(maxEdgeScreenDelta, screenDelta);
    if (worldDelta > 0.5) changedEdgeWorldCount += 1;
    if (screenDelta > 0.5) changedEdgeScreenCount += 1;
  }

  return {
    comparedNodes,
    maxNodeCenterDeltaCss: round(maxCenterDeltaCss),
    movedNodeCountOver0_5Css: movedNodeCount,
    maxTargetDeltaCss: round(maxTargetDeltaCss),
    changedTargetCountOver0_5Css: changedTargetCount,
    maxIconDeltaCss: round(maxIconDeltaCss),
    changedIconCountOver0_5Css: changedIconCount,
    maxLabelPrimaryFontDeltaCss: round(maxLabelFontDeltaCss),
    changedLabelFontCountOver0_5Css: changedLabelFontCount,
    changedClusterCount,
    maxClusterOriginDeltaCss: round(maxClusterOriginDeltaCss),
    maxClusterScaleDelta: round(maxClusterScaleDelta, 6),
    maxClusterBoundsDeltaCss: round(maxClusterBoundsDeltaCss),
    comparedOwnershipEdges: comparedEdges,
    maxOwnershipEdgeWorldDelta: round(maxEdgeWorldDelta),
    changedOwnershipEdgeWorldCountOver0_5: changedEdgeWorldCount,
    maxOwnershipEdgeScreenDeltaCss: round(maxEdgeScreenDelta),
    changedOwnershipEdgeScreenCountOver0_5: changedEdgeScreenCount,
  };
}

async function captureCase(browser, fixture, viewport, variant, bundle) {
  const width = viewport.width, height = viewport.height;
  const pageErrors = [];
  const consoleErrors = [];
  const consoleWarnings = [];
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: 'no-preference',
  });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
    else if (message.type() === 'warning') consoleWarnings.push(message.text());
  });
  const caseStart = Date.now();
  const fileBase = `${label}-${variant.name}-${fixture.file}-${width}x${height}`;
  try {
    await page.setContent(html);
    await page.addScriptTag({ path: bundle });
    const mountStart = Date.now();
    const mountInfo = await page.evaluate(({ name, metricsVariant }) => window.overviewGraphReadability.mount(name, { metricsVariant }),
      { name: fixture.entryName, metricsVariant: variant.entryVariant });
    await page.waitForFunction(() => {
      const api = window.overviewGraphReadability;
      return !!api && api.ready();
    }, null, { timeout: 180_000, polling: 'raf' });
    await settleFrames(page, 3);
    const readyMs = Date.now() - mountStart;
    const browserInfo = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      devicePixelRatio: window.devicePixelRatio,
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      fontFamily: getComputedStyle(document.body).fontFamily,
    }));

    const quiet = await page.evaluate(() => window.overviewGraphReadability.snapshot('quiet'));
    const quietScreenshot = path.join(output, `${fileBase}-quiet.png`);
    const quietScreenshotStart = Date.now();
    await page.screenshot({ path: quietScreenshot });
    const quietScreenshotMs = Date.now() - quietScreenshotStart;

    const framesBeforeActivity = await page.evaluate(() => window.overviewGraphReadability.frameCount());
    const activityResult = await page.evaluate(() => window.overviewGraphReadability.startActivity());
    const activityStart = Date.now();
    await page.waitForTimeout(activityWaitMs);
    await page.waitForFunction(({ before, minimum }) => window.overviewGraphReadability.frameCount() >= before + minimum,
      { before: framesBeforeActivity, minimum: 2 }, { timeout: 60_000, polling: 'raf' });
    await settleFrames(page, 2);
    const activityElapsedWallMs = Date.now() - activityStart;
    const activity = await page.evaluate(() => window.overviewGraphReadability.snapshot('activity'));
    const activityScreenshot = path.join(output, `${fileBase}-activity.png`);
    const activityScreenshotStart = Date.now();
    await page.screenshot({ path: activityScreenshot });
    const activityScreenshotMs = Date.now() - activityScreenshotStart;

    const telemetry = await page.evaluate(() => ({
      frames: window.overviewGraphReadability.frameCount(),
      errors: window.overviewGraphReadability.errors(),
      capabilities: window.overviewGraphReadability.callRenderer('__probe__'),
    }));
    const delta = compareCaptures(quiet, activity);
    const snapshotDir = path.join(output, 'snapshots');
    await fsp.mkdir(snapshotDir, { recursive: true });
    await fsp.writeFile(path.join(snapshotDir, `${fileBase}-quiet.json`), JSON.stringify(quiet, null, 2));
    await fsp.writeFile(path.join(snapshotDir, `${fileBase}-activity.json`), JSON.stringify(activity, null, 2));

    const screenshots = { quiet: quietScreenshot, activity: activityScreenshot };
    for (const screenshot of Object.values(screenshots)) {
      assert.ok(fs.existsSync(screenshot) && fs.statSync(screenshot).size > 0, `Missing graph screenshot: ${screenshot}`);
    }
    assert.equal(pageErrors.length, 0, `Page errors for ${fixture.file} ${width}x${height}: ${pageErrors.join('; ')}`);
    assert.equal(telemetry.errors.length, 0, `Harness errors for ${fixture.file} ${width}x${height}: ${telemetry.errors.join('; ')}`);
    assert.ok(mountInfo.nodes === fixture.expectedNodes, `Expected ${fixture.expectedNodes} fixture nodes, mounted ${mountInfo.nodes}`);
    assert.ok(activityResult.eventCount > 0 && activityResult.nodeIds.length > 0, 'Activity capture injected events');
    assert.ok((quiet.represented?.domNodeCount ?? 0) > 0, 'Quiet capture rendered graph nodes');
    assert.ok(activity.activity?.elapsedMs >= activityWaitMs * 0.5, 'Activity snapshot was captured after the activity wait');

    return {
      variant: { name: variant.name, entryVariant: variant.entryVariant, description: variant.description },
      fixture: {
        requested: fixture.file,
        entryName: fixture.entryName,
        expectedNodes: fixture.expectedNodes,
        mountInfo,
      },
      viewport: { width, height },
      browser: browserInfo,
      screenshots: {
        quiet: path.basename(quietScreenshot),
        activity: path.basename(activityScreenshot),
        quietBytes: fs.statSync(quietScreenshot).size,
        activityBytes: fs.statSync(activityScreenshot).size,
      },
      snapshots: {
        quiet: path.relative(output, path.join(snapshotDir, `${fileBase}-quiet.json`)),
        activity: path.relative(output, path.join(snapshotDir, `${fileBase}-activity.json`)),
      },
      timing: {
        mountReadyMs: readyMs,
        quietSnapshotMs: quiet.timing.snapshotDurationMs,
        quietScreenshotMs,
        activityRequestedWaitMs: activityWaitMs,
        activityElapsedWallMs,
        activitySnapshotElapsedMs: activity.activity?.elapsedMs ?? null,
        activityScreenshotMs,
        totalMs: Date.now() - caseStart,
      },
      quiet: summarizeSnapshot(quiet),
      activity: summarizeSnapshot(activity),
      activityGeometryDelta: delta,
      pageErrors,
      consoleErrors,
      consoleWarnings,
      frames: telemetry.frames,
    };
  } finally {
    await page.close();
  }
}

(async () => {
  const startedAt = new Date();
  const stageStart = Date.now();
  assert.ok(fs.existsSync(sourceRoot) && fs.statSync(sourceRoot).isDirectory(), `Graph source root missing: ${sourceRoot}`);
  assert.ok(fs.existsSync(entry) && fs.statSync(entry).isFile(), `Graph entry missing: ${entry}`);
  assert.ok(viewports.length > 0, 'At least one viewport is required');
  assert.ok(fixtureSpecs.length > 0, 'At least one fixture is required');
  assert.ok(variantSpecs.length > 0, 'At least one metrics variant is required');
  const bundle = await buildBundle();
  const source = sourceMetadata();
  const { chromium } = require('/fork/node_modules/playwright');
  const playwrightPackage = JSON.parse(fs.readFileSync('/fork/node_modules/playwright/package.json', 'utf8'));
  const browser = await chromium.launch({ headless: true, args: browserArgs });
  const provenance = {
    generatedAt: startedAt.toISOString(),
    generatedAtMs: startedAt.getTime(),
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    containerImage: process.env.OVERVIEW_GRAPH_CONTAINER_IMAGE || null,
    browsersPath,
    playwright: playwrightPackage.version,
    browserVersion: browser.version(),
    browserExecutable: chromium.executablePath(),
    source,
    bundle: { file: path.basename(bundle), bytes: fs.statSync(bundle).size, sha256: sha256File(bundle) },
    capture: {
      activityWaitMs,
      motion: { quiet: false, activity: true, mechanism: 'renderer.setMotion before activity admission' },
      theme: 'lightTheme from acceptance/fixture.ts',
      appearance: 'DEFAULT_APPEARANCE (paseo/light theme, animated background, balanced depth/response, normal speed)',
      deviceScaleFactor: 1,
      reducedMotion: 'no-preference',
      note: 'Direct main createOverviewRenderer mount in an isolated browser page; no host shell/sidebar is included, so explicit viewports are graph-content area sizes.',
    },
  };
  const captures = [];
  try {
    for (const variant of variantSpecs) {
      for (const fixture of fixtureSpecs) {
        for (const viewport of viewports) {
          console.log(`Capturing ${label} ${variant.name} ${fixture.file} ${viewport.width}x${viewport.height}`);
          const capture = await captureCase(browser, fixture, viewport, variant, bundle);
          captures.push(capture);
          console.log(JSON.stringify({
            variant: variant.name,
            fixture: fixture.file,
            viewport: `${viewport.width}x${viewport.height}`,
            nodes: capture.quiet.represented.domNodeCount,
            quietMs: capture.timing.mountReadyMs,
            activityDelta: capture.activityGeometryDelta.maxNodeCenterDeltaCss,
            edgeScreenDelta: capture.activityGeometryDelta.maxOwnershipEdgeScreenDeltaCss,
            worldEdgeDelta: capture.activityGeometryDelta.maxOwnershipEdgeWorldDelta,
          }));
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  const totalMs = Date.now() - stageStart;
  const summary = {
    ok: true,
    captureOnly: true,
    label,
    mode,
    source,
    provenance,
    variants: variantSpecs.map(variant => ({ name: variant.name, entryVariant: variant.entryVariant, description: variant.description })),
    activityWaitMs,
    captures,
    timing: { totalMs },
    limitations: [
      'Baseline capture only; no candidate thresholds are asserted until the candidate contract is ready.',
      'Isolated headless Chromium with SwiftShader software GL; timings are harness diagnostics, not hardware performance evidence.',
      'Direct createOverviewRenderer mount covers the main graph surface, not the full packaged Paseo shell or host sidebar.',
      'Activity geometry comparison uses the same fixture and visible membership with new activity events and motion enabled before admission.',
      'Screen edge lengths rely on GraphOverlay.setRoutes route order matching layout project/edge order; full per-node and per-edge details are saved in snapshot JSON.',
    ],
  };
  const summaryFile = path.join(output, `graph-readability-${label}-summary.json`);
  await fsp.writeFile(summaryFile, JSON.stringify(summary, null, 2));
  await fsp.writeFile(path.join(output, `graph-readability-${label}-latest.json`), JSON.stringify({ summaryFile, generatedAt: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ ok: true, captureOnly: true, label, mode, summary: summaryFile, captures: captures.length, bundleSha256: provenance.bundle.sha256, totalMs }));
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
