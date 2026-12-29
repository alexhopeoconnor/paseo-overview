'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const VIEWPORT = { width: 1080, height: 890 };
const HTML = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif;background:#f7f8fb}#app{height:100%;display:flex;flex-direction:column}button,input{font-family:inherit}</style><div id="app"></div></html>';
const BROWSER_ARGS = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * fraction) - 1))];
}

function summarize(values) {
  if (!values.length) return { count: 0, min: null, p50: null, p95: null, max: null };
  const ordered = [...values].sort((a, b) => a - b);
  return {
    count: ordered.length,
    min: ordered[0],
    p50: percentile(ordered, 0.5),
    p95: percentile(ordered, 0.95),
    max: ordered[ordered.length - 1],
  };
}

function readConfig(env = process.env) {
  const mode = env.OVERVIEW_PERF_MODE || 'both';
  assert.ok(['both', 'baseline', 'candidate'].includes(mode), 'OVERVIEW_PERF_MODE must be both, baseline, or candidate');
  const repetitions = Number(env.OVERVIEW_PERF_REPETITIONS || 12);
  assert.ok(Number.isInteger(repetitions) && repetitions >= 10, 'OVERVIEW_PERF_REPETITIONS must be an integer >= 10');
  const output = env.OVERVIEW_PERF_OUTPUT || env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
  const baselineBundle = env.OVERVIEW_PERF_BASELINE_BUNDLE || '/baseline-output/operations-baseline.js';
  const candidateBundle = env.OVERVIEW_PERF_CANDIDATE_BUNDLE || '/out/operations-candidate.js';
  const sourceMeta = {
    baseline: {
      source: env.OVERVIEW_PERF_BASELINE_SOURCE || null,
      identity: env.OVERVIEW_PERF_BASELINE_SOURCE_SHA || null,
    },
    candidate: {
      source: env.OVERVIEW_PERF_CANDIDATE_SOURCE || null,
      identity: env.OVERVIEW_PERF_CANDIDATE_SOURCE_SHA || null,
    },
  };
  const bundles = {};
  if (mode === 'both' || mode === 'baseline') bundles.baseline = baselineBundle;
  if (mode === 'both' || mode === 'candidate') bundles.candidate = candidateBundle;
  for (const [kind, file] of Object.entries(bundles)) {
    assert.ok(path.isAbsolute(file), `${kind} bundle path must be absolute: ${file}`);
    assert.ok(fs.existsSync(file) && fs.statSync(file).isFile(), `Missing ${kind} bundle: ${file}`);
  }
  return { mode, repetitions, output, bundles, sourceMeta };
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function readCdpMetrics(cdp) {
  if (!cdp) return { available: false, values: null };
  try {
    const response = await cdp.send('Performance.getMetrics');
    const values = Object.fromEntries(response.metrics.map(item => [item.name, item.value]));
    return { available: true, values };
  } catch (error) {
    return { available: false, error: error instanceof Error ? error.message : String(error), values: null };
  }
}

function diffCdpMetrics(before, after) {
  if (!before?.available || !after?.available || !before.values || !after.values) return { available: false };
  const ms = key => (Number.isFinite(before.values[key]) && Number.isFinite(after.values[key]))
    ? (after.values[key] - before.values[key]) * 1000 : null;
  return {
    available: true,
    taskMs: ms('TaskDuration'),
    scriptMs: ms('ScriptDuration'),
    recalcStyleMs: ms('RecalcStyleDuration'),
    layoutMs: ms('LayoutDuration'),
  };
}

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const snapshot = page => page.evaluate(() => globalThis.__overviewOperations.snapshot());

async function startRafSampler(page) {
  await page.evaluate(() => {
    const sampler = { active: true, times: [] };
    window.__overviewPerfRaf = sampler;
    const tick = time => {
      if (!sampler.active) return;
      sampler.times.push(time);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function stopRafSampler(page) {
  const times = await page.evaluate(() => {
    const sampler = window.__overviewPerfRaf;
    if (!sampler) return [];
    sampler.active = false;
    return sampler.times;
  });
  const intervals = times.slice(1).map((time, index) => time - times[index]);
  return { frames: times.length, intervalsMs: summarize(intervals) };
}

async function waitForUsable(page, bundleKind, expectedProjectCards) {
  if (bundleKind === 'baseline') {
    await page.locator('[data-overview-kind="agent"]').first().waitFor({ timeout: 30_000 });
  } else {
    await page.getByTestId('overview-operational').waitFor({ timeout: 30_000 });
    await page.locator('[id^="overview-agent-"]').first().waitFor({ timeout: 30_000 });
    if (expectedProjectCards > 0) {
      await page.waitForFunction(min => document.querySelectorAll('[data-testid^="overview-project-card:"]').length >= min,
        expectedProjectCards, { timeout: 30_000 });
    }
  }
  await settle(page);
}

async function collectResourceCounts(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    let webglRenderer = null;
    if (canvas) {
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const debug = gl?.getExtension?.('WEBGL_debug_renderer_info');
      webglRenderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl?.getParameter?.(gl.RENDERER) ?? null;
    }
    return {
      domNodes: document.querySelectorAll('*').length,
      canvases: document.querySelectorAll('canvas').length,
      taskRows: document.querySelectorAll('[data-testid^="overview-agent:"]').length,
      overlayNodes: document.querySelectorAll('[data-overview-id]').length,
      projectCards: document.querySelectorAll('[data-testid^="overview-project-card:"]').length,
      webglRenderer,
    };
  });
}

async function measureSelections(page, bundleKind, targetId, repetitions) {
  const selector = bundleKind === 'baseline'
    ? `[data-overview-id="${targetId}"]`
    : `[data-testid="overview-agent:${targetId}"]`;
  const target = page.locator(selector);
  await target.waitFor({ state: 'visible', timeout: 15_000 });

  const samples = [];
  for (let round = 0; round < repetitions + 1; round++) {
    const warmup = round === 0;
    await target.scrollIntoViewIfNeeded();
    await settle(page);
    const box = await target.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, `Missing target box for ${selector}`);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    await page.evaluate(sel => {
      const element = document.querySelector(sel);
      if (!element) throw new Error(`Selection target missing: ${sel}`);
      const probe = { pointerDownAt: null, clickAt: null, inspectorAt: null, paintedAt: null, hitSameOrChild: false };
      window.__overviewSelectionProbe = probe;
      const hit = document.elementFromPoint(
        element.getBoundingClientRect().x + element.getBoundingClientRect().width / 2,
        element.getBoundingClientRect().y + element.getBoundingClientRect().height / 2,
      );
      probe.hitSameOrChild = !!hit && (hit === element || element.contains(hit));
      const onPointerDown = () => { if (probe.pointerDownAt === null) probe.pointerDownAt = performance.now(); };
      const onClick = () => { if (probe.clickAt === null) probe.clickAt = performance.now(); };
      element.addEventListener('pointerdown', onPointerDown, { capture: true, once: true });
      element.addEventListener('click', onClick, { capture: true, once: true });
      const checkInspector = () => {
        const panel = document.querySelector('[data-testid="overview-selection"]');
        if (!panel) return false;
        const rect = panel.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        if (probe.inspectorAt === null) {
          probe.inspectorAt = performance.now();
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (probe.paintedAt === null) probe.paintedAt = performance.now();
          }));
        }
        return true;
      };
      if (!checkInspector()) {
        const observer = new MutationObserver(() => {
          if (checkInspector()) observer.disconnect();
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true });
        probe.disconnect = () => observer.disconnect();
      }
    }, selector);

    const wallStart = Date.now();
    await page.mouse.move(cx, cy);
    await page.mouse.click(cx, cy);
    await page.waitForFunction(() => window.__overviewSelectionProbe?.paintedAt !== null, null, { timeout: 10_000 });
    const automationWallMs = Date.now() - wallStart;
    const probe = await page.evaluate(() => {
      const value = window.__overviewSelectionProbe;
      value?.disconnect?.();
      return {
        pointerDownAt: value.pointerDownAt,
        clickAt: value.clickAt,
        inspectorAt: value.inspectorAt,
        paintedAt: value.paintedAt,
        hitSameOrChild: value.hitSameOrChild,
      };
    });
    const ackOrigin = probe.pointerDownAt ?? probe.clickAt;
    const sample = {
      round,
      warmup,
      hitSameOrChild: probe.hitSameOrChild,
      pointerToInspectorMs: ackOrigin !== null && probe.inspectorAt !== null ? probe.inspectorAt - ackOrigin : null,
      clickToPaintedMs: probe.clickAt !== null && probe.paintedAt !== null ? probe.paintedAt - probe.clickAt : null,
      pointerToPaintedMs: ackOrigin !== null && probe.paintedAt !== null ? probe.paintedAt - ackOrigin : null,
      automationWallMs,
    };
    if (!warmup) samples.push(sample);

    await page.getByTestId('overview-details-close').click();
    await page.getByTestId('overview-selection').waitFor({ state: 'hidden', timeout: 10_000 });
    await settle(page);
  }

  return {
    targetId,
    selector,
    repetitions: samples.length,
    pointerToInspectorMs: summarize(samples.map(item => item.pointerToInspectorMs).filter(Number.isFinite)),
    clickToPaintedMs: summarize(samples.map(item => item.clickToPaintedMs).filter(Number.isFinite)),
    pointerToPaintedMs: summarize(samples.map(item => item.pointerToPaintedMs).filter(Number.isFinite)),
    automationWallMs: summarize(samples.map(item => item.automationWallMs)),
    samples,
  };
}

