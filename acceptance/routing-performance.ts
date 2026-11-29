#!/usr/bin/env tsx
/**
 * Deterministic routing/layout workload harness for the sanitized delegation
 * fixture. It imports the implementation from an immutable source snapshot,
 * never from this checkout, and writes machine-readable results for baseline /
 * candidate comparison.
 *
 * Usage:
 *   tsx acceptance/routing-performance.ts --source PATH --fixture PATH --output PATH
 *
 * `--output` may be a JSON file or a directory. A directory receives
 * `routing-performance-<label>.json`; the generated implementation bundle is
 * kept beside it for evidence.
 *
 * Each cold category is measured in its own fresh child process, before that
 * process performs one discarded warm-up round and the requested measured
 * rounds. The parent only builds the fixed implementation bundle and merges
 * the category results, so no category warms another category's cold path.
 * Children run serially.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, loadavg, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

type AnyRecord = Record<string, any>;
interface CaseTiming {
  name: string;
  ms: number;
  semantic?: AnyRecord;
}
interface LayoutCaseTiming extends CaseTiming {
  updateMs: number;
  planMs: number;
  totalMs: number;
  projects: number;
  nodes: number;
  layoutDigest: string;
  planDigest: string;
  routeCount: number;
  eligibleDelegations: number;
  unavailableDelegations: number;
  returnedUnroutableRoutes: number;
}
interface ScenarioResult {
  scenario: "depth" | "layout-new" | "layout-reused" | "retained";
  cold?: AnyRecord;
  warm?: AnyRecord;
  routeDiagnostics?: AnyRecord;
  retainedDiagnostics?: AnyRecord;
}

const require = createRequire(import.meta.url);
const HARNESS_PATH = fileURLToPath(import.meta.url);
const FORK_ROOT = process.env.OVERVIEW_FORK_ROOT ?? "/fork";
const DEFAULT_DEPENDENCY_ROOT = FORK_ROOT;
const DEFAULT_ESBUILD = join(FORK_ROOT, "node_modules/esbuild");
const DEPTH_RESERVATION = 0.07;
const LAYOUT_TARGET_P95_MS = 100;
const LAYOUT_TARGET_MAX_MS = 250;
const SCENARIOS = ["depth", "layout-new", "layout-reused", "retained"] as const;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseArguments(argv: string[]): Record<string, string | true> {
  const values: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === "--help" || argument === "-h") { values.help = true; continue; }
    if (!argument.startsWith("--")) fail(`Unexpected argument: ${argument}`);
    const equals = argument.indexOf("=");
    if (equals >= 0) { values[argument.slice(2, equals)] = argument.slice(equals + 1); continue; }
    const name = argument.slice(2), next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) fail(`Missing value for --${name}`);
    values[name] = next; index++;
  }
  return values;
}

function usage(): void {
  console.log(`Usage: tsx acceptance/routing-performance.ts --source PATH --fixture PATH --output PATH [options]
  --source PATH           Immutable source snapshot root (required)
  --fixture PATH          Sanitized delegation-routing fixture (required)
  --output PATH           Output JSON file or directory (required)
  --label NAME            Result label (default: source directory name)
  --repetitions N         Measured warm rounds per category (default: 10)
  --warmup N              Discarded warm rounds per category (default: 1)
  --reservation N         StableLayout depth reservation (default: ${DEPTH_RESERVATION})
  --dependency-root PATH  Pinned dependencies for the host run (default: ${DEFAULT_DEPENDENCY_ROOT})
  --esbuild PATH          esbuild module path (default: ${DEFAULT_ESBUILD})
  --tsx PATH              tsx CLI used for fresh child processes (default: <dependency-root>/node_modules/tsx/dist/cli.mjs)

Host runs should pass explicit --dependency-root and --esbuild; the defaults
match the container's /fork mount.
`);
}

function sha256(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
function hashFile(path: string): string { return sha256(readFileSync(path)); }
function readJson(path: string): AnyRecord { return JSON.parse(readFileSync(path, "utf8")) as AnyRecord; }
function writeJson(path: string, value: unknown): void { writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`); }
function walk(root: string, relative = ""): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".build") continue;
    if (entry.isDirectory()) result.push(...walk(root, next));
    else result.push(next);
  }
  return result;
}
function hashTree(root: string): string {
  const hash = createHash("sha256");
  for (const relative of walk(root)) {
    hash.update(relative); hash.update("\0");
    const path = join(root, relative), info = lstatSync(path);
    hash.update(info.isSymbolicLink() ? "link\0" : "file\0");
    hash.update(readFileSync(path)); hash.update("\0");
  }
  return hash.digest("hex");
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as AnyRecord).sort().map(key => `${JSON.stringify(key)}:${canonical((value as AnyRecord)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
function digest(value: unknown): string { return sha256(canonical(value)); }
function percentile(ordered: readonly number[], fraction: number): number {
  return ordered.length ? ordered[Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * fraction) - 1))]! : 0;
}
/** Conventional median: average the two middle samples for even counts. */
function median(ordered: readonly number[]): number {
  if (!ordered.length) return 0;
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}
function statistics(values: readonly number[]): AnyRecord {
  const ordered = [...values].sort((a, b) => a - b);
  const count = ordered.length;
  return {
    count, medianMs: median(ordered), p95Ms: percentile(ordered, 0.95), maxMs: ordered[count - 1] ?? 0,
    meanMs: count ? ordered.reduce((sum, value) => sum + value, 0) / count : 0, minMs: ordered[0] ?? 0,
  };
}

