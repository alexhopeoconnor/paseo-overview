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
const state = { selected:null, scope:null, groups:[] };
(window as any).nativeCompact = state;
const root=createRoot(document.getElementById("app")!);
const render=(model: typeof nativeFixture) => root.render(<NativeHarness model={model} theme={lightTheme} compact={${desktop ? 'false' : 'true'}} showFullscreen
  onState={value => {state.selected=value.selectedId;state.scope=value.scope;state.groups=[...value.groups];}} />);
(state as any).publishMetadata=()=>render({...nativeFixture,projects:nativeFixture.projects.map((p,i)=>i===0?{...p,name:p.name+" metadata update"}:p)});
render(nativeFixture);`;
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function backToRoot(page) {
  for (let step=0;step<2;step++) {
    const before=await page.evaluate(()=>window.nativeCompact.scope);
    if (!before) return;
    await page.getByTestId('overview-back').tap();
    await page.waitForFunction(scope=>JSON.stringify(window.nativeCompact.scope)!==JSON.stringify(scope),before);
  }
  assert.equal(await page.evaluate(()=>window.nativeCompact.scope),null,'Back returns to the unscoped graph');
}
async function checkHeader(page, label) {
  const state=await page.evaluate(() => {
    const ids=['overview-back','overview-host-filter','overview-project-filter','overview-motion','overview-appearance','overview-fullscreen'];
    const rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}};
    const h=document.querySelector('[data-testid="overview-header"]');
    return{visual:{width:visualViewport.width,height:visualViewport.height,offsetLeft:visualViewport.offsetLeft},innerWidth,docClient:document.documentElement.clientWidth,docScroll:document.documentElement.scrollWidth,bodyScroll:document.body.scrollWidth,header:rect(h),controls:ids.flatMap(id=>{const e=document.querySelector(`[data-testid="${id}"]`);return e?[{id,...rect(e)}]:[]})};
  });
  assert.equal(state.visual.width,width,`${label}: configured visual width`);
  assert.equal(state.docClient,width,`${label}: document client width`);
  assert.ok(state.innerWidth<=width+0.5&&state.docScroll<=width+0.5&&state.bodyScroll<=width+0.5,`${label}: no horizontal document overflow: ${JSON.stringify(state)}`);
  for(const id of ['overview-host-filter','overview-project-filter','overview-motion','overview-appearance','overview-fullscreen'])assert.ok(state.controls.some(c=>c.id===id),`${label}: ${id} exists`);
  if(label!=='root')assert.ok(state.controls.some(c=>c.id==='overview-back'),`${label}: back button exists`);
  for(const c of state.controls){assert.ok(c.x>=-0.5&&c.right<=width+0.5,`${label}: ${c.id} fits viewport`);if(!desktop)assert.ok(c.width>=44&&c.height>=44,`${label}: ${c.id} is a 44px target`);}
  if(desktop){const primary=state.controls.filter(c=>c.id!=='overview-back');const ys=primary.map(c=>c.y);assert.ok(Math.max(...ys)-Math.min(...ys)<2,`${label}: desktop toolbar controls share one row`);const back=state.controls.find(c=>c.id==='overview-back');if(back)assert.ok(back.y>=Math.min(...ys),`${label}: focused Back breadcrumb stays below the toolbar`)}
  return state;
}
async function main() {
  await fs.mkdir(output,{recursive:true});
  await build({bundle:true,format:'iife',platform:'browser',target:'es2020',jsx:'automatic',nodePaths:['/fork/node_modules'],define:{global:'globalThis'},alias:{'react-native':'/fork/node_modules/react-native-web',react:'/fork/node_modules/react','react-dom':'/fork/node_modules/react-dom'},plugins:[stubPlugin],stdin:{contents:entry,resolveDir:'/plugin',loader:'tsx'},outfile:`${output}/native-compact.js`});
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
    // Native renders the inactive branch at workspace scope, so exercise
    // the actual reachable group without first navigating away from it.
    const groupId='overview:inactive:a0-0';
    const group=page.getByTestId(`overview-native-completed:${groupId}`);
    await group.waitFor({state:'visible'}); await group.scrollIntoViewIfNeeded();
    assert.match(await group.getAttribute('aria-label'),/1 unread/i,'Grouped unread completion remains readable on native');
    const size=await group.boundingBox();assert.ok(size.width>=44&&size.height>=44,'Inactive group has a touch-sized target');
    await group.tap();
    await page.waitForFunction(id => window.nativeCompact.groups.some(([group,value]) => group === id && value === 'expanded'),groupId);
    await page.waitForFunction(() => window.nativeCompact.scope?.kind === 'workspace' && window.nativeCompact.scope?.id === 'w0');
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),null,'Group activation never selects a synthetic agent');
    assert.equal(await page.getByTestId('overview-group-list').count(),0,'Direct expansion opens no inspection dialog');
    for(const id of ['n9','n10']) await page.getByTestId(`overview-native-agent:${id}`).waitFor({state:'attached'});
    assert.match(await page.getByTestId('overview-native-agent:n9').getAttribute('aria-label'),/unread result/i,'Expanded member retains unread status');
    await page.screenshot({path:`${output}/group-expanded.png`});
    const collapse=page.getByTestId(`overview-native-collapse:${groupId}`);
    await collapse.scrollIntoViewIfNeeded();await collapse.tap();
    await group.waitFor({state:'visible'});await group.scrollIntoViewIfNeeded();await group.focus();await page.keyboard.press('Enter');
    await page.waitForFunction(id => window.nativeCompact.groups.some(([group,value]) => group === id && value === 'expanded'),groupId);
    await page.waitForFunction(() => window.nativeCompact.scope?.kind === 'workspace' && window.nativeCompact.scope?.id === 'w0');
    await page.getByTestId('overview-native-agent:n9').waitFor({state:'attached'});
    assert.deepEqual(await page.evaluate(()=>window.nativeCompact.scope),{kind:'workspace',id:'w0'},'One keyboard activation retains the owning workspace');
    const target=page.getByTestId('overview-native-agent:n9');
    await target.scrollIntoViewIfNeeded(); await target.tap();
    await page.waitForFunction(()=>window.nativeCompact.selected==='n9');
    const scroll=page.locator('[data-testid="overview-native-canvas"]').locator('..').locator('..');
    const beforePan=await scroll.evaluate(e=>e.scrollLeft);
    await scroll.hover(); await page.mouse.wheel(beforePan>100?-100:100,0);
    await page.waitForFunction(({before})=>{const e=document.querySelector('[data-testid="overview-native-canvas"]')?.parentElement?.parentElement;return !!e&&Math.abs(e.scrollLeft-before)>1},{before:beforePan},{timeout:10000});
    const manualPan=await scroll.evaluate(e=>e.scrollLeft);
    await page.evaluate(()=>window.nativeCompact.publishMetadata());
    await page.waitForFunction(()=>document.querySelector('[data-testid="overview-header"]')?.textContent?.includes('metadata update'),null,{timeout:10000});
    await settle(page);
    assert.equal(await page.evaluate(()=>window.nativeCompact.selected),'n9','Metadata preserves the real selection');
    assert.ok(Math.abs((await scroll.evaluate(e=>e.scrollLeft))-manualPan)<1,'Metadata preserves the manual pan');
    assert.equal(await page.getByTestId('overview-visibility').count(),0,'Removed visibility control is absent');
    assert.deepEqual(errors,[]);
    const result={ok:true,scope:'React Native Web, real Overview components and SDK UI stand-in, touch emulation; not a physical phone',configuredWidth:width,headers:{root:headerRoot,project:headerProject,workspace:headerWorkspace},groupId,scopeAfter:await page.evaluate(()=>window.nativeCompact.scope),errors,checks:['touch target geometry','direct group press focuses workspace and expands members','keyboard Enter expands the same group','no synthetic selection or inspection dialog','metadata preserves real selection and manual pan','removed visibility control absent']};
    await fs.writeFile(`${output}/result.json`,JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify({ok:true,output,groupId}));
  } catch(e) { if(page){await page.screenshot({path:`${output}/failure.png`}).catch(()=>{}); await fs.writeFile(`${output}/failure.json`,JSON.stringify({error:e.stack||String(e),errors,body:await page.locator('body').innerText().catch(()=>''),state:await page.evaluate(()=>window.nativeCompact).catch(()=>null)},null,2));}throw e; }
  finally {await browser.close();}
}
main().catch(e=>{console.error(e.stack||e);process.exitCode=1});
