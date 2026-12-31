const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('/fork/node_modules/playwright');

const output = process.env.OVERVIEW_CARDS_OUTPUT || '/out/cards';
const bundle = process.env.OVERVIEW_CARDS_BUNDLE || '/out/operations-candidate.js';
const byId = (page, id) => page.getByTestId(id);
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const snapshot = page => page.evaluate(() => globalThis.__overviewOperations.snapshot());
const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif;background:#f7f8fb}#app{height:100%;display:flex;flex-direction:column}button,input{font-family:inherit}</style><div id="app"></div></html>';
const browserArgs = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

async function statusFilter(page, filter) {
  await byId(page, 'overview-status-filter').click();
  await byId(page, `overview-status-filter:${filter}`).click();
  await settle(page);
}

async function gridMetrics(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="overview-operational"]');
    const cards = [...document.querySelectorAll('[data-testid^="overview-project-card:"]')];
    const boxes = cards.map(card => {
      const box = card.getBoundingClientRect();
      return { id: card.getAttribute('data-testid'), x: box.x, y: box.y, width: box.width, height: box.height };
    });
    const firstY = boxes[0]?.y;
    const columns = firstY === undefined ? 0 : new Set(boxes.filter(box => Math.abs(box.y - firstY) < 2).map(box => Math.round(box.x))).size;
    const text = root ? [...root.querySelectorAll('*')].filter(element => {
      const box = element.getBoundingClientRect();
      return element.textContent?.trim() && box.width > 0 && box.height > 0;
    }) : [];
    const controls = root ? [...root.querySelectorAll('[role="button"]')].filter(element => element.getBoundingClientRect().height > 0) : [];
    return {
      rootClientWidth: root?.clientWidth ?? 0,
      rootScrollWidth: root?.scrollWidth ?? 0,
      columns,
      cardCount: cards.length,
      minCardWidth: boxes.length ? Math.min(...boxes.map(box => box.width)) : null,
      minFontPx: text.length ? Math.min(...text.map(element => parseFloat(getComputedStyle(element).fontSize))) : null,
      minTargetPx: controls.length ? Math.min(...controls.map(element => element.getBoundingClientRect().height)) : null,
      taskLists: root?.querySelectorAll('[data-testid="overview-task-list"]').length ?? 0,
      localStatusControls: root?.querySelectorAll('[data-testid^="overview-status-filter"], [data-testid^="overview-task-filter"]').length ?? 0,
      labels: root?.textContent ?? '',
    };
  });
}

async function captureAnchor(page) {
  return byId(page, 'overview-task-list').evaluate(element => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll('[id^="overview-agent-"]')]
      .find(node => node.getBoundingClientRect().bottom > top);
    return row ? {
      entityId: row.id.slice('overview-agent-'.length),
      offsetPx: row.getBoundingClientRect().top - top,
      scrollTop: element.scrollTop,
    } : null;
  });
}

