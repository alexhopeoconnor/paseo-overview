const { build } = require('/fork/node_modules/esbuild');
const { chromium } = require('/fork/node_modules/playwright');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');

const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const node = (page, id) => page.locator(`[data-overview-id="${id}"]`);
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const inspect = page => page.evaluate(() => {
  const bounds = element => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  };
  return [...document.querySelectorAll('[data-overview-kind]')].map(element => ({
    id: element.dataset.overviewId, kind: element.dataset.overviewKind,
    role: element.dataset.overviewRole, avatar: element.dataset.overviewAvatar,
    highlighted: element.dataset.overviewHighlighted,
    members: JSON.parse(element.dataset.overviewMembers || '[]'),
    box: bounds(element), text: element.innerText,
  }));
});
// Observe actual settled geometry rather than freezing a partially animated
// initial reference. This is a readiness condition, not a larger tolerance.
async function waitForSettledGeometry(page, label) {
  const deadline = Date.now() + 30000;
  let reference = null, stable = 0;
  while (Date.now() < deadline) {
    await settle(page);
    const current = await inspect(page);
    const same = reference && current.length === reference.length && current.every(item => {
      const prior = reference.find(value => value.id === item.id);
      return prior && ['x','y','width','height'].every(axis => Math.abs(item.box[axis] - prior.box[axis]) < 0.1);
    });
    if (same) { if (++stable >= 3) return current; }
    else { reference = current; stable = 0; }
  }
  throw new Error(`Timed out waiting for settled geometry: ${label}`);
}
async function waitForSettledQuietGraph(page) {
  await page.waitForFunction(() => {
    const t = window.overviewTest.telemetry(), graph = t.graphs[1];
    if (!graph || t.graphFrames.length < 6) return false;
    const widths = t.graphFrames.slice(-6).map(frame => frame.find(item => item.id === graph.id)?.width);
    return widths.every(Number.isFinite) && Math.max(...widths)-Math.min(...widths) < 0.1;
  }, null, { timeout: 30000, polling: 'raf' });
}
async function waitForClampedAnimationSeconds(page, seconds) {
  await page.waitForFunction(target => {
    const times=window.overviewTest.telemetry().frameTimes;
    if (times.length < 4) return false;
    let effective=0;
    for (let i=1;i<times.length;i++) effective+=Math.min(0.05,Math.max(0,(times[i]-times[i-1])/1000));
    return effective >= target;
  }, seconds, {timeout:30000,polling:'raf'});
}

function sameGeometry(before, after) {
  assert.deepEqual(after.map(item => item.id).sort(), before.map(item => item.id).sort());
  for (const prior of before) {
    const next = after.find(item => item.id === prior.id);
    for (const axis of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(next.box[axis] - prior.box[axis]) < 1, `${prior.id} moved on ${axis}: ${prior.box[axis]} -> ${next.box[axis]}`);
    }
  }
}
function sameReadableTopology(before, after) {
  assert.deepEqual(after.map(item => item.id).sort(), before.map(item => item.id).sort());
  for (const prior of before) {
    const next = after.find(item => item.id === prior.id);
    assert.deepEqual(next.bounds, prior.bounds, `${prior.id} changed its local footprint`);
    assert.equal(next.scale, 1, `${prior.id} left readable natural scale`);
    assert.ok(Number.isFinite(next.position.x) && Number.isFinite(next.position.y), `${prior.id} has a finite packed position`);
  }
}
function checkRepresentation(nodes) {
  const native = nodes.flatMap(item => item.kind === 'provider-subagent' ? [item.id] : item.members.filter(id => /^n\d+$/.test(id)));
  assert.equal(new Set(native).size, native.length);
  assert.deepEqual(native.sort(), Array.from({ length: 43 }, (_, index) => `n${index}`).sort());
  for (const id of ['n0', 'n1', 'n2', 'n6']) assert.ok(nodes.some(item => item.id === id), `${id} must stay visible`);
}

