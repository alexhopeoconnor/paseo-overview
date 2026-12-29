const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('/fork/node_modules/esbuild');
const { chromium } = require('/fork/node_modules/playwright');

const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const baselineSource = process.env.OVERVIEW_BASELINE_SOURCE || '';
const mode = baselineSource ? 'baseline' : 'candidate';
const source = baselineSource || '/plugin';
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const byId = (page, id) => page.getByTestId(id);
const snapshot = page => page.evaluate(() => globalThis.__overviewOperations.snapshot());

const clientStub = `
import { useSyncExternalStore } from "react";
const controls = () => globalThis.__overviewOperations;
export function useHosts() {
  const api = controls();
  return useSyncExternalStore(api.subscribeHosts, api.hosts, api.hosts);
}
export function getPaseoClient(serverId) { return { fixtureHost: serverId }; }
export function useSettings() { return controls().settings(); }
`;
const hostsStub = `export function createOverviewHosts(options) { return globalThis.__overviewOperations.makeObserver(options); }`;
const uiStub = `
import React from "react";
import { createPortal } from "react-dom";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
const h = React.createElement;
export function Icon({ name }) { return h(View, { accessibilityLabel: "Icon " + name }); }
export { FlatList, ScrollView, TextInput };
export function Modal({ title, open, onOpenChange, children }) {
  if (!open) return null;
  const surface = h(View, { testID: "overview-modal:" + title,
    style: { position: "fixed", top: 0, right: 0, bottom: 0, left: 0, zIndex: 10000,
      backgroundColor: "#00000055", alignItems: "center", justifyContent: "center", padding: 16 } },
    h(View, { accessibilityRole: "dialog", accessibilityLabel: title,
      style: { backgroundColor: "#ffffff", borderRadius: 16, padding: 12, width: "100%", maxWidth: 720,
        height: "84%", maxHeight: "84%", overflow: "hidden", gap: 8, display: "flex", flexDirection: "column" } },
      h(View, { style: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 } },
        h(Text, { style: { fontWeight: "600", fontSize: 16 } }, title),
        h(Pressable, { testID: "overview-modal-close", accessibilityRole: "button", accessibilityLabel: "Close " + title,
          onPress: () => onOpenChange(false), style: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" } }, h(Text, null, "Close"))),
      children));
  return createPortal(surface, document.body);
}
Modal.Content = function Content({ children, scrollable = true, style, contentContainerStyle }) {
  return scrollable
    ? h(ScrollView, { style: [{ flex: 1, minHeight: 0 }, style], contentContainerStyle }, children)
    : h(View, { style: [{ flex: 1, minWidth: 0, minHeight: 0 }, style, contentContainerStyle] }, children);
};
`;

async function bundle() {
  await fs.mkdir(output, { recursive: true });
  const stubs = {
    name: 'operations-host-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^@getpaseo\/plugin\/client$/ }, () => ({ path: 'client', namespace: 'operations-stub' }));
      builder.onResolve({ filter: /^@getpaseo\/plugin\/client\/ui$/ }, () => ({ path: 'ui', namespace: 'operations-stub' }));
      builder.onResolve({ filter: /^\.\/hosts$/ }, args => args.importer.endsWith('/client/screen.tsx')
        ? { path: 'hosts', namespace: 'operations-stub' } : undefined);
      builder.onLoad({ filter: /^client$/, namespace: 'operations-stub' }, () => ({ contents: clientStub, loader: 'js' }));
      builder.onLoad({ filter: /^ui$/, namespace: 'operations-stub' }, () => ({ contents: uiStub, loader: 'js' }));
      builder.onLoad({ filter: /^hosts$/, namespace: 'operations-stub' }, () => ({ contents: hostsStub, loader: 'js' }));
    },
  };
  const screenSource = {
    name: 'operations-screen-source',
    setup(builder) {
      builder.onResolve({ filter: /^\.\.\/client\/screen$/ }, args => args.importer.endsWith('/acceptance/operations-entry.tsx')
        ? { path: path.join(source, 'client/screen.tsx') } : undefined);
    },
  };
  await build({
    entryPoints: ['/plugin/acceptance/operations-entry.tsx'],
    nodePaths: ['/fork/node_modules', '/plugin/node_modules'],
    plugins: [screenSource, stubs],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    jsx: 'automatic',
    define: { global: 'globalThis' },
    alias: {
      'react-native': '/fork/node_modules/react-native-web',
      react: '/fork/node_modules/react',
      'react-dom': '/fork/node_modules/react-dom',
    },
    outfile: `${output}/operations-${mode}.js`,
  });
}