function loadEsbuild(path: string): AnyRecord {
  for (const candidate of [path, DEFAULT_ESBUILD, "esbuild"]) {
    if (!candidate) continue;
    try { return require(candidate) as AnyRecord; } catch { /* try the next candidate */ }
  }
  fail("esbuild is unavailable. Pass --esbuild and --dependency-root for a host run.");
}

function validateNumbers(options: { repetitions: number; warmup: number; reservation: number }): void {
  if (!Number.isInteger(options.repetitions) || options.repetitions < 1 || options.repetitions > 1000) fail("--repetitions must be an integer from 1 to 1000");
  if (!Number.isInteger(options.warmup) || options.warmup < 0 || options.warmup > 100) fail("--warmup must be an integer from 0 to 100");
  if (!Number.isFinite(options.reservation) || options.reservation < 0 || options.reservation > 0.1) fail("--reservation must be between 0 and 0.1");
}

function loadFixture(path: string): AnyRecord {
  const value = readJson(path);
  if (value.schemaVersion !== 1) fail(`Unsupported fixture schemaVersion: ${value.schemaVersion}`);
  for (const key of ["layoutSequence", "depthCases", "routeCases"]) if (!Array.isArray(value[key])) fail(`Fixture is missing ${key}`);
  if (!value.layoutSequence.length) fail("Fixture has no layoutSequence cases");
  if (!value.depthCases.length) fail("Fixture has no depthCases");
  return value;
}

function depthInputs(item: AnyRecord): AnyRecord {
  return {
    projects: item.projects.map((project: AnyRecord) => ({ ...project, parents: new Map(project.parents) })),
    relationships: item.relationships,
    memberToDisplay: new Map(item.memberToDisplay),
    viewport: item.viewport,
  };
}
function layoutInputs(item: AnyRecord): AnyRecord {
  return {
    model: item.model,
    options: item.options ? {
      groups: new Map(item.options.groups ?? []),
      protectedIds: new Set(item.options.protectedIds ?? []),
      framing: item.options.framing,
    } : {},
  };
}
function planViewport(width: number, height: number): AnyRecord { return { x: 8, y: 8, width: width - 16, height: height - 16 }; }

function eligibleDelegationCount(relationships: readonly AnyRecord[], memberToDisplay: ReadonlyMap<string, string>, availableNodeIds: ReadonlySet<string>): number {
  let count = 0;
  for (const edge of relationships) {
    if (edge.kind !== "delegation") continue;
    const source = memberToDisplay.get(edge.source) ?? edge.source;
    const target = memberToDisplay.get(edge.target) ?? edge.target;
    // Mirror baselineDelegations: endpoints absent after mapping are not eligible routes.
    if (!availableNodeIds.has(source) || !availableNodeIds.has(target) || source === target) continue;
    count++;
  }
  return count;
}
function planSemantic(plan: AnyRecord, eligibleDelegations: number): AnyRecord {
  const ranges = [...plan.ranges].map(([id, range]: [string, AnyRecord]) => [id, { min: range.min, max: range.max }])
    .sort((a: any, b: any) => a[0].localeCompare(b[0]));
  const routes = [...plan.routes].map(([id, cached]: [string, AnyRecord]) => ({
    id, source: cached.route.source, target: cached.route.target, kind: cached.route.kind,
    projectId: cached.route.projectId, unroutable: cached.route.unroutable === true,
    sourceSide: cached.sourceSide, targetSide: cached.targetSide,
    points: cached.route.points.map((point: AnyRecord) => [point.x, point.y]), length: cached.route.length,
  })).sort((a: any, b: any) => a.id.localeCompare(b.id));
  const returnedUnroutableRoutes = routes.filter((route: AnyRecord) => route.unroutable).length;
  const membership = routes.filter((route: AnyRecord) => route.kind === "membership").length;
  const routableDelegations = routes.length;
  return {
    projectCount: plan.ranges.size, routeCount: routableDelegations,
    eligibleDelegations, routableDelegations,
    unavailableDelegations: Math.max(0, eligibleDelegations - routableDelegations), returnedUnroutableRoutes,
    membership, delegation: routableDelegations - membership,
    totalLength: routes.reduce((sum: number, route: AnyRecord) => sum + route.length, 0),
    fraction: plan.fraction, ranges, routes, digest: digest({ ranges, routes, fraction: plan.fraction }),
  };
}
function layoutProjection(layout: AnyRecord): AnyRecord[] {
  return layout.projects.map((project: AnyRecord) => ({
    id: project.id, position: project.position, scale: project.scale, bounds: project.bounds, radius: project.radius,
    parents: [...project.parents].sort((a: any, b: any) => a[0].localeCompare(b[0])),
    agents: project.agentIds, workspaces: project.workspaceIds,
    nodes: project.nodes.map((node: AnyRecord) => ({
      id: node.id, kind: node.kind, role: node.role, parentId: node.parentId,
      position: node.position, body: node.body, bounds: node.bounds,
      labelBounds: node.labelBounds, controlBounds: node.controlBounds,
      memberIds: node.memberIds, inactiveGroup: node.inactiveGroup,
    })),
  })).sort((a: any, b: any) => a.id.localeCompare(b.id));
}

