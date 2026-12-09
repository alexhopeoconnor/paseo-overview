#!/usr/bin/env python3
"""Compare matched fixed-collapse Firefox fixture runs; reject graph drift."""
import argparse
import json
from pathlib import Path
import statistics

parser = argparse.ArgumentParser()
parser.add_argument('--baseline', required=True)
parser.add_argument('--candidate', required=True)
parser.add_argument('--baseline-manifest', required=True)
parser.add_argument('--candidate-manifest', required=True)
parser.add_argument('--baseline-diagnostic')
parser.add_argument('--candidate-diagnostic')
parser.add_argument('--output', required=True)
args = parser.parse_args()
if bool(args.baseline_diagnostic) != bool(args.candidate_diagnostic):
    parser.error('Supply both diagnostic runs, or neither')


def read(path, kind):
    value = json.loads(Path(path).read_text())
    if not value.get('ok') or value.get('kind') != kind:
        raise ValueError(f'{path}: missing successful {kind} result')
    if value.get('sourceIntegrityBefore') != value['sourceIdentity']['sha256'] or value.get('sourceIntegrityAfter') != value['sourceIdentity']['sha256']:
        raise ValueError(f'{path}: source snapshot integrity was not verified before and after the run')
    if value.get('bundleSha256After') != value.get('bundleSha256') or value.get('fixtureSha256After') != value.get('fixtureSha256'):
        raise ValueError(f'{path}: bundle or fixture integrity was not verified after the run')
    return value


def equivalent_input(a, b):
    for key in ('fixtureSha256', 'runnerSha256', 'digestUtilitySha256', 'driverSha256', 'firefoxLauncherSha256', 'firefoxBinarySha256', 'firefoxLibxulSha256', 'settings', 'warmups', 'repetitions'):
        if a.get(key) != b.get(key): raise ValueError(f'Comparison input differs: {key}')
    for key in ('version', 'buildId', 'headed'):
        if a['browser'].get(key) != b['browser'].get(key): raise ValueError(f'Firefox identity differs: {key}')
    if a['environment']['viewport'] != b['environment']['viewport']:
        raise ValueError('Viewport or device pixel ratio differs')
    if a['environment'].get('webgl') != b['environment'].get('webgl'):
        raise ValueError('Browser-reported WebGL environment differs')
    for key in ('affinityCpuCount', 'cpu.max', 'memory.max'):
        if a['resourcesBefore'].get(key) != b['resourcesBefore'].get(key):
            raise ValueError(f'Runtime resource constraint differs: {key}')


def equivalent_graph(a, b, label):
    for key in ('scope', 'selected', 'events', 'projects', 'workspaces', 'sourceNodes', 'edges'):
        if a.get(key) != b.get(key): raise ValueError(f'{label}: graph parity mismatch: {key}')
    if len(a['nodes']) != len(b['nodes']): raise ValueError(f'{label}: rendered node count mismatch')
    for left, right in zip(a['nodes'], b['nodes']):
        for key in ('id', 'kind', 'members'):
            if left.get(key) != right.get(key): raise ValueError(f'{label}: rendered node mismatch: {key}')
        for key in ('x', 'y', 'width', 'height'):
            if abs(left[key] - right[key]) > .5:
                raise ValueError(f'{label}: {left["id"]} {key} differs by more than 0.5 CSS px')


def pair_cases(a, b, label):
    if len(a['cases']) != len(b['cases']): raise ValueError(f'{label}: case count differs')
    pairs = []
    for left, right in zip(a['cases'], b['cases']):
        key = (left['name'], left['round'], left['warmup'])
        if key != (right['name'], right['round'], right['warmup']): raise ValueError(f'{label}: case ordering differs')
        if left['name'] == 'targets':
            if left['targets'] != right['targets']: raise ValueError(f'{label}: event targets differ')
        else:
            equivalent_graph(left['parity'], right['parity'], f'{label} {key}')
            if left.get('viewport') != right.get('viewport'): raise ValueError(f'{label}: case viewport differs')
            if left.get('target') != right.get('target'): raise ValueError(f'{label}: group activation target differs')
        pairs.append((left, right))
    return pairs


