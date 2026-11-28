// @vitest-environment happy-dom
// Code Quality duplication review (DUPACC-007): verified match kinds (no
// Near, no Sim), shared tokens apart from each instance's line span, honest
// returned / total, caps and incomplete-analysis counters, the detector
// explanations, and the side-by-side comparison of one stored pair: selected
// with the pair selector, fetched one pair at a time (never the whole group),
// reused when picked again, highlighted from the verified tokens, and still
// able to open Files.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { nextTick } from 'vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { DUPLICATION_DEFINITIONS } from '../../../src/shared/duplication/contract.js';
import { duplicationIncompleteText } from '../../../src/shared/report/duplicationText.js';

const SHA = 'd'.repeat(40);
const STATS = {
  commitSha: SHA, available: true,
  duplication: { available: true, incomplete: false, clusters: 1, instances: 3, duplicatedLines: 40, totalLines: 1000, share: 0.04, includesTests: true },
  deadCode: { count: 0, unreferencedExports: 0, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0 },
  smells: { count: 0, bySeverity: { info: 0, warning: 0, error: 0 } },
  docsTodos: { count: 0, todos: 0 },
  tests: { count: 0, untestedFiles: 0, testedFiles: 0, sourceFiles: 0, testFiles: 0, testToSourceRatio: null },
  counts: { duplication: 1, deadCode: 0, smells: 0, docsTodos: 0, tests: 0 },
};

const GROUP = {
  clusterId: 5, rank: 1, kind: 'changed_literal', verifiedMatchKind: 'changed_literal', evidenceStatus: 'available', missingSourceCount: 0,
  sharedTokens: 120, tokenCount: 120, duplicatedTokens: 240, lineCount: 25, instanceCount: 3,
  instances: [
    { path: 'src/orders/refunds.js', role: 'anchor', evidenceId: null, matchKind: null, blobSha: 'a'.repeat(40), startLine: 44, endLine: 63, lines: 20, source: 'available' },
    { path: 'src/orders/checkout.js', role: 'member', evidenceId: 1, matchKind: 'exact', blobSha: 'b'.repeat(40), startLine: 180, endLine: 204, lines: 25, source: 'available' },
    { path: 'src/billing/invoice.js', role: 'member', evidenceId: 2, matchKind: 'changed_literal', blobSha: 'c'.repeat(40), startLine: 7, endLine: 26, lines: 20, source: 'available' },
  ],
};

function dupDto(over = {}) {
  return {
    commitSha: SHA, available: true, algorithmVersion: 'duplication-v1', status: 'complete', incomplete: false, reason: null,
    candidates: 14, verified: 11, skipped: 0, total: 1, returned: 1, capped: false, limit: 500, maxLimit: 5000,
    definitions: DUPLICATION_DEFINITIONS, clusters: [GROUP], ...over,
  };
}

const A = 'function refund(order) {\n  return order.total * 1;\n}';
const M = 'function invoice(bill) {\n  return bill.total * 2;\n}';
const word = (text, w, from = 0) => { const s = text.indexOf(w, from); return { text: w, startOffset: s, endOffset: s + w.length }; };

function evidenceFor(evidenceId) {
  const member = evidenceId === 1
    ? { path: 'src/orders/checkout.js', blobSha: 'b'.repeat(40), text: A, startLine: 180, endLine: 182 }
    : { path: 'src/billing/invoice.js', blobSha: 'c'.repeat(40), text: M, startLine: 7, endLine: 9 };
  const sideOf = (s) => ({
    path: s.path, blobSha: s.blobSha, startToken: 0, endToken: 120, startOffset: 0, endOffset: s.text.length,
    startLine: s.startLine, endLine: s.endLine, source: 'available', text: s.text, textStartLine: s.startLine,
    textStartOffset: 0, matchStart: 0, matchEnd: s.text.length, textTruncated: false,
  });
  const exact = evidenceId === 1;
  const pairs = exact ? [] : [
    { index: 0, anchor: { ...word(A, 'refund'), kind: 'identifier' }, member: { ...word(M, 'invoice'), kind: 'identifier' }, change: 'identifier' },
    { index: 1, anchor: { ...word(A, '1'), kind: 'literal' }, member: { ...word(M, '2'), kind: 'literal' }, change: 'literal' },
  ];
  return {
    commitSha: SHA, clusterId: 5, evidenceId, caps: { maxTokens: 500, maxChars: 20000 }, available: true,
    algorithmVersion: 'duplication-v1', reason: null, found: true,
    matchKind: exact ? 'exact' : 'changed_literal', kind: exact ? 'exact' : 'changed_literal',
    definition: DUPLICATION_DEFINITIONS.matchKinds[exact ? 'exact' : 'changed_literal'],
    sharedTokens: 120,
    anchor: sideOf({ path: 'src/orders/refunds.js', blobSha: 'a'.repeat(40), text: A, startLine: 44, endLine: 46 }),
    member: sideOf(member),
    identifierChanges: { total: exact ? 0 : 1, returned: exact ? 0 : 1, capped: false, items: exact ? [] : [{ from: 'refund', to: 'invoice' }] },
    literalChanges: { total: exact ? 0 : 1, returned: exact ? 0 : 1, capped: false, items: exact ? [] : [{ before: '1', after: '2' }] },
    tokens: { status: 'available', total: 120, returned: pairs.length || 120, capped: false, pairs },
  };
}