function buildImplementation(options: { source: string; outputDir: string; esbuild: AnyRecord; dependencyRoot: string }): { bundlePath: string; bundleSha256: string } {
  const entryPath = join(options.outputDir, "implementation-entry.ts");
  const bundlePath = join(options.outputDir, "implementation.mjs");
  writeFileSync(entryPath, [
    `export { StableLayout } from ${JSON.stringify(join(options.source, "client/layout.ts"))};`,
    `export { planDepthDelegations } from ${JSON.stringify(join(options.source, "client/scene/delegation.ts"))};`,
    `export { routeBetweenPoints } from ${JSON.stringify(join(options.source, "client/routing.ts"))};`,
  ].join("\n") + "\n");
  try {
    options.esbuild.buildSync({
      entryPoints: [entryPath], bundle: true, format: "esm", platform: "node", target: "node20",
      outfile: bundlePath, logLevel: "silent", sourcemap: false, minify: false,
      nodePaths: [join(options.dependencyRoot, "node_modules")],
    });
  } catch (error) {
    fail(`Could not bundle implementation from ${options.source}: ${(error as Error).message}`);
  }
  return { bundlePath, bundleSha256: hashFile(bundlePath) };
}

function dependencyEvidence(root: string, esbuildVersion: string): AnyRecord {
  const rootLock = join(root, "package-lock.json"), hiddenLock = join(root, "node_modules/.package-lock.json");
  const lock = existsSync(rootLock) ? rootLock : existsSync(hiddenLock) ? hiddenLock : null;
  const packageVersion = (name: string): string | null => {
    try { return readJson(join(root, "node_modules", name, "package.json")).version ?? null; } catch { return null; }
  };
  return {
    root, lock: lock ? { path: lock, sha256: hashFile(lock) } : null,
    resolved: { "d3-hierarchy": packageVersion("d3-hierarchy"), esbuild: esbuildVersion, tsx: packageVersion("tsx") },
    node: process.version, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown", totalMemoryBytes: totalmem(),
  };
}

