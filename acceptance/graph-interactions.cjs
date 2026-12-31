'use strict';

/**
 * Actual-browser main-graph interaction acceptance for G07/G09/G10/G11.
 *
 * Mounts the ordinary main createOverviewRenderer (no input.scene, no cards
 * diversion) with representativeOperationsFixture and a harness dense-workspace
 * fixture, then drives real Chromium pointer, wheel, keyboard and media
 * interactions. Assertions fail on target misses; this is not capture-only.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const output = process.env.OVERVIEW_GRAPH_OUTPUT || process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const sourceRoot = process.env.OVERVIEW_GRAPH_SOURCE || '/plugin';
const entry = path.resolve(process.env.OVERVIEW_GRAPH_ENTRY || '/plugin/acceptance/graph-readability-entry.ts');
const baselineRoot = process.env.OVERVIEW_GRAPH_BASELINE || '/baseline';
const viewport = { width: 1075, height: 838 };
const browserArgs = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Arial,sans-serif;background:#f7f8fb}#graph{position:relative;width:100%;height:100%;overflow:hidden}</style><div id="graph"></div></html>';

const sha256File = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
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
  const bundle = path.join(output, 'graph-interactions.js');
  await build({
    entryPoints: [entry],
    nodePaths: ['/plugin/node_modules', path.join(sourceRoot, 'node_modules'), '/fork/node_modules'].filter((value, index, all) => value && all.indexOf(value) === index),
    plugins: [{
      name: 'graph-interactions-source-alias',
      setup(builder) {
        builder.onResolve({ filter: /^\.\.?\// }, args => {
          if (path.resolve(args.importer) !== entry) return undefined;
          const sourceTarget = path.resolve(sourceRoot, 'acceptance', args.path);
          const resolved = resolveSourceImport(sourceTarget);
          if (fs.existsSync(resolved)) return { path: resolved };
          // New test fixtures stay current while product imports bind to sourceRoot.
          const fixtureTarget = path.resolve('/plugin/acceptance', args.path);
          return { path: resolveSourceImport(fixtureTarget) };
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

const settle = (page, frames = 3) => page.evaluate(count => new Promise(resolve => {
  let seen = 0;
  const tick = () => { seen += 1; if (seen >= count) resolve(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}), frames);

const snapshot = (page, state = 'snapshot') => page.evaluate(value => window.overviewGraphReadability.snapshot(value), state);
const getCamera = page => page.evaluate(() => window.overviewGraphReadability.getCamera());
const getState = page => page.evaluate(() => window.overviewGraphReadability.state());
const getAlignment = page => page.evaluate(() => window.overviewGraphReadability.alignmentEvidence());
const getNodeInfo = (page, id) => page.evaluate(nodeId => window.overviewGraphReadability.nodeInfo(nodeId), id);

function assertCameraClose(actual, expected, label, tolerance = 0.15, zoomTolerance = 0.001) {
  assert.ok(actual && expected, `${label}: camera missing`);
  assert.ok(Math.abs(actual.x - expected.x) <= tolerance, `${label}: camera x ${actual.x} != ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) <= tolerance, `${label}: camera y ${actual.y} != ${expected.y}`);
  assert.ok(Math.abs(actual.zoom - expected.zoom) <= zoomTolerance, `${label}: camera zoom ${actual.zoom} != ${expected.zoom}`);
}

function assertAlignment(alignment, label, maxError = 1, expectedProjects = 33) {
  assert.ok(alignment, `${label}: alignment evidence missing`);
  assert.ok(alignment.projects === expectedProjects && alignment.groups === expectedProjects,
    `${label}: expected ${expectedProjects} project groups, got ${alignment.projects}/${alignment.groups}`);
  assert.ok(alignment.sceneCameraTransform.available && alignment.sceneCameraTransform.maxError <= maxError,
    `${label}: scene/camera transform error ${JSON.stringify(alignment.sceneCameraTransform)}`);
  assert.equal(alignment.overlayDomNodes.missing, 0, `${label}: overlay DOM nodes missing ${JSON.stringify(alignment.overlayDomNodes.missingExamples)}`);
  assert.ok(alignment.overlayDomNodes.compared > 0 && alignment.overlayDomNodes.maxCenterError <= maxError,
    `${label}: overlay node alignment error ${JSON.stringify(alignment.overlayDomNodes)}`);
  assert.equal(alignment.overlayRoutes.missing, 0, `${label}: routes missing ${JSON.stringify(alignment.overlayRoutes.missingExamples)}`);
  assert.equal(alignment.overlayRoutes.shapeMismatch, 0, `${label}: route shape mismatch ${alignment.overlayRoutes.shapeMismatch}`);
  assert.ok(alignment.overlayRoutes.compared > 0 && alignment.overlayRoutes.pointsCompared > 0
    && alignment.overlayRoutes.maxPointError <= maxError,
    `${label}: route alignment error ${JSON.stringify(alignment.overlayRoutes)}`);
}

async function setupPage(browser, errors, options = {}) {
  const page = await browser.newPage({
    viewport: options.viewport || viewport,
    deviceScaleFactor: 1,
    reducedMotion: options.reducedMotion || 'no-preference',
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  await page.setContent(html);
  await page.addScriptTag({ path: options.bundle });
  await page.evaluate(() => {
    window.__interactionWheels = [];
    window.addEventListener('wheel', event => window.__interactionWheels.push({
      deltaX: event.deltaX, deltaY: event.deltaY, clientX: event.clientX, clientY: event.clientY,
      ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey,
      defaultPrevented: event.defaultPrevented, timeStamp: event.timeStamp,
    }), { passive: true });
  });
  const mountInfo = await page.evaluate(name => window.overviewGraphReadability.mount(name, { metricsVariant: 'source' }), options.fixture || 'representative');
  await page.waitForFunction(() => window.overviewGraphReadability?.ready(), null, { timeout: 180_000, polling: 'raf' });
  await settle(page, 4);
  return { page, mountInfo };
}

async function visibleNode(page, criteria = {}) {
  return page.evaluate(query => {
    const margin = query.margin ?? 4;
    for (const element of document.querySelectorAll('[data-overview-id]')) {
      const kind = element.dataset.overviewKind || '';
      if (query.kinds && !query.kinds.includes(kind)) continue;
      if (query.workspaceId && element.dataset.overviewWorkspace !== query.workspaceId) continue;
      if (query.projectId && element.dataset.overviewProject !== query.projectId) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.x < margin || rect.y < margin || rect.x + rect.width > innerWidth - margin || rect.y + rect.height > innerHeight - margin) continue;
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || (hit !== element && !element.contains(hit))) continue;
      return {
        id: element.dataset.overviewId,
        kind, rawKind: kind,
        role: element.dataset.overviewRole || '',
        workspaceId: element.dataset.overviewWorkspace || '',
        projectId: element.dataset.overviewProject || '',
        label: element.getAttribute('aria-label') || '',
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        center: { x, y },
      };
    }
    return null;
  }, criteria);
}

async function blankPoint(page) {
  const point = await page.evaluate(() => {
    const canvas = document.querySelector('#graph canvas');
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    for (let y = rect.y + 35; y < rect.y + rect.height - 95; y += 18) {
      for (let x = rect.x + 35; x < rect.x + rect.width - 35; x += 18) {
        if (document.elementFromPoint(x, y) === canvas) return { x, y };
      }
    }
    for (let y = rect.y + 35; y < rect.y + rect.height - 95; y += 8) {
      for (let x = rect.x + 35; x < rect.x + rect.width - 35; x += 8) {
        if (document.elementFromPoint(x, y) === canvas) return { x, y };
      }
    }
    return null;
  });
  assert.ok(point, 'Could not find an empty canvas point for pointer interaction');
  return point;
}

async function clickNode(page, id) {
  const info = await getNodeInfo(page, id);
  assert.ok(info?.rect, `Node ${id} has no DOM rect`);
  const x = info.rect.x + info.rect.width / 2;
  const y = info.rect.y + info.rect.height / 2;
  const hittable = await page.evaluate(({ id, x, y }) => {
    const element = [...document.querySelectorAll('[data-overview-id]')].find(item => item.dataset.overviewId === id);
    const hit = document.elementFromPoint(x, y);
    return !!element && !!hit && (hit === element || element.contains(hit));
  }, { id, x, y });
  assert.ok(hittable, `Node ${id} center is not hittable at ${x},${y}`);
  await page.mouse.click(x, y);
  await settle(page, 3);
}

async function waitFocus(page, expected) {
  await page.waitForFunction(scope => {
    const current = window.overviewGraphReadability.state().focusedScope;
    return scope === null ? current === null : !!current && current.kind === scope.kind && current.id === scope.id;
  }, expected, { timeout: 15_000, polling: 'raf' });
  await settle(page, 3);
}

async function waitNodeInViewport(page, id, timeout = 15_000) {
  await page.waitForFunction(nodeId => {
    const info = window.overviewGraphReadability.nodeInfo(nodeId);
    const rect = info?.rect;
    return !!rect && rect.width > 0 && rect.height > 0
      && rect.x >= -0.5 && rect.y >= -0.5
      && rect.x + rect.width <= innerWidth + 0.5 && rect.y + rect.height <= innerHeight + 0.5;
  }, id, { timeout, polling: 'raf' });
  await settle(page, 2);
}

async function waitCameraChanged(page, previous, timeout = 10_000) {
  await page.waitForFunction(prev => {
    const camera = window.overviewGraphReadability.getCamera();
    return !!camera && (!prev || Math.hypot(camera.x - prev.x, camera.y - prev.y) > 0.01 || Math.abs(camera.zoom - prev.zoom) > 0.0001);
  }, previous, { timeout, polling: 'raf' });
  await settle(page, 3);
}

async function wheelEvents(page) {
  return page.evaluate(() => [...window.__interactionWheels]);
}

async function clearWheelEvents(page) {
  await page.evaluate(() => { window.__interactionWheels.length = 0; });
}

async function dispatchWheel(page, cdp, { x, y, deltaX = 0, deltaY = 0, modifiers = 0 }) {
  await page.mouse.move(x, y);
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x, y, deltaX, deltaY, modifiers, pointerType: 'mouse',
  });
  await page.waitForTimeout(60);
  await settle(page, 3);
}

async function dragPointer(page, { start, dx, dy, steps = 4 }) {
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y + dy, { steps });
  const cursorGrabbing = await page.evaluate(() => document.querySelector('#graph canvas').style.cursor);
  await page.mouse.up();
  await settle(page, 3);
  return { cursorGrabbing };
}

function compareActivityGeometry(quiet, active) {
  const quietNodes = new Map(quiet.nodes.map(node => [node.id, node]));
  let maxNodeCenterDelta = 0, maxNodeTargetDelta = 0, comparedNodes = 0;
  for (const node of active.nodes) {
    const prior = quietNodes.get(node.id);
    if (!prior) continue;
    comparedNodes += 1;
    maxNodeCenterDelta = Math.max(maxNodeCenterDelta, Math.hypot(node.center.x - prior.center.x, node.center.y - prior.center.y));
    maxNodeTargetDelta = Math.max(maxNodeTargetDelta, Math.abs(node.targetCssWidth - prior.targetCssWidth), Math.abs(node.targetCssHeight - prior.targetCssHeight));
  }
  const quietClusters = new Map((quiet.bounds || []).map(cluster => [cluster.id, cluster]));
  let maxClusterDelta = 0, maxClusterScaleDelta = 0;
  for (const cluster of active.bounds || []) {
    const prior = quietClusters.get(cluster.id);
    if (!prior) continue;
    maxClusterDelta = Math.max(maxClusterDelta,
      Math.abs(cluster.bounds.x - prior.bounds.x), Math.abs(cluster.bounds.y - prior.bounds.y),
      Math.abs(cluster.bounds.width - prior.bounds.width), Math.abs(cluster.bounds.height - prior.bounds.height));
    maxClusterScaleDelta = Math.max(maxClusterScaleDelta, Math.abs(cluster.scale - prior.scale));
  }
  const quietEdges = new Map((quiet.edges?.series?.ownership || []).map(edge => [`${edge.projectId}\u0000${edge.edgeId}`, edge]));
  let maxEdgeWorldDelta = 0, maxEdgeScreenDelta = 0, comparedEdges = 0;
  for (const edge of active.edges?.series?.ownership || []) {
    const prior = quietEdges.get(`${edge.projectId}\u0000${edge.edgeId}`);
    if (!prior) continue;
    comparedEdges += 1;
    maxEdgeWorldDelta = Math.max(maxEdgeWorldDelta, Math.abs(edge.worldLength - prior.worldLength));
    if (typeof edge.screenLength === 'number' && typeof prior.screenLength === 'number') {
      maxEdgeScreenDelta = Math.max(maxEdgeScreenDelta, Math.abs(edge.screenLength - prior.screenLength));
    }
  }
  return {
    comparedNodes, comparedEdges,
    maxNodeCenterDeltaCss: round(maxNodeCenterDelta),
    maxNodeTargetDeltaCss: round(maxNodeTargetDelta),
    maxClusterBoundsDeltaCss: round(maxClusterDelta),
    maxClusterScaleDelta: round(maxClusterScaleDelta, 6),
    maxEdgeWorldDelta: round(maxEdgeWorldDelta),
    maxEdgeScreenDeltaCss: round(maxEdgeScreenDelta),
  };
}

function readBaselineMetricsReference() {
  const metricsPath = path.join(baselineRoot, 'client/scene/metrics.ts');
  if (!fs.existsSync(metricsPath)) return null;
  const source = fs.readFileSync(metricsPath, 'utf8');
  const match = /kind === "completed-group"[\s\S]*?body:\s*\{[^}]*height:\s*(\d+)[\s\S]*?bounds:\s*\{[^}]*height:\s*(\d+)/.exec(source);
  return {
    source: metricsPath,
    artworkHeight: match ? Number(match[1]) : null,
    reservedBoundsHeight: match ? Number(match[2]) : null,
  };
}

async function runMainInteractions(browser, bundle, errors, results) {
  const { page, mountInfo } = await setupPage(browser, errors, { bundle, fixture: 'representative' });
  const out = results.main = { mountInfo, checks: {} };
  const cdp = await page.context().newCDPSession(page);
  try {
    // Reset and initial camera/artwork/hit-target evidence.
    const mountCamera = await getCamera(page);
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const initialSnapshot = await snapshot(page, 'reset');
    assert.equal(mountInfo.nodes, 319);
    assert.equal(initialSnapshot.focusedScope, null);
    assert.equal(initialSnapshot.selectedId, null);
    assert.equal(initialSnapshot.resources.canvases, 1);
    assert.equal(initialSnapshot.camera.cameraControls.length, 4, 'Four direct camera controls are exposed');
    for (const control of initialSnapshot.camera.cameraControls) {
      assert.ok(control.visible && control.rect.height >= 44, `Camera control ${control.action} must be visible and at least 44px high`);
    }
    const cameraReset = initialSnapshot.camera.camera;
    assert.ok(cameraReset && Math.abs(cameraReset.zoom - 1) < 0.0001, 'Readable reset camera is at zoom 1');
    assert.equal(initialSnapshot.typography.thresholds.targetLocalBelow44, 0, 'Every visible main-graph hit target must reserve at least 44 CSS px');
    assert.equal(initialSnapshot.layoutFootprints.byKind['completed-group'].boundsHeight.min, 48, 'Collapsed group reserved bounds height is 48');
    assert.equal(initialSnapshot.layoutFootprints.byKind['completed-group'].boundsHeight.max, 48, 'Collapsed group reserved bounds height stays 48');
    assert.equal(initialSnapshot.layoutFootprints.byKind['completed-group'].bodyHeight.min, 34, 'Collapsed group artwork/body height remains 34');
    const completedGroupArtwork = initialSnapshot.typography.byKind['completed-group'].iconCssPx;
    assert.equal(completedGroupArtwork.min, 34, 'Collapsed group artwork glyph remains 34 CSS px');
    assert.equal(completedGroupArtwork.max, 34, 'Collapsed group artwork glyph remains 34 CSS px');
    assert.deepEqual(initialSnapshot.alignment.sceneCameraTransform.maxError <= 1, true, 'Reset alignment scene/camera');
    assertAlignment(initialSnapshot.alignment, 'reset readable');
    out.checks.reset = {
      camera: cameraReset,
      cameraAtMount: mountCamera,
      controls: initialSnapshot.camera.cameraControls,
      hitTargetsLocalMin: Object.fromEntries(Object.entries(initialSnapshot.typography.byKind).map(([kind, value]) => [kind, value.targetLocalPx.min])),
      completedGroup: {
        artwork: completedGroupArtwork, bodyHeight: initialSnapshot.layoutFootprints.byKind['completed-group'].bodyHeight,
        reservedBoundsHeight: initialSnapshot.layoutFootprints.byKind['completed-group'].boundsHeight,
      },
      alignment: initialSnapshot.alignment,
    };
    await page.screenshot({ path: path.join(output, 'reset.png') });
    await page.screenshot({ path: path.join(output, 'quiet.png') });

    // Pointer pan threshold and drag release vs deselect.
    const panTarget = await visibleNode(page, { kinds: ['agent', 'provider-subagent'], margin: 80 });
    assert.ok(panTarget, 'A visible agent is available for pointer selection/pan checks');
    await clickNode(page, panTarget.id);
    await page.waitForFunction(id => window.overviewGraphReadability.state().selectedId === id, panTarget.id, { timeout: 10_000 });
    await settle(page, 3);
    const cameraBeforePan = await getCamera(page);
    const panStart = await blankPoint(page);
    const drag = await dragPointer(page, { start: panStart, dx: 9, dy: 7 });
    const cameraAfterPan = await getCamera(page);
    assert.ok(drag.cursorGrabbing === 'grabbing', `Canvas cursor changes to grabbing during drag: ${drag.cursorGrabbing}`);
    assert.ok(Math.hypot(cameraAfterPan.x - cameraBeforePan.x, cameraAfterPan.y - cameraBeforePan.y) > 1,
      'Pointer movement beyond the 4px threshold actually pans the main graph');
    assert.equal((await getState(page)).selectedId, panTarget.id, 'A real drag release preserves selection instead of deselecting');
    assert.equal((await getState(page)).focusedScope, null, 'A real drag release does not invoke Back');
    out.checks.pointerPan = {
      target: panTarget.id, thresholdPx: 4, drag: { dx: 9, dy: 7 },
      cameraBefore: cameraBeforePan, cameraAfter: cameraAfterPan, selectionPreserved: true, cursorDuringDrag: drag.cursorGrabbing,
    };

    const cameraBeforeClick = await getCamera(page);
    const smallStart = await blankPoint(page);
    await page.mouse.move(smallStart.x, smallStart.y);
    await page.mouse.down();
    await page.mouse.move(smallStart.x + 3, smallStart.y + 2, { steps: 1 });
    const cameraDuringSmall = await getCamera(page);
    await page.mouse.up();
    await settle(page, 3);
    const stateAfterSmall = await getState(page);
    assert.equal(stateAfterSmall.selectedId, null, 'A sub-threshold background click deselects the selected agent');
    assertCameraClose(cameraDuringSmall, cameraBeforeClick, 'Sub-threshold pointer drag does not pan', 0.01, 0.0001);
    assertCameraClose(await getCamera(page), cameraBeforeClick, 'Sub-threshold pointer release leaves camera unchanged', 0.01, 0.0001);
    const focusedReturn = await page.evaluate(() => document.activeElement?.getAttribute('data-overview-id'));
    assert.equal(focusedReturn, panTarget.id, 'Deselect focus returns to the originating graph node');
    out.checks.pointerThreshold = {
      cameraBefore: cameraBeforeClick, cameraDuring: cameraDuringSmall, cameraAfter: await getCamera(page),
      selectedAfter: stateAfterSmall.selectedId, focusReturnedTo: focusedReturn,
    };

    // Wheel anchored zoom and browser Ctrl/Cmd wheel passthrough.
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    assertCameraClose(await getCamera(page), cameraReset, 'Reset control returns readable camera');
    const anchor = { x: Math.round(viewport.width * 0.58), y: Math.round(viewport.height * 0.46) };
    await clearWheelEvents(page);
    const wheelBefore = await getCamera(page);
    const worldBefore = { x: (anchor.x - wheelBefore.x) / wheelBefore.zoom, y: (anchor.y - wheelBefore.y) / wheelBefore.zoom };
    await dispatchWheel(page, cdp, { x: anchor.x, y: anchor.y, deltaY: -120, modifiers: 0 });
    const wheelAfter = await getCamera(page);
    assert.ok(wheelAfter.zoom > wheelBefore.zoom, 'Plain wheel over the graph zooms in');
    const anchoredError = Math.hypot(wheelAfter.x + worldBefore.x * wheelAfter.zoom - anchor.x,
      wheelAfter.y + worldBefore.y * wheelAfter.zoom - anchor.y);
    assert.ok(anchoredError <= 1, `Pointer-centred wheel zoom preserves anchor within 1 CSS px: ${anchoredError}`);
    const plainWheelEvents = await wheelEvents(page);
    assert.ok(plainWheelEvents.some(event => event.deltaY === -120 && event.defaultPrevented === true), 'Plain wheel is handled and prevented');
    out.checks.wheelZoom = { anchor, before: wheelBefore, after: wheelAfter, anchoredErrorCssPx: round(anchoredError) };

    await dispatchWheel(page, cdp, { x: anchor.x, y: anchor.y, deltaY: 120, modifiers: 0 });
    const wheelOut = await getCamera(page);
    const worldOut = { x: (anchor.x - wheelAfter.x) / wheelAfter.zoom, y: (anchor.y - wheelAfter.y) / wheelAfter.zoom };
    const anchoredErrorOut = Math.hypot(wheelOut.x + worldOut.x * wheelOut.zoom - anchor.x,
      wheelOut.y + worldOut.y * wheelOut.zoom - anchor.y);
    assert.ok(anchoredErrorOut <= 1, `Zoom-out pointer anchor error <=1px: ${anchoredErrorOut}`);
    out.checks.wheelZoomOut = { before: wheelAfter, after: wheelOut, anchoredErrorCssPx: round(anchoredErrorOut) };

    const cameraBeforeShift = await getCamera(page);
    await clearWheelEvents(page);
    await dispatchWheel(page, cdp, { x: anchor.x, y: anchor.y, deltaY: 80, modifiers: 8 });
    const cameraAfterShift = await getCamera(page);
    assert.ok(Math.hypot(cameraAfterShift.x - cameraBeforeShift.x, cameraAfterShift.y - cameraBeforeShift.y) > 1,
      'Shift-wheel pans the graph');
    assert.ok(Math.abs(cameraAfterShift.zoom - cameraBeforeShift.zoom) < 0.0001, 'Shift-wheel does not change zoom');
    const shiftEvents = await wheelEvents(page);
    assert.ok(shiftEvents.some(event => event.shiftKey && event.defaultPrevented === true), 'Shift-wheel event is handled');
    out.checks.shiftWheelPan = { before: cameraBeforeShift, after: cameraAfterShift, event: shiftEvents.find(event => event.shiftKey) };

    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const passthrough = {};
    for (const [name, modifiers, key] of [['ctrl', 2, 'ctrlKey'], ['meta', 4, 'metaKey']]) {
      const before = await getCamera(page);
      await clearWheelEvents(page);
      await dispatchWheel(page, cdp, { x: anchor.x, y: anchor.y, deltaY: -120, modifiers });
      const after = await getCamera(page);
      const events = await wheelEvents(page);
      const matching = events.find(event => event[key] === true);
      assert.ok(matching, `${name} wheel event reached the page`);
      assert.equal(matching.defaultPrevented, false, `${name} wheel must not be prevented by Overview`);
      assertCameraClose(after, before, `${name} wheel must pass through without changing graph camera`, 0.001, 0.0001);
      passthrough[name] = { event: matching, cameraBefore: before, cameraAfter: after };
    }
    out.checks.modifierWheelPassthrough = passthrough;

    // Zoom controls and Fit all vs readable Reset.
    await page.locator('#overview-graph-zoom-in').click();
    await settle(page, 3);
    const zoomIn1 = await getCamera(page);
    assert.ok(Math.abs(zoomIn1.zoom - 1.25) < 0.001, `Zoom in control multiplies zoom by 1.25: ${zoomIn1.zoom}`);
    await page.locator('#overview-graph-zoom-in').click();
    await settle(page, 3);
    const zoomIn2 = await getCamera(page);
    assert.ok(Math.abs(zoomIn2.zoom - 1.5625) < 0.001, `Second zoom in control reaches 1.5625: ${zoomIn2.zoom}`);
    await page.locator('#overview-graph-zoom-out').click();
    await settle(page, 3);
    const zoomOut = await getCamera(page);
    assert.ok(Math.abs(zoomOut.zoom - 1.25) < 0.001, `Zoom out control divides zoom by 1.25: ${zoomOut.zoom}`);
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    assertCameraClose(await getCamera(page), cameraReset, 'Reset returns readable camera after control zoom');
    await page.locator('#overview-graph-fit-all').click();
    await waitCameraChanged(page, cameraReset);
    const fitAllCamera = await getCamera(page);
    assert.ok(fitAllCamera.zoom < 1 && fitAllCamera.zoom >= 0.04, `Fit all uses schematic zoom below readable 1: ${fitAllCamera.zoom}`);
    const fitRoots = await page.evaluate(() => {
      const roots = [...document.querySelectorAll('[data-overview-id]')]
        .filter(element => ['project', 'logical-project'].includes(element.dataset.overviewKind));
      return {
        count: roots.length,
        inside: roots.filter(element => {
          const rect = element.getBoundingClientRect();
          return rect.x >= -0.5 && rect.y >= -0.5 && rect.right <= innerWidth + 0.5 && rect.bottom <= innerHeight + 0.5;
        }).length,
      };
    });
    assert.equal(fitRoots.count, 33, 'All 33 project roots exist in the main graph');
    assert.equal(fitRoots.inside, 33, `Fit all brings all 33 project roots inside viewport: ${fitRoots.inside}/33`);
    await page.screenshot({ path: path.join(output, 'fit-all.png') });
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const resetAfterFit = await getCamera(page);
    assertCameraClose(resetAfterFit, cameraReset, 'Readable Reset differs from Fit all and restores reset camera');
    assert.ok(Math.abs(resetAfterFit.zoom - fitAllCamera.zoom) > 0.01, 'Fit all and readable Reset remain distinct cameras');
    out.checks.controlsAndFit = {
      zoomIn: [zoomIn1, zoomIn2], zoomOut, reset: resetAfterFit, fitAll: fitAllCamera, fitRoots,
    };

    // All 33 project roots reachable including offscreen via focus/keyboard.
    const rootsBefore = await page.evaluate(() => [...document.querySelectorAll('[data-overview-id]')]
      .filter(element => ['project', 'logical-project'].includes(element.dataset.overviewKind))
      .map(element => ({ id: element.dataset.overviewId, kind: element.dataset.overviewKind, rect: (() => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })() })));
    assert.equal(rootsBefore.length, 33);
    const offscreenRoot = rootsBefore.find(root => root.rect.x + root.rect.width <= 0 || root.rect.y + root.rect.height <= 0
      || root.rect.x >= viewport.width || root.rect.y >= viewport.height);
    assert.ok(offscreenRoot, 'At readable reset at least one project root starts offscreen');
    const cameraBeforeReveal = await getCamera(page);
    await page.evaluate(id => {
      const element = [...document.querySelectorAll('[data-overview-id]')].find(item => item.dataset.overviewId === id);
      element.focus({ preventScroll: true });
    }, offscreenRoot.id);
    try {
      await waitNodeInViewport(page, offscreenRoot.id);
    } catch (error) {
      const debugInfo = await getNodeInfo(page, offscreenRoot.id).catch(() => null);
      const debugCamera = await getCamera(page).catch(() => null);
      const debugActive = await page.evaluate(() => ({ id: document.activeElement?.id, overviewId: document.activeElement?.dataset?.overviewId, tag: document.activeElement?.tagName })).catch(() => null);
      throw new Error(`Reveal timeout for ${offscreenRoot.id}: before=${JSON.stringify(offscreenRoot.rect)} info=${JSON.stringify(debugInfo)} camera=${JSON.stringify(debugCamera)} active=${JSON.stringify(debugActive)} cause=${error.message}`);
    }
    await waitCameraChanged(page, cameraBeforeReveal);
    const revealState = await page.evaluate(() => document.activeElement?.id);
    assert.equal(revealState, `overview-graph-${offscreenRoot.id}`, 'Offscreen project focus reveals and focuses its graph node');
    const visited = [offscreenRoot.id];
    let previousId = offscreenRoot.id;
    for (let step = 0; step < 32; step++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(previous => {
        const active = document.activeElement;
        return !!active && active.id.startsWith('overview-graph-') && active.dataset.overviewId !== previous
          && ['project', 'logical-project'].includes(active.dataset.overviewKind);
      }, previousId, { timeout: 10_000, polling: 'raf' });
      const next = await page.evaluate(() => document.activeElement.dataset.overviewId);
      await waitNodeInViewport(page, next);
      visited.push(next);
      previousId = next;
    }
    assert.equal(new Set(visited).size, 33, `ArrowRight cycles all 33 project roots: ${new Set(visited).size}`);
    assert.deepEqual([...visited].sort(), rootsBefore.map(root => root.id).sort(), 'Every project root is reachable by keyboard/focus');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(start => document.activeElement?.dataset.overviewId === start, offscreenRoot.id, { timeout: 10_000, polling: 'raf' });
    out.checks.projectRoots = {
      count: 33, offscreenStart: offscreenRoot.id, visitedCount: new Set(visited).size,
      wrapsToStart: true, revealCameraChanged: true,
    };
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    assertCameraClose(await getCamera(page), cameraReset, 'Reset after keyboard project root traversal');

    // Native Shift+Tab from the control cluster to the last overlay node: focus
    // reveal must use the camera and never scroll the overlay/parent element.
    await page.locator('#overview-graph-zoom-out').focus();
    const lastOverlayNode = await page.evaluate(() => {
      const overlay = document.querySelector('[aria-label="Project activity graphs"]');
      const focusable = [...overlay.querySelectorAll('[data-overview-id]')].filter(element => !element.disabled && element.tabIndex >= 0);
      const last = focusable[focusable.length - 1];
      const rect = last.getBoundingClientRect();
      return {
        id: last.dataset.overviewId,
        kind: last.dataset.overviewKind,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        offscreen: rect.x + rect.width <= 0 || rect.y + rect.height <= 0 || rect.x >= innerWidth || rect.y >= innerHeight,
      };
    });
    assert.ok(lastOverlayNode.id, 'Last focusable overlay node exists for native Shift+Tab');
    assert.equal(lastOverlayNode.offscreen, true, `Last overlay node starts offscreen: ${JSON.stringify(lastOverlayNode.rect)}`);
    const cameraBeforeShiftTab = await getCamera(page);
    await page.keyboard.press('Shift+Tab');
    await page.waitForFunction(() => document.activeElement?.hasAttribute('data-overview-id'), null, { timeout: 10_000, polling: 'raf' });
    const activeAfterShiftTab = await page.evaluate(() => document.activeElement?.dataset?.overviewId);
    assert.equal(activeAfterShiftTab, lastOverlayNode.id, 'Native Shift+Tab moves from zoom-out control to last overlay node');
    await waitNodeInViewport(page, activeAfterShiftTab);
    const scrollEvidence = await page.evaluate(() => {
      const parent = document.getElementById('graph');
      const overlay = parent.querySelector('[aria-label="Project activity graphs"]');
      return {
        parent: { scrollLeft: parent.scrollLeft, scrollTop: parent.scrollTop, overflow: getComputedStyle(parent).overflow },
        overlay: { scrollLeft: overlay.scrollLeft, scrollTop: overlay.scrollTop, overflow: getComputedStyle(overlay).overflow },
      };
    });
    assert.equal(scrollEvidence.parent.scrollLeft, 0, 'Native focus reveal keeps parent scrollLeft 0');
    assert.equal(scrollEvidence.parent.scrollTop, 0, 'Native focus reveal keeps parent scrollTop 0');
    assert.equal(scrollEvidence.overlay.scrollLeft, 0, 'Native focus reveal keeps overlay scrollLeft 0');
    assert.equal(scrollEvidence.overlay.scrollTop, 0, 'Native focus reveal keeps overlay scrollTop 0');
    const cameraAfterShiftTab = await getCamera(page);
    assert.ok(Math.hypot(cameraAfterShiftTab.x - cameraBeforeShiftTab.x, cameraAfterShiftTab.y - cameraBeforeShiftTab.y) > 0.5,
      'Native Shift+Tab offscreen reveal moves the camera');
    out.checks.nativeShiftTabReveal = {
      lastOverlayNode, activeAfterShiftTab, cameraBefore: cameraBeforeShiftTab, cameraAfter: cameraAfterShiftTab,
      scroll: scrollEvidence,
    };
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    assertCameraClose(await getCamera(page), cameraReset, 'Reset after native Shift+Tab reveal');

    // Camera memory across project -> workspace -> project -> all, plus selection/Escape.
    const allStart = await getCamera(page);
    const allPanStart = await blankPoint(page);
    await dragPointer(page, { start: allPanStart, dx: 28, dy: 18 });
    const cameraAllUser = await getCamera(page);
    assert.ok(Math.hypot(cameraAllUser.x - allStart.x, cameraAllUser.y - allStart.y) > 4, 'All-projects camera can be panned before focus');
    const projectRoot = await visibleNode(page, { kinds: ['project', 'logical-project'], margin: 20 });
    assert.ok(projectRoot, 'A project root is visible to click after all-projects pan');
    await clickNode(page, projectRoot.id);
    const projectScope = { kind: projectRoot.kind === 'logical-project' ? 'logical-project' : 'project', id: projectRoot.id };
    await waitFocus(page, projectScope);
    const cameraProjectDefault = await getCamera(page);
    assert.ok(Math.hypot(cameraProjectDefault.x - cameraAllUser.x, cameraProjectDefault.y - cameraAllUser.y) > 0.5
      || Math.abs(cameraProjectDefault.zoom - cameraAllUser.zoom) > 0.001, 'Project focus selects a project camera');
    await page.screenshot({ path: path.join(output, 'project.png') });
    const projectPanStart = await blankPoint(page);
    await dragPointer(page, { start: projectPanStart, dx: 14, dy: 10 });
    const cameraProjectUser = await getCamera(page);
    assert.ok(Math.hypot(cameraProjectUser.x - cameraProjectDefault.x, cameraProjectUser.y - cameraProjectDefault.y) > 1,
      'Project focus camera can be adjusted by pointer pan');
    const workspaceNode = await visibleNode(page, { kinds: ['workspace'], projectId: projectRoot.id, margin: 8 })
      ?? await visibleNode(page, { kinds: ['workspace'], margin: 8 });
    assert.ok(workspaceNode, 'A workspace node is visible in project focus');
    await clickNode(page, workspaceNode.id);
    const workspaceScope = { kind: 'workspace', id: workspaceNode.id };
    await waitFocus(page, workspaceScope);
    const cameraWorkspaceDefault = await getCamera(page);
    assert.ok(Math.hypot(cameraWorkspaceDefault.x - cameraProjectUser.x, cameraWorkspaceDefault.y - cameraProjectUser.y) > 0.5
      || Math.abs(cameraWorkspaceDefault.zoom - cameraProjectUser.zoom) > 0.001, 'Workspace focus selects a workspace camera');
    await page.screenshot({ path: path.join(output, 'workspace.png') });
    const workspacePanStart = await blankPoint(page);
    await dragPointer(page, { start: workspacePanStart, dx: 12, dy: 9 });
    const cameraWorkspaceUser = await getCamera(page);
    assert.ok(Math.hypot(cameraWorkspaceUser.x - cameraWorkspaceDefault.x, cameraWorkspaceUser.y - cameraWorkspaceDefault.y) > 1,
      'Workspace focus camera can be adjusted by pointer pan');
    const agentNode = await visibleNode(page, { kinds: ['agent', 'provider-subagent'], workspaceId: workspaceNode.id, margin: 45 })
      ?? await visibleNode(page, { kinds: ['agent', 'provider-subagent'], margin: 45 });
    assert.ok(agentNode, 'A visible agent is available inside workspace focus');
    await clickNode(page, agentNode.id);
    await page.waitForFunction(id => window.overviewGraphReadability.state().selectedId === id, agentNode.id, { timeout: 10_000 });
    await settle(page, 3);
    const cameraSelection = await getCamera(page);
    const selectionState = await getState(page);
    assert.equal(selectionState.focusedScope?.kind, 'workspace');
    assert.equal(selectionState.focusedScope?.id, workspaceNode.id);
    assert.equal(selectionState.backCalls, 0, 'Selecting an agent does not invoke Back');
    await page.screenshot({ path: path.join(output, 'selection.png') });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.overviewGraphReadability.state().selectedId === null, null, { timeout: 10_000 });
    await settle(page, 3);
    const afterSelectionEscape = await getState(page);
    const activeAfterSelectionEscape = await page.evaluate(() => document.activeElement?.getAttribute('data-overview-id'));
    assert.equal(afterSelectionEscape.focusedScope?.kind, 'workspace', 'First Escape closes selection before graph focus');
    assert.equal(afterSelectionEscape.focusedScope?.id, workspaceNode.id);
    assert.equal(afterSelectionEscape.backCalls, 0, 'Selection Escape does not invoke Back');
    assert.equal(activeAfterSelectionEscape, agentNode.id, 'Selection Escape returns focus to originating graph node');
    assertCameraClose(await getCamera(page), cameraSelection, 'Selection close preserves graph camera', 0.5, 0.001);
    await page.keyboard.press('Escape');
    await waitFocus(page, projectScope);
    const backAfterWorkspace = await getState(page);
    assert.equal(backAfterWorkspace.backCalls, 1, 'Escape from workspace invokes actual Back focus change');
    assertCameraClose(await getCamera(page), cameraProjectUser, 'Back from workspace restores exact project camera', 0.2, 0.001);
    await page.keyboard.press('Escape');
    await waitFocus(page, null);
    const backAfterProject = await getState(page);
    assert.equal(backAfterProject.backCalls, 2, 'Escape from project invokes actual Back to all projects');
    assertCameraClose(await getCamera(page), cameraAllUser, 'Back from project restores exact all-projects camera', 0.2, 0.001);
    out.checks.focusCameraAndSelection = {
      cameraAllDefault: allStart, cameraAllUser, projectScope, cameraProjectDefault, cameraProjectUser,
      workspaceScope, cameraWorkspaceDefault, cameraWorkspaceUser,
      selectedAgent: agentNode.id, cameraSelection,
      selectionEscapeFocusReturnedTo: activeAfterSelectionEscape,
      backHistory: backAfterProject.backHistory,
    };

    // Tooltip names at 14px on hover and keyboard focus, in the open workspace view.
    const tooltipWorkspace = await visibleNode(page, { kinds: ['workspace'], margin: 20 });
    assert.ok(tooltipWorkspace, 'A workspace is visible for open-space tooltip checks');
    await clickNode(page, tooltipWorkspace.id);
    await waitFocus(page, { kind: 'workspace', id: tooltipWorkspace.id });
    const hoverTarget = await visibleNode(page, { kinds: ['agent', 'provider-subagent'], margin: 50 });
    assert.ok(hoverTarget, 'A visible agent is available for hover tooltip');
    const hoverInfo = await getNodeInfo(page, hoverTarget.id);
    await page.mouse.move(hoverTarget.center.x, hoverTarget.center.y);
    try {
      await page.waitForFunction(() => {
        const tooltip = document.querySelector('[role="tooltip"]');
        if (!tooltip) return false;
        const style = getComputedStyle(tooltip);
        return style.display !== 'none' && style.visibility !== 'hidden';
      }, null, { timeout: 10_000, polling: 'raf' });
    } catch (error) {
      const debugTooltip = await page.evaluate(() => {
        const tooltip = document.querySelector('[role="tooltip"]');
        const style = tooltip ? getComputedStyle(tooltip) : null;
        const hovered = [...document.querySelectorAll('[data-overview-id]')].find(element => element.matches(':hover'));
        return {
          tooltip: tooltip ? { text: tooltip.textContent, display: style.display, visibility: style.visibility, rect: (() => { const r = tooltip.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })() } : null,
          hovered: hovered ? { id: hovered.dataset.overviewId, kind: hovered.dataset.overviewKind } : null,
          elementAtPoint: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.tagName,
        };
      }).catch(() => null);
      throw new Error(`Hover tooltip timeout for ${hoverTarget.id} at ${hoverTarget.center.x},${hoverTarget.center.y}: ${JSON.stringify(debugTooltip)} cause=${error.message}`);
    }
    const hoverTooltip = await snapshot(page);
    assert.equal(hoverTooltip.tooltip.fontSize, 14, 'Hover tooltip name typography is 14px');
    assert.ok(hoverTooltip.tooltip.text.includes(hoverInfo.label), 'Hover tooltip includes the agent name');
    const hoverPoint = await blankPoint(page);
    await page.mouse.move(hoverPoint.x, hoverPoint.y);
    await page.waitForFunction(() => {
      const tooltip = document.querySelector('[role="tooltip"]');
      return !tooltip || getComputedStyle(tooltip).display === 'none';
    }, null, { timeout: 10_000, polling: 'raf' });
    const keyboardTarget = await visibleNode(page, { kinds: ['agent', 'provider-subagent'], margin: 50 });
    assert.ok(keyboardTarget);
    await page.evaluate(id => {
      const element = [...document.querySelectorAll('[data-overview-id]')].find(item => item.dataset.overviewId === id);
      element.focus({ preventScroll: true });
    }, keyboardTarget.id);
    await page.waitForFunction(() => {
      const tooltip = document.querySelector('[role="tooltip"]');
      if (!tooltip) return false;
      const style = getComputedStyle(tooltip);
      return style.display !== 'none' && style.visibility !== 'hidden';
    }, null, { timeout: 10_000, polling: 'raf' });
    const keyboardTooltipBefore = await snapshot(page);
    const keyboardInfo = await getNodeInfo(page, keyboardTarget.id);
    assert.equal(keyboardTooltipBefore.tooltip.fontSize, 14, 'Keyboard focus tooltip name typography is 14px');
    assert.ok(keyboardTooltipBefore.tooltip.text.includes(keyboardInfo.label), 'Keyboard focus tooltip includes agent name');
    await page.keyboard.press('ArrowRight');
    await settle(page, 3);
    const activeAfterArrow = await page.evaluate(() => {
      const active = document.activeElement;
      return active ? { id: active.dataset?.overviewId ?? null, kind: active.dataset?.overviewKind ?? null, ariaLabel: active.getAttribute?.('aria-label') ?? '' } : null;
    });
    assert.ok(activeAfterArrow?.id && activeAfterArrow.id !== keyboardTarget.id, 'ArrowRight moves keyboard focus to a sibling');
    const keyboardTooltipAfter = await snapshot(page);
    const keyboardAfterInfo = activeAfterArrow.id ? await getNodeInfo(page, activeAfterArrow.id) : null;
    assert.equal(keyboardTooltipAfter.tooltip.fontSize, 14, 'Keyboard-focused sibling tooltip stays 14px');
    if (keyboardAfterInfo) {
      assert.ok(keyboardTooltipAfter.tooltip.text.includes(keyboardAfterInfo.label), 'Keyboard-focused sibling tooltip includes its name');
    } else {
      assert.ok(keyboardTooltipAfter.tooltip.text.length > 0, 'Keyboard-focused sibling tooltip remains readable');
    }
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.mouse.move(hoverPoint.x, hoverPoint.y);
    out.checks.tooltips = {
      workspace: tooltipWorkspace.id,
      hover: { node: hoverTarget.id, fontSize: hoverTooltip.tooltip.fontSize, text: hoverTooltip.tooltip.text },
      keyboard: { node: keyboardTarget.id, fontSize: keyboardTooltipBefore.tooltip.fontSize, text: keyboardTooltipBefore.tooltip.text },
      keyboardSibling: { node: activeAfterArrow.id, kind: activeAfterArrow.kind, fontSize: keyboardTooltipAfter.tooltip.fontSize, text: keyboardTooltipAfter.tooltip.text },
    };

    // Return to all projects before light/dark alignment and quiet/active captures.
    await page.evaluate(() => window.overviewGraphReadability.focus(null));
    await waitFocus(page, null);
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    // Light/dark context scene, overlay and route alignment.
    const alignmentResults = {};
    for (const theme of ['light', 'dark']) {
      await page.evaluate(name => window.overviewGraphReadability.theme(name), theme);
      await settle(page, 4);
      const themeSnapshot = await snapshot(page, `${theme}-alignment`);
      assert.equal(themeSnapshot.theme.name, theme);
      assertAlignment(themeSnapshot.alignment, `${theme} theme`);
      alignmentResults[theme] = {
        theme: themeSnapshot.theme,
        alignment: themeSnapshot.alignment,
        resources: { canvases: themeSnapshot.resources.canvases, sceneGroups: themeSnapshot.resources.sceneGroups, calls: themeSnapshot.resources.rendererInfo?.calls },
      };
      await page.screenshot({ path: path.join(output, `${theme}-alignment.png`) });
    }
    await page.evaluate(() => window.overviewGraphReadability.theme('light'));
    await settle(page, 3);
    out.checks.lightDarkAlignment = alignmentResults;

    // Quiet/active screenshots and fixed-membership geometry stability.
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const quiet = await snapshot(page, 'quiet');
    await page.screenshot({ path: path.join(output, 'quiet.png') });
    const activityStarted = await page.evaluate(() => window.overviewGraphReadability.startActivity());
    await page.waitForTimeout(700);
    await settle(page, 4);
    const active = await snapshot(page, 'active');
    const activityDelta = compareActivityGeometry(quiet, active);
    assert.ok(activityStarted.eventCount > 0);
    for (const [key, value] of Object.entries(activityDelta)) {
      if (key.startsWith('max')) assert.ok(value <= 0.5, `Activity geometry must stay within 0.5 CSS px (${key}=${value})`);
    }
    await page.screenshot({ path: path.join(output, 'active.png') });
    out.checks.activityStability = { activityStarted: { nodeIds: activityStarted.nodeIds, eventCount: activityStarted.eventCount }, delta: activityDelta };
  } finally {
    await page.close();
  }
}

async function runCollapseArtwork(browser, bundle, errors, results) {
  const { page } = await setupPage(browser, errors, { bundle, fixture: 'representative' });
  const out = results.collapseArtwork = {
    baselineReference: readBaselineMetricsReference(),
  };
  try {
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const initial = await snapshot(page, 'collapse-initial');
    const group = initial.layoutFootprints.byKind['completed-group'];
    const artwork = initial.typography.byKind['completed-group'].iconCssPx;
    assert.equal(group.boundsHeight.min, 48, 'Candidate completed-group reserved bounds height 48');
    assert.equal(group.bodyHeight.min, 34, 'Candidate completed-group artwork body height 34');
    assert.equal(artwork.min, 34, 'Candidate completed-group glyph artwork 34 CSS px');
    assert.equal(initial.typography.thresholds.targetLocalBelow44, 0, 'All main graph hit targets reserve >=44px');
    const baseline = out.baselineReference;
    if (baseline) {
      assert.equal(baseline.reservedBoundsHeight, 42, 'Archived baseline completed-group bounds height 42');
      assert.equal(baseline.artworkHeight, 34, 'Archived baseline completed-group artwork height 34');
    }
    const visibleGroup = await visibleNode(page, { kinds: ['completed-group'], margin: 2 });
    assert.ok(visibleGroup, 'A collapsed inactive group is visible for real expansion');
    await clickNode(page, visibleGroup.id);
    await page.waitForFunction(() => {
      const controls = [...document.querySelectorAll('[data-overview-collapse]')];
      return controls.some(control => {
        const rect = control.getBoundingClientRect();
        const style = getComputedStyle(control);
        return style.display !== 'none' && rect.height > 0;
      });
    }, null, { timeout: 15_000, polling: 'raf' });
    const collapse = await snapshot(page, 'collapse-expanded');
    const visibleControl = collapse.collapseControls.find(control => control.visible && control.rect.height > 0)
      ?? collapse.collapseControls[0];
    assert.ok(visibleControl, 'Expanded group exposes a collapse control');
    assert.ok(visibleControl.rect.height >= 44, `Collapse control rendered height >=44: ${visibleControl.rect.height}`);
    assert.ok(visibleControl.localHeight >= 44, `Collapse control reserved height >=44: ${visibleControl.localHeight}`);
    assert.ok(visibleControl.localWidth >= 44 && visibleControl.rect.width >= 44, 'Collapse control width >=44');
    assert.equal(visibleControl.fontSize, 12, `Collapse control font is 12px: ${visibleControl.fontSize}`);
    await page.screenshot({ path: path.join(output, 'collapse.png') });
    out.hitTargets = {
      localMinByKind: Object.fromEntries(Object.entries(initial.typography.byKind).map(([kind, value]) => [kind, value.targetLocalPx.min])),
      targetLocalBelow44: initial.typography.thresholds.targetLocalBelow44,
    };
    out.completedGroup = {
      candidateArtworkHeight: group.bodyHeight.min,
      candidateArtworkGlyphCssPx: artwork.min,
      candidateReservedBoundsHeight: group.boundsHeight.min,
      baselineReference: baseline,
      collapseControl: visibleControl,
    };
  } finally {
    await page.close();
  }
}

async function runReducedStartup(browser, bundle, errors, results) {
  const { page } = await setupPage(browser, errors, { bundle, fixture: 'representative', reducedMotion: 'reduce' });
  const out = results.reducedStartup = {};
  try {
    const initial = await snapshot(page, 'reduced-startup');
    assert.equal(initial.motion.reducedMotion, true, 'Reduced-motion startup media matches');
    await page.evaluate(() => window.overviewGraphReadability.setMotion(true));
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const projectRoot = await visibleNode(page, { kinds: ['project', 'logical-project'], margin: 20 });
    assert.ok(projectRoot, 'Project root visible for reduced-motion focus');
    await clickNode(page, projectRoot.id);
    const scope = { kind: projectRoot.kind === 'logical-project' ? 'logical-project' : 'project', id: projectRoot.id };
    await waitFocus(page, scope);
    const focused = await snapshot(page, 'reduced-startup-focused');
    const cameraFocused = await getCamera(page);
    const positions = focused.nodes.map(node => ({ id: node.id, center: node.center, rect: node.rect }));
    await page.waitForTimeout(450);
    await settle(page, 2);
    const later = await snapshot(page, 'reduced-startup-later');
    const cameraLater = await getCamera(page);
    assertCameraClose(cameraLater, cameraFocused, 'Reduced motion startup focus camera is immediate and stable', 0.01, 0.0001);
    const laterCenters = new Map(later.nodes.map(node => [node.id, node.center]));
    let maxMovement = 0;
    for (const position of positions) {
      const next = laterCenters.get(position.id);
      if (next) maxMovement = Math.max(maxMovement, Math.hypot(next.x - position.center.x, next.y - position.center.y));
    }
    assert.ok(maxMovement <= 0.5, `Reduced-motion startup focus has no animated node movement: ${maxMovement}`);
    await page.keyboard.press('Escape');
    await waitFocus(page, null);
    await page.screenshot({ path: path.join(output, 'reduced-startup.png') });
    out.scope = scope;
    out.cameraFocused = cameraFocused;
    out.maxNodeMovementAfter450ms = round(maxMovement);
    out.focusHistory = later.focusHistory;
    out.backHistory = later.backHistory;
  } finally {
    await page.close();
  }
}

async function runReducedRuntime(browser, bundle, errors, results) {
  const { page } = await setupPage(browser, errors, { bundle, fixture: 'representative', reducedMotion: 'no-preference' });
  const out = results.reducedRuntime = {};
  try {
    await page.evaluate(() => window.overviewGraphReadability.setMotion(true));
    await page.locator('#overview-graph-reset').click();
    await settle(page, 3);
    const beforeToggle = await snapshot(page, 'motion-before-toggle');
    assert.equal(beforeToggle.motion.reducedMotion, false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    await settle(page, 3);
    const reducedProbe = await snapshot(page, 'runtime-reduced-probe');
    assert.equal(reducedProbe.motion.reducedMotion, true, 'Runtime reduced-motion media toggle reaches renderer');
    const projectRoot = await visibleNode(page, { kinds: ['project', 'logical-project'], margin: 20 });
    assert.ok(projectRoot);
    await clickNode(page, projectRoot.id);
    const scope = { kind: projectRoot.kind === 'logical-project' ? 'logical-project' : 'project', id: projectRoot.id };
    await waitFocus(page, scope);
    const focused = await snapshot(page, 'runtime-reduced-focused');
    const cameraFocused = await getCamera(page);
    const centers = new Map(focused.nodes.map(node => [node.id, node.center]));
    await page.waitForTimeout(450);
    await settle(page, 2);
    const later = await snapshot(page, 'runtime-reduced-later');
    assertCameraClose(await getCamera(page), cameraFocused, 'Runtime reduced-motion focus camera is stable', 0.01, 0.0001);
    let maxMovement = 0;
    for (const node of later.nodes) {
      const prior = centers.get(node.id);
      if (prior) maxMovement = Math.max(maxMovement, Math.hypot(node.center.x - prior.x, node.center.y - prior.y));
    }
    assert.ok(maxMovement <= 0.5, `Runtime reduced-motion focus has no animated node movement: ${maxMovement}`);
    await page.screenshot({ path: path.join(output, 'reduced-runtime.png') });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    await settle(page, 3);
    const motionProbe = await snapshot(page, 'runtime-motion-restored');
    assert.equal(motionProbe.motion.reducedMotion, false, 'Runtime motion preference restores');
    await page.keyboard.press('Escape');
    await waitFocus(page, null);
    out.scope = scope;
    out.cameraFocused = cameraFocused;
    out.maxNodeMovementAfter450ms = round(maxMovement);
    out.toggledBackToNoPreference = true;
    out.focusHistory = later.focusHistory;
  } finally {
    await page.close();
  }
}

async function runDensityRepresentation(browser, bundle, errors, results) {
  const { page, mountInfo } = await setupPage(browser, errors, { bundle, fixture: 'density' });
  const out = results.densityRepresentation = { mountInfo };
  try {
    const density = await snapshot(page, 'density-354');
    assert.equal(mountInfo.nodes, 354, 'Density fixture has 354 displayed agents');
    assert.equal(mountInfo.projects, 51, 'Density fixture has 51 host-local project copies');
    assert.equal(mountInfo.workspaces, 52, 'Density fixture has 52 workspaces');
    assert.equal(mountInfo.hosts, 3, 'Density fixture has three hosts');
    assert.deepEqual(density.represented.modelNodeKinds, { agent: 104, 'provider-subagent': 250 });
    assert.equal(density.represented.modelNodeCount, 354);
    assert.equal(density.represented.representedModelNodes, 354, 'All 354 density nodes are represented');
    assert.deepEqual(density.represented.missingModelNodeIds, [], 'No density node is missing from direct/group representation');
    assert.deepEqual(density.represented.unexpectedRepresentedIds, [], 'No unexpected density represented node');
    assert.deepEqual(density.represented.duplicateRepresentedIds, [], 'No duplicate density represented node');
    assert.deepEqual(density.represented.directAndGroupIntersection, [], 'No density node is both direct and grouped');
    assert.deepEqual(density.represented.missingModelWorkspaceIds, [], 'All density workspaces are present');
    assert.deepEqual(density.represented.unexpectedWorkspaceIds, []);
    assert.equal(density.represented.domLogicalProjectIds.length, 15, 'Density logical groups root count');
    assert.equal(density.represented.layoutProjectRootIds.length, 34, 'Density layout roots include 31 displayed roots and 3 Unassigned areas');
    assert.equal(density.alignment.overlayDomNodes.missing, 0);
    assert.equal(density.alignment.overlayRoutes.missing, 0);
    assert.equal(density.alignment.overlayRoutes.shapeMismatch, 0);
    assertAlignment(density.alignment, 'density-354', 1, 34);
    await page.screenshot({ path: path.join(output, 'density-354.png') });
    out.represented = density.represented;
    out.alignment = density.alignment;
  } finally {
    await page.close();
  }
}

async function runDenseWorkspace(browser, bundle, errors, results) {
  const { page, mountInfo } = await setupPage(browser, errors, { bundle, fixture: 'dense' });
  const out = results.denseWorkspace = { mountInfo };
  try {
    assert.ok(mountInfo.denseWorkspace?.addedCount >= 72, 'Dense workspace fixture adds at least 72 active agents');
    await page.evaluate(id => window.overviewGraphReadability.focus({ kind: 'workspace', id }), mountInfo.denseWorkspace.workspaceId);
    await waitFocus(page, { kind: 'workspace', id: mountInfo.denseWorkspace.workspaceId });
    const dense = await snapshot(page, 'dense-workspace');
    const evidence = dense.denseWorkspaceEvidence;
    assert.ok(evidence, 'Dense workspace evidence exists');
    assert.equal(evidence.addedCount, 72);
    assert.equal(evidence.addedInLayout, 72, 'All 72 added active agents remain represented in the main graph layout');
    assert.equal(evidence.addedDirectInDom, 72, 'All 72 added active agents appear as direct DOM nodes, not diverted or collapsed');
    assert.equal(evidence.addedHiddenInGroupCount, 0, 'No added active agent is hidden inside an inactive group');
    assert.ok(evidence.directActiveNodesInWorkspace >= 72, `Dense workspace shows >=72 direct active agents: ${evidence.directActiveNodesInWorkspace}`);
    assert.equal(evidence.canvasPresent, true, 'Dense workspace stays on the ordinary main graph canvas');
    assert.equal(await page.locator('[data-testid="overview-operational"]').count(), 0, 'No task-list diversion for >72 active agents');
    assert.equal(await page.locator('[data-testid="overview-native-graph"]').count(), 0, 'No alternate graph diversion');
    assert.equal(dense.represented.missingModelNodeIds.length, 0, 'Dense fixture preserves all model node representation');
    assert.equal(dense.represented.unexpectedRepresentedIds.length, 0);
    assertAlignment(dense.alignment, 'dense workspace 72+');
    await page.screenshot({ path: path.join(output, 'dense-workspace.png') });
    out.evidence = evidence;
    out.alignment = dense.alignment;
    out.directActiveNodes = evidence.directActiveNodesInWorkspace;
  } finally {
    await page.close();
  }
}

(async () => {
  const startedAt = new Date();
  const start = Date.now();
  const results = {
    ok: false,
    suite: 'main-graph G07/G09/G10/G11 actual browser interactions',
    generatedAt: startedAt.toISOString(),
    sourceRoot,
    entry,
    entrySha256: sha256File(entry),
    runnerSha256: sha256File(__filename),
    testFixtures: {
      operations: { path: path.join(sourceRoot, 'acceptance/operations-fixture.ts'), sha256: sha256File(path.join(sourceRoot, 'acceptance/operations-fixture.ts')) },
      density: { path: '/plugin/acceptance/graph-density-fixture.ts', sha256: fs.existsSync('/plugin/acceptance/graph-density-fixture.ts') ? sha256File('/plugin/acceptance/graph-density-fixture.ts') : null },
    },
    productSourceSha256: Object.fromEntries([
      'client/scene/renderer.ts', 'client/scene/overlay.ts', 'client/layout.ts', 'client/scene/viewport.ts',
      'client/scene/metrics.ts', 'client/appearance.ts', 'client/presentation.ts', 'shared/renderer.ts',
    ].filter(relative => fs.existsSync(path.join(sourceRoot, relative)))
      .map(relative => [relative, sha256File(path.join(sourceRoot, relative))])),
    viewport,
    browserArgs,
    limitations: [
      'Direct main createOverviewRenderer mount in isolated headless Chromium with SwiftShader; no host shell/header or native physical device.',
      'Renderer has no input.scene and no cards/task-list elements in this harness; screen-level header/default and actual 200% browser zoom are separate assignments.',
      'Timings are interaction-settle diagnostics only, not hardware or performance comparison evidence.',
      'Baseline remains the frozen archived source; baseline completed-group bounds/artwork reference is read from /baseline/client/scene/metrics.ts when mounted.',
    ],
  };
  let browser;
  try {
    const bundle = await buildBundle();
    results.bundle = { file: bundle, bytes: fs.statSync(bundle).size, sha256: sha256File(bundle) };
    const { chromium } = require('/fork/node_modules/playwright');
    browser = await chromium.launch({ headless: true, args: browserArgs });
    results.browser = { version: browser.version(), playwright: JSON.parse(fs.readFileSync('/fork/node_modules/playwright/package.json', 'utf8')).version };
    const errors = [];
    await runMainInteractions(browser, bundle, errors, results);
    await runCollapseArtwork(browser, bundle, errors, results);
    await runReducedStartup(browser, bundle, errors, results);
    await runReducedRuntime(browser, bundle, errors, results);
    await runDenseWorkspace(browser, bundle, errors, results);
    await runDensityRepresentation(browser, bundle, errors, results);
    assert.deepEqual(errors, [], `Browser errors: ${errors.join('; ')}`);
    results.ok = true;
    results.totalMs = Date.now() - start;
    results.screenshots = fs.readdirSync(output).filter(name => name.endsWith('.png')).sort();
  } catch (error) {
    results.ok = false;
    results.error = error instanceof Error ? error.stack || error.message : String(error);
    results.totalMs = Date.now() - start;
  } finally {
    await browser?.close().catch(() => {});
    const file = path.join(output, 'graph-interactions.json');
    await fsp.mkdir(output, { recursive: true });
    await fsp.writeFile(file, JSON.stringify(results, null, 2));
    if (!results.ok) {
      console.error(results.error);
      console.error(`Graph interactions failed; evidence: ${file}`);
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify({ ok: true, evidence: file, screenshots: results.screenshots, totalMs: results.totalMs }));
    }
  }
})();
