const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { createHash } = require("node:crypto");
const { checkMultipleHosts } = require("./multi-host.cjs");

function readExpectation(env) {
  const runtimeVersion = env.OVERVIEW_EXPECT_RUNTIME_VERSION;
  const packageSha256 = env.OVERVIEW_EXPECT_PACKAGE_SHA256;
  const chatPreviewSettings = env.OVERVIEW_EXPECT_CHAT_PREVIEW_SETTINGS;
  const clientApproval = env.OVERVIEW_EXPECT_CLIENT_APPROVAL;
  assert.ok(clientApproval === "required" || clientApproval === "not-present", "Set OVERVIEW_EXPECT_CLIENT_APPROVAL to required or not-present for the actual host");
  assert.match(runtimeVersion ?? "", /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?$/, "Set OVERVIEW_EXPECT_RUNTIME_VERSION to the tested package runtime version");
  assert.match(packageSha256 ?? "", /^[a-f0-9]{64}$/, "Set OVERVIEW_EXPECT_PACKAGE_SHA256 to the exact tested package SHA256");
  assert.ok(chatPreviewSettings === "required" || chatPreviewSettings === "not-applicable", "Set OVERVIEW_EXPECT_CHAT_PREVIEW_SETTINGS to required or not-applicable");
  return { runtimeVersion, packageSha256, chatPreviewSettings, clientApproval };
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(test, label, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const result = await test(); if (result) return result; } catch (error) { last = error; }
    await delay(150);
  }
  throw new Error(`Timed out: ${label}${last ? ` (${last.message})` : ""}`);
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const inspectionMutationPattern = /^(?:create_agent_request|agent\.create\.request|send_agent_message_request|agent\.message\.send\.request|agent\.stop\.request|stop_agent_request|archive_agent_request|agent\.archive\.request|workspace\.clear_attention\.request|agent\.clear_attention\.request|permission_response|project\.grouping\.set\.request)$/;

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function revealAndClick(page, locator, label = "Graph node") {
  await locator.focus();
  await waitFor(() => locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.left >= -0.5 && rect.right <= innerWidth + 0.5
      && rect.top >= -0.5 && rect.bottom <= innerHeight + 0.5;
  }), `${label} revealed in viewport`);
  await locator.click();
}

async function controlSelected(locator) {
  return locator.evaluate(element => {
    for (const name of ["aria-selected", "aria-pressed", "aria-checked", "aria-current"]) {
      const value = element.getAttribute(name);
      if (value === "true" || value === "page") return true;
    }
    for (const name of ["data-selected", "data-active", "data-state"]) {
      const value = element.getAttribute(name);
      if (value === "true" || value === "active" || value === "on") return true;
    }
    return false;
  });
}

async function assertRemovedOverviewControls(root, label) {
  for (const id of [
    "overview-view-switch", "overview-find", "overview-finder", "overview-finder-content",
    "overview-fleet", "overview-relationships", "overview-pane:tasks", "overview-pane:context",
  ]) {
    assert.equal(await root.getByTestId(id).count(), 0, `${label}: removed control ${id} is absent`);
  }
  assert.equal(await root.locator('[data-testid^="overview-finder-result:"]').count(), 0, `${label}: no plugin Finder results`);
  assert.equal(await root.locator('[data-testid^="overview-task-filter:"]').count(), 0, `${label}: legacy task filter controls are absent`);
}

async function assertGraphDefault(root, label) {
  const graph = root.getByTestId("overview-view-graph");
  const cards = root.getByTestId("overview-view-cards");
  await graph.waitFor({ state: "visible" });
  await cards.waitFor({ state: "visible" });
  assert.equal(await controlSelected(graph), true, `${label}: Graph representation is selected`);
  assert.equal(await controlSelected(cards), false, `${label}: Cards representation is not selected`);
  await root.getByTestId("overview-canvas-host").locator("canvas").waitFor({ state: "visible" });
  assert.equal(await root.getByTestId("overview-operational").count(), 0, `${label}: Graph does not mount Cards operational view`);
  assert.equal(await root.getByTestId("overview-status-filter").count(), 0, `${label}: Status filter is Cards-only and absent in Graph`);
  await assertRemovedOverviewControls(root, label);
}

async function ensureGraph(root, label = "Graph view") {
  const graph = root.getByTestId("overview-view-graph");
  const cards = root.getByTestId("overview-view-cards");
  await graph.waitFor({ state: "visible" });
  await cards.waitFor({ state: "visible" });
  if (!(await controlSelected(graph))) await graph.click();
  await root.getByTestId("overview-canvas-host").locator("canvas").waitFor({ state: "visible" });
  assert.equal(await controlSelected(graph), true, `${label}: Graph selected`);
  assert.equal(await controlSelected(cards), false, `${label}: Cards not selected`);
  assert.equal(await root.getByTestId("overview-operational").count(), 0, `${label}: Cards view is not mounted`);
  await assertRemovedOverviewControls(root, label);
}

async function ensureCards(root, label = "Cards view") {
  const graph = root.getByTestId("overview-view-graph");
  const cards = root.getByTestId("overview-view-cards");
  await graph.waitFor({ state: "visible" });
  await cards.waitFor({ state: "visible" });
  if (!(await controlSelected(cards))) await cards.click();
  await root.getByTestId("overview-operational").waitFor({ state: "visible" });
  assert.equal(await controlSelected(cards), true, `${label}: Cards selected`);
  assert.equal(await controlSelected(graph), false, `${label}: Graph not selected`);
  assert.equal(await root.getByTestId("overview-canvas-host").count(), 0, `${label}: Graph canvas is not mounted in Cards`);
  await assertRemovedOverviewControls(root, label);
}

async function graphReadableEvidence(page, label) {
  const evidence = await page.evaluate(() => {
    const host = document.querySelector('[data-testid="overview-canvas-host"]');
    if (!host) return null;
    const scaleOf = element => {
      let x = 1, y = 1, current = element;
      while (current && current !== host) {
        const transform = getComputedStyle(current).transform;
        if (transform && transform !== "none") {
          try {
            const matrix = new DOMMatrixReadOnly(transform);
            const sx = Math.hypot(matrix.a, matrix.b), sy = Math.hypot(matrix.c, matrix.d);
            if (sx > 0) x *= sx;
            if (sy > 0) y *= sy;
          } catch { /* ignore non-matrix values */ }
        }
        current = current.parentElement;
      }
      return { x, y };
    };
    const stats = values => {
      if (!values.length) return { count: 0, min: null, p50: null, p95: null, max: null };
      const sorted = [...values].sort((a, b) => a - b);
      const at = fraction => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
      return { count: sorted.length, min: sorted[0], p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] };
    };
    const nodes = [];
    for (const button of host.querySelectorAll("[data-overview-id]")) {
      const rawKind = button.dataset.overviewKind || "";
      const kind = rawKind === "logical-project" ? "project" : rawKind;
      const rect = button.getBoundingClientRect();
      if (rect.width <= 0.01 || rect.height <= 0.01) continue;
      const targetScale = scaleOf(button);
      const localWidth = parseFloat(button.style.width) || (targetScale.x ? rect.width / targetScale.x : rect.width);
      const localHeight = parseFloat(button.style.height) || (targetScale.y ? rect.height / targetScale.y : rect.height);
      const children = [...button.children];
      const glyph = children.find(child => child.tagName === "SPAN");
      const image = button.querySelector("img");
      const label = children[4];
      const iconImage = kind === "project" && image && getComputedStyle(image).display !== "none" ? image : null;
      const iconElement = iconImage ?? glyph;
      let iconCss = null;
      if (iconElement) {
        const iconRect = iconElement.getBoundingClientRect();
        if (iconRect.width > 0.01 && iconRect.height > 0.01) {
          const iconScale = scaleOf(iconElement);
          const localIconWidth = parseFloat(iconElement.style.width) || (iconScale.x ? iconRect.width / iconScale.x : iconRect.width);
          const localIconHeight = parseFloat(iconElement.style.height) || (iconScale.y ? iconRect.height / iconScale.y : iconRect.height);
          iconCss = Math.min(localIconWidth * iconScale.x, localIconHeight * iconScale.y);
        }
      }
      let primaryFont = null, secondaryFont = null;
      if (label) {
        const labelStyle = getComputedStyle(label);
        const labelRect = label.getBoundingClientRect();
        if (labelStyle.display !== "none" && labelStyle.visibility !== "hidden" && Number(labelStyle.opacity) > 0
          && labelRect.width > 0.01 && labelRect.height > 0.01 && (label.textContent || "").trim()) {
          const pieces = label.childElementCount ? [...label.children].filter(piece => (piece.textContent || "").trim()) : [label];
          const fonts = pieces.map(piece => (parseFloat(getComputedStyle(piece).fontSize) || 0) * scaleOf(piece).y);
          primaryFont = fonts[0] ?? 0;
          secondaryFont = fonts.length > 1 ? Math.min(...fonts.slice(1)) : null;
        }
      }
      nodes.push({
        id: button.dataset.overviewId, rawKind, kind, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        iconCss, primaryFont, secondaryFont, labelText: label?.textContent ?? "",
        targetCssMin: Math.min(rect.width, rect.height), targetLocalMin: Math.min(localWidth, localHeight),
      });
    }
    const byKind = {};
    for (const kind of [...new Set(nodes.map(node => node.kind))]) {
      const list = nodes.filter(node => node.kind === kind);
      byKind[kind] = {
        count: list.length,
        iconCssPx: stats(list.map(node => node.iconCss).filter(Number.isFinite)),
        primaryFontPx: stats(list.map(node => node.primaryFont).filter(Number.isFinite)),
        secondaryFontPx: stats(list.map(node => node.secondaryFont).filter(Number.isFinite)),
        targetCssMinPx: stats(list.map(node => node.targetCssMin)),
        targetLocalMinPx: stats(list.map(node => node.targetLocalMin)),
      };
    }
    return { nodes, byKind };
  });
  assert.ok(evidence, `${label}: graph canvas host exists for readability measurement`);
  const project = evidence.byKind.project, workspace = evidence.byKind.workspace, agent = evidence.byKind.agent, native = evidence.byKind["provider-subagent"];
  assert.equal(project?.count, 7, `${label}: seven project roots measurable in Graph`);
  assert.equal(workspace?.count, 14, `${label}: fourteen workspaces measurable in Graph`);
  assert.equal(agent?.count, 18, `${label}: eighteen managed agents measurable in Graph`);
  assert.ok(native?.count >= 3, `${label}: visible native subagent nodes measurable in Graph: ${JSON.stringify(evidence.byKind)}`);
  assert.ok(project.iconCssPx.min >= 32, `${label}: project icon glyph/image is at least 32 CSS px: ${JSON.stringify(project.iconCssPx)}`);
  assert.ok(agent.iconCssPx.min >= 28, `${label}: agent artwork is at least 28 CSS px: ${JSON.stringify(agent.iconCssPx)}`);
  assert.ok(native.iconCssPx.min >= 24, `${label}: native subagent artwork is at least 24 CSS px: ${JSON.stringify(native.iconCssPx)}`);
  assert.ok(project.primaryFontPx.min >= 14, `${label}: project primary label is at least 14 CSS px: ${JSON.stringify(project.primaryFontPx)}`);
  assert.ok(workspace.primaryFontPx.min >= 14, `${label}: workspace primary label is at least 14 CSS px: ${JSON.stringify(workspace.primaryFontPx)}`);
  if (workspace.secondaryFontPx.count) {
    assert.ok(workspace.secondaryFontPx.min >= 12, `${label}: workspace secondary label is at least 12 CSS px: ${JSON.stringify(workspace.secondaryFontPx)}`);
  }
  for (const [kind, stats] of Object.entries(evidence.byKind)) {
    assert.ok(stats.targetLocalMinPx.min >= 44, `${label}: ${kind} hit target reserves at least 44 CSS px: ${JSON.stringify(stats.targetLocalMinPx)}`);
    assert.ok(stats.targetCssMinPx.min >= 44, `${label}: ${kind} rendered hit target is at least 44 CSS px at readable reset: ${JSON.stringify(stats.targetCssMinPx)}`);
  }
  return evidence;
}

async function graphRootGeometry(page) {
  return page.evaluate(() => {
    const host = document.querySelector('[data-testid="overview-canvas-host"]');
    if (!host) return null;
    const hostRect = host.getBoundingClientRect();
    const roots = [...host.querySelectorAll('[data-overview-kind]')]
      .filter(element => ["project", "logical-project"].includes(element.dataset.overviewKind))
      .map(element => {
        const rect = element.getBoundingClientRect();
        return {
          id: element.dataset.overviewId,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          inside: rect.x >= hostRect.x - 1 && rect.y >= hostRect.y - 1
            && rect.x + rect.width <= hostRect.x + hostRect.width + 1
            && rect.y + rect.height <= hostRect.y + hostRect.height + 1,
        };
      }).sort((a, b) => a.id.localeCompare(b.id));
    return { host: { x: hostRect.x, y: hostRect.y, width: hostRect.width, height: hostRect.height }, roots };
  });
}

async function checkGraphResetAndFitAll(page, { output, label }) {
  const resetControl = page.locator('[data-overview-camera="reset"]');
  const fitControl = page.locator('[data-overview-camera="fit-all"]');
  await resetControl.waitFor({ state: "visible" });
  await fitControl.waitFor({ state: "visible" });
  for (const action of ["zoom-in", "zoom-out", "reset", "fit-all"]) {
    const control = page.locator(`[data-overview-camera="${action}"]`);
    const box = await control.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, `${label}: camera control ${action} is visible and >=44px`);
  }
  await resetControl.click();
  await settle(page);
  await delay(120);
  const backBefore = await page.getByTestId("overview-back").count();
  const readable = await graphReadableEvidence(page, `${label} readable reset`);
  const resetGeometry = await graphRootGeometry(page);
  assert.ok(resetGeometry?.roots.length === 7, `${label}: seven project roots at readable reset`);
  await fitControl.click();
  await delay(120);
  await settle(page);
  const fitGeometry = await graphRootGeometry(page);
  assert.equal(fitGeometry?.roots.length, 7, `${label}: seven project roots at Fit all`);
  assert.ok(fitGeometry.roots.every(root => root.inside), `${label}: explicit Fit all frames all project roots inside viewport: ${JSON.stringify(fitGeometry.roots.map(root => [root.id, root.inside]))}`);
  const moved = fitGeometry.roots.some(root => {
    const prior = resetGeometry.roots.find(item => item.id === root.id);
    return !prior || ["x", "y", "width", "height"].some(key => Math.abs(root.rect[key] - prior.rect[key]) > 0.5);
  });
  assert.ok(moved, `${label}: Fit all changes orientation relative to readable Reset`);
  if (output) await page.screenshot({ path: path.join(output, "graph-fit-all.png") });
  await resetControl.click();
  await delay(120);
  await settle(page);
  const restoredGeometry = await graphRootGeometry(page);
  assert.equal(restoredGeometry?.roots.length, 7, `${label}: seven project roots after Reset`);
  for (const root of resetGeometry.roots) {
    const restored = restoredGeometry.roots.find(item => item.id === root.id);
    assert.ok(restored, `${label}: project root ${root.id} restored after Reset`);
    for (const key of ["x", "y", "width", "height"]) {
      assert.ok(Math.abs(root.rect[key] - restored.rect[key]) <= 1,
        `${label}: Reset restores readable root ${root.id} ${key}: ${root.rect[key]} -> ${restored.rect[key]}`);
    }
  }
  const readableAgain = await graphReadableEvidence(page, `${label} readable reset restored`);
  assert.equal(await page.getByTestId("overview-back").count(), backBefore, `${label}: Reset and Fit all add no history`);
  if (output) await page.screenshot({ path: path.join(output, "graph-readable-reset.png") });
  return { readable, readableAgain, resetGeometry, fitGeometry, restoredGeometry };
}