const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif;background:#f7f8fb}#app{height:100%;display:flex;flex-direction:column}button,input{font-family:inherit}</style><div id="app"></div></html>';
const browserArgs = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

async function openScreen(context, errors) {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(html);
  await page.addScriptTag({ path: `${output}/operations-${mode}.js` });
  return page;
}

async function waitForReadable(page) {
  if (mode === 'baseline') {
    await page.locator('[data-overview-kind="agent"]').first().waitFor({ timeout: 30000 });
  } else {
    await byId(page, 'overview-operational').waitFor({ timeout: 30000 });
    await page.locator('[id^="overview-agent-"]').first().waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="overview-project-card:"]').length >= 30);
  }
  await settle(page);
}

async function initialMetrics(page) {
  const readableMs = await page.evaluate(() => performance.now() - globalThis.__overviewOperations.snapshot().readableStartedAt);
  const resources = await page.evaluate(() => ({
    domNodes: document.querySelectorAll('*').length,
    canvases: document.querySelectorAll('canvas').length,
    taskRows: document.querySelectorAll('[data-testid^="overview-agent:"]').length,
  }));
  const typeAndTargets = await page.evaluate(mode => {
    const elements = mode === 'baseline'
      ? [...document.querySelectorAll('[data-overview-kind="agent"]')]
      : [...document.querySelectorAll('[data-testid="overview-operational"] [data-testid^="overview-agent:"], [data-testid="overview-operational"] [data-testid^="overview-project-card:"]')];
    const text = elements.flatMap(element => [element, ...element.querySelectorAll('*')]).filter(element => element.textContent?.trim());
    return {
      samples: elements.length,
      minFontPx: text.length ? Math.min(...text.map(element => parseFloat(getComputedStyle(element).fontSize))) : null,
      minTargetPx: elements.length ? Math.min(...elements.map(element => element.getBoundingClientRect().height)) : null,
    };
  }, mode);
  const target = mode === 'baseline' ? page.locator('[data-overview-kind="agent"]').first() : page.locator('[data-testid^="overview-agent:"]').first();
  const selectedId = await target.getAttribute(mode === 'baseline' ? 'data-overview-id' : 'id');
  const started = await page.evaluate(() => performance.now());
  await target.click();
  await byId(page, 'overview-selection').waitFor({ timeout: 10000 });
  await settle(page);
  const selectionMs = await page.evaluate(start => performance.now() - start, started);
  await byId(page, 'overview-details-close').click();
  await settle(page);
  return { readableMs, selectionMs, selectionTarget: selectedId, resources, typeAndTargets };
}

