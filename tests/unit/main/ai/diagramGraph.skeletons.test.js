// AIDIAG-003 (FR-123, FR-124, FR-125): an end-to-end diagram graph run per
// kind (c4, domain, annotation) with the registered skeleton builders, the
// kind's prompt and output schema, and a stubbed provider.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runDiagram, DIAGRAM_KIND_SPECS, skeletonSha256 } from '../../../../src/main/ai/diagramGraph.js';
import { getDiagram as getStoredDiagram } from '../../../../src/main/ai/diagramStore.js';
import { buildSystemMessage, buildUserMessage } from '../../../../src/main/ai/diagramNodes/prompt.js';
import { OUTPUT_SCHEMAS, MAX_ANNOTATION_NOTES, UNASSIGNED_DOMAIN_ID } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { SKELETON_BUILDERS } from '../../../../src/main/ai/diagramSkeletons/index.js';
import { buildDomainSkeleton } from '../../../../src/main/ai/diagramSkeletons/domainSkeleton.js';
import { annotationScopeRef } from '../../../../src/main/ai/diagramSkeletons/annotationSkeleton.js';
import { getDiagram as getComputedDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { makeTempDb } from '../queries/seedInsightDb.js';
import { seedSkeletonRepo, stubProvider, MODULE_IDS, COMMIT_A } from './skeletonFixture.js';

const NOW = () => 1_800_000_000;
const promptOf = (provider) => provider.calls[0].messages.map((m) => m.content).join('\n');

describe('diagram graph with the C4, domain and annotation skeletons', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedSkeletonRepo(db);
  });
  afterEach(() => t.cleanup());

  it('registers a prompt, an output schema and a skeleton builder for c4, domain and annotation', () => {
    for (const kind of ['c4', 'domain', 'annotation']) {
      const spec = DIAGRAM_KIND_SPECS[kind];
      expect(spec, kind).toBeDefined();
      expect(typeof spec.task).toBe('string');
      expect(spec.task.length).toBeGreaterThan(40);
      expect(spec.outputSchema).toBe(OUTPUT_SCHEMAS[kind]);
      expect(spec.buildSkeleton).toBe(SKELETON_BUILDERS[kind]);
      expect(buildSystemMessage(kind)).toContain(JSON.stringify(OUTPUT_SCHEMAS[kind]));
    }
    expect(DIAGRAM_KIND_SPECS.annotation.task).toContain(String(MAX_ANNOTATION_NOTES));
  });

  it('tells the model when the skeleton was truncated, with shown and total counts', () => {
    const skeleton = buildDomainSkeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 2 });
    const text = buildUserMessage({ kind: 'domain', skeleton, snippets: [] });
    expect(text).toMatch(/showing 2 of 4 modules/i);
  });

  it('runs a C4 diagram end to end and keeps only skeleton IDs', async () => {
    const reply = JSON.stringify({
      title: 'Shop',
      containers: [
        { id: 'web-api', name: 'Web API', description: 'HTTP API', technology: 'Express', members: ['module:src/api', 'module:src/billing', 'infra:docker-compose.yml#0'] },
        { id: 'core', name: 'Core', members: ['module:src/models', 'module:src/util', 'module:src/ghost'] },
        { id: 'data', name: 'Database', members: ['infra:docker-compose.yml#1', 'infra:docker-compose.yml#2'] },
      ],
      externals: [{ id: 'external:stripe', name: 'Stripe', description: 'Payments' }, { id: 'external:twilio' }],
      relationships: [
        { from: 'web-api', to: 'external:stripe', label: 'charges cards' },
        { from: 'core', to: 'external:sentry', label: 'reports errors' },
        { from: 'web-api', to: 'external:twilio' },
      ],
    });
    const provider = stubProvider([reply]);
    const out = await runDiagram({ db, commitSha: COMMIT_A, kind: 'c4', scopeRef: '', skeletonCap: 100, getProvider: () => provider, now: NOW });
    expect(out.status).toBe('done');
    const prompt = promptOf(provider);
    for (const id of ['module:src/api', 'infra:docker-compose.yml#1', 'external:stripe']) expect(prompt).toContain(id);
    expect(prompt).not.toContain('twilio');
    expect(prompt).toContain("import Stripe from 'stripe';");
    expect(out.skeleton.kind).toBe('c4');
    expect(out.skeletonSha256).toBe(skeletonSha256(out.skeleton));
    expect(out.dropped).toBe(3); // module:src/ghost, external:twilio, the twilio relationship
    expect(out.diagram.containers.map((c) => c.id)).toEqual(['web-api', 'core', 'data']);
    expect(out.diagram.externals.map((x) => x.id)).toEqual(['external:stripe']);
    expect(out.diagram.relationships).toHaveLength(2);
    expect(getStoredDiagram(db, out.id)).toMatchObject({ kind: 'c4', droppedCount: 3 });
  });

  it('runs a domain map end to end: every module ends up in exactly one domain or in Unassigned', async () => {
    const reply = JSON.stringify({
      domains: [
        { id: 'commerce', name: 'Commerce', description: 'Orders and payments', members: ['module:src/billing', 'module:src/models'] },
        { id: 'web', name: 'Web', members: ['module:src/api', 'module:src/models', 'module:legacy'] },
      ],
    });
    const provider = stubProvider([reply]);
    const out = await runDiagram({ db, commitSha: COMMIT_A, kind: 'domain', scopeRef: '', getProvider: () => provider, now: NOW });
    expect(out.status).toBe('done');
    const prompt = promptOf(provider);
    for (const id of MODULE_IDS) expect(prompt).toContain(id);
    expect(prompt).not.toContain('module:legacy');

    const placements = out.diagram.domains.flatMap((d) => d.members);
    expect([...placements].sort()).toEqual(MODULE_IDS);
    expect(new Set(placements).size).toBe(placements.length);
    expect(out.diagram.domains.find((d) => d.id === UNASSIGNED_DOMAIN_ID).members).toEqual(['module:src/util']);
    expect(out.dropped).toBe(2); // the repeated src/models and the excluded legacy module
  });

  it('runs an annotation end to end: a caption plus at most the documented number of notes, model unchanged', async () => {
    const scope = { kind: 'repo', path: null };
    const before = getComputedDiagram(db, COMMIT_A, 'module_graph', scope);
    const targets = [...before.nodes.map((n) => n.id), ...before.edges.map((e) => e.id)].filter((id) => !id.includes('legacy'));
    const notes = Array.from({ length: MAX_ANNOTATION_NOTES + 3 }, (_, i) => ({ target: targets[i % targets.length], note: `note ${i}` }));
    const provider = stubProvider([JSON.stringify({ caption: 'How the shop hangs together', notes: [{ target: 'module:nowhere', note: 'x' }, ...notes] })]);
    const out = await runDiagram({
      db,
      commitSha: COMMIT_A,
      kind: 'annotation',
      scopeRef: annotationScopeRef('module_graph', scope),
      getProvider: () => provider,
      now: NOW,
    });
    expect(out.status).toBe('done');
    expect(promptOf(provider)).toContain('Module graph');
    expect(out.diagram.caption).toBe('How the shop hangs together');
    expect(out.diagram.notes).toHaveLength(MAX_ANNOTATION_NOTES);
    expect(out.dropped).toBe(4); // module:nowhere and three notes past the cap
    expect(Object.keys(out.diagram).sort()).toEqual(['caption', 'notes']);
    expect(getComputedDiagram(db, COMMIT_A, 'module_graph', scope)).toEqual(before);
  });

  it('applies the skeleton cap it is given and reports it in the result', async () => {
    const provider = stubProvider([JSON.stringify({ domains: [] })]);
    const out = await runDiagram({ db, commitSha: COMMIT_A, kind: 'domain', scopeRef: '', skeletonCap: 2, getProvider: () => provider, now: NOW });
    expect(out.status).toBe('done');
    expect(out.skeleton.elements).toHaveLength(2);
    expect(out.skeleton.completeness).toMatchObject({ shown: 2, total: 4, truncated: true });
    expect(out.diagram.domains).toEqual([{ id: UNASSIGNED_DOMAIN_ID, name: 'Unassigned', members: ['module:src/api', 'module:src/models'] }]);
  });
});
