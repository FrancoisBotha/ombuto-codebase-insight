// AIDIAG-003 (FR-123, FR-124, FR-125): the C4, domain-map and annotation
// skeleton builders over a seeded insight.db (tests/unit/main/ai/skeletonFixture.js),
// the per-provider skeleton caps, determinism and the Epic 15 exclusions.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { assertSkeleton, AI_DIAGRAM_KINDS } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { skeletonSha256 } from '../../../../src/main/ai/diagramGraph.js';
import { buildC4Skeleton } from '../../../../src/main/ai/diagramSkeletons/c4Skeleton.js';
import { buildDomainSkeleton } from '../../../../src/main/ai/diagramSkeletons/domainSkeleton.js';
import {
  buildAnnotationSkeleton,
  annotationScopeRef,
  parseAnnotationScopeRef,
} from '../../../../src/main/ai/diagramSkeletons/annotationSkeleton.js';
import { SKELETON_BUILDERS, buildDiagramSkeleton } from '../../../../src/main/ai/diagramSkeletons/index.js';
import { SKELETON_CAPS, DEFAULT_SKELETON_CAP, skeletonCapFor, providerClassOf } from '../../../../src/main/ai/diagramSkeletons/skeletonCaps.js';
import { getDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { makeTempDb } from '../queries/seedInsightDb.js';
import { seedSkeletonRepo, FILES, MODULE_IDS, COMMIT_A } from './skeletonFixture.js';

const ids = (list) => list.map((e) => e.id).sort();

/** Every element and edge points at real lines of an included file. */
function expectLocated(skeleton) {
  for (const item of [...skeleton.elements, ...skeleton.edges]) {
    expect(FILES[item.path], `${item.id} path ${item.path}`).toBeDefined();
    expect(item.path.startsWith('legacy/')).toBe(false);
    expect(item.startLine).toBeGreaterThanOrEqual(1);
    expect(item.endLine).toBeGreaterThanOrEqual(item.startLine);
    expect(item.endLine).toBeLessThanOrEqual(FILES[item.path].length);
  }
}

describe('diagram skeleton builders', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedSkeletonRepo(db);
  });
  afterEach(() => t.cleanup());

  describe('C4', () => {
    it('holds the modules, the Epic 17 infrastructure nodes and the external systems of direct packages', () => {
      const s = buildC4Skeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 100 });
      assertSkeleton(s);
      expect(s.kind).toBe('c4');
      const byKind = (k) => ids(s.elements.filter((e) => e.kind === k));
      expect(byKind('module')).toEqual(MODULE_IDS);
      expect(byKind('infra')).toEqual(['infra:docker-compose.yml#0', 'infra:docker-compose.yml#1', 'infra:docker-compose.yml#2']);
      expect(byKind('external')).toEqual(['external:aws', 'external:sentry', 'external:stripe']);
      const stripe = s.elements.find((e) => e.id === 'external:stripe');
      expect(stripe.label).toBe('Stripe');
      // The external sits on the manifest line that declares the package.
      expect(stripe).toMatchObject({ path: 'package.json', startLine: 8, endLine: 8 });
      expect(s.elements.find((e) => e.id === 'infra:docker-compose.yml#1')).toMatchObject({ label: 'db', path: 'docker-compose.yml', startLine: 6 });
    });

    it('leaves unknown, dev, transitive and excluded packages out', () => {
      const s = buildC4Skeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 100 });
      const text = JSON.stringify(s);
      for (const name of ['express', 'left-pad', 'vitest', 'loose-envify', 'twilio', 'Twilio']) expect(text).not.toContain(name);
    });

    it('links modules to the externals they import and keeps module and infra edges, all with source lines', () => {
      const s = buildC4Skeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 100 });
      expectLocated(s);
      const uses = s.edges.filter((e) => e.kind === 'uses');
      expect(uses.map((e) => `${e.from}->${e.to}`).sort()).toEqual([
        'module:src/api->external:stripe',
        'module:src/billing->external:aws',
        'module:src/billing->external:stripe',
        'module:src/util->external:sentry',
      ]);
      expect(uses.find((e) => e.from === 'module:src/billing' && e.to === 'external:aws')).toMatchObject({ path: 'src/billing/pay.ts', startLine: 2, endLine: 2 });
      const imports = s.edges.filter((e) => e.kind === 'import');
      expect(imports.map((e) => `${e.from}->${e.to}`).sort()).toEqual([
        'module:src/api->module:src/models',
        'module:src/billing->module:src/models',
        'module:src/models->module:src/util',
      ]);
      // The import line that creates the module edge.
      expect(imports.find((e) => e.from === 'module:src/billing')).toMatchObject({ path: 'src/billing/pay.ts', startLine: 3, endLine: 3 });
      const infra = s.edges.filter((e) => e.from.startsWith('infra:'));
      expect(infra).toHaveLength(2);
      expect(infra.find((e) => e.kind === 'depends_on')).toMatchObject({ from: 'infra:docker-compose.yml#0', to: 'infra:docker-compose.yml#1', path: 'docker-compose.yml', startLine: 5 });
    });

    it('scopes to a folder', () => {
      const s = buildC4Skeleton({ db, commitSha: COMMIT_A, scopeRef: 'src/billing', cap: 100 });
      expect(ids(s.elements.filter((e) => e.kind === 'module'))).toEqual(['module:src/billing']);
      expect(ids(s.elements.filter((e) => e.kind === 'external'))).toEqual(['external:aws', 'external:stripe']);
    });
  });

  describe('domain map', () => {
    it('is the module graph: one element per included module and the module import edges', () => {
      const s = buildDomainSkeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 100 });
      assertSkeleton(s);
      expect(s.kind).toBe('domain');
      expect(ids(s.elements)).toEqual(MODULE_IDS);
      expect(s.elements.every((e) => e.kind === 'module')).toBe(true);
      expect(s.edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual([
        'module:src/api->module:src/models',
        'module:src/billing->module:src/models',
        'module:src/models->module:src/util',
      ]);
      expectLocated(s);
      // A module's lines are its entry file when it has one (index.ts), else its largest file.
      expect(s.elements.find((e) => e.id === 'module:src/api')).toMatchObject({ path: 'src/api/index.ts', startLine: 1 });
      expect(s.elements.find((e) => e.id === 'module:src/models')).toMatchObject({ path: 'src/models/user.ts', startLine: 1 });
    });
  });

  describe('annotation', () => {
    it('round-trips its scope reference', () => {
      expect(parseAnnotationScopeRef(annotationScopeRef('module_graph', { kind: 'repo', path: null }))).toEqual({ type: 'module_graph', scope: { kind: 'repo', path: null } });
      expect(parseAnnotationScopeRef(annotationScopeRef('class', { kind: 'module', path: 'src/a|b' }))).toEqual({ type: 'class', scope: { kind: 'module', path: 'src/a|b' } });
      expect(() => parseAnnotationScopeRef('nope')).toThrow();
    });

    it('is the computed Epic 17 diagram model itself, and leaves the model unchanged', () => {
      for (const [type, scope] of [
        ['module_graph', { kind: 'repo', path: null }],
        ['infra', { kind: 'repo', path: null }],
      ]) {
        const before = getDiagram(db, COMMIT_A, type, scope);
        const s = buildAnnotationSkeleton({ db, commitSha: COMMIT_A, scopeRef: annotationScopeRef(type, scope), cap: 100 });
        assertSkeleton(s);
        expect(s.kind).toBe('annotation');
        // Every model element and edge, under the model's own IDs; only what sits in an
        // excluded file (the legacy module) is left out (Epic 15).
        const kept = (id) => !id.includes('legacy');
        const modelIds = [...before.boxes, ...before.nodes].map((e) => e.id).filter(kept).sort();
        expect(modelIds.length).toBeGreaterThan(2);
        expect(ids(s.elements)).toEqual(modelIds);
        expect(ids(s.edges)).toEqual(before.edges.map((e) => e.id).filter(kept).sort());
        expect(s.title).toBe(before.title);
        expectLocated(s);
        expect(getDiagram(db, COMMIT_A, type, scope)).toEqual(before);
      }
    });

    it('refuses a diagram without source lines (the git graph)', () => {
      expect(() => buildAnnotationSkeleton({ db, commitSha: COMMIT_A, scopeRef: annotationScopeRef('git_graph', { kind: 'range', path: null }), cap: 100 })).toThrow(/git graph/i);
    });
  });

  describe('caps, determinism and registration', () => {
    it('sets a cap per provider class, smallest for the embedded model', () => {
      expect(SKELETON_CAPS.embedded).toBeLessThan(SKELETON_CAPS.ollama);
      expect(SKELETON_CAPS.ollama).toBeLessThanOrEqual(SKELETON_CAPS.remote);
      expect(DEFAULT_SKELETON_CAP).toBe(SKELETON_CAPS.embedded);
      const p = (provider, remote = false) => ({ describe: () => ({ provider, model: 'm', ...(remote ? { remote } : {}) }) });
      expect(providerClassOf(p('embedded'))).toBe('embedded');
      expect(providerClassOf(p('ollama'))).toBe('ollama');
      expect(providerClassOf(p('anthropic', true))).toBe('remote');
      expect(providerClassOf(p('cli:claude'))).toBe('remote');
      expect(skeletonCapFor(p('embedded'))).toBe(SKELETON_CAPS.embedded);
      expect(skeletonCapFor(p('openrouter', true))).toBe(SKELETON_CAPS.remote);
      expect(skeletonCapFor(null)).toBe(DEFAULT_SKELETON_CAP);
    });

    it('truncates each skeleton to the cap and reports shown / total', () => {
      const domain = buildDomainSkeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 2 });
      expect(domain.elements).toHaveLength(2);
      // The largest modules (by LOC) are kept.
      expect(ids(domain.elements)).toEqual(['module:src/api', 'module:src/models']);
      expect(domain.completeness).toMatchObject({ shown: 2, total: 4, cap: 2, truncated: true });
      expect(domain.edges.every((e) => ids(domain.elements).includes(e.from) && ids(domain.elements).includes(e.to))).toBe(true);
      assertSkeleton(domain);

      const c4 = buildC4Skeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 4 });
      expect(c4.elements).toHaveLength(4);
      expect(c4.completeness).toMatchObject({ shown: 4, total: 10, cap: 4, truncated: true });
      expect(c4.elements.some((e) => e.kind === 'module')).toBe(true);
      assertSkeleton(c4);

      const ann = buildAnnotationSkeleton({ db, commitSha: COMMIT_A, scopeRef: annotationScopeRef('module_graph', { kind: 'repo', path: null }), cap: 3 });
      expect(ann.completeness).toMatchObject({ shown: 3, total: 4, truncated: true });
      assertSkeleton(ann);

      const whole = buildDomainSkeleton({ db, commitSha: COMMIT_A, scopeRef: '', cap: 100 });
      expect(whole.completeness).toMatchObject({ shown: 4, total: 4, cap: 100, truncated: false });
    });

    it('is deterministic: the same commit gives the same skeleton hash, whatever the row order', () => {
      const other = makeTempDb();
      try {
        seedSkeletonRepo(other.db, { reverse: true });
        const ref = annotationScopeRef('infra', { kind: 'repo', path: null });
        for (const [kind, build, scopeRef] of [
          ['c4', buildC4Skeleton, ''],
          ['domain', buildDomainSkeleton, ''],
          ['annotation', buildAnnotationSkeleton, ref],
        ]) {
          const a = build({ db, commitSha: COMMIT_A, scopeRef, cap: 100 });
          const again = build({ db, commitSha: COMMIT_A, scopeRef, cap: 100 });
          const b = build({ db: other.db, commitSha: COMMIT_A, scopeRef, cap: 100 });
          expect(skeletonSha256(again), kind).toBe(skeletonSha256(a));
          expect(skeletonSha256(b), kind).toBe(skeletonSha256(a));
          expect(JSON.stringify(b.elements)).toBe(JSON.stringify(a.elements));
        }
      } finally {
        other.cleanup();
      }
    });

    it('registers a builder for c4, domain and annotation and dispatches on kind', async () => {
      expect(Object.keys(SKELETON_BUILDERS).sort()).toEqual(['annotation', 'c4', 'domain']);
      for (const k of Object.keys(SKELETON_BUILDERS)) expect(AI_DIAGRAM_KINDS).toContain(k);
      const s = await buildDiagramSkeleton({ db, commitSha: COMMIT_A, kind: 'domain', scopeRef: '', cap: 100 });
      expect(ids(s.elements)).toEqual(MODULE_IDS);
      // No cap given: the smallest (embedded) cap applies.
      const d = await buildDiagramSkeleton({ db, commitSha: COMMIT_A, kind: 'c4', scopeRef: '' });
      expect(d.completeness.cap).toBe(DEFAULT_SKELETON_CAP);
      await expect(buildDiagramSkeleton({ db, commitSha: COMMIT_A, kind: 'sequence', scopeRef: 'x' })).rejects.toThrow(/sequence/);
    });
  });
});
