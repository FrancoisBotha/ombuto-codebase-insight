// @vitest-environment happy-dom
// Duplication minimum-similarity filter in Code Quality (AD_HOC-001): the
// view-model labels (floored, never rounded up past the threshold), the
// matching / total counts and filter explanation, the explicit reference,
// and the Quality view's visible threshold control (90% by default, lowered
// on demand, every change re-queried over the full result set in main).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { nextTick } from 'vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import {
  similarityLabel,
  duplicationRows,
  duplicationFilterSummary,
  comparisonView,
} from '../../../src/renderer/lib/duplicationReview.js';
import { DUPLICATION_DEFINITIONS, DEFAULT_MIN_SIMILARITY, MIN_MATCHED_TOKENS } from '../../../src/shared/duplication/contract.js';

const SHA = 'e'.repeat(40);
const sim = (identical, compared) => ({ status: 'available', identical, compared, percent: (identical * 100) / compared, changed: { identifier: compared - identical, literal: 0 } });
const REF = { status: 'reference', identical: 60, compared: 60, percent: 100 };

const GROUP = {
  clusterId: 3, rank: 1, kind: 'structural', verifiedMatchKind: 'structural', evidenceStatus: 'available', missingSourceCount: 0,
  sharedTokens: 60, tokenCount: 60, duplicatedTokens: 60, lineCount: 20, instanceCount: 2, excludedInstanceCount: 1,
  minReferenceSimilarity: 90, reference: { path: 'src/ref.js', startLine: 1, endLine: 20 },
  instances: [
    { path: 'src/ref.js', role: 'anchor', evidenceId: null, matchKind: null, startLine: 1, endLine: 20, source: 'available', referenceSimilarity: REF },
    { path: 'src/copy.js', role: 'member', evidenceId: 2, matchKind: 'structural', startLine: 5, endLine: 30, source: 'available', referenceSimilarity: sim(54, 60) },
  ],
};

const filter = (over = {}) => ({
  minSimilarity: 90, active: true, minMatchedTokens: MIN_MATCHED_TOKENS, matchingGroups: 1, totalGroups: 7,
  excluded: { belowThreshold: 5, unavailable: 1, belowMinTokens: 0 }, ...over,
});

function dupDto(over = {}) {
  return {
    commitSha: SHA, available: true, algorithmVersion: 'duplication-v1', status: 'complete', incomplete: false, reason: null,
    candidates: 14, verified: 11, skipped: 0, total: 1, returned: 1, capped: false, limit: 500, maxLimit: 5000,
    definitions: DUPLICATION_DEFINITIONS, clusters: [GROUP], filter: filter(), ...over,
  };
}

describe('similarity labels and rows (AD_HOC-001)', () => {
  it('floors to one decimal so a score below the threshold never reads as the threshold', () => {
    expect(similarityLabel(89.95)).toBe('89.9%');
    expect(similarityLabel(90)).toBe('90%');
    expect(similarityLabel((56 / 60) * 100)).toBe('93.3%');
    expect(similarityLabel(99.99)).toBe('99.9%');
    expect(similarityLabel(100)).toBe('100%');
    expect(similarityLabel(null)).toBe('Unavailable');
    expect(similarityLabel(undefined)).toBe('Unavailable');
  });

  it('labels the reference explicitly and shows each instance similarity to it apart from its line span', () => {
    const [row] = duplicationRows(dupDto());
    expect(row.similarity).toBe('90%');
    expect(row.referenceName).toBe('ref.js:1–20');
    expect(row.instances.map((i) => i.isReference)).toEqual([true, false]);
    expect(row.instances.map((i) => i.similarity)).toEqual(['Reference', '90%']);
    expect(row.instances.map((i) => i.span)).toEqual(['20 lines', '26 lines']);
    expect(row.sharedTokens).toBe('60');
    expect(row.excluded).toMatch(/1 location below the threshold or without evidence is hidden/);
  });

  it('labels missing similarity evidence Unavailable, never 100%', () => {
    const [row] = duplicationRows(dupDto({ clusters: [{ ...GROUP, kind: 'unavailable', minReferenceSimilarity: null, instances: [
      GROUP.instances[0], { ...GROUP.instances[1], referenceSimilarity: { status: 'unavailable', reason: 'missing_source', percent: null } },
    ] }] }));
    expect(row.similarity).toBe('Unavailable');
    expect(row.instances[1].similarity).toBe('Unavailable');
    expect(JSON.stringify(row)).not.toMatch(/100%/);
  });
});

