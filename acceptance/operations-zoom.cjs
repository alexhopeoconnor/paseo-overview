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

async function taskExposure(page) {
  const list = byId(page, 'overview-task-list');
  await list.waitFor();
  const first = page.locator('[data-testid="overview-task-list"] [id^="overview-agent-"]').first();
  await first.waitFor();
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
  assert.ok(exposure.listHeight >= 100, `task list must be at least 100 CSS px high at zoom2: ${exposure.listHeight}`);
  assert.ok(exposure.title, 'first task row exposes its title');
  assert.ok(exposure.hostLine, 'first task row exposes its host');
  assert.equal(exposure.titleAndHostVisible, true, `first row title/host are clipped: ${JSON.stringify(exposure)}`);
  return exposure;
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
    const text = root ? [...root.querySelectorAll('*')].filter(element => element.textContent?.trim() && element.getBoundingClientRect().width > 0) : [];
    const controls = root ? [...root.querySelectorAll('[role="button"]')].filter(element => element.getBoundingClientRect().height > 0) : [];
    return {
      innerWidth, innerHeight, devicePixelRatio,
      activeId: document.activeElement?.id || '',
      root: box(root),
      rootClientWidth: root?.clientWidth ?? 0,
      rootScrollWidth: root?.scrollWidth ?? 0,
      taskList: box(list),
      cards: box(cards),
      taskBeforeCards: !!(list && cards && list.getBoundingClientRect().top < cards.getBoundingClientRect().top),
      minFontPx: text.length ? Math.min(...text.map(element => parseFloat(getComputedStyle(element).fontSize))) : null,
      minTargetPx: controls.length ? Math.min(...controls.map(element => element.getBoundingClientRect().height)) : null,
    };
  });
}

(async () => {
  const results = {
    method: 'Loopback HTTP origin + task-only MV3 chrome.tabs.setZoom/getZoom; no CSS zoom or CDP pageScaleFactor',
    expected: { zoom: 2, innerWidth: 540, devicePixelRatio: 2 },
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
    await byId(page, 'overview-operational').waitFor({ timeout: 30000 });
    const workers = context.serviceWorkers();
    const worker = workers[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
    results.initialTab = await tabZoom(worker);
    results.zoomTab = await tabZoom(worker, 2);
    assert.equal(results.zoomTab.zoom, 2, 'Chrome reports actual tab zoom=2');
    await settle(page);
    results.fleet = await layout(page);
    assert.equal(results.fleet.devicePixelRatio, 2, 'browser zoom changes DPR to 2');
    assert.ok(Math.abs(results.fleet.innerWidth - 540) <= 2, `expected CSS viewport near 540, got ${results.fleet.innerWidth}`);
    assert.ok(results.fleet.innerHeight <= 446, `expected CSS viewport height to shrink, got ${results.fleet.innerHeight}`);
    assert.ok(results.fleet.rootScrollWidth <= results.fleet.rootClientWidth + 1, 'zoomed operational root has no horizontal overflow');
    results.fleetExposure = await taskExposure(page);
    await page.screenshot({ path: path.join(output, 'zoom-200-fleet.png') });
    results.screenshots.push('zoom-200-fleet.png');

    await byId(page, 'overview-pane:context').click();
    await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });
    const contextBox = await byId(page, 'overview-project-cards').boundingBox();
    assert.ok(contextBox && contextBox.height >= 100, `context pane must be usable at zoom2: ${JSON.stringify(contextBox)}`);
    results.context = { reachable: true, box: contextBox };
    await page.screenshot({ path: path.join(output, 'zoom-200-context.png') });
    results.screenshots.push('zoom-200-context.png');
    await byId(page, 'overview-pane:tasks').click();
    await byId(page, 'overview-task-list').waitFor({ state: 'visible' });
    results.tasksReturnExposure = await taskExposure(page);

    const cardsBefore = await page.locator('[data-testid^="overview-project-card:"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')));
    await byId(page, 'overview-task-filter:errors').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="overview-operational"]')?.textContent?.includes('Task list: Errors'));
    const cardsAfter = await page.locator('[data-testid^="overview-project-card:"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')));
    assert.deepEqual(cardsAfter, cardsBefore, 'task filter retains project context at actual zoom=2');
    results.filter = { retained: true, projectCards: cardsAfter.length };
    await byId(page, 'overview-task-filter:all').click();

    const fixture = await page.evaluate(() => globalThis.__overviewOperations.snapshot());
    const nativeId = fixture.anchors.foldedUnreadNodeId;
    const nativeNode = fixture.model.nodes.find(node => node.id === nativeId);
    await byId(page, 'overview-find').click();
    const input = byId(page, 'overview-finder');
    await input.waitFor();
    assert.equal(await input.evaluate(element => document.activeElement === element), true);
    await input.fill(nativeNode.label);
    await byId(page, `overview-finder-result:${nativeId}`).click();
    await byId(page, 'overview-inspector-content').waitFor();
    assert.match(await byId(page, 'overview-inspector-content').innerText(), /containing managed agent/);
    const closeBox = await byId(page, 'overview-details-close').boundingBox();
    assert.ok(closeBox && closeBox.width >= 44 && closeBox.height >= 44, 'zoomed inspector Close retains 44px CSS target');
    results.inspector = { nativeId, closeBox };
    await page.screenshot({ path: path.join(output, 'zoom-200-inspector.png') });
    results.screenshots.push('zoom-200-inspector.png');
    await byId(page, 'overview-details-close').click();
    const backControl = byId(page, 'overview-back');
    await backControl.focus();
    await backControl.press('Enter');
    await byId(page, 'overview-task-list').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const active = document.activeElement;
      return !!(active && (active.id || active.getAttribute('data-testid')));
    }, null, { timeout: 7000 });
    results.backFocus = await page.evaluate(() => ({
      id: document.activeElement?.id || '', testID: document.activeElement?.getAttribute('data-testid') || '',
    }));
    await settle(page);
    results.back = await layout(page);
    assert.ok(results.back.root?.height > 0, 'Back returns to a visible fleet');
    results.backExposure = await taskExposure(page);
    results.finalTab = await tabZoom(worker);
    assert.equal(results.finalTab.zoom, 2, 'actual tab zoom remains 2 throughout interactions');
    await page.screenshot({ path: path.join(output, 'zoom-200-back.png') });
    results.screenshots.push('zoom-200-back.png');

    results.usability = {
      zeroHeightFleetTaskArea: !(results.fleet.taskList?.height > 0),
      zeroHeightBackTaskArea: !(results.back.taskList?.height > 0),
      clippedFleetTaskArea: !(results.fleet.taskList?.height >= 100),
      clippedBackTaskArea: !(results.back.taskList?.height >= 100),
      fleetHorizontalOverflow: results.fleet.rootScrollWidth > results.fleet.rootClientWidth + 1,
      backHorizontalOverflow: results.back.rootScrollWidth > results.back.rootClientWidth + 1,
    };
    results.layoutPass = !results.usability.clippedFleetTaskArea && !results.usability.clippedBackTaskArea
      && !results.usability.fleetHorizontalOverflow && !results.usability.backHorizontalOverflow;
    results.verified = true;
    if (!results.layoutPass) process.exitCode = 1;
  } catch (error) {
    results.failure = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
    if (page) await page.screenshot({ path: path.join(output, 'zoom-200-failure.png') }).catch(() => {});
  } finally {
    await context?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
    await fs.rm(extension, { recursive: true, force: true });
    await fs.writeFile(path.join(output, 'zoom-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
