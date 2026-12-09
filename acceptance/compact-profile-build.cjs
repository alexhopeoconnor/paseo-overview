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
if (!/^[a-f0-9]{64}$/.test(args['source-id'])) throw new Error('source-id must be a verified SHA-256 identity');
const sourceKind = args['source-kind'] || 'artifact';
if (!['artifact', 'snapshot'].includes(sourceKind)) throw new Error('source-kind must be artifact or snapshot');
const fixtureSha = 'bb5b4b8d168352e29c1a00583911710d4efea9916b795a69b72f610b3fbed5d4';
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const hashFile = name => hash(fs.readFileSync(name));
if (hashFile(args.fixture) !== fixtureSha) throw new Error('Captured fixture SHA-256 mismatch');
const source = fs.realpathSync(args.source), entry = path.join(__dirname, 'compact-profile-entry.ts');
// Same content fingerprint as snapshot-digest.py: path NUL file-SHA newline,
// sorted by relative path. Do not silently follow symlinks or hash installed
// dependencies as source; dependency identities are recorded separately.
function snapshotDigest(root) {
  const files = [];
  function visit(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isSymbolicLink()) throw new Error(`Symlink in source snapshot: ${full}`);
      if (item.isDirectory()) { if (!['.git', 'node_modules'].includes(item.name)) visit(full); }
      else if (item.isFile()) files.push(full);
      else throw new Error(`Non-regular file in source snapshot: ${full}`);
    }
  }
  visit(root);
  files.sort((a,b) => { const x = path.relative(root,a), y = path.relative(root,b); return x < y ? -1 : x > y ? 1 : 0; });
  const digest = crypto.createHash('sha256');
  for (const file of files) digest.update(`${path.relative(root,file).split(path.sep).join('/')}\0${hashFile(file)}\n`);
  return digest.digest('hex');
}
if (sourceKind === 'snapshot' && snapshotDigest(source) !== args['source-id']) throw new Error('Source snapshot digest mismatch before build');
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
    nodePaths: [path.join(source, 'node_modules'), process.env.OVERVIEW_NODE_MODULES || '/fork/node_modules', ...(process.env.OVERVIEW_HOST_NODE_MODULES ? [process.env.OVERVIEW_HOST_NODE_MODULES] : [])],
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
  const dependencyRoot = path.resolve(process.env.OVERVIEW_NODE_MODULES || '/fork/node_modules');
  const hostDependencyRoot = process.env.OVERVIEW_HOST_NODE_MODULES && path.resolve(process.env.OVERVIEW_HOST_NODE_MODULES);
  const inputs = Object.keys(result.metafile.inputs).map(name => {
    const full = path.resolve(name), relative = root => {
      const value = path.relative(root, full);
      return value && !value.startsWith(`..${path.sep}`) && value !== '..' && !path.isAbsolute(value) ? value.split(path.sep).join('/') : null;
    };
    const sourcePath = relative(source), dependencyPath = relative(dependencyRoot), hostPath = hostDependencyRoot && relative(hostDependencyRoot);
    const kind = dependencyPath ? 'dependency' : hostPath ? 'host-dependency' : sourcePath ? 'source' : full === entry ? 'entry' : 'other';
    return { kind, path: dependencyPath || hostPath || sourcePath || (full === entry ? 'compact-profile-entry.ts' : full), sha256: hashFile(full) };
  }).sort((a,b) => `${a.kind}:${a.path}`.localeCompare(`${b.kind}:${b.path}`));
  return { path: outfile, sha256: hash(bytes), bytes: bytes.length, metafileSha256: hashFile(`${outfile}.metafile.json`), inputs };
}

(async () => {
  const timing = await build(false), diagnostic = await build(true);
  if (sourceKind === 'snapshot' && snapshotDigest(source) !== args['source-id']) throw new Error('Source snapshot changed during build');
  const manifest = { schemaVersion: 1, sourceIdentity: { kind: sourceKind, sha256: args['source-id'] },
    ...(sourceKind === 'artifact' ? { artifactId: args['source-id'] } : {}), source,
    fixture: { path: args.fixture, sha256: fixtureSha }, entrySha256: hashFile(entry),
    builderSha256: hashFile(__filename), esbuildVersion: esbuild.version,
    timing, diagnostic, diagnosticTransform,
    limits: 'Synthetic renderer measurements only; no real workload or Firefox performance claim.' };
  fs.writeFileSync(path.join(output, 'bundle-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify(manifest, null, 2));
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