describe('duplicationFilterSummary (AD_HOC-001)', () => {
  it('shows matching and total group counts and what the filter hid', () => {
    const s = duplicationFilterSummary(dupDto());
    expect(s.active).toBe(true);
    expect(s.counts).toBe('1 matching of 7 groups at ≥ 90% similarity');
    expect(s.hidden).toBe('Hidden: 5 below 90% · 1 with unavailable evidence');
    expect(s.metricsNote).toMatch(/stat strip.*unfiltered/i);
    expect(s.empty).toBeNull();
  });

  it('explains the active filter in the empty state', () => {
    const s = duplicationFilterSummary(dupDto({ clusters: [], total: 0, returned: 0, filter: filter({ matchingGroups: 0 }) }));
    expect(s.empty).toMatch(/No group has every shown copy at least 90% similar to its reference/);
    expect(s.empty).toMatch(/7 verified groups/);
    expect(s.empty).toMatch(/Lower the minimum similarity/);
    expect(s.empty).toContain(`${MIN_MATCHED_TOKENS} matched tokens`);
  });

  it('describes an inactive filter (0%) as showing every stored group', () => {
    const s = duplicationFilterSummary(dupDto({ filter: filter({ minSimilarity: null, active: false, matchingGroups: 7, excluded: { belowThreshold: 0, unavailable: 0, belowMinTokens: 0 } }) }));
    expect(s.active).toBe(false);
    expect(s.counts).toBe('7 groups · no similarity filter');
    expect(s.hidden).toBeNull();
  });
});

describe('comparison similarity (AD_HOC-001)', () => {
  it('explains the pair similarity and labels the sides reference and instance', () => {
    const v = comparisonView({
      commitSha: SHA, clusterId: 3, evidenceId: 2, available: true, found: true, caps: { maxChars: 20000 },
      matchKind: 'structural', kind: 'structural', definition: DUPLICATION_DEFINITIONS.matchKinds.structural, sharedTokens: 60,
      anchor: { path: 'src/ref.js', source: 'unavailable' }, member: { path: 'src/copy.js', source: 'unavailable' },
      identifierChanges: { items: [] }, literalChanges: { items: [] }, tokens: { status: 'available', pairs: [] },
      referenceSimilarity: { status: 'available', identical: 54, compared: 60, percent: 90, changed: { identifier: 6, literal: 0 } },
    });
    expect(v.sides.map((s) => s.label)).toEqual(['Reference', 'Instance']);
    expect(v.similarity.label).toBe('90% similar');
    expect(v.similarity.text).toBe('54 of 60 aligned tokens are identical; 6 differ (6 identifiers, 0 literals).');
  });

  it('says why the similarity is unavailable', () => {
    const v = comparisonView({
      commitSha: SHA, clusterId: 3, evidenceId: 2, available: true, found: true, kind: 'unavailable', sharedTokens: 60,
      anchor: { source: 'unavailable' }, member: { source: 'unavailable' }, tokens: { status: 'unavailable' },
      referenceSimilarity: { status: 'unavailable', reason: 'incompatible_evidence', percent: null },
    });
    expect(v.similarity.label).toBe('Similarity unavailable');
    expect(v.similarity.text).toMatch(/do not agree with the stored match type/);
  });
});

// --- the view ------------------------------------------------------------------------

const STATS = {
  commitSha: SHA, available: true,
  duplication: { available: true, incomplete: false, clusters: 7, instances: 14, duplicatedLines: 40, totalLines: 1000, share: 0.04, includesTests: true },
  deadCode: { count: 0, unreferencedExports: 0, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0 },
  smells: { count: 0, bySeverity: { info: 0, warning: 0, error: 0 } },
  docsTodos: { count: 0, todos: 0 },
  tests: { count: 0, untestedFiles: 0, testedFiles: 0, sourceFiles: 0, testFiles: 0, testToSourceRatio: null },
  counts: { duplication: 7, deadCode: 0, smells: 0, docsTodos: 0, tests: 0 },
};