async function checkHostSearchFromOverview(page, output) {
  const screen = page.getByTestId("overview-screen");
  await screen.waitFor({ state: "visible" });
  assert.equal(await page.getByTestId("overview-find").count(), 0, "No plugin Find trigger remains");
  assert.equal(await page.getByTestId("overview-finder-content").count(), 0, "No plugin Finder content remains");
  const platform = await page.evaluate(() => navigator.platform || "");
  const isMac = /Mac|iPhone|iPad/i.test(platform);
  const combo = isMac ? "Meta+K" : "Control+K";
  // The host installs its own early window shortcut listener and may stop
  // further propagation. Keep the observer in an init script so it registers
  // before the host app on every document.
  await page.evaluate(() => { window.__overviewHostSearchKeys = []; });
  const ordinaryControl = page.getByTestId("overview-view-graph");
  await ordinaryControl.focus();
  await page.keyboard.press(combo);
  const panel = page.getByTestId("command-center-panel");
  await panel.waitFor({ state: "visible", timeout: 30_000 });
  const input = page.getByTestId("command-center-input");
  await input.waitFor({ state: "visible" });
  await waitFor(() => page.evaluate(() => {
    const active = document.activeElement;
    const hostInput = document.querySelector('[data-testid="command-center-input"]');
    const hostPanel = document.querySelector('[data-testid="command-center-panel"]');
    return !!active && !!hostPanel && (hostPanel === active || hostPanel.contains(active) || active === hostInput);
  }), "Actual host search panel receives focus");
  await input.fill("Workspace 1");
  await waitFor(async () => (await panel.innerText()).includes("Workspace 1"), "Actual host search finds fixture workspace");
  const keyEvents = await page.evaluate(() => window.__overviewHostSearchKeys);
  assert.ok(keyEvents.length > 0, "Ctrl/Cmd+K keydown reached the actual host from an ordinary Overview control");
  assert.equal(await page.getByTestId("overview-finder-content").count(), 0, "Host search does not use a plugin Finder wrapper");
  if (output) await page.screenshot({ path: path.join(output, "host-search.png") });
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.ok(await screen.isVisible(), "Overview remains visible after closing host search");

  let sidebarSearch = { available: false };
  const sidebarButton = page.getByTestId("sidebar-search").first();
  if (await sidebarButton.count() > 0 && await sidebarButton.isVisible()) {
    await sidebarButton.click();
    await panel.waitFor({ state: "visible", timeout: 30_000 });
    await input.waitFor({ state: "visible" });
    await input.fill("Workspace 1");
    await waitFor(async () => (await panel.innerText()).includes("Workspace 1"), "Host sidebar Search opens the actual search results");
    sidebarSearch = { available: true, opened: true, queryResults: true };
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
  }

  let editableProbe = { available: false };
  const projectFilter = page.getByTestId("overview-project-filter");
  if (await projectFilter.count() > 0 && await projectFilter.isVisible()) {
    await projectFilter.click();
    const searchInput = page.getByTestId("overview-project-filter-search");
    if (await searchInput.count() > 0 && await searchInput.isVisible()) {
      await searchInput.focus();
      await page.evaluate(() => { window.__overviewHostSearchKeys = []; });
      await page.keyboard.press(combo);
      await delay(250);
      const opened = await panel.isVisible().catch(() => false);
      if (opened) {
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
      }
      assert.equal(await page.getByTestId("overview-finder-content").count(), 0, "Ctrl/Cmd+K from an editable field never opens a plugin Finder");
      const events = await page.evaluate(() => window.__overviewHostSearchKeys);
      editableProbe = { available: true, hostOpened: opened, events };
      if (await searchInput.isVisible().catch(() => false) && await projectFilter.isVisible().catch(() => false)) {
        await projectFilter.click();
        await delay(100);
      }
    } else if (await projectFilter.isVisible().catch(() => false)) {
      await projectFilter.click();
    }
  }
  assert.equal(await page.getByTestId("overview-view-graph").isVisible(), true, "Overview Graph remains available after host search checks");
  return { platform, combo, openedFromOrdinaryControl: true, inputFocused: true, queryResults: true, keyEvents, sidebarSearch, editableProbe, pluginFinderAbsent: true };
}

/** Post-passive-gate checks on fresh Graph default, Cards, host search and exact chat. */
async function checkDefaultGraphNavigation({ page, agents, approvalServerId, output, browserRequests, projectIds, workspaces, denseWorkspace, nativeFixtureCount, denseWorkspaceExpectedAgents }) {
  await page.getByTestId("overview-screen").waitFor({ state: "visible" });
  await assertGraphDefault(page, "Post-gate fresh default Graph");
  // A page navigation requests the delayed native roster fresh. Wait for the
  // full fixture inventory before measuring readable graph node classes.
  await waitFor(async () => (await page.getByTestId("overview-scope-counts").innerText()).includes(`${nativeFixtureCount} subagents`),
    "post-gate default Graph receives full native fixture inventory");
  await waitFor(async () => await page.locator('[data-overview-kind="provider-subagent"]').count() >= 3,
    "post-gate default Graph renders visible native subagent nodes");
  await settle(page);
  const graphNavigation = await checkGraphResetAndFitAll(page, { output, label: "Post-gate default Graph" });
  const hostSearch = await checkHostSearchFromOverview(page, output);
  await assertGraphDefault(page, "Graph after host search");

  const requestsBeforeInspection = browserRequests.length;
  const serverId = approvalServerId;
  const projectDisplayId = id => `${encodeURIComponent(serverId)}:project:${encodeURIComponent(id)}`;
  const workspaceDisplayId = id => `${encodeURIComponent(serverId)}:workspace:${encodeURIComponent(id)}`;
  const agentDisplayId = id => `${encodeURIComponent(serverId)}:agent:${encodeURIComponent(id)}`;
  const projectCardLocator = page.locator('[data-testid^="overview-project-card:"]');

  await page.getByTestId("overview-view-cards").click();
  await page.getByTestId("overview-operational").waitFor({ state: "visible" });
  assert.equal(await controlSelected(page.getByTestId("overview-view-cards")), true, "Cards control is selected");
  assert.equal(await controlSelected(page.getByTestId("overview-view-graph")), false, "Graph control is not selected in Cards");
  assert.equal(await page.getByTestId("overview-canvas-host").count(), 0, "Cards does not mount Graph canvas");
  await assertRemovedOverviewControls(page, "Cards root");
  await waitFor(async () => await projectCardLocator.count() === 7, "seven project cards at Cards root");
  assert.equal(await page.locator('[data-testid="overview-task-list"]:visible').count(), 0, "Cards root is a full-width project grid without a permanent task list");
  const cardsLayout = await page.evaluate(() => {
    const functional = document.querySelector('[data-testid="overview-operational"]');
    const cards = [...document.querySelectorAll('[data-testid^="overview-project-card:"]')];
    if (!functional || !cards.length) return null;
    const rootRect = functional.getBoundingClientRect();
    const left = Math.min(...cards.map(card => card.getBoundingClientRect().left));
    const right = Math.max(...cards.map(card => card.getBoundingClientRect().right));
    const xs = new Set(cards.map(card => Math.round(card.getBoundingClientRect().left)));
    return { rootWidth: rootRect.width, cardSpan: right - left, columns: xs.size };
  });
  assert.ok(cardsLayout && cardsLayout.rootWidth > 0 && cardsLayout.cardSpan >= cardsLayout.rootWidth * 0.7,
    `Cards root uses full-width grid: ${JSON.stringify(cardsLayout)}`);
  const projectTitleFontPx = await projectCardLocator.evaluateAll((cards, names) => cards.map(card => {
    const leaves = [...card.querySelectorAll("*")].filter(element => element.children.length === 0 && (element.textContent || "").trim());
    const title = leaves.find(element => names.includes((element.textContent || "").trim()));
    return title ? parseFloat(getComputedStyle(title).fontSize) || 0 : 0;
  }), ["Projects", "Public renamed", "private", "private-web", "private-infra", "private-dev", "public-dev"]);
  assert.equal(projectTitleFontPx.length, 7);
  assert.ok(projectTitleFontPx.every(size => size >= 14), `Cards project names are 14px+: ${JSON.stringify(projectTitleFontPx)}`);

  const readProjectCards = () => projectCardLocator.evaluateAll(cards => cards.map(card => ({
    testId: card.getAttribute("data-testid"), label: card.getAttribute("aria-label"), text: card.innerText,
  })));
  const cardsBeforeFilter = await readProjectCards();
  const scopeCountsBeforeFilter = await page.getByTestId("overview-scope-counts").innerText();
  const statusTrigger = page.getByTestId("overview-status-filter");
  await statusTrigger.waitFor({ state: "visible" });
  await statusTrigger.click();
  for (const value of ["all", "errors", "needs-input", "working", "unread", "waiting"]) {
    await page.getByTestId(`overview-status-filter:${value}`).waitFor({ state: "visible" });
  }
  await page.getByTestId("overview-status-filter:errors").click();
  await delay(120);
  await settle(page);
  const cardsAfterErrors = await readProjectCards();
  assert.ok(cardsAfterErrors.length < cardsBeforeFilter.length, `Errors filter affects project cards in context: ${cardsBeforeFilter.length} -> ${cardsAfterErrors.length}`);
  assert.equal(await page.getByTestId("overview-scope-counts").innerText(), scopeCountsBeforeFilter, "Status filter does not change total counts");
  if (await page.getByTestId("overview-status-filter:all").isVisible().catch(() => false)) {
    // Choice menu may remain open after selection on some layouts.
  } else {
    await statusTrigger.click();
  }
  await page.getByTestId("overview-status-filter:all").click();
  await delay(120);
  await settle(page);
  await waitFor(async () => (await projectCardLocator.count()) === 7, "Status filter All restores seven project cards");
  assert.deepEqual(await readProjectCards(), cardsBeforeFilter, "Resetting status filter restores project cards");
  assert.equal(await page.getByTestId("overview-scope-counts").innerText(), scopeCountsBeforeFilter, "Resetting status filter preserves total counts");
  const statusEvidence = { choices: ["all", "errors", "needs-input", "working", "unread", "waiting"], filteredCards: cardsAfterErrors.length, totalUnchanged: true };

  const backBeforeViewSwitch = await page.getByTestId("overview-back").count();
  await page.getByTestId("overview-view-graph").click();
  await assertGraphDefault(page, "Graph after Cards root");
  assert.equal(await page.getByTestId("overview-back").count(), backBeforeViewSwitch, "Cards->Graph adds no history");
  await page.getByTestId("overview-view-cards").click();
  await page.getByTestId("overview-operational").waitFor({ state: "visible" });
  assert.equal(await controlSelected(page.getByTestId("overview-view-cards")), true, "Cards selected after returning");
  assert.equal(await page.getByTestId("overview-back").count(), backBeforeViewSwitch, "Graph->Cards adds no history");
  await waitFor(async () => await projectCardLocator.count() === 7, "Cards root project cards after view round-trip");

  const denseProjectCard = page.getByTestId(`overview-project-card:${projectDisplayId(projectIds[0])}`);
  await denseProjectCard.waitFor({ state: "visible" });
  await denseProjectCard.click();
  await waitFor(async () => await page.locator('[data-testid^="overview-workspace-card:"]').count() === 4, "project card drill shows four host-labelled workspace cards");
  const workspaceCards = page.locator('[data-testid^="overview-workspace-card:"]');
  const workspaceTexts = await workspaceCards.allInnerTexts();
  const workspaceLabels = await workspaceCards.evaluateAll(cards => cards.map(card => card.getAttribute("aria-label") || ""));
  assert.ok(workspaceLabels.every(label => /(?:^|\. )Host:\s*\S+/.test(label)), `Workspace card accessible labels name the owning host: ${JSON.stringify(workspaceLabels)}`);
  const workspaceContainerText = await page.getByTestId("overview-workspace-cards").innerText();
  assert.equal(await projectCardLocator.count(), 0, "Project workspace drill replaces root project cards");
  const denseWorkspaceCard = page.getByTestId(`overview-workspace-card:${workspaceDisplayId(denseWorkspace.workspaceId)}`);
  await denseWorkspaceCard.waitFor({ state: "visible" });
  await denseWorkspaceCard.click();
  await page.getByTestId("overview-task-list").waitFor({ state: "visible" });
  await waitFor(async () => await page.locator('[data-testid^="overview-agent:"]').count() > 0, "workspace contains virtualized agent rows");
  assert.equal(await page.locator('[data-testid^="overview-workspace-card:"]').count(), 0, "Workspace drill replaces workspace cards");
  assert.equal(await projectCardLocator.count(), 0, "Workspace task list has no unrelated project cards beside it");
  const taskRowLocator = page.locator('[data-testid^="overview-agent:"]');
  const taskTitleFontPx = await taskRowLocator.evaluateAll(rows => rows.map(row => {
    const leaves = [...row.querySelectorAll("*")].filter(element => element.children.length === 0 && (element.textContent || "").trim());
    const title = leaves.find(element => (element.textContent || "").trim().startsWith("Acceptance agent"))
      ?? leaves.find(element => ["600", "700", "bold"].includes(getComputedStyle(element).fontWeight));
    return title ? parseFloat(getComputedStyle(title).fontSize) || 0 : 0;
  }));
  assert.ok(taskTitleFontPx.length > 0 && taskTitleFontPx.every(size => size >= 14), `Cards task row names are 14px+: ${JSON.stringify(taskTitleFontPx)}`);
  const initialTaskText = await taskRowLocator.first().innerText();
  const hostLabelMatch = initialTaskText.match(/^Host:\s*([^·\r\n]+?)\s*(?=·|$)/m);
  assert.ok(hostLabelMatch, `Cards task rows show the owning host: ${JSON.stringify(initialTaskText)}`);
  const localHostLabel = hostLabelMatch[1].trim();
  assert.ok(workspaceLabels.some(label => label.includes(`Host: ${localHostLabel}`)), "Workspace cards name the same owning host");
  assert.ok(workspaceContainerText.includes(localHostLabel), "Workspace group heading shows the same owning host");

  const rowsBeforeFilter = await taskRowLocator.count();
  const scopeCountsInWorkspace = await page.getByTestId("overview-scope-counts").innerText();
  await page.getByTestId("overview-status-filter").click();
  await page.getByTestId("overview-status-filter:errors").click();
  await delay(120);
  await settle(page);
  const rowsAfterFilter = await page.locator('[data-testid^="overview-agent:"]').count();
  assert.ok(rowsAfterFilter < rowsBeforeFilter, `Status filter affects workspace rows in context: ${rowsBeforeFilter} -> ${rowsAfterFilter}`);
  assert.equal(await page.getByTestId("overview-scope-counts").innerText(), scopeCountsInWorkspace, "Workspace status filter leaves total counts unchanged");
  if (!(await page.getByTestId("overview-status-filter:all").isVisible().catch(() => false))) await page.getByTestId("overview-status-filter").click();
  await page.getByTestId("overview-status-filter:all").click();
  await delay(120);
  await settle(page);
  await waitFor(async () => {
    const rows = page.locator('[data-testid^="overview-agent:"]');
    const count = await rows.count();
    if (count <= rowsAfterFilter) return false;
    const operationalText = await page.getByTestId("overview-operational").innerText();
    const totalLine = `${denseWorkspaceExpectedAgents} agents`;
    if (!operationalText.split(/\r?\n/).includes(totalLine)) return false;
    return rows.evaluateAll(elements => elements.some(element => (element.innerText || "").includes("Acceptance agent 1.1")));
  }, "Workspace status filter All restores matching identities and known source total");
  const rowsAfterAll = await page.locator('[data-testid^="overview-agent:"]').count();

  const firstTask = page.locator('[data-testid^="overview-agent:"]').first();
  const firstTaskId = await firstTask.getAttribute("id");
  assert.ok(firstTaskId?.startsWith("overview-agent-"), "Cards task row exposes stable focus ID");
  await firstTask.focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("overview-inspector").waitFor({ state: "visible" });
  await waitFor(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid") === "overview-details-close"),
    "Cards inspector Enter opens with Close focused");
  if (output) await page.screenshot({ path: path.join(output, "default-cards-inspector-keyboard.png") });
  await page.keyboard.press("Escape");
  await page.getByTestId("overview-inspector").waitFor({ state: "hidden" });
  await waitFor(() => page.evaluate(id => document.activeElement?.id === id, firstTaskId),
    "Cards inspector Escape returns focus to originating task row");

  const namedAgent = agents[0];
  assert.ok(namedAgent.workspaceId, "Cards named agent has a real workspace");
  const namedAgentId = agentDisplayId(namedAgent.id);
  const namedRow = page.getByTestId(`overview-agent:${namedAgentId}`);
  await namedRow.waitFor({ state: "visible" });
  await namedRow.click();
  await page.getByTestId("overview-inspector").waitFor({ state: "visible" });
  const inspectorText = await page.getByTestId("overview-inspector").innerText();
  assert.ok(inspectorText.includes("Acceptance agent 1.1"), "Actual task row reveals the named agent in the inspector");
  const openChat = page.getByTestId("overview-open-chat");
  await openChat.waitFor({ state: "visible" });
  const openChatLabel = await openChat.getAttribute("aria-label");
  assert.equal(openChatLabel, `Open chat on ${localHostLabel}`, "Cards Inspector Open chat names the owning host");
  const inspectionRequests = browserRequests.slice(requestsBeforeInspection);
  assert.deepEqual(inspectionRequests.filter(type => inspectionMutationPattern.test(type)), [],
    "Graph/Cards inspection, filters and representation switches do not mutate Overview data");

  const backBeforeSelectionSwitch = await page.getByTestId("overview-back").count();
  await page.getByTestId("overview-view-graph").click();
  await assertGraphDefault(page, "Graph preserving Cards selection");
  assert.equal(await page.getByTestId("overview-back").count(), backBeforeSelectionSwitch, "Switching selected workspace to Graph adds no history");
  await page.getByTestId("overview-selection").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("overview-selection").innerText()).includes("Acceptance agent 1.1"), "Graph preserves Cards selected agent");
  await page.getByTestId("overview-view-cards").click();
  await page.getByTestId("overview-operational").waitFor({ state: "visible" });
  assert.equal(await controlSelected(page.getByTestId("overview-view-cards")), true, "Cards selected after Graph round-trip");
  assert.equal(await page.getByTestId("overview-back").count(), backBeforeSelectionSwitch, "Switching selection back to Cards adds no history");
  await page.getByTestId("overview-task-list").waitFor({ state: "visible" });
  await page.getByTestId("overview-inspector").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("overview-inspector").innerText()).includes("Acceptance agent 1.1"), "Cards preserves workspace scope and inspector selection");
  assert.equal(await page.locator('[data-testid^="overview-agent:"]:visible').count() > 0, true, "Cards workspace task list remains visible after view round-trip");

  const projectsReturn = page.getByTestId("overview-projects");
  await projectsReturn.waitFor({ state: "visible" });
  await projectsReturn.click();
  await waitFor(async () => await projectCardLocator.count() === 7, "overview-projects returns to all-project grid");
  await page.getByTestId("overview-task-list").waitFor({ state: "hidden" }).catch(() => {});
  assert.equal(await page.locator('[data-testid="overview-task-list"]:visible').count(), 0, "overview-projects leaves the task list");
  assert.equal(await page.locator('[data-testid^="overview-workspace-card:"]').count(), 0, "overview-projects closes workspace scope");
  if (output) await page.screenshot({ path: path.join(output, "default-cards.png") });

  await denseProjectCard.waitFor({ state: "visible" });
  await denseProjectCard.click();
  await denseWorkspaceCard.waitFor({ state: "visible" });
  await denseWorkspaceCard.click();
  await page.getByTestId("overview-task-list").waitFor({ state: "visible" });
  await namedRow.waitFor({ state: "visible" });
  await namedRow.click();
  await page.getByTestId("overview-inspector").waitFor({ state: "visible" });
  await page.getByTestId("overview-open-chat").waitFor({ state: "visible" });
  const requestsBeforeChat = browserRequests.length;
  await page.getByTestId("overview-open-chat").click();
  await page.waitForURL(url => url.pathname.includes(`/h/${approvalServerId}/`)
    && decodeURIComponent(url.pathname).includes(`/workspace/${namedAgent.workspaceId}`));
  const openChatUrl = page.url();
  assert.ok(!browserRequests.slice(requestsBeforeChat).some(type => /(?:clear_attention|project\.grouping\.set\.request)/.test(type)),
    "Cards Open chat does not clear attention or change grouping");
  const evidence = {
    graph: graphNavigation, hostSearch,
    cards: {
      rootCards: 7, projectTitleFontPx, layout: cardsLayout, statusFilter: statusEvidence,
      workspaceCards: workspaceTexts, workspaceLabels, taskRows: taskTitleFontPx.length, taskTitleFontPx,
      hostLabel: localHostLabel, rowsBeforeFilter, rowsAfterFilter, rowsAfterAll,
      wideInspectorKeyboard: { rowId: firstTaskId, enterOpened: true, closeFocused: true, escapeReturnedToRow: true },
      namedAgentId, inspectorOpenChatLabel: openChatLabel, openChatUrl,
      scopePreservedAcrossViews: true, selectionPreservedAcrossViews: true, noHistoryOnViewChanges: true,
      allProjectsReturn: true,
    },
    attentionAndGroupingPreserved: true,
  };
  if (output) fs.writeFileSync(path.join(output, "default-overview-navigation.json"), JSON.stringify(evidence, null, 2));
  return evidence;
}