async function measurePassivePreviewUpdates(page, cdp, bundleKind, targetNodeId) {
  const projectRects = () => page.evaluate(kind => {
    const selector = kind === 'baseline' ? '[data-overview-kind="project"]' : '[data-testid^="overview-project-card:"]';
    return [...document.querySelectorAll(selector)].map(element => {
      const rect = element.getBoundingClientRect();
      return {
        id: element.getAttribute('data-overview-id') || element.getAttribute('data-testid'),
        x: rect.x, y: rect.y, width: rect.width, height: rect.height,
      };
    }).sort((a, b) => a.id.localeCompare(b.id));
  }, bundleKind);

  const beforeRects = await projectRects();
  const resourcesBefore = await collectResourceCounts(page);
  await page.evaluate(() => {
    const stats = { childListAdded: 0, childListRemoved: 0, attributes: 0, characterData: 0, styleOrTransformAttributes: 0 };
    const root = document.getElementById('app');
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'childList') {
          stats.childListAdded += record.addedNodes.length;
          stats.childListRemoved += record.removedNodes.length;
        } else if (record.type === 'attributes') {
          stats.attributes++;
          if (record.attributeName === 'style') stats.styleOrTransformAttributes++;
        } else if (record.type === 'characterData') {
          stats.characterData++;
        }
      }
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__overviewPassiveMutations = { observer, stats };
  });

  await startRafSampler(page);
  const cdpBefore = await readCdpMetrics(cdp);
  const started = Date.now();
  for (let step = 0; step < 5; step++) {
    await page.evaluate(({ nodeId, step }) => {
      const snap = globalThis.__overviewOperations.snapshot();
      const current = snap.model;
      const node = current.nodes.find(item => item.id === nodeId);
      if (!node) throw new Error(`Missing passive preview target node: ${nodeId}`);
      globalThis.__overviewOperations.updateModel({
        ...current,
        revision: current.revision + 1,
        events: [
          ...current.events,
          {
            id: `perf-passive-${step}`,
            hostId: node.hostId,
            nodeId: node.id,
            kind: 'tool',
            preview: { title: `Passive update ${step + 1}`, detail: `Check ${step + 1} completed`, truncated: false },
            sourceKey: `perf-passive-${node.id}`,
            timestamp: Date.now(),
          },
        ],
      });
    }, { nodeId: targetNodeId, step });
    await settle(page);
  }
  const elapsedMs = Date.now() - started;
  const cdpAfter = await readCdpMetrics(cdp);
  const raf = await stopRafSampler(page);
  const mutations = await page.evaluate(() => {
    const entry = window.__overviewPassiveMutations;
    entry.observer.disconnect();
    return entry.stats;
  });
  const afterRects = await projectRects();
  const resourcesAfter = await collectResourceCounts(page);
  let maxProjectGeometryDeltaPx = 0;
  assert.equal(afterRects.length, beforeRects.length, 'Passive preview updates must not change project root count');
  for (let index = 0; index < beforeRects.length; index++) {
    const left = beforeRects[index];
    const right = afterRects[index];
    assert.equal(right.id, left.id);
    for (const axis of ['x', 'y', 'width', 'height']) {
      maxProjectGeometryDeltaPx = Math.max(maxProjectGeometryDeltaPx, Math.abs(right[axis] - left[axis]));
    }
  }
  assert.ok(maxProjectGeometryDeltaPx < 0.5, `Passive preview updates moved project geometry by ${maxProjectGeometryDeltaPx}px`);

  return {
    updates: 5,
    elapsedMs,
    unchangedArrayRefs: true,
    projectRootsCount: beforeRects.length,
    maxProjectGeometryDeltaPx,
    mutations,
    cdp: diffCdpMetrics(cdpBefore, cdpAfter),
    raf,
    resourcesBefore,
    resourcesAfter,
    limitation: 'Observed via DOM MutationObserver, project bounding-box stability, and CDP metrics without altering product/entry instrumentation.',
  };
}