async function assertOperationalReadability(page, width) {
  const metrics = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="overview-operational"]');
    const text = [...root.querySelectorAll('*')].filter(element => element.textContent?.trim() && element.getBoundingClientRect().width > 0);
    const controls = [...root.querySelectorAll('[role="button"]')].filter(element => element.getBoundingClientRect().height > 0);
    const list = document.querySelector('[data-testid="overview-task-list"]');
    const firstRow = list?.querySelector('[id^="overview-agent-"]');
    const rowBox = firstRow?.getBoundingClientRect();
    const listBox = list?.getBoundingClientRect();
    const rowLines = firstRow?.innerText.split('\n').map(value => value.trim()).filter(Boolean) ?? [];
    const paneButton = id => {
      const element = document.querySelector(`[data-testid="${id}"]`);
      return !!element && element.getBoundingClientRect().height >= 44;
    };
    return {
      rootClientWidth: root.clientWidth,
      rootScrollWidth: root.scrollWidth,
      minFontPx: Math.min(...text.map(element => parseFloat(getComputedStyle(element).fontSize))),
      minTargetPx: Math.min(...controls.map(element => element.getBoundingClientRect().height)),
      taskListHeight: listBox?.height ?? 0,
      tasksPaneReachable: paneButton('overview-pane:tasks'),
      contextPaneReachable: paneButton('overview-pane:context'),
      firstTaskTitle: rowLines[0] || '',
      firstTaskHost: rowLines.find(value => /^Host:\s*\S+/.test(value)) || '',
      firstTaskTextVisible: !!(rowBox && listBox && rowBox.top >= listBox.top - 1 && rowBox.top + 82 <= listBox.bottom + 1),
      transformed: text.some(element => {
        const value = getComputedStyle(element).transform;
        if (value === 'none') return false;
        const matrix = new DOMMatrixReadOnly(value);
        return !matrix.isIdentity;
      }),
    };
  });
  assert.ok(metrics.rootScrollWidth <= metrics.rootClientWidth + 1, `${width}px horizontal overflow: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.minFontPx >= 12, `${width}px operational secondary text below 12px: ${metrics.minFontPx}`);
  assert.ok(metrics.minTargetPx >= 44, `${width}px target below 44px: ${metrics.minTargetPx}`);
  assert.equal(metrics.transformed, false, `${width}px operational text must not be transformed`);
  if (width < 760) {
    assert.ok(metrics.taskListHeight >= 100, `${width}px task pane is clipped: ${metrics.taskListHeight}`);
    assert.equal(metrics.tasksPaneReachable && metrics.contextPaneReachable, true, `${width}px pane controls must stay reachable`);
    assert.ok(metrics.firstTaskTitle && metrics.firstTaskHost, `${width}px first task title/host missing`);
    assert.equal(metrics.firstTaskTextVisible, true, `${width}px first task title/host are clipped`);
  }
  return metrics;
}

async function candidateChecks(page, results) {
  const projectIds = await page.locator('[data-testid^="overview-project-card:"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')));
  assert.ok(projectIds.length >= 30, 'representative logical roots are visible');
  const firstTask = page.locator('[data-testid^="overview-agent:"]').first();
  const firstTaskId = await firstTask.getAttribute('id');
  await firstTask.focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(first => document.activeElement?.id.startsWith('overview-agent-') && document.activeElement.id !== first, firstTaskId);
  const nextTaskId = await page.evaluate(() => document.activeElement.id);
  await page.keyboard.press('End');
  await page.waitForFunction(next => document.activeElement?.id.startsWith('overview-agent-') && document.activeElement.id !== next, nextTaskId);
  const lastTaskId = await page.evaluate(() => document.activeElement.id);
  await page.keyboard.press('Home');
  await page.waitForFunction(first => document.activeElement?.id === first, firstTaskId);
  await page.keyboard.press('Enter');
  await byId(page, 'overview-inspector').waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'overview-details-close');
  await page.keyboard.press('Escape');
  await byId(page, 'overview-inspector').waitFor({ state: 'hidden' });
  await page.waitForFunction(first => document.activeElement?.id === first, firstTaskId);
  results.keyboardTaskList = { firstTaskId, nextTaskId, lastTaskId, homeRestored: true, enterInspected: true, escapeReturnedToTask: true };
  await byId(page, 'overview-find').click();
  await byId(page, 'overview-finder').fill('op-host-alpha');
  await page.waitForFunction(() => document.querySelector('[data-testid="overview-finder-content"]')?.textContent?.includes('Showing first 100 matching results. Refine your search.'));
  results.finderLimit = { query: 'op-host-alpha', explicitlyLimited: true, refinementOffered: true };
  await byId(page, 'overview-finder-close').click();
  await byId(page, 'overview-task-filter:errors').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="overview-operational"]')?.textContent?.includes('Task list: Errors'));
  assert.deepEqual(await page.locator('[data-testid^="overview-project-card:"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-testid'))), projectIds,
    'task filter retains every logical project card');
  await byId(page, 'overview-task-filter:all').click();
  results.filterContext = { projectCards: projectIds.length, retained: true };

  // A historical selection can disappear while another scope is on screen.
  // Back must reconcile against the current catalogue without a new model tick.
  const beforeRemoval = (await snapshot(page)).model;
  const removalRow = page.locator('[data-testid^="overview-agent:"]').first();
  const removedId = (await removalRow.getAttribute('id')).slice('overview-agent-'.length);
  await removalRow.click();
  const removalContext = byId(page, 'overview-pane:context');
  if (await removalContext.isVisible()) await removalContext.click();
  await page.locator('[data-testid^="overview-project-card:"]').first().click();
  await byId(page, 'overview-workspace-cards').waitFor();
  await page.evaluate(id => {
    const api = globalThis.__overviewOperations;
    const model = api.snapshot().model;
    api.updateModel({ ...model, revision: model.revision + 1,
      nodes: model.nodes.filter(node => node.id !== id),
      edges: model.edges.filter(edge => edge.source !== id && edge.target !== id),
      workspaces: model.workspaces.map(workspace => ({ ...workspace, agentIds: workspace.agentIds.filter(agentId => agentId !== id) })),
    });
  }, removedId);
  await byId(page, 'overview-back').click();
  await page.getByText('The selected result is outside the current filters or is no longer available.', { exact: true }).waitFor();
  assert.equal(await byId(page, 'overview-selection').count(), 0, 'Back cannot revive a removed inspector');
  assert.equal(await page.getByText('The selected result is awaiting fresh host data. Its selection is retained.', { exact: true }).count(), 0,
    'authoritative removal is not described as waiting for data');
  results.historyRemoval = { removedId, reconciledWithoutFurtherUpdate: true };
  await page.evaluate(model => globalThis.__overviewOperations.updateModel(model), beforeRemoval);

  const contextPane = byId(page, 'overview-pane:context');
  const compact = (await contextPane.count()) > 0;
  const list = byId(page, 'overview-task-list');
  const captureAnchor = () => list.evaluate(element => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll('[id^="overview-agent-"]')].find(node => node.getBoundingClientRect().bottom > top);
    return row ? { entityId: row.id.slice('overview-agent-'.length), offsetPx: row.getBoundingClientRect().top - top } : null;
  });
  let priorScroll;
  let priorAnchor;
  if (compact) {
    await contextPane.click();
  } else {
    await list.evaluate(element => { element.scrollTop = 360; });
    await settle(page);
    priorScroll = await list.evaluate(element => element.scrollTop);
    priorAnchor = await captureAnchor();
    assert.ok(priorAnchor?.entityId, 'wide Back scenario captures a stable first-visible row');
  }
  const firstCard = page.locator('[data-testid^="overview-project-card:"]').first();
  await firstCard.waitFor({ state: 'visible' });
  const cardTestId = await firstCard.getAttribute('data-testid');
  const scopeFocus = await firstCard.getAttribute('id');
  await firstCard.click();
  await byId(page, 'overview-workspace-cards').waitFor({ state: 'visible' });
  await byId(page, 'overview-back').click();
  await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });
  await page.waitForFunction(id => document.activeElement?.id === id, scopeFocus, { timeout: 7000 });
  let restoredScroll;
  let restoredAnchor;
  if (!compact) {
    await list.waitFor({ state: 'visible' });
    await page.waitForFunction(prior => {
      const scroller = document.querySelector('[data-testid="overview-task-list"]');
      return scroller && Math.abs(scroller.scrollTop - prior) < 4;
    }, priorScroll, { timeout: 7000 });
    restoredScroll = await list.evaluate(element => element.scrollTop);
    restoredAnchor = await captureAnchor();
    assert.equal(restoredAnchor?.entityId, priorAnchor.entityId, 'Back restores the same stable anchor row');
    assert.ok(Math.abs(restoredAnchor.offsetPx - priorAnchor.offsetPx) < 4,
      `Back restores anchor offset ${priorAnchor.offsetPx} -> ${restoredAnchor.offsetPx}`);
    assert.ok(Math.abs(restoredScroll - priorScroll) < 4, `Back restores scroll ${priorScroll} -> ${restoredScroll}`);
  }
  results.backRestoration = {
    cardTestId, scopeFocus, restoredPane: 'context', priorScroll, priorAnchor, restoredScroll, restoredAnchor,
  };
  if (!compact) {
    await byId(page, 'overview-view-switch').click();
    await page.locator('[data-testid="overview-canvas-host"] canvas').first().waitFor();
    await byId(page, 'overview-back').click();
    await byId(page, 'overview-operational').waitFor();
    await page.waitForFunction(prior => Math.abs(document.querySelector('[data-testid="overview-task-list"]').scrollTop - prior) < 4,
      restoredScroll, { timeout: 7000 });
    const modeAnchor = await captureAnchor();
    assert.equal(modeAnchor.entityId, restoredAnchor.entityId);
    assert.ok(Math.abs(modeAnchor.offsetPx - restoredAnchor.offsetPx) < 4);
    results.modeBackRestoration = { anchor: modeAnchor, scroll: await list.evaluate(element => element.scrollTop) };
  }
  const tasksPane = byId(page, 'overview-pane:tasks');
  if (await tasksPane.count()) await tasksPane.click();
  await byId(page, 'overview-task-list').waitFor({ state: 'visible' });

  const observerBeforeFinder = (await snapshot(page)).observerInstances;
  await byId(page, 'overview-find').click();
  const input = byId(page, 'overview-finder');
  await input.waitFor();
  assert.equal(await input.evaluate(element => document.activeElement === element), true, 'finder input receives focus');
  await input.fill('runner');
  await input.press('Home');
  await input.pressSequentially('Verification ');
  await input.press('End');
  assert.equal(await input.inputValue(), 'Verification runner', 'Home/End preserve ordinary text editing');
  const fixture = await snapshot(page);
  const nativeId = fixture.anchors.foldedUnreadNodeId;
  const nativeNode = fixture.model.nodes.find(node => node.id === nativeId);
  assert.ok(nativeNode && nativeNode.kind === 'provider-subagent');
  await input.fill(nativeNode.label);
  const result = byId(page, `overview-finder-result:${nativeId}`);
  await result.click();
  await byId(page, 'overview-inspector').waitFor();
  const hostLabel = fixture.model.hosts.find(host => host.id === nativeNode.hostId).label;
  assert.match(await byId(page, 'overview-open-chat').innerText(), new RegExp(hostLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(await byId(page, 'overview-inspector-content').innerText(), /containing managed agent/);
  const attentionBefore = nativeNode.attention;
  await byId(page, 'overview-open-chat').click();
  const afterChat = await snapshot(page);
  assert.deepEqual(afterChat.openedAgents.at(-1), { agentId: nativeNode.managedAgentId, serverId: nativeNode.hostId });
  assert.equal(afterChat.model.nodes.find(node => node.id === nativeId).attention, attentionBefore, 'inspection/Open chat does not clear fixture attention');
  assert.equal(afterChat.observerInstances, observerBeforeFinder, 'finder/inspection creates no extra observer');
  assert.equal(afterChat.settingsCalls.filter(call => call.method === 'save').length, 0, 'inspection writes no settings');
  results.finderAndChat = { nativeId, target: afterChat.openedAgents.at(-1), attentionUnchanged: true };
  await byId(page, 'overview-details-close').click();

  await byId(page, 'overview-relationships').focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-testid="overview-canvas-host"] canvas').first().waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-overview-id')
    || document.activeElement?.id === 'overview-relationships-back');
  const relationshipEntryFocus = await page.evaluate(() => document.activeElement.getAttribute('data-overview-id') || document.activeElement.id);
  await settle(page);
  const relationshipWorkspaces = await page.locator('[data-overview-kind="workspace"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-overview-id')));
  assert.ok(relationshipWorkspaces.length > 0, 'focused relationship scene draws its workspace');
  assert.ok(relationshipWorkspaces.every(id => id === nativeNode.workspaceId), `focused scene excludes other workspaces: ${relationshipWorkspaces}`);
  await page.screenshot({ path: `${output}/candidate-relationships.png` });
  results.relationships = { workspaceId: nativeNode.workspaceId, drawn: relationshipWorkspaces, reducedMotion: await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches) };
  await page.keyboard.press('Escape');
  await byId(page, 'overview-operational').waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'overview-task-heading');
  results.relationshipKeyboard = { entryFocus: relationshipEntryFocus, escapeReturnedToTaskHeading: true };
  await byId(page, 'overview-relationships').click();
  await page.locator('[data-testid="overview-canvas-host"] canvas').first().waitFor();
  const reference = page.locator('[data-testid^="overview-reference:"]').first();
  await reference.waitFor();
  const referenceId = await reference.getAttribute('id');
  await reference.click();
  await byId(page, 'overview-inspector').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(id => document.activeElement?.id === id, referenceId);
  await reference.click();
  await byId(page, 'overview-details-close').click();
  await page.waitForFunction(id => document.activeElement?.id === id, referenceId);
  results.referenceFocus = { referenceId, escapeReturned: true, closeReturned: true };
  await page.getByText('Back to named task list', { exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'overview-task-heading');
  const beforeLargeWorkspace = (await snapshot(page)).model;
  const largeWorkspace = await page.evaluate(workspaceId => {
    const api = globalThis.__overviewOperations;
    const model = api.snapshot().model;
    const existing = model.nodes.filter(node => node.workspaceId === workspaceId);
    const template = existing.find(node => node.kind === 'agent');
    const added = Array.from({ length: Math.max(0, 61 - existing.length) }, (_, index) => ({
      ...template, id: `${template.hostId}:agent:relationship-limit-${index}`,
      managedAgentId: `relationship-limit-${index}`, label: `Relationship limit agent ${index + 1}`,
      state: 'idle', attention: false, attentionReason: null,
    }));
    api.updateModel({ ...model, revision: model.revision + 1, nodes: [...model.nodes, ...added],
      workspaces: model.workspaces.map(workspace => workspace.id === workspaceId
        ? { ...workspace, agentIds: [...workspace.agentIds, ...added.map(node => node.id)] } : workspace),
    });
    return { workspaceId, nodes: existing.length + added.length };
  }, nativeNode.workspaceId);
  await byId(page, 'overview-relationships').click();
  await page.getByText('This workspace has more than 60 agents. Use the named list and finder to inspect its relationships.', { exact: true }).waitFor();
  assert.equal(await page.locator('canvas').count(), 0, 'large workspace keeps the named list instead of mounting a shrinking diagram');
  assert.equal(await byId(page, 'overview-task-list').isVisible(), true);
  await page.screenshot({ path: `${output}/candidate-large-workspace-list.png` });
  results.largeWorkspaceFallback = { ...largeWorkspace, namedListVisible: true, canvasCount: 0 };
  await page.getByText('Back to named task list', { exact: true }).click();
  await page.evaluate(model => globalThis.__overviewOperations.updateModel(model), beforeLargeWorkspace);
  await byId(page, 'overview-fleet').click();

  await byId(page, 'overview-task-filter:working').click();
  const workingId = fixture.anchors.workingNodeId;
  const workingNode = fixture.model.nodes.find(node => node.id === workingId);
  await byId(page, `overview-agent:${workingId}`).click();
  await page.evaluate(id => globalThis.__overviewOperations.updateNode(id, { state: 'finished', attention: false, attentionReason: null }), workingId);
  await page.getByText('Selected item retained outside the current task list', { exact: true }).waitFor();
  await byId(page, 'overview-inspector').waitFor();
  await page.evaluate(hostId => globalThis.__overviewOperations.disconnectHost(hostId), workingNode.hostId);
  await page.getByText(/Last known · finished/i).first().waitFor();
  await byId(page, 'overview-inspector').waitFor();
  results.selectionContinuity = { workingId, retainedAfterFinish: true, retainedAfterDisconnect: true };
  await byId(page, 'overview-details-close').click();
  await byId(page, 'overview-task-filter:all').click();

  const selectedRow = page.locator('[data-testid^="overview-agent:"]').first();
  const selectedId = await selectedRow.getAttribute('id');
  await selectedRow.click();
  await byId(page, 'overview-inspector').waitFor();
  const beforeModes = await snapshot(page);
  await byId(page, 'overview-view-switch').click();
  await page.locator('[data-testid="overview-canvas-host"] canvas').first().waitFor({ timeout: 30000 });
  await byId(page, 'overview-selection').waitFor();

  const graphSelectedId = selectedId.slice('overview-agent-'.length);
  const selectedGraphNode = page.locator(`[data-overview-id="${graphSelectedId}"]`);
  await selectedGraphNode.focus();
  await page.keyboard.press('Escape');
  await byId(page, 'overview-selection').waitFor({ state: 'hidden' });
  await page.waitForFunction(id => document.activeElement?.getAttribute('data-overview-id') === id, graphSelectedId);
  assert.equal(await page.getByText('The selected result is outside the current filters or is no longer available.', { exact: true }).count(), 0);
  await selectedGraphNode.press('Enter');
  await byId(page, 'overview-selection').waitFor();
  results.spatialDismiss = { graphSelectedId, escapeReturnedToNode: true, falseRemovalNotice: false };

  const lifecycle = { selectedId, beforeVisibility: await page.evaluate(() => document.visibilityState) };
  const secondTab = await page.context().newPage();
  await secondTab.setContent('<!doctype html><title>Visibility fixture</title>');
  await secondTab.bringToFront();
  await settle(secondTab);
  lifecycle.hiddenState = await page.evaluate(() => document.visibilityState);
  await page.bringToFront();
  await settle(page);
  lifecycle.returnedVisibility = await page.evaluate(() => document.visibilityState);
  await secondTab.close();
  const afterVisibility = await snapshot(page);
  lifecycle.available = lifecycle.beforeVisibility === 'visible' && lifecycle.hiddenState === 'hidden' && lifecycle.returnedVisibility === 'visible';
  lifecycle.selectionRetained = await byId(page, 'overview-selection').isVisible();
  lifecycle.observerUnchanged = afterVisibility.observerInstances === beforeModes.observerInstances;
  lifecycle.settingsUnchanged = JSON.stringify(afterVisibility.settingsCalls) === JSON.stringify(beforeModes.settingsCalls);
  assert.ok(lifecycle.selectionRetained && lifecycle.observerUnchanged && lifecycle.settingsUnchanged,
    `tab return continuity failed: ${JSON.stringify(lifecycle)}`);
  results.visibilityLifecycle = lifecycle;

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await settle(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await settle(page);
  assert.equal(await page.locator('canvas').count(), 1, 'runtime reduced-motion changes retain one Spatial canvas');
  assert.ok(await byId(page, 'overview-selection').isVisible(), 'runtime reduced-motion changes retain selection');
  results.runtimeReducedMotion = { selectionRetained: true, canvasCount: 1 };
  await byId(page, 'overview-view-switch').click();
  await byId(page, 'overview-operational').waitFor();
  const afterModes = await snapshot(page);
  assert.equal(afterModes.observerInstances, beforeModes.observerInstances, 'mode switches reuse one observer');
  assert.equal(afterModes.settingsCalls.filter(call => call.method === 'save').length, 0, 'mode switches save no settings');
  assert.equal(await page.locator('canvas').count(), 0, 'operational mode disposes graph canvas');
  results.modeSwitches = { observerInstances: afterModes.observerInstances, settingsSaves: 0, canvasDisposed: true, selectedId };
  await byId(page, 'overview-details-close').click();

  await byId(page, 'overview-fleet').count().then(async count => { if (count) await byId(page, 'overview-fleet').click(); });
  results.responsive = {};
  for (const width of [640, 390, 320]) {
    await page.setViewportSize({ width, height: 890 });
    await settle(page);
    if (width === 320) {
      await page.evaluate(id => globalThis.__overviewOperations.updateNode(id, {
        label: 'A very long readable task name that wraps across ordinary lines without scaling the viewport or hiding its host and status',
      }), workingId);
      await settle(page);
    }
    results.responsive[width] = await assertOperationalReadability(page, width);
    await page.screenshot({ path: `${output}/candidate-${width}.png` });
  }
  await page.setViewportSize({ width: 1080, height: 890 });
  await settle(page);
}

async function stressCheck(page, results) {
  const started = await page.evaluate(() => {
    const time = performance.now();
    globalThis.__overviewOperations.stress();
    return time;
  });
  await page.locator('[id^="overview-agent-"]').first().waitFor({ timeout: 30000 });
  await settle(page);
  const stressMs = await page.evaluate(start => performance.now() - start, started);
  const state = await snapshot(page);
  assert.equal(state.model.nodes.length, 1000);
  const renderedRows = await page.locator('[data-testid^="overview-agent:"]').count();
  assert.ok(renderedRows > 0 && renderedRows < 1000, `1000-agent list is virtualized, rendered ${renderedRows}`);
  const selectedStarted = await page.evaluate(() => performance.now());
  await page.locator('[data-testid^="overview-agent:"]').first().click();
  await byId(page, 'overview-selection').waitFor();
  await settle(page);
  const selectionMs = await page.evaluate(start => performance.now() - start, selectedStarted);
  await byId(page, 'overview-details-close').click();
  await page.screenshot({ path: `${output}/candidate-stress-1000.png` });
  results.stress = { nodes: 1000, renderedRows, readableMs: stressMs, selectionMs };
}


(async () => {
  if (process.env.BUILD_ONLY === '1') {
    await bundle();
    console.log(JSON.stringify({ mode, bundle: path.join(output, `operations-${mode}.js`) }));
    return;
  }
  const results = {
    mode,
    environment: 'Real OverviewScreen; stubbed SDK hosts/settings/passive observer; software headless Chromium, not hardware-GPU evidence',
    hostModal: 'Mocked RN portal Modal; actual host Modal requires packaged acceptance',
    source,
    viewport: { width: 1080, height: 890, deviceScaleFactor: 1 },
    reducedMotion: 'reduce',
    errors: [],
  };
  let browser;
  let page;
  try {
    await bundle();
    browser = await chromium.launch({ headless: true, args: browserArgs });
    results.browser = browser.version();
    const context = await browser.newContext({
      viewport: { width: 1080, height: 890 },
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
    });
    page = await openScreen(context, results.errors);
    await waitForReadable(page);
    results.initial = await initialMetrics(page);
    await page.screenshot({ path: `${output}/${mode}-1080.png` });
    if (mode === 'candidate') {
      assert.ok(results.initial.typeAndTargets.minFontPx >= 12, 'candidate operational text is at least 12px');
      assert.ok(results.initial.typeAndTargets.minTargetPx >= 44, 'candidate operational targets are at least 44px');
      results.responsive1080 = await assertOperationalReadability(page, 1080);
      await candidateChecks(page, results);
      if (process.env.OVERVIEW_UI_ONLY !== '1') await stressCheck(page, results);
      const finalState = await snapshot(page);
      results.finalObservation = {
        nodeCount: finalState.model.nodes.length,
        openedAgents: finalState.openedAgents,
        observerCalls: finalState.observerCalls,
        observerInstances: finalState.observerInstances,
        activeObservers: finalState.activeObservers,
        settingsCalls: finalState.settingsCalls,
      };
    }
  } catch (error) {
    results.failure = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
    if (page) await page.screenshot({ path: `${output}/${mode}-failure.png` }).catch(() => {});
  } finally {
    await browser?.close();
    if (process.env.KEEP_BUNDLES !== '1') await fs.rm(path.join(output, `operations-${mode}.js`), { force: true });
    await fs.writeFile(path.join(output, `${mode}-results.json`), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ mode, output, failure: results.failure, initial: results.initial, zoom200: results.zoom200 }, null, 2));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
