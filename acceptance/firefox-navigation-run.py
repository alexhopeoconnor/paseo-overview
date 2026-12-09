#!/usr/bin/env python3
"""Measure fresh synthetic navigation through a usable real graph control.

This serves a fixed captured fixture locally, using an isolated WebDriver
profile. It does not contact a live Paseo host or change shared settings.
"""
import argparse
import contextlib
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True
module_path = Path(__file__).with_name('firefox-profile-run.py')
spec = importlib.util.spec_from_file_location('overview_firefox_profile', module_path)
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)

HTML = '''<!doctype html><html><style>*{box-sizing:border-box}html,body,#graph{margin:0;width:100%;height:100%;font-family:Arial,sans-serif}body{background:#f7f8fb}#graph{position:relative}</style><main id="graph"></main><script>
window.navigationProbe={frames:[],start:performance.now(),ready:null,error:null};
let last=0;function frame(t){navigationProbe.frames.push({time:t,gap:t-last});last=t;if(!navigationProbe.ready)requestAnimationFrame(frame)}requestAnimationFrame(frame);
</script><script src="/bundle.js"></script><script>
(async()=>{try{const f=await(await fetch('/fixture.json')).json();compactProfile.captured(f.layoutSequence[3]);
function ready(t){const group=compactProfile.groupCandidates().find(g=>g.clickable&&g.workspaceId);if(group){navigationProbe.ready={time:t,group,parity:compactProfile.parity(),evidence:compactProfile.evidence()};return}requestAnimationFrame(ready)}requestAnimationFrame(ready);
}catch(e){navigationProbe.error=String(e)}})();
</script></html>'''


