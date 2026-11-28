// @vitest-environment happy-dom
// Code Quality on real data (CQUAL-008, epic 7 FR-047): stat strip, the five
// tabs with count pills, findings that open Files at their lines, "likely"
// dead code with the dynamic-use flag, aged TODOs in amber, untested files by
// churn, empty / loading states, no Prototype banner and the deleted mock.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { nextTick } from 'vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import { labelIds, tipOf, expectScreenTips } from './screenMetricTips.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'q'.repeat(40);

const STATS = {
  commitSha: SHA, available: true,
  duplication: { clusters: 1, instances: 2, duplicatedLines: 40, totalLines: 1000, share: 0.04 },
  deadCode: { count: 2, unreferencedExports: 1, unimportedFiles: 1, unusedPrivates: 0, possibleDynamicUse: 1 },
  smells: { count: 1, bySeverity: { info: 0, warning: 1, error: 0 } },
  docsTodos: { count: 2, todos: 2 },
  tests: { count: 3, untestedFiles: 3, testedFiles: 2, sourceFiles: 5, testFiles: 2, testToSourceRatio: 0.4 },
  counts: { duplication: 1, deadCode: 2, smells: 1, docsTodos: 2, tests: 3 },
};
const DUP = {
  commitSha: SHA, available: true, total: 1,
  clusters: [{ clusterId: 1, lineCount: 20, instanceCount: 2, tokenCount: 120, similarity: 100, kind: 'exact', instances: [
    { path: 'src/orders/refunds.js', startLine: 44, endLine: 63, lines: 20, tokenCount: 120, similarity: 100 },
    { path: 'src/orders/checkout.js', startLine: 180, endLine: 199, lines: 20, tokenCount: 120, similarity: 100 },
  ] }],
};
const DEAD = {
  commitSha: SHA, available: true, total: 2,
  findings: [
    { id: 1, path: 'src/jobs.js', reason: 'unreferenced_export', symbolId: 9, symbolName: 'retryWithJitter', symbolKind: 'function', startLine: 70, endLine: 88, lines: 19, possibleDynamicUse: true, likely: true, lastCommitAt: null },
    { id: 2, path: 'src/legacy.js', reason: 'unimported_file', symbolId: null, symbolName: null, symbolKind: null, startLine: 1, endLine: 240, lines: 240, possibleDynamicUse: false, likely: true, lastCommitAt: null },
  ],
};
const SMELLS = {
  commitSha: SHA, available: true, filter: { rule: null, language: null }, total: 1,
  findings: [{ id: 1, path: 'src/a.ts', line: 12, startLine: 12, endLine: 12, language: 'typescript', ruleId: 'ts/any', severity: 'warning', message: 'explicit any' }],
  rules: [{ ruleId: 'ts/any', count: 1 }], languages: [{ language: 'typescript', count: 1 }],
};
const DOCS = {
  commitSha: SHA, available: true, nowSeconds: 1_800_000_000,
  todos: [
    { path: 'src/new.js', line: 5, startLine: 5, endLine: 5, tag: 'FIXME', text: 'fresh fixme', authorName: 'a', ageDays: 11 },
    { path: 'src/old.js', line: 31, startLine: 31, endLine: 31, tag: 'TODO', text: 'ancient todo', authorName: 'b', ageDays: 1500 },
  ],
  tags: [{ tag: 'TODO', count: 1 }, { tag: 'FIXME', count: 1 }],
};
const UNTESTED = {
  commitSha: SHA, available: true, untestedFiles: 3, sourceFiles: 5, testFiles: 2,
  files: [
    { path: 'src/quiet.js', churnCommits: 1, churnLines: 3, startLine: 1, endLine: 10, lines: 10 },
    { path: 'src/busy.js', churnCommits: 40, churnLines: 900, startLine: 1, endLine: 300, lines: 300 },
    { path: 'src/mid.js', churnCommits: 8, churnLines: 90, startLine: 1, endLine: 50, lines: 50 },
  ],
};

function bridge({ empty = false } = {}) {
  const e = { commitSha: SHA, available: true };
  window.insight = {
    quality: {
      stats: vi.fn(async () => (empty
        ? { ...STATS, duplication: { clusters: 0, instances: 0, duplicatedLines: 0, totalLines: 0, share: 0 },
            deadCode: { count: 0, unreferencedExports: 0, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0 },
            smells: { count: 0, bySeverity: { info: 0, warning: 0, error: 0 } },
            docsTodos: { count: 0, todos: 0 },
            tests: { count: 0, untestedFiles: 0, testedFiles: 0, sourceFiles: 0, testFiles: 0, testToSourceRatio: null },
            counts: { duplication: 0, deadCode: 0, smells: 0, docsTodos: 0, tests: 0 } }
        : STATS)),
      duplication: vi.fn(async () => (empty ? { ...e, total: 0, clusters: [] } : DUP)),
      deadCode: vi.fn(async () => (empty ? { ...e, total: 0, findings: [] } : DEAD)),
      smells: vi.fn(async () => (empty ? { ...e, total: 0, findings: [], rules: [], languages: [] } : SMELLS)),
      docsTodos: vi.fn(async () => (empty ? { ...e, todos: [], tags: [] } : DOCS)),
      untested: vi.fn(async () => (empty ? { ...e, untestedFiles: 0, sourceFiles: 0, testFiles: 0, files: [] } : UNTESTED)),
    },
  };
}

