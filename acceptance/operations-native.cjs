const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('/fork/node_modules/esbuild');
const { chromium } = require('/fork/node_modules/playwright');

const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const bundle = path.join(output, 'operations-native-screen.js');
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

async function bundleEntry() {
  await fs.mkdir(output, { recursive: true });
  const stubs = {
    name: 'operations-native-host-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^@getpaseo\/plugin\/client$/ }, () => ({ path: 'client', namespace: 'operations-native-stub' }));
      builder.onResolve({ filter: /^@getpaseo\/plugin\/client\/ui$/ }, () => ({ path: 'ui', namespace: 'operations-native-stub' }));
      builder.onResolve({ filter: /^\.\/hosts$/ }, args => args.importer.endsWith('/client/screen.tsx')
        ? { path: 'hosts', namespace: 'operations-native-stub' } : undefined);
      builder.onLoad({ filter: /^client$/, namespace: 'operations-native-stub' }, () => ({ contents: clientStub, loader: 'js' }));
      builder.onLoad({ filter: /^ui$/, namespace: 'operations-native-stub' }, () => ({ contents: uiStub, loader: 'js' }));
      builder.onLoad({ filter: /^hosts$/, namespace: 'operations-native-stub' }, () => ({ contents: hostsStub, loader: 'js' }));
    },
  };
  await build({
    entryPoints: ['/plugin/acceptance/operations-native-entry.tsx'],
    nodePaths: ['/fork/node_modules', '/plugin/node_modules'],
    plugins: [stubs],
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
    outfile: bundle,
  });
}

const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif;background:#f7f8fb}#app{height:100%;display:flex;flex-direction:column}button,input{font-family:inherit}</style><div id="app"></div></html>';

async function cardsLayout(page) {
  await byId(page, 'overview-operational').waitFor({ state: 'visible' });
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="overview-operational"]');
    const text = root ? [...root.querySelectorAll('*')].filter(element => {
      const box = element.getBoundingClientRect();
      return element.textContent?.trim() && box.width > 0 && box.height > 0;
    }) : [];
    const controls = root ? [...root.querySelectorAll('[role="button"]')].filter(element => element.getBoundingClientRect().height > 0) : [];
    return {
      clientWidth: root?.clientWidth ?? 0,
      scrollWidth: root?.scrollWidth ?? 0,
      minFontPx: text.length ? Math.min(...text.map(element => parseFloat(getComputedStyle(element).fontSize))) : null,
      minTargetPx: controls.length ? Math.min(...controls.map(element => element.getBoundingClientRect().height)) : null,
      projectCards: document.querySelectorAll('[data-testid^="overview-project-card:"]').length,
      workspaceCards: document.querySelectorAll('[data-testid^="overview-workspace-card:"]').length,
      taskLists: document.querySelectorAll('[data-testid="overview-task-list"]').length,
      nativeGraphCount: document.querySelectorAll('[data-testid="overview-native-graph"]').length,
    };
  });
}

