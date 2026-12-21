const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { build } = require('/fork/node_modules/esbuild');
const { chromium } = require('/fork/node_modules/playwright');
const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const node = (page, id) => page.locator(`[data-overview-id="${id}"]`);
(async () => {
  await fs.mkdir(output, { recursive: true });
  await build({ entryPoints: ['/plugin/acceptance/renderer-entry.ts'], nodePaths: ['/fork/node_modules'], bundle: true, format: 'iife', platform: 'browser', target: 'es2020', outfile: `${output}/grouped-renderer.js` });
  await build({ entryPoints: ['/plugin/acceptance/grouped-fixture.ts'], bundle: true, format: 'cjs', platform: 'node', outfile: `${output}/grouped-fixture.cjs` });
  const { groupedFixture, emptyFacebookGroupFixture, populatedFacebookGroupFixture, groupingId } = require(`${output}/grouped-fixture.cjs`);
  const model = groupedFixture(), groupId = `logical-project/${groupingId}`, errors = [], timings = [];
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 960 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<!doctype html><html><style>*{box-sizing:border-box}html,body{margin:0;height:100%;font-family:Arial}#graph{position:relative;width:100%;height:100%}</style><main id="graph"></main></html>');
    await page.addScriptTag({ path: `${output}/grouped-renderer.js` });
    await page.evaluate(() => { window.overviewTest.motion(false); window.overviewTest.appearance({ background: 'off', depth: 'off' }); });
    const load = async (value, label, fit = false) => {
      const duration = await page.evaluate(({ value, label, fit }) => {
        const start = performance.now(); window.overviewTest.loadCaptured(value, label, { framing: fit ? 'fit' : 'preserve' }); return performance.now() - start;
      }, { value, label, fit });
      await settle(page); timings.push({ label, synchronousMs: duration });
      assert.deepEqual(await page.evaluate(() => window.overviewTest.state.errors), [], label);
    };
    const empty = emptyFacebookGroupFixture();
    await load(empty, 'empty three-host group', true);
    await page.screenshot({ path: `${output}/empty-group-overview.png` });
    assert.equal(await page.locator('[data-overview-kind="logical-project"]').count(), 1);
    for (const member of empty.projects) assert.equal(await node(page, member.id).count(), 0, `no hidden member target ${member.id}`);
    assert.match(await node(page, groupId).getAttribute('aria-label'), /3 hosts · 0 workspaces · 0 agents/);
    const groupIcon = node(page, groupId).locator('img');
    assert.equal(await groupIcon.getAttribute('src'), empty.projects[0].iconUrl, 'group uses an actual member icon');
    assert.ok(await groupIcon.evaluate(image => image.complete && image.naturalWidth > 0), 'group icon loads');
    await node(page, groupId).click(); await settle(page);
    for (const member of empty.projects) assert.equal(await node(page, member.id).count(), 0, `no focused member target ${member.id}`);
    await page.mouse.move(10, 10);
    await page.evaluate(() => document.activeElement?.blur());
    await settle(page);
    await page.screenshot({ path: `${output}/empty-group-focused.png` });
    const populated = populatedFacebookGroupFixture();
    await load(populated, 'populated three-host group', true);
    for (const member of populated.projects) assert.equal(await node(page, member.id).count(), 0, `no member target ${member.id}`);
    await page.screenshot({ path: `${output}/populated-group-focused.png` });
    for (const [id, host] of [['first:workspace:same', 'first host'], ['second:workspace:same', 'second host']]) {
      const visible = await node(page, id).evaluate((element, host) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode, offset = text.textContent.indexOf(host);
          if (offset < 0) continue;
          const range = document.createRange(); range.setStart(text, offset); range.setEnd(text, offset + host.length);
          const label = text.parentElement.getBoundingClientRect(), bounds = range.getBoundingClientRect();
          return bounds.width > 0 && bounds.left >= label.left - 1 && bounds.right <= label.right + 1 && bounds.top >= label.top - 1 && bounds.bottom <= label.bottom + 1;
        }
        return false;
      }, host);
      assert.ok(visible, `${host} must be visibly readable on ${id}`);
    }
    await load(model, 'three-host grouped graph', true);
    assert.equal(await page.locator('[data-overview-kind="logical-project"]').count(), 1);
    assert.equal(await page.locator('[data-overview-kind="project"]').count(), 1);
    assert.match(await node(page, groupId).getAttribute('aria-label'), /3 hosts · 2 workspaces · 2 agents · 2 subagents/);
    assert.match(await node(page, 'second:workspace:same').innerText(), /second host/);
    await node(page, groupId).click(); await settle(page);
    assert.deepEqual(await page.evaluate(() => window.overviewTest.state.focused), { kind: 'logical-project', id: groupId, memberHostIds: ['first', 'second', 'third'] });
    await node(page, 'second:workspace:same').focus(); await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.overviewId), groupId);
    await node(page, 'second:agent:same').click();
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'second:agent:same');
    await page.screenshot({ path: `${output}/grouped-selected.png` });
    const builds = await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds);
    await page.evaluate(() => window.overviewTest.capturedActivity('second:agent:same')); await settle(page);
    assert.equal(await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds), builds, 'ordinary activity does not replan layout');
    // Simulate an activity update delivered late in a long browser frame.
    // The queued RAF timestamp predates the event, but its halo stays local.
    const width = await page.evaluate(async () => {
      const test = window.overviewTest, raf = window.requestAnimationFrame;
      window.requestAnimationFrame = callback => raf.call(window, time => callback(time - 1800));
      try {
        test.motion(true);
        test.capturedActivity('first:agent:same');
        await new Promise(resolve => raf.call(window, resolve));
        return test.maximumHaloWidth();
      } finally { window.requestAnimationFrame = raf; test.motion(false); }
    });
    assert.ok(width > 0 && width < 300, `delayed-frame halo width ${width}`);
    const offline = { ...model, hosts: model.hosts.map(host => host.id === 'second' ? { ...host, connection: 'disconnected', freshness: 'stale' } : host),
      nodes: model.nodes.map(node => node.hostId === 'second' ? { ...node, freshness: 'stale' } : node) };
    await load(offline, 'offline retains members');
    assert.match(await node(page, 'second:workspace:same').getAttribute('aria-label'), /Offline · last known/);
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'second:agent:same');
    await load(model, 'reconnect');
    const moved = { ...model, projects: model.projects.map(project => project.id === 'second:project:same' ? { ...project, logicalGroupId: 'new-group' } : project) };
    await load(moved, 'live membership move');
    assert.equal(await page.locator('[data-overview-kind="logical-project"]').count(), 2);
    assert.equal(await page.evaluate(() => window.overviewTest.state.selected), 'second:agent:same');
    await page.evaluate(() => window.overviewTest.filter(['third:project:empty'])); await settle(page);
    assert.equal(await page.locator('[data-overview-kind="logical-project"]').count(), 1);
    assert.match(await node(page, groupId).getAttribute('aria-label'), /1 host · 0 workspaces · 0 agents/);
    await page.evaluate(() => window.overviewTest.filter([])); await settle(page);
    assert.equal(await page.locator('[data-overview-id]').count(), 0);
    await page.evaluate(() => window.overviewTest.filter(null)); await settle(page);
    await load(model, 'restored');
    await page.screenshot({ path: `${output}/grouped-overview.png` });
    await node(page, groupId).click();
    await load({ ...model, projects: [], workspaces: [], nodes: [], edges: [], hosts: model.hosts.map(host => ({ ...host, readiness: { projects: false, workspaces: false, agents: false } })) }, 'partial refresh retains logical focus');
    assert.equal(await page.evaluate(() => window.overviewTest.state.focused.id), groupId);
    await load(model, 'partial refresh completes');
    await load({ ...model, projects: model.projects.map(project => ({ ...project, logicalGroupId: undefined })) }, 'confirmed unlink with unrelated offline host');
    assert.equal(await page.evaluate(() => window.overviewTest.reconciledPresentation().scope), null);
    // Synthetic authoritative memberships layered over the retained sanitized workload.
    // Host-local ordinal pairing here is fixture construction, never production inference.
    const fixture = JSON.parse(await fs.readFile('/plugin/test/fixtures/delegation-routing.json', 'utf8'));
    const stage = fixture.layoutSequence.reduce((best, item) => item.model.nodes.length > best.model.nodes.length ? item : best);
    const ordinals = new Map();
    const scale = { ...stage.model, projects: stage.model.projects.map(project => {
      const ordinal = ordinals.get(project.hostId) || 0; ordinals.set(project.hostId, ordinal + 1);
      return { ...project, logicalGroupId: `synthetic-group-${ordinal}` };
    }) };
    await load(scale, 'captured-scale explicit groups', true);
    const scaleBuilds = await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds);
    await load({ ...scale, revision: scale.revision + 1 }, 'unchanged captured publication');
    assert.equal(await page.evaluate(() => window.overviewTest.telemetry().layoutBuilds), scaleBuilds);
    await page.screenshot({ path: `${output}/grouped-scale.png` });
    assert.deepEqual(errors, []);
    await fs.writeFile(`${output}/grouped-projects-results.json`, JSON.stringify({ ok: true, checks: ['empty group icon and no member targets', 'visibly host-labelled workspaces', 'real pointer group focus', 'keyboard parent navigation', 'selected identity through offline/reconnect/move', 'empty/singleton/none filters', 'activity and unchanged publications skip layout', 'captured-scale explicit grouping'], timings,
      scale: { projects: scale.projects.length, nodes: scale.nodes.length }, limitation: 'Isolated headless Chromium with SwiftShader; no live package, physical phone or hardware Firefox acceptance.' }, null, 2));
    console.log(JSON.stringify({ ok: true, timings }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