// Exercise the supported configuration and revision APIs against this run's
// disposable daemon. Removing a plugin is deliberately avoided: the host's
// remove operation also deletes its settings directory.
async function checkRollbackCoexistence({ client, page, state, payload, baseline, waitFor, output }) {
  assert.ok(fs.statSync(baseline).isDirectory(), "Rollback input is a prepared plugin directory");
  const prior = readPluginIdentity(baseline);
  const read = id => client.invokePluginRpc("overview", `settings.${id}.read`, {});
  const write = (id, revision, values) => client.invokePluginRpc("overview", `settings.${id}.write`, { revision, values });
  const appearance = await read("appearance");
  assert.equal(appearance.status, "ready");
  const savedAppearance = await write("appearance", appearance.revision, { ...appearance.values, theme: "dark", background: "static" });
  assert.equal(savedAppearance.status, "saved");
  const appearanceFile = path.join(state, "plugin-settings", "overview", "appearance.json");
  const visibilityFile = path.join(state, "plugin-settings", "overview", "visibility.json");
  const beforeAppearance = fs.readFileSync(appearanceFile);
  const beforeVisibility = fs.readFileSync(visibilityFile);
  const select = async directory => {
    await client.patchDaemonConfig({ plugins: { overview: { source: "directory", path: directory, enabled: true } } });
    const item = await client.reloadPlugin("overview");
    assert.equal(item.status, "running");
    assert.equal(item.path, directory);
    assert.ok((await client.getPluginCatalog()).some(entry => entry.id === "overview" && entry.clientBundle), "Selected plugin publishes its client bundle");
  };
  const reloadAndOpenOverview = async label => {
    await page.reload();
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-execution-approval"]')
      || [...document.querySelectorAll('[role="button"]')].some(element =>
        (element.getAttribute("aria-label") || element.textContent || "").trim() === "Overview"), null, { timeout: 30_000 });
    const sheet = page.getByTestId("plugin-execution-approval");
    if (await sheet.isVisible().catch(() => false)) {
      const text = await sheet.innerText();
      assert.match(text, /changed plugin code/i, `${label}: changed source requires explicit approval`);
      await sheet.getByRole("button", { name: "Allow", exact: true }).click();
      await sheet.waitFor({ state: "hidden", timeout: 30_000 });
    }
    await page.getByRole("button", { name: "Overview", exact: true }).click();
  };
  await select(baseline);
  assert.deepEqual(fs.readFileSync(appearanceFile), beforeAppearance, "Prior plugin preserves unrelated appearance bytes");
  assert.deepEqual(fs.readFileSync(visibilityFile), beforeVisibility, "Prior plugin preserves the unknown visibility document");
  assert.deepEqual((await read("appearance")).values, savedAppearance.values, "Prior plugin can read the saved appearance");
  await reloadAndOpenOverview("rollback predecessor");
  // React Navigation can retain an offscreen prior route. Verify exactly one
  // visible surface and scope the rollback checks to that actual surface.
  const priorScreen = page.locator('[data-testid="overview-screen"]:visible');
  await waitFor(async () => await priorScreen.count() === 1, "one visible prior Overview surface");
  const priorOldSwitch = await priorScreen.getByTestId("overview-view-switch").count();
  const priorReadable = await priorScreen.getByTestId("overview-operational").count() > 0;
  assert.equal(await priorScreen.getByTestId("overview-view-graph").count(), 0, "Prior plugin has no direct Graph control");
  assert.equal(await priorScreen.getByTestId("overview-view-cards").count(), 0, "Prior plugin has no direct Cards control");
  let priorSurface;
  if (priorOldSwitch > 0) {
    assert.equal(priorReadable, true, "0.14 predecessor defaults to readable Overview with the old view switch");
    await priorScreen.getByTestId("overview-view-switch").waitFor({ state: "visible" });
    assert.equal(await priorScreen.getByTestId("overview-view-switch").getAttribute("aria-label"), "Switch to Spatial view", "Predecessor old switch identifies readable default");
    assert.equal(await priorScreen.getByTestId("overview-canvas-host").count(), 0, "Predecessor readable default does not mount canvas");
    await waitFor(async () => await priorScreen.locator('[data-testid^="overview-project-card:"]').count() >= 7,
      "predecessor readable project cards");
    await waitFor(async () => await priorScreen.locator('[data-testid^="overview-agent:"]').count() > 0,
      "predecessor readable task rows");
    priorSurface = "readable-default-old-switch";
  } else {
    await priorScreen.getByTestId("overview-canvas-host").locator("canvas").waitFor({ state: "visible" });
    assert.equal(priorReadable, false, "Legacy predecessor defaults to Spatial graph");
    priorSurface = "legacy-spatial";
  }
  assert.equal(await priorScreen.getByTestId("overview-visibility").count(), 0, "Prior plugin has no removed visibility control");
  await page.screenshot({ path: path.join(output, "rollback-prior.png") });
  await select(payload);
  assert.deepEqual(fs.readFileSync(appearanceFile), beforeAppearance, "Candidate reselection preserves appearance bytes");
  assert.deepEqual(fs.readFileSync(visibilityFile), beforeVisibility, "Candidate reselection preserves visibility bytes");
  assert.deepEqual((await read("appearance")).values, savedAppearance.values);
  await reloadAndOpenOverview("rollback candidate");
  const candidateScreen = page.locator('[data-testid="overview-screen"]:visible');
  await waitFor(async () => await candidateScreen.count() === 1, "one visible candidate Overview surface");
  await assertGraphDefault(candidateScreen, "Rollback candidate default Graph");
  assert.equal(await candidateScreen.getByTestId("overview-view-switch").count(), 0, "Candidate removes old view switch");
  await candidateScreen.getByTestId("overview-view-cards").click();
  await candidateScreen.getByTestId("overview-operational").waitFor({ state: "visible" });
  const candidateProjectCards = candidateScreen.locator('[data-testid^="overview-project-card:"]');
  await waitFor(async () => await candidateProjectCards.count() >= 7,
    "candidate Cards project grid after reselection");
  assert.equal(await candidateScreen.locator('[data-testid="overview-task-list"]:visible').count(), 0,
    "candidate Cards root has no global task list after reselection");
  assert.equal(await candidateScreen.locator('[data-testid^="overview-agent:"]:visible').count(), 0,
    "candidate Cards root has no global agent rows after reselection");
  await page.screenshot({ path: path.join(output, "rollback-candidate-readable.png") });
  // New Cards keeps the full-width project grid at root; drill one project and
  // workspace to confirm restored rows remain reachable after rollback.
  await candidateProjectCards.filter({ hasText: "Projects" }).first().click();
  await candidateScreen.getByTestId("overview-workspace-cards").waitFor({ state: "visible" });
  await waitFor(async () => await candidateScreen.locator('[data-testid^="overview-workspace-card:"]').count() > 0,
    "candidate Cards workspace cards after reselection");
  await candidateScreen.locator('[data-testid^="overview-workspace-card:"]').first().click();
  await candidateScreen.getByTestId("overview-task-list").waitFor({ state: "visible" });
  await waitFor(async () => await candidateScreen.locator('[data-testid^="overview-agent:"]').count() > 0,
    "candidate Cards task rows after reselection");
  await page.screenshot({ path: path.join(output, "rollback-candidate-workspace.png") });
  await ensureGraph(candidateScreen, "rollback candidate Graph");
  assert.equal(await candidateScreen.getByTestId("overview-visibility").count(), 0, "Candidate does not expose the removed visibility control");
  await page.screenshot({ path: path.join(output, "rollback-candidate-graph.png") });
  return { prior, appearance: savedAppearance.values,
    appearanceSha256: createHash("sha256").update(beforeAppearance).digest("hex"),
    visibilitySha256: createHash("sha256").update(beforeVisibility).digest("hex"),
    featureSwitch: { predecessor: priorSurface, candidate: "graph-default-direct-controls" }, candidateDefaultGraph: true };
}

async function assistantMessageText(message) {
  return message.evaluate(element => {
    const clone = element.cloneNode(true);
    clone.querySelectorAll('[data-testid="assistant-message-footer"]').forEach(node => node.remove());
    return clone.textContent || "";
  });
}

