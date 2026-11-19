// AIDIAG-001 spike (epic 18 NFR-035, Risk 1). The harness under
// scripts/spikes/aidiag-001/ is not wired into the app; these tests cover the
// parts that run without a model: the domain-map and C4 skeleton builders and
// the cap, the prompt and output schemas, the JSON parse check, the timing
// summary and the cap projection. The skeleton caps module
// (src/main/ai/diagramSkeletonCaps.js) is the spike's one app-side output.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDomainSkeleton,
  buildC4Skeleton,
  capSkeleton,
  serialiseSkeleton,
  SPIKE_KNOWN_EXTERNALS,
} from '../../../scripts/spikes/aidiag-001/skeleton.mjs';
import { buildDiagramMessages, outputSchemaFor } from '../../../scripts/spikes/aidiag-001/prompt.mjs';
import { parseDiagramOutput } from '../../../scripts/spikes/aidiag-001/parse.mjs';
import { summariseRuns, maxElementsWithin } from '../../../scripts/spikes/aidiag-001/metrics.mjs';
import {
  PROVIDER_CLASS,
  SKELETON_CAPS,
  providerClassOf,
  skeletonCapsFor,
} from '../../../src/main/ai/diagramSkeletonCaps.js';
import { PROVIDER_IDS } from '../../../src/main/ai/providers/provider.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const modules = [
  { path: 'api/server', loc: 900, fileCount: 30 },
  { path: 'api/models', loc: 400, fileCount: 12 },
  { path: 'client/src', loc: 2000, fileCount: 80 },
  { path: 'packages/data-provider', loc: 300, fileCount: 9 },
];
const edges = [
  { from: 'api/server', to: 'api/models', importCount: 14 },
  { from: 'client/src', to: 'packages/data-provider', importCount: 40 },
  { from: 'api/server', to: 'packages/data-provider', importCount: 3 },
];
const infra = [
  { id: 'infra:docker-compose.yml#0', label: 'api', kind: 'service', image: 'librechat' },
  { id: 'infra:docker-compose.yml#1', label: 'mongodb', kind: 'service', image: 'mongo' },
];
const packages = [
  { name: 'mongoose', ecosystem: 'npm' },
  { name: 'stripe', ecosystem: 'npm' },
  { name: 'left-pad', ecosystem: 'npm' },
];

