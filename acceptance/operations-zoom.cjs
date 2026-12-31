const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('/fork/node_modules/playwright');

const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const extension = path.join(output, 'mv3-zoom-extension');
const profile = path.join(output, 'chromium-profile');
const bundle = path.join(output, 'operations-candidate.js');
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const byId = (page, id) => page.getByTestId(id);
const graphNode = (page, id) => page.locator(`[id="overview-graph-${id}"]`);
const browserArgs = [
  '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
];

async function prepare() {
  await fs.mkdir(output, { recursive: true });
  const built = spawnSync(process.execPath, ['acceptance/operations.cjs'], {
    cwd: '/plugin',
    env: { ...process.env, BUILD_ONLY: '1', KEEP_BUNDLES: '1', OVERVIEW_ACCEPTANCE_OUTPUT: output },
    stdio: 'inherit',
  });
  if (built.status !== 0) throw new Error(`Candidate bundle failed with status ${built.status}`);
  await fs.mkdir(extension, { recursive: true });
  await fs.writeFile(path.join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'Overview acceptance zoom only',
    version: '1.0.0',
    permissions: ['tabs'],
    background: { service_worker: 'background.js' },
  }, null, 2));
  await fs.writeFile(path.join(extension, 'background.js'), 'chrome.runtime.onInstalled.addListener(() => {});\n');
}

async function origin() {
  const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif;background:#f7f8fb}#app{height:100%;display:flex;flex-direction:column}button,input{font-family:inherit}</style><div id="app"></div><script src="/operations.js"></script></html>';
  const server = http.createServer(async (request, response) => {
    try {
      if (request.url === '/operations.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        response.end(await fs.readFile(bundle));
        return;
      }
      if (request.url === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(html);
    } catch (error) {
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end(String(error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function tabZoom(worker, value) {
  return worker.evaluate(async next => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(item => item.url?.startsWith('http://127.0.0.1:'));
    if (!tab?.id) throw new Error(`Fixture tab not found: ${JSON.stringify(tabs.map(item => item.url))}`);
    if (next !== undefined) await chrome.tabs.setZoom(tab.id, next);
    return { tabId: tab.id, zoom: await chrome.tabs.getZoom(tab.id), url: tab.url };
  }, value);
}

async function statusFilter(page, filter) {
  await byId(page, 'overview-status-filter').click();
  await byId(page, `overview-status-filter:${filter}`).click();
  await settle(page);
}

async function layout(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="overview-operational"]');
    const list = document.querySelector('[data-testid="overview-task-list"]');
    const cards = document.querySelector('[data-testid="overview-project-cards"], [data-testid="overview-workspace-cards"]');
    const box = element => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom };
    };
    const text = root ? [...root.querySelectorAll('*')].filter(element => {
      const rect = element.getBoundingClientRect();
      return element.textContent?.trim() && rect.width > 0 && rect.height > 0;
    }) : [];
    const controls = root ? [...root.querySelectorAll('[role="button"]')].filter(element => element.getBoundingClientRect().height > 0) : [];
    return {
      innerWidth, innerHeight, devicePixelRatio,
      activeId: document.activeElement?.id || '',
      root: box(root),
      rootClientWidth: root?.clientWidth ?? 0,
      rootScrollWidth: root?.scrollWidth ?? 0,
      documentScrollWidth: document.documentElement.scrollWidth,
      taskList: box(list),
      cards: box(cards),
      minFontPx: text.length ? Math.min(...text.map(element => parseFloat(getComputedStyle(element).fontSize))) : null,
      minTargetPx: controls.length ? Math.min(...controls.map(element => element.getBoundingClientRect().height)) : null,
    };
  });
}

async function agentExposure(page) {
  const list = byId(page, 'overview-task-list');
  await list.waitFor({ state: 'visible' });
  const first = page.locator('[data-testid="overview-task-list"] [id^="overview-agent-"]').first();
  await first.waitFor({ state: 'visible' });
  const exposure = await list.evaluate((element, row) => {
    const listBox = element.getBoundingClientRect();
    const rowBox = row?.getBoundingClientRect();
    const lines = row?.innerText.split('\n').map(value => value.trim()).filter(Boolean) ?? [];
    return {
      listHeight: listBox.height,
      rowTop: rowBox?.top ?? null,
      rowBottom: rowBox?.bottom ?? null,
      title: lines[0] || '',
      hostLine: lines.find(value => /^Host:\s*\S+/.test(value)) || '',
      titleAndHostVisible: !!rowBox && rowBox.top >= listBox.top - 1 && rowBox.top + 82 <= listBox.bottom + 1,
    };
  }, await first.elementHandle());
  assert.ok(exposure.listHeight >= 100, `agent list must be at least 100 CSS px high at zoom2: ${exposure.listHeight}`);
  assert.ok(exposure.title && exposure.hostLine, 'first agent exposes its title and host');
  assert.equal(exposure.titleAndHostVisible, true, `first agent title/host are clipped: ${JSON.stringify(exposure)}`);
  return exposure;
}

async function rect(page, locator) {
  await locator.waitFor({ state: 'visible', timeout: 30000 });
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0);
  return box;
}