function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  const wrapper = mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

async function pickTab(wrapper, store, k) {
  store.setState({ qtab: k });
  await nextTick();
  return wrapper;
}

describe('QualityView (real data)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows the real stat strip and the five tabs, each with a count pill (AC1)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const strip = wrapper.find('[data-test="q-stats"]');
    expect(strip.text()).toContain('4.0%');
    expect(strip.text()).toContain('0.40');
    const tabs = wrapper.findAll('[data-test="q-tab"]');
    expect(tabs.map((t) => t.attributes('data-tab'))).toEqual(['dup', 'dead', 'types', 'docs', 'tests']);
    const pills = wrapper.findAll('[data-test="q-pill"]').map((p) => p.text());
    expect(pills).toEqual(['1', '2', '1', '2', '3']);
    expect(tabs.map((t) => t.text().replace(/\d+$/, '').trim())).toEqual(['Duplication', 'Dead Code', 'Type Safety', 'TODOs', 'Tests']);
    wrapper.unmount();
  });

  it('shows only TODO / FIXME / HACK on the TODOs tab: no Undocumented Exports list or subtitle (DUPACC-008)', async () => {
    bridge();
    // Even a payload from an older main process that still carries the list draws nothing for it.
    window.insight.quality.docsTodos = vi.fn(async () => ({
      ...DOCS,
      undocumented: [{ path: 'src/api.js', undocumentedExports: 1, startLine: 3, endLine: 9, symbols: [{ name: 'handler' }] }],
    }));
    window.insight.quality.stats = vi.fn(async () => ({ ...STATS, docsTodos: { ...STATS.docsTodos, undocumentedExports: 7 } }));
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="q-stats"]').text()).not.toMatch(/undocumented/i);
    await pickTab(wrapper, store, 'docs');
    expect(wrapper.findAll('[data-test="q-undoc"]')).toHaveLength(0);
    expect(wrapper.text()).not.toMatch(/undocumented/i);
    expect(wrapper.text()).not.toContain('Every export is documented');
    expect(wrapper.findAll('[data-test="q-todo"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it('opens Files at the finding lines from every tab (AC2)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const spy = vi.spyOn(store, 'openFileAt');
    const cases = [
      ['dup', '[data-test="q-clone-loc"]', ['src/orders/refunds.js', 44, 63]],
      // Confident findings come first (DEADC-013): the unimported file before the possibly dynamic export.
      ['dead', '[data-test="q-dead"]', ['src/legacy.js', 1, 240]],
      ['types', '[data-test="q-smell"]', ['src/a.ts', 12, 12]],
      ['docs', '[data-test="q-todo"]', ['src/old.js', 31, 31]],
      ['tests', '[data-test="q-untested"]', ['src/busy.js', 1, 300]],
    ];
    for (const [tab, sel, args] of cases) {
      await pickTab(wrapper, store, tab);
      const row = wrapper.find(sel);
      expect(row.exists(), sel).toBe(true);
      spy.mockClear();
      await row.trigger('click');
      expect(spy).toHaveBeenCalledWith(...args);
    }
    expect(store.state.screen).toBe('file');
    expect(store.state.fhl).toMatchObject({ path: 'src/busy.js', startLine: 1, endLine: 300 });
    wrapper.unmount();
  });

  it('labels dead code "likely" and flags possible dynamic use (AC3)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'dead');
    const rows = wrapper.findAll('[data-test="q-dead"]');
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.find('[data-test="q-likely"]').text()).toMatch(/likely/i);
    // Confident findings first (DEADC-013), so the possibly dynamic export is second.
    expect(rows[1].find('[data-test="q-dynamic"]').exists()).toBe(true);
    expect(rows[1].text()).toContain('Possible dynamic use');
    expect(rows[0].find('[data-test="q-dynamic"]').exists()).toBe(false);
    wrapper.unmount();
  });

  describe('dead-code groups, reason filter and exclusions note (DEADC-013)', () => {
    const MIXED = {
      commitSha: SHA, available: true, total: 5,
      findings: [
        { id: 1, path: 'src/jobs.js', reason: 'unreferenced_export', symbolName: 'retryWithJitter', startLine: 70, endLine: 88, possibleDynamicUse: true },
        { id: 2, path: 'src/legacy.js', reason: 'unimported_file', symbolName: null, startLine: 1, endLine: 240, possibleDynamicUse: false },
        { id: 3, path: 'src/fixtures.js', reason: 'test_only_use', symbolName: 'makeOrder', startLine: 4, endLine: 9, possibleDynamicUse: false },
        { id: 4, path: 'src/util.js', reason: 'unused_private', symbolName: 'pad', startLine: 2, endLine: 3, possibleDynamicUse: false },
        { id: 5, path: 'src/plugin.js', reason: 'test_only_use', symbolName: 'load', startLine: 1, endLine: 5, possibleDynamicUse: true },
      ],
    };
    async function mountDead() {
      bridge();
      window.insight.quality.stats = vi.fn(async () => ({
        ...STATS,
        deadCode: { count: 2, unreferencedExports: 0, unimportedFiles: 1, unusedPrivates: 1, possibleDynamicUse: 2, testOnlyUse: 2, total: 5 },
        counts: { ...STATS.counts, deadCode: 2 },
      }));
      window.insight.quality.deadCode = vi.fn(async () => MIXED);
      const { wrapper, store } = mountView();
      await flushPromises();
      await pickTab(wrapper, store, 'dead');
      return { wrapper, store };
    }
    const paths = (w, sel) => w.findAll(sel).map((r) => r.attributes('data-path'));

    it('lists confident findings first and test-only ones in a collapsed "Used only by tests" group', async () => {
      const { wrapper } = await mountDead();
      expect(paths(wrapper, '[data-test="q-dead"]')).toEqual(['src/legacy.js', 'src/util.js', 'src/jobs.js']);
      const toggle = wrapper.find('[data-test="q-dead-tests-toggle"]');
      expect(toggle.text()).toContain('Used only by tests');
      expect(toggle.text()).toContain('2');
      expect(toggle.attributes('aria-expanded')).toBe('false');
      expect(wrapper.findAll('[data-test="q-dead-test"]')).toHaveLength(0);
      await toggle.trigger('click');
      expect(toggle.attributes('aria-expanded')).toBe('true');
      expect(paths(wrapper, '[data-test="q-dead-test"]')).toEqual(['src/fixtures.js', 'src/plugin.js']);
      // Possible-dynamic-use items keep their badge in both lists.
      expect(wrapper.findAll('[data-test="q-dead"]')[2].find('[data-test="q-dynamic"]').exists()).toBe(true);
      expect(wrapper.findAll('[data-test="q-dead-test"]')[1].find('[data-test="q-dynamic"]').exists()).toBe(true);
      expect(wrapper.findAll('[data-test="q-dead-test"]')[0].find('[data-test="q-dynamic"]').exists()).toBe(false);
      await toggle.trigger('click');
      expect(wrapper.findAll('[data-test="q-dead-test"]')).toHaveLength(0);
      wrapper.unmount();
    });

    it('filters the list by reason', async () => {
      const { wrapper } = await mountDead();
      const filters = wrapper.findAll('[data-test="q-dead-filter"]');
      expect(filters.map((f) => f.text().replace(/\s*\d+$/, ''))).toEqual(['All', 'Unreferenced export', 'Unimported file', 'Unused private', 'Used only by tests']);
      expect(filters[0].attributes('aria-pressed')).toBe('true');
      const pick = async (reason) => {
        await wrapper.find(`[data-test="q-dead-filter"][data-reason="${reason}"]`).trigger('click');
      };
      await pick('unused_private');
      expect(paths(wrapper, '[data-test="q-dead"]')).toEqual(['src/util.js']);
      expect(wrapper.find('[data-test="q-dead-tests-toggle"]').exists()).toBe(false);
      await pick('unreferenced_export');
      expect(paths(wrapper, '[data-test="q-dead"]')).toEqual(['src/jobs.js']);
      await pick('test_only_use');
      expect(wrapper.findAll('[data-test="q-dead"]')).toHaveLength(0);
      expect(paths(wrapper, '[data-test="q-dead-test"]')).toEqual(['src/fixtures.js', 'src/plugin.js']);
      await pick('all');
      expect(wrapper.findAll('[data-test="q-dead"]')).toHaveLength(3);
      wrapper.unmount();
    });

    it('counts confident findings in the header and the uncertain ones apart', async () => {
      const { wrapper } = await mountDead();
      const head = wrapper.find('[data-test="q-dead-head"]').text();
      expect(head).toContain('Likely Dead Code · 2');
      expect(head).toContain('2 possible dynamic use');
      expect(head).toContain('2 used only by tests');
      expect(wrapper.findAll('[data-test="q-pill"]')[1].text()).toBe('2');
      wrapper.unmount();
    });

    it('says tests, fixtures, generated files, .d.ts files and package entries are not analysed', async () => {
      const { wrapper } = await mountDead();
      expect(wrapper.find('[data-test="q-dead-note"]').text())
        .toContain('tests, fixtures, generated files, .d.ts files and package entries are not analysed');
      wrapper.unmount();
    });
  });

  describe('dead code grouped by file (QFP-002, epic 51 FR-250)', () => {
    const LB = 'packages/schemas/src/text/lineBreak.ts';
    const constant = (i) => ({ id: 100 + i, path: LB, reason: 'unreferenced_export', symbolName: `CLASS_${i}`, startLine: 10 + i, endLine: 10 + i, possibleDynamicUse: false });
    const small = (i) => ({ id: 200 + i, path: 'src/four.js', reason: 'unreferenced_export', symbolName: `f${i}`, startLine: 1 + i, endLine: 1 + i, possibleDynamicUse: false });
    const GROUPED = {
      commitSha: SHA, available: true, total: 35,
      findings: [...Array.from({ length: 31 }, (_, i) => constant(i)), ...Array.from({ length: 4 }, (_, i) => small(i))],
    };
    async function mountGrouped() {
      bridge();
      window.insight.quality.stats = vi.fn(async () => ({
        ...STATS,
        deadCode: { count: 35, unreferencedExports: 35, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0, testOnlyUse: 0, total: 35 },
        counts: { ...STATS.counts, deadCode: 35 },
      }));
      window.insight.quality.deadCode = vi.fn(async () => GROUPED);
      const { wrapper, store } = mountView();
      await flushPromises();
      await pickTab(wrapper, store, 'dead');
      return { wrapper, store };
    }

    it('shows 31 findings of one file as one collapsed row and 4 findings as individual rows', async () => {
      const { wrapper } = await mountGrouped();
      const groups = wrapper.findAll('[data-test="q-dead-group"]');
      expect(groups).toHaveLength(1);
      expect(groups[0].text()).toContain('31 unreferenced exports in lineBreak.ts');
      expect(groups[0].attributes('aria-expanded')).toBe('false');
      expect(wrapper.findAll('[data-test="q-dead-group-item"]')).toHaveLength(0);
      expect(wrapper.findAll('[data-test="q-dead"]').map((r) => r.attributes('data-path'))).toEqual(Array(4).fill('src/four.js'));
      wrapper.unmount();
    });

    it('keeps the tab pill, the header and the filter pills counting findings', async () => {
      const { wrapper } = await mountGrouped();
      expect(wrapper.findAll('[data-test="q-pill"]')[1].text()).toBe('35');
      expect(wrapper.find('[data-test="q-dead-head"]').text()).toContain('Likely Dead Code · 35');
      expect(wrapper.find('[data-test="q-dead-filter"][data-reason="all"]').text()).toContain('35');
      expect(wrapper.find('[data-test="q-dead-filter"][data-reason="unreferenced_export"]').text()).toContain('35');
      wrapper.unmount();
    });

    it('expands with a click and opens a finding at its line', async () => {
      const { wrapper, store } = await mountGrouped();
      const spy = vi.spyOn(store, 'openFileAt');
      const group = wrapper.find('[data-test="q-dead-group"]');
      await group.trigger('click');
      expect(group.attributes('aria-expanded')).toBe('true');
      const items = wrapper.findAll('[data-test="q-dead-group-item"]');
      expect(items).toHaveLength(31);
      await items[2].trigger('click');
      expect(spy).toHaveBeenCalledWith(LB, 12, 12);
      wrapper.unmount();
    });

    it('expands, collapses and follows a finding to its line with the keyboard', async () => {
      const { wrapper, store } = await mountGrouped();
      const spy = vi.spyOn(store, 'openFileAt');
      const group = wrapper.find('[data-test="q-dead-group"]');
      // A native button: Enter and Space activate it; it is focusable.
      expect(group.element.tagName).toBe('BUTTON');
      expect(group.attributes('type')).toBe('button');
      await group.trigger('click'); // what Enter / Space do on a <button>
      expect(group.attributes('aria-expanded')).toBe('true');
      const items = wrapper.findAll('[data-test="q-dead-group-item"]');
      expect(items[0].attributes('tabindex')).toBe('0');
      expect(items[0].attributes('role')).toBe('button');
      await items[0].trigger('keydown', { key: 'Enter' });
      expect(spy).toHaveBeenLastCalledWith(LB, 10, 10);
      await items[1].trigger('keydown', { key: ' ' });
      expect(spy).toHaveBeenLastCalledWith(LB, 11, 11);
      // Individual rows open with the keyboard as well.
      const row = wrapper.find('[data-test="q-dead"]');
      expect(row.attributes('tabindex')).toBe('0');
      await row.trigger('keydown', { key: 'Enter' });
      expect(spy).toHaveBeenLastCalledWith('src/four.js', 1, 1);
      await group.trigger('click');
      expect(group.attributes('aria-expanded')).toBe('false');
      expect(wrapper.findAll('[data-test="q-dead-group-item"]')).toHaveLength(0);
      wrapper.unmount();
    });
  });

  it('gives TODOs aged 2 years or more the amber highlight (AC4)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'docs');
    const rows = wrapper.findAll('[data-test="q-todo"]');
    expect(rows[0].text()).toContain('ancient todo');
    const ageOf = (r) => r.find('[data-test="q-todo-age"]');
    expect(ageOf(rows[0]).attributes('data-aged')).toBe('true');
    expect(ageOf(rows[0]).attributes('style')).toContain('var(--om-warning)');
    expect(ageOf(rows[1]).attributes('data-aged')).toBe('false');
    expect(ageOf(rows[1]).attributes('style')).not.toContain('var(--om-warning)');
    wrapper.unmount();
  });

  it('sorts untested files by churn (AC5)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'tests');
    const paths = wrapper.findAll('[data-test="q-untested"]').map((r) => r.attributes('data-path'));
    expect(paths).toEqual(['src/busy.js', 'src/mid.js', 'src/quiet.js']);
    wrapper.unmount();
  });

  // TSAFE-006 (epic 40 §4.6): the Type Safety note and inline-tested files.
  it('says on Type Safety that test code is not checked and each rule counts once per file', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'types');
    const note = wrapper.find('[data-test="q-types-note"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('Test files and Rust #[cfg(test)] modules are not checked');
    expect(note.text()).toContain('once per file');
    wrapper.unmount();
  });

  it('marks files tested by inline tests on Tests and in the Test : source sub-label', async () => {
    bridge();
    window.insight.quality.stats = vi.fn(async () => ({ ...STATS, tests: { ...STATS.tests, inlineTestedFiles: 1 } }));
    window.insight.quality.untested = vi.fn(async () => ({
      ...UNTESTED, inlineTestedFiles: 1, inlineTested: [{ path: 'src/port.rs', startLine: 3, endLine: 7, modules: 1 }],
    }));
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="q-stats"]').text()).toContain('2 / 5 · 1 with inline tests');
    await pickTab(wrapper, store, 'tests');
    await flushPromises();
    const rows = wrapper.findAll('[data-test="q-inline-tested"]');
    expect(rows.map((r) => r.attributes('data-path'))).toEqual(['src/port.rs']);
    expect(rows[0].find('[data-test="q-inline-tag"]').text()).toBe('inline tests');
    const spy = vi.spyOn(store, 'openFileAt');
    await rows[0].trigger('click');
    expect(spy).toHaveBeenCalledWith('src/port.rs', 3, 7);
    wrapper.unmount();
  });

  it('renders the loading state and then empty states on a repo with no findings (AC6)', async () => {
    bridge({ empty: true });
    const { wrapper, store } = mountView();
    expect(wrapper.find('[data-test="q-loading"]').exists()).toBe(true);
    await flushPromises();
    expect(wrapper.find('[data-test="q-loading"]').exists()).toBe(false);
    for (const tab of ['dup', 'dead', 'types', 'docs', 'tests']) {
      await pickTab(wrapper, store, tab);
      expect(wrapper.findAll('[data-test="q-empty"]').length, tab).toBeGreaterThan(0);
    }
    wrapper.unmount();
  });

  it('renders without errors and without a bridge (no repository)', async () => {
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="q-unavailable"]').exists()).toBe(true);
    for (const tab of ['dup', 'dead', 'types', 'docs', 'tests']) await pickTab(wrapper, store, tab);
    wrapper.unmount();
  });

  it('has no Prototype banner and the quality mock is deleted with no remaining imports (AC7)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('.om-prototype-banner').exists()).toBe(false);
    wrapper.unmount();
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/quality.js'))).toBe(false);
    expect(data.QUALITY_TABS).toBeUndefined();
    expect(data.QUALITY_STATS).toBeUndefined();
    const offenders = [];
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/\.(js|vue|cjs|mjs)$/.test(ent.name) && /mock\/screens\/quality/.test(fs.readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(offenders).toEqual([]);
  });
});