function bridge({ dup = dupDto(), evidence = (req) => evidenceFor(req?.evidenceId ?? 1) } = {}) {
  const e = { commitSha: SHA, available: true };
  window.insight = {
    quality: {
      stats: vi.fn(async () => STATS),
      duplication: vi.fn(async () => dup),
      duplicationEvidence: vi.fn(async (req) => evidence(req)),
      deadCode: vi.fn(async () => ({ ...e, total: 0, findings: [] })),
      smells: vi.fn(async () => ({ ...e, total: 0, findings: [], rules: [], languages: [] })),
      docsTodos: vi.fn(async () => ({ ...e, todos: [], tags: [] })),
      untested: vi.fn(async () => ({ ...e, untestedFiles: 0, sourceFiles: 0, testFiles: 0, files: [] })),
    },
  };
  return window.insight.quality;
}

function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  const wrapper = mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

async function openCompare(wrapper) {
  await wrapper.find('[data-test="q-compare"]').trigger('click');
  await flushPromises();
  await nextTick();
}

describe('QualityView duplication list (DUPACC-007)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows verified match kinds, shared tokens and each instance line span; no Near, no Sim', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const row = wrapper.find('[data-test="q-clone"]');
    expect(row.text()).toContain('Changed literals');
    expect(row.find('[data-test="q-clone-tokens"]').text()).toBe('120');
    expect(wrapper.findAll('[data-test="q-clone-span"]').map((s) => s.text())).toEqual(['20 lines', '25 lines', '20 lines']);
    // Column labels (a column with a metric tip also renders the tip's text after its label).
    const cols = wrapper.findAll('[data-test="q-col"]').map((c) => c.text());
    expect(cols).toHaveLength(5);
    ['Type', 'Locations', 'Shared tokens', 'Copies', 'Review'].forEach((l, i) => expect(cols[i].startsWith(l), l).toBe(true));
    expect(wrapper.text()).not.toMatch(/\bNear\b|\bSim\b/);
    wrapper.unmount();
  });

  it('shows returned / total, the query cap and the analysis counters', async () => {
    bridge({ dup: dupDto({ total: 1527, returned: 1, capped: true }) });
    const { wrapper } = mountView();
    await flushPromises();
    const s = wrapper.find('[data-test="q-dup-summary"]').text();
    expect(s).toContain('1 of 1,527 groups');
    expect(s).toContain('14 candidates · 11 verified · 0 skipped');
    expect(wrapper.find('[data-test="q-dup-cap"]').text()).toMatch(/capped at 500 groups/);
    expect(wrapper.find('[data-test="q-dup-incomplete"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('shows an incomplete analysis with its reason and counters', async () => {
    bridge({ dup: dupDto({ status: 'incomplete', incomplete: true, reason: 'candidate_budget', skipped: 3 }) });
    const { wrapper } = mountView();
    await flushPromises();
    const n = wrapper.find('[data-test="q-dup-incomplete"]');
    expect(n.exists()).toBe(true);
    // DUPHL-005: the shared lower-bound sentence with "X of Y candidate matches checked", never the code.
    expect(n.text()).toBe(duplicationIncompleteText({ reason: 'candidate_budget', candidates: 14, skipped: 3 }));
    expect(n.text()).toContain('lower bound');
    expect(n.text()).toContain('14 of 17 candidate matches checked.');
    expect(n.text()).not.toContain('candidate_budget');
    expect(wrapper.find('[data-test="q-dup-summary"]').text()).toContain('Analysis incomplete · 14 candidates · 11 verified · 3 skipped');
    wrapper.unmount();
  });

  it('the duplication tile says "at least N%" for an incomplete analysis, never "· incomplete" (DUPHL-005)', async () => {
    const q = bridge({ dup: dupDto({ status: 'incomplete', incomplete: true, reason: 'candidate_budget', skipped: 3 }) });
    q.stats.mockResolvedValue({ ...STATS, duplication: { ...STATS.duplication, incomplete: true, status: 'incomplete', reason: 'candidate_budget', candidates: 14, skipped: 3 } });
    const { wrapper } = mountView();
    await flushPromises();
    const tile = wrapper.findAll('[data-test="q-stat"]').find((c) => c.text().includes('Duplicated lines'));
    expect(tile.text()).toContain('at least 4.0%');
    expect(tile.text()).not.toContain('incomplete');
    wrapper.unmount();
  });

  it('a complete analysis tile is unchanged (DUPHL-005)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const tile = wrapper.findAll('[data-test="q-stat"]').find((c) => c.text().includes('Duplicated lines'));
    expect(tile.text()).toContain('4.0%');
    expect(tile.text()).not.toContain('at least');
    expect(tile.text()).toContain('40 lines · 1 clone group');
    wrapper.unmount();
  });

  it('asks for a reanalysis for legacy results instead of saying nothing was found', async () => {
    bridge({ dup: { commitSha: SHA, available: false, reason: 'reanalysis_required', total: 0, returned: 0, capped: false, clusters: [], definitions: DUPLICATION_DEFINITIONS } });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="q-dup-incomplete"]').text()).toMatch(/analys/i);
    expect(wrapper.text()).not.toContain('No duplicated code found for this commit.');
    wrapper.unmount();
  });

  it('explains thresholds, normalization, kinds, coverage and test inclusion', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const ex = wrapper.find('[data-test="q-dup-explain"]');
    expect(ex.exists()).toBe(true);
    const text = ex.text();
    expect(text).toContain(`${DUPLICATION_DEFINITIONS.minMatchedTokens}`);
    expect(text).toContain(DUPLICATION_DEFINITIONS.matchKinds.structural);
    expect(text).toContain(DUPLICATION_DEFINITIONS.percentage.denominator);
    expect(text).toMatch(/Test files are included/);
    expect(text).toContain(DUPLICATION_DEFINITIONS.similarity);
    wrapper.unmount();
  });

  it('keeps jump-to-file on every location', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const spy = vi.spyOn(store, 'openFileAt');
    await wrapper.findAll('[data-test="q-clone-loc"]')[1].trigger('click');
    expect(spy).toHaveBeenCalledWith('src/orders/checkout.js', 180, 204);
    wrapper.unmount();
  });
});