async function runBundle(chromium, bundleKind, bundlePath, repetitions) {
  const bundleBytes = fs.statSync(bundlePath).size;
  const bundleSha256 = sha256(bundlePath);
  let browser;
  let context;
  let cdp;
  const pageErrors = [];
  try {
    browser = await chromium.launch({ headless: true, args: BROWSER_ARGS });
    context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
      cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
    } catch {
      cdp = null;
    }

    const browserVersion = cdp ? await cdp.send('Browser.getVersion').catch(() => null) : null;
    await page.setContent(HTML);
    const cdpBeforeLoad = await readCdpMetrics(cdp);
    await startRafSampler(page);
    await page.addScriptTag({ path: bundlePath });
    await waitForUsable(page, bundleKind, 30);
    const representativeLoadMs = await page.evaluate(() => performance.now() - globalThis.__overviewOperations.snapshot().readableStartedAt);
    const cdpAfterLoad = await readCdpMetrics(cdp);
    const representativeRaf = await stopRafSampler(page);
    const representativeResources = await collectResourceCounts(page);
    const initialSnap = await snapshot(page);

    const errorNodeId = initialSnap.anchors.errorNodeId;
    const errorNode = initialSnap.model.nodes.find(node => node.id === errorNodeId);
    assert.ok(errorNode && errorNode.kind === 'agent', `Expected managed error anchor node: ${errorNodeId}`);

    const selection = await measureSelections(page, bundleKind, errorNodeId, repetitions);
    const passiveUpdates = await measurePassivePreviewUpdates(page, cdp, bundleKind, initialSnap.anchors.workingNodeId);

    // Sparse fleet sample via updateModel (<= 2 workspaces), before stress().
    const sparseCdpBefore = await readCdpMetrics(cdp);
    await startRafSampler(page);
    const sparseStart = await page.evaluate(({ targetId, workingId }) => {
      const snap = globalThis.__overviewOperations.snapshot();
      const full = snap.model;
      const keepNodeIds = new Set([targetId, workingId]);
      const keepNodes = full.nodes.filter(node => keepNodeIds.has(node.id));
      const keepWorkspaceIds = new Set(keepNodes.map(node => node.workspaceId).filter(Boolean));
      const keepWorkspaces = full.workspaces.filter(ws => keepWorkspaceIds.has(ws.id));
      const keepProjectIds = new Set(keepWorkspaces.map(ws => ws.projectDisplayId).filter(Boolean));
      const emptyProject = full.projects.find(project => !keepProjectIds.has(project.id) && project.workspaceIds.length === 0);
      if (emptyProject) keepProjectIds.add(emptyProject.id);
      const keepProjects = full.projects.filter(project => keepProjectIds.has(project.id));
      const ids = new Set([...keepProjects, ...keepWorkspaces, ...keepNodes].map(item => item.id));
      const sparse = {
        ...full,
        revision: full.revision + 1,
        projects: keepProjects,
        workspaces: keepWorkspaces,
        nodes: keepNodes,
        edges: full.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)),
        events: [],
        recentCommunications: [],
      };
      const start = performance.now();
      globalThis.__overviewOperations.updateModel(sparse);
      return {
        start,
        projectCount: keepProjects.length,
        workspaceCount: keepWorkspaces.length,
        nodeCount: keepNodes.length,
      };
    }, { targetId: errorNodeId, workingId: initialSnap.anchors.workingNodeId });
    if (bundleKind === 'baseline') {
      await page.waitForFunction(expected => document.querySelectorAll('[data-overview-kind="agent"]').length === expected.nodeCount
        && document.querySelectorAll('[data-overview-kind="workspace"]').length === expected.workspaceCount, sparseStart, { timeout: 30_000 });
    } else {
      await page.waitForFunction(expected => {
        const cards = document.querySelectorAll('[data-testid^="overview-project-card:"]').length;
        const rows = document.querySelectorAll('[id^="overview-agent-"]').length;
        return cards >= 1 && cards <= expected.projectCount && rows === expected.nodeCount;
      }, sparseStart, { timeout: 30_000 });
    }
    await settle(page);
    const sparseRenderedMs = await page.evaluate(start => performance.now() - start, sparseStart.start);
    const sparseCdpAfter = await readCdpMetrics(cdp);
    const sparseRaf = await stopRafSampler(page);
    const sparseResources = await collectResourceCounts(page);

    // 1,000-node stress fleet via __overviewOperations.stress().
    const stressCdpBefore = await readCdpMetrics(cdp);
    await startRafSampler(page);
    const stressStart = await page.evaluate(() => {
      const start = performance.now();
      globalThis.__overviewOperations.stress();
      return start;
    });
    if (bundleKind === 'baseline') {
      await page.waitForFunction(() => document.querySelectorAll('[data-overview-kind="workspace"]').length > 10
        && document.querySelectorAll('[data-overview-kind="agent"]').length > 10, null, { timeout: 30_000 });
    } else {
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="overview-project-card:"]').length >= 30
        && document.querySelectorAll('[id^="overview-agent-"]').length > 0, null, { timeout: 30_000 });
    }
    await settle(page);
    const stressRenderedMs = await page.evaluate(start => performance.now() - start, stressStart);
    const stressCdpAfter = await readCdpMetrics(cdp);
    const stressRaf = await stopRafSampler(page);
    const stressResources = await collectResourceCounts(page);

    const finalSnap = await snapshot(page);
    assert.equal(finalSnap.model.nodes.length, 1000, 'Stress model must contain 1,000 nodes');
    assert.equal(finalSnap.settingsCalls.filter(call => call.method === 'save').length, 0, 'Performance run must write no settings');
    assert.equal(finalSnap.openedAgents.length, 0, 'Performance run must not trigger agent chat navigation');
    assert.deepEqual(pageErrors, [], `Unexpected page errors in ${bundleKind}: ${JSON.stringify(pageErrors)}`);

    return {
      bundleKind,
      bundlePath,
      bundleBytes,
      bundleSha256,
      browserVersion,
      representative319: {
        nodes: initialSnap.model.nodes.length,
        readableMs: representativeLoadMs,
        resources: representativeResources,
        cdp: diffCdpMetrics(cdpBeforeLoad, cdpAfterLoad),
        raf: representativeRaf,
      },
      selection,
      passiveUpdates,
      sparse: {
        projects: sparseStart.projectCount,
        workspaces: sparseStart.workspaceCount,
        nodes: sparseStart.nodeCount,
        readableMs: sparseRenderedMs,
        resources: sparseResources,
        cdp: diffCdpMetrics(sparseCdpBefore, sparseCdpAfter),
        raf: sparseRaf,
      },
      stress1000: {
        nodes: finalSnap.model.nodes.length,
        readableMs: stressRenderedMs,
        resources: stressResources,
        cdp: diffCdpMetrics(stressCdpBefore, stressCdpAfter),
        raf: stressRaf,
      },
      observerAndSettings: {
        before: {
          observerInstances: initialSnap.observerInstances,
          activeObservers: initialSnap.activeObservers,
          settingsCalls: initialSnap.settingsCalls.length,
        },
        after: {
          observerInstances: finalSnap.observerInstances,
          activeObservers: finalSnap.activeObservers,
          settingsCalls: finalSnap.settingsCalls.length,
        },
      },
      pageErrors,
    };
  } finally {
    try { await cdp?.detach?.(); } catch {}
    try { await context?.close(); } catch {}
    try { await browser?.close(); } catch {}
  }
}

