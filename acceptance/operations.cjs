const fs = require('node:fs/promises');
const path = require('node:path');
const { build } = require('/fork/node_modules/esbuild');
const { spawnSync } = require('node:child_process');

const output = process.env.OVERVIEW_ACCEPTANCE_OUTPUT || '/out';
const baselineSource = process.env.OVERVIEW_BASELINE_SOURCE || '';
const mode = baselineSource ? 'baseline' : 'candidate';
const source = baselineSource || '/plugin';
const clientStub = `
import { useSyncExternalStore } from "react";
const controls = () => globalThis.__overviewOperations;
export function useHosts() {
  const api = controls();
  return useSyncExternalStore(api.subscribeHosts, api.hosts, api.hosts);
}
export function getPaseoClient(serverId) { return { fixtureHost: serverId }; }
export function useSettings() { return controls().settings(); }
`;
const hostsStub = `export function createOverviewHosts(options) { return globalThis.__overviewOperations.makeObserver(options); }`;
const uiStub = `
import React from "react";
import { createPortal } from "react-dom";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
const h = React.createElement;
export function Icon({ name }) { return h(View, { accessibilityLabel: "Icon " + name }); }
export { FlatList, ScrollView, TextInput };
export function Modal({ title, open, onOpenChange, children }) {
  if (!open) return null;
  const surface = h(View, { testID: "overview-modal:" + title,
    style: { position: "fixed", top: 0, right: 0, bottom: 0, left: 0, zIndex: 10000,
      backgroundColor: "#00000055", alignItems: "center", justifyContent: "center", padding: 16 } },
    h(View, { accessibilityRole: "dialog", accessibilityLabel: title,
      style: { backgroundColor: "#ffffff", borderRadius: 16, padding: 12, width: "100%", maxWidth: 720,
        height: "84%", maxHeight: "84%", overflow: "hidden", gap: 8, display: "flex", flexDirection: "column" } },
      h(View, { style: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 } },
        h(Text, { style: { fontWeight: "600", fontSize: 16 } }, title),
        h(Pressable, { testID: "overview-modal-close", accessibilityRole: "button", accessibilityLabel: "Close " + title,
          onPress: () => onOpenChange(false), style: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" } }, h(Text, null, "Close"))),
      children));
  return createPortal(surface, document.body);
}
Modal.Content = function Content({ children, scrollable = true, style, contentContainerStyle }) {
  return scrollable
    ? h(ScrollView, { style: [{ flex: 1, minHeight: 0 }, style], contentContainerStyle }, children)
    : h(View, { style: [{ flex: 1, minWidth: 0, minHeight: 0 }, style, contentContainerStyle] }, children);
};
`;

async function bundle() {
  await fs.mkdir(output, { recursive: true });
  const stubs = {
    name: 'operations-host-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^@getpaseo\/plugin\/client$/ }, () => ({ path: 'client', namespace: 'operations-stub' }));
      builder.onResolve({ filter: /^@getpaseo\/plugin\/client\/ui$/ }, () => ({ path: 'ui', namespace: 'operations-stub' }));
      builder.onResolve({ filter: /^\.\/hosts$/ }, args => args.importer.endsWith('/client/screen.tsx')
        ? { path: 'hosts', namespace: 'operations-stub' } : undefined);
      builder.onLoad({ filter: /^client$/, namespace: 'operations-stub' }, () => ({ contents: clientStub, loader: 'js' }));
      builder.onLoad({ filter: /^ui$/, namespace: 'operations-stub' }, () => ({ contents: uiStub, loader: 'js' }));
      builder.onLoad({ filter: /^hosts$/, namespace: 'operations-stub' }, () => ({ contents: hostsStub, loader: 'js' }));
    },
  };
  const screenSource = {
    name: 'operations-screen-source',
    setup(builder) {
      builder.onResolve({ filter: /^\.\.\/client\/screen$/ }, args => args.importer.endsWith('/acceptance/operations-entry.tsx')
        ? { path: path.join(source, 'client/screen.tsx') } : undefined);
      if (process.env.OVERVIEW_BENCHMARK_GRAPH === '1') builder.onLoad({ filter: /operations-entry\.tsx$/ }, async args => {
        const entry = await fs.readFile(args.path, 'utf8');
        return { loader: 'tsx', resolveDir: path.dirname(args.path), contents:
          `import { initialPresentation as perfInitial, rememberPresentation as perfRemember } from ${JSON.stringify(path.join(source, 'client/presentation.ts'))};\n`
          + entry.replace('createRoot(document.getElementById', 'perfRemember("operations-fixture-installation", { ...perfInitial(), mode: "spatial", motion: false });\ncreateRoot(document.getElementById') };
      });
    },
  };
  await build({
    entryPoints: ['/plugin/acceptance/operations-entry.tsx'],
    nodePaths: ['/fork/node_modules', '/plugin/node_modules'],
    plugins: [screenSource, stubs],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    jsx: 'automatic',
    define: { global: 'globalThis' },
    alias: {
      'react-native': '/fork/node_modules/react-native-web',
      react: '/fork/node_modules/react',
      'react-dom': '/fork/node_modules/react-dom',
    },
    outfile: `${output}/operations-${mode}.js`,
  });
}

// Shared actual-screen bundler. Behavior lives in the focused graph, Cards,
// native and real-browser-zoom runners, so obsolete Finder tests cannot drift.
(async () => {
  await bundle();
  const file = path.join(output, `operations-${mode}.js`);
  if (process.env.BUILD_ONLY === '1' || baselineSource) {
    console.log(JSON.stringify({ mode, source, bundle: file, builtOnly: true }));
    return;
  }
  try {
    const run = spawnSync(process.execPath, ['/plugin/acceptance/cards.cjs'], {
      env: { ...process.env, OVERVIEW_CARDS_BUNDLE: file,
        OVERVIEW_CARDS_OUTPUT: process.env.OVERVIEW_CARDS_OUTPUT || path.join(output, 'cards') },
      stdio: 'inherit',
    });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    if (process.env.KEEP_BUNDLES !== '1') await fs.rm(file, { force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
