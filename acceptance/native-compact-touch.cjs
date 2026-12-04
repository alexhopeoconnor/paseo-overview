'use strict';
const { build } = require('/fork/node_modules/esbuild');
const { chromium } = require('/fork/node_modules/playwright');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const width = Number(process.env.OVERVIEW_VIEWPORT_WIDTH || 320);
const desktop = process.env.OVERVIEW_DESKTOP_HEADER === '1';
assert.ok(desktop ? width === 1280 : [320,390].includes(width),'Explicit configured viewport');
// Same SDK Modal stand-in as the previously accepted native-preview runner;
// actual Overview components and React Native Web rendering remain unmodified.
const uiStub = [
  'import React from "react";',
  'import { createPortal } from "react-dom";',
  'import { Pressable, ScrollView as NativeScrollView, Text, View } from "react-native";',
  'const h = React.createElement;',
  'export function Icon({ name }) { return h(View, { accessibilityLabel: `Icon ${name}` }); }',
  'export function ScrollView(props) { return h(NativeScrollView, props); }',
  'export function Modal({ title, open, onOpenChange, children }) {',
  '  if (!open) return null;',
  '  const surface = h(View, { testID: `overview-modal:${title}`, style: { position: "fixed", top: 0, right: 0, bottom: 0, left: 0, zIndex: 10000, backgroundColor: "#00000055", alignItems: "center", justifyContent: "center", padding: 16 } },',
  '    h(View, { style: { backgroundColor: "#ffffff", borderRadius: 16, padding: 12, width: "100%", maxWidth: 420, maxHeight: "82%", overflow: "hidden", gap: 8 } },',
  '      h(View, { style: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 } },',
  '        h(Text, { style: { fontWeight: "600", fontSize: 16 } }, title),',
  '        h(Pressable, { testID: "overview-modal-close", accessibilityRole: "button", onPress: () => onOpenChange(false), style: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" } }, h(Text, null, "Close"))),',
  '      children));',
  '  return createPortal(surface, document.body);',
  '}',
  'Modal.Content = function Content({ children, scrollable = true }) { return scrollable ? h(NativeScrollView, { style: { maxHeight: "58vh" } }, children) : h(View, { style: { maxHeight: "58vh", minHeight: 0, flexShrink: 1 } }, children); };',
].join('\n');
const stubPlugin = { name:'overview-preview-ui-stub', setup(b) {
  b.onResolve({filter:/^@getpaseo\/plugin\/client\/ui$/},()=>({path:'ui',namespace:'stub'}));
  b.onLoad({filter:/^ui$/,namespace:'stub'},()=>({contents:uiStub,loader:'js'}));
}};
const entry = `
import { createRoot } from "react-dom/client";
import { NativeHarness } from "/plugin/acceptance/native-harness";
import { lightTheme } from "/plugin/acceptance/fixture";
import { nativeFixture } from "/plugin/acceptance/native-fixture";
const state = { selected:null, scope:null, groups:[], inspected:[], opened:[], targets:{} };
for (const node of nativeFixture.nodes) state.targets[node.id] = {hostId:node.hostId,agentId:node.managedAgentId};
(window as any).nativeCompact = state;
const root=createRoot(document.getElementById("app")!);
const render=(model: typeof nativeFixture) => root.render(<NativeHarness model={model} theme={lightTheme} compact={${desktop ? 'false' : 'true'}} initialVisibilityMode={null} showFullscreen
  onState={value => {state.selected=value.selectedId;state.scope=value.scope;state.groups=[...value.groups];}}
  onInspectGroup={(id,members)=>state.inspected.push({id,members:[...members]})}
  onOpenAgent={target=>state.opened.push(target)} />);
(state as any).publishMetadata=()=>render({...nativeFixture,projects:nativeFixture.projects.map((p,i)=>i===0?{...p,name:p.name+" metadata update"}:p)});
render(nativeFixture);`;
const rows = page => page.locator('[data-testid^="overview-group-member:"]');
const rowIds = page => rows(page).evaluateAll(nodes => nodes.map(n => n.getAttribute('data-testid').slice('overview-group-member:'.length)));
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function checkHeader(page, label) {
  const state=await page.evaluate(() => {
    const ids=['overview-back','overview-host-filter','overview-project-filter','overview-motion','overview-visibility','overview-appearance','overview-fullscreen'];
    const rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}};
    const h=document.querySelector('[data-testid="overview-header"]');
    return{visual:{width:visualViewport.width,height:visualViewport.height,offsetLeft:visualViewport.offsetLeft},innerWidth,docClient:document.documentElement.clientWidth,docScroll:document.documentElement.scrollWidth,bodyScroll:document.body.scrollWidth,header:rect(h),controls:ids.flatMap(id=>{const e=document.querySelector(`[data-testid="${id}"]`);return e?[{id,...rect(e)}]:[]})};
  });
  assert.equal(state.visual.width,width,`${label}: configured visual width`);
  assert.equal(state.docClient,width,`${label}: document client width`);
  assert.ok(state.innerWidth<=width+0.5&&state.docScroll<=width+0.5&&state.bodyScroll<=width+0.5,`${label}: no horizontal document overflow: ${JSON.stringify(state)}`);
  for(const id of ['overview-host-filter','overview-project-filter','overview-motion','overview-visibility','overview-appearance','overview-fullscreen'])assert.ok(state.controls.some(c=>c.id===id),`${label}: ${id} exists`);
  if(label!=='root')assert.ok(state.controls.some(c=>c.id==='overview-back'),`${label}: back button exists`);
  for(const c of state.controls){assert.ok(c.x>=-0.5&&c.right<=width+0.5,`${label}: ${c.id} fits viewport`);if(!desktop)assert.ok(c.width>=44&&c.height>=44,`${label}: ${c.id} is a 44px target`);}
  if(desktop){const ys=state.controls.map(c=>c.y);assert.ok(Math.max(...ys)-Math.min(...ys)<2,`${label}: desktop controls share one row`)}
  return state;
}
async function main() {
  await fs.mkdir(output,{recursive:true});
  await build({bundle:true,format:'iife',platform:'browser',target:'es2020',jsx:'automatic',define:{global:'globalThis'},alias:{'react-native':'/fork/node_modules/react-native-web',react:'/fork/node_modules/react','react-dom':'/fork/node_modules/react-dom'},plugins:[stubPlugin],stdin:{contents:entry,resolveDir:'/plugin',loader:'tsx'},outfile:`${output}/native-compact.js`});
  const browser=await chromium.launch({headless:true,args:['--no-sandbox']}); const errors=[]; let page;
  try {
    page=await browser.newPage({viewport:{width,height:desktop?900:(width===320?800:844)},deviceScaleFactor:2,isMobile:!desktop,hasTouch:!desktop});
    page.on('pageerror',e=>errors.push(e.message));
    await page.setContent('<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;width:100%;height:100%;font-family:Arial,sans-serif;background:#f7f8fb}#app{height:100%;display:flex;flex-direction:column}</style><div id="app"></div></html>');
    await page.addScriptTag({path:`${output}/native-compact.js`});
    await page.getByTestId('overview-native-project:p0').waitFor({state:'visible'});
    const headerRoot=await checkHeader(page,'root'); await page.screenshot({path:`${output}/header-root.png`});
    if(desktop) await page.getByTestId('overview-native-project:p0').click(); else await page.getByTestId('overview-native-project:p0').tap();
    await page.getByTestId('overview-native-workspace:w0').waitFor({state:'visible'});
    const headerProject=await checkHeader(page,'project'); await page.screenshot({path:`${output}/header-project.png`});
    if(desktop) await page.getByTestId('overview-native-workspace:w0').click(); else await page.getByTestId('overview-native-workspace:w0').tap();
    await page.getByTestId('overview-native-agent:a0-0').waitFor({state:'visible'});
    const headerWorkspace=await checkHeader(page,'workspace'); await page.screenshot({path:`${output}/header-workspace.png`});
    await fs.writeFile(`${output}/header-checkpoints.json`,JSON.stringify({configuredWidth:width,desktop,headers:{root:headerRoot,project:headerProject,workspace:headerWorkspace}},null,2)+'\n');
    if(desktop){await fs.writeFile(`${output}/result.json`,JSON.stringify({ok:true,scope:'desktop header source render, RN Web SDK UI stand-in',configuredWidth:width,headers:{root:headerRoot,project:headerProject,workspace:headerWorkspace}},null,2)+'\n');return;}
    const group=page.locator('[data-testid^="overview-native-completed:"]').first();
    await group.waitFor({state:'visible'}); await group.scrollIntoViewIfNeeded();
    const groupId=await group.getAttribute('data-testid');
    await group.focus(); await group.tap();
    const panel=page.getByTestId('overview-group-list'); await panel.waitFor({state:'visible'});
    const search=page.getByTestId('overview-group-search'); await search.waitFor({state:'visible'});
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid')==='overview-group-search');
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),null,'Opening inspection does not select a synthetic member');
    assert.equal(await group.count(),1,'Inspect does not expand the branch');
    const members=await rowIds(page); assert.ok(members.length>=3, 'Group has at least three real members');
    const layout=await page.evaluate(() => {
      const rect=e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,right:b.right,bottom:b.bottom,scrollWidth:e.scrollWidth,clientWidth:e.clientWidth}};
      const panel=document.querySelector('[data-testid="overview-group-list"]');
      const controls=[...panel.querySelectorAll('[data-testid^="overview-group-show:"],[data-testid^="overview-group-chat:"],[data-testid="overview-group-close"],[data-testid="overview-group-expand"],[data-testid="overview-group-search"]')];
      const vv=window.visualViewport;
      const shell=panel.closest('[data-testid^="overview-modal:"]');
      return {viewport:{width:innerWidth,height:innerHeight},visualViewport:vv?{width:vv.width,height:vv.height,offsetLeft:vv.offsetLeft,offsetTop:vv.offsetTop,scale:vv.scale}:null,screen:{width:screen.width,height:screen.height},documentWidth:document.documentElement.scrollWidth,modalShell:shell?rect(shell):null,panel:rect(panel),controls:controls.map(e=>({id:e.dataset.testid,...rect(e)}))};
    });
    await fs.writeFile(`${output}/viewport-observation.json`,JSON.stringify(layout,null,2)+'\n');
    await page.screenshot({path:`${output}/compact-viewport-observation.png`});
    assert.ok(layout.visualViewport, 'Visual viewport is measurable');
    const visualRight=layout.visualViewport.offsetLeft+layout.visualViewport.width;
    assert.ok(layout.panel.x>=layout.visualViewport.offsetLeft-0.5 && layout.panel.right<=visualRight+0.5,'Compact panel fits the actual visual viewport');
    assert.ok(layout.panel.x>=0 && layout.panel.right<=layout.viewport.width+0.5,'Compact panel fits the narrow viewport');
    assert.ok(layout.panel.scrollWidth<=layout.panel.clientWidth+1,'Compact panel has no horizontal overflow');
    for(const c of layout.controls){assert.ok(c.width>=44 && c.height>=44,`${c.id} is a 44px touch target`);assert.ok(c.x>=layout.panel.x-0.5&&c.right<=layout.panel.right+0.5,`${c.id} fits in panel`);}
    await page.screenshot({path:`${output}/compact-open.png`});
    await search.fill('no-such-agent-in-fixture'); await page.getByTestId('overview-group-empty').waitFor({state:'visible'});
    assert.equal(await rows(page).count(),0);
    const emptyGeometry=await page.evaluate(()=>{
      const e=document.querySelector('[data-testid="overview-group-empty"]');const rect=r=>({x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom});const bounds=rect(e.getBoundingClientRect());let clip={left:0,top:0,right:visualViewport.width,bottom:visualViewport.height};const parents=[];
      for(let n=e.parentElement;n;n=n.parentElement){const s=getComputedStyle(n),r=n.getBoundingClientRect();if(['hidden','auto','scroll','clip'].includes(s.overflowX)||['hidden','auto','scroll','clip'].includes(s.overflowY)){clip.left=Math.max(clip.left,r.left);clip.right=Math.min(clip.right,r.right);clip.top=Math.max(clip.top,r.top);clip.bottom=Math.min(clip.bottom,r.bottom);parents.push({id:n.dataset.testid||null,rect:rect(r),overflowX:s.overflowX,overflowY:s.overflowY})}}
      return {bounds,clip,parents,visibleWidth:Math.max(0,Math.min(bounds.right,clip.right)-Math.max(bounds.x,clip.left)),visibleHeight:Math.max(0,Math.min(bounds.bottom,clip.bottom)-Math.max(bounds.y,clip.top))};
    });
    await fs.writeFile(`${output}/empty-geometry.json`,JSON.stringify(emptyGeometry,null,2)+'\n');
    await page.screenshot({path:`${output}/compact-search-empty.png`});
    assert.ok(emptyGeometry.bounds.width>0&&emptyGeometry.bounds.height>0,'Empty search message has a real layout box');
    assert.ok(emptyGeometry.visibleWidth>=emptyGeometry.bounds.width-1&&emptyGeometry.visibleHeight>=emptyGeometry.bounds.height-1,'Empty search message is not clipped');
    await search.fill(''); assert.deepEqual(await rowIds(page),members,'Clearing search restores identical members');
    await page.getByTestId('overview-group-close').tap(); await panel.waitFor({state:'hidden'});
    await page.waitForFunction(id=>document.activeElement?.getAttribute('data-testid')===id,groupId);
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),null,'Closing inspection leaves selection unchanged');
    await group.tap(); await panel.waitFor({state:'visible'});
    const chat=page.locator('[data-testid^="overview-group-chat:"]').first(); await chat.scrollIntoViewIfNeeded();
    const chatId=(await chat.getAttribute('data-testid')).slice('overview-group-chat:'.length);
    const expectedTarget=await page.evaluate(id=>window.nativeCompact.targets[id],chatId);
    await chat.tap(); await panel.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.nativeCompact.opened.at(-1)),expectedTarget,'Chat forwards exact fixture host and actual managed parent');
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),null,'Chat inspection does not select a synthetic group');
    await group.scrollIntoViewIfNeeded(); await group.tap(); await panel.waitFor({state:'visible'});
    const show=page.locator('[data-testid^="overview-group-show:"]').first(); await show.scrollIntoViewIfNeeded();
    const target=(await show.getAttribute('data-testid')).slice('overview-group-show:'.length);
    assert.equal(await page.getByTestId(`overview-native-agent:${target}`).count(),0,'Show target begins hidden');
    await show.tap(); await panel.waitFor({state:'hidden'}); await settle(page);
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),target,'Show selects the actual member');
    assert.equal(await page.getByTestId(`overview-native-agent:${target}`).count(),1,'Show reveals that member');
    await page.waitForFunction(id=>{const e=document.querySelector(`[data-testid=${JSON.stringify('overview-native-agent:'+id)}]`);if(!e)return false;const r=e.getBoundingClientRect(),v=visualViewport;let c={left:v.offsetLeft,top:v.offsetTop,right:v.offsetLeft+v.width,bottom:v.offsetTop+v.height};for(let n=e.parentElement;n;n=n.parentElement){const s=getComputedStyle(n),b=n.getBoundingClientRect();if(/auto|scroll|hidden|clip/.test(s.overflowX)){c.left=Math.max(c.left,b.left);c.right=Math.min(c.right,b.right)}if(/auto|scroll|hidden|clip/.test(s.overflowY)){c.top=Math.max(c.top,b.top);c.bottom=Math.min(c.bottom,b.bottom)}}return r.width>0&&r.height>0&&r.left>=c.left-1&&r.right<=c.right+1&&r.top>=c.top-1&&r.bottom<=c.bottom+1},target,{timeout:15000});
    const shownViewport=await page.getByTestId(`overview-native-agent:${target}`).evaluate(e=>{const r=e.getBoundingClientRect(),v=visualViewport;let c={left:v.offsetLeft,top:v.offsetTop,right:v.offsetLeft+v.width,bottom:v.offsetTop+v.height};for(let n=e.parentElement;n;n=n.parentElement){const s=getComputedStyle(n),b=n.getBoundingClientRect();if(/auto|scroll|hidden|clip/.test(s.overflowX)){c.left=Math.max(c.left,b.left);c.right=Math.min(c.right,b.right)}if(/auto|scroll|hidden|clip/.test(s.overflowY)){c.top=Math.max(c.top,b.top);c.bottom=Math.min(c.bottom,b.bottom)}}return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,clip:c,visualWidth:v.width,visualHeight:v.height,visibleWidth:Math.max(0,Math.min(r.right,c.right)-Math.max(c.left,r.left)),visibleHeight:Math.max(0,Math.min(r.bottom,c.bottom)-Math.max(c.top,r.top))}});
    const shownInsideViewport = shownViewport.visibleWidth >= shownViewport.width - 1 && shownViewport.visibleHeight >= shownViewport.height - 1;
    await fs.writeFile(`${output}/show-viewport.json`,JSON.stringify({target,shownViewport,shownInsideViewport},null,2)+'\n');
    await page.screenshot({path:`${output}/compact-show.png`});
    const scroll=page.locator('[data-testid="overview-native-canvas"]').locator('..').locator('..');
    const beforePan=await scroll.evaluate(e=>e.scrollLeft);
    await scroll.hover(); await page.mouse.wheel(beforePan>100?-100:100,0);
    await page.waitForFunction(({before})=>{const e=document.querySelector('[data-testid="overview-native-canvas"]')?.parentElement?.parentElement;return !!e&&Math.abs(e.scrollLeft-before)>1},{before:beforePan},{timeout:10000});
    const manualPan=await scroll.evaluate(e=>e.scrollLeft);
    await page.evaluate(()=>window.nativeCompact.publishMetadata());
    await page.waitForFunction(()=>document.querySelector('[data-testid="overview-header"]')?.textContent?.includes('metadata update'),null,{timeout:10000});
    await settle(page);
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),target,'Metadata publication preserves the real selection');
    assert.ok(Math.abs((await scroll.evaluate(e=>e.scrollLeft))-manualPan)<1,'Metadata publication preserves the manual pan');
    const remaining=page.locator('[data-testid^="overview-native-completed:"]').first(); await remaining.scrollIntoViewIfNeeded(); await remaining.tap(); await panel.waitFor({state:'visible'});
    const siblings=await rowIds(page); assert.ok(siblings.some(id=>members.includes(id)&&id!==target),'Show keeps siblings represented in a group');
    await page.getByTestId('overview-group-expand').tap(); await panel.waitFor({state:'hidden'}); await settle(page);
    for(const id of siblings) assert.equal(await page.getByTestId(`overview-native-agent:${id}`).count(),1,`Expand reveals ${id}`);
    await page.screenshot({path:`${output}/compact-expanded.png`});
    await page.getByTestId('overview-visibility').tap(); await page.getByTestId('overview-visibility-all').tap(); await settle(page);
    assert.equal(await page.locator('[data-testid^="overview-native-completed:"]').count(),0,'All bypasses grouping');
    await page.screenshot({path:`${output}/all.png`});
    assert.deepEqual(errors,[]);
    const result={ok:shownInsideViewport,scope:'React Native Web, real Overview components, SDK Modal stand-in, touch emulation; not a physical phone or actual host modal',viewport:layout.viewport,visualViewport:layout.visualViewport,configuredWidth:width,headers:{root:headerRoot,project:headerProject,workspace:headerWorkspace},shownViewport,dpr:2,groupId,members,chatId,expectedTarget,target,siblings,layout,errors,checks:['Compact default and real-member inspection','search and empty state','focus to search and restore to initiating group','44px controls and narrow-panel overflow','correct-host/parent chat callback','Show one real member while retaining siblings','separate expand reveals siblings','All bypasses grouping']};
    await fs.writeFile(`${output}/result.json`,JSON.stringify(result,null,2)+'\n');
    assert.ok(shownInsideViewport,'Show places the full selected member inside the graph viewport');
    console.log(JSON.stringify({ok:true,output,members:members.length,siblings:siblings.length}));
  } catch(e) { if(page){await page.screenshot({path:`${output}/failure.png`}).catch(()=>{}); await fs.writeFile(`${output}/failure.json`,JSON.stringify({error:e.stack||String(e),errors,body:await page.locator('body').innerText().catch(()=>''),state:await page.evaluate(()=>window.nativeCompact).catch(()=>null)},null,2));}throw e; }
  finally {await browser.close();}
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1});