function compactSummary(run) {
  return {
    bundleSha256: run.bundleSha256,
    bundleBytes: run.bundleBytes,
    browserVersion: run.browserVersion?.product ?? run.browserVersion?.userAgent ?? null,
    representative319: {
      readableMs: run.representative319.readableMs,
      domNodes: run.representative319.resources.domNodes,
      canvases: run.representative319.resources.canvases,
      taskRows: run.representative319.resources.taskRows,
      overlayNodes: run.representative319.resources.overlayNodes,
      rafP95Ms: run.representative319.raf.intervalsMs.p95,
      rafMaxMs: run.representative319.raf.intervalsMs.max,
      cdpTaskMs: run.representative319.cdp.taskMs ?? null,
      cdpScriptMs: run.representative319.cdp.scriptMs ?? null,
    },
    selection: {
      targetId: run.selection.targetId,
      repetitions: run.selection.repetitions,
      pointerToInspectorMs: run.selection.pointerToInspectorMs,
      clickToPaintedMs: run.selection.clickToPaintedMs,
      pointerToPaintedMs: run.selection.pointerToPaintedMs,
      automationWallMs: run.selection.automationWallMs,
    },
    passiveUpdates: {
      updates: run.passiveUpdates.updates,
      maxProjectGeometryDeltaPx: run.passiveUpdates.maxProjectGeometryDeltaPx,
      mutations: run.passiveUpdates.mutations,
      cdpLayoutMs: run.passiveUpdates.cdp.layoutMs ?? null,
      cdpTaskMs: run.passiveUpdates.cdp.taskMs ?? null,
    },
    sparse: {
      nodes: run.sparse.nodes,
      readableMs: run.sparse.readableMs,
      domNodes: run.sparse.resources.domNodes,
    },
    stress1000: {
      nodes: run.stress1000.nodes,
      readableMs: run.stress1000.readableMs,
      domNodes: run.stress1000.resources.domNodes,
      canvases: run.stress1000.resources.canvases,
      taskRows: run.stress1000.resources.taskRows,
      rafMaxMs: run.stress1000.raf.intervalsMs.max,
      cdpTaskMs: run.stress1000.cdp.taskMs ?? null,
    },
    observerAndSettings: run.observerAndSettings,
  };
}

