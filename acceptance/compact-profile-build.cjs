// Build the same adapter against an explicitly selected immutable payload.
// Timing and diagnostic bundles are separate; only the latter instruments a
// planner. This script is not a benchmark and does not start a browser.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const match = /^--([^=]+)=(.+)$/.exec(arg);
  if (!match) throw new Error(`Expected --name=value, got ${arg}`);
  return [match[1], match[2]];
}));
for (const key of ['source', 'source-id', 'fixture', 'output', 'esbuild']) {
  if (!args[key] || !path.isAbsolute(args[key]) && key !== 'source-id') throw new Error(`Missing absolute --${key}`);
}
if (!/^[a-f0-9]{64}$/.test(args['source-id'])) throw new Error('source-id must be the verified artifact ID');
const fixtureSha = 'bb5b4b8d168352e29c1a00583911710d4efea9916b795a69b72f610b3fbed5d4';
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const hashFile = name => hash(fs.readFileSync(name));
if (hashFile(args.fixture) !== fixtureSha) throw new Error('Captured fixture SHA-256 mismatch');
const source = fs.realpathSync(args.source), entry = path.join(__dirname, 'compact-profile-entry.ts');
const output = path.resolve(args.output);
if (fs.existsSync(output) && fs.readdirSync(output).length) throw new Error('Output directory must be empty');
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
const esbuild = require(args.esbuild);
let diagnosticTransform;

async function build(diagnostic) {
  const outfile = path.join(output, diagnostic ? 'diagnostic.js' : 'timing.js');
  const result = await esbuild.build({
    entryPoints: [entry], outfile, bundle: true, platform: 'browser', format: 'iife', target: 'chrome110',
    keepNames: true, minifySyntax: true, sourcemap: 'external', metafile: true,
    define: { __OVERVIEW_DIAGNOSTIC__: String(diagnostic) },
    nodePaths: [path.join(source, 'node_modules'), process.env.OVERVIEW_NODE_MODULES || '/fork/node_modules'],
    plugins: [{ name: 'immutable-overview-input', setup(builder) {
      builder.onResolve({ filter: /^\.\.\/client\// }, request => {
        if (request.importer !== entry) return;
        const base = path.resolve(source, request.path.slice(3));
        const resolved = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(name => {
          try { return fs.statSync(name).isFile(); } catch { return false; }
        });
        if (!resolved) throw new Error(`Missing immutable source import ${request.path}`);
        return { path: resolved };
      });
      if (diagnostic) builder.onLoad({ filter: /client\/scene\/delegation\.ts$/ }, request => {
        const original = fs.readFileSync(request.path, 'utf8');
        const pattern = /export function planDepthDelegations\([\s\S]*?\):\s*DepthDelegations\s*\{/;
        const matches = original.match(pattern);
        if (!matches) throw new Error(`Cannot instrument the exact delegation planner in ${request.path}`);
        const changed = original.replace(pattern, value => `${value}\n  (globalThis as any).__overviewPlannerDiagnostics.delegation++;`);
        diagnosticTransform = { path: request.path, originalSha256: hash(original), transformedSha256: hash(changed) };
        return { contents: changed, loader: 'ts', resolveDir: path.dirname(request.path) };
      });
    } }],
  });
  const bytes = fs.readFileSync(outfile);
  if (!diagnostic && bytes.includes('__overviewPlannerDiagnostics')) throw new Error('Timing bundle contains diagnostic hooks');
  if (diagnostic && !diagnosticTransform) throw new Error('Diagnostic planner hook was not applied');
  fs.writeFileSync(`${outfile}.metafile.json`, JSON.stringify(result.metafile, null, 2));
  return { path: outfile, sha256: hash(bytes), bytes: bytes.length, metafileSha256: hashFile(`${outfile}.metafile.json`) };
}

(async () => {
  const timing = await build(false), diagnostic = await build(true);
  const manifest = { schemaVersion: 1, artifactId: args['source-id'], source,
    fixture: { path: args.fixture, sha256: fixtureSha }, entrySha256: hashFile(entry),
    builderSha256: hashFile(__filename), esbuildVersion: esbuild.version,
    timing, diagnostic, diagnosticTransform,
    limits: 'Synthetic renderer measurements only; no real workload or Firefox performance claim.' };
  fs.writeFileSync(path.join(output, 'bundle-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify(manifest, null, 2));
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