function bridge(dupFor) {
  const e = { commitSha: SHA, available: true };
  window.insight = {
    quality: {
      stats: vi.fn(async () => STATS),
      duplication: vi.fn(async (o) => dupFor(o)),
      duplicationEvidence: vi.fn(async () => null),
      deadCode: vi.fn(async () => ({ ...e, total: 0, findings: [] })),
      smells: vi.fn(async () => ({ ...e, total: 0, findings: [], rules: [], languages: [] })),
      docsTodos: vi.fn(async () => ({ ...e, todos: [], tags: [] })),
      untested: vi.fn(async () => ({ ...e, untestedFiles: 0, sourceFiles: 0, testFiles: 0, files: [] })),
    },
  };
  return window.insight.quality;
}

const mountView = () => {
  const pinia = createPinia();
  return mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
};

describe('QualityView minimum-similarity control (AD_HOC-001)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('starts at 90%, queries with it and shows matching / total counts and the unfiltered-metrics note', async () => {
    const q = bridge(() => dupDto());
    const w = mountView();
    await flushPromises();
    expect(DEFAULT_MIN_SIMILARITY).toBe(90);
    const input = w.find('[data-test="q-dup-min"]');
    expect(input.exists()).toBe(true);
    expect(input.element.value).toBe('90');
    expect(q.duplication).toHaveBeenCalledWith(expect.objectContaining({ minSimilarity: 90 }));
    expect(w.find('[data-test="q-dup-filter"]').text()).toContain('1 matching of 7 groups at ≥ 90% similarity');
    expect(w.find('[data-test="q-dup-filter"]').text()).toMatch(/unfiltered/i);
    expect(w.find('[data-test="q-clone-sim"]').text()).toBe('90%');
    expect(w.findAll('[data-test="q-clone-loc"]')[0].text()).toContain('Reference');
    w.unmount();
  });

  it('lowers the threshold on demand and re-queries main with the new value', async () => {
    const q = bridge((o) => (o?.minSimilarity === 70
      ? dupDto({ total: 4, returned: 4, clusters: [GROUP, { ...GROUP, clusterId: 4 }, { ...GROUP, clusterId: 5 }, { ...GROUP, clusterId: 6 }], filter: filter({ minSimilarity: 70, matchingGroups: 4 }) })
      : dupDto()));
    const w = mountView();
    await flushPromises();
    expect(w.findAll('[data-test="q-clone"]')).toHaveLength(1);
    const input = w.find('[data-test="q-dup-min"]');
    input.element.value = '70';
    await input.trigger('change');
    await flushPromises();
    await nextTick();
    expect(q.duplication).toHaveBeenLastCalledWith(expect.objectContaining({ minSimilarity: 70 }));
    expect(w.findAll('[data-test="q-clone"]')).toHaveLength(4);
    expect(w.find('[data-test="q-dup-filter"]').text()).toContain('4 matching of 7 groups at ≥ 70% similarity');
    // Reset brings the default back.
    await w.find('[data-test="q-dup-min-reset"]').trigger('click');
    await flushPromises();
    expect(q.duplication).toHaveBeenLastCalledWith(expect.objectContaining({ minSimilarity: 90 }));
    expect(w.findAll('[data-test="q-clone"]')).toHaveLength(1);
    w.unmount();
  });

  it('explains the active filter when nothing matches', async () => {
    bridge(() => dupDto({ clusters: [], total: 0, returned: 0, filter: filter({ matchingGroups: 0 }) }));
    const w = mountView();
    await flushPromises();
    const empty = w.find('[data-test="q-empty"]');
    expect(empty.text()).toMatch(/at least 90% similar/);
    expect(empty.text()).toMatch(/Lower the minimum similarity/);
    w.unmount();
  });
});