describe('QualityView duplication comparison (DUPACC-007)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('fetches nothing until a group is compared, then one pair only', async () => {
    const q = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(q.duplicationEvidence).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="q-compare-panel"]').exists()).toBe(false);
    await openCompare(wrapper);
    expect(q.duplicationEvidence).toHaveBeenCalledTimes(1);
    expect(q.duplicationEvidence).toHaveBeenCalledWith({ clusterId: 5, evidenceId: 1 });
    expect(q.duplication).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="q-compare-panel"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('shows both stored sides at the analysed revision side by side, with line numbers', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    const sides = wrapper.findAll('[data-test="q-compare-side"]');
    expect(sides).toHaveLength(2);
    expect(sides[0].text()).toContain('refunds.js');
    expect(sides[1].text()).toContain('checkout.js');
    expect(wrapper.find('[data-test="q-compare-revision"]').text()).toContain(SHA.slice(0, 7));
    expect(wrapper.find('[data-test="q-compare-revision"]').text()).toMatch(/working tree/i);
    expect(sides[0].findAll('[data-test="q-compare-ln"]').map((n) => n.text())).toEqual(['44', '45', '46']);
    expect(wrapper.find('[data-test="q-compare-size"]').text()).toBe('120 shared tokens');
    expect(sides[0].find('[data-test="q-compare-span"]').text()).toBe('lines 44–46 · 3 lines');
    expect(wrapper.find('[data-test="q-compare-kind"]').text()).toContain('Exact');
    wrapper.unmount();
  });

  it('switches pairs with the selector, fetching only the picked pair and reusing a pair seen before', async () => {
    const q = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    const select = wrapper.find('[data-test="q-compare-select"]');
    expect(select.findAll('option').map((o) => o.text())).toEqual(['checkout.js:180–204', 'invoice.js:7–26']);
    await select.setValue('2');
    await flushPromises();
    expect(q.duplicationEvidence).toHaveBeenCalledTimes(2);
    expect(q.duplicationEvidence).toHaveBeenLastCalledWith({ clusterId: 5, evidenceId: 2 });
    expect(wrapper.find('[data-test="q-compare-kind"]').text()).toContain('Changed literals');
    // Back to the first pair: drawn from the kept answer, no new request.
    await select.setValue('1');
    await flushPromises();
    expect(q.duplicationEvidence).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-test="q-compare-kind"]').text()).toContain('Exact');
    wrapper.unmount();
  });

  it('highlights changed identifiers and literals from the verified tokens', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    await wrapper.find('[data-test="q-compare-select"]').setValue('2');
    await flushPromises();
    const sides = wrapper.findAll('[data-test="q-compare-side"]');
    expect(sides[0].findAll('[data-mark="identifier"]').map((s) => s.text())).toEqual(['refund']);
    expect(sides[1].findAll('[data-mark="identifier"]').map((s) => s.text())).toEqual(['invoice']);
    expect(sides[0].findAll('[data-mark="literal"]').map((s) => s.text())).toEqual(['1']);
    expect(sides[1].findAll('[data-mark="literal"]').map((s) => s.text())).toEqual(['2']);
    expect(sides[0].findAll('[data-mark="match"]').length).toBeGreaterThan(0);
    expect(wrapper.find('[data-test="q-compare-changes"]').text()).toContain('refund → invoice');
    expect(wrapper.find('[data-test="q-compare-changes"]').text()).toContain('1 → 2');
    wrapper.unmount();
  });

  it('explains unavailable stored source and keeps Open in Files', async () => {
    bridge({
      evidence: (req) => {
        const e = evidenceFor(req.evidenceId);
        return { ...e, kind: 'unavailable', definition: DUPLICATION_DEFINITIONS.matchKinds.unavailable,
          member: { ...e.member, source: 'unavailable', text: null, matchStart: null, matchEnd: null } };
      },
    });
    const { wrapper, store } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    const sides = wrapper.findAll('[data-test="q-compare-side"]');
    expect(sides[1].find('[data-test="q-compare-unavailable"]').text()).toMatch(/not stored/i);
    expect(wrapper.find('[data-test="q-compare-kind"]').text()).toContain('Evidence unavailable');
    expect(wrapper.find('[data-test="q-compare-explain"]').text()).toBe(DUPLICATION_DEFINITIONS.matchKinds.unavailable);
    const spy = vi.spyOn(store, 'openFileAt');
    await sides[1].find('[data-test="q-compare-open"]').trigger('click');
    expect(spy).toHaveBeenCalledWith('src/orders/checkout.js', 180, 182);
    wrapper.unmount();
  });

  it('shows the token and text caps of the pair', async () => {
    bridge({
      evidence: (req) => {
        const e = evidenceFor(req.evidenceId);
        return { ...e, tokens: { ...e.tokens, total: 1200, returned: 500, capped: true }, anchor: { ...e.anchor, textTruncated: true } };
      },
    });
    const { wrapper } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    expect(wrapper.find('[data-test="q-compare-notes"]').text()).toContain('Highlights cover the first 500 of 1,200 matched tokens.');
    expect(wrapper.findAll('[data-test="q-compare-side"]')[0].text()).toContain('Source cut at 20,000 characters.');
    wrapper.unmount();
  });

  it('shows an error with Retry when the pair query fails, without affecting the list', async () => {
    let fail = true;
    const q = bridge({ evidence: (req) => { if (fail) throw new Error('boom'); return evidenceFor(req.evidenceId); } });
    const { wrapper } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    expect(wrapper.find('[data-test="q-compare-error"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="q-clone"]')).toHaveLength(1);
    fail = false;
    await wrapper.find('[data-test="q-compare-retry"]').trigger('click');
    await flushPromises();
    expect(q.duplicationEvidence).toHaveBeenCalledTimes(2);
    expect(wrapper.findAll('[data-test="q-compare-side"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it('opens one comparison at a time and closes it', async () => {
    const two = { ...GROUP, clusterId: 6, rank: 2 };
    bridge({ dup: dupDto({ total: 2, returned: 2, clusters: [GROUP, two] }) });
    const { wrapper } = mountView();
    await flushPromises();
    const buttons = wrapper.findAll('[data-test="q-compare"]');
    await buttons[0].trigger('click');
    await flushPromises();
    await buttons[1].trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-test="q-compare-panel"]')).toHaveLength(1);
    await wrapper.find('[data-test="q-compare-close"]').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-test="q-compare-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('says a group has no stored pair to compare instead of fetching', async () => {
    const lone = { ...GROUP, kind: 'unavailable', instances: GROUP.instances.map((i) => ({ ...i, role: null, evidenceId: null })) };
    const q = bridge({ dup: dupDto({ clusters: [lone] }) });
    const { wrapper } = mountView();
    await flushPromises();
    await openCompare(wrapper);
    expect(q.duplicationEvidence).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="q-compare-nopair"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