// CQPERF-002 (epic 24 FR-158): stats first, then each tab separately (active
// tab first, the rest in the background), with skeletons in each tab's layout.
describe('QualityView staged loading (CQPERF-002)', () => {
  afterEach(() => {
    delete window.insight;
  });

  const TAB_FN = { dup: 'duplication', dead: 'deadCode', types: 'smells', docs: 'docsTodos', tests: 'untested' };

  /** The bridge with every query held until released, and the order the calls arrive in. */
  function heldBridge() {
    bridge();
    const q = window.insight.quality;
    const order = [];
    const held = {};
    for (const name of Object.keys(q)) {
      const real = q[name];
      q[name] = vi.fn((...args) => {
        order.push(name);
        return new Promise((resolve, reject) => {
          held[name] = { resolve: async () => { resolve(await real(...args)); await flushPromises(); }, reject: async (e) => { reject(e); await flushPromises(); } };
        });
      });
    }
    return { q, order, held };
  }

  it('shows a layout-shaped placeholder labelled "Loading code quality…" before stats arrive', async () => {
    const { q } = heldBridge();
    const { wrapper } = mountView();
    await flushPromises();
    const ph = wrapper.find('[data-test="q-loading"]');
    expect(ph.exists()).toBe(true);
    expect(ph.attributes('aria-busy')).toBe('true');
    expect(ph.text()).toContain('Loading code quality…');
    expect(ph.findAll('[data-test="q-skel-stat"]')).toHaveLength(6);
    expect(ph.findAll('[data-test="q-skel-pill"]').length).toBe(5);
    expect(ph.findAll('[data-test="q-skel-row"]').length).toBeGreaterThan(0);
    // Only the stats query has gone out.
    expect(q.stats).toHaveBeenCalledTimes(1);
    for (const n of Object.values(TAB_FN)) expect(q[n]).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('draws the stat strip and pills from stats before any tab data has arrived', async () => {
    const { held } = heldBridge();
    const { wrapper } = mountView();
    await flushPromises();
    await held.stats.resolve();
    expect(wrapper.find('[data-test="q-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="q-stats"]').text()).toContain('4.0%');
    expect(wrapper.findAll('[data-test="q-pill"]').map((p) => p.text())).toEqual(['1', '2', '1', '2', '3']);
    wrapper.unmount();
  });

  it('shows the active tab skeleton until its data arrives, then its rows', async () => {
    const { held } = heldBridge();
    const { wrapper } = mountView();
    await flushPromises();
    await held.stats.resolve();
    const sk = wrapper.find('[data-test="q-tab-loading"]');
    expect(sk.exists()).toBe(true);
    expect(sk.attributes('data-tab')).toBe('dup');
    expect(sk.attributes('aria-busy')).toBe('true');
    expect(sk.findAll('[data-test="q-skel-row"]').length).toBeGreaterThan(0);
    expect(wrapper.find('[data-test="q-clone"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="q-empty"]').exists()).toBe(false);
    await held.duplication.resolve();
    expect(wrapper.find('[data-test="q-tab-loading"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="q-clone"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it('requests the active tab first, then the others in the background', async () => {
    const { order, held } = heldBridge();
    const { wrapper, store } = mountView();
    store.setState({ qtab: 'types' });
    await flushPromises();
    await held.stats.resolve();
    expect(order).toEqual(['stats', 'smells']);
    await held.smells.resolve();
    // The others follow, in the background.
    for (let i = 0; i < 4; i++) {
      const last = order[order.length - 1];
      await held[last].resolve();
    }
    expect(order.slice(0, 2)).toEqual(['stats', 'smells']);
    expect([...order.slice(2)].sort()).toEqual(['deadCode', 'docsTodos', 'duplication', 'untested']);
    wrapper.unmount();
  });

  it('loads the qtab restored by Back first', async () => {
    const { order, held } = heldBridge();
    const pinia = createPinia();
    const store = useInsightStore(pinia);
    store.go('quality');
    store.go('quality', { qtab: 'tests' });
    store.go('files');
    store.back();
    expect(store.state.qtab).toBe('tests');
    const wrapper = mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await flushPromises();
    await held.stats.resolve();
    expect(order).toEqual(['stats', 'untested']);
    expect(wrapper.find('[data-test="q-tab-loading"]').attributes('data-tab')).toBe('tests');
    wrapper.unmount();
  });

  it('switching to a tab not loaded yet shows its skeleton, then its rows', async () => {
    const { order, held } = heldBridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await held.stats.resolve();
    await held.duplication.resolve();
    await pickTab(wrapper, store, 'docs');
    await flushPromises();
    expect(order).toContain('docsTodos');
    const sk = wrapper.find('[data-test="q-tab-loading"]');
    expect(sk.attributes('data-tab')).toBe('docs');
    expect(sk.findAll('[data-test="q-skel-panel"]')).toHaveLength(1);
    await held.docsTodos.resolve();
    expect(wrapper.find('[data-test="q-tab-loading"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="q-todo"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it('draws skeletons in each tab layout (finding rows, Tests tiles and list)', async () => {
    const h = heldBridge();
    const m = mountView();
    await flushPromises();
    await h.held.stats.resolve();
    for (const tab of ['dead', 'types']) {
      await pickTab(m.wrapper, m.store, tab);
      const sk = m.wrapper.find('[data-test="q-tab-loading"]');
      expect(sk.attributes('data-tab'), tab).toBe(tab);
      expect(sk.findAll('[data-test="q-skel-row"]').length, tab).toBeGreaterThan(0);
    }
    await pickTab(m.wrapper, m.store, 'tests');
    const sk = m.wrapper.find('[data-test="q-tab-loading"]');
    expect(sk.findAll('[data-test="q-skel-tile"]')).toHaveLength(4);
    expect(sk.findAll('[data-test="q-skel-row"]').length).toBeGreaterThan(0);
    m.wrapper.unmount();
  });

  it('an error in one tab does not block the others', async () => {
    const { held } = heldBridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await held.stats.resolve();
    await held.duplication.reject(new Error('boom'));
    expect(wrapper.find('[data-test="q-tab-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="q-tab-loading"]').exists()).toBe(false);
    await held.deadCode.resolve();
    await pickTab(wrapper, store, 'dead');
    expect(wrapper.findAll('[data-test="q-dead"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it('runs no tab queries when the commit has not been analysed', async () => {
    bridge();
    window.insight.quality.stats = vi.fn(async () => ({ commitSha: SHA, available: false }));
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="q-unavailable"]').exists()).toBe(true);
    for (const n of Object.values(TAB_FN)) expect(window.insight.quality[n]).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('pulses skeletons with var(--om-inset) on var(--om-card), not under reduced motion', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/renderer/views/QualityView.vue'), 'utf8');
    const style = src.slice(src.indexOf('<style'));
    expect(style).toMatch(/\.q-skel\s*\{[^}]*var\(--om-inset\)/);
    expect(style).toMatch(/@keyframes/);
    expect(style).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.q-skel[^{]*\{[^}]*animation:\s*none/);
  });
});

// HELP-005 (FR-148): every metric label, column header and score on Code
// Quality carries a MetricTip with its glossary id. A new stat cell, column or
// tile without one shows up as null below and fails.
describe('QualityView metric tooltips (HELP-005)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('labels every stat cell with its glossary metric and value', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="q-stat"]'))
      .toEqual(['duplicated_lines', 'dead_code', 'smells', 'todo_count', 'test_to_source_ratio', 'untested_files']);
    expect(tipOf(wrapper, 'untested_files').props('value')).toBe('3');
    // No native title on the stat labels.
    for (const c of wrapper.findAll('[data-test="q-stat"]')) expect(c.find('[title]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('labels the Duplication header and its metric columns', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'dup');
    expect(labelIds(wrapper, '[data-test="q-section"]')).toEqual(['duplicated_lines']);
    // DUPACC-007: the Dice-based clone_similarity tip is retired.
    expect(labelIds(wrapper, '[data-test="q-col"]')).toEqual(['clone_match_kind', null, 'clone_shared_tokens', null, null]);
    expectScreenTips(wrapper, 'quality', ['duplicated_lines', 'dead_code', 'smells', 'todo_count', 'test_to_source_ratio', 'untested_files', 'clone_match_kind', 'clone_shared_tokens']);
    wrapper.unmount();
  });

  it('labels the Dead Code and Type Safety section headers', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'dead');
    expect(labelIds(wrapper, '[data-test="q-section"]')).toEqual(['dead_code']);
    await pickTab(wrapper, store, 'types');
    expect(labelIds(wrapper, '[data-test="q-section"]')).toEqual(['smells']);
    wrapper.unmount();
  });

  it('labels TODOs and each TODO age', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'docs');
    expect(labelIds(wrapper, '[data-test="q-section"]')).toEqual(['todo_count']);
    expect(labelIds(wrapper, '[data-test="q-todo-age"]')).toEqual(['todo_age', 'todo_age']);
    expect(wrapper.find('[data-test="q-todo-age"]').attributes('title')).toBeUndefined();
    expectScreenTips(wrapper, 'quality', ['duplicated_lines', 'dead_code', 'smells', 'todo_count', 'test_to_source_ratio', 'untested_files', 'todo_age']);
    wrapper.unmount();
  });

  it('labels every Tests tile and the untested files list', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'tests');
    expect(labelIds(wrapper, '[data-test="q-test-tile"]')).toEqual(['test_to_source_ratio', 'test_file_count', 'source_file_count', 'untested_files']);
    expect(labelIds(wrapper, '[data-test="q-section"]')).toEqual(['untested_files']);
    expectScreenTips(wrapper, 'quality', ['duplicated_lines', 'dead_code', 'smells', 'todo_count', 'test_to_source_ratio', 'untested_files', 'test_file_count', 'source_file_count']);
    wrapper.unmount();
  });
});