async function checkArchiveRefit({ page, client, overviewUrl, workspaceId, agents, workspaces, projectIds, approvalServerId, nativeCounts, nativeParents, nativeRosterState, operations, output }) {
  await page.goto(overviewUrl);
  await page.getByTestId("overview-screen").waitFor({ state: "visible" });
  await ensureGraph(page, "archive continuity Graph");
  await page.locator('[data-overview-camera="reset"]').click();
  await settle(page);
  const representedNative = () => page.locator('[data-overview-kind]').evaluateAll(nodes =>
    new Set(nodes.flatMap(node => node.dataset.overviewKind === "provider-subagent" ? [node.dataset.overviewId]
      : node.dataset.overviewKind === "completed-group" ? JSON.parse(node.dataset.overviewMembers || "[]") : [])).size);
  await waitFor(async () => await representedNative() === nativeCounts.before, "native inventory before archive");
  const moving = await page.getByTestId("overview-motion").getAttribute("aria-label") === "Pause animation";
  if (moving) await page.getByTestId("overview-motion").click();
  await delay(250);
  const serverId = approvalServerId || client.getLastServerInfoMessage().serverId;
  const survivor = agents.at(-1);
  assert.ok(survivor.workspaceId, "Archive survivor has a real workspace");
  const survivorWorkspace = workspaces.find(workspace => workspace.workspaceId === survivor.workspaceId);
  assert.ok(survivorWorkspace, "Archive survivor workspace belongs to the fixture");
  const survivorWorkspaceDisplayId = `${encodeURIComponent(serverId)}:workspace:${encodeURIComponent(survivor.workspaceId)}`;
  const survivorProjectDisplayId = `${encodeURIComponent(serverId)}:project:${encodeURIComponent(projectIds[survivorWorkspace.project])}`;
  const survivorId = `${encodeURIComponent(serverId)}:agent:${encodeURIComponent(survivor.id)}`;
  const archivedWorkspaceId = `${encodeURIComponent(serverId)}:workspace:${encodeURIComponent(workspaceId)}`;
  const archivedAgents = agents.filter(agent => agent.workspaceId === workspaceId);
  assert.ok(archivedAgents.length > 0, "Archived workspace owns managed agents");
  const archivedAgentRawIds = archivedAgents.map(agent => agent.id);
  const archivedNativeParentIds = archivedAgentRawIds.filter(id => nativeParents.has(id));
  const archivedAgentDisplayIds = archivedAgents.map(agent => `${encodeURIComponent(serverId)}:agent:${encodeURIComponent(agent.id)}`);

  // Navigate through the real Cards workspace rows, then return to Graph with
  // scope and selection preserved for the archive camera check.
  await ensureCards(page, "archive survivor navigation");
  await waitFor(async () => await page.locator('[data-testid^="overview-project-card:"]').count() === 7, "project cards before archive navigation");
  const survivorProjectCard = page.getByTestId(`overview-project-card:${survivorProjectDisplayId}`);
  await survivorProjectCard.waitFor({ state: "visible" });
  await survivorProjectCard.click();
  const survivorWorkspaceCard = page.getByTestId(`overview-workspace-card:${survivorWorkspaceDisplayId}`);
  await survivorWorkspaceCard.waitFor({ state: "visible" });
  await survivorWorkspaceCard.click();
  await page.getByTestId("overview-task-list").waitFor({ state: "visible" });
  const survivorRow = page.getByTestId(`overview-agent:${survivorId}`);
  await survivorRow.waitFor({ state: "visible" });
  await survivorRow.click();
  await page.getByTestId("overview-inspector").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("overview-inspector").innerText()).includes(survivor.title), "Cards inspector selects the archive survivor");
  await ensureGraph(page, "archive survivor Graph");
  await waitFor(async () => await representedNative() === nativeCounts.before, "native inventory represented before archive in Graph");
  await page.getByTestId("overview-selection").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("overview-selection").innerText()).includes(survivor.title), "Graph preserves the Cards survivor selection");
  const canvas = await page.getByTestId("overview-canvas-host").locator("canvas").elementHandle();
  const survivorNode = page.locator(`[data-overview-id="${survivorId}"]`);
  await survivorNode.waitFor({ state: "attached" });
  const nodeSize = () => survivorNode.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  const beforeSize = await nodeSize();
  await page.locator('[data-overview-camera="zoom-in"]').click();
  await delay(120);
  await settle(page);
  const zoomedSize = await nodeSize();
  assert.ok(Math.abs(zoomedSize.width - beforeSize.width) > 0.1 || Math.abs(zoomedSize.height - beforeSize.height) > 0.1,
    "Explicit camera zoom changes survivor scale before archive");
  await page.screenshot({ path: path.join(output, "archive-before.png") });
  const wakeupsBeforeArchive = operations().filter(op => ["newSession", "loadSession"].includes(op)).length;

  await client.archiveWorkspace(workspaceId);
  await waitFor(async () => await page.locator('[data-overview-kind="workspace"]').count() === 13
    && await page.locator('[data-overview-kind="agent"]').count() === 14, "authoritative workspace archive disappears without reload");
  await waitFor(async () => await representedNative() === nativeCounts.after, "surviving native inventory after archive");
  await delay(200);
  await settle(page);
  assert.ok(await canvas.evaluate(element => element.isConnected
    && element === document.querySelector('[data-testid="overview-canvas-host"] canvas')), "Archive preserves the renderer canvas");
  assert.equal(await page.locator(`[data-overview-id="${archivedWorkspaceId}"]`).count(), 0, "Archived workspace no longer has a graph node");
  assert.equal(await survivorNode.count(), 1, "Surviving agent identity remains in the graph");
  assert.ok((await survivorNode.getAttribute("aria-label") || "").includes("Acceptance agent"), "Surviving node keeps its identity label");
  await page.getByTestId("overview-selection").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("overview-selection").innerText()).includes(survivor.title), "The surviving agent stays selected after archive");
  const afterSize = await nodeSize();
  assert.ok(Math.abs(afterSize.width - zoomedSize.width) <= 0.5 && Math.abs(afterSize.height - zoomedSize.height) <= 0.5,
    `Archive preserves readable camera zoom instead of auto-enlarging: ${JSON.stringify({ zoomedSize, afterSize })}`);
  await page.screenshot({ path: path.join(output, "archive-refit.png") });

  nativeRosterState.lastAvailability.clear();
  await client.undoWorkspaceArchive(workspaceId);
  await waitFor(async () => await page.locator('[data-overview-kind="workspace"]').count() === 14
    && await page.locator('[data-overview-kind="agent"]').count() === 18, "workspace Undo restores its managed agents");
  await page.locator(`[data-overview-kind="workspace"][data-overview-id="${archivedWorkspaceId}"]`).waitFor({ state: "attached", timeout: 10_000 })
    .catch(() => {});
  assert.equal(await page.locator(`[data-overview-kind="workspace"][data-overview-id="${archivedWorkspaceId}"]`).count(), 1,
    "workspace Undo restores the archived workspace identity");
  for (const displayId of archivedAgentDisplayIds) {
    assert.equal(await page.locator(`[data-overview-kind="agent"][data-overview-id="${displayId}"]`).count(), 1,
      `workspace Undo restores managed agent identity ${displayId}`);
  }
  // Host passive rosters may become non-resident after authoritative parent
  // removal and restore. Wait for the post-Undo host response, then expect
  // graph representation to match the host availability rather than assuming
  // the pre-archive resident inventory is still guaranteed.
  await waitFor(() => archivedNativeParentIds.every(id => nativeRosterState.lastAvailability.has(id)),
    "host fixture reports restored parent roster availability after Undo");
  const restoredRosterAvailability = Object.fromEntries(archivedNativeParentIds.map(id => [id, nativeRosterState.lastAvailability.get(id)]));
  const expectedRestoredNative = nativeCounts.after + archivedNativeParentIds
    .filter(id => restoredRosterAvailability[id] === "resident")
    .reduce((sum, id) => sum + (nativeParents.get(id) ?? 0), 0);
  await waitFor(async () => await representedNative() === expectedRestoredNative,
    `graph represents restored native inventory matching host availability (${JSON.stringify(restoredRosterAvailability)})`);
  const restoredNativeCount = await representedNative();
  assert.equal(operations().filter(op => ["newSession", "loadSession"].includes(op)).length, wakeupsBeforeArchive,
    "Archive and workspace Undo cause no provider wakeup");
  await delay(200);
  await settle(page);
  assert.ok(await canvas.evaluate(element => element.isConnected
    && element === document.querySelector('[data-testid="overview-canvas-host"] canvas')), "Undo keeps the same renderer canvas");
  await page.getByTestId("overview-selection").waitFor({ state: "visible" });
  assert.ok((await page.getByTestId("overview-selection").innerText()).includes(survivor.title), "Undo preserves the surviving selection");
  const undoneSize = await nodeSize();
  assert.ok(Math.abs(undoneSize.width - zoomedSize.width) <= 0.5 && Math.abs(undoneSize.height - zoomedSize.height) <= 0.5,
    `Undo preserves readable camera zoom: ${JSON.stringify({ zoomedSize, undoneSize })}`);
  if (moving) await page.getByTestId("overview-motion").click();
  const evidence = {
    survivorId, workspaceId, archivedWorkspaceId, nativeCounts,
    restoredIdentities: { workspace: archivedWorkspaceId, managedAgents: archivedAgentDisplayIds },
    nativeRoster: {
      seededRestoredParentIds: archivedNativeParentIds,
      restoredAvailability: restoredRosterAvailability,
      restoredRepresentedNative: restoredNativeCount,
      expectedRestoredNative,
      allRestoredParentsNotResident: archivedNativeParentIds.every(id => restoredRosterAvailability[id] === "not_resident"),
      fullPreArchiveInventoryRestored: restoredNativeCount === nativeCounts.before,
    },
    noProviderWakeup: true,
    camera: { beforeSize, zoomedSize, afterSize, undoneSize, zoomPreserved: true },
    canvasPreserved: true, selectionPreserved: true, identityPreserved: true,
    archivedRemoved: true, noAutomaticEnlarge: true, undo: true,
  };
  fs.writeFileSync(path.join(output, "archive-refit-evidence.json"), JSON.stringify(evidence, null, 2));
  return evidence;
}

function copySourceCheckout(destination) {
  fs.mkdirSync(destination, { recursive: true });
  const packageMetadata = JSON.parse(fs.readFileSync("/plugin-source/package.json", "utf8"));
  assert.ok(!Object.hasOwn(packageMetadata.dependencies ?? {}, "d3-hierarchy"), "0.15 candidate no longer depends on d3-hierarchy");
  for (const name of ["package.json", "package-lock.json", "paseo-plugin.json", "index.client.tsx", "index.server.ts", "client", "server", "shared", "OVERVIEW.md"])
    fs.cpSync(path.join("/plugin-source", name), path.join(destination, name), { recursive: true });
  for (const name of ["three", "@floating-ui"])
    fs.cpSync(path.join("/plugin-source/node_modules", name), path.join(destination, "node_modules", name), { recursive: true });
}

