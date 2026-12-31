const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const browserArgs = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const html = '<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:Arial,sans-serif;background:#f7f8fb}#graph{position:relative;width:100%;height:100%;overflow:hidden}</style><div id="graph"></div></html>';

const sha256Buffer = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const sha256File = file => sha256Buffer(fs.readFileSync(file));
const round = (value, digits = 3) => typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : value;

function resolveSourceImport(target) {
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts'), path.join(target, 'index.tsx')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return target;
}

async function buildGraph({ sourceRoot, output, entry, name }) {
  const { build } = require('/fork/node_modules/esbuild');
  await fsp.mkdir(output, { recursive: true });
  const bundle = path.join(output, name);
  const nodePaths = [
    ...(process.env.OVERVIEW_GRAPH_NODE_PATHS ? process.env.OVERVIEW_GRAPH_NODE_PATHS.split(path.delimiter) : []),
    '/plugin/node_modules',
    path.join(sourceRoot, 'node_modules'),
    '/fork/node_modules',
  ].filter((value, index, list) => value && list.indexOf(value) === index);
  await build({
    entryPoints: [entry],
    nodePaths,
    plugins: [{
      name: 'overview-graph-source',
      setup(builder) {
        builder.onResolve({ filter: /^\.\.?\// }, args => {
          if (path.resolve(args.importer) !== entry) return undefined;
          const target = path.resolve(sourceRoot, 'acceptance', args.path);
          const resolved = resolveSourceImport(target);
          if (fs.existsSync(resolved)) return { path: resolved };
          if (args.path.startsWith('../')) throw new Error(`Missing source import ${target}`);
          // New acceptance fixtures stay current while product imports bind to sourceRoot.
          return { path: resolveSourceImport(path.resolve('/plugin/acceptance', args.path)) };
        });
      },
    }],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    define: { global: 'globalThis' },
    outfile: bundle,
  });
  return bundle;
}

const settle = (page, count = 3) => page.evaluate(n => new Promise(resolve => {
  let seen = 0;
  const tick = () => {
    seen += 1;
    if (seen >= n) resolve(); else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), count);

module.exports = { browserArgs, html, sha256File, round, buildGraph, settle };
