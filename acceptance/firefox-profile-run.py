#!/usr/bin/env python3
"""Run one immutable Overview fixture bundle in a private Firefox profile.

Timing and diagnostic bundles are separate inputs. This process serves only
the supplied fixture/bundle on loopback, controls only its own browser through
WebDriver, and never connects to Paseo or uses global desktop input.
"""
import argparse
import contextlib
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

FIXTURE_SHA = 'bb5b4b8d168352e29c1a00583911710d4efea9916b795a69b72f610b3fbed5d4'
sys.dont_write_bytecode = True
_digest_spec = importlib.util.spec_from_file_location('overview_snapshot_digest', Path(__file__).with_name('snapshot-digest.py'))
_digest_module = importlib.util.module_from_spec(_digest_spec)
_digest_spec.loader.exec_module(_digest_module)
HTML = '''<!doctype html><html><style>*{box-sizing:border-box}html,body,#graph{margin:0;width:100%;height:100%;font-family:Arial,sans-serif}body{background:#f7f8fb}#graph{position:relative}</style><main id="graph"></main><script>
window.benchObservations={frames:[],longTasks:[],supported:[]};
if (window.PerformanceObserver) { try { benchObservations.supported=PerformanceObserver.supportedEntryTypes||[]; if(benchObservations.supported.includes('longtask')) new PerformanceObserver(l=>benchObservations.longTasks.push(...l.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({entryTypes:['longtask']}); } catch(e) { benchObservations.observerError=String(e); } }
let lastFrame; function tick(t){if(lastFrame!==undefined&&benchObservations.frames.length<30000)benchObservations.frames.push({time:t,gap:t-lastFrame});lastFrame=t;requestAnimationFrame(tick)}requestAnimationFrame(tick);
</script><script src="/bundle.js"></script></html>'''


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''): digest.update(chunk)
    return digest.hexdigest()


def resources():
    """Record restrictions actually applied to this runner, not a claimed limit."""
    out = {'affinityCpuCount': len(os.sched_getaffinity(0)), 'loadAverage': os.getloadavg()}
    try:
        relative = next(line.split(':', 2)[2] for line in Path('/proc/self/cgroup').read_text().splitlines()
                        if line.startswith('0::'))
        root = Path('/sys/fs/cgroup') / relative.lstrip('/')
        for key in ('cpu.max', 'memory.max', 'cpu.stat'):
            if (root / key).is_file(): out[key] = (root / key).read_text().strip()
    except (OSError, StopIteration):
        out['cgroup'] = 'unavailable'
    return out


def request(method, url, value=None, timeout=90):
    data = None if value is None else json.dumps(value).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return json.load(response)['value']
    except urllib.error.HTTPError as error:
        raise RuntimeError(f'WebDriver HTTP {error.code}: {error.read().decode()}') from error