async function runScenario(options: {
  scenario: ScenarioResult["scenario"]; fixture: AnyRecord; implementation: AnyRecord;
  repetitions: number; warmup: number; reservation: number;
}): Promise<ScenarioResult> {
  const StableLayout = options.implementation.StableLayout;
  const planDepthDelegations = options.implementation.planDepthDelegations;
  const routeBetweenPoints = options.implementation.routeBetweenPoints;
  if (typeof StableLayout !== "function" || typeof planDepthDelegations !== "function" || typeof routeBetweenPoints !== "function") {
    fail("Implementation bundle did not expose StableLayout, planDepthDelegations and routeBetweenPoints");
  }
  const measureText = (text: string): number => text.length * 7;
  const makeEngine = (): AnyRecord => {
    const engine = new StableLayout(measureText);
    engine.setDepthReservation(options.reservation);
    return engine;
  };
  const depthCases = options.fixture.depthCases.map(depthInputs);
  const layoutCases = options.fixture.layoutSequence.map(layoutInputs);
  const depthNames = options.fixture.depthCases.map((item: AnyRecord) => item.name as string);
  const layoutNames = options.fixture.layoutSequence.map((item: AnyRecord) => item.name as string);
  const depthEligible = depthCases.map((input: AnyRecord) => eligibleDelegationCount(input.relationships, input.memberToDisplay,
    new Set(input.projects.flatMap((project: AnyRecord) => project.nodes.map((node: AnyRecord) => node.id)))));

  const runDepth = (): { cases: CaseTiming[]; aggregateMs: number } => {
    const cases: CaseTiming[] = depthCases.map((input: AnyRecord, index: number) => {
      const start = performance.now();
      const plan = planDepthDelegations(input.projects, input.relationships, input.memberToDisplay, input.viewport);
      const ms = performance.now() - start;
      return { name: depthNames[index], ms, semantic: planSemantic(plan, depthEligible[index]!) };
    });
    return { cases, aggregateMs: cases.reduce((sum, item) => sum + item.ms, 0) };
  };
  const runLayout = (reused: boolean): { cases: LayoutCaseTiming[]; totalMs: number } => {
    let engine: AnyRecord | null = null;
    let opening: string | undefined;
    const cases: LayoutCaseTiming[] = layoutCases.map((input: AnyRecord, index: number) => {
      if (reused) {
        const nextOpening = options.fixture.layoutSequence[index].opening as string | undefined;
        if (engine === null || (nextOpening !== undefined && nextOpening !== opening)) {
          engine = makeEngine();
          opening = nextOpening;
        }
      }
      const layoutEngine = engine ?? makeEngine();
      const updateStart = performance.now();
      const layout = layoutEngine.update(input.model, options.fixture.layoutSequence[index].width, options.fixture.layoutSequence[index].height, null, input.options);
      const updateMs = performance.now() - updateStart;
      const planStart = performance.now();
      const plan = planDepthDelegations(layout.projects, input.model.edges, layout.memberToDisplay, planViewport(options.fixture.layoutSequence[index].width, options.fixture.layoutSequence[index].height));
      const planMs = performance.now() - planStart;
      const planEvidence = planSemantic(plan, eligibleDelegationCount(input.model.edges, layout.memberToDisplay,
        new Set(layout.nodes.keys())));
      const layoutDigest = digest(layoutProjection(layout));
      return { name: layoutNames[index], updateMs, planMs, totalMs: updateMs + planMs,
        projects: layout.projects.length, nodes: layout.nodes.size, layoutDigest, planDigest: planEvidence.digest,
        routeCount: planEvidence.routeCount, eligibleDelegations: planEvidence.eligibleDelegations,
        unavailableDelegations: planEvidence.unavailableDelegations, returnedUnroutableRoutes: planEvidence.returnedUnroutableRoutes };
    });
    return { cases, totalMs: cases.reduce((sum, item) => sum + item.totalMs, 0) };
  };
  const warmRounds = <T>(run: () => T): { cold: T; rounds: T[] } => {
    const cold = run();
    for (let index = 0; index < options.warmup; index++) run();
    return { cold, rounds: Array.from({ length: options.repetitions }, run) };
  };

  const runRetainedDiagnostics = (): AnyRecord => {
    const settledIndex = options.fixture.layoutSequence.findIndex((item: AnyRecord) => item.name === "first-native-settled");
    const index = settledIndex >= 0 ? settledIndex : options.fixture.layoutSequence.length - 1;
    const item = options.fixture.layoutSequence[index];
    const base = layoutInputs(item);
    const width = item.width, height = item.height;
    const projectionDigest = (layout: AnyRecord): string => digest(layoutProjection(layout));
    const planInputDigest = (layout: AnyRecord): string => digest({
      layout: layoutProjection(layout), edges: base.model.edges,
      memberToDisplay: [...layout.memberToDisplay].sort((a: any, b: any) => a[0].localeCompare(b[0])),
    });
    const seed = () => {
      const engine = makeEngine();
      const start = performance.now();
      const layout = engine.update(base.model, width, height, null, base.options);
      return { engine, layout, seedMs: performance.now() - start, digest: projectionDigest(layout), planDigest: planInputDigest(layout) };
    };
    const update = (engine: AnyRecord, model: AnyRecord, nextWidth: number, nextHeight: number, nextOptions: AnyRecord) => {
      const start = performance.now();
      const layout = engine.update(model, nextWidth, nextHeight, null, nextOptions);
      return { ms: performance.now() - start, layout };
    };
    const plan = (layout: AnyRecord, planWidth: number, planHeight: number) => {
      const start = performance.now();
      const value = planDepthDelegations(layout.projects, base.model.edges, layout.memberToDisplay, planViewport(planWidth, planHeight));
      const ms = performance.now() - start;
      const evidence = planSemantic(value, eligibleDelegationCount(base.model.edges, layout.memberToDisplay,
        new Set(layout.nodes.keys())));
      return { ms, routeCount: evidence.routeCount, eligibleDelegations: evidence.eligibleDelegations,
        unavailableDelegations: evidence.unavailableDelegations, returnedUnroutableRoutes: evidence.returnedUnroutableRoutes,
        fraction: evidence.fraction, digest: evidence.digest };
    };
    const phase = (sample: number): "first" | "warmup" | "measured" =>
      sample === 0 ? "first" : sample <= options.warmup ? "warmup" : "measured";
    const measured = (values: AnyRecord[]) => values.filter(value => value.phase === "measured");

    // Metadata-only samples toggle freshness and labels, never state/topology.
    // The retained geometry is asserted unchanged, so the required plan is
    // skipped and reported as skipped rather than presented as measured work.
    const metadataSeed = seed();
    const metadataCases: AnyRecord[] = [];
    let previousPlanInputDigest = metadataSeed.planDigest;
    for (let sample = 0; sample < 1 + options.warmup + options.repetitions; sample++) {
      const model = JSON.parse(JSON.stringify(base.model));
      for (const host of model.hosts ?? []) if (host.freshness !== undefined) host.freshness = sample % 2 ? "current" : "stale";
      for (const node of model.nodes) {
        if (node.freshness !== undefined) node.freshness = sample % 2 ? "current" : "stale";
        if (node.rosterFreshness !== undefined) node.rosterFreshness = sample % 2 ? "current" : "stale";
        node.label = `${node.label} ${sample % 2 ? "updated" : "restored"}`;
      }
      const result = update(metadataSeed.engine, model, width, height, base.options);
      const layoutDigest = projectionDigest(result.layout);
      const planInputs = planInputDigest(result.layout);
      const sameAsSeed = layoutDigest === metadataSeed.digest;
      const sameAsPreviousPlanInputs = planInputs === previousPlanInputDigest;
      let planEvidence: AnyRecord;
      if (sameAsPreviousPlanInputs) {
        planEvidence = { skipped: true, reason: "metadata-only; plan inputs unchanged from previous retained update" };
      } else {
        const planned = plan(result.layout, width, height);
        planEvidence = { skipped: false, ms: planned.ms, routeCount: planned.routeCount,
          eligibleDelegations: planned.eligibleDelegations, unavailableDelegations: planned.unavailableDelegations,
          returnedUnroutableRoutes: planned.returnedUnroutableRoutes, fraction: planned.fraction, digest: planned.digest };
      }
      metadataCases.push({ sample, phase: phase(sample), updateMs: result.ms, layoutDigest, sameAsSeed,
        sameAsPreviousPlanInputs, plan: planEvidence });
      previousPlanInputDigest = planInputs;
    }
    const metadataMeasured = measured(metadataCases);

    // Alternate a real outward resize with restoration; both geometry changes
    // require the same planDepthDelegations work as the renderer batch.
    const resizeSeed = seed();
    const resizeCases: AnyRecord[] = [];
    for (let sample = 0; sample < 1 + options.warmup + options.repetitions; sample++) {
      const outward = sample % 2 === 0;
      const nextWidth = outward ? width + 120 : width, nextHeight = outward ? height + 80 : height;
      const updated = update(resizeSeed.engine, base.model, nextWidth, nextHeight, base.options);
      const planned = plan(updated.layout, nextWidth, nextHeight);
      resizeCases.push({ sample, phase: phase(sample), kind: outward ? "outward" : "restore", width: nextWidth, height: nextHeight,
        updateMs: updated.ms, planMs: planned.ms, totalMs: updated.ms + planned.ms,
        routeCount: planned.routeCount, eligibleDelegations: planned.eligibleDelegations,
        unavailableDelegations: planned.unavailableDelegations, returnedUnroutableRoutes: planned.returnedUnroutableRoutes,
        fraction: planned.fraction, planDigest: planned.digest,
        layoutDigest: projectionDigest(updated.layout) });
    }
    const resizeEvidence = (kind: string) => {
      const values = measured(resizeCases).filter(value => value.kind === kind);
      return { count: values.length, firstMs: values[0]?.totalMs ?? 0,
        stats: { update: statistics(values.map(value => value.updateMs)), plan: statistics(values.map(value => value.planMs)),
          total: statistics(values.map(value => value.totalMs)) },
        routeCounts: values.map(value => value.routeCount), cases: values };
    };

    // A real grouping topology change must include its required plan work.
    // The first expand is separate evidence; measured updates alternate
    // expand/collapse after the discarded warm-up.
    const groupSeed = seed();
    const group = (groupSeed.layout.groups as AnyRecord[]).find(value => value.memberIds.length >= 2 && !value.expanded)
      ?? (groupSeed.layout.groups as AnyRecord[]).find(value => value.memberIds.length >= 2);
    let groupEvidence: AnyRecord = { available: false };
    if (group) {
      const expandOptions = { ...base.options, groups: new Map(base.options.groups ?? []) };
      expandOptions.groups.set(group.id, "expanded");
      const collapseOptions = { ...base.options, groups: new Map(base.options.groups ?? []) };
      collapseOptions.groups.set(group.id, "collapsed");
      const groupCases: AnyRecord[] = [];
      for (let sample = 0; sample < 1 + options.warmup + options.repetitions; sample++) {
        const expanded = sample % 2 === 0;
        const result = update(groupSeed.engine, base.model, width, height, expanded ? expandOptions : collapseOptions);
        const planned = plan(result.layout, width, height);
        groupCases.push({ sample, phase: phase(sample), kind: expanded ? "expand" : "collapse",
          updateMs: result.ms, planMs: planned.ms, totalMs: result.ms + planned.ms,
          routeCount: planned.routeCount, eligibleDelegations: planned.eligibleDelegations,
          unavailableDelegations: planned.unavailableDelegations, returnedUnroutableRoutes: planned.returnedUnroutableRoutes,
          fraction: planned.fraction, planDigest: planned.digest, layoutDigest: projectionDigest(result.layout), nodes: result.layout.nodes.size,
          expanded: result.layout.groups.find((value: AnyRecord) => value.id === group.id)?.expanded === true,
          sameAsSeed: projectionDigest(result.layout) === groupSeed.digest });
      }
      const summarize = (kind: string) => {
        const values = measured(groupCases).filter(value => value.kind === kind);
        return { count: values.length, firstMs: values[0]?.totalMs ?? 0,
          stats: { update: statistics(values.map(value => value.updateMs)), plan: statistics(values.map(value => value.planMs)),
            total: statistics(values.map(value => value.totalMs)) },
          routeCounts: values.map(value => value.routeCount), cases: values };
      };
      groupEvidence = { available: true, id: group.id, memberCount: group.memberIds.length,
        first: groupCases[0], expand: summarize("expand"), collapse: summarize("collapse") };
    }

    const metadataPlans = metadataMeasured.filter(value => !value.plan.skipped).map(value => value.plan.ms);
    const metadataPlanSkipped = metadataPlans.length === 0;
    return {
      settledCase: item.name, opening: item.opening, width, height,
      seed: { metadataMs: metadataSeed.seedMs, resizeMs: resizeSeed.seedMs, groupMs: groupSeed.seedMs },
      samples: options.repetitions, warmup: options.warmup,
      metadata: { samples: metadataMeasured.length, warmup: options.warmup, first: metadataCases[0], cases: metadataMeasured,
        stats: { update: statistics(metadataMeasured.map(value => value.updateMs)), plan: statistics(metadataPlans) },
        geometryUnchanged: metadataMeasured.every(value => value.sameAsSeed),
        planSkipped: metadataPlanSkipped,
        planReason: metadataPlanSkipped ? "metadata-only; plan inputs unchanged from previous retained update"
          : "measured for samples whose plan inputs changed" },
      resize: { samples: measured(resizeCases).length, warmup: options.warmup, first: resizeCases[0],
        outward: resizeEvidence("outward"), restore: resizeEvidence("restore") },
      group: groupEvidence,
      note: "Seeded retained-engine diagnostics; setup is untimed and excluded from the primary aggregate. First changes are separate evidence; one discarded warm-up and the requested measured samples follow. Every true geometry change includes its required planDepthDelegations work; metadata-only samples assert unchanged layout inputs relative to the previous retained update and report the plan as skipped; returning to an earlier geometry is still a plan-input change.",
    };
  };

  if (options.scenario === "retained") {
    return { scenario: "retained", retainedDiagnostics: runRetainedDiagnostics() };
  }

  if (options.scenario === "depth") {
    const { cold, rounds } = warmRounds(runDepth);
    const caseRounds: number[][] = depthNames.map(() => []);
    const caseSemantics: AnyRecord[][] = depthNames.map(() => []);
    rounds.forEach(round => round.cases.forEach((item, index) => { caseRounds[index]!.push(item.ms); caseSemantics[index]!.push(item.semantic!); }));
    const cases = depthNames.map((name: string, index: number) => {
      const semantics = caseSemantics[index]!, first = semantics[0]!;
      const stable = semantics.every(item => item.digest === first.digest);
      return { name, weight: 1, coldMs: cold.cases[index]!.ms, samplesMs: caseRounds[index], stats: statistics(caseRounds[index]!),
        semantic: { projectCount: first.projectCount, routeCount: first.routeCount, eligibleDelegations: first.eligibleDelegations,
          routableDelegations: first.routableDelegations, unavailableDelegations: first.unavailableDelegations,
          returnedUnroutableRoutes: first.returnedUnroutableRoutes, membership: first.membership, delegation: first.delegation,
          totalLength: first.totalLength, fraction: first.fraction, digest: first.digest },
        semanticStable: stable };
    });
    // Route cases are diagnostic only and run after the measured depth rounds.
    const routeDiagnostics: AnyRecord[] = options.fixture.routeCases.map((item: AnyRecord) => {
      const start = performance.now();
      const points = routeBetweenPoints(item.start, item.end, item.obstacles, item.viewport);
      const ms = performance.now() - start;
      return { name: item.name, ms, routable: Array.isArray(points), pointCount: points?.length ?? 0, digest: digest(points ?? null) };
    });
    return {
      scenario: "depth",
      cold: { cases: cold.cases.map(({ name, ms, semantic }) => ({ name, ms,
        semantic: { routeCount: semantic!.routeCount, eligibleDelegations: semantic!.eligibleDelegations,
          routableDelegations: semantic!.routableDelegations, unavailableDelegations: semantic!.unavailableDelegations,
          returnedUnroutableRoutes: semantic!.returnedUnroutableRoutes, fraction: semantic!.fraction, digest: semantic!.digest } })), aggregateMs: cold.aggregateMs },
      warm: { cases, aggregate: statistics(rounds.map(round => round.aggregateMs)), rounds: rounds.map(round => round.aggregateMs) },
      routeDiagnostics: { cases: routeDiagnostics, summary: statistics(routeDiagnostics.map((item: AnyRecord) => item.ms)),
        note: "Diagnostic query boundaries; omitted from the routing aggregate by contract." },
    };
  }

  const reused = options.scenario === "layout-reused";
  const { cold, rounds } = warmRounds(() => runLayout(reused));
  const caseRounds: { update: number[]; plan: number[]; total: number[] }[] = layoutNames.map(() => ({ update: [], plan: [], total: [] }));
  const caseSemantics: AnyRecord[][] = layoutNames.map(() => []);
  rounds.forEach(round => round.cases.forEach((item, index) => {
    caseRounds[index]!.update.push(item.updateMs); caseRounds[index]!.plan.push(item.planMs); caseRounds[index]!.total.push(item.totalMs);
    caseSemantics[index]!.push({ layout: item.layoutDigest, plan: item.planDigest, routeCount: item.routeCount,
      eligibleDelegations: item.eligibleDelegations, unavailableDelegations: item.unavailableDelegations,
      returnedUnroutableRoutes: item.returnedUnroutableRoutes, projects: item.projects, nodes: item.nodes });
  }));
  const cases = layoutNames.map((name: string, index: number) => {
    const semantics = caseSemantics[index]!, first = semantics[0]!;
    const stable = semantics.every(item => item.layout === first.layout && item.plan === first.plan);
    return { name, coldMs: cold.cases[index]!.totalMs, coldUpdateMs: cold.cases[index]!.updateMs, coldPlanMs: cold.cases[index]!.planMs,
      samplesMs: caseRounds[index],
      stats: { update: statistics(caseRounds[index]!.update), plan: statistics(caseRounds[index]!.plan), total: statistics(caseRounds[index]!.total) },
      semantic: first, semanticStable: stable };
  });
  return {
    scenario: options.scenario,
    cold: { cases: cold.cases.map(({ name, updateMs, planMs, totalMs, projects, nodes, layoutDigest, planDigest, routeCount, eligibleDelegations, unavailableDelegations, returnedUnroutableRoutes }) => ({
      name, updateMs, planMs, totalMs, projects, nodes, layoutDigest, planDigest, routeCount, eligibleDelegations, unavailableDelegations, returnedUnroutableRoutes })), totalMs: cold.totalMs },
    warm: { cases, aggregate: statistics(rounds.map(round => round.totalMs)), rounds: rounds.map(round => round.totalMs) },
  };
}