def main():
    p = argparse.ArgumentParser()
    for name in ('bundle', 'bundle-sha', 'source', 'source-id', 'fixture', 'output', 'driver', 'firefox'):
        p.add_argument('--' + name, required=True)
    args = p.parse_args()
    for key in ('bundle', 'source', 'fixture', 'output', 'driver', 'firefox'):
        if not Path(getattr(args, key)).is_absolute(): p.error(f'{key} must be absolute')
    if common.sha(args.bundle) != args.bundle_sha or common.sha(args.fixture) != common.FIXTURE_SHA:
        p.error('Input digest mismatch')
    if common._digest_module.snapshot_digest(args.source) != args.source_id:
        p.error('Source digest mismatch')
    output = Path(args.output)
    if output.exists() and any(output.iterdir()): p.error('Output must be empty')
    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    profile = output / 'firefox-profile'
    profile.mkdir(mode=0o700)
    result = {'ok': False, 'sourceSha256': args.source_id, 'bundleSha256': args.bundle_sha,
              'fixtureSha256': common.FIXTURE_SHA, 'runnerSha256': common.sha(__file__),
              'driverSha256': common.sha(args.driver), 'firefoxLauncherSha256': common.sha(args.firefox),
              'settings': {'motion': False, 'background': 'off', 'depth': 'balanced'},
              'resourcesBefore': common.resources()}
    def save(): (output / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            name = self.path.split('?', 1)[0]
            if name == '/bundle.js': data, kind = Path(args.bundle).read_bytes(), 'text/javascript'
            elif name == '/fixture.json': data, kind = Path(args.fixture).read_bytes(), 'application/json'
            elif name == '/': data, kind = HTML.encode(), 'text/html'
            else: self.send_error(404); return
            self.send_response(200); self.send_header('Content-Type',kind); self.send_header('Content-Length',str(len(data))); self.end_headers(); self.wfile.write(data)
        def log_message(self, *_): pass
    server = http.server.ThreadingHTTPServer(('127.0.0.1',0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with contextlib.closing(socket.socket()) as sock:
        sock.bind(('127.0.0.1',0)); port = sock.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    log = (output / 'driver.log').open('w')
    driver = subprocess.Popen([args.driver,'--host','127.0.0.1','--port',str(port)],stdout=log,stderr=subprocess.STDOUT)
    session = None
    try:
        for _ in range(150):
            if driver.poll() is not None: raise RuntimeError('WebDriver exited')
            try: common.request('GET',base+'/status'); break
            except OSError: time.sleep(.1)
        created = common.request('POST',base+'/session',{'capabilities':{'alwaysMatch':{'browserName':'firefox','moz:firefoxOptions':{'binary':args.firefox,'args':['-no-remote','-new-instance','-profile',str(profile)]}}}})
        session=created['sessionId']; prefix=base+'/session/'+session; caps=created['capabilities']
        result['browser']={'version':caps.get('browserVersion'),'buildId':caps.get('moz:buildID'),'headed':True,'display':os.environ.get('DISPLAY')}
        def sync(script, argv=None): return common.request('POST',prefix+'/execute/sync',{'script':script,'args':argv or []})
        def async_js(script): return common.request('POST',prefix+'/execute/async',{'script':script,'args':[]})
        def rect(w,h): common.request('POST',prefix+'/window/rect',{'width':w,'height':h})
        rect(1280,1100); initial=sync('return {outerWidth,outerHeight,innerWidth,innerHeight}')
        rect(1196+initial['outerWidth']-initial['innerWidth'],996+initial['outerHeight']-initial['innerHeight'])
        common.request('POST',prefix+'/url',{'url':f'http://127.0.0.1:{server.server_port}/?depth=balanced'})
        observed=async_js('''const done=arguments[arguments.length-1];const end=Date.now()+60000;function poll(){if(navigationProbe.error)return done({error:navigationProbe.error});if(navigationProbe.ready)return done({ready:navigationProbe.ready,frames:navigationProbe.frames,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},navigation:performance.getEntriesByType('navigation').map(n=>({type:n.type,startTime:n.startTime,responseStart:n.responseStart,domInteractive:n.domInteractive}))});if(Date.now()>end)return done({error:'Timed out before hit-testable graph control'});setTimeout(poll,50)}poll()''')
        if observed.get('error'): raise RuntimeError(observed['error'])
        if observed['viewport'] != {'width':1196,'height':996,'dpr':1}: raise RuntimeError(f'Viewport mismatch: {observed["viewport"]}')
        group=observed['ready']['group']; locator='[data-overview-id='+json.dumps(group['id'])+']'
        element=common.request('POST',prefix+'/element',{'using':'css selector','value':locator})
        element_id=element['element-6066-11e4-a52e-4f735466cecf']
        common.request('POST',prefix+'/element/'+element_id+'/click',{})
        async_js('const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(done))')
        after=sync('return {parity:compactProfile.parity(),members:compactProfile.memberVisibility(arguments[0])}',[group['members']])
        if after['parity']['scope'] != {'kind':'workspace','id':group['workspaceId']} or len(after['members']) <= len(group['visibleMembers']):
            raise RuntimeError('Hit-testable group did not focus and expand after click')
        result.update(observed); result['afterClick']=after
        result['maxFrameGapMs']=max((f['gap'] for f in observed['frames']),default=None)
        result['sourceSha256After']=common._digest_module.snapshot_digest(args.source)
        result['bundleSha256After']=common.sha(args.bundle); result['fixtureSha256After']=common.sha(args.fixture)
        if result['sourceSha256After'] != args.source_id or result['bundleSha256After'] != args.bundle_sha or result['fixtureSha256After'] != common.FIXTURE_SHA:
            raise RuntimeError('Input changed during run')
        result['ok']=True; save()
    except BaseException as error:
        result['error']=f'{type(error).__name__}: {error}'; save(); raise
    finally:
        if session:
            try: common.request('DELETE',prefix,{})
            except Exception: pass
        driver.terminate()
        try: driver.wait(timeout=15)
        except subprocess.TimeoutExpired: driver.kill();driver.wait()
        log.close();server.shutdown();server.server_close()


if __name__ == '__main__': main()