function readPluginIdentity(pluginDir) {
  const manifestPath = path.join(pluginDir, "paseo-plugin.json");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Overview plugin needs a readable paseo-plugin.json: ${manifestPath}`, { cause: error });
  }
  assert.equal(manifest?.id, "overview", "Overview plugin manifest must declare id overview");
  assert.ok(typeof manifest?.name === "string" && manifest.name.trim().length > 0, "Overview plugin manifest must declare a name");
  let version = null;
  const packageJsonPath = path.join(pluginDir, "package.json");
  if (fs.existsSync(packageJsonPath)) {
    const metadata = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    if (typeof metadata?.version === "string" && metadata.version.length > 0) version = metadata.version;
  }
  return { id: manifest.id, name: manifest.name, version };
}

// Decode actual compositor screenshots in the isolated browser, avoiding a new PNG
// dependency and any private product debug interface. The initial empty graph
// isolates grid pixels from foreground heartbeat/pulse animation.
async function packagedGridPixels(page, key) {
  const target = page.getByTestId("overview-canvas-host").locator("canvas");
  const bounds = await target.boundingBox();
  // The canvas clip includes HTML overlays. Exclude the readable empty-state
  // label and camera controls so Background Off measures the room, not UI.
  const excluded = [];
  const emptyLabel = await page.getByText("Your projects will appear here", { exact: true }).boundingBox();
  if (emptyLabel) excluded.push({ x: emptyLabel.x - 2, y: emptyLabel.y - 2, width: emptyLabel.width + 4, height: emptyLabel.height + 4 });
  for (const control of await page.locator("[data-overview-camera]").all()) {
    const box = await control.boundingBox();
    if (box) excluded.push({ x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 24 });
  }
  const screenshot = await target.screenshot();
  return page.evaluate(async ({ encoded, key, bounds, excluded }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${encoded}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const captures = window.overviewAcceptancePixels ??= new Map();
    const previous = captures.get(key);
    const frequencies = new Map();
    for (let index = 0; index < pixels.length; index += 16) {
      const rgb = `${pixels[index]},${pixels[index + 1]},${pixels[index + 2]}`;
      frequencies.set(rgb, (frequencies.get(rgb) ?? 0) + 1);
    }
    const base = [...frequencies].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
    let structurePixels = 0, changedPixels = 0, strongChangedPixels = 0, maximumDelta = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const x = (index / 4 % canvas.width) * bounds.width / canvas.width + bounds.x;
      const y = Math.floor(index / 4 / canvas.width) * bounds.height / canvas.height + bounds.y;
      if (excluded.some(rect => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height)) continue;
      if (Math.max(Math.abs(pixels[index] - base[0]), Math.abs(pixels[index + 1] - base[1]), Math.abs(pixels[index + 2] - base[2])) > 4) structurePixels++;
      if (previous?.length === pixels.length) {
        const delta = Math.max(Math.abs(pixels[index] - previous[index]), Math.abs(pixels[index + 1] - previous[index + 1]), Math.abs(pixels[index + 2] - previous[index + 2]));
        maximumDelta = Math.max(maximumDelta, delta);
        if (delta > 3) changedPixels++;
        if (delta > 18) strongChangedPixels++;
      }
    }
    captures.set(key, pixels);
    return { width: canvas.width, height: canvas.height, base, structurePixels, changedPixels, strongChangedPixels, maximumDelta };
  }, { encoded: screenshot.toString("base64"), key, bounds, excluded });
}

async function run() {
  if (process.env.OVERVIEW_TEST_ARTIFACT || process.env.OVERVIEW_TEST_ARTIFACT_DIR) {
    throw new Error("OVERVIEW_TEST_ARTIFACT/OVERVIEW_TEST_ARTIFACT_DIR are no longer supported. Set OVERVIEW_TEST_PLUGIN_DIR to a prepared plugin directory, or omit it to test /plugin-source.");
  }
  const expectation = readExpectation(process.env);
  const packageFile = process.env.OVERVIEW_TEST_PACKAGE_FILE;
  assert.ok(packageFile, "Acceptance requires the exact package file for both plugin input origins");
  const packageSha256 = await sha256(packageFile);
  assert.equal(packageSha256, expectation.packageSha256, "Tested package SHA256 differs from the explicit acceptance expectation");
  const { chromium } = require("/fork/node_modules/playwright");
  const { WebSocket } = require("/fork/node_modules/ws");
  const packageRoot = process.env.OVERVIEW_TEST_PACKAGE_ROOT || "/package";
  const preparedPluginDir = process.env.OVERVIEW_TEST_PLUGIN_DIR;
  if (process.env.OVERVIEW_EXPECT_ROLLBACK === "required") {
    assert.ok(process.env.OVERVIEW_TEST_ROLLBACK_PLUGIN_DIR, "Required rollback coexistence needs the prior prepared plugin directory");
  } else if (process.env.OVERVIEW_EXPECT_ROLLBACK !== undefined) {
    throw new Error("OVERVIEW_EXPECT_ROLLBACK, when set, must be required");
  }
  const output = fs.mkdtempSync("/out/run-");
  const state = path.join(output, "state");
  fs.mkdirSync(state, { mode: 0o700 });
  const appearanceFile = path.join(state, "plugin-settings", "overview", "appearance.json");
  // Simulate a document left by the rejected visibility feature. It must not
  // affect grouping, be loaded as a dependency, or be silently removed.
  const obsoleteVisibilityFile = path.join(state, "plugin-settings", "overview", "visibility.json");
  const obsoleteVisibilityBytes = Buffer.from('{"version":1,"values":{"mode":"all"},"opaque":"keep"}\n');
  fs.mkdirSync(path.dirname(obsoleteVisibilityFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(obsoleteVisibilityFile, obsoleteVisibilityBytes);
  const listen = `127.0.0.1:${await freePort()}`;
  fs.writeFileSync(path.join(state, "config.json"), JSON.stringify({
    version: 1, daemon: { listen, relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
    features: { webUi: { enabled: true }, dictation: { enabled: false }, voiceMode: { enabled: false } }, pluginsEnabled: true,
    agents: { providers: { "overview-test": { extends: "acp", label: "Overview acceptance provider", command: [process.execPath, path.join(__dirname, "provider.mjs")], env: { OVERVIEW_TEST_PROVIDER_LOG: path.join(output, "provider-operations.jsonl") } } } },
  }, null, 2));
  const pluginSource = preparedPluginDir || "/plugin-source";
  assert.ok(fs.existsSync(pluginSource) && fs.statSync(pluginSource).isDirectory(), `Overview plugin source is not a directory: ${pluginSource}`);
  const plugin = readPluginIdentity(pluginSource);
  assert.equal(plugin.version, "0.15.0", "Prepared candidate identifies as 0.15.0");
  const candidatePackage = JSON.parse(fs.readFileSync(path.join(pluginSource, "package.json"), "utf8"));
  assert.ok(!Object.hasOwn(candidatePackage.dependencies ?? {}, "d3-hierarchy"), "0.15 candidate removes the d3-hierarchy dependency");
  const identity = {
    origin: preparedPluginDir ? "prepared-plugin-directory" : "source-checkout",
    plugin,
    packageSha256,
  };
  const payload = path.join(output, "overview-payload");
  if (preparedPluginDir) fs.cpSync(pluginSource, payload, { recursive: true });
  else copySourceCheckout(payload);
  const cli = path.join(packageRoot, "opt/Paseo/resources/bin/paseo");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PASEO_")));
  env.PASEO_HOME = state;
  env.PASEO_LISTEN = listen;
  const daemon = spawn(cli, ["daemon", "run", "--home", state], { env, stdio: ["ignore", "pipe", "pipe"] });
  const log = fs.createWriteStream(path.join(output, "daemon.log"));
  daemon.stdout.pipe(log, { end: false });
  daemon.stderr.pipe(log, { end: false });
  let browser;
  let client;
  let page;
  const pageErrors = [];
  const consoleErrors = [];
  const expectedOfflineErrors = [];
  let expectedOfflineError = null;
  const onRemoteShutdown = remotePort => {
    expectedOfflineError = `WebSocket connection to 'ws://localhost:${remotePort}/ws' failed: Error in connection establishment: net::ERR_CONNECTION_REFUSED`;
  };
  const browserRequests = [];
  const received = [];
  const liveRows = [];
  let defaultOverview = null;
  let defaultNavigation = null;
  let inspectionSettingsBaseline = null;
  try {
    await waitFor(async () => {
      if (daemon.exitCode !== null) throw new Error(`Packaged daemon exited with ${daemon.exitCode}`);
      const response = await fetch(`http://${listen}/`);
      return response.status === 200;
    }, "packaged web UI");
    const { DaemonClient } = await import("/fork/packages/client/dist/daemon-client.js");
    client = new DaemonClient({ url: `ws://${listen}/ws`, clientId: "overview-packaged-acceptance", webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
    await client.connect();
    const status = await client.getDaemonStatus();
    assert.equal(status.version, expectation.runtimeVersion, "Connected daemon version differs from the explicit acceptance expectation");
    const installed = await client.installDirectoryPlugin(payload);
    assert.equal(installed.id, "overview");
    assert.equal(installed.status, "running");
    const catalog = await client.getPluginCatalog();
    assert.ok(catalog.some(plugin => plugin.id === "overview" && plugin.clientBundle));
    assert.deepEqual(fs.readFileSync(obsoleteVisibilityFile), obsoleteVisibilityBytes, "Plugin installation leaves the obsolete document untouched");
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("console", message => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (expectedOfflineError !== null && text === expectedOfflineError) expectedOfflineErrors.push(text);
      else consoleErrors.push(text);
    });
    page.on("websocket", socket => {
      console.log(`Browser WebSocket: ${socket.url()}`);
      socket.on("framesent", frame => {
        try { const packet = JSON.parse(String(frame.payload)); browserRequests.push(packet.message?.type ?? packet.type ?? "unknown"); } catch {}
      });
      socket.on("framereceived", frame => {
        const raw = String(frame.payload);
        if (!raw.includes("project.update") && !raw.includes("plugin.rpc.invoke.response") && !raw.includes("project.list.response") && !raw.includes("agent.provider_subagents.snapshot.response")) return;
        try { received.push(JSON.parse(JSON.stringify(JSON.parse(raw), (_, value) => typeof value === "string" && value.length > 220 ? `<${value.length} characters>` : value))); } catch {}
      });
    });
    const rosterRequests = new Map();
    const timelineSubscriptions = [];
    let socketGeneration = 0;
    let nativeParent = null;
    const nativeParents = new Map();
    const nativeActivity = new Map();
    const nativeRosterState = { lastAvailability: new Map(), events: [] };
    let proxiedPages = 0;
    const binaryFrames = { toServer: 0, toBrowser: 0 };
    await page.routeWebSocket(() => true, routed => {
      const generation = ++socketGeneration;
      console.log("Intercepting isolated browser WebSocket");
      const upstream = routed.connectToServer();
      routed.onMessage(raw => {
        if (typeof raw !== "string") { binaryFrames.toServer++; upstream.send(raw); return; }
        const packet = JSON.parse(String(raw));
        const message = packet.message || packet;
        if (message.type === "fetch_agents_request" || message.type === "fetch_workspaces_request") {
          message.page = { ...(message.page || {}), limit: 5 };
          proxiedPages++;
        }
        if (message.type === "agent.provider_subagents.snapshot.request") rosterRequests.set(message.requestId, message.parentAgentId);
        if (message.type === "agent.timeline.set_subscription.request") timelineSubscriptions.push({ generation, direction: "request", message });
        upstream.send(JSON.stringify(packet));
      });
      upstream.onMessage(async raw => {
        if (typeof raw !== "string") { binaryFrames.toBrowser++; routed.send(raw); return; }
        const packet = JSON.parse(String(raw));
        const message = packet.message || packet;
        if (message.type === "agent_stream") liveRows.push(message);
        if (message.type === "agent.timeline.set_subscription.response") timelineSubscriptions.push({ generation, direction: "response", message });
        if (message.type === "agent.provider_subagents.snapshot.response" && nativeParents.has(rosterRequests.get(message.payload.requestId))) {
          const snapshot = message.payload;
          rosterRequests.delete(message.payload.requestId);
          nativeRosterState.lastAvailability.set(snapshot.parentAgentId, snapshot.availability);
          nativeRosterState.events.push({ parentAgentId: snapshot.parentAgentId, availability: snapshot.availability, hasError: Boolean(snapshot.error), at: Date.now() });
          // The real public per-host passive read executes before this dense fixture is substituted.
          // Preserve host availability: after archive/Undo the host may legitimately report not_resident.
          snapshot.subagents = Array.from({ length: nativeParents.get(snapshot.parentAgentId) }, (_, index) => ({
            id: `fixture-native-${String(index).padStart(3, "0")}`, parentAgentId: snapshot.parentAgentId,
            parentSubagentId: null,
            provider: "overview-test", title: `Inspect subsystem ${index + 1}`, description: `Sanitised native child ${index + 1}`,
            status: nativeActivity.get(`${snapshot.parentAgentId}:${index}`) ?? "completed", subtitle: null,
            createdAt: "2026-01-01T00:00:00.000Z", updatedAt: new Date().toISOString(), toolCallId: `fixture-tool-${index}`,
          }));
          await delay(1400);
        }
        try { routed.send(JSON.stringify(packet)); } catch {}
      });
    });
    await page.addInitScript(() => localStorage.setItem("@paseo:onboarding", JSON.stringify({ completedAt: "1970-01-01" })));
    await page.addInitScript(() => {
      window.__overviewHostSearchKeys = [];
      window.addEventListener("keydown", event => {
        if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === "k") {
          window.__overviewHostSearchKeys.push({
            key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
            defaultPrevented: event.defaultPrevented,
            target: event.target?.getAttribute?.("data-testid") || event.target?.tagName || null,
          });
        }
      }, true);
    });
    const approvalServerId = client.getLastServerInfoMessage()?.serverId;
    assert.ok(approvalServerId, "Exact connected daemon must provide a server ID");
    if (expectation.clientApproval === "required") {
      // Observe the host's existing evaluatePluginSource boundary without changing the plugin bundle.
      // The positive control below proves that this hook sees evaluation after explicit consent.
      await page.addInitScript(({ serverId }) => {
        const sourceUrl = `paseo-plugin://${encodeURIComponent(serverId)}/overview/index.client.js`;
        const NativeFunction = globalThis.Function;
        const events = [];
        Object.defineProperty(globalThis, "__overviewAcceptanceEvaluation", { value: events });
        const observe = args => {
          const body = args.length ? args[args.length - 1] : undefined;
          if (typeof body === "string" && body.includes(`//# sourceURL=${sourceUrl}`)) events.push({ at: Date.now(), sourceUrl });
        };
        globalThis.Function = new Proxy(NativeFunction, {
          apply(target, thisArg, args) { observe(args); return Reflect.apply(target, thisArg, args); },
          construct(target, args, newTarget) { observe(args); return Reflect.construct(target, args, newTarget); },
        });
      }, { serverId: approvalServerId });
    }
    const response = await page.goto(`http://${listen}/`);
    assert.equal(response.status(), 200);
    assert.equal(await page.evaluate(() => typeof window.paseoDesktop), "undefined");
    assert.equal(await page.evaluate(() => window.__PASEO_INITIAL_DAEMON_CONNECTION__?.listen), listen);
    if (expectation.clientApproval === "required") {
      const sheet = page.getByTestId("plugin-execution-approval");
      await sheet.waitFor({ state: "visible", timeout: 30_000 });
      const pluginText = await page.getByTestId("plugin-execution-approval-plugin").innerText();
      const hostText = await page.getByTestId("plugin-execution-approval-host").innerText();
      assert.match(pluginText, /(?:^|[^a-z0-9_-])overview(?:$|[^a-z0-9_-])/i, "Consent targets Overview");
      assert.ok(hostText.includes(approvalServerId), "Consent targets the exact connected host");
      assert.equal(await page.getByTestId("overview-screen").count(), 0, "Overview screen is absent before consent");
      assert.equal(await page.getByRole("button", { name: "Overview", exact: true }).count(), 0, "Overview contribution is absent before consent");
      assert.deepEqual(await page.evaluate(() => globalThis.__overviewAcceptanceEvaluation), [], "Overview client bundle was not evaluated before consent");
      await page.screenshot({ path: path.join(output, "client-approval-before.png") });
      await sheet.getByRole("button", { name: "Allow", exact: true }).click();
      await waitFor(async () => (await page.evaluate(() => globalThis.__overviewAcceptanceEvaluation)).length > 0, "Overview client evaluation after scoped UI approval");
      await sheet.waitFor({ state: "hidden", timeout: 30_000 });
      const evaluations = await page.evaluate(() => globalThis.__overviewAcceptanceEvaluation);
      fs.writeFileSync(path.join(output, "client-approval.json"), JSON.stringify({ serverId: approvalServerId, pluginId: "overview", pluginText, hostText, beforeEvaluationCount: 0, afterEvaluationCount: evaluations.length, evaluations, decision: "Allow through actual sheet UI" }, null, 2));
    }
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await assertGraphDefault(page, "Initial empty default Graph");
    assert.equal(await page.getByTestId("overview-visibility").count(), 0, "Removed visibility control is absent");
    for (const control of ["overview-host-filter", "overview-project-filter", "overview-motion", "overview-appearance", "overview-fullscreen"]) {
      assert.ok(await page.getByTestId(control).locator("svg").count() > 0, `${control} renders its public host icon`);
    }
    for (const action of ["zoom-in", "zoom-out", "reset", "fit-all"]) {
      const control = page.locator(`[data-overview-camera="${action}"]`);
      await control.waitFor({ state: "visible" });
      const box = await control.boundingBox();
      assert.ok(box && box.height >= 44 && box.width >= 44, `${action} camera control is present with a 44px target`);
    }
    const overviewUrl = page.url();
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 0, "empty initial project graph");
    await page.screenshot({ path: path.join(output, "empty.png") });
    await delay(250);
    const gridLight = await packagedGridPixels(page, "motion");
    await delay(600);
    const gridMoved = await packagedGridPixels(page, "motion");
    assert.ok(gridLight.structurePixels > 800, "Prepared plugin renders visible grid structure in the empty graph");
    // Sparse ambient transit is decorative; real activity feeds are covered by
    // the event-driven fixture. Neither requires invented cloud activity here.
    assert.ok(gridMoved.structurePixels > 800, "Empty room remains covered during ambient transit");
    await page.emulateMedia({ colorScheme: "dark" });
    await delay(250);
    const gridDark = await packagedGridPixels(page, "dark");
    assert.ok(gridDark.structurePixels > 800, "Prepared plugin retains visible structure in dark theme");
    assert.ok(Math.abs(gridDark.base.reduce((sum, value) => sum + value, 0) - gridLight.base.reduce((sum, value) => sum + value, 0)) > 90,
      "Application theme changes reach the packaged graph surface");
    await page.getByTestId("overview-motion").click();
    await delay(100);
    await packagedGridPixels(page, "paused");
    await delay(350);
    const gridPaused = await packagedGridPixels(page, "paused");
    assert.ok(gridPaused.changedPixels <= 20, "Pausing motion freezes the compiled background");
    await page.getByTestId("overview-motion").click();
    await page.emulateMedia({ colorScheme: "light" });
    await delay(100);
    const packagedGrid = { light: gridLight, moved: gridMoved, dark: gridDark, paused: gridPaused };
    await page.evaluate(() => { delete window.overviewAcceptancePixels; });
    await page.getByTestId("overview-appearance").click();
    await page.getByTestId("overview-theme-dark").click();
    await waitFor(async () => {
      const value = await page.getByTestId("overview-screen").evaluate(element => getComputedStyle(element).backgroundColor);
      return value === "rgb(11, 17, 24)";
    }, "Overview-only dark override");
    await page.getByTestId("overview-background-off").click();
    await page.getByTestId("overview-appearance").click();
    await delay(150);
    const off = await packagedGridPixels(page, "off");
    assert.ok(off.structurePixels < 50, "Background Off removes the room without removing the canvas");
    await page.getByTestId("overview-appearance").click();
    await page.getByTestId("overview-theme-light").click();
    await waitFor(async () => (await page.getByTestId("overview-screen").evaluate(element => getComputedStyle(element).backgroundColor)) === "rgb(245, 248, 251)", "Overview-only light override");
    await page.getByTestId("overview-background-static").click();
    await page.getByTestId("overview-appearance").click();
    await delay(150);
    await packagedGridPixels(page, "static");
    await delay(300);
    assert.ok((await packagedGridPixels(page, "static")).changedPixels <= 20, "Static preference freezes the background with graph motion enabled");
    // Reload while both quick appearance choices are non-default, then verify restoration before
    // resetting them for the remaining fixture checks.
    await page.reload();
    await page.getByTestId("overview-screen").waitFor({state:"visible"});
    await assertGraphDefault(page, "Reload returns to fresh default Graph");
    await page.getByTestId("overview-appearance").click();
    await waitFor(async () => (await page.getByTestId("overview-theme-light").getAttribute("aria-checked")) === "true", "Quick theme restores after reload");
    await waitFor(async () => (await page.getByTestId("overview-background-static").getAttribute("aria-checked")) === "true", "Quick background restores after reload");
    await waitFor(async () => await page.getByTestId("overview-screen").evaluate(element => getComputedStyle(element).backgroundColor) === "rgb(245, 248, 251)", "Restored quick theme applies after reload");
    await page.getByTestId("overview-theme-paseo").click();
    await page.getByTestId("overview-background-animated").click();
    await page.getByTestId("overview-appearance").click();
    await waitFor(async () => {
      const current = await client.invokePluginRpc("overview", "settings.appearance.read", {});
      return current.status === "ready" && current.values.theme === "paseo" && current.values.background === "animated";
    }, "explicit appearance reset persisted before inspection baseline");
    inspectionSettingsBaseline = {
      rpc: await client.invokePluginRpc("overview", "settings.appearance.read", {}),
      bytes: fs.readFileSync(appearanceFile),
    };
    console.log(`Packaged fixture ready at ${output}`);
    const requestsBeforeFixtures = browserRequests.length;
    const projectNames = ["Projects", "public", "private", "private-web", "private-infra", "private-dev", "public-dev"];
    const workspaceCounts = [4, 0, 0, 3, 2, 4, 1];
    const directories = [];
    const projectIds = [];
    for (let index = 0; index < projectNames.length; index++) {
      const directory = path.join(output, `project-${index}`);
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, "README.md"), "Sanitised Overview acceptance project\n");
      const result = await client.addProject(directory);
      assert.equal(result.error, null);
      assert.ok(result.project);
      const projectId = result.project.projectId;
      await client.renameProject(projectId, projectNames[index]);
      directories.push(directory); projectIds.push(projectId);
    }
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 7, "seven live empty project roots");
    const workspaces = [];
    for (let project = 0; project < workspaceCounts.length; project++) for (let item = 0; item < workspaceCounts[project]; item++) {
      const created = await client.createWorkspace({ source: { kind: "directory", path: directories[project] }, title: `Workspace ${workspaces.length + 1} — ${projectNames[project]} maintenance` });
      const workspaceId = created.workspaceId ?? created.workspace?.id;
      assert.ok(workspaceId);
      workspaces.push({ workspaceId, project, directory: directories[project] });
    }
    // Exercise the angular orientation that failed in the live graph: the dense
    // branch belongs to the final workspace in its project's stable ID order.
    const denseWorkspace = workspaces.filter(workspace => workspace.project === 0)
      .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId)).at(-1);
    assert.ok(denseWorkspace);
    const agentWorkspaces = [denseWorkspace, ...workspaces.filter(workspace => workspace !== denseWorkspace)];
    const agents = [];
    for (let index = 0; index < agentWorkspaces.length; index++) {
      const workspace = agentWorkspaces[index];
      const count = index === 0 ? 4 : index === 1 ? 2 : 1;
      for (let item = 0; item < count; item++) {
        const agent = await client.createAgent({ provider: "overview-test", cwd: workspace.directory, workspaceId: workspace.workspaceId, title: `Acceptance agent ${index + 1}.${item + 1}${index === 0 && item === 0 ? " — Review the complete ownership tree, workspace layout, delegation routes and passive observations across multiple concurrent projects. ".repeat(3) : ""}`.slice(0,200) });
        agents.push(agent);
      }
    }
    const denseParents = agents.slice(0, 4).sort((a, b) => a.id.localeCompare(b.id));
    nativeParent = denseParents[0].id;
    // The deployed roster exposed a flat 37-child branch with 36 quiet children.
    // Expanding it used to put the parent's collapse button over outgoing rays.
    // Synthetic identities preserve that density without retaining private data.
    for (const [parent,count] of [[denseParents[0],37],[denseParents[1],8],[denseParents[2],3],[agents[13],4]]) nativeParents.set(parent.id,count);
    nativeActivity.set(`${nativeParent}:36`, "running");
    nativeActivity.set(`${denseParents[1].id}:0`, "running");
    nativeActivity.set(`${denseParents[1].id}:1`, "failed");
    nativeActivity.set(`${denseParents[2].id}:0`, "running");
    const nativeFixtureCount = [...nativeParents.values()].reduce((sum, count) => sum + count, 0);
    console.log("Created 7 projects, 14 workspaces and 18 managed agents");
    const operations = () => {
      const logPath = path.join(output, "provider-operations.jsonl");
      return fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line).operation) : [];
    };
    await waitFor(() => operations().filter(op => op === "newSession").length >= 18, "fixture provider creation completed");
    // ACP capability probes also create short-lived sessions during fixture creation.
    await delay(2000);
    const baselineWakeups = operations().filter(op => ["newSession", "loadSession"].includes(op));
    // A fresh open starts in Graph default and receives real five-item pages.
    await page.reload();
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await assertGraphDefault(page, "Cold reload opens fresh default Graph");
    await waitFor(async () => (await page.getByTestId("overview-scope-counts").innerText()).includes(`${nativeFixtureCount} subagents`),
      "default Graph receives the full native fixture inventory");
    const defaultGraphReadable = await checkGraphResetAndFitAll(page, { output, label: "Cold reload default Graph" });
    assert.equal(await page.getByTestId("overview-status-filter").count(), 0, "Status filter is Cards-only in default Graph");
    assert.equal(await page.getByTestId("overview-find").count(), 0, "Finder trigger is removed");
    assert.deepEqual(operations().filter(op => ["newSession", "loadSession"].includes(op)), baselineWakeups,
      "Default Graph load, Reset and Fit all cause no provider wakeups");
    assert.ok(inspectionSettingsBaseline, "Appearance baseline captured before default Graph observations");
    assert.deepEqual(await client.invokePluginRpc("overview", "settings.appearance.read", {}), inspectionSettingsBaseline.rpc,
      "Default Graph observation preserves appearance settings");
    assert.deepEqual(fs.readFileSync(appearanceFile), inspectionSettingsBaseline.bytes,
      "Default Graph observation preserves appearance bytes");
    defaultOverview = {
      graphReadable: defaultGraphReadable.readable,
      graphReadableRestored: defaultGraphReadable.readableAgain,
      fitAll: { roots: defaultGraphReadable.fitGeometry.roots.length, inside: defaultGraphReadable.fitGeometry.roots.filter(root => root.inside).length },
      graphDefault: true,
      statusFilterOnlyCards: true,
      finderRemoved: true,
      attentionAndGroupingUnchanged: true,
      settingsPreserved: true,
    };

    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 7, "all project roots after cold reload");
    await waitFor(async () => await page.locator('[data-overview-kind="workspace"]').count() === 14, "all paginated workspaces");
    await waitFor(async () => await page.locator('[data-overview-kind="agent"]').count() === 18, "all paginated managed agents");
    await waitFor(async () => await page.locator('[data-overview-kind="provider-subagent"]').count() >= 3, "delayed native branch");
    await waitFor(async () => await page.locator('[data-overview-kind]').evaluateAll(nodes => new Set(nodes.flatMap(node => node.dataset.overviewKind === "provider-subagent" ? [node.dataset.overviewId]
      : node.dataset.overviewKind === "completed-group" ? JSON.parse(node.dataset.overviewMembers || "[]") : [])).size) === nativeFixtureCount, "every delayed native fixture member");
    console.log("Cold paginated load and delayed native snapshot rendered");
    const geometry = await page.getByTestId("overview-canvas-host").evaluate(host => {
      const rect = element => { const box = element.getBoundingClientRect(); return {x:box.x,y:box.y,width:box.width,height:box.height}; };
      return { host:rect(host), nodes:[...host.querySelectorAll('[data-overview-kind]')].map(element => ({ id:element.dataset.overviewId, kind:element.dataset.overviewKind,members:JSON.parse(element.dataset.overviewMembers||"[]"), box:rect(element) })) };
    });
    assert.ok(new Set(geometry.nodes.filter(node => node.kind === "project").map(node => Math.round(node.box.x))).size > 1, "Cold loaded graph must not retain a single column");
    const representedNative=geometry.nodes.flatMap(node=>node.kind==='provider-subagent'?[node.id]:node.kind==='completed-group'?node.members:[]);
    assert.equal(new Set(representedNative).size,nativeFixtureCount,"Native fixture members remain represented exactly once");
    await page.screenshot({ path: path.join(output, "full.png") });
    const projectDisplayIds = projectIds.map(id => geometry.nodes.find(node => node.kind === "project" && node.id.endsWith(`:project:${encodeURIComponent(id)}`)).id);
    const filterOption = id => page.getByTestId(`overview-project-filter-option-${id}`);
    await page.getByTestId("overview-project-filter").click();
    await filterOption(projectDisplayIds[0]).click();
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 7, "Draft changes do not touch the graph");
    await page.getByTestId("overview-project-filter-cancel").click();
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 7);
    await page.getByTestId("overview-project-filter").click();
    await page.getByTestId("overview-project-filter-search").fill("private");
    assert.equal(await page.locator('[data-testid^="overview-project-filter-option-"]').count(), 4, "Search uses the complete catalogue");
    await page.getByTestId("overview-project-filter-search").fill("");
    for (const index of [1, 2, 4, 5]) await filterOption(projectDisplayIds[index]).click();
    await page.getByTestId("overview-project-filter-apply").click();
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 3, "three selected project graphs");
    assert.match(await page.getByTestId("overview-scope-counts").innerText(), /3 of 7 projects/);
    await page.getByTestId("overview-project-filter").click();
    assert.equal(await page.locator('[data-testid^="overview-project-filter-option-"]').count(), 7, "Excluded projects stay available");
    await filterOption(projectDisplayIds[0]).click();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 3, "Escape discards the draft");
    await page.screenshot({ path: path.join(output, "filtered-three.png") });
    await revealAndClick(page, page.locator(`[data-overview-id="${projectDisplayIds[0]}"]`), "filtered project root");
    await page.getByTestId("overview-back").click();
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 3, "Back stays within the filter");
    await page.getByTestId("overview-project-filter").click();
    for (const index of [0, 3, 6]) await filterOption(projectDisplayIds[index]).click();
    await page.getByTestId("overview-project-filter-apply").click();
    await waitFor(async () => await page.locator('[data-overview-id]').count() === 0, "explicit empty selection");
    await page.getByText("No projects selected", { exact: true }).waitFor({ state: "visible" });
    await page.getByTestId("overview-no-projects-show-all").click();
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 7, "Show all restores the catalogue");
    // One real group click from the unscoped graph must both focus the owning
    // workspace and expand its actual members. The old Visibility document
    // seeded in this same home must not change that fixed collapse policy.
    const denseGroup = geometry.nodes.find(node => node.kind === "completed-group" && node.members.length === 36);
    assert.ok(denseGroup, "The actual-density 36-inactive branch starts collapsed");
    const inactive = page.locator(`[data-overview-id="${denseGroup.id}"]`);
    const members = JSON.parse(await inactive.getAttribute("data-overview-members"));
    await revealAndClick(page, inactive, "dense inactive group");
    await waitFor(async () => await page.getByTestId("overview-back").count() === 1 &&
      await page.getByTestId("overview-scope-title").count() === 1, "group activation focuses its workspace with a return point");
    const allExpanded = async () => {
      const visible = new Set(await page.locator('[data-overview-id]').evaluateAll(nodes => nodes.map(node => node.dataset.overviewId)));
      return members.every(id => visible.has(id));
    };
    await waitFor(allExpanded, "one group activation expands all 36 members");
    assert.equal(await page.getByTestId("overview-group-list").count(), 0, "Group activation opens no inspection dialog");
    assert.equal(await page.getByTestId("overview-selection").count(), 0, "Group activation does not select a synthetic agent");
    await page.locator(`[data-overview-collapse="${denseGroup.id}"]`).click();
    await waitFor(async () => await inactive.count() === 1, "group restored after direct expansion");
    await page.getByTestId("overview-back").click();
    await waitFor(async () => await page.getByTestId("overview-back").count() === 0 &&
      await page.getByTestId("overview-scope-title").count() === 0, "Back returns to the previous explicit fleet location");
    const projectRoot = page.locator('[data-overview-kind="project"][aria-label^="Projects,"]');
    await revealAndClick(page, projectRoot, "project root");
    await delay(500);
    const groupsBeforeFocus = await page.locator('[data-overview-kind="completed-group"]').count();
    assert.ok(groupsBeforeFocus > 0, "Focus preserves explicit inactive groups");
    await revealAndClick(page, inactive, "dense inactive group after focus");
    assert.deepEqual(pageErrors, [], "Dense expansion must not throw a layout error");
    await waitFor(allExpanded, "all 36 inactive members expand explicitly");
    const collapse = page.locator(`[data-overview-collapse="${denseGroup.id}"]`);
    assert.equal(await collapse.count(), 1, "Expanded dense group has its own collapse control");
    await collapse.click();
    await waitFor(async () => await inactive.count() === 1, "explicit dense-group collapse");
    await revealAndClick(page, inactive, "dense inactive group repeat");
    await waitFor(allExpanded, "repeat dense expansion preserves every member");
    assert.deepEqual(pageErrors, [], "Repeated dense expansion remains valid");
    await page.screenshot({ path: path.join(output, "project-focus.png") });
    const workspaceRoot = page.locator(`[data-overview-kind="workspace"][data-overview-id$=":${encodeURIComponent(denseWorkspace.workspaceId)}"]`);
    await revealAndClick(page, workspaceRoot, "workspace root");
    await delay(500);
    await page.screenshot({ path: path.join(output, "workspace-focus.png") });
    const node = page.locator(`[data-overview-kind="agent"][data-overview-id$=":${encodeURIComponent(agents[0].id)}"]`);
    const canvasBeforeSelection = await page.getByTestId("overview-canvas-host").boundingBox();
    await revealAndClick(page, node, "managed agent node");
    await page.getByTestId("overview-selection").waitFor({ state: "visible" });
    assert.deepEqual(await page.getByTestId("overview-canvas-host").boundingBox(), canvasBeforeSelection, "Details float without shrinking the graph");
    assert.ok(await node.getAttribute("data-overview-avatar"), "Emoji is the agent node glyph");
    assert.equal(await node.getAttribute("data-overview-role"), "agent");
    const child = page.locator(`[data-overview-kind="provider-subagent"][data-overview-workspace$=":${encodeURIComponent(denseWorkspace.workspaceId)}"]`).first();
    assert.equal(await child.getAttribute("data-overview-role"), "subagent");
    // A floating card may legitimately cover a nearby child in a dense graph.
    // Dismiss it through the real control before inspecting another node.
    await page.getByTestId("overview-details-close").click();
    await revealAndClick(page, child, "native subagent node");
    const childId = await child.getAttribute("data-overview-id");
    const fullscreenButton = page.getByTestId("overview-fullscreen");
    await fullscreenButton.waitFor({ state: "visible" });
    const scopeBeforeFullscreen = await page.getByTestId("overview-scope-title").innerText();
    await page.getByTestId("overview-canvas-host").locator("canvas").evaluate(canvas => { window.acceptanceCanvas = canvas; });
    for (const exitMethod of ["button", "Escape"]) {
      await fullscreenButton.click();
      await waitFor(() => page.evaluate(() => document.fullscreenElement?.getAttribute("data-testid") === "overview-screen"), "real element fullscreen");
      await page.getByRole("button", { name: "Exit fullscreen", exact: true }).waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("overview-details-popover").evaluate(card => document.fullscreenElement.contains(card)), true);
      assert.equal(await page.getByTestId("overview-header").evaluate(header => document.fullscreenElement.contains(header)), true);
      assert.equal(await page.getByTestId("overview-canvas-host").locator("canvas").evaluate(canvas => canvas === window.acceptanceCanvas), true, "Fullscreen preserves the renderer instance");
      if (exitMethod === "button") await fullscreenButton.click();
      else await child.press("Escape");
      await waitFor(() => page.evaluate(() => document.fullscreenElement === null), "fullscreen exit");
      assert.equal(await child.getAttribute("aria-pressed"), "true", "Fullscreen Escape preserves selection");
      assert.equal(await page.getByTestId("overview-scope-title").innerText(), scopeBeforeFullscreen);
      assert.equal(await collapse.count(), 1, "Fullscreen preserves expanded groups");
    }
    const ids = () => page.locator('[data-overview-id]').evaluateAll(nodes => nodes.map(node => node.dataset.overviewId).sort());
    const knownBefore = await ids();
    const childrenBefore = await page.locator('[data-overview-kind="provider-subagent"]').count();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await delay(80);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await delay(500);
    assert.deepEqual(await ids(), knownBefore, "Refresh retains every node while delayed native rosters are pending");
    assert.equal(await page.locator('[data-overview-kind="provider-subagent"]').count(), childrenBefore);
    assert.equal(await page.locator(`[data-overview-id="${childId}"]`).getAttribute("aria-pressed"), "true", "Selected child survives refresh");
    await delay(1600);
    assert.deepEqual(await ids(), knownBefore, "Coherent refreshed roster preserves group choices");
    await page.screenshot({ path: path.join(output, "selected.png") });
    await page.getByTestId("overview-motion").click();
    await delay(100);
    await node.press("Escape");
    await page.getByTestId("overview-selection").waitFor({ state: "hidden" });
    // Details dismissal leaves logical viewport dimensions unchanged.
    await delay(100);
    const emptyProject = page.locator('[data-overview-kind="project"][aria-label^="public,"]');
    const emptyProjectId = await emptyProject.getAttribute("data-overview-id");
    const iconRoot = page.locator(`[data-overview-kind="project"][data-overview-id="${emptyProjectId}"]`);
    const iconBefore = await iconRoot.boundingBox();
    const iconData = await page.evaluate(() => {
      const canvas=document.createElement("canvas");canvas.width=64;canvas.height=64;
      const context=canvas.getContext("2d");context.fillStyle="#4d78c8";context.fillRect(0,0,64,64);context.fillStyle="#fff";context.font="bold 44px sans-serif";context.textAlign="center";context.fillText("O",32,48);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    await client.setProjectIcon(projectIds[1], {type:"upload",data:iconData});
    await client.renameProject(projectIds[1], "Public renamed");
    await waitFor(async () => (await iconRoot.locator("img").getAttribute("src"))?.startsWith("data:image/png"), "empty project live icon");
    await waitFor(async () => (await iconRoot.innerText()).includes("Public renamed"), "live project rename");
    const iconAfter = await iconRoot.boundingBox();
    fs.writeFileSync(path.join(output,"icon-positions.json"),JSON.stringify({before:iconBefore,after:iconAfter},null,2));
    assert.ok(Math.abs(iconBefore.x-iconAfter.x)<1 && Math.abs(iconBefore.y-iconAfter.y)<1, "Icon/rename preserves root position");
    await page.screenshot({path:path.join(output,"icon.png")});
    const extraDirectory=path.join(output,"eighth-project");fs.mkdirSync(extraDirectory);
    const extra=await client.addProject(extraDirectory);
    await waitFor(async()=>await page.locator('[data-overview-kind="project"]').count()===8,"dynamic eighth project");
    await client.removeProject(extra.project.projectId);
    await waitFor(async()=>await page.locator('[data-overview-kind="project"]').count()===7,"project removal");
    assert.deepEqual(operations().filter(op=>["newSession","loadSession"].includes(op)),baselineWakeups,"Overview opening/focus/icon changes cause no provider create/load calls");
    await page.getByTestId("overview-motion").click();
    await client.sendAgentMessage(agents[0].id,"Run the deterministic acceptance stream.");
    await delay(400);
    await page.screenshot({path:path.join(output,"activity.png")});
    // Let the previous terminal bubble's established six-second priority window
    // expire before verifying a new lower-priority streaming preview.
    await delay(8200);
    await revealAndClick(page, workspaceRoot, "workspace root for streaming");
    const fragmentedPrompt = client.sendAgentMessage(agents[0].id, "Run the fragmented preview check.");
    await waitFor(async () => await page.locator('[data-overview-bubble]').filter({ hasText: /The tests have passed|I am checking the next operation/ }).count() > 0, "readable additive streaming preview");
    const fragmentedPreview = await page.locator('[data-overview-bubble]').filter({ hasText: /The tests have passed|I am checking the next operation/ }).first().innerText();
    assert.ok(!/^Assistant response\s+\S+\s*$/.test(fragmentedPreview), "Token fragments do not replace readable text");
    // A formatting-only line follows the prose while the turn is still running.
    // Inspect the intermediate rendered bubbles, not just the terminal excerpt.
    for (let sample = 0; sample < 16; sample++) {
      await delay(150);
      const previews = await page.locator('[data-overview-bubble]').allInnerTexts();
      assert.ok(previews.every(text => !/Assistant update\s+---\s*$/.test(text)), "Markdown separators do not replace readable previews");
    }
    await fragmentedPrompt;
    await delay(2800);
    const communicationMessageId = "overview-acceptance-structured-contact";
    await client.sendAgentMessage(agents[1].id, "Observe this structured acceptance contact.", {
      sourceAgentId: agents[0].id, messageId: communicationMessageId,
    });
    await revealAndClick(page, page.locator('[data-overview-kind="agent"][aria-label^="Acceptance agent 1.2"]'), "agent 1.2 node");
    const recentCommunication = page.getByTestId("overview-recent-communication");
    await waitFor(async () => await recentCommunication.count() > 0
      && (await recentCommunication.innerText()).includes("Acceptance agent 1.1"), "structured communication appears in recipient details");
    const communicationBefore = await recentCommunication.innerText();
    await delay(8500);
    const communicationAfter = await recentCommunication.innerText();
    assert.ok(communicationAfter.includes("Acceptance agent 1.1"), "Recent contact survives the transient pulse lifetime");
    assert.ok(!communicationAfter.includes("Observe this structured acceptance contact."), "Recent contact does not retain message bodies");
    await page.screenshot({ path: path.join(output, "recent-communication.png") });
    const structuredCommunication = { before: communicationBefore, after: communicationAfter, survivesTransient: true };
    await page.getByTestId("overview-details-close").click();
    const overviewRequests=browserRequests.slice(requestsBeforeFixtures);
    const forbidden=overviewRequests.filter(type=>/^(?:create_agent_request|agent\.create\.request|send_agent_message_request|agent\.message\.send\.request|agent\.stop\.request|stop_agent_request|archive_agent_request|agent\.archive\.request|workspace\.clear_attention\.request|agent\.clear_attention\.request|permission_response)$/.test(type));
    assert.deepEqual(forbidden,[],"Observing Overview must not send mutation operations");
    assert.ok(!overviewRequests.includes("agent.provider_subagents.list.request"));
    assert.ok(!overviewRequests.includes("fetch_agent_timeline_request"));
    assert.ok(proxiedPages>6,"Acceptance exercised real daemon pagination");
    assert.deepEqual(pageErrors,[]);assert.deepEqual(consoleErrors,[]);
    assert.equal(await page.getByText(/Showing the simple view/).count(),0);
    await revealAndClick(page, page.locator('[data-overview-kind="agent"][aria-label^="Acceptance agent 1.1"]'), "agent 1.1 node");
    await page.getByTestId("overview-selection").waitFor({state:"visible"});
    await page.setViewportSize({width:1440,height:440});
    // Sample the first painted resize and the original 300 ms deadline. Measure
    // the card and graph together so animation cannot change one between reads.
    const [earlyShortViewport, originalDeadline] = await page.evaluate(() => {
      const read = () => {
        const graph = document.querySelector('[data-testid="overview-canvas-host"]');
        const card = document.querySelector('[data-testid="overview-details-popover"]');
        if (!graph || !card || getComputedStyle(card).visibility !== "visible") return null;
        const g = graph.getBoundingClientRect(), c = card.getBoundingClientRect();
        return { at: performance.now(), graph: { x: g.x, y: g.y, width: g.width, height: g.height },
          card: { x: c.x, y: c.y, width: c.width, height: c.height } };
      };
      return Promise.all([
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(read())))),
        new Promise(resolve => setTimeout(() => resolve(read()), 300)),
      ]);
    });
    fs.writeFileSync(path.join(output, "details-short-early.json"),
      JSON.stringify({ early: earlyShortViewport, originalDeadline }, null, 2));
    for (const [when, box] of [["at first paint", earlyShortViewport], ["at 300 ms", originalDeadline]]) {
      assert.ok(box && box.card.height > 0 && box.card.y >= box.graph.y
        && box.card.y + box.card.height <= box.graph.y + box.graph.height + 1,
        `Details card stays within a short viewport ${when}: ${JSON.stringify(box)}`);
    }
    // The anchor continues moving as the graph animation settles. Keep the
    // containment bound on every observation; compare consecutive frames
    // with the same subpixel precision as the archive framing check.
    let shortViewport;
    try {
      const settled = await page.waitForFunction(() => {
        const graph = document.querySelector('[data-testid="overview-canvas-host"]');
        const card = document.querySelector('[data-testid="overview-details-popover"]');
        if (!graph || !card) return false;
        const g = graph.getBoundingClientRect(), c = card.getBoundingClientRect();
        const contained = c.width > 0 && c.height > 0 && getComputedStyle(card).visibility === "visible"
          && c.x >= g.x && c.right <= g.right + 1 && c.y >= g.y && c.bottom <= g.bottom + 1;
        const state = window.__overviewShortViewport ??= { reference: null, stable: 0, samples: [] };
        if (state.samples.length < 240) state.samples.push({
          at: performance.now(),
          graph: { x: g.x, y: g.y, width: g.width, height: g.height },
          card: { x: c.x, y: c.y, width: c.width, height: c.height },
          contained, maxHeight: getComputedStyle(card).maxHeight,
          placement: card.dataset.overviewPlacement ?? null,
        });
        if (!contained) throw new Error("The visible details card escaped the graph during settling.");
        const frame = [g.x, g.y, g.width, g.height, c.x, c.y, c.width, c.height];
        if (state.reference && frame.every((value, i) => Math.abs(value - state.reference[i]) < 0.1)) {
          state.stable++;
        } else {
          state.reference = frame;
          state.stable = 1;
        }
        return state.stable >= 3 ? {
          graph: { x: g.x, y: g.y, width: g.width, height: g.height },
          card: { x: c.x, y: c.y, width: c.width, height: c.height },
          samples: state.samples,
        } : false;
      }, null, { timeout: 10_000, polling: "raf" });
      shortViewport = await settled.jsonValue();
    } catch (error) {
      const samples = await page.evaluate(() => window.__overviewShortViewport?.samples ?? []).catch(() => []);
      fs.writeFileSync(path.join(output, "details-short-timeline.json"), JSON.stringify({ settled: false, samples }, null, 2));
      throw error;
    }
    fs.writeFileSync(path.join(output, "details-short-timeline.json"), JSON.stringify({ settled: true, early: earlyShortViewport, originalDeadline, ...shortViewport }, null, 2));
    const inspector=page.getByTestId("overview-selection");
    const cardBox = shortViewport.card;
    const graphBox = shortViewport.graph;
    assert.ok(cardBox.y >= graphBox.y && cardBox.y + cardBox.height <= graphBox.y + graphBox.height + 1, "Details card stays within a short viewport");
    await page.screenshot({path:path.join(output,"inspector-scroll.png")});
    // Navigation is an explicit user action, outside the passive observation assertions above.
    await fullscreenButton.click();
    await waitFor(() => page.evaluate(() => !!document.fullscreenElement), "fullscreen for navigation check");
    await inspector.getByRole("button",{name:"Open chat →",exact:true}).click();
    await page.waitForURL(/\/workspace\//);
    await waitFor(() => page.evaluate(() => document.fullscreenElement === null), "Open chat leaves Overview fullscreen");
    await page.setViewportSize({width:1440,height:1000});
    await page.getByRole("button",{name:"Overview",exact:true}).click();
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await ensureGraph(page, "explicit chat remount");
    await waitFor(async()=>await page.locator('[data-overview-kind="project"]').count()===7,"remount after explicit chat navigation");
    if (expectation.chatPreviewSettings === "required") {
      // Default preview: the preference must be absent at load. A >32k response must collapse
      // behind Show full response, and expanding it is one-way.
      await page.evaluate(() => {
        const key = "@paseo:app-settings";
        const settings = JSON.parse(localStorage.getItem(key) || "{}");
        delete settings.assistantMessagePreview;
        localStorage.setItem(key, JSON.stringify(settings));
      });
      await page.reload();
      await page.getByTestId("overview-screen").waitFor({state:"visible"});
      await ensureGraph(page, "default preview reload");
          await waitFor(async () => await page.locator('[data-overview-kind="agent"]').count() === 18, "Overview after default preview reset");
      assert.equal(await page.evaluate(() => {
        const raw = localStorage.getItem("@paseo:app-settings");
        return raw ? JSON.parse(raw).assistantMessagePreview : undefined;
      }), undefined, "Default preview check requires assistantMessagePreview absent");
      await client.sendAgentMessage(agents[1].id, "Run the default long preview check.");
      await delay(2200);
      await revealAndClick(page, page.locator('[data-overview-kind="agent"][aria-label^="Acceptance agent 1.2"]'), "preview agent 1.2 node");
      await page.getByTestId("overview-open-chat").click();
      await page.waitForURL(/\/workspace\//);
      const defaultMessage = page.locator('[data-testid="assistant-message"]:visible').filter({hasText:"Bounded Overview"}).last();
      await defaultMessage.getByTestId("assistant-message-expand-toggle").waitFor({state:"visible"});
      const phrase = "Bounded Overview preview. ";
      const defaultCollapsed = await assistantMessageText(defaultMessage);
      const defaultNormalized = defaultCollapsed.replace(/\s+$/, "");
      assert.equal(defaultNormalized.length, 32000, "Default preview stops at 32,000 characters");
      assert.equal(defaultNormalized.split(phrase).length - 1, Math.floor(32000 / phrase.length), "Default preview contains every whole repeated phrase inside 32,000 characters");
      assert.equal(defaultNormalized.slice(-(32000 % phrase.length)), phrase.slice(0, 32000 % phrase.length), "Default preview keeps the exact 32,000-character prefix");
      assert.ok(!defaultNormalized.includes("ACCEPTANCE_RESPONSE_END"), "Default preview hides the >32k response tail");
      await defaultMessage.getByTestId("assistant-message-expand-toggle").click();
      await waitFor(async () => (await assistantMessageText(defaultMessage)).includes("ACCEPTANCE_RESPONSE_END"), "Default preview expands once");
      assert.equal((await assistantMessageText(defaultMessage)).split(phrase).length - 1, 1800, "Default preview expansion exposes every response repeat");
      assert.equal(await defaultMessage.getByText("Show less",{exact:true}).count(),0);
      await page.getByRole("button",{name:"Overview",exact:true}).click();
      await page.getByTestId("overview-screen").waitFor({ state: "visible" });
      await ensureGraph(page, "default preview Overview return");
      await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 7, "Overview return after default preview check");

      // Isolated browser preferences only. Overview never imports the chat hook.
      const previewSetting = async enabled => {
        await page.evaluate(value => {
          const key = "@paseo:app-settings";
          const settings = JSON.parse(localStorage.getItem(key) || "{}");
          settings.assistantMessagePreview = { enabled: value, characterLimit: 1200 };
          localStorage.setItem(key, JSON.stringify(settings));
        }, enabled);
        await page.reload();
        if (!enabled) {
          await page.getByTestId("overview-screen").waitFor({state:"visible"});
                }
      };
      await previewSetting(false);
      await ensureGraph(page, "isolated chat setting reload");
      await waitFor(async () => await page.locator('[data-overview-kind="agent"]').count() === 18, "Overview after isolated chat setting change");
      await revealAndClick(page, workspaceRoot, "workspace root for preview read");
      await delay(400);
      // Only send after the browser's current connection has acknowledged the
      // target's timeline subscription. This is a readiness precondition, not
      // a change to the provider stream or its completion timing.
      const generation = socketGeneration;
      const readySubscription = await waitFor(() => {
        const requests = timelineSubscriptions.filter(entry => entry.generation === generation && entry.direction === "request" && (entry.message.agentIds || []).includes(agents[0].id));
        for (const request of requests) {
          const response = timelineSubscriptions.find(entry => entry.generation === generation && entry.direction === "response" && entry.message.payload?.requestId === request.message.requestId && !entry.message.payload?.error);
          if (response) return { generation, requestId: request.message.requestId, targetAgentId: agents[0].id };
        }
        return null;
      }, "current target timeline subscription acknowledged", 20_000);
      await client.sendAgentMessage(agents[0].id,"Run the long preview independence check.");
      // A locator.evaluate waits inside Playwright for the locator itself, so a
      // transient bubble can be replaced before the next outer poll. Sample the
      // live DOM in-page every frame and capture the first visible, hit-testable
      // bounded preview.
      const captured = await page.waitForFunction(() => {
        const matches = [...document.querySelectorAll('[data-overview-bubble]')]
          .filter(element => (element.textContent ?? "").includes("Bounded Overview"));
        for (const element of matches) {
          const style = getComputedStyle(element), rect = element.getBoundingClientRect();
          if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0 || rect.width <= 0 || rect.height <= 0) continue;
          const viewport = window.visualViewport;
          const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
          const right = left + (viewport?.width ?? innerWidth), bottom = top + (viewport?.height ?? innerHeight);
          const x = (Math.max(left, rect.left) + Math.min(right, rect.right)) / 2;
          const y = (Math.max(top, rect.top) + Math.min(bottom, rect.bottom)) / 2;
          if (rect.right <= left || rect.left >= right || rect.bottom <= top || rect.top >= bottom) continue;
          const hit = document.elementFromPoint(x, y);
          if (!hit || (hit !== element && !element.contains(hit))) continue;
          return { text: element.innerText, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
            viewport: { left, top, right, bottom }, hitTest: true };
        }
        return false;
      }, null, { timeout: 30_000, polling: "raf" });
      const visiblePreview = await captured.jsonValue();
      const previewText = visiblePreview.text;
      assert.ok(previewText.length < 320 && previewText.includes("…"), "Disabled chat truncation cannot enlarge Overview's bounded preview");
      assert.ok(visiblePreview.height < 120 && visiblePreview.width < 360, "Long response preview retains a compact measured footprint");
      fs.writeFileSync(path.join(output, "preview-readiness.json"), JSON.stringify({
        subscription: readySubscription,
        visiblePreview: { x: visiblePreview.x, y: visiblePreview.y, width: visiblePreview.width, height: visiblePreview.height,
          viewport: visiblePreview.viewport, hitTest: visiblePreview.hitTest },
        text: previewText, textLength: previewText.length, truncated: true,
      }, null, 2));
      await delay(2200);
      await revealAndClick(page, page.locator('[data-overview-kind="agent"][aria-label^="Acceptance agent 1.1"]'), "preview agent 1.1 node");
      await page.getByTestId("overview-open-chat").click();
      await page.waitForURL(/\/workspace\//);
      const customMessage = page.locator('[data-testid="assistant-message"]:visible').filter({hasText:"Bounded Overview"}).last();
      await waitFor(async () => (await assistantMessageText(customMessage)).includes("ACCEPTANCE_RESPONSE_END"), "disabled chat preview shows complete response");
      assert.equal(await customMessage.getByTestId("assistant-message-expand-toggle").count(),0);
      await previewSetting(true);
      await customMessage.getByTestId("assistant-message-expand-toggle").waitFor({state:"visible"});
      const customPhrase = "Bounded Overview preview. ";
      const customCollapsed = (await assistantMessageText(customMessage)).replace(/^\s+|\s+$/g,"");
      assert.equal(customCollapsed, customPhrase.repeat(1800).slice(0,1200), "Custom 1200 preview uses the exact 1,200-character prefix");
      assert.ok(!customCollapsed.includes("ACCEPTANCE_RESPONSE_END"), "Custom 1200 preview hides the response tail");
      await customMessage.getByTestId("assistant-message-expand-toggle").click();
      await waitFor(async () => (await assistantMessageText(customMessage)).includes("ACCEPTANCE_RESPONSE_END"), "one-way chat expansion still works");
      assert.equal(await customMessage.getByText("Show less",{exact:true}).count(),0);
    }
    // Explicit chat navigation is exercised only after the passive-operation
    // assertions: opening a real chat may itself load its provider session.
    await page.goto(overviewUrl);
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await ensureGraph(page, "chat navigation capture");
    await waitFor(async () => await page.locator('[data-overview-kind="completed-group"]').count() > 0, "inactive group for real chat navigation");
    const chatGroup = page.locator('[data-overview-kind="completed-group"]').first();
    const chatMembers = JSON.parse(await chatGroup.getAttribute("data-overview-members"));
    const chatMember = chatMembers.find(id => {
      const parts = id.split(":").map(decodeURIComponent);
      return parts[0] === approvalServerId && agents.some(agent => agent.id === parts[2]);
    });
    assert.ok(chatMember, "Inactive group contains a real agent or native member's parent");
    const chatAgent = agents.find(agent => agent.id === decodeURIComponent(chatMember.split(":")[2]));
    assert.ok(chatAgent.workspaceId, "Chat target has a real workspace");
    await revealAndClick(page, chatGroup, "inactive group for chat");
    const chatNode = page.locator(`[data-overview-id=${JSON.stringify(chatMember)}]`);
    await chatNode.waitFor({ state: "visible" });
    await revealAndClick(page, chatNode, "chat target node");
    await page.getByTestId("overview-open-chat").click();
    await page.waitForURL(url => url.pathname.includes(`/h/${approvalServerId}/`) && decodeURIComponent(url.pathname).includes(`/workspace/${chatAgent.workspaceId}`));
    await page.goto(overviewUrl);
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    assert.ok(defaultOverview, "Default Overview evidence exists before post-gate navigation");
    const denseWorkspaceAgentIds = new Set(agents.filter(agent => agent.workspaceId === denseWorkspace.workspaceId).map(agent => agent.id));
    const denseWorkspaceExpectedAgents = denseWorkspaceAgentIds.size + [...nativeParents]
      .filter(([id]) => denseWorkspaceAgentIds.has(id))
      .reduce((sum, [, count]) => sum + count, 0);
    defaultNavigation = await checkDefaultGraphNavigation({
      page, agents, approvalServerId, output, browserRequests, projectIds, workspaces, denseWorkspace, nativeFixtureCount, denseWorkspaceExpectedAgents,
    });
    const archivedParentIds = new Set(denseParents.map(agent => agent.id));
    const nativeCounts = {
      before: nativeFixtureCount,
      after: [...nativeParents].reduce((sum, [id, count]) => sum + (archivedParentIds.has(id) ? 0 : count), 0),
    };
    const archiveRefit = await checkArchiveRefit({ page, client, overviewUrl, workspaceId: denseWorkspace.workspaceId, agents, workspaces, projectIds, approvalServerId, nativeCounts, nativeParents, nativeRosterState, operations, output });
    const multipleHosts = await checkMultipleHosts({ page, cli, env, output, overviewUrl, directory: directories[0], freePort, waitFor, DaemonClient, WebSocket, runtimeVersion: status.version, expectedOfflineErrors, onRemoteShutdown, localClient: client, localAgent: agents[0], localProjectId: projectIds[0], ensureGraph });
    fs.writeFileSync(path.join(output, "multi-host.json"), JSON.stringify(multipleHosts, null, 2));
    assert.ok(!browserRequests.includes("project.grouping.set.request"), "Only the fixture clients can change membership");
    assert.ok(inspectionSettingsBaseline, "Appearance inspection baseline exists before rollback fixtures");
    assert.deepEqual(await client.invokePluginRpc("overview", "settings.appearance.read", {}), inspectionSettingsBaseline.rpc,
      "Inspection preserves host appearance settings before explicit rollback saves");
    assert.deepEqual(fs.readFileSync(appearanceFile), inspectionSettingsBaseline.bytes,
      "Inspection preserves appearance bytes before explicit rollback saves");
    const rollbackDirectory = process.env.OVERVIEW_TEST_ROLLBACK_PLUGIN_DIR;
    const rollbackCoexistence = rollbackDirectory
      ? await checkRollbackCoexistence({ client, page, state, payload, baseline: rollbackDirectory, waitFor, output })
      : null;
    assert.deepEqual(fs.readFileSync(obsoleteVisibilityFile), obsoleteVisibilityBytes, "Legacy visibility document remains untouched after graph interactions");
    assert.deepEqual(pageErrors,[]);
    assert.deepEqual(consoleErrors,[]);
    const result={ok:true,...identity,expectation,runtimeVersion:status.version,packagedGrid,defaultOverview,defaultNavigation,multipleHosts,expectedOfflineErrors,projectCount:7,workspaceCount:14,managedCount:18,nativeFixtureCount,nativeRosterSource:"sanitised delayed transport fixture after real passive RPC",proxiedPages,binaryFrames,geometry,consoleErrors,pageErrors,overviewRequestTypes:[...new Set(overviewRequests)],checks:["new default Graph with direct Graph/Cards controls, readable Reset glyph/font/44px hit targets and explicit Fit all orientation", "Cards full-width project grid, Status filter affects context without changing total counts, workspace task list and Inspector", "actual host built-in search reached from Overview with Ctrl/Cmd+K and no plugin Finder", "default Graph and Cards inspection preserves shared appearance settings before explicit saves", "post-gate Graph/Cards navigation preserves scope and selection without history, overview-projects returns to grid and Open chat targets the correct host", "Cards Inspector Enter/Escape closes back to the originating task row", "two exact hosts without remote Overview installation", "host/project filters and correct-host chat", "project checkbox draft Apply/Cancel/Escape and selected-set framing", "explicit empty selection and Show all", "offline-host isolation without provider wakeups", "exact packaged daemon","compiled grid visible in both themes","compiled perspective room coverage","compiled grid pause","persisted quick theme and background modes","real plugin compiler","served browser UI","cold multi-project load","real five-item directory pagination","delayed native branch fixture","all projects including empty","project/workspace focus","selection/Escape","empty project live icon and rename without movement","dynamic project add/remove","zero provider wakeups","live activity","readable additive streaming","real element fullscreen and state preservation","fullscreen navigation exit","no Overview mutations","bounded floating details card", "synthetic visibility restore with delayed rosters", "explicit inactive groups", "36-member dense group expand/collapse/re-expand", "stable emoji roles", "unchanged graph dimensions on selection","explicit Open chat navigation","Overview remount after chat", ...(expectation.chatPreviewSettings === "required" ? ["default chat preview collapse and one-way expansion", "bounded Overview previews independent of chat preferences", "stock chat preview disable/enable and one-way expansion"] : [])]};
    if (expectation.clientApproval === "required") result.checks.push("Overview client evaluation blocked until exact-host scoped UI approval");
    result.structuredCommunication = structuredCommunication;
    result.archiveRefit = archiveRefit;
    result.rollbackCoexistence = rollbackCoexistence;
    if (rollbackCoexistence) result.checks.push("prior plugin selection and candidate restoration preserve appearance and the ignored legacy document", "rollback predecessor (readable default with old view switch) and candidate (fresh Graph default with direct Graph/Cards controls) preserve settings bytes");
    result.checks.push("structured communication retained after pulse expiry", "authoritative archive preserves readable zoom/camera, canvas, surviving identity and selection without automatic enlargement", "workspace Undo restores the graph");
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ ok: true, output, runtimeVersion: status.version, origin: identity.origin }));
  } catch (error) {
    if (page) {
      if (expectation.clientApproval === "required") {
        const evaluations = await page.evaluate(() => globalThis.__overviewAcceptanceEvaluation ?? null).catch(() => null);
        fs.writeFileSync(path.join(output, "client-approval-failure.json"), JSON.stringify({ evaluations }, null, 2));
      }
      await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
      fs.writeFileSync(path.join(output, "page.txt"), await page.locator("body").innerText().catch(() => ""));
    }
    fs.writeFileSync(path.join(output, "failure.json"), JSON.stringify({ message: error.message, pageErrors, consoleErrors, expectedOfflineErrors, requestTypes: [...new Set(browserRequests)] }, null, 2));
    fs.writeFileSync(path.join(output, "received.json"), JSON.stringify(received, null, 2));
    fs.writeFileSync(path.join(output, "live-rows.json"), JSON.stringify(liveRows, null, 2));
    console.error(`Acceptance failed. Artifacts: ${output}`);
    throw error;
  } finally {
    await browser?.close().catch(() => {});
    await client?.close().catch(() => {});
    daemon.kill("SIGTERM");
    await Promise.race([new Promise(resolve => daemon.once("exit", resolve)), delay(10_000)]);
    if (daemon.exitCode === null) daemon.kill("SIGKILL");
    log.end();
  }
}

module.exports = { readExpectation };
if (require.main === module) run().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