function scenarioCommand(options: {
  scenario: ScenarioResult["scenario"]; tsx: string; source: string; fixture: string; fixtureSha: string; output: string; label: string;
  repetitions: number; warmup: number; reservation: number; implementation: string; implementationSha: string; result: string;
}): string[] {
  return [options.tsx, HARNESS_PATH, "--scenario", options.scenario, "--source", options.source, "--fixture", options.fixture,
    "--fixture-sha", options.fixtureSha, "--output", options.output, "--label", options.label,
    "--repetitions", String(options.repetitions), "--warmup", String(options.warmup), "--reservation", String(options.reservation),
    "--implementation", options.implementation, "--implementation-sha", options.implementationSha, "--result", options.result];
}

function runChildScenario(options: {
  scenario: ScenarioResult["scenario"]; tsx: string; source: string; fixture: string; fixtureSha: string; output: string; label: string;
  repetitions: number; warmup: number; reservation: number; implementation: string; implementationSha: string; result: string;
}): ScenarioResult {
  const child = spawnSync(process.execPath, scenarioCommand(options), {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, OVERVIEW_FORK_ROOT: process.env.OVERVIEW_FORK_ROOT ?? FORK_ROOT },
  });
  if (child.status !== 0) {
    const details = [child.error?.message, child.stdout, child.stderr].filter(Boolean).join("\n");
    fail(`Scenario ${options.scenario} failed (${child.status}):\n${details}`);
  }
  if (!existsSync(options.result)) fail(`Scenario ${options.scenario} did not write its result`);
  const value = readJson(options.result);
  if (value.scenario !== options.scenario) fail(`Scenario ${options.scenario} wrote ${value.scenario}`);
  return value as ScenarioResult;
}