describe('skeleton builders (AC1)', () => {
  it('builds a domain-map skeleton from the module graph with short stable ids', () => {
    const s = buildDomainSkeleton({ modules, edges });
    expect(s.kind).toBe('domain');
    expect(s.elements.map((e) => e.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    // Ordered by path, each tied back to the module.
    expect(s.elements[0]).toMatchObject({ id: 'm1', kind: 'module', label: 'api/models', ref: 'module:api/models' });
    expect(s.edges).toContainEqual({ from: 'm2', to: 'm1', weight: 14 });
    expect(s.edges).toHaveLength(3);
  });

  it('builds a C4 skeleton of modules, infra nodes and known external systems; unknown packages stay out', () => {
    const s = buildC4Skeleton({ modules, edges, infra, packages, knownExternals: SPIKE_KNOWN_EXTERNALS });
    expect(s.kind).toBe('c4');
    const byKind = (k) => s.elements.filter((e) => e.kind === k);
    expect(byKind('module')).toHaveLength(4);
    expect(byKind('infra').map((e) => e.id)).toEqual(['i1', 'i2']);
    expect(byKind('external').map((e) => e.label).sort()).toEqual(['MongoDB', 'Stripe']);
    expect(byKind('external').every((e) => /^x\d+$/.test(e.id))).toBe(true);
    expect(s.counts.unknownPackages).toBe(1);
  });

  it('caps a skeleton by element class, keeping the largest modules and only edges between kept elements', () => {
    const s = buildC4Skeleton({ modules, edges, infra, packages, knownExternals: SPIKE_KNOWN_EXTERNALS });
    const capped = capSkeleton(s, { maxModules: 2, maxInfraNodes: 1, maxExternals: 1, maxEdges: 10 });
    const kept = capped.elements.filter((e) => e.kind === 'module').map((e) => e.label);
    expect(kept.sort()).toEqual(['api/server', 'client/src']);
    expect(capped.elements.filter((e) => e.kind === 'infra')).toHaveLength(1);
    expect(capped.elements.filter((e) => e.kind === 'external')).toHaveLength(1);
    const ids = new Set(capped.elements.map((e) => e.id));
    expect(capped.edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true);
    expect(capped.dropped).toMatchObject({ modules: 2, infra: 1, externals: 1 });
  });

  it('serialises a skeleton deterministically, one element or edge per line', () => {
    const s = buildDomainSkeleton({ modules, edges });
    const text = serialiseSkeleton(s);
    expect(serialiseSkeleton(s)).toBe(text);
    expect(text).toMatch(/^m1 module api\/models/m);
    expect(text).toMatch(/^m2 -> m1 \(14\)$/m);
  });
});

describe('prompt and output schema (AC1)', () => {
  it('builds system + user messages that carry the serialised skeleton and the allowed ids', () => {
    const s = buildDomainSkeleton({ modules, edges });
    const msgs = buildDiagramMessages(s);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user']);
    expect(msgs[1].content).toContain(serialiseSkeleton(s));
    expect(msgs[0].content).toMatch(/JSON/);
  });

  it('puts a nonce first in the system message so a repeat run cannot reuse the cached prompt prefix', () => {
    const s = buildDomainSkeleton({ modules, edges });
    expect(buildDiagramMessages(s, { nonce: 3 })[0].content).toMatch(/^Run 3\. /);
  });

  it('has a JSON schema per type: domains for the domain map, containers for C4', () => {
    expect(outputSchemaFor('domain').properties).toHaveProperty('domains');
    expect(outputSchemaFor('c4').properties).toHaveProperty('containers');
    expect(() => outputSchemaFor('nope')).toThrow();
  });

  it('builds the schema per skeleton: assign has exactly one key per module (and infra node for C4)', () => {
    const d = outputSchemaFor(buildDomainSkeleton({ modules, edges }));
    expect(Object.keys(d.properties.assign.properties)).toEqual(['m1', 'm2', 'm3', 'm4']);
    const c4 = outputSchemaFor(buildC4Skeleton({ modules, edges, infra, packages, knownExternals: SPIKE_KNOWN_EXTERNALS }));
    expect(Object.keys(c4.properties.assign.properties)).toEqual(['m1', 'm2', 'm3', 'm4', 'i1', 'i2']);
    // "uses" may only name the external systems the skeleton found.
    expect(c4.properties.containers.items.properties.uses.items.enum).toEqual(['x1', 'x2']);
  });
});

describe('JSON parse check (AC2)', () => {
  const s = buildDomainSkeleton({ modules, edges });

  it('accepts valid output and reports module coverage and unknown ids', () => {
    const text = JSON.stringify({
      domains: [
        { name: 'Backend', description: 'API', members: ['m1', 'm2', 'm9'] },
        { name: 'Frontend', description: 'UI', members: ['m3'] },
      ],
    });
    const r = parseDiagramOutput(text, s);
    expect(r.parsed).toBe(true);
    expect(r.unknownIds).toBe(1);
    expect(r.coverage).toBeCloseTo(3 / 4, 5);
  });

  it('accepts the assign shape and counts unknown ids and groups that were never listed', () => {
    const text = JSON.stringify({
      domains: [{ name: 'Backend', description: 'API' }],
      assign: { m1: 'Backend', m2: 'Backend', m3: 'Frontend', m99: 'Backend' },
    });
    const r = parseDiagramOutput(text, s);
    expect(r.parsed).toBe(true);
    expect(r.unknownIds).toBe(1);
    expect(r.unlistedGroups).toBe(1);
    expect(r.coverage).toBeCloseTo(3 / 4, 5);
  });

  it('flags text that is not JSON, or JSON of the wrong shape, as not parsed', () => {
    expect(parseDiagramOutput('{"domains": [', s).parsed).toBe(false);
    expect(parseDiagramOutput('{"foo": 1}', s).parsed).toBe(false);
  });

  it('strips a markdown code fence before parsing', () => {
    const r = parseDiagramOutput('```json\n{"domains":[{"name":"A","description":"","members":["m1"]}]}\n```', s);
    expect(r.parsed).toBe(true);
  });
});

describe('timing summary and cap projection (AC2, AC3)', () => {
  it('summarises per-step wall-clock over runs and counts first-time parses', () => {
    const runs = [
      { steps: { skeletonMs: 10, promptMs: 1, generationMs: 30000, parseMs: 1 }, promptTokens: 1000, parsedFirstTime: true },
      { steps: { skeletonMs: 12, promptMs: 1, generationMs: 50000, parseMs: 1 }, promptTokens: 1000, parsedFirstTime: false },
      { steps: { skeletonMs: 11, promptMs: 2, generationMs: 40000, parseMs: 2 }, promptTokens: 1000, parsedFirstTime: true },
    ];
    const s = summariseRuns(runs);
    expect(s.runs).toBe(3);
    expect(s.steps.generationMs).toEqual({ min: 30000, median: 40000, max: 50000 });
    expect(s.totalMs.median).toBe(40015);
    expect(s.parsedFirstTime).toBe(2);
  });

  it('projects the largest element count that fits a time target from measured rates', () => {
    // 50 prompt tokens and 20 output tokens per element; 100 prompt tok/s, 10 gen tok/s; 200 fixed tokens.
    const n = maxElementsWithin({
      targetMs: 60000,
      fixedPromptTokens: 200,
      promptTokensPerElement: 50,
      outputTokensPerElement: 20,
      fixedOutputTokens: 0,
      promptTokensPerSec: 100,
      genTokensPerSec: 10,
    });
    // 2 + 0.5n + 2n <= 60  →  n <= 23.2
    expect(n).toBe(23);
  });
});

describe('skeleton caps module (AC3)', () => {
  it('has one cap set per provider class: embedded local, Ollama and remote/CLI', () => {
    expect(Object.values(PROVIDER_CLASS).sort()).toEqual(['embedded', 'ollama', 'remote']);
    for (const cls of Object.values(PROVIDER_CLASS)) {
      const caps = SKELETON_CAPS[cls];
      for (const key of ['maxModules', 'maxInfraNodes', 'maxExternals', 'maxEdges', 'maxPromptTokens']) {
        expect(Number.isInteger(caps[key]) && caps[key] > 0, `${cls}.${key}`).toBe(true);
      }
    }
    expect(Object.isFrozen(SKELETON_CAPS)).toBe(true);
  });

  it('is smallest for embedded local models and largest for remote/CLI providers', () => {
    const { embedded, ollama, remote } = SKELETON_CAPS;
    for (const key of Object.keys(embedded)) {
      expect(embedded[key]).toBeLessThanOrEqual(ollama[key]);
      expect(ollama[key]).toBeLessThanOrEqual(remote[key]);
    }
    expect(embedded.maxModules).toBeLessThan(remote.maxModules);
  });

  it('maps every provider id to a class', () => {
    expect(providerClassOf(PROVIDER_IDS.EMBEDDED)).toBe('embedded');
    expect(providerClassOf(PROVIDER_IDS.OLLAMA)).toBe('ollama');
    for (const id of [PROVIDER_IDS.ANTHROPIC, PROVIDER_IDS.OPENAI, PROVIDER_IDS.OPENROUTER, PROVIDER_IDS.CLI_CLAUDE, PROVIDER_IDS.CLI_CODEX, PROVIDER_IDS.CLI_GEMINI]) {
      expect(providerClassOf(id)).toBe('remote');
    }
    expect(skeletonCapsFor(PROVIDER_IDS.EMBEDDED)).toBe(SKELETON_CAPS.embedded);
  });

  it('records the measurements that justify the caps next to them', () => {
    const src = fs.readFileSync(path.join(root, 'src/main/ai/diagramSkeletonCaps.js'), 'utf8');
    expect(src).toMatch(/AIDIAG-001/);
    expect(src).toMatch(/tok\/s/);
  });
});

describe('findings (AC4, AC5)', () => {
  it('writes the findings to docs/ScratchPad with a larger-model recommendation and a module count', () => {
    const file = path.join(root, 'docs/ScratchPad/aidiag-001-findings.md');
    expect(fs.existsSync(file)).toBe(true);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toMatch(/NFR-035/);
    expect(text).toMatch(/## Recommendation: larger local model/);
    expect(text).toMatch(/\b\d+ modules\b/);
  });

  it('the bench results hold at least 3 runs per diagram type', () => {
    const results = JSON.parse(fs.readFileSync(path.join(root, 'scripts/spikes/aidiag-001/results.json'), 'utf8'));
    for (const kind of ['domain', 'c4']) {
      const full = results.series.find((s) => s.kind === kind && s.label === 'full');
      expect(full, `${kind} full series`).toBeTruthy();
      expect(full.runs.length).toBeGreaterThanOrEqual(3);
      expect(full.cpuOnly).toBe(true);
      for (const r of full.runs) {
        expect(r.steps).toHaveProperty('skeletonMs');
        expect(r.steps).toHaveProperty('promptMs');
        expect(r.steps).toHaveProperty('generationMs');
        expect(r.steps).toHaveProperty('parseMs');
        expect(Number.isInteger(r.promptTokens)).toBe(true);
        expect(typeof r.parsedFirstTime).toBe('boolean');
      }
    }
  });
});
