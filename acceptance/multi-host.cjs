const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

/** Exercise borrowed host APIs with the plugin installed only on the first host. */
async function checkMultipleHosts({ page, cli, env, output, overviewUrl, directory, freePort, waitFor, DaemonClient, WebSocket, runtimeVersion, expectedOfflineErrors, onRemoteShutdown, localClient, localAgent, localProjectId, ensureGraph }) {
  const home = path.join(output, "remote-state");
  fs.mkdirSync(home, { mode: 0o700 });
  const listen = `127.0.0.1:${await freePort()}`;
  const remotePort = new URL(`http://${listen}`).port;
  const providerLog = path.join(output, "remote-provider-operations.jsonl");
  // 0.23.0 workstation supports project grouping; keep the historical .6 gate too.
  const grouped = runtimeVersion === "0.21.5-workstation.6" || /^0\.23\.0-workstation\.\d+$/.test(runtimeVersion);
  if (/^0\.23\.0-workstation\./.test(runtimeVersion)) assert.equal(grouped, true, "0.23 exact host grouping coverage is required");
  if (grouped) {
    // This host normally generates random local IDs. Seed just one isolated
    // project before boot to force a collision with the first daemon.
    const server = "srv_OverviewTest";
    const records = JSON.parse(fs.readFileSync(path.join(output, "state", "projects", "projects.json"), "utf8"));
    const local = records.find(record => record.projectId === localProjectId);
    assert.equal(local.rootPath, directory);
    fs.writeFileSync(path.join(home, "server-id"), server + "\n", { mode: 0o600 });
    fs.mkdirSync(path.join(home, "projects"));
    fs.writeFileSync(path.join(home, "projects", "projects.json"),
      JSON.stringify([{ ...local, projectKey: `host:${server}:${directory}` }]));
  }
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({
    version: 1, daemon: { listen, cors: { allowedOrigins: [new URL(overviewUrl).origin] },
      relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
    features: { webUi: { enabled: true }, dictation: { enabled: false }, voiceMode: { enabled: false } }, pluginsEnabled: true,
    agents: { providers: { "overview-test": { extends: "acp", label: "Overview acceptance provider", command: [process.execPath, path.join(__dirname, "provider.mjs")], env: { OVERVIEW_TEST_PROVIDER_LOG: providerLog } } } },
  }));
  const daemon = spawn(cli, ["daemon", "run", "--home", home], { env: { ...env, PASEO_HOME: home, PASEO_LISTEN: listen }, stdio: ["ignore", "pipe", "pipe"] });
  const log = fs.createWriteStream(path.join(output, "remote-daemon.log"));
  daemon.stdout.pipe(log, { end: false }); daemon.stderr.pipe(log, { end: false });
  let client, stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await client?.close().catch(() => {});
    const exited = new Promise(resolve => daemon.once("exit", resolve));
    daemon.kill("SIGTERM");
    if (daemon.exitCode === null) await Promise.race([exited, delay(5000)]);
    if (daemon.exitCode === null) daemon.kill("SIGKILL");
    log.end();
  };
  try {
    await waitFor(async () => (await fetch(`http://${listen}/`)).ok, "second isolated host");
    client = new DaemonClient({ url: `ws://${listen}/ws`, clientId: "overview-remote-acceptance", webSocketFactory: (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers }) });
    await client.connect();
    assert.equal((await client.getDaemonStatus()).version, runtimeVersion);
    const serverId = client.getLastServerInfoMessage().serverId;
    assert.ok(serverId);
    assert.equal((await client.getPluginCatalog()).some(plugin => plugin.id === "overview"), false);
    const project = grouped ? (await client.listProjects()).projects.find(item => item.projectId === localProjectId)
      : (await client.addProject(directory)).project;
    assert.ok(project);
    await client.renameProject(project.projectId, "Remote acceptance project");
    const workspace = await client.createWorkspace({ source: { kind: "directory", path: directory }, title: "Remote acceptance workspace" });
    const agent = await client.createAgent({ provider: "overview-test", cwd: directory, workspaceId: workspace.workspaceId ?? workspace.workspace?.id, title: "Remote acceptance agent" });
    const wakeups = () => fs.existsSync(providerLog) ? fs.readFileSync(providerLog, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line).operation).filter(operation => operation === "newSession" || operation === "loadSession") : [];
    await waitFor(() => wakeups().includes("newSession"), "remote fixture provider creation");
    await delay(1000);
    const baselineWakeups = wakeups();
    const revealAndClick = async locator => {
      await locator.focus();
      await waitFor(() => locator.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left >= -0.5 && rect.right <= innerWidth + 0.5
          && rect.top >= -0.5 && rect.bottom <= innerHeight + 0.5;
      }), "focused graph node revealed in viewport");
      await locator.click();
    };
    await page.goto(overviewUrl);
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await page.evaluate(({ serverId, listen }) => {
      const key = "@paseo:daemon-registry";
      const entries = JSON.parse(localStorage.getItem(key) || "[]").filter(entry => entry.serverId !== serverId);
      entries.push({ serverId, label: "Remote acceptance", connections: [{ type: "directTcp", endpoint: listen, useTls: false }] });
      localStorage.setItem(key, JSON.stringify(entries));
    }, { serverId, listen });
    await page.reload();
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await ensureGraph(page, "multi-host cold load");
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === 8, "two actual host directories in Overview");
    const displayId = `${encodeURIComponent(serverId)}:project:${encodeURIComponent(project.projectId)}`;
    const remoteAgentId = `${encodeURIComponent(serverId)}:agent:${encodeURIComponent(agent.id)}`;
    const remoteAgent = page.locator(`[data-overview-id="${remoteAgentId}"]`);
    await remoteAgent.waitFor({ state: "visible" });
    assert.deepEqual(wakeups(), baselineWakeups, "Observing a remote host does not start its provider");
    const senderHostId = localClient.getLastServerInfoMessage().serverId;
    // Only the two disposable daemon clients can mutate this fixture. Observe
    // the served plugin without reloading the page between directory changes.
    const group = "lpg_11111111-1111-4111-8111-111111111111";
    const root = page.locator(`[data-overview-id="logical-project/${group}"]`);
    const change = async (fixture, projectId, linked) => {
      const operationId = linked ? "overview-fixture-link" : "overview-fixture-unlink";
      const result = await fixture.setProjectGrouping({
        projectId, logicalGroupId: linked ? group : null, expectedRevision: linked ? 0 : 1,
        expectedLogicalGroupId: linked ? null : group,
        operationId, mutationId: `${operationId}:${fixture.getLastServerInfoMessage().serverId}:${projectId}`,
        operationFingerprint: linked ? "0123456789abcdef" : "fedcba9876543210",
      });
      assert.equal(result.status, "applied");
    };
    if (grouped) {
      assert.equal(localProjectId, project.projectId, "duplicate local project IDs on distinct hosts");
      await change(localClient, localProjectId, true);
      await root.waitFor({ state: "visible" });
      await change(client, project.projectId, true);
      await waitFor(async () => (await root.getAttribute("aria-label"))?.includes("2 hosts"), "live grouped host copies");
      assert.equal(await page.locator('[data-overview-kind="logical-project"]').count(), 1);
      assert.equal(await remoteAgent.getAttribute("data-overview-project"), `logical-project/${group}`);
      const localId = `${encodeURIComponent(senderHostId)}:project:${encodeURIComponent(localProjectId)}`;
      for (const member of [localId, displayId]) {
        assert.equal(await page.locator(`[data-overview-id="${member}"]`).count(), 0, "member project target removed");
      }
      const remoteWorkspace = page.locator(`[data-overview-id="${encodeURIComponent(serverId)}:workspace:${encodeURIComponent(workspace.workspaceId ?? workspace.workspace?.id)}"]`);
      await remoteWorkspace.press("ArrowUp");
      assert.ok(await root.evaluate(element => document.activeElement === element), "workspace's keyboard parent is the logical root");
      await root.press("Enter");
      await page.getByTestId("overview-group-coverage").waitFor({ state: "visible" });
      await page.screenshot({ path: path.join(output, "live-grouped.png") });
      await remoteWorkspace.press("Enter");
      const back = page.getByTestId("overview-back");
      await waitFor(async () => await back.count() === 1 &&
        (await page.getByTestId("overview-scope-title").innerText()).includes("Remote acceptance workspace"), "workspace focus creates a return point");
      await back.click();
      await page.getByTestId("overview-group-coverage").waitFor({ state: "visible" });
      await back.click();
      await waitFor(async () => await page.getByTestId("overview-scope-title").count() === 0, "Back returns to the unscoped graph");
      await change(localClient, localProjectId, false);
      await waitFor(async () => (await root.getAttribute("aria-label"))?.includes("1 host"), "live unlink retains remote singleton");
    }
    await client.sendAgentMessage(agent.id, "Observe the exact cross-host acceptance sender.", {
      sourceAgentId: localAgent.id, sourceAgentServerId: senderHostId,
      messageId: "overview-acceptance-cross-host-contact",
    });
    await revealAndClick(remoteAgent);
    await waitFor(async () => await page.getByTestId("overview-recent-communication").count() > 0
      && (await page.getByTestId("overview-recent-communication").innerText()).includes(localAgent.title),
    "cross-host structured sender resolves to the local agent");
    await page.screenshot({ path: path.join(output, "cross-host-communication.png") });
    await page.getByTestId("overview-details-close").click();
    const wasMoving = await page.getByTestId("overview-motion").getAttribute("aria-label") === "Pause animation";
    if (wasMoving) await page.getByTestId("overview-motion").click();
    const canvas = await page.getByTestId("overview-canvas-host").boundingBox();
    await page.getByTestId("overview-host-filter").click();
    assert.deepEqual(await page.getByTestId("overview-canvas-host").boundingBox(), canvas, "Host menu overlays the graph");
    await page.getByTestId(`overview-host-option-${serverId}`).click();
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === (grouped ? 0 : 1) && (!grouped || await root.count() === 1), "remote host filter");
    const displayedGeometry = () => page.locator('[data-overview-kind]').evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect();
      return { id: node.dataset.overviewId, x: box.x, y: box.y, width: box.width, height: box.height };
    }).sort((a, b) => a.id.localeCompare(b.id)));
    await delay(150);
    const hostFit = await displayedGeometry();
    await page.getByTestId("overview-project-filter").click();
    assert.equal(await page.getByTestId(`overview-project-filter-option-${displayId}`).getAttribute("aria-checked"), "true");
    // Switching automatic All to an explicit one-project set forces a fit
    // without recreating the cluster or changing its paused depth state.
    await page.getByTestId(`overview-project-filter-option-${displayId}`).click();
    await page.getByTestId(`overview-project-filter-option-${displayId}`).click();
    await page.getByTestId("overview-project-filter-apply").click();
    await waitFor(async () => await page.locator('[data-overview-kind]').count() === hostFit.length, "explicit remote project fit");
    await delay(150);
    const explicitFit = await displayedGeometry();
    assert.deepEqual(hostFit.map(node => node.id), explicitFit.map(node => node.id));
    for (let index = 0; index < hostFit.length; index++) for (const key of ["x", "y", "width", "height"])
      assert.ok(Math.abs(hostFit[index][key] - explicitFit[index][key]) < 0.5, "Host narrowing fits the settled catalogue, matching explicit project Apply");
    if (wasMoving) await page.getByTestId("overview-motion").click();
    await revealAndClick(remoteAgent);
    await page.getByTestId("overview-open-chat").click();
    await page.waitForURL(url => url.pathname.includes(`/h/${serverId}/`) && decodeURIComponent(url.pathname).includes(`/workspace/${workspace.workspaceId ?? workspace.workspace?.id}`));
    await page.goto(overviewUrl);
    await page.getByTestId("overview-screen").waitFor({ state: "visible" });
    await ensureGraph(page, "multi-host return");
    await page.getByTestId("overview-host-filter").click();
    await page.getByTestId("overview-host-option-all").click();
    await waitFor(async () => await page.locator('[data-overview-kind="project"]').count() === (grouped ? 7 : 8), "All hosts restored");
    if (grouped) {
      await root.waitFor({ state: "visible" });
      await change(client, project.projectId, false);
      await root.waitFor({ state: "detached" });
      await remoteAgent.waitFor({ state: "visible" });
    }
    onRemoteShutdown(remotePort);
    await stop();
    await waitFor(async () => (await page.getByTestId("overview-host-filter").getAttribute("aria-label"))?.includes("offline") || (await page.locator("body").innerText()).toLowerCase().includes("offline"), "remote offline indicator");
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 8, "Disconnected host retains its known graph");
    await page.screenshot({ path: path.join(output, "two-hosts-offline.png") });
    return { ok: true, liveGrouping: grouped, duplicateProjectIds: localProjectId === project.projectId, pluginInstalledOnRemote: false, projectCount: 8, remoteChatHost: serverId, passiveRemoteObservation: true, hostFilterRefit: true, explicitGraphView: true, graphDefault: true,
      structuredCommunication: { senderHostId, recipientHostId: serverId, senderAgentId: localAgent.id, recipientAgentId: agent.id }, expectedOfflineErrors };
  } finally { await stop(); }
}

module.exports = { checkMultipleHosts };