function assertRectClose(actual, expected, label) {
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(actual[key] - expected[key]) <= 2,
      `${label}: ${key} ${actual[key]} != ${expected[key]}`);
  }
}

(async () => {
  const results = {
    method: 'Loopback HTTP origin + task-only MV3 chrome.tabs.setZoom/getZoom; no CSS zoom or CDP pageScaleFactor',
    limitations: [
      'Chromium MV3 only; not Firefox or Safari evidence',
      'Compact host Modal is a portal stub without native focus trapping or host Escape behavior',
      'Camera continuity is measured through stable graph-node CSS geometry on the actual OverviewScreen',
    ],
    expected: { zoom: 2, compactInnerWidth: 540, devicePixelRatio: 2 },
    screenshots: [],
    errors: [],
  };
  let context;
  let server;
  let page;
  try {
    await prepare();
    const served = await origin();
    server = served.server;
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1080, height: 890 },
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
      args: browserArgs,
    });
    results.browser = context.browser()?.version() || chromium.name();
    page = context.pages()[0] || await context.newPage();
    page.on('pageerror', error => results.errors.push(error.message));
    await page.goto(served.url, { waitUntil: 'load' });
    await graphNode(page, 'logical-project/lpg-platform-core').waitFor({ state: 'visible', timeout: 30000 });
    assert.equal(await byId(page, 'overview-operational').count(), 0, 'fresh session opens Graph');

    await graphNode(page, 'zoom-in').click();
    await settle(page);
    const rootCameraBefore = await rect(page, graphNode(page, 'logical-project/lpg-platform-core'));
    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });
    await byId(page, 'overview-view-graph').click();
    await graphNode(page, 'logical-project/lpg-platform-core').waitFor({ state: 'visible' });
    const rootCameraAfter = await rect(page, graphNode(page, 'logical-project/lpg-platform-core'));
    assertRectClose(rootCameraAfter, rootCameraBefore, 'Cards/Graph preserves the all-projects camera');
    results.rootCamera = { before: rootCameraBefore, after: rootCameraAfter };
    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });

    const workers = context.serviceWorkers();
    const worker = workers[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
    results.initialTab = await tabZoom(worker);
    results.zoomTab = await tabZoom(worker, 2);
    assert.equal(results.zoomTab.zoom, 2, 'Chrome reports actual tab zoom=2');
    await settle(page);
    results.grid = await layout(page);
    assert.equal(results.grid.devicePixelRatio, 2, 'browser zoom changes DPR to 2');
    assert.ok(Math.abs(results.grid.innerWidth - 540) <= 2, `expected CSS viewport near 540, got ${results.grid.innerWidth}`);
    assert.ok(results.grid.innerHeight <= 446, `expected CSS viewport height to shrink, got ${results.grid.innerHeight}`);
    assert.ok(results.grid.cards?.height >= 100, 'zoomed project grid remains usable');
    assert.ok(results.grid.rootScrollWidth <= results.grid.rootClientWidth + 1, 'zoomed Cards root has no horizontal overflow');
    assert.ok(results.grid.documentScrollWidth <= results.grid.innerWidth + 1, 'zoomed screen has no document overflow');
    assert.ok(results.grid.minFontPx >= 12 && results.grid.minTargetPx >= 44);
    assert.match(await byId(page, 'overview-operational').innerText(), /30 projects · 3 Unassigned areas/);
    await page.screenshot({ path: path.join(output, 'zoom-200-grid.png') });
    results.screenshots.push('zoom-200-grid.png');

    await statusFilter(page, 'errors');
    assert.match(await byId(page, 'overview-operational').innerText(),
      /1 of 30 projects match · 0 of 3 Unassigned areas match/);
    assert.equal(await page.locator('[data-testid^="overview-project-card:"]').count(), 1);
    results.status = { projects: 1, unassigned: 0, control: 'header-only' };
    await page.screenshot({ path: path.join(output, 'zoom-200-status.png') });
    results.screenshots.push('zoom-200-status.png');
    await statusFilter(page, 'all');

    const projectId = 'logical-project/lpg-platform-core';
    await byId(page, `overview-project-card:${projectId}`).click();
    await byId(page, 'overview-workspace-cards').waitFor({ state: 'visible' });
    const fixture = await page.evaluate(() => globalThis.__overviewOperations.snapshot());
    const workspaceId = fixture.anchors.denseWorkspaceId;
    const workingId = fixture.anchors.workingNodeId;
    const nativeId = fixture.anchors.foldedUnreadNodeId;
    const nativeNode = fixture.model.nodes.find(node => node.id === nativeId);
    await byId(page, `overview-workspace-card:${workspaceId}`).click();
    await byId(page, 'overview-task-list').waitFor({ state: 'visible' });
    results.workspace = await layout(page);
    results.workspaceExposure = await agentExposure(page);
    assert.ok(results.workspace.rootScrollWidth <= results.workspace.rootClientWidth + 1);
    await page.screenshot({ path: path.join(output, 'zoom-200-workspace.png') });
    results.screenshots.push('zoom-200-workspace.png');

    await byId(page, `overview-agent:${nativeId}`).click();
    await byId(page, 'overview-inspector-content').waitFor({ state: 'visible' });
    assert.match(await byId(page, 'overview-inspector-content').innerText(), /containing managed agent/);
    const closeBox = await byId(page, 'overview-details-close').boundingBox();
    assert.ok(closeBox && closeBox.width >= 44 && closeBox.height >= 44, 'zoomed inspector Close retains 44px CSS target');
    results.inspector = { nativeId, closeBox, compactModalStub: true };
    await page.screenshot({ path: path.join(output, 'zoom-200-inspector.png') });
    results.screenshots.push('zoom-200-inspector.png');
    await page.keyboard.press('Escape');
    await byId(page, 'overview-inspector-content').waitFor({ state: 'detached' });
    await page.waitForFunction(id => document.activeElement?.id === id, `overview-agent-${nativeId}`);
    results.escapeFocus = { expected: `overview-agent-${nativeId}`, actual: await page.evaluate(() => document.activeElement?.id) };

    await byId(page, 'overview-back').click();
    await byId(page, 'overview-workspace-cards').waitFor({ state: 'visible' });
    await page.waitForFunction(id => document.activeElement?.id === id, `overview-scope-${workspaceId}`);
    results.compactBack = await layout(page);
    assert.ok(results.compactBack.cards?.height >= 100, 'Back returns to a usable project at zoom2');
    assert.equal(results.compactBack.devicePixelRatio, 2);
    await page.screenshot({ path: path.join(output, 'zoom-200-back.png') });
    results.screenshots.push('zoom-200-back.png');

    // Keep actual tab zoom=2 while using a wide CSS viewport for the side inspector.
    await page.setViewportSize({ width: 2160, height: 1780 });
    await byId(page, `overview-workspace-card:${workspaceId}`).click();
    await byId(page, 'overview-task-list').waitFor({ state: 'visible' });
    await byId(page, `overview-agent:${nativeId}`).click();
    await byId(page, 'overview-inspector').waitFor({ state: 'visible' });
    await byId(page, 'overview-view-graph').click();
    await graphNode(page, workingId).waitFor({ state: 'visible', timeout: 30000 });
    await byId(page, 'overview-selection').waitFor({ state: 'visible' });
    assert.match(await byId(page, 'overview-selection').innerText(), new RegExp(nativeNode.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const workspaceCameraBefore = await rect(page, graphNode(page, workingId));
    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-task-list').waitFor({ state: 'visible' });
    await byId(page, 'overview-inspector-content').waitFor({ state: 'visible' });
    assert.match(await byId(page, 'overview-inspector-content').innerText(), new RegExp(nativeNode.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await byId(page, 'overview-view-graph').click();
    await graphNode(page, workingId).waitFor({ state: 'visible' });
    await byId(page, 'overview-selection').waitFor({ state: 'visible' });
    const workspaceCameraAfter = await rect(page, graphNode(page, workingId));
    assertRectClose(workspaceCameraAfter, workspaceCameraBefore, 'Graph/Cards preserves the focused workspace camera and selection');
    results.workspaceCamera = {
      before: workspaceCameraBefore,
      after: workspaceCameraAfter,
      selectedNativeId: nativeId,
      contextWorkspaceId: workspaceId,
    };

    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-inspector-content').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await byId(page, 'overview-inspector-content').waitFor({ state: 'detached' });
    await page.waitForFunction(id => document.activeElement?.id === id, `overview-agent-${nativeId}`);
    await byId(page, 'overview-back').click();
    await byId(page, 'overview-workspace-cards').waitFor({ state: 'visible' });
    await byId(page, 'overview-back').click();
    await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });
    await page.waitForFunction(id => document.activeElement?.id === id, `overview-scope-${projectId}`);
    results.finalBack = { representation: 'Cards', projectFocus: `overview-scope-${projectId}` };
    results.finalTab = await tabZoom(worker);
    assert.equal(results.finalTab.zoom, 2, 'actual tab zoom remains 2 throughout interactions');
    assert.deepEqual(results.errors, [], 'no browser page errors');
    results.layoutPass = true;
    results.verified = true;
  } catch (error) {
    results.failure = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
    if (page) await page.screenshot({ path: path.join(output, 'zoom-200-failure.png') }).catch(() => {});
  } finally {
    await context?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
    await fs.rm(extension, { recursive: true, force: true });
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'zoom-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