def main():
    parser = argparse.ArgumentParser()
    for name in ('bundle', 'bundle-sha', 'source', 'source-id', 'fixture', 'output', 'driver', 'firefox'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--kind', choices=('timing', 'diagnostic'), required=True)
    parser.add_argument('--depth', choices=('balanced', 'off'), default='balanced')
    parser.add_argument('--require-no-depth-plan', action='store_true')
    parser.add_argument('--warmups', type=int, default=1)
    parser.add_argument('--repetitions', type=int, default=3)
    args = parser.parse_args()
    if not 0 <= args.warmups <= 3 or not 1 <= args.repetitions <= 10:
        parser.error('Invalid sample counts')
    if args.require_no_depth_plan and (args.kind != 'diagnostic' or args.depth != 'off'):
        parser.error('No-depth-plan assertion requires a depth-off diagnostic run')
    for name in ('bundle', 'source', 'fixture', 'output', 'driver', 'firefox'):
        if not Path(getattr(args, name)).is_absolute(): parser.error(f'--{name} must be an absolute path')
    if len(args.source_id) != 64 or any(c not in '0123456789abcdef' for c in args.source_id):
        parser.error('source-id must be the immutable source snapshot SHA-256')
    if sha(args.bundle) != args.bundle_sha or sha(args.fixture) != FIXTURE_SHA:
        parser.error('Bundle or captured fixture digest mismatch')
    if _digest_module.snapshot_digest(args.source) != args.source_id:
        parser.error('Source snapshot digest mismatch before run')
    output = Path(args.output)
    if output.resolve().is_relative_to(Path(args.source).resolve()):
        parser.error('Output must be outside the source snapshot')
    if output.exists() and any(output.iterdir()):
        parser.error('Output directory must be empty')
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    output.chmod(0o700)
    profile = output / 'firefox-profile'
    profile.mkdir(mode=0o700)
    firefox_launcher = Path(args.firefox).resolve()
    firefox_binary = Path(str(firefox_launcher) + '-bin')
    if not firefox_binary.is_file(): firefox_binary = firefox_launcher
    firefox_xul = firefox_binary.parent / 'libxul.so'
    results = {'schemaVersion': 1, 'sourceIdentity': {'kind': 'snapshot', 'sha256': args.source_id},
               'sourceIntegrityBefore': args.source_id,
               'bundleSha256': args.bundle_sha, 'fixtureSha256': FIXTURE_SHA, 'kind': args.kind,
               'runnerSha256': sha(__file__), 'digestUtilitySha256': sha(Path(__file__).with_name('snapshot-digest.py')),
               'driverSha256': sha(args.driver), 'firefoxLauncherSha256': sha(args.firefox),
               'firefoxBinarySha256': sha(firefox_binary), 'firefoxLibxulSha256': sha(firefox_xul) if firefox_xul.is_file() else None,
               'settings': {'motion': False, 'background': 'off', 'depth': args.depth, 'response': 'balanced', 'theme': 'paseo', 'backgroundSpeed': 'normal'},
               'warmups': args.warmups, 'repetitions': args.repetitions, 'resourcesBefore': resources(), 'cases': [], 'ok': False}
    def persist():
        tmp = output / 'result.tmp'
        tmp.write_text(json.dumps(results, indent=2) + '\n')
        tmp.replace(output / 'result.json')

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            name = self.path.split('?', 1)[0]
            if name == '/bundle.js': data, content_type = Path(args.bundle).read_bytes(), 'text/javascript'
            elif name == '/fixture.json': data, content_type = Path(args.fixture).read_bytes(), 'application/json'
            elif name == '/': data, content_type = HTML.encode(), 'text/html'
            else: self.send_error(404); return
            self.send_response(200); self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)
        def log_message(self, *_): pass

    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with contextlib.closing(socket.socket()) as sock:
        sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    log = (output / 'driver.log').open('w')
    driver = subprocess.Popen([args.driver, '--host', '127.0.0.1', '--port', str(port)], stdout=log, stderr=subprocess.STDOUT)
    session = None
    try:
        for _ in range(150):
            if driver.poll() is not None: raise RuntimeError('Task WebDriver exited during startup')
            try: request('GET', base + '/status'); break
            except (OSError, urllib.error.URLError): time.sleep(.1)
        created = request('POST', base + '/session', {'capabilities': {'alwaysMatch': {
            'browserName': 'firefox', 'moz:firefoxOptions': {'binary': args.firefox,
              'args': ['-no-remote', '-new-instance', '-profile', str(profile)]}}}})
        session = created['sessionId']; prefix = base + '/session/' + session
        capabilities = created['capabilities']
        results['browser'] = {'version': capabilities.get('browserVersion'), 'buildId': capabilities.get('moz:buildID'),
                              'driverPid': driver.pid, 'headed': True, 'display': os.environ.get('DISPLAY')}
        def sync(script, argv=None):
            return request('POST', prefix + '/execute/sync', {'script': script, 'args': argv or []})
        def async_js(script, argv=None):
            return request('POST', prefix + '/execute/async', {'script': script, 'args': argv or []})
        def set_rect(width, height):
            request('POST', prefix + '/window/rect', {'width': width, 'height': height})
        set_rect(1280, 1100)
        initial = sync('return {outerWidth,outerHeight,innerWidth,innerHeight}')
        set_rect(1196 + initial['outerWidth'] - initial['innerWidth'], 996 + initial['outerHeight'] - initial['innerHeight'])
        expected_viewport = None
        def fresh():
            request('POST', prefix + '/url', {'url': f'http://127.0.0.1:{server.server_port}/?depth={args.depth}'})
            loaded = async_js('''const done=arguments[arguments.length-1]; (async()=>{window.fixture=await (await fetch('/fixture.json')).json();done({diagnostic:compactProfile.diagnostic,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},supported:benchObservations.supported});})().catch(e=>done({error:String(e)}));''')
            if loaded.get('error') or loaded.get('diagnostic') != (args.kind == 'diagnostic'):
                raise RuntimeError(f'Fixture startup failed: {loaded}')
            return loaded
        def execute(name, expression, round_no, warmup):
            sync('compactProfile.resetCounters(); benchObservations.frames.length=0;benchObservations.longTasks.length=0;')
            measured = async_js('''const done=arguments[arguments.length-1];const run=arguments[0];const start=performance.now();try{Function(run)();const syncMs=performance.now()-start;requestAnimationFrame(()=>requestAnimationFrame(()=>done({syncMs,throughTwoFramesMs:performance.now()-start})));}catch(e){done({error:String(e)})}''', [expression])
            if measured.get('error'): raise RuntimeError(f'{name}: {measured["error"]}')
            observed = sync('return {evidence:compactProfile.evidence(),parity:compactProfile.parity(),frames:benchObservations.frames,longTasks:benchObservations.longTasks}')
            if observed['evidence']['errors']: raise RuntimeError(f'{name}: renderer errors')
            if name.startswith('opening-') and observed['evidence']['rendered']['nodes'] == 0:
                raise RuntimeError(f'{name}: no graph nodes were rendered after two frames')
            if args.kind == 'diagnostic' and name in ('no-op', 'visible-event', 'collapsed-event'):
                counts = observed['evidence']['counters']
                if counts['layout'] != 0 or counts['delegation'] != 0: raise RuntimeError(f'{name} unexpectedly replanned: {counts}')
            if args.require_no_depth_plan and observed['evidence']['counters']['delegation'] != 0:
                raise RuntimeError(f'{name} performed depth delegation planning with depth off')
            results['cases'].append({'name': name, 'reason': name, 'round': round_no, 'warmup': warmup, **measured, **observed})
            persist()
        for round_no in range(args.warmups + args.repetitions):
            warmup = round_no < args.warmups
            loaded = fresh(); viewport = loaded['viewport']
            if expected_viewport is None:
                expected_viewport = viewport; results['environment'] = loaded
                results['environment']['webgl'] = sync('''const c=document.querySelector('canvas'),g=c&&c.getContext('webgl2'),d=g&&g.getExtension('WEBGL_debug_renderer_info');return {available:!!g,vendor:d?g.getParameter(d.UNMASKED_VENDOR_WEBGL):null,renderer:d?g.getParameter(d.UNMASKED_RENDERER_WEBGL):null,note:'Browser-reported values can be masked; they do not alone prove hardware acceleration'}''')
            if viewport != expected_viewport or viewport != {'width': 1196, 'height': 996, 'dpr': 1}:
                raise RuntimeError(f'Actual viewport/DPR is not the fixed comparison input: {viewport}')
            execute('opening-managed', 'compactProfile.captured(fixture.layoutSequence[1])', round_no, warmup)
            execute('opening-full', 'compactProfile.captured(fixture.layoutSequence[3])', round_no, warmup)
            if not sync('return compactProfile.evidence().rendered.nodes > 0'): raise RuntimeError('No usable graph nodes')
            execute('no-op', 'compactProfile.unchanged()', round_no, warmup)
            targets = sync('return compactProfile.targets()')
            if not targets.get('visible') or not targets.get('collapsed'): raise RuntimeError('Missing fixture event targets')
            results['cases'].append({'name': 'targets', 'round': round_no, 'warmup': warmup, 'targets': targets});persist()
            for label, target in (('visible-event', targets['visible']), ('collapsed-event', targets['collapsed'])):
                execute(label, 'compactProfile.eventFor(' + json.dumps(target) + ',"tool")', round_no, warmup)
            execute('metadata', 'compactProfile.metadata(' + json.dumps(targets['visible']) + ')', round_no, warmup)
            # Rebuild the same fixed input so urgency is tested on a member
            # that is demonstrably still hidden, independent of routine events.
            execute('urgent-reset', 'compactProfile.captured(fixture.layoutSequence[3])', round_no, warmup)
            urgent = sync('return {displayed:compactProfile.displayed(arguments[0]),groups:compactProfile.groupCandidates()}', [targets['collapsed']])
            if urgent['displayed'] or not any(targets['collapsed'] in group['members'] for group in urgent['groups']):
                raise RuntimeError('Urgent target is not hidden in a current group')
            execute('urgent-regroup', 'compactProfile.eventFor(' + json.dumps(targets['collapsed']) + ',"attention")', round_no, warmup)
            revealed = sync('return {displayed:compactProfile.displayed(arguments[0]),groups:compactProfile.groupCandidates()}', [targets['collapsed']])
            if not revealed['displayed'] or any(targets['collapsed'] in group['members'] for group in revealed['groups']):
                raise RuntimeError('Urgent target was not revealed from its group')
            group = sync('return compactProfile.groupCandidates().find(g=>g.members.length>1&&g.clickable)||null')
            if not group: raise RuntimeError('No pointer-accessible expandable real group')
            sync('compactProfile.resetCounters();benchObservations.frames.length=0;benchObservations.longTasks.length=0;')
            locator = '[data-overview-id=' + json.dumps(group['id']) + ']'
            element = request('POST', prefix + '/element', {'using':'css selector','value':locator})
            element_id = element['element-6066-11e4-a52e-4f735466cecf']
            start = time.monotonic()
            request('POST', prefix + '/element/' + element_id + '/click', {})
            async_js('const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(done));')
            expanded_wall = (time.monotonic() - start) * 1000
            expanded_state = sync('return {evidence:compactProfile.evidence(),parity:compactProfile.parity(),frames:benchObservations.frames,longTasks:benchObservations.longTasks}')
            if expanded_state['evidence']['errors']: raise RuntimeError('Group activation produced renderer errors')
            if group['workspaceId'] and expanded_state['parity']['scope'] != {'kind':'workspace','id':group['workspaceId']}:
                raise RuntimeError('One pointer activation did not focus the owning workspace')
            if expanded_state['parity']['selected'] is not None: raise RuntimeError('Group activation selected a synthetic node')
            if args.require_no_depth_plan and expanded_state['evidence']['counters']['delegation'] != 0:
                raise RuntimeError('Group activation planned depth routes with depth off')
            results['cases'].append({'name':'expand','reason':'one real pointer group activation','round':round_no,'warmup':warmup,
                                     'target':group,'wallThroughTwoFramesMs':expanded_wall,**expanded_state});persist()
            expanded = sync('return compactProfile.memberVisibility(arguments[0])', [group['members']])
            if len(expanded) <= len(group['visibleMembers']): raise RuntimeError('Expansion did not reveal group members')
            execute('collapse', 'compactProfile.group(' + json.dumps(group['id']) + ',false)', round_no, warmup)
            project = sync('return fixture.layoutSequence[3].model.projects[0]?.id||null')
            if not project: raise RuntimeError('No filterable project')
            execute('filter', 'compactProfile.filter([' + json.dumps(project) + '])', round_no, warmup)
            execute('filter-reset', 'compactProfile.filter(null)', round_no, warmup)
            sync('compactProfile.resetCounters();benchObservations.frames.length=0;benchObservations.longTasks.length=0;')
            start = time.monotonic();before = request('GET', prefix + '/window/rect')
            set_rect(before['width'] - 40, before['height'])
            async_js('const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(done));')
            resize = sync('return {viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},evidence:compactProfile.evidence(),parity:compactProfile.parity(),frames:benchObservations.frames,longTasks:benchObservations.longTasks}')
            if args.require_no_depth_plan and resize['evidence']['counters']['delegation'] != 0:
                raise RuntimeError('Resize planned depth routes with depth off')
            set_rect(before['width'], before['height'])
            async_js('const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(done));')
            results['cases'].append({'name':'resize','reason':'viewport width reduced by 40 CSS px','round':round_no,'warmup':warmup,'wallThroughRestoreMs':(time.monotonic()-start)*1000,**resize});persist()
        results['resourcesAfter'] = resources();results['ok'] = True; persist()
    except BaseException as error:
        results['error'] = f'{type(error).__name__}: {error}';persist();raise
    finally:
        if session:
            try: request('DELETE', base + '/session/' + session, timeout=10)
            except Exception: pass
        driver.terminate()
        try: driver.wait(timeout=10)
        except subprocess.TimeoutExpired: driver.kill();driver.wait()
        server.shutdown();server.server_close();log.close()
        try: results['sourceIntegrityAfter'] = _digest_module.snapshot_digest(args.source)
        except Exception as error: results['sourceIntegrityAfter'] = f'{type(error).__name__}: {error}'
        results['bundleSha256After'] = sha(args.bundle)
        results['fixtureSha256After'] = sha(args.fixture)
        if results['sourceIntegrityAfter'] != args.source_id or results['bundleSha256After'] != args.bundle_sha or results['fixtureSha256After'] != FIXTURE_SHA:
            results['ok'] = False;results['sourceIntegrityError'] = 'Snapshot, bundle or fixture changed during run'
            persist();raise RuntimeError(results['sourceIntegrityError'])
        persist()


if __name__ == '__main__':
    main()