async function main() {
  const config = readConfig(process.env);
  await fsp.mkdir(config.output, { recursive: true });
  const { chromium } = require('/fork/node_modules/playwright');
  const results = {
    schemaVersion: 1,
    environment: 'Headless software-rendered Chromium (SwiftShader) with actual OverviewScreen and stubbed SDK hosts/settings/observer; software timings are relative matched observations, not GPU or physical-device proof.',
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    mode: config.mode,
    repetitions: config.repetitions,
    sources: config.sourceMeta,
    compact: {},
    runs: {},
  };

  for (const [kind, file] of Object.entries(config.bundles)) {
    const run = await runBundle(chromium, kind, file, config.repetitions);
    results.runs[kind] = run;
    results.compact[kind] = compactSummary(run);
  }

  const outFile = path.join(config.output, 'operations-performance-results.json');
  const summaryFile = path.join(config.output, 'operations-performance-summary.json');
  await fsp.writeFile(outFile, JSON.stringify(results, null, 2) + '\n');
  await fsp.writeFile(summaryFile, JSON.stringify({
    schemaVersion: results.schemaVersion,
    environment: results.environment,
    viewport: results.viewport,
    deviceScaleFactor: results.deviceScaleFactor,
    reducedMotion: results.reducedMotion,
    sources: results.sources,
    compact: results.compact,
  }, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, outFile, summaryFile, mode: config.mode, compact: results.compact }, null, 2));
}

module.exports = { percentile, summarize, readConfig };
if (require.main === module) {
  main().catch(error => {
    console.error(error?.stack || error);
    process.exitCode = 1;
  });
}