(async () => {
  const results = {
    branch: 'Actual OverviewScreen on native ios branch through RN-Web Platform override',
    limitations: [
      'RN-Web ios branch, not a physical native device',
      'Not DOM-free or Hermes evidence',
      'Host Modal is mocked; packaged/native host acceptance remains separate',
      'DOM focus helpers are disabled by the ios Platform override, so native Back/focus is asserted by visible destination rather than DOM activeElement',
      'Passive observer and settings are fixture stubs, not transport evidence',
    ],
    viewport: { width: 390, height: 844, deviceScaleFactor: 2 },
    screenshots: [],
    errors: [],
  };
  let browser;
  let page;
  try {
    await bundleEntry();
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    results.browser = browser.version();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      reducedMotion: 'reduce',
    });
    page = await context.newPage();
    page.on('pageerror', error => results.errors.push(error.message));
    await page.setContent(html);
    await page.addScriptTag({ path: bundle });
    const entry = await page.evaluate(() => globalThis.__overviewNativeEntry);
    assert.deepEqual(entry, { platform: 'ios', branch: 'rn-web-ios' });
    results.entry = entry;

    const initial = await snapshot(page);
    await byId(page, 'overview-native-graph').waitFor({ state: 'visible', timeout: 30000 });
    assert.equal(await byId(page, 'overview-operational').count(), 0, 'fresh native session opens Graph');
    assert.equal(await page.locator('canvas').count(), 0, 'native touch graph uses RN primitives, not WebGL canvas');
    results.freshGraph = { nativeGraph: true, cards: false, canvas: false };
    await page.screenshot({ path: path.join(output, 'native-fresh-graph.png') });
    results.screenshots.push('native-fresh-graph.png');

    await byId(page, 'overview-view-cards').click();
    await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });
    const grid = await cardsLayout(page);
    assert.ok(grid.projectCards >= 30);
    assert.equal(grid.taskLists, 0, 'Cards root has no global agent list');
    assert.equal(grid.nativeGraphCount, 0);
    assert.ok(grid.scrollWidth <= grid.clientWidth + 1, 'native Cards grid has no horizontal overflow');
    assert.ok(grid.minFontPx >= 12 && grid.minTargetPx >= 44);
    assert.match(await byId(page, 'overview-operational').innerText(), /30 projects · 3 Unassigned areas/);
    results.grid = grid;
    await page.screenshot({ path: path.join(output, 'native-cards-grid.png') });
    results.screenshots.push('native-cards-grid.png');

    const bigProjectId = `logical-project/${initial.anchors.bigProjectGroupId}`;
    const denseWorkspaceId = initial.anchors.denseWorkspaceId;
    const nativeId = initial.anchors.foldedUnreadNodeId;
    const nativeNode = initial.model.nodes.find(node => node.id === nativeId);
    await byId(page, `overview-project-card:${bigProjectId}`).click();
    await byId(page, 'overview-workspace-cards').waitFor({ state: 'visible' });
    assert.equal(await byId(page, 'overview-native-graph').count(), 0);
    await byId(page, `overview-workspace-card:${denseWorkspaceId}`).click();
    await byId(page, 'overview-task-list').waitFor({ state: 'visible' });
    await byId(page, `overview-agent:${nativeId}`).waitFor({ state: 'visible' });
    const listBox = await byId(page, 'overview-task-list').boundingBox();
    assert.ok(listBox && listBox.height >= 100, 'compact workspace agent list remains usable');
    results.drilldown = { projectId: bigProjectId, workspaceId: denseWorkspaceId, nativeId };
    await page.screenshot({ path: path.join(output, 'native-cards-workspace.png') });
    results.screenshots.push('native-cards-workspace.png');

    await byId(page, `overview-agent:${nativeId}`).click();
    await byId(page, 'overview-inspector-content').waitFor({ state: 'visible' });
    assert.match(await byId(page, 'overview-inspector-content').innerText(), /containing managed agent/);
    await byId(page, 'overview-open-chat').click();
    const afterChat = await snapshot(page);
    assert.deepEqual(afterChat.openedAgents.at(-1), { agentId: nativeNode.managedAgentId, serverId: nativeNode.hostId });
    results.nativeChat = afterChat.openedAgents.at(-1);
    await page.screenshot({ path: path.join(output, 'native-cards-inspector.png') });
    results.screenshots.push('native-cards-inspector.png');
    await byId(page, 'overview-details-close').click();
    await byId(page, 'overview-inspector-content').waitFor({ state: 'detached' });
    results.inspectorFocus = await page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute('data-testid') || 'native-non-DOM-focus');

    await byId(page, 'overview-back').click();
    await byId(page, 'overview-workspace-cards').waitFor({ state: 'visible' });
    assert.equal(await byId(page, 'overview-native-graph').count(), 0, 'first Back remains Cards at project');
    await byId(page, 'overview-back').click();
    await byId(page, 'overview-project-cards').waitFor({ state: 'visible' });
    assert.equal(await byId(page, 'overview-native-graph').count(), 0, 'second Back remains Cards at Projects');
    results.back = ['project/Cards', 'Projects/Cards'];
    await page.screenshot({ path: path.join(output, 'native-cards-back.png') });
    results.screenshots.push('native-cards-back.png');

    const final = await snapshot(page);
    assert.equal(final.observerInstances, initial.observerInstances, 'Graph/Cards drilldown and Back reuse one observer');
    assert.equal(final.settingsCalls.filter(call => call.method === 'save').length, 0, 'native path writes no settings');
    assert.deepEqual(results.errors, [], 'no browser page errors');
    results.final = {
      observerInstances: final.observerInstances,
      activeObservers: final.activeObservers,
      settingsWrites: final.settingsCalls.filter(call => call.method === 'save').length,
      openedAgents: final.openedAgents,
    };
    results.passed = true;
  } catch (error) {
    results.failure = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
    if (page) await page.screenshot({ path: path.join(output, 'native-screen-failure.png') }).catch(() => {});
  } finally {
    await browser?.close();
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'native-screen-results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
