// Isolated Firefox coverage of the ordinary main graph; no host or provider calls.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { build } = require('/fork/node_modules/esbuild');
const { firefox } = require('/fork/node_modules/playwright');
const out = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

(async () => {
  await fs.mkdir(out, { recursive: true });
  const bundle = path.join(out, 'graph-firefox.js');
  await build({ entryPoints: ['/plugin/acceptance/graph-readability-entry.ts'], bundle: true,
    nodePaths: ['/plugin/node_modules', '/fork/node_modules'], platform: 'browser', format: 'iife',
    target: 'es2020', define: { global: 'globalThis' }, outfile: bundle });
  const headless = process.env.OVERVIEW_FIREFOX_HEADFUL !== '1';
  const browser = await firefox.launch({ headless,
    firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disabled': false, 'gfx.webrender.software': true } });
  const results = { ok: false, browser: browser.version(), headless, backend: 'isolated software Firefox',
    bundleSha256: createHash('sha256').update(await fs.readFile(bundle)).digest('hex'), cases: [], errors: [] };
  try {
    for (const viewport of [{ width: 1075, height: 838 }, { width: 390, height: 740 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      page.on('pageerror', error => results.errors.push(String(error)));
      await page.setContent('<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Arial,sans-serif}#graph{position:relative;width:100%;height:100%;overflow:hidden}</style><div id="graph"></div>');
      await page.addScriptTag({ path: bundle });
      await page.evaluate(() => overviewGraphReadability.mount('representative'));
      await page.waitForFunction(() => overviewGraphReadability.ready());
      await settle(page);
      const camera = await page.evaluate(() => overviewGraphReadability.getCamera());
      assert.equal(camera.zoom, 1);
      const controls = await page.locator('[data-overview-camera]').evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect(); return { action: node.dataset.overviewCamera, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }));
      assert.equal(controls.length, 4);
      assert.ok(controls.every(rect => rect.width >= 44 && rect.height >= 44 && rect.x >= 0 && rect.x + rect.width <= viewport.width));
      await page.locator('[data-overview-camera="zoom-in"]').focus();
      await page.keyboard.press('Enter'); await settle(page);
      assert.equal((await page.evaluate(() => overviewGraphReadability.getCamera())).zoom, 1.25);
      await page.locator('[data-overview-camera="reset"]').click(); await settle(page);
      const project = page.locator('[data-overview-kind="project"]').first();
      await project.focus(); await settle(page);
      const beforeFocus = await page.evaluate(() => overviewGraphReadability.getCamera());
      await page.keyboard.press('Enter'); await settle(page);
      assert.ok((await page.evaluate(() => overviewGraphReadability.state())).focusedScope);
      await page.keyboard.press('Escape'); await settle(page);
      assert.deepEqual(await page.evaluate(() => overviewGraphReadability.getCamera()), beforeFocus);
      await page.locator('[data-overview-camera="zoom-out"]').focus();
      await page.keyboard.press('Shift+Tab'); await settle(page);
      const tab = await page.evaluate(() => {
        const active = document.activeElement, rect = active.getBoundingClientRect();
        const graph = document.getElementById('graph');
        return { id: active.getAttribute('data-overview-id'), x: rect.x, y: rect.y,
          width: rect.width, height: rect.height, scrollX: graph.scrollLeft + active.parentElement.scrollLeft,
          scrollY: graph.scrollTop + active.parentElement.scrollTop };
      });
      assert.ok(tab.id, 'Tab reaches an operable graph node');
      assert.equal(tab.scrollX, 0, 'Browser focus must not scroll a second coordinate system');
      assert.equal(tab.scrollY, 0, 'Browser focus must not scroll a second coordinate system');
      assert.ok(tab.x >= 0 && tab.y >= 0 && tab.x + tab.width <= viewport.width && tab.y + tab.height <= viewport.height,
        `Tab reveals the node in the graph camera: ${JSON.stringify(tab)}`);
      const snapshot = await page.evaluate(() => overviewGraphReadability.snapshot('firefox'));
      assert.deepEqual(await page.evaluate(() => overviewGraphReadability.errors()), []);
      await page.screenshot({ path: path.join(out, `firefox-${viewport.width}.png`) });
      results.cases.push({ viewport, controls, camera, keyboardFocusReturn: true, tab,
        represented: snapshot.represented, typography: snapshot.typography, resources: snapshot.resources });
      await page.evaluate(() => overviewGraphReadability.dispose());
      assert.equal(await page.locator('canvas').count(), 0);
      await page.close();
    }
    assert.deepEqual(results.errors, []); results.ok = true;
  } catch (error) {
    results.failure = String(error); throw error;
  } finally {
    await browser.close();
    await fs.writeFile(path.join(out, 'graph-firefox-results.json'), JSON.stringify(results, null, 2));
    await fs.rm(bundle, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
