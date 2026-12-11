const { build } = require('/fork/node_modules/esbuild');
const { chromium } = require('/fork/node_modules/playwright');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';

const inspect = page => page.evaluate(() => {
  const bounds = element => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  };
  const card = document.getElementById('card');
  return { graph: bounds(document.getElementById('graph')), card: bounds(card),
    placement: card.dataset.overviewPlacement, visibility: card.style.visibility };
});
function bounded(value, label) {
  const { graph, card } = value;
  assert.ok(card.x >= graph.x + 11.5, `${label}: left boundary ${JSON.stringify(value)}`);
  assert.ok(card.y >= graph.y + 11.5, `${label}: top boundary ${JSON.stringify(value)}`);
  assert.ok(card.x + card.width <= graph.x + graph.width - 11.5, `${label}: right boundary ${JSON.stringify(value)}`);
  assert.ok(card.y + card.height <= graph.y + graph.height - 11.5, `${label}: bottom boundary ${JSON.stringify(value)}`);
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  await build({ entryPoints: ['/plugin/acceptance/floating-entry.ts'], bundle: true, format: 'iife', platform: 'browser', target: 'es2020', outfile: `${output}/floating.js` });
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const errors = [], cases = [];
  let page;
  try {
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<!doctype html><html><style>
      *{box-sizing:border-box}html,body{margin:0;overflow:hidden;font-family:Arial,sans-serif;background:#f6f7fa}
      #shell{position:relative}#area{position:absolute;right:0;bottom:0;overflow:hidden}
      #graph{position:absolute;right:0;bottom:0;background:#fff;overflow:hidden}
      .node{position:absolute;opacity:1;border:1px solid #e0e3e9;border-radius:12px;background:#f8fafc}
      #card{position:absolute;top:8px;left:8px;width:304px;max-width:94%;max-height:85%;border:1px solid #ccd1db;border-radius:16px;overflow:hidden;box-shadow:0 12px 36px #0002;background:#fff;z-index:20;display:flex;flex-direction:column}
      #content{padding:13px;overflow:auto;flex-shrink:1;min-height:0;font-size:14px;line-height:19px}h3{font-size:14px;line-height:19px;margin:0 0 12px}p{margin:0 0 9px}button{min-height:44px;width:100%;border:1px solid #ccd1db;border-radius:10px;background:#fff;color:#315fc4;font-weight:600}
    </style><div id="shell"><div id="area"><div id="graph">
      <div class="node" data-overview-id="left" data-overview-highlighted="true" style="left:18%;top:10%;width:32%;height:70%"></div>
      <div class="node" data-overview-id="right" data-overview-highlighted="true" style="left:54%;top:10%;width:32%;height:70%"></div>
    </div><div id="card"><div id="content"><h3>${'Review routes and passive observations across multiple concurrent projects. '.repeat(9)}</h3><p>Finished · unread result</p><p>Application / Deployment and release review</p><p>${'Recent bounded activity preview. '.repeat(12)}</p><button id="open">Open chat →</button></div></div></div></div></html>`);
    await page.addScriptTag({ path: `${output}/floating.js` });
    await page.evaluate(() => {
      const nativeAll = Promise.all.bind(Promise);
      window.__delayFloatingCandidates = false;
      Promise.all = values => window.__delayFloatingCandidates && Array.isArray(values) && values.length === 4
        ? new Promise((resolve, reject) => setTimeout(() => nativeAll(values).then(resolve, reject), 800))
        : nativeAll(values);
    });
    const runCase = async (name, x, y) => {
      const before = (await inspect(page)).graph;
      await page.evaluate(({ x, y }) => window.floatingTest.place(x, y), { x, y });
      const value = await inspect(page);
      bounded(value, name);
      assert.deepEqual(value.graph, before, `${name}: opening must not resize the graph`);
      cases.push({ name, ...value });
    };
    await runCase('tall-centre', 0.5, 0.5);
    // Read both boxes in the same task that shrinks the host. Observers and
    // the asynchronous placement calculation cannot repair this sample.
    const immediate = await page.evaluate(() => {
      const graph = document.getElementById('graph');
      const card = document.getElementById('card');
      const previousHeight = graph.style.height;
      graph.style.height = '300px';
      const bounds = element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const measurement = { graph: bounds(graph), card: bounds(card) };
      graph.style.height = previousHeight;
      return measurement;
    });
    assert.equal(immediate.graph.height, 300);
    assert.ok(immediate.card.height > 0);
    bounded(immediate, 'immediate-host-resize');
    cases.push({ name: 'immediate-host-resize', ...immediate });
    await page.setViewportSize({ width: 1440, height: 440 });
    // The card is already open when the viewport shrinks. Wait for the
    // positioner's asynchronous clamp to settle instead of assuming one frame.
    await page.waitForFunction(() => {
      const graph = document.getElementById('graph'), card = document.getElementById('card');
      if (Math.abs(graph.getBoundingClientRect().height - 323) >= 1) return false;
      const g = graph.getBoundingClientRect(), c = card.getBoundingClientRect();
      const key = `${g.x}:${g.y}:${g.width}:${g.height}|${c.x}:${c.y}:${c.width}:${c.height}`;
      const state = window.__floatingShortResize ??= { key: null, stable: 0 };
      if (state.key === key) state.stable++; else { state.key = key; state.stable = 1; }
      return state.stable >= 3;
    }, null, { timeout: 10_000, polling: 'raf' });
    bounded(await inspect(page), 'short-resize-with-open-card');
    const stale = await page.evaluate(() => window.floatingTest.stalePosition(0.2, 0.2));
    assert.ok(stale.contained, `Stale visible card is clamped before async placement: ${JSON.stringify(stale)}`);
    assert.ok(stale.inset12, `Stale visible card keeps the 12px inset immediately: ${JSON.stringify(stale)}`);
    assert.equal(stale.visibility, 'visible');
    await page.waitForFunction(() => {
      const card = document.getElementById('card'), graph = document.getElementById('graph');
      const c = card.getBoundingClientRect(), g = graph.getBoundingClientRect();
      const key = `${g.x}:${g.y}:${g.width}:${g.height}|${c.x}:${c.y}:${c.width}:${c.height}`;
      const state = window.__floatingStaleSettle ??= { key: null, stable: 0 };
      if (state.key === key) state.stable++; else { state.key = key; state.stable = 1; }
      return state.stable >= 3;
    }, null, { timeout: 10_000, polling: 'raf' });
    const staleSettled = await inspect(page);
    bounded(staleSettled, 'stale-position-final');
    cases.push({ name: 'stale-position-immediate', early: stale, final: staleSettled });
    // Delay the async candidates deterministically, then shrink the graph while
    // the card is visible. The early frame must already be clamped.
    await page.evaluate(() => { window.__delayFloatingCandidates = true; });
    await page.setViewportSize({ width: 1440, height: 360 });
    await page.waitForFunction(() => Math.abs(document.getElementById('graph').getBoundingClientRect().height - 243) < 2);
    const delayedEarly = await inspect(page);
    bounded(delayedEarly, 'delayed-candidates-early');
    cases.push({ name: 'delayed-candidates-early', ...delayedEarly });
    await page.waitForTimeout(900);
    await page.waitForFunction(() => {
      const card = document.getElementById('card'), graph = document.getElementById('graph');
      const c = card.getBoundingClientRect(), g = graph.getBoundingClientRect();
      const key = `${g.x}:${g.y}:${g.width}:${g.height}|${c.x}:${c.y}:${c.width}:${c.height}`;
      const state = window.__floatingDelayedSettle ??= { key: null, stable: 0 };
      if (state.key === key) state.stable++; else { state.key = key; state.stable = 1; }
      return state.stable >= 3;
    }, null, { timeout: 10_000, polling: 'raf' });
    bounded(await inspect(page), 'delayed-candidates-final');
    await page.evaluate(() => { window.__delayFloatingCandidates = false; });
    await page.setViewportSize({ width: 1440, height: 440 });
    await page.waitForFunction(() => Math.abs(document.getElementById('graph').getBoundingClientRect().height - 323) < 1);
    for (const [name, x, y] of [['centre', 0.5, 0.5], ['top-left', 0, 0], ['top-right', 1, 0], ['bottom-left', 0, 1], ['bottom-right', 1, 1], ['top-centre', 0.5, 0], ['bottom-centre', 0.5, 1]]) await runCase(`short-${name}`, x, y);
    const beforeScroll = (await inspect(page)).graph;
    await page.locator('#open').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('#content').evaluate(content => content.scrollTop > 0 && content.scrollHeight > content.clientHeight), 'Long content remains internally scrollable');
    assert.deepEqual((await inspect(page)).graph, beforeScroll, 'Details scrolling must not move the graph');
    await page.screenshot({ path: `${output}/floating-short.png` });
    await page.evaluate(() => window.floatingTest.rapid());
    bounded(await inspect(page), 'rapid-consecutive-updates');
    await page.evaluate(() => window.floatingTest.setZoom(1.25));
    for (const [name, x, y] of [['centre', 0.5, 0.5], ['top', 0.5, 0], ['bottom', 0.5, 1]]) await runCase(`zoom125-${name}`, x, y);
    await page.screenshot({ path: `${output}/floating-zoom125.png` });
    await page.evaluate(() => window.floatingTest.offsetParentVariant());
    await runCase('bordered-scrolled-offset-parent', 0.5, 0.5);
    await page.screenshot({ path: `${output}/floating-offset-parent.png` });
    await page.locator('#open').focus();
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.floatingTest.state), { dismissals: 1, backgroundEscapes: 0 });
    assert.equal((await inspect(page)).visibility, 'hidden');
    await page.evaluate(() => window.floatingTest.dispose());
    assert.equal(await page.locator('#card').getAttribute('role'), null);
    assert.deepEqual(errors, []);
    await fs.writeFile(`${output}/floating-results.json`, JSON.stringify({ ok: true, actualPositioner: true, environment: 'Chromium DOM fixture matching long scrollable details geometry; no private app components', cases, errors,
      checks: ['long card at graph y117 height323', 'corners and centre', '1000-to-440 viewport resize', 'CSS zoom125', 'bordered scrolled offset parent', 'rapid updates', '12px containment', 'unchanged graph bounds', 'single Escape dismissal', 'cleanup'] }, null, 2));
    console.log(JSON.stringify({ ok: true, output, cases: cases.length }));
  } catch (error) {
    if (page) {
      await page.screenshot({ path: `${output}/floating-failure.png` }).catch(() => {});
      await fs.writeFile(`${output}/floating-failure.json`, JSON.stringify({ message: error.message, errors, cases, current: await inspect(page).catch(() => null) }, null, 2));
    }
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