// CQPERF-004 (epic 24): every list draws at most 100 rows at first, with
// "Show 100 more" and "Show all N" centred below the last row.
describe('QualityView row caps (CQPERF-004)', () => {
  afterEach(() => {
    delete window.insight;
  });

  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const cluster = (i) => ({ clusterId: i + 1, lineCount: 10, instanceCount: 2, tokenCount: 80, similarity: 100, kind: 'exact', instances: [
    { path: `src/a${i}.js`, startLine: 1, endLine: 10 }, { path: `src/b${i}.js`, startLine: 1, endLine: 10 },
  ] });
  const finding = (i) => ({ id: i + 1, path: `src/f${i}.js`, reason: 'unimported_file', symbolName: null, startLine: 1, endLine: 5, possibleDynamicUse: false });
  const smell = (i) => ({ id: i + 1, path: `src/s${i}.ts`, line: 1, language: 'typescript', ruleId: 'ts/any', severity: 'warning', message: 'any' });
  const todo = (i) => ({ path: `src/t${i}.js`, line: 1, tag: 'TODO', text: `todo ${i}`, authorName: 'a', ageDays: i });
  const file = (i) => ({ path: `src/p${String(i).padStart(4, '0')}.js`, churnCommits: 1, churnLines: 1, lines: 10 });

  /** The bridge with each list `n` long; `total` is the query total where the query reports one. */
  function bigBridge(n, total = n) {
    bridge();
    const q = window.insight.quality;
    const e = { commitSha: SHA, available: true };
    q.duplication = vi.fn(async () => ({ ...e, total, clusters: many(n, cluster) }));
    q.deadCode = vi.fn(async () => ({ ...e, total, findings: many(n, finding) }));
    q.smells = vi.fn(async () => ({ ...e, total, findings: many(n, smell), rules: [], languages: [] }));
    q.docsTodos = vi.fn(async () => ({ ...e, todos: many(n, todo), tags: [{ tag: 'TODO', count: total }] }));
    q.untested = vi.fn(async () => ({ ...e, untestedFiles: total, sourceFiles: total, testFiles: 0, files: many(n, file) }));
  }

  const LISTS = [
    ['dup', 'dup', 'q-clone'],
    ['dead', 'dead', 'q-dead'],
    ['types', 'smells', 'q-smell'],
    ['docs', 'todos', 'q-todo'],
    ['tests', 'untested', 'q-untested'],
  ];
  const btn = (w, list, kind) => w.find(`[data-test="q-${kind}"][data-list="${list}"]`);

  it('draws at most 100 rows of each list when it is longer', async () => {
    bigBridge(250);
    const { wrapper, store } = mountView();
    await flushPromises();
    for (const [tab, list, row] of LISTS) {
      await pickTab(wrapper, store, tab);
      expect(wrapper.findAll(`[data-test="${row}"]`), list).toHaveLength(100);
      expect(btn(wrapper, list, 'more').text(), list).toBe('Show 100 more');
      expect(btn(wrapper, list, 'all').text(), list).toBe('Show all 250');
    }
    wrapper.unmount();
  });

  it('"Show 100 more" adds the next 100 rows; the buttons go when nothing remains', async () => {
    bigBridge(250);
    const { wrapper, store } = mountView();
    await flushPromises();
    for (const [tab, list, row] of LISTS) {
      await pickTab(wrapper, store, tab);
      await btn(wrapper, list, 'more').trigger('click');
      expect(wrapper.findAll(`[data-test="${row}"]`), list).toHaveLength(200);
      expect(btn(wrapper, list, 'more').text(), list).toBe('Show 50 more');
      await btn(wrapper, list, 'more').trigger('click');
      expect(wrapper.findAll(`[data-test="${row}"]`), list).toHaveLength(250);
      expect(btn(wrapper, list, 'more').exists(), list).toBe(false);
      expect(btn(wrapper, list, 'all').exists(), list).toBe(false);
    }
    wrapper.unmount();
  });

  it('"Show all N" draws every row and removes the buttons', async () => {
    bigBridge(250);
    const { wrapper, store } = mountView();
    await flushPromises();
    for (const [tab, list, row] of LISTS) {
      await pickTab(wrapper, store, tab);
      await btn(wrapper, list, 'all').trigger('click');
      expect(wrapper.findAll(`[data-test="${row}"]`), list).toHaveLength(250);
      expect(btn(wrapper, list, 'more').exists(), list).toBe(false);
      expect(btn(wrapper, list, 'all').exists(), list).toBe(false);
    }
    wrapper.unmount();
  });

  it('names the query total in "Show all" when it exceeds the returned rows', async () => {
    bigBridge(500, 1527);
    const { wrapper, store } = mountView();
    await flushPromises();
    for (const [tab, list] of LISTS) {
      await pickTab(wrapper, store, tab);
      expect(btn(wrapper, list, 'all').text(), list).toBe('Show all 1,527');
    }
    wrapper.unmount();
  });

  it('shows no buttons on lists of 100 rows or fewer', async () => {
    for (const n of [100, 3]) {
      bigBridge(n);
      const { wrapper, store } = mountView();
      await flushPromises();
      for (const [tab, list, row] of LISTS) {
        await pickTab(wrapper, store, tab);
        expect(wrapper.findAll(`[data-test="${row}"]`), list).toHaveLength(n);
        expect(wrapper.find('[data-test="q-rowcap"]').exists(), `${list} ${n}`).toBe(false);
      }
      wrapper.unmount();
    }
  });

  it('centres the buttons below the last row in the muted link style of Test map', async () => {
    bigBridge(250);
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'tests');
    const bar = wrapper.find('[data-test="q-rowcap"][data-list="untested"]');
    expect(bar.attributes('style')).toMatch(/justify-content:\s*center/);
    const rows = wrapper.findAll('[data-test="q-untested"]');
    // The bar follows the last row in the same card.
    expect(rows[rows.length - 1].element.nextElementSibling).toBe(bar.element);
    const style = btn(wrapper, 'untested', 'all').attributes('style');
    expect(style).toMatch(/border:\s*none/);
    expect(style).toMatch(/background:\s*transparent/);
    expect(style).toMatch(/font-size:\s*0?\.68rem/);
    expect(style).toContain('var(--om-text-muted)');
    wrapper.unmount();
  });
});