baseline, candidate = read(args.baseline, 'timing'), read(args.candidate, 'timing')
before_manifest, after_manifest = (json.loads(Path(path).read_text()) for path in (args.baseline_manifest, args.candidate_manifest))
for run, manifest in ((baseline, before_manifest), (candidate, after_manifest)):
    if manifest.get('sourceIdentity') != run['sourceIdentity'] or manifest['timing']['sha256'] != run['bundleSha256']:
        raise ValueError('Timing run is not bound to the supplied source/bundle manifest')
for key in ('entrySha256', 'builderSha256', 'esbuildVersion'):
    if before_manifest.get(key) != after_manifest.get(key): raise ValueError(f'Builder or shared entry differs: {key}')
for kind in ('timing', 'diagnostic'):
    deps = lambda manifest: [item for item in manifest[kind]['inputs'] if item['kind'] in ('dependency', 'host-dependency', 'other', 'entry')]
    if deps(before_manifest) != deps(after_manifest): raise ValueError(f'{kind} bundled dependency inputs differ')
equivalent_input(baseline, candidate)
pairs = pair_cases(baseline, candidate, 'timing')
measurements = {}
for left, right in pairs:
    if left['warmup'] or left['name'] == 'targets': continue
    metric = ('wallThroughRestoreMs' if left['name'] == 'resize' else
              'wallThroughTwoFramesMs' if left['name'] == 'expand' else 'throughTwoFramesMs')
    row = measurements.setdefault(left['name'], {'metric': metric, 'baselineMs': [], 'candidateMs': []})
    row['baselineMs'].append(left[metric]);row['candidateMs'].append(right[metric])
for row in measurements.values():
    row['baselineMedianMs'] = statistics.median(row['baselineMs'])
    row['candidateMedianMs'] = statistics.median(row['candidateMs'])
    row['medianDifferenceMs'] = row['candidateMedianMs'] - row['baselineMedianMs']

diagnostics = None
if args.baseline_diagnostic:
    before, after = read(args.baseline_diagnostic, 'diagnostic'), read(args.candidate_diagnostic, 'diagnostic')
    equivalent_input(before, after)
    for timed, diagnostic in ((baseline, before), (candidate, after)):
        if timed['sourceIdentity'] != diagnostic['sourceIdentity']:
            raise ValueError('Timing and diagnostic runs do not bind the same source')
        for key in ('fixtureSha256', 'settings', 'runnerSha256', 'digestUtilitySha256', 'driverSha256', 'firefoxBinarySha256', 'firefoxLibxulSha256'):
            if timed.get(key) != diagnostic.get(key): raise ValueError(f'Timing/diagnostic mismatch: {key}')
        for key in ('version', 'buildId', 'headed'):
            if timed['browser'].get(key) != diagnostic['browser'].get(key): raise ValueError(f'Timing/diagnostic Firefox mismatch: {key}')
        if timed['environment']['viewport'] != diagnostic['environment']['viewport'] or timed['environment'].get('webgl') != diagnostic['environment'].get('webgl'):
            raise ValueError('Timing/diagnostic rendering environment differs')
    if before['bundleSha256'] != before_manifest['diagnostic']['sha256'] or after['bundleSha256'] != after_manifest['diagnostic']['sha256']:
        raise ValueError('Diagnostic run is not bound to the supplied bundle manifest')
    diagnostic_pairs = pair_cases(before, after, 'diagnostic')
    diagnostics = [{'name': left['name'], 'round': left['round'], 'warmup': left['warmup'],
                    'baseline': left['evidence']['counters'], 'candidate': right['evidence']['counters']}
                   for left, right in diagnostic_pairs if left['name'] != 'targets']

out = {'ok': True, 'baselineSource': baseline['sourceIdentity'], 'candidateSource': candidate['sourceIdentity'],
       'fixtureSha256': baseline['fixtureSha256'], 'browser': baseline['browser'],
       'viewport': baseline['environment']['viewport'], 'settings': baseline['settings'],
       'graphParity': 'IDs, membership, scope, events and positions match within 0.5 CSS px for all matched cases',
       'measurements': measurements, 'diagnostics': diagnostics,
       'limitations': ['Synthetic captured input, not live Paseo hydration', 'Renderer fixture, not a physical-phone test',
                       'Two animation frames are not proof of full app interactivity',
                       'No automatic performance acceptance threshold is asserted']}
Path(args.output).write_text(json.dumps(out, indent=2) + '\n')
print(json.dumps({'ok': True, 'cases': len(pairs), 'output': args.output}))