(async () => {
  const results = { widths: {}, screenshots: [], errors: [] };
  let context;
  let page;
  try {
    await fs.access(bundle);
    await fs.mkdir(output, { recursive: true });
    context = await chromium.launchPersistentContext(path.join(output, 'profile'), {
      channel: 'chromium', headless: true, viewport: { width: 1075, height: 900 },
      deviceScaleFactor: 1, reducedMotion: 'reduce', args: browserArgs,
    });
    page = context.pages()[0] || await context.newPage();
    page.on('pageerror', error => results.errors.push(error.message));
    await page.setContent(html);
    await page.addScriptTag({ path: bundle });
    await byId(page, 'overview-view-cards').waitFor({ timeout: 30000 });
    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-operational').waitFor({ timeout: 30000 });
    await page.locator('[data-testid^="overview-project-card:"]').first().waitFor();
    await settle(page);
    const initial = await snapshot(page);

    for (const [width, expectedColumns] of [[1075, 4], [640, 2], [390, 1], [320, 1]]) {
      await page.setViewportSize({ width, height: 900 });
      await settle(page);
      const metrics = await gridMetrics(page);
      assert.equal(metrics.columns, expectedColumns, `${width}px grid columns: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.rootScrollWidth <= metrics.rootClientWidth + 1, `${width}px horizontal overflow: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.minFontPx >= 12, `${width}px secondary text below 12px`);
      assert.ok(metrics.minTargetPx >= 44, `${width}px target below 44px`);
      assert.ok(metrics.minCardWidth >= 230, `${width}px card content is too narrow: ${metrics.minCardWidth}`);
      assert.equal(metrics.taskLists, 0, 'project grid has no global agent list');
      assert.equal(metrics.localStatusControls, 0, 'status controls stay in the header');
      assert.ok(!/\b(?:Fleet|Tasks|Task list)\b/.test(metrics.labels), 'obsolete Cards labels are absent');
      const name = `grid-${width}.png`;
      await page.screenshot({ path: path.join(output, name) });
      results.screenshots.push(name);
      results.widths[width] = metrics;
    }

    await page.setViewportSize({ width: 1075, height: 900 });
    await settle(page);
    const allProjectCount = await page.locator('[data-testid^="overview-project-card:"]').count();
    await statusFilter(page, 'errors');
    const errorProjectCount = await page.locator('[data-testid^="overview-project-card:"]').count();
    assert.ok(errorProjectCount > 0 && errorProjectCount < allProjectCount, 'root status filter retains only matching projects');
    assert.match(await byId(page, 'overview-operational').innerText(), /projects match/);
    results.rootFilter = { all: allProjectCount, errors: errorProjectCount };
    await statusFilter(page, 'all');

    const projectId = 'logical-project/lpg-platform-core';
    const projectCard = byId(page, `overview-project-card:${projectId}`);
    await projectCard.click();
    await byId(page, 'overview-workspace-cards').waitFor();
    const allWorkspaceCount = await page.locator('[data-testid^="overview-workspace-card:"]').count();
    assert.ok(allWorkspaceCount >= 10, 'grouped project exposes its host workspaces');
    assert.match(await byId(page, 'overview-operational').innerText(), /Projects/);
    await page.screenshot({ path: path.join(output, 'project-1075.png') });
    results.screenshots.push('project-1075.png');

    await statusFilter(page, 'errors');
    const errorWorkspaceCount = await page.locator('[data-testid^="overview-workspace-card:"]').count();
    assert.ok(errorWorkspaceCount > 0 && errorWorkspaceCount < allWorkspaceCount, 'project status filter retains only matching workspaces');
    assert.match(await byId(page, 'overview-operational').innerText(), /workspaces match/);
    results.projectFilter = { all: allWorkspaceCount, errors: errorWorkspaceCount };
    await statusFilter(page, 'all');

    const fixture = await snapshot(page);
    const workspaceId = fixture.anchors.denseWorkspaceId;
    const workingId = fixture.anchors.workingNodeId;
    const nativeId = fixture.anchors.foldedUnreadNodeId;
    const workspaceCard = byId(page, `overview-workspace-card:${workspaceId}`);
    await workspaceCard.click();
    await byId(page, 'overview-task-list').waitFor();
    await byId(page, `overview-agent:${workingId}`).waitFor();
    const list = byId(page, 'overview-task-list');
    await list.evaluate(element => { element.__cardsAcceptanceMarker = 'retained'; });
    const firstRowText = await byId(page, `overview-agent:${workingId}`).innerText();
    assert.match(firstRowText, /Host:\s*\S+/, 'agent row keeps host-qualified ownership');
    await page.screenshot({ path: path.join(output, 'workspace-1075.png') });
    results.screenshots.push('workspace-1075.png');

    await statusFilter(page, 'working');
    await byId(page, `overview-agent:${workingId}`).click();
    await byId(page, 'overview-inspector-content').waitFor();
    assert.equal(await list.evaluate(element => element.__cardsAcceptanceMarker), 'retained', 'inspector does not remount the active FlatList');
    await page.evaluate(id => globalThis.__overviewOperations.updateNode(id, {
      state: 'finished', attention: false, attentionReason: null,
    }), workingId);
    await page.getByText('Selected agent is excluded by this filter', { exact: true }).waitFor();
    await byId(page, 'overview-clear-status-filter').click();
    await byId(page, `overview-agent:${workingId}`).waitFor();
    assert.equal(await list.evaluate(element => element.__cardsAcceptanceMarker), 'retained', 'clearing status preserves the list instance');
    results.selectedExclusion = { retained: true, clearAction: true, listStable: true };
    await byId(page, 'overview-details-close').click();

    const nativeNode = fixture.model.nodes.find(node => node.id === nativeId);
    await byId(page, `overview-agent:${nativeId}`).click();
    await byId(page, 'overview-inspector-content').waitFor();
    await byId(page, 'overview-open-chat').click();
    const afterChat = await snapshot(page);
    assert.deepEqual(afterChat.openedAgents.at(-1), { agentId: nativeNode.managedAgentId, serverId: nativeNode.hostId });
    results.nativeChat = afterChat.openedAgents.at(-1);
    await byId(page, 'overview-details-close').click();

    const first = page.locator('[data-testid="overview-task-list"] [id^="overview-agent-"]').first();
    await first.focus();
    const firstId = await first.getAttribute('id');
    await page.keyboard.press('ArrowDown');
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), firstId);
    await page.keyboard.press('End');
    const lastId = await page.evaluate(() => document.activeElement?.id);
    assert.ok(lastId?.startsWith('overview-agent-') && lastId !== firstId);
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.id), firstId);
    results.keyboard = { arrows: true, end: true, home: true };

    await list.evaluate(element => { element.scrollTop = 360; });
    await settle(page);
    const priorAnchor = await captureAnchor(page);
    assert.ok(priorAnchor?.entityId && priorAnchor.scrollTop > 0);
    await byId(page, 'overview-view-graph').click();
    await page.locator('[data-testid="overview-canvas-host"] canvas').first().waitFor({ timeout: 30000 });
    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-task-list').waitFor();
    await page.waitForFunction(prior => {
      const element = document.querySelector('[data-testid="overview-task-list"]');
      return element && Math.abs(element.scrollTop - prior) < 4;
    }, priorAnchor.scrollTop, { timeout: 7000 });
    const restoredAnchor = await captureAnchor(page);
    assert.equal(restoredAnchor.entityId, priorAnchor.entityId);
    assert.ok(Math.abs(restoredAnchor.offsetPx - priorAnchor.offsetPx) < 4);
    results.viewRestoration = { priorAnchor, restoredAnchor };

    await byId(page, 'overview-back').click();
    await byId(page, 'overview-workspace-cards').waitFor();
    await page.waitForFunction(id => document.activeElement?.id === id, `overview-scope-${workspaceId}`);
    await byId(page, 'overview-back').click();
    await byId(page, 'overview-project-cards').waitFor();
    await page.waitForFunction(id => document.activeElement?.id === id, `overview-scope-${projectId}`);
    results.backFocus = { workspace: true, project: true };

    const orphanId = fixture.anchors.orphanAgentId;
    const orphanNode = fixture.model.nodes.find(node => node.id === orphanId);
    assert.ok(orphanNode && !orphanNode.workspaceId, 'representative fixture includes a workspace-less orphan');
    await byId(page, `overview-project-card:${orphanNode.hostId}:unassigned`).click();
    await byId(page, 'overview-task-list').waitFor();
    await page.getByText('Agents without a workspace', { exact: true }).waitFor();
    await byId(page, `overview-agent:${orphanId}`).waitFor();
    assert.equal(await page.locator('[data-testid^="overview-workspace-card:"]').count(), 0,
      'orphan is reachable without inventing a workspace card');
    await byId(page, `overview-agent:${orphanId}`).click();
    await byId(page, 'overview-inspector-content').waitFor();
    await byId(page, 'overview-open-chat').click();
    const afterOrphanChat = await snapshot(page);
    assert.deepEqual(afterOrphanChat.openedAgents.at(-1), { agentId: orphanNode.managedAgentId, serverId: orphanNode.hostId });
    await statusFilter(page, 'working');
    await page.getByText('Selected agent is excluded by this filter', { exact: true }).waitFor();
    await byId(page, 'overview-clear-status-filter').click();
    await byId(page, `overview-agent:${orphanId}`).waitFor();
    await byId(page, 'overview-details-close').click();
    await page.screenshot({ path: path.join(output, 'unassigned-orphan.png') });
    results.screenshots.push('unassigned-orphan.png');
    results.orphan = { id: orphanId, chat: afterOrphanChat.openedAgents.at(-1), excludedSelectionRetained: true };

    const beforeOrphanStress = await snapshot(page);
    const extraOrphans = Array.from({ length: 1000 }, (_, index) => ({
      ...orphanNode,
      id: `${orphanNode.hostId}:agent:orphan-load-${String(index).padStart(4, '0')}`,
      managedAgentId: `orphan-load-${String(index).padStart(4, '0')}`,
      label: `Workspace-less load agent ${String(index).padStart(4, '0')}`,
      state: 'idle', attention: false, attentionReason: null,
    }));
    await page.evaluate(model => globalThis.__overviewOperations.updateModel(model), {
      ...beforeOrphanStress.model,
      revision: beforeOrphanStress.model.revision + 1,
      nodes: [...beforeOrphanStress.model.nodes, ...extraOrphans],
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="overview-operational"]')?.textContent?.includes('1001 agents'));
    await settle(page);
    const initialOrphanDomCount = await page.locator('[data-testid="overview-task-list"] [id^="overview-agent-"]').count();
    assert.ok(initialOrphanDomCount > 0 && initialOrphanDomCount < 80,
      `workspace-less list remains virtualized: ${initialOrphanDomCount} rendered rows`);
    const firstOrphan = page.locator('[data-testid="overview-task-list"] [id^="overview-agent-"]').first();
    await firstOrphan.focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.id.includes('orphan-load-0999'), null, { timeout: 7000 });
    const endOrphanDomCount = await page.locator('[data-testid="overview-task-list"] [id^="overview-agent-"]').count();
    assert.ok(endOrphanDomCount < 100, `End retains bounded rendering: ${endOrphanDomCount}`);
    results.orphan.virtualization = { total: 1001, initialOrphanDomCount, endOrphanDomCount, endReached: true };
    await page.evaluate(model => globalThis.__overviewOperations.updateModel(model), beforeOrphanStress.model);

    // An unrelated offline host must not turn a known empty scope into "? agents".
    await byId(page, 'overview-projects').click();
    const coverageHost = initial.model.hosts[0].id;
    const coverageProjectId = `${coverageHost}:project:coverage-empty`;
    const coverageWorkspaceId = `${coverageHost}:workspace:coverage-empty`;
    const coverageModel = {
      ...initial.model, revision: initial.model.revision + 100,
      hosts: initial.model.hosts.map(host => ({ ...host,
        connection: host.id === coverageHost ? 'connected' : 'disconnected',
        freshness: host.id === coverageHost ? 'current' : 'stale',
        readiness: { projects: true, workspaces: true, agents: true },
      })),
      projects: [{ id: coverageProjectId, hostId: coverageHost, projectId: 'coverage-empty',
        name: 'Current empty project', groupingKnown: true, workspaceIds: [coverageWorkspaceId] }],
      workspaces: [{ id: coverageWorkspaceId, hostId: coverageHost, projectId: 'coverage-empty',
        projectDisplayId: coverageProjectId, name: 'Current empty workspace',
        projectName: 'Current empty project', agentIds: [] }],
      nodes: [], edges: [], events: [], recentCommunications: [],
    };
    await page.evaluate(model => globalThis.__overviewOperations.updateModel(model), coverageModel);
    await byId(page, `overview-project-card:${coverageProjectId}`).click();
    await byId(page, `overview-workspace-card:${coverageWorkspaceId}`).click();
    await settle(page);
    const currentEmptyCount = (await byId(page, 'overview-scope-counts').textContent()).trim();
    assert.equal(currentEmptyCount, '0 agents', 'workspace totals use its owning host coverage');
    await page.screenshot({ path: path.join(output, 'current-empty-workspace.png') });
    results.screenshots.push('current-empty-workspace.png');
    await page.evaluate(hostId => globalThis.__overviewOperations.disconnectHost(hostId), coverageHost);
    await settle(page);
    const unavailableCount = (await byId(page, 'overview-scope-counts').textContent()).trim();
    assert.equal(unavailableCount, '? agents', 'the owning host becoming unavailable retains uncertainty');
    await page.evaluate(model => globalThis.__overviewOperations.updateModel(model), {
      ...coverageModel, revision: coverageModel.revision + 1, projects: [],
      workspaces: coverageModel.workspaces.map(workspace => ({ ...workspace, projectId: null, projectDisplayId: null })),
    });
    await byId(page, 'overview-projects').click();
    await byId(page, `overview-project-card:${coverageHost}:unassigned`).click();
    await settle(page);
    const unassignedCount = (await byId(page, 'overview-scope-counts').textContent()).trim();
    assert.equal(unassignedCount, '0 agents', 'Unassigned totals use its owning host coverage');
    results.scopeCoverage = { currentEmptyCount, unavailableCount, unassignedCount };

    const final = await snapshot(page);
    assert.equal(final.observerInstances, initial.observerInstances, 'Cards navigation creates no extra observer');
    assert.equal(final.settingsCalls.filter(call => call.method === 'save').length, 0, 'Cards navigation writes no settings');
    results.passive = { observerInstances: final.observerInstances, settingsWrites: 0 };
    assert.deepEqual(results.errors, [], 'no browser page errors');
    results.verified = true;
  } catch (error) {
    results.failure = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  } finally {
    if (context) await context.close();
    await fs.rm(path.join(output, 'profile'), { recursive: true, force: true });
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'cards-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
