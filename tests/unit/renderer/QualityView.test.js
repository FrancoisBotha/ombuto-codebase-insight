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
  docsTodos: { count: 3, todos: 2, undocumentedExports: 1, filesWithUndocumentedExports: 1 },
  tests: { count: 3, untestedFiles: 3, testedFiles: 2, sourceFiles: 5, testFiles: 2, testToSourceRatio: 0.4 },
  counts: { duplication: 1, deadCode: 2, smells: 1, docsTodos: 3, tests: 3 },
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
  undocumented: [{ path: 'src/api.js', modulePath: 'src', undocumentedExports: 1, startLine: 3, endLine: 9, symbols: [{ name: 'handler', kind: 'function', startLine: 3, endLine: 9 }] }],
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
            docsTodos: { count: 0, todos: 0, undocumentedExports: 0, filesWithUndocumentedExports: 0 },
            tests: { count: 0, untestedFiles: 0, testedFiles: 0, sourceFiles: 0, testFiles: 0, testToSourceRatio: null },
            counts: { duplication: 0, deadCode: 0, smells: 0, docsTodos: 0, tests: 0 } }
        : STATS)),
      duplication: vi.fn(async () => (empty ? { ...e, total: 0, clusters: [] } : DUP)),
      deadCode: vi.fn(async () => (empty ? { ...e, total: 0, findings: [] } : DEAD)),
      smells: vi.fn(async () => (empty ? { ...e, total: 0, findings: [], rules: [], languages: [] } : SMELLS)),
      docsTodos: vi.fn(async () => (empty ? { ...e, todos: [], tags: [], undocumented: [] } : DOCS)),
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
    expect(pills).toEqual(['1', '2', '1', '3', '3']);
    expect(tabs.map((t) => t.text().replace(/\d+$/, '').trim())).toEqual(['Duplication', 'Dead Code', 'Type Safety', 'Docs & TODOs', 'Tests']);
    wrapper.unmount();
  });

  it('opens Files at the finding lines from every tab (AC2)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const spy = vi.spyOn(store, 'openFileAt');
    const cases = [
      ['dup', '[data-test="q-clone-loc"]', ['src/orders/refunds.js', 44, 63]],
      ['dead', '[data-test="q-dead"]', ['src/jobs.js', 70, 88]],
      ['types', '[data-test="q-smell"]', ['src/a.ts', 12, 12]],
      ['docs', '[data-test="q-todo"]', ['src/old.js', 31, 31]],
      ['docs', '[data-test="q-undoc"]', ['src/api.js', 3, 9]],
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
    expect(rows[0].find('[data-test="q-dynamic"]').exists()).toBe(true);
    expect(rows[0].text()).toContain('Possible dynamic use');
    expect(rows[1].find('[data-test="q-dynamic"]').exists()).toBe(false);
    wrapper.unmount();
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
    expect(labelIds(wrapper, '[data-test="q-col"]')).toEqual(['clone_similarity', null, 'duplicated_lines', 'duplicated_lines', 'clone_similarity', 'clone_similarity']);
    expectScreenTips(wrapper, 'quality', ['duplicated_lines', 'dead_code', 'smells', 'todo_count', 'test_to_source_ratio', 'untested_files', 'clone_similarity']);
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

  it('labels Undocumented Exports, TODOs and each TODO age', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await pickTab(wrapper, store, 'docs');
    expect(labelIds(wrapper, '[data-test="q-section"]')).toEqual(['undocumented_exports', 'todo_count']);
    expect(labelIds(wrapper, '[data-test="q-todo-age"]')).toEqual(['todo_age', 'todo_age']);
    expect(wrapper.find('[data-test="q-todo-age"]').attributes('title')).toBeUndefined();
    expectScreenTips(wrapper, 'quality', ['duplicated_lines', 'dead_code', 'smells', 'todo_count', 'test_to_source_ratio', 'untested_files', 'undocumented_exports', 'todo_age']);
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
