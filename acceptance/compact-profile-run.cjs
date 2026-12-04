// Headless, task-owned renderer benchmark. No production browser/profile or
// live daemon is used. Run timing.js and diagnostic.js in separate invocations.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const required = name => { const value = process.env[name]; if (!value) throw new Error(`Missing ${name}`); return value; };
const bundle = required('OVERVIEW_PROFILE_BUNDLE');
const bundleSha = required('OVERVIEW_PROFILE_BUNDLE_SHA256');
const fixture = required('OVERVIEW_PROFILE_FIXTURE');
const browser = required('OVERVIEW_PROFILE_BROWSER');
const browserSha = required('OVERVIEW_PROFILE_BROWSER_SHA256');
const output = required('OVERVIEW_PROFILE_OUTPUT');
const mode = required('OVERVIEW_PROFILE_MODE');
const runKind = required('OVERVIEW_PROFILE_KIND');
const warmups = Number(process.env.OVERVIEW_PROFILE_WARMUPS || 1);
const repetitions = Number(process.env.OVERVIEW_PROFILE_REPETITIONS || 3);
if (!['classic', 'compact', 'all'].includes(mode) || !['timing', 'diagnostic'].includes(runKind)) throw new Error('Invalid profile mode or run kind');
if (!Number.isInteger(warmups) || warmups < 0 || warmups > 3 || !Number.isInteger(repetitions) || repetitions < 1 || repetitions > 10) throw new Error('Invalid sample counts');
if (![bundle, fixture, browser, output].every(path.isAbsolute)) throw new Error('All input/output paths must be absolute');
const hashFile = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fixtureSha = 'bb5b4b8d168352e29c1a00583911710d4efea9916b795a69b72f610b3fbed5d4';
if (hashFile(fixture) !== fixtureSha || hashFile(bundle) !== bundleSha || hashFile(browser) !== browserSha) throw new Error('Fixture, bundle or browser digest mismatch');
if (fs.existsSync(output) && fs.readdirSync(output).length) throw new Error('Profile output must be empty');
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const profile = path.join(output, 'browser-profile');
fs.mkdirSync(profile, { mode: 0o700 });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.next = 0; this.pending = new Map();
    ws.onmessage = event => {
      const value = JSON.parse(event.data), pending = this.pending.get(value.id);
      if (!pending) return;
      this.pending.delete(value.id);
      if (value.error) pending.reject(new Error(JSON.stringify(value.error))); else pending.resolve(value.result);
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.next;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

(async () => {
  let child, browserExit, server, cdp, session, context;
  const result = { schemaVersion: 1, mode, runKind, fixtureSha256: fixtureSha, bundleSha256: bundleSha,
    browserSha256: browserSha, viewport: { width: 1196, height: 996, deviceScaleFactor: 1 },
    settings: { motion: false, background: 'off', depth: 'balanced', response: 'balanced', theme: 'paseo', backgroundSpeed: 'normal' },
    warmups, repetitions, cases: [], environment: null };
  const persist = () => fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  try {
    server = http.createServer((request, response) => {
      const name = request.url.split('?')[0];
      if (name === '/fixture.json' || name === '/bundle.js') {
        response.writeHead(200, { 'content-type': name.endsWith('.json') ? 'application/json' : 'text/javascript' });
        fs.createReadStream(name === '/fixture.json' ? fixture : bundle).pipe(response); return;
      }
      if (name !== '/') { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><style>*{box-sizing:border-box}html,body,#graph{margin:0;width:100%;height:100%;font-family:Arial,sans-serif}body{background:#f7f8fb}#graph{position:relative}</style><main id="graph"></main><script src="/bundle.js"></script></html>');
    });
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject));
    const port = server.address().port;
    child = spawn('/usr/bin/bwrap', ['--die-with-parent', '--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
      '--ro-bind', '/etc/fonts', '/etc/fonts', '--ro-bind', '/etc/machine-id', '/etc/machine-id', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
      '--ro-bind', path.dirname(browser), '/browser', '--bind', output, '/work', '--setenv', 'HOME', '/work', '--setenv', 'XDG_CACHE_HOME', '/work/cache',
      '--setenv', 'XDG_CONFIG_HOME', '/work/config', '--chdir', '/work', `/browser/${path.basename(browser)}`,
      '--no-sandbox', '--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=/work/browser-profile',
      '--no-first-run', '--disable-background-networking', '--disable-component-update', '--disable-features=OptimizationHints,MediaRouter',
      '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', bytes => fs.appendFileSync(path.join(output, 'browser.stderr.log'), bytes));
    child.on('exit', (code, signal) => { browserExit = { code, signal }; });
    fs.writeFileSync(path.join(output, 'browser-pid.json'), JSON.stringify({ pid: child.pid, browser, profile }, null, 2));
    const active = path.join(profile, 'DevToolsActivePort');
    for (let index = 0; index < 150 && !fs.existsSync(active); index++) { if (browserExit) throw new Error(`Browser exited ${JSON.stringify(browserExit)}`); await wait(100); }
    if (!fs.existsSync(active)) throw new Error('Browser did not expose CDP');
    const [debugPort, wsPath] = fs.readFileSync(active, 'utf8').trim().split('\n');
    const ws = new WebSocket(`ws://127.0.0.1:${debugPort}${wsPath}`);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    cdp = new CDP(ws);
    result.browserVersion = await cdp.send('Browser.getVersion');
    context = (await cdp.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId;
    const target = (await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId;
    session = (await cdp.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId;
    for (const domain of ['Page', 'Runtime', 'Performance']) await cdp.send(`${domain}.enable`, {}, session);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1196, height: 996, deviceScaleFactor: 1, mobile: false }, session);
    const evaluate = async (expression, awaitPromise = false) => {
      const response = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise }, session);
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      return response.result.value;
    };
    const fresh = async () => {
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/?mode=${mode}` }, session);
      for (let index = 0; index < 200; index++) { if (await evaluate('!!window.compactProfile')) break; await wait(100); if (index === 199) throw new Error('Fixture did not start'); }
      const loaded = await evaluate('(async()=>{window.captured=await (await fetch("/fixture.json")).json();return true})()', true);
      if (!loaded || await evaluate('compactProfile.diagnostic') !== (runKind === 'diagnostic')) throw new Error('Wrong bundle kind');
    };
    const execute = async (name, expression, round, warmup) => {
      await evaluate('compactProfile.resetCounters(); true');
      const value = await evaluate(`(async()=>{const start=performance.now();${expression};const syncMs=performance.now()-start;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return {syncMs,throughTwoFramesMs:performance.now()-start}})()`, true);
      await wait(700);
      const evidence = await evaluate('compactProfile.evidence()');
      if (evidence.errors.length) throw new Error(`Renderer error: ${JSON.stringify(evidence.errors)}`);
      if (runKind === 'diagnostic' && mode === 'compact' && ['visible-event', 'collapsed-event'].includes(name) &&
          (evidence.counters.layout !== 0 || evidence.counters.delegation !== 0)) {
        throw new Error(`${name} caused replanning: ${JSON.stringify(evidence.counters)}`);
      }
      result.cases.push({ name, round, warmup, ...value, evidence }); persist();
    };
    for (let round = 0; round < warmups + repetitions; round++) {
      const warmup = round < warmups;
      await fresh();
      if (!result.environment) result.environment = await evaluate('(()=>{const c=document.querySelector("canvas"),g=c&&c.getContext("webgl2"),d=g&&g.getExtension("WEBGL_debug_renderer_info");return {userAgent:navigator.userAgent,devicePixelRatio,renderer:d?g.getParameter(d.UNMASKED_RENDERER_WEBGL):null,webgl:!!g}})()');
      await execute('opening-managed', 'compactProfile.captured(captured.layoutSequence[1])', round, warmup);
      await execute('opening-full', 'compactProfile.captured(captured.layoutSequence[3])', round, warmup);
      await wait(800);
      const discovered = await evaluate('compactProfile.targets()');
      const groups = await evaluate('compactProfile.groupCandidates()');
      const preferredVisible = process.env.OVERVIEW_PROFILE_VISIBLE_ID || null;
      const preferredCollapsed = process.env.OVERVIEW_PROFILE_COLLAPSED_ID || null;
      const visibleEligible = preferredVisible ? await evaluate(`compactProfile.displayed(${JSON.stringify(preferredVisible)})`) : false;
      const collapsedEligible = preferredCollapsed ? groups.some(group => group.members.includes(preferredCollapsed)) &&
        !await evaluate(`compactProfile.displayed(${JSON.stringify(preferredCollapsed)})`) : false;
      const targets = { visible: visibleEligible ? preferredVisible : discovered.visible,
        collapsed: collapsedEligible ? preferredCollapsed : discovered.collapsed,
        matching: { preferredVisible, visibleEligible, preferredCollapsed, collapsedEligible } };
      if (!targets.visible || !targets.collapsed) throw new Error(`Missing visible/collapsed targets: ${JSON.stringify(targets)}`);
      result.cases.push({ name: 'targets', round, warmup, targets }); persist();
      const argument = id => JSON.stringify(id);
      await execute('visible-event', `compactProfile.eventFor(${argument(targets.visible)},"tool")`, round, warmup);
      await execute('collapsed-event', `compactProfile.eventFor(${argument(targets.collapsed)},"tool")`, round, warmup);
      await execute('metadata', `compactProfile.metadata(${argument(targets.visible)})`, round, warmup);
      // A routine event may have revealed this member in Classic. Restore the
      // exact captured state so urgency is measured on a genuinely hidden node.
      await evaluate('(async()=>{compactProfile.captured(captured.layoutSequence[3]);await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return true})()', true);
      await wait(800);
      const urgentBefore = await evaluate('compactProfile.groupCandidates()');
      const urgentGroup = urgentBefore.find(value => value.members.includes(targets.collapsed));
      if (!urgentGroup || await evaluate(`compactProfile.displayed(${argument(targets.collapsed)})`)) {
        throw new Error(`Urgent target is not hidden in an extant group: ${targets.collapsed}`);
      }
      await execute('urgent-regroup', `compactProfile.eventFor(${argument(targets.collapsed)},"attention")`, round, warmup);
      const urgentAfter = await evaluate('compactProfile.groupCandidates()');
      if (!await evaluate(`compactProfile.displayed(${argument(targets.collapsed)})`) ||
          urgentAfter.some(value => value.members.includes(targets.collapsed))) {
        throw new Error('Urgent fixture target was not revealed');
      }
      result.cases[result.cases.length - 1].urgentChange = { target: targets.collapsed,
        groupBefore: urgentGroup, groupsAfter: urgentAfter }; persist();
      // Regrouping can replace group IDs. Select again from the current DOM and
      // prove that the chosen group's real members actually change visibility.
      const candidates = await evaluate('compactProfile.groupCandidates()');
      const group = candidates.find(value => value.visibleMembers.length < value.members.length);
      if (!group) throw new Error(`No extant expandable group after urgent regroup: ${JSON.stringify(candidates)}`);
      await execute('expand', `compactProfile.group(${argument(group.id)},true)`, round, warmup);
      const expanded = await evaluate(`compactProfile.memberVisibility(${argument(group.members)})`);
      if (expanded.length <= group.visibleMembers.length) throw new Error(`Expansion did not reveal a member of ${group.id}`);
      await execute('collapse', `compactProfile.group(${argument(group.id)},false)`, round, warmup);
      const collapsed = await evaluate(`compactProfile.memberVisibility(${argument(group.members)})`);
      if (collapsed.length >= expanded.length) throw new Error(`Collapse did not hide a member of ${group.id}`);
      result.cases[result.cases.length - 1].groupChange = { id: group.id, members: group.members,
        before: group.visibleMembers, expanded, collapsed }; persist();
    }
    result.ok = true; persist();
  } catch (error) {
    result.ok = false; result.error = error.stack || String(error); persist(); console.error(result.error); process.exitCode = 1;
  } finally {
    try { if (cdp && session) await cdp.send('Runtime.evaluate', { expression: 'window.compactProfile?.dispose()' }, session); } catch {}
    try { if (cdp && context) await cdp.send('Target.disposeBrowserContext', { browserContextId: context }); } catch {}
    try { if (cdp) await cdp.send('Browser.close'); } catch {}
    if (server) await new Promise(resolve => server.close(resolve));
    for (let index = 0; child && !browserExit && index < 50; index++) await wait(100);
    if (child && !browserExit) { child.kill('SIGTERM'); for (let index = 0; !browserExit && index < 20; index++) await wait(100); }
    fs.writeFileSync(path.join(output, 'cleanup.json'), JSON.stringify({ browserPid: child?.pid, browserExit, serverClosed: !server?.listening }, null, 2) + '\n');
    if (child && !browserExit) { console.error('Task browser did not exit'); process.exitCode = 1; }
  }
})();