// Optional captured-scale replay. The model is sanitized by the fixture owner;
// timings here are browser diagnostics, not hardware or actual Firefox evidence.
async function capturedReplay(browser, fixturePath, errors) {
  const fixture = JSON.parse(await fs.readFile(fixturePath, 'utf8'));
  assert.equal(fixture.schemaVersion, 1);
  assert.ok(Array.isArray(fixture.layoutSequence) && fixture.layoutSequence.length > 0);
  const html = '<!doctype html><html><style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#f7f8fb;font-family:Arial,sans-serif}header{height:56px}#graph{position:relative;width:100%;height:calc(100vh - 56px)}</style><header>Sanitised captured workload</header><main id="graph"></main></html>';
  const opened = [];
  try {
    for (const label of ['first', 'second']) {
      const sequence = fixture.layoutSequence.filter(stage => stage.opening === label);
      assert.ok(sequence.length > 0, `Captured ${label} opening has stages`);
      const first = sequence[0];
      const tab = await browser.newPage({ viewport: { width: first.width, height: first.height + 56 } });
      opened.push(tab);
      tab.on('pageerror', error => errors.push(error.message));
      const start = Date.now();
      await tab.setContent(html);
      await tab.addScriptTag({ path: `${output}/renderer.js` });
      await tab.evaluate(() => window.overviewTest.motion(false));
      const stages = [];
      let lastInputStart = start;
      for (const stage of sequence) {
        assert.ok(stage.model && Number.isFinite(stage.width) && Number.isFinite(stage.height));
        await tab.setViewportSize({ width: stage.width, height: stage.height + 56 });
        lastInputStart = Date.now();
        const updateMs = await tab.evaluate(({ model, name, options }) => {
          const start = performance.now();
          window.overviewTest.loadCaptured(model, name, options);
          return performance.now() - start;
        }, stage);
        await settle(tab);
        stages.push({ name: stage.name, updateMs, nodes: await tab.locator('[data-overview-id]').count() });
      }
      assert.ok(stages.at(-1).nodes > 0, 'Captured final stage renders nodes');
      assert.deepEqual(await tab.evaluate(() => window.overviewTest.state.errors), []);
      const openingThroughTwoFramesMs = Date.now() - start;
      await tab.screenshot({ path: `${output}/captured-${label}.png` });
      const lastInputToScreenshotMs = Date.now() - lastInputStart;
      tab.replayEvidence = { label, openingThroughTwoFramesMs, lastInputToScreenshotMs, stages };
    }
    const first = opened[0];
    const visibilityBefore = await first.evaluate(() => document.visibilityState);
    const focusStart = Date.now();
    await first.bringToFront();
    await settle(first);
    const focusAndTwoFramesMs = Date.now() - focusStart;
    const visibilityAfter = await first.evaluate(() => document.visibilityState);
    // This invokes the renderer API explicitly; it does not simulate an OS minimize.
    await first.evaluate(() => window.overviewTest.visibility(false));
    const fixtureStart = Date.now();
    await first.evaluate(() => window.overviewTest.visibility(true));
    await settle(first);
    const fixtureSetVisibleAndTwoFramesMs = Date.now() - fixtureStart;
    assert.ok(await first.locator('[data-overview-id]').count() > 0);
    assert.deepEqual(await first.evaluate(() => window.overviewTest.state.errors), []);
    const interactions = {};
    const agent = first.locator('[data-overview-kind="agent"], [data-overview-kind="provider-subagent"]').first();
    if (await agent.count()) {
      const id = await agent.getAttribute('data-overview-id');
      await agent.focus(); await settle(first);
      const inputStart = Date.now();
      await agent.click();
      await settle(first);
      interactions.pointerSelectionMs = Date.now() - inputStart;
      assert.equal(await first.evaluate(() => window.overviewTest.state.selected), id);
      await first.screenshot({ path: `${output}/captured-selected.png` });
    } else interactions.selection = 'No selectable agent in captured final model';
    const group = first.locator('[data-overview-kind="completed-group"]').first();
    if (await group.count()) {
      const id = await group.getAttribute('data-overview-id');
      const members = JSON.parse(await group.getAttribute('data-overview-members') || '[]');
      await group.focus(); await settle(first);
      await group.click(); await settle(first);
      assert.ok(members.length > 1);
      for (const member of members) assert.equal(await node(first, member).count(), 1);
      const collapse = first.locator(`[data-overview-collapse="${id}"]`);
      await collapse.focus(); await settle(first);
      await collapse.click(); await settle(first);
      assert.equal(await node(first, id).count(), 1);
      interactions.groupMembers = members.length;
    } else interactions.group = 'No collapsed group in captured final model';
    const model = fixture.layoutSequence.filter(stage => stage.opening === 'first').at(-1).model;
    const projectId = model.projects[0]?.id;
    if (projectId) {
      await first.evaluate(id => window.overviewTest.filter([id]), projectId); await settle(first);
      assert.deepEqual((await first.evaluate(() => window.overviewTest.filterEvidence())).visible, [projectId]);
      await first.evaluate(() => window.overviewTest.filter(null)); await settle(first);
      interactions.filter = 'single project and restore';
    }
    const priorViewport = first.viewportSize();
    await first.setViewportSize({ width: Math.max(640, priorViewport.width - 200), height: Math.max(500, priorViewport.height - 100) });
    await settle(first);
    assert.ok(await first.locator('[data-overview-kind="project"]').count() > 0);
    await first.screenshot({ path: `${output}/captured-resized.png` });
    await first.setViewportSize(priorViewport); await settle(first);
    await first.evaluate(() => window.overviewTest.connection('disconnected')); await settle(first);
    await first.evaluate(() => window.overviewTest.connection('connected')); await settle(first);
    assert.ok(await first.locator('[data-overview-kind="project"]').count() > 0);
    interactions.recovery = 'fixture disconnected and reconnected';
    const endpoint = model.edges.find(edge => edge.kind === 'delegation' && model.nodes.some(item => item.id === edge.source))?.source;
    if (endpoint) {
      const before = await first.evaluate(() => window.overviewTest.delegationEvidence());
      assert.ok(before.length > 0, 'Captured scene exposes visible delegation lines before activity');
      assert.ok(before.every(line => line.matched), 'Visible delegation lines match overlay routes before activity');
      assert.equal(await first.evaluate(id => { window.overviewTest.motion(true); return window.overviewTest.capturedActivity(id); }, endpoint), true);
      await first.waitForTimeout(1400);
      const after = await first.evaluate(() => window.overviewTest.delegationEvidence());
      assert.ok(after.length > 0, 'Captured scene exposes visible delegation lines after activity');
      assert.ok(after.every(line => line.matched), 'Visible delegation lines match overlay routes after activity');
      assert.deepEqual(after.map(line => line.points), before.map(line => line.points),
        'Activity must not move delegation endpoints or change the route');
      interactions.delegations = { before: before.length, after: after.length, lineGeometryChanged: false };
    } else interactions.delegations = 'No delegation source in captured final model';
    assert.deepEqual(await first.evaluate(() => window.overviewTest.state.errors), []);
    return { openings: opened.map(tab => tab.replayEvidence), focusAndTwoFramesMs, visibilityBefore, visibilityAfter, interactions,
      fixtureSetVisibleAndTwoFramesMs, limitation: 'Independent headless Chromium page contexts with SwiftShader. Opening and focus timings include harness scheduling and are not full app hydration or input-response measurements. Screenshot timing is an upper bound. Explicit setVisible is not browser hiding or minimization.' };
  } finally {
    for (const tab of opened) await tab.close();
  }
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  await build({ entryPoints: ['/plugin/acceptance/renderer-entry.ts'], nodePaths: ['/fork/node_modules'], bundle: true, format: 'iife', platform: 'browser', target: 'es2020', outfile: `${output}/renderer.js` });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  let page;
  try {
    page = await browser.newPage({ viewport: { width: 1516, height: 1220 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<!doctype html><html><style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#f7f8fb;font-family:Arial,sans-serif}header{height:56px;padding:18px 24px;color:#18223b;font-weight:600;border-bottom:1px solid #dbe1ec}#graph{position:relative;width:100%;height:calc(100vh - 56px)}</style><header>Overview · Sanitised acceptance fixture</header><main id="graph"></main></html>');
    await page.addScriptTag({ path: `${output}/renderer.js` });
    for (const stage of ['loadProjects', 'loadWorkspaces', 'loadManaged', 'loadNative']) {
      await page.evaluate(name => window.overviewTest[name](), stage);
      await page.waitForTimeout(150);
    }
    await waitForSettledGeometry(page, 'initial graph before pause');
    await page.evaluate(() => window.overviewTest.motion(false));
    await settle(page);
    assert.equal(await page.locator('canvas').count(), 1);
    const full = await inspect(page);
    assert.equal(full.filter(item => item.kind === 'project').length, 7);
    assert.equal(full.filter(item => item.kind === 'workspace').length, 14);
    checkRepresentation(full);
    assert.equal(full.find(item => item.id === 'a0-0').role, 'agent');
    assert.equal(full.find(item => item.id === 'a0-3').role, 'subagent', 'Managed subordinate uses child styling');
    assert.equal(full.find(item => item.id === 'a8-0').role, 'agent', 'Remote delegation retains workspace ownership');
    assert.ok(full.filter(item => ['agent', 'provider-subagent'].includes(item.kind)).every(item => item.avatar.length > 0));
    await page.screenshot({ path: `${output}/desktop-full.png` });

    const group = full.find(item => item.kind === 'completed-group' && item.members.includes('n9'));
    assert.ok(full.some(item => item.kind === 'agent' && item.id === 'a2-0'),
      'A workspace-level singleton remains individually visible');
    assert.ok(full.some(item => item.id === 'n6'), 'An error-attention member is not collapsed');
    const background = full.filter(item => item.kind === 'project' && item.id !== 'p0');
    const backgroundLayout = current => current.filter(item => background.some(root => root.id === item.id));
    assert.ok(group && group.members.length > 1);
    assert.match(await node(page, group.id).getAttribute('aria-label'), /1 unread/i,
      'A grouped unread completion remains readable before expansion');
    assert.equal(await node(page, 'n9').count(), 0, 'The ordinary unread completion remains grouped');
    const groupWorkspace = await node(page, group.id).getAttribute('data-overview-workspace');
    assert.ok(groupWorkspace, 'Inactive group retains its owning workspace identity');
    await node(page, group.id).focus();
    await page.keyboard.press('Enter');
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'workspace', id: groupWorkspace }, 'Keyboard group activation focuses its workspace');
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), null, 'A synthetic group is never selected as an agent');
    assert.equal(await page.getByTestId('overview-group-list').count(), 0, 'Group activation opens no inspection dialog');
    for (const id of group.members) assert.equal(await node(page, id).count(), 1, 'Direct activation expands each original member');
    assert.match(await node(page, 'n9').getAttribute('aria-label'), /unread result/i,
      'The expanded real member retains its unread status');
    await page.locator(`[data-overview-collapse="${group.id}"]`).click();
    await page.evaluate(() => window.overviewTest.focus(null));
    await settle(page);
    assert.equal(await node(page, group.id).count(), 1, 'Collapse restores the same group identity');
    sameGeometry(full, await inspect(page));
    const focusLayout = backgroundLayout(await page.evaluate(() => window.overviewTest.layoutEvidence()));
    await node(page, 'p0').click();
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'project', id: 'p0' });
    assert.notDeepEqual((await inspect(page)).map(item => item.box), full.map(item => item.box), 'Project focus moves the graph camera');
    assert.equal(await node(page, group.id).count(), 1, 'Focus preserves explicit group choices');
    sameReadableTopology(focusLayout, backgroundLayout(await page.evaluate(() => window.overviewTest.layoutEvidence())));
    await page.screenshot({ path: `${output}/desktop-project.png` });
    await node(page, 'w0').click();
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'workspace', id: 'w0' });
    await node(page, group.id).click();
    await settle(page);
    for (const id of group.members) assert.equal(await node(page, id).count(), 1);
    sameReadableTopology(focusLayout, backgroundLayout(await page.evaluate(() => window.overviewTest.layoutEvidence())));
    await page.screenshot({ path: `${output}/desktop-expanded.png` });
    const collapse = page.locator(`[data-overview-collapse="${group.id}"]`);
    assert.equal(await collapse.innerText(), `Collapse ${group.members.length}`);
    assert.equal(await collapse.evaluate(button => button.scrollWidth <= button.clientWidth), true, 'Measured control fits its full label');
    await collapse.click();
    await settle(page);
    assert.equal(await node(page, group.id).count(), 1);
    sameReadableTopology(focusLayout, backgroundLayout(await page.evaluate(() => window.overviewTest.layoutEvidence())));

    await node(page, 'n0').focus();
    await page.waitForFunction(() => {
      const rect = document.querySelector('[data-overview-id="n0"]').getBoundingClientRect();
      return rect.top >= 56 && rect.bottom <= innerHeight;
    }, null, { timeout: 7000, polling: 'raf' });
    await node(page, 'n0').click();
    await settle(page);
    const selected = await inspect(page);
    for (const id of ['n0', 'a0-0', 'w0', 'p0']) assert.equal(selected.find(item => item.id === id).highlighted, 'true');
    await page.screenshot({ path: `${output}/desktop-selected.png` });
    const avatars = selected.map(item => [item.id, item.avatar]);
    await page.evaluate(() => { window.overviewTest.visibility(false); window.overviewTest.visibility(true); window.overviewTest.refresh(); });
    await settle(page);
    sameGeometry(selected, await inspect(page));
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'n0');
    assert.deepEqual((await inspect(page)).map(item => [item.id, item.avatar]), avatars);

    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), null);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.overviewTest.state.focused), null);
    await settle(page);
    sameGeometry(full, await inspect(page));
    // Reset is a readable default, distinct from Back's retained camera history.
    // Establish that default before checking wheel/reset and pan/reset round trips.
    await page.locator('#overview-graph-reset').click();
    await settle(page);
    const beforeWheel = await inspect(page);
    const wheelLayout = await page.evaluate(() => window.overviewTest.layoutEvidence());
    const wheelBuilds = await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds);
    await page.mouse.move(760, 500);
    await page.mouse.wheel(0, 600);
    await settle(page);
    const afterWheel = await inspect(page);
    assert.notDeepEqual(afterWheel.map(item => item.box), beforeWheel.map(item => item.box), 'Plain wheel changes the graph camera');
    assert.deepEqual(await page.evaluate(() => window.overviewTest.layoutEvidence()), wheelLayout, 'Wheel zoom retains world layout');
    assert.equal(await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds), wheelBuilds, 'Wheel zoom does not rebuild layout');
    await page.locator('#overview-graph-reset').click();
    await settle(page);
    sameGeometry(beforeWheel, await inspect(page));
    const beforePan = await inspect(page);
    const canvasBox = await page.locator('canvas').boundingBox();
    await page.mouse.move(canvasBox.x + 24, canvasBox.y + canvasBox.height - 24);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 104, canvasBox.y + canvasBox.height - 84, { steps: 6 });
    await page.mouse.up();
    await settle(page);
    assert.notDeepEqual((await inspect(page)).map(item => item.box), beforePan.map(item => item.box), 'Pointer drag pans the graph camera');
    assert.deepEqual(await page.evaluate(() => window.overviewTest.layoutEvidence()), wheelLayout, 'Pointer pan retains world layout');
    assert.equal(await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds), wheelBuilds, 'Pointer pan does not rebuild layout');
    await page.locator('#overview-graph-reset').click();
    await settle(page);
    sameGeometry(beforePan, await inspect(page));
    const beforeIcon = await inspect(page);
    await page.evaluate(() => { window.overviewTest.resetTelemetry(); window.overviewTest.updateIcon(); });
    await settle(page);
    sameGeometry(beforeIcon, await inspect(page));
    const metadataUpdate = await page.evaluate(() => window.overviewTest.telemetry());
    assert.ok(metadataUpdate.layoutBuilds > 0, 'Metadata acceptance exercises rematerialized layout nodes');
    assert.equal(metadataUpdate.routeSyncs, 0, 'Metadata-only changes retain unchanged project route geometry');

    await node(page, 'w0').click();
    await page.evaluate(() => { window.overviewTest.motion(true); window.overviewTest.activity(); });
    await page.waitForTimeout(200);
    const bubble = page.locator('[data-overview-bubble="n0"]');
    await bubble.waitFor({ state: 'visible' });
    const bubbleText = await bubble.innerText();
    assert.ok(bubbleText.includes('Command finished'));
    assert.ok(bubbleText.length < 600, 'A long event remains a bounded preview');
    const bubbleBox = await bubble.boundingBox(), sourceBox = await node(page, 'n0').boundingBox();
    assert.ok(bubbleBox.height < 120 && bubbleBox.width < 360, 'Bubble has a compact measured footprint');
    assert.ok(Math.hypot(bubbleBox.x - sourceBox.x, bubbleBox.y - sourceBox.y) < 420, 'Bubble stays near its source');
    await page.screenshot({ path: `${output}/desktop-activity.png` });
    await bubble.hover();
    const inspectedBeforeDisconnect = await page.evaluate(() => window.overviewTest.state.selected);
    await page.evaluate(() => window.overviewTest.connection('disconnected'));
    await settle(page);
    assert.equal(await page.locator('[data-overview-bubble]').count(), 0, 'Disconnect clears even held activity previews');
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), inspectedBeforeDisconnect, 'Disconnect preserves selection');
    await page.evaluate(() => window.overviewTest.connection('connected'));
    await settle(page);
    assert.equal(await page.locator('[data-overview-bubble]').count(), 0, 'Reconnect does not replay the cleared preview');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => window.overviewTest.motion(false));
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1024, height: 900 });
    await settle(page);
    checkRepresentation(await inspect(page));
    await page.screenshot({ path: `${output}/desktop-compact.png` });
    await page.evaluate(() => window.overviewTest.dark());
    await settle(page);
    await page.screenshot({ path: `${output}/desktop-dark.png` });

    // Exercise real scale transforms and pulse rendering together, without debug hooks in the product.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 1516, height: 1220 });
    await page.mouse.move(4, 4);
    await page.evaluate(() => window.overviewTest.depthFixture());
    await page.waitForTimeout(150);
    const depthBefore = await inspect(page);
    const delegationBefore = await page.evaluate(() => window.overviewTest.delegationEvidence());
    const graphBefore = (await page.evaluate(() => window.overviewTest.telemetry())).graphs;
    const regions = graphBefore.slice(0, 2).map(graph => ({ x: graph.x - 45, y: graph.y - 45, width: graph.width + 90, height: graph.height + 90 }));
    const beforeIllumination = await page.evaluate(regions => window.overviewTest.ambientEvidence('local', 3, regions), regions);
    await page.evaluate(() => { window.overviewTest.motion(true); window.overviewTest.resetTelemetry(); window.overviewTest.burst(); });
    await settle(page);
    assert.ok((await page.evaluate(() => window.overviewTest.telemetry())).pulseUpdates >= 2, 'Activity depth preserves real travelling pulse updates');
    const pulseTheme = await page.evaluate(() => {
      const before = window.overviewTest.pulseEvidence();
      window.overviewTest.theme(false);
      return { before, after: window.overviewTest.pulseEvidence() };
    });
    assert.ok(pulseTheme.before.length > 0, 'Theme acceptance observes an existing fibre journey');
    assert.deepEqual(pulseTheme.after.map(item => item.id), pulseTheme.before.map(item => item.id), 'Theme change preserves existing journeys');
    assert.notDeepEqual(pulseTheme.after.map(item => item.colours), pulseTheme.before.map(item => item.colours), 'Theme updates the materials of pulses already in flight');
    await page.evaluate(() => window.overviewTest.theme(true));
    await page.waitForTimeout(1800);
    const depthAfter = await inspect(page);
    const delegationAfter = await page.evaluate(() => window.overviewTest.delegationEvidence());
    assert.ok(delegationBefore.length > 0 && delegationAfter.length === delegationBefore.length, 'Depth fixture retains visible delegation lines');
    assert.ok(delegationAfter.every(line => line.matched), 'Delegation line buffers match overlay routes during activity');
    assert.deepEqual(delegationAfter.map(line => line.points), delegationBefore.map(line => line.points), 'Activity retains delegation route geometry');
    const depthTelemetry = await page.evaluate(() => window.overviewTest.telemetry());
    assert.ok(depthTelemetry.maximumFieldBuildsPerFrame <= 1, 'Project updates, clock advance and arrivals share one field flush per render');
    assert.ok((await page.evaluate(() => window.overviewTest.geometryEvidence())).maximumNodeError < 0.001,
      'HTML nodes use the exact committed Three.js project transforms');
    sameGeometry(depthBefore, depthAfter);
    const graphAfter = (await page.evaluate(() => window.overviewTest.telemetry())).graphs;
    for (const before of graphBefore) {
      const after = graphAfter.find(item => item.id === before.id);
      assert.ok(Math.abs((after.x + after.width / 2) - (before.x + before.width / 2)) < 1.5 && Math.abs((after.y + after.height / 2) - (before.y + before.height / 2)) < 1.5, 'Packed graph centres stay fixed');
      assert.ok(Math.abs(after.width - before.width) < 0.5 && Math.abs(after.height - before.height) < 0.5,
        'Activity retains packed graph dimensions');
    }
    const spatial = await page.evaluate(() => window.overviewTest.spatialEvidence());
    for (const project of spatial) assert.ok(Math.abs(project.viewDepth * project.scaleMultiplier - 1000) < 0.001,
      'Cloud depth and final graph scale use one projection');
    assert.ok(spatial[0].energy > spatial[1].energy, 'Owned activity energises the busy cloud');
    const feeds = await page.evaluate(() => window.overviewTest.feedEvidence());
    assert.ok(feeds.admitted > 0, 'Fresh events admit bounded background feeds');
    await page.screenshot({ path: `${output}/desktop-depth-dark.png` });
    await page.evaluate(() => window.overviewTest.theme(false));
    await settle(page);
    await page.screenshot({ path: `${output}/desktop-depth-light.png` });
    await page.evaluate(() => window.overviewTest.theme(true));
    const afterIllumination = await page.evaluate(regions => window.overviewTest.ambientEvidence('local', 3, regions), regions);
    const illuminationGain = afterIllumination.local.map((region, index) => region.meanAlpha - beforeIllumination.local[index].meanAlpha);
    assert.ok(illuminationGain[0] > 0.05, `Rendered cloud responds to real activity: ${JSON.stringify(illuminationGain)}`);
    const inspecting = await node(page, 'depth-a').boundingBox();
    await page.mouse.move(inspecting.x + inspecting.width / 2, inspecting.y + inspecting.height / 2);
    await page.waitForTimeout(75);
    const heldDepth = (await inspect(page)).filter(item => ['p0', 'depth-a'].includes(item.id));
    await page.evaluate(() => window.overviewTest.burst());
    await page.waitForTimeout(300);
    sameGeometry(heldDepth, (await inspect(page)).filter(item => ['p0', 'depth-a'].includes(item.id)));
    await node(page, 'depth-a').click();
    await page.mouse.move(4, 4);
    await page.waitForTimeout(250);
    sameGeometry(heldDepth, (await inspect(page)).filter(item => ['p0', 'depth-a'].includes(item.id)));

    // Pause freezes influence values even when fresh work arrives; observations still update.
    await page.evaluate(() => window.overviewTest.motion(false));
    await settle(page);
    const frozenField = await page.evaluate(() => window.overviewTest.fieldEvidence());
    await page.evaluate(() => window.overviewTest.burst());
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.fieldEvidence()), frozenField, 'Fresh activity does not move the paused grid');
    await page.evaluate(() => window.overviewTest.motion(true));

    // A quiet project's focused elevation must not leak into its full-view scale.
    await page.evaluate(() => { window.overviewTest.depthFixture(); window.overviewTest.resetTelemetry(); window.overviewTest.motion(true); });
    await page.waitForTimeout(900);
    await waitForSettledQuietGraph(page);
    const quietBefore = (await page.evaluate(() => window.overviewTest.telemetry())).graphs[1];
    await page.evaluate(() => { window.overviewTest.resetTelemetry(); window.overviewTest.focus({ kind: 'project', id: 'p1' }); });
    await page.waitForTimeout(1000);
    await waitForSettledQuietGraph(page);
    await page.evaluate(() => { window.overviewTest.resetTelemetry(); window.overviewTest.focus(null); });
    await page.waitForTimeout(1400);
    // Renderer caps transform dt to 0.05 seconds per rendered frame. Wait for
    // the original 1.4 seconds of effective animation, still within a bound.
    await waitForClampedAnimationSeconds(page, 1.4);
    const returned = await page.evaluate(() => window.overviewTest.telemetry());
    const widths = returned.graphFrames.map(frame => frame.find(graph => graph.id === quietBefore.id)?.width).filter(Number.isFinite);
    const effectiveSeconds = returned.frameTimes.slice(1).reduce((sum, time, index) => sum + Math.min(0.05, Math.max(0, (time - returned.frameTimes[index]) / 1000)), 0);
    await fs.writeFile(`${output}/quiet-readiness.json`, JSON.stringify({ quietBefore, widths, frameTimes: returned.frameTimes, effectiveSeconds, minimumEffectiveSeconds: 1.4 }, null, 2));
    assert.ok(effectiveSeconds >= 1.4, 'Quiet return has at least 1.4 seconds of clamped animation time');
    assert.ok(widths.length > 3);
    assert.ok(widths.every(width => Math.abs(width - quietBefore.width) < 0.5), 'Focus and unfocus retain quiet project dimensions');
    await page.evaluate(() => window.overviewTest.motion(false));
    await settle(page);
    const pausedReturn = await inspect(page);
    await page.evaluate(() => window.overviewTest.focus({ kind: 'project', id: 'p1' }));
    await settle(page);
    await page.evaluate(() => window.overviewTest.focus(null));
    await settle(page);
    sameGeometry(pausedReturn, await inspect(page));
    await page.evaluate(() => window.overviewTest.motion(true));
    await settle(page);
    sameGeometry(pausedReturn, await inspect(page));

    // Keep quiet projects present so subtle cloud motion is tested; an empty room
    // intentionally has no invented activity feeds.
    await page.evaluate(() => window.overviewTest.depthFixture());
    await page.evaluate(() => window.overviewTest.motion(true));
    await page.waitForTimeout(700);
    const ambientEvidence = await page.evaluate(() => window.overviewTest.ambientEvidence('moving'));
    assert.ok(ambientEvidence.visiblePixels > 800, `Room has meaningful visible structure (${JSON.stringify(ambientEvidence)})`);
    await page.evaluate(() => { window.overviewTest.resetTelemetry(); window.overviewTest.burst(); });
    await page.waitForTimeout(350);
    const renderedMovement = await page.evaluate(() => window.overviewTest.ambientEvidence('moving'));
    assert.ok(renderedMovement.changedPixels > 100, `Actual room/cloud/feed pixels move: ${renderedMovement.changedPixels}`);
    await page.waitForTimeout(3500);
    const feedArrival = await page.evaluate(() => window.overviewTest.feedEvidence());
    assert.ok(feedArrival.arrivals > 0 && feedArrival.arrivals <= feedArrival.admitted, 'Admitted streams arrive without duplicate callbacks');
    assert.ok(feedArrival.lastArrival, 'An arrival reports its actual terminal');
    assert.ok(['floor', 'wall'].includes(feedArrival.lastArrival.endpoint.surface)
      && Number.isFinite(feedArrival.lastArrival.endpoint.u) && Number.isFinite(feedArrival.lastArrival.endpoint.v),
    'Arrival carries a finite current-route SurfacePoint');
    assert.ok(feedArrival.lastArrival.energy > 0 && feedArrival.lastArrival.energy <= 1
      && feedArrival.lastArrival.ageSeconds >= 0, 'Arrival carries bounded energy and visual-age overshoot');
    await page.evaluate(() => { window.overviewTest.appearance({ background: 'static' }); window.overviewTest.motion(false); });
    await settle(page);
    const fieldBeforeIdle = await page.evaluate(() => window.overviewTest.fieldEvidence());
    await page.evaluate(() => window.overviewTest.resetTelemetry());
    await page.waitForTimeout(300);
    assert.equal((await page.evaluate(() => window.overviewTest.telemetry())).frames, 0, 'Static paused scene needs no animation frames');
    assert.deepEqual(await page.evaluate(() => window.overviewTest.fieldEvidence()), fieldBeforeIdle);
    await page.evaluate(() => window.overviewTest.theme(false));
    await settle(page);
    const lightGrid = await page.evaluate(() => window.overviewTest.ambientEvidence('theme'));
    await page.evaluate(() => window.overviewTest.theme(true));
    await settle(page);
    const darkGrid = await page.evaluate(() => window.overviewTest.ambientEvidence('theme'));
    assert.ok(lightGrid.visiblePixels > 800 && darkGrid.visiblePixels > 800, 'Both themes render the floor and wall');
    // Transparent pixels use different coverage in each palette; an average
    // premultiplied RGB value over those different masks is not a colour metric.
    assert.ok(darkGrid.changedPixels > 800 && Math.abs(lightGrid.meanAlpha - darkGrid.meanAlpha) > 1,
      'Effective theme changes rendered room palette and contrast');
    assert.deepEqual(await page.evaluate(() => window.overviewTest.shaderLogs()), [], 'All visible background shaders compile');
    await page.evaluate(() => window.overviewTest.appearance({ background: 'off' }));
    await settle(page);
    const offResources = await page.evaluate(() => window.overviewTest.resourceEvidence());
    await page.evaluate(() => window.overviewTest.appearance({ background: 'animated' }));
    await settle(page);
    assert.ok((await page.evaluate(() => window.overviewTest.resourceEvidence())).drawCalls > offResources.drawCalls, 'Off removes background drawing');
    // Settings preserve scope/selection; explicit focus remains useful with depth off.
    await page.evaluate(() => window.overviewTest.appearance({ depth: 'off' }));
    await page.evaluate(() => window.overviewTest.focus({ kind: 'project', id: 'p1' }));
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'project', id: 'p1' });
    await page.evaluate(() => { window.overviewTest.focus(null); window.overviewTest.appearance({ depth: 'balanced' }); window.overviewTest.empty(); window.overviewTest.motion(true); });
    await page.waitForTimeout(100);
    await page.evaluate(() => window.overviewTest.resetTelemetry());
    await page.waitForTimeout(500);
    const ambientAfter = await page.evaluate(() => window.overviewTest.telemetry());
    assert.ok(ambientAfter.frames <= 18, `Background scheduling stays bounded (${ambientAfter.frames} frames)`);
    assert.equal(ambientAfter.layoutBuilds, 0, 'Background ticks do not rebuild layout');
    assert.equal(ambientAfter.fieldBuilds, 0, 'Particle phase and empty-room transit do not rebuild the field');
    assert.equal(ambientAfter.fieldUploads, 0, 'Unchanged fields are not uploaded');
    for (const mode of ['pause', 'reduce', 'hidden', 'disconnected']) {
      if (mode === 'pause') await page.evaluate(() => window.overviewTest.motion(false));
      if (mode === 'reduce') { await page.evaluate(() => window.overviewTest.motion(true)); await page.emulateMedia({ reducedMotion: 'reduce' }); }
      if (mode === 'hidden') { await page.emulateMedia({ reducedMotion: 'no-preference' }); await page.evaluate(() => window.overviewTest.visibility(false)); }
      if (mode === 'disconnected') await page.evaluate(() => { window.overviewTest.visibility(true); window.overviewTest.connection('disconnected'); });
      await settle(page);
      await page.evaluate(() => window.overviewTest.resetTelemetry());
      await page.waitForTimeout(250);
      assert.equal((await page.evaluate(() => window.overviewTest.telemetry())).frames, 0, `${mode} stops the ambient render loop`);
    }
    await page.waitForTimeout(500);
    const reconnectClock = await page.evaluate(async () => {
      const before = window.overviewTest.telemetry().ambient[0];
      window.overviewTest.connection('connected');
      // The renderer's first requested frame runs before this callback, so the
      // assertion measures resumption without including later visible frames.
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { before, after: window.overviewTest.telemetry().ambient[0] };
    });
    assert.ok(reconnectClock.after >= reconnectClock.before && reconnectClock.after - reconnectClock.before <= 0.05,
      `Reconnect advances only a fresh frame, not offline time: ${JSON.stringify(reconnectClock)}`);
    await page.waitForTimeout(150);
    assert.ok((await page.evaluate(() => window.overviewTest.telemetry())).frames >= 1, 'Reconnect redraws current state');
    await page.evaluate(() => { window.overviewTest.focus(null); window.overviewTest.multiHost(); });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 2, 'Equal raw project IDs remain separate across hosts');
    await page.evaluate(() => window.overviewTest.resetTelemetry());
    await page.waitForTimeout(300);
    const steady = await page.evaluate(() => window.overviewTest.telemetry());
    assert.ok(steady.frames > 0, 'Working hosts retain their animated status');
    assert.equal(steady.overlayPositions, 0, 'Steady heartbeat frames do not rewrite node DOM');
    assert.equal(steady.overlayFinishes, 0, 'Steady heartbeat frames do not repeat bubble placement');
    assert.equal(steady.routeSyncs, 0, 'Unchanged projects retain projected routes');
    assert.equal((await page.evaluate(() => window.overviewTest.resourceEvidence())).zeroOpacityDrawables, 0, 'Transparent halo meshes are excluded from draws');
    await page.evaluate(() => { window.overviewTest.hostActivity('first'); window.overviewTest.hostActivity('second'); });
    await page.waitForTimeout(120);
    await node(page, 'second:native:same:child').focus();
    await page.waitForFunction(() => {
      const rect = document.querySelector('[data-overview-id="second:native:same:child"]').getBoundingClientRect();
      return rect.top >= 56 && rect.bottom <= innerHeight;
    }, null, { timeout: 7000, polling: 'raf' });
    await node(page, 'second:native:same:child').click();
    const beforeDisconnect = await inspect(page);
    await page.evaluate(() => window.overviewTest.hostConnection('first', 'disconnected'));
    // Software rendering can defer the requested paint beyond a short wall-clock
    // delay. Observe the updated frame before inspecting transient DOM cleanup.
    await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'second:native:same:child');
    assert.ok(await page.getByText('second command finished', { exact: true }).count(), 'The other host retains its held bubble');
    assert.equal(await page.getByText('first command finished', { exact: true }).count(), 0, 'Disconnected host previews are cleared');
    assert.deepEqual((await inspect(page)).map(item => item.id).sort(), beforeDisconnect.map(item => item.id).sort(), 'An offline host retains coherent topology');
    await page.evaluate(() => window.overviewTest.resetTelemetry());
    await page.waitForTimeout(150);
    const framesAt150ms = (await page.evaluate(() => window.overviewTest.telemetry())).frames;
    // Software-rendered frame gaps may exceed 150ms. Require an actual frame
    // within a finite bound; retain the original positive-frame assertion.
    await page.waitForFunction(() => window.overviewTest.telemetry().frames > 0, null, {timeout: 5000, polling: 'raf'});
    const observedLiveFrames = (await page.evaluate(() => window.overviewTest.telemetry())).frames;
    await fs.writeFile(`${output}/live-host-frame-readiness.json`, JSON.stringify({ framesAt150ms, observedLiveFrames, boundMs: 5000 }, null, 2));
    assert.ok(observedLiveFrames > 0, 'Another live host continues animating');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.overviewTest.loadNative());
    await settle(page);

    // Confirmed removal contract: managed archives keep surviving focus and
    // selection, native unload is not a removal, and a project removal that
    // changes packing converges on the same final fit as a fresh layout.
    await page.evaluate(() => window.overviewTest.focus({ kind: 'project', id: 'p0' }));
    await settle(page);
    await page.evaluate(() => window.overviewTest.motion(false));
    await node(page, 'n0').click();
    await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.removeManaged('a0-1')), true);
    await settle(page);
    assert.equal(await node(page, 'a0-1').count(), 0, 'Confirmed managed removal is immediate');
    assert.equal(await node(page, 'n0').count(), 1);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'project', id: 'p0' }, 'Removal preserves surviving focus');
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'n0', 'Removal preserves an unrelated selection');
    assert.equal(await page.evaluate(() => window.overviewTest.unloadNative('a0-2')), true);
    await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.filterEvidence().nodes.includes('n36')), false,
      'Native roster unload removes membership, including collapsed children');
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'n0');
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'project', id: 'p0' });
    await page.evaluate(() => window.overviewTest.loadNative());
    await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.filterEvidence().nodes.includes('n36')), true,
      'Undo restores native membership while retaining the collapsed presentation');
    assert.equal(await page.evaluate(() => window.overviewTest.removeProject('p2')), true);
    await settle(page);
    assert.equal(await node(page, 'p2').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'project', id: 'p0' }, 'Project removal preserves another surviving focus');
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'n0');
    await page.evaluate(() => { window.overviewTest.loadNative(); window.overviewTest.focus(null); window.overviewTest.motion(false); });
    await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.removeProject('p3')), true);
    await settle(page);
    assert.equal(await node(page, 'p3').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.layoutEvidence().sort((a, b) => a.id.localeCompare(b.id))),
      await page.evaluate(() => window.overviewTest.freshFitEvidence().sort((a, b) => a.id.localeCompare(b.id))),
      'A confirmed removal that changes packing matches a fresh fit');
    await page.evaluate(() => { window.overviewTest.loadNative(); window.overviewTest.focus(null); window.overviewTest.motion(false); });
    await settle(page);
    // A dense workspace archive removes a branch without removing its project.
    // The surviving project must refit through the same path as a fresh fit.
    assert.equal(await node(page, 'w0').count(), 1, 'Dense workspace is present before archive');
    const beforeWorkspaceArchive = await page.evaluate(() => window.overviewTest.layoutEvidence());
    assert.equal(await page.evaluate(() => window.overviewTest.removeWorkspace('w0')), true);
    await settle(page);
    assert.equal(await node(page, 'w0').count(), 0, 'Archived workspace disappears');
    const afterWorkspaceArchive = await page.evaluate(() => window.overviewTest.layoutEvidence());
    assert.ok(afterWorkspaceArchive.every(project => Math.abs(project.scale - 1) < 0.001),
      'Archiving a dense workspace retains readable natural-scale framing');
    assert.ok(beforeWorkspaceArchive.every(project => Math.abs(project.scale - 1) < 0.001),
      'Dense workspace starts at readable natural scale');
    assert.deepEqual(afterWorkspaceArchive.sort((a, b) => a.id.localeCompare(b.id)),
      (await page.evaluate(() => window.overviewTest.freshFitEvidence())).sort((a, b) => a.id.localeCompare(b.id)),
      'A dense workspace archive matches a fresh fit');
    await page.evaluate(() => { window.overviewTest.loadNative(); window.overviewTest.focus(null); window.overviewTest.motion(false); });
    await settle(page);
    // Finish the restored structure before admitting activity: ownership pulses
    // intentionally disappear during a structural transition.
    await page.evaluate(() => window.overviewTest.motion(true));
    await settle(page);

    // Communications are foreground information independent of Background Off,
    // clear on pause without replay, and are consumed by a filter before reveal.
    await page.evaluate(() => window.overviewTest.communication('a0-0', 'a0-1', 'message'));
    await page.waitForTimeout(120);
    assert.ok((await page.evaluate(() => window.overviewTest.communicationEvidence())).active > 0, 'Fresh communication draws a foreground route');
    const combined = await page.evaluate(async () => {
      window.overviewTest.resetTelemetry(); window.overviewTest.activity();
      // Inspect the requested frame directly. A later automation round-trip on
      // SwiftShader can miss the deliberately short ownership pulse entirely.
      await new Promise(resolve => requestAnimationFrame(resolve));
      return { comm: window.overviewTest.communicationEvidence(), feed: window.overviewTest.feedEvidence(),
        pulseUpdates: window.overviewTest.telemetry().pulseUpdates };
    });
    assert.ok(combined.comm.active > 0 && combined.pulseUpdates > 0 && combined.feed.admitted > 0,
      `Communication, pulse and cloud feed coexist: ${JSON.stringify(combined)}`);
    await page.evaluate(() => { window.overviewTest.appearance({ background: 'off' }); window.overviewTest.communication('a0-0', 'a0-2', 'finished'); });
    await page.waitForTimeout(150);
    assert.ok((await page.evaluate(() => window.overviewTest.communicationEvidence())).active > 0, 'Background Off does not erase communication information');
    await page.evaluate(() => window.overviewTest.motion(false));
    await settle(page);
    assert.equal((await page.evaluate(() => window.overviewTest.communicationEvidence())).active, 0, 'Pause clears travelling communication markers');
    await page.evaluate(() => window.overviewTest.motion(true));
    await page.waitForTimeout(300);
    assert.equal((await page.evaluate(() => window.overviewTest.communicationEvidence())).active, 0, 'Resume does not replay a paused communication');
    await page.evaluate(() => { window.overviewTest.appearance({ background: 'animated' }); window.overviewTest.communication('a0-0', 'a0-1', 'message'); });
    await page.waitForTimeout(120);
    assert.ok((await page.evaluate(() => window.overviewTest.communicationEvidence())).active > 0);
    await page.evaluate(() => window.overviewTest.filter(['p6']));
    await settle(page);
    assert.equal((await page.evaluate(() => window.overviewTest.communicationEvidence())).active, 0, 'Filtering removes hidden communications');
    await page.evaluate(() => window.overviewTest.filter(null));
    await settle(page);
    await page.waitForTimeout(250);
    assert.equal((await page.evaluate(() => window.overviewTest.communicationEvidence())).active, 0, 'Reveal does not replay consumed communications');
    await page.evaluate(() => window.overviewTest.communication('a0-0', 'a0-1', 'message'));
    await page.waitForTimeout(120);
    assert.ok((await page.evaluate(() => window.overviewTest.communicationEvidence())).active > 0);
    await page.evaluate(() => { window.overviewTest.dispose(); window.overviewTest.recreate(); });
    await settle(page);
    assert.equal((await page.evaluate(() => window.overviewTest.communicationEvidence())).active, 0, 'Remount does not replay retained communications');
    await page.evaluate(() => window.overviewTest.communication('a0-0', 'a0-1', 'message'));
    await page.waitForTimeout(120);
    assert.ok((await page.evaluate(() => window.overviewTest.communicationEvidence())).active > 0, 'New notices still animate after remount');

    // Filtering is independent of focus and the authoritative catalogue.
    await page.evaluate(() => { window.overviewTest.motion(false); window.overviewTest.focus(null); });
    await settle(page);
    await node(page, 'n0').click();
    await page.evaluate(() => { window.overviewTest.resetTelemetry(); window.overviewTest.filter(['p0', 'p6']); });
    await settle(page);
    const filtered = await page.evaluate(() => window.overviewTest.filterEvidence());
    assert.deepEqual(filtered.visible, ['p0', 'p6']);
    assert.equal(filtered.catalog.length, 7, 'Excluded projects remain in the picker catalogue');
    assert.deepEqual([...filtered.geometry].sort(), ['p0', 'p6']);
    assert.deepEqual([...filtered.clouds].sort(), ['p0', 'p6']);
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 2);
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'n0', 'Apply retains a still-visible selection');
    assert.equal((await page.evaluate(() => window.overviewTest.telemetry())).layoutBuilds, 1, 'One Apply causes one refit');
    await page.screenshot({ path: `${output}/desktop-filtered.png` });
    await node(page, 'p0').click();
    await settle(page);
    await page.evaluate(() => window.overviewTest.filter(['p6']));
    await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.state.focused), null);
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), null);
    assert.equal(await node(page, 'p0').count(), 0);
    const feedsBeforeHidden = await page.evaluate(() => window.overviewTest.feedEvidence());
    await page.evaluate(() => { window.overviewTest.motion(true); window.overviewTest.activity(); });
    await settle(page);
    assert.equal((await page.evaluate(() => window.overviewTest.feedEvidence())).admitted, feedsBeforeHidden.admitted, 'Hidden events admit no feeds');
    assert.equal(await page.locator('[data-overview-bubble]').count(), 0);
    await page.evaluate(() => window.overviewTest.filter(null));
    await settle(page);
    assert.equal((await page.evaluate(() => window.overviewTest.feedEvidence())).admitted, feedsBeforeHidden.admitted, 'Reveal does not replay the retained ring');
    assert.equal(await page.locator('[data-overview-bubble]').count(), 0);
    await page.waitForTimeout(1100);
    await page.evaluate(() => window.overviewTest.activity());
    await settle(page);
    assert.ok((await page.evaluate(() => window.overviewTest.feedEvidence())).admitted > feedsBeforeHidden.admitted, 'New visible events still arrive');
    await page.evaluate(() => window.overviewTest.filter([]));
    await settle(page);
    assert.equal(await page.locator('[data-overview-id]').count(), 0, 'Explicit none removes every node/hit target');
    const emptyView = await page.evaluate(() => window.overviewTest.filterEvidence());
    assert.equal(emptyView.geometry.length, 0); assert.equal(emptyView.clouds.length, 0);
    assert.equal(emptyView.catalog.length, 7);
    await page.evaluate(() => { window.overviewTest.filter(null); window.overviewTest.motion(false); });
    await settle(page);
    await page.evaluate(() => window.overviewTest.installShaderObserver());
    assert.equal(await page.evaluate(() => window.overviewTest.injectAmbientShaderFailure()), true, 'Acceptance can inject an ambient-only shader failure');
    await page.evaluate(() => window.overviewTest.refresh());
    await settle(page);
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.overviewTest.gridPresent()), false, 'Failed grid material is removed independently');
    assert.ok(await page.locator('[data-overview-kind="project"]').count() > 0, 'Foreground graph remains usable after a grid shader failure');
    assert.deepEqual(await page.evaluate(() => window.overviewTest.shaderObserverEvidence()), { restored: true, unrelatedErrors: 0 }, 'Background compilation restores the existing shader-error handler');
    const resources = [];
    for (let index = 0; index < 4; index++) {
      await page.evaluate(() => window.overviewTest.dispose());
      assert.equal(await page.locator('#graph canvas,#graph button').count(), 0);
      await page.evaluate(() => window.overviewTest.recreate());
      await page.waitForTimeout(75);
      assert.equal(await page.locator('canvas').count(), 1);
      resources.push(await page.evaluate(() => window.overviewTest.resourceEvidence()));
    }
    for (const memory of resources.slice(1)) {
      assert.ok(memory.geometries <= resources[0].geometries + 2 && memory.textures <= resources[0].textures + 2 && memory.programs <= resources[0].programs + 1,
        `Repeated renderer creation retains bounded GPU resources: ${JSON.stringify(resources)}`);
    }
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.errors), []);
    assert.deepEqual(errors, []);
    const captured = process.env.OVERVIEW_ROUTING_FIXTURE ? await capturedReplay(browser, process.env.OVERVIEW_ROUTING_FIXTURE, errors) : null;
    assert.deepEqual(errors, []);
    await fs.writeFile(`${output}/renderer-results.json`, JSON.stringify({ ok: true, renderer: 'Actual Three.js renderer, Chromium SwiftShader; not hardware performance evidence', full, selected, bubbleText, depthBefore, depthAfter, ambientEvidence, renderedMovement, lightGrid, darkGrid, feedArrival, illuminationGain, resources, reconnectClock, filtered, captured, ambientFrames: ambientAfter.frames, errors }, null, 2));
    console.log(JSON.stringify({ ok: true, output, checks: 'cold load, ownership roles, stable avatars, grouping, selection, visibility, icons, wheel zoom and pointer pan with stable world layout, bounded bubbles, activity with stable geometry and centres, preserved pulses, frozen inspection, project filtering and one refit, hidden effects removed without replay, explicit empty filter, visible grid structure and motion, idle/paused/hidden/disconnected scheduler, themes, shader fallback, cleanup' }));
  } catch (error) {
    if (page) {
      await page.screenshot({ path: `${output}/renderer-failure.png` }).catch(() => {});
      await fs.writeFile(`${output}/renderer-failure.json`, JSON.stringify({ message: error.message, errors,
        telemetry: await page.evaluate(() => window.overviewTest.telemetry()).catch(() => null),
        nodes: await inspect(page).catch(() => []) }, null, 2));
    }
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
