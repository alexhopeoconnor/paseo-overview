const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('/fork/node_modules/playwright');

/** Shared isolated Chromium profile, loopback origin and MV3 tab-zoom plumbing. */

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function writeExtension(extension, name) {
  await fs.mkdir(extension, { recursive: true });
  await fs.writeFile(path.join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name,
    version: '1.0.0',
    permissions: ['tabs'],
    background: { service_worker: 'background.js' },
  }, null, 2));
  await fs.writeFile(path.join(extension, 'background.js'), 'chrome.runtime.onInstalled.addListener(() => {});\n');
}

async function startOrigin(bundle) {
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

function createZoomHarness({ output, extensionName }) {
  let scratch;
  const bundle = path.join(output, 'operations-candidate.js');
  let context;
  let server;

  async function prepare() {
    await fs.mkdir(output, { recursive: true });
    const built = spawnSync(process.execPath, ['acceptance/operations.cjs'], {
      cwd: '/plugin',
      env: { ...process.env, BUILD_ONLY: '1', KEEP_BUNDLES: '1', OVERVIEW_ACCEPTANCE_OUTPUT: output },
      stdio: 'inherit',
    });
    if (built.status !== 0) throw new Error(`Candidate bundle failed with status ${built.status}`);
    scratch = await fs.mkdtemp(path.join(output, 'zoom-'));
    await writeExtension(path.join(scratch, 'extension'), extensionName);
  }

  async function launch() {
    const extension = path.join(scratch, 'extension');
    const profile = path.join(scratch, 'profile');
    const served = await startOrigin(bundle);
    server = served.server;
    try {
      context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        viewport: { width: 1080, height: 890 },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        args: [
          '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
          `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
        ],
      });
    } catch (error) {
      await close();
      throw error;
    }
    const page = context.pages()[0] || await context.newPage();
    return { context, page, url: served.url, browser: context.browser()?.version() || chromium.name() };
  }

  async function close() {
    try {
      await context?.close();
    } finally {
      context = undefined;
      if (server) await new Promise(resolve => server.close(resolve));
      server = undefined;
      if (scratch) await fs.rm(scratch, { recursive: true, force: true });
      scratch = undefined;
    }
  }

  return { bundle, prepare, launch, close, tabZoom };
}

module.exports = { createZoomHarness, settle };
