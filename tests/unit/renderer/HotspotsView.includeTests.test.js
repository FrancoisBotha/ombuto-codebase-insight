// @vitest-environment happy-dom
// SCORE-007 (epic 50 FR-248): the Hotspots screen's "Include test files"
// toggle. Off by default (hotspots:summary is asked without includeTests, so
// the ranking holds source files only); on, the ranking and the treemap reload
// with includeTests: true. The toggle is kept while the repository stays open
// (a remount keeps it) and cleared when another repository opens.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { REPO_KEYED_STATE } from '../../../src/renderer/stores/repoStore.js';

const SHA = 'abcdef1'.padEnd(40, '0');
const HEAD_AT = 1_760_000_000;

function file(p, loc, score, isTest = false) {
  return {
    path: p, modulePath: p.split('/').slice(0, -1).join('/') || '.', language: 'javascript', lines: loc + 5, loc,
    functionCount: 2, complexitySum: 10, complexityMax: 5, churnCommits: 4, churnLines: 40,
    firstCommitAt: HEAD_AT - 400 * 86_400, lastCommitAt: HEAD_AT - 10 * 86_400, codeAgeDays: 10, fixCommits: 1,
    isTest, isGenerated: false,
    metrics: { churn_x_complexity: score, churn: 4, complexity: 10, code_age: 10, bug_fixes: 1 },
  };
}

const SOURCE = [file('src/a.js', 300, 0.9), file('src/b.js', 200, 0.5)];
const TESTS = [file('tests/a.test.js', 250, 0.7, true)];

function summary(o) {
  const files = o?.includeTests ? [SOURCE[0], TESTS[0], SOURCE[1]] : SOURCE;
  return {
    commitSha: SHA, metric: o?.metric ?? 'churn_x_complexity', rankingSource: 'report_hotspot', historyAvailable: true,
    headCommittedAt: HEAD_AT, since: null, includeTests: o?.includeTests === true, fixKeywords: ['fix'],
    files: files.map((f, i) => ({ rank: i + 1, ...f })),
  };
}

function bridge() {
  window.insight = {
    hotspots: {
      summary: vi.fn(async (o) => summary(o)),
      fileTimeline: vi.fn(async () => null),
    },
  };
  return window.insight.hotspots.summary;
}

let pinia;
const mountView = () => mount(HotspotsView, {
  global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
});

const toggle = (w) => w.find('[data-test="hs-include-tests"]');
const rankPaths = (w) => w.findAll('[data-test="hs-rank"]').map((r) => r.attributes('data-path'));
const tilePaths = (w) => w.findAll('[data-test="hs-tile"]').map((t) => t.attributes('data-path'));

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  delete window.insight;
});

describe('HotspotsView · Include test files (SCORE-007)', () => {
  it('has an "Include test files" toggle, off by default: the summary is asked without includeTests', async () => {
    const summaryFn = bridge();
    const w = mountView();
    await flushPromises();
    const t = toggle(w);
    expect(t.exists()).toBe(true);
    expect(t.text()).toContain('Include test files');
    expect(t.attributes('aria-pressed')).toBe('false');
    expect(useInsightStore().state.hsTests).toBeFalsy();
    expect(summaryFn).toHaveBeenCalled();
    expect(summaryFn.mock.calls.every(([o]) => !o?.includeTests)).toBe(true);
    expect(rankPaths(w)).toEqual(['src/a.js', 'src/b.js']);
    expect(tilePaths(w)).not.toContain('tests/a.test.js');
    w.unmount();
  });

  it('on, reloads the ranking and the treemap with includeTests: true; off again drops the test files', async () => {
    const summaryFn = bridge();
    const w = mountView();
    await flushPromises();
    await toggle(w).trigger('click');
    await flushPromises();
    expect(summaryFn.mock.calls.at(-1)[0]).toMatchObject({ metric: 'churn_x_complexity', includeTests: true });
    expect(toggle(w).attributes('aria-pressed')).toBe('true');
    expect(rankPaths(w)).toEqual(['src/a.js', 'tests/a.test.js', 'src/b.js']);
    expect(tilePaths(w)).toContain('tests/a.test.js');
    await toggle(w).trigger('click');
    await flushPromises();
    expect(summaryFn.mock.calls.at(-1)[0]?.includeTests).toBeFalsy();
    expect(rankPaths(w)).toEqual(['src/a.js', 'src/b.js']);
    expect(tilePaths(w)).not.toContain('tests/a.test.js');
    w.unmount();
  });

  it('keeps includeTests when the metric changes', async () => {
    const summaryFn = bridge();
    const w = mountView();
    await flushPromises();
    await toggle(w).trigger('click');
    await flushPromises();
    await w.find('[data-test="hs-metric"][data-metric="churn"]').trigger('click');
    await flushPromises();
    expect(summaryFn.mock.calls.at(-1)[0]).toMatchObject({ metric: 'churn', includeTests: true });
    w.unmount();
  });

  it('keeps the toggle while the repository stays open and clears it when another opens', async () => {
    bridge();
    const store = useInsightStore();
    const w = mountView();
    await flushPromises();
    await toggle(w).trigger('click');
    await flushPromises();
    w.unmount();
    // Leaving the screen and coming back (a remount) keeps the toggle.
    const summaryFn = bridge();
    const w2 = mountView();
    await flushPromises();
    expect(summaryFn.mock.calls[0][0]).toMatchObject({ includeTests: true });
    expect(toggle(w2).attributes('aria-pressed')).toBe('true');
    expect(rankPaths(w2)).toContain('tests/a.test.js');
    w2.unmount();
    expect(store.state.hsTests).toBe(true);
    // Repo-keyed: cleared when another repository opens.
    expect(REPO_KEYED_STATE).toContain('hsTests');
  });
});