async function main(): Promise<void> {
  const argv = parseArguments(process.argv.slice(2));
  if (argv.help) { usage(); return; }
  const sourceArg = argv.source, fixtureArg = argv.fixture, outputArg = argv.output;
  if (typeof sourceArg !== "string" || typeof fixtureArg !== "string" || typeof outputArg !== "string") {
    usage(); fail("--source, --fixture and --output are required");
  }
  const source = resolve(sourceArg), fixturePath = resolve(fixtureArg), output = resolve(outputArg);
  const label = typeof argv.label === "string" ? argv.label : basename(source);
  const repetitions = Number(argv.repetitions ?? 10), warmup = Number(argv.warmup ?? 1), reservation = Number(argv.reservation ?? DEPTH_RESERVATION);
  validateNumbers({ repetitions, warmup, reservation });
  const outputFile = output.endsWith(".json") ? output : join(output, `routing-performance-${label}.json`);
  const outputDir = output.endsWith(".json") ? dirname(output) : output;
  const dependencyRoot = resolve(typeof argv["dependency-root"] === "string" ? argv["dependency-root"] : DEFAULT_DEPENDENCY_ROOT);
  const esbuildPath = typeof argv.esbuild === "string" ? argv.esbuild : join(dependencyRoot, "node_modules/esbuild");
  const tsx = resolve(typeof argv.tsx === "string" ? argv.tsx : join(dependencyRoot, "node_modules/tsx/dist/cli.mjs"));
  const scenarioArg = typeof argv.scenario === "string" ? argv.scenario : "all";
  const childScenario = scenarioArg !== "all";
  if (childScenario && !SCENARIOS.includes(scenarioArg as ScenarioResult["scenario"])) {
    fail(`--scenario must be one of ${SCENARIOS.join(", ")} or all`);
  }

  if (!existsSync(join(source, "client/layout.ts")) || !existsSync(join(source, "client/scene/delegation.ts")) || !existsSync(join(source, "client/routing.ts"))) {
    fail(`Source does not contain the expected implementation files: ${source}`);
  }
  const fixture = loadFixture(fixturePath);

  if (childScenario) {
    const implementationPath = typeof argv.implementation === "string" ? resolve(argv.implementation) : "";
    const implementationSha = typeof argv["implementation-sha"] === "string" ? argv["implementation-sha"] : "";
    const resultPath = typeof argv.result === "string" ? resolve(argv.result) : "";
    if (!implementationPath || !implementationSha || !resultPath) fail("Child scenario needs --implementation, --implementation-sha and --result");
    if (hashFile(implementationPath) !== implementationSha) fail("Implementation bundle hash changed");
    if (typeof argv["fixture-sha"] === "string" && hashFile(fixturePath) !== argv["fixture-sha"]) fail("Fixture bytes changed during measurement");
    const implementation = await import(`${pathToFileURL(implementationPath).href}?v=${implementationSha}`);
    const result = await runScenario({ scenario: scenarioArg as ScenarioResult["scenario"], fixture, implementation, repetitions, warmup, reservation });
    writeJson(resultPath, result);
    return;
  }

  if (!existsSync(tsx)) fail(`tsx CLI is unavailable: ${tsx}. Pass --tsx or --dependency-root.`);
  mkdirSync(outputDir, { recursive: true });
  const esbuild = loadEsbuild(esbuildPath);
  const sourceSha256 = hashTree(source), fixtureSha256 = hashFile(fixturePath), harnessSha256 = hashFile(HARNESS_PATH);
  const built = buildImplementation({ source, outputDir, esbuild, dependencyRoot });
  const tempDir = join(outputDir, `.routing-performance-${process.pid}`);
  const retainedCategoryDir = join(outputDir, "categories");
  mkdirSync(tempDir, { recursive: true });
  mkdirSync(retainedCategoryDir, { recursive: true });
  const environmentStart = { loadAverage: loadavg() };
  try {
    const results: Record<string, ScenarioResult> = {};
    const categoryResults: Record<string, { path: string; sha256: string; bytes: number }> = {};
    for (const scenario of SCENARIOS) {
      const resultPath = join(tempDir, `${scenario}.json`);
      console.error(`[routing-performance] ${label}: starting ${scenario}`);
      results[scenario] = runChildScenario({ scenario, tsx, source, fixture: fixturePath, fixtureSha: fixtureSha256, output: outputFile, label,
        repetitions, warmup, reservation, implementation: built.bundlePath, implementationSha: built.bundleSha256, result: resultPath });
      const resultBytes = readFileSync(resultPath);
      const retainedCategoryPath = join(retainedCategoryDir, `${scenario}.json`);
      writeFileSync(retainedCategoryPath, resultBytes);
      categoryResults[scenario] = { path: retainedCategoryPath, sha256: sha256(resultBytes), bytes: resultBytes.length };
      console.error(`[routing-performance] ${label}: finished ${scenario}`);
      writeJson(`${outputFile}.partial.json`, { status: "partial", label, completed: Object.keys(results), results, categoryResults });
    }
    const afterSource = hashTree(source), afterFixture = hashFile(fixturePath);
    const afterHarness = hashFile(HARNESS_PATH), afterImplementation = hashFile(built.bundlePath);
    if (afterSource !== sourceSha256 || afterFixture !== fixtureSha256 ||
      afterHarness !== harnessSha256 || afterImplementation !== built.bundleSha256) {
      fail("Source, fixture, harness or implementation bytes changed during measurement");
    }
    const outputValue = {
      schemaVersion: 1,
      tool: "acceptance/routing-performance.ts",
      generatedAt: new Date().toISOString(),
      label,
      source: { root: source, sha256: sourceSha256 },
      fixture: { path: fixturePath, sha256: fixtureSha256,
        layoutCases: fixture.layoutSequence.map((item: AnyRecord) => item.name),
        depthCases: fixture.depthCases.map((item: AnyRecord) => item.name),
        weights: Object.fromEntries(fixture.depthCases.map((item: AnyRecord) => [item.name, 1])) },
      harness: { path: HARNESS_PATH, sha256: harnessSha256 },
      implementation: { bundle: built.bundlePath, sha256: built.bundleSha256 },
      categories: categoryResults,
      dependency: dependencyEvidence(dependencyRoot, esbuild.version ?? "unknown"),
      settings: { repetitions, warmup, reservation, measure: "text.length * 7", planViewport: "8px inset",
        cold: "each cold category runs in its own fresh child process before its warm-up",
        coldCategories: ["depth", "layout-new", "layout-reused"], retainedSamples: repetitions, retainedWarmup: warmup,
        scenarios: [...SCENARIOS], target: { layoutP95Ms: LAYOUT_TARGET_P95_MS, layoutMaxMs: LAYOUT_TARGET_MAX_MS } },
      cold: { depth: results.depth!.cold, layoutNew: results["layout-new"]!.cold, layoutReused: results["layout-reused"]!.cold },
      warm: { depth: results.depth!.warm, layoutNew: results["layout-new"]!.warm, layoutReused: results["layout-reused"]!.warm },
      routeDiagnostics: results.depth!.routeDiagnostics,
      retainedDiagnostics: results.retained?.retainedDiagnostics,
      environment: { loadAverageStart: environmentStart.loadAverage, loadAverageEnd: loadavg() },
    };
    writeJson(outputFile, outputValue);
    rmSync(`${outputFile}.partial.json`, { force: true });
    console.log(JSON.stringify({
      output: outputFile, source: outputValue.source.sha256, fixture: outputValue.fixture.sha256,
      implementation: outputValue.implementation.sha256,
      depthAggregateWarm: outputValue.warm.depth!.aggregate,
      layoutNewWarm: outputValue.warm.layoutNew!.aggregate, layoutReusedWarm: outputValue.warm.layoutReused!.aggregate,
      routeDiagnostics: outputValue.routeDiagnostics?.summary,
    }, null, 2));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch(error => fail(String(error?.stack ?? error)));
