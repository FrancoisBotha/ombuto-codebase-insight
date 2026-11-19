// @vitest-environment happy-dom
// TREND-007 (epic 14 FR-092): the Hotspots and Commit History period selects
// are bound to the analysed history window (history:status historySince =
// raw_snapshot.history_since). Periods older than the window are disabled; a
// chosen period re-queries with its `since`.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import HistoryView from '../../../src/renderer/views/HistoryView.vue';
import { historyWindowStart } from '../../../src/shared/history/historyWindow.js';

const SHA = 'f00dbee'.padEnd(40, '0');
const HEAD_AT = Date.UTC(2026, 9, 15, 12) / 1000;
const SIX_MONTHS = historyWindowStart(HEAD_AT, 6);

const status = (historySince) => ({ commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done', historySince, headCommittedAt: HEAD_AT });

function hotspotSummary(o = {}) {
  const f = {
    path: 'src/a.js', modulePath: 'src', language: 'javascript', lines: 10, loc: 10, functionCount: 1, complexitySum: 3, complexityMax: 3,
    churnCommits: o.since ? 1 : 5, churnLines: 10, firstCommitAt: HEAD_AT - 100, lastCommitAt: HEAD_AT - 10, codeAgeDays: 0, fixCommits: 0,
    isTest: false, isGenerated: false, metrics: { churn_x_complexity: 1, churn: 5, complexity: 3, code_age: 0, bug_fixes: 0 },
  };
  return { commitSha: SHA, metric: o.metric ?? 'churn_x_complexity', historyAvailable: true, headCommittedAt: HEAD_AT, since: o.since ?? null, fixKeywords: [], files: [{ rank: 1, ...f }] };
}

function bridge(historySince) {
  const commits = vi.fn(async (o = {}) => ({ commitSha: SHA, historyAvailable: true, firstParent: false, offset: 0, limit: 100, total: 0, hasMore: false, commits: [] }));
  window.insight = {
    explanations: { get: async () => ({ ok: true, explanation: null }) },
    hotspots: { summary: vi.fn(async (o) => hotspotSummary(o)), fileTimeline: vi.fn(async () => null) },
    history: {
      status: vi.fn(async () => status(historySince)),
      stats: async () => null,
      heatmap: async () => null,
      insights: async () => null,
      commits,
      commit: async () => null,
    },
  };
  return window.insight;
}

function mountView(component) {
  return mount(component, { global: { plugins: [createPinia()], directives: { hover: {} }, stubs: { Teleport: true } } });
}

const periodSelect = (w) => w.find('[data-period-select]');
const optionState = (sel) => Object.fromEntries(sel.findAll('option').map((o) => [o.attributes('value'), o.attributes('disabled') !== undefined]));

afterEach(() => {
  delete window.insight;
});

describe.each([
  ['Hotspots', HotspotsView],
  ['Commit History', HistoryView],
])('%s period select (TREND-007)', (_name, View) => {
  it('is enabled and offers every period with full history', async () => {
    bridge(null);
    const w = mountView(View);
    await flushPromises();
    const sel = periodSelect(w);
    expect(sel.exists()).toBe(true);
    expect(sel.attributes('disabled')).toBeUndefined();
    expect(optionState(sel)).toEqual({ all: false, 24: false, 12: false, 6: false, 3: false });
    expect(sel.element.value).toBe('all');
    w.unmount();
  });

  it('disables periods older than raw_snapshot.history_since', async () => {
    bridge(SIX_MONTHS);
    const w = mountView(View);
    await flushPromises();
    const sel = periodSelect(w);
    expect(optionState(sel)).toEqual({ all: false, 24: true, 12: true, 6: false, 3: false });
    expect(sel.find('option[value="all"]').text()).toMatch(/^Since /);
    w.unmount();
  });
});

describe('period selects re-query with the period start', () => {
  it('Hotspots re-ranks with since', async () => {
    const api = bridge(null);
    const w = mountView(HotspotsView);
    await flushPromises();
    expect(api.hotspots.summary).toHaveBeenLastCalledWith({ metric: 'churn_x_complexity' });
    await periodSelect(w).setValue('3');
    await flushPromises();
    expect(api.hotspots.summary).toHaveBeenLastCalledWith({ metric: 'churn_x_complexity', since: historyWindowStart(HEAD_AT, 3) });
    expect(w.text()).toContain('last 3 months');
    w.unmount();
  });

  it('Commit History reloads the commit list with since', async () => {
    const api = bridge(null);
    const w = mountView(HistoryView);
    await flushPromises();
    expect(api.history.commits.mock.calls.at(-1)[0]).not.toHaveProperty('since');
    await periodSelect(w).setValue('6');
    await flushPromises();
    expect(api.history.commits.mock.calls.at(-1)[0]).toMatchObject({ offset: 0, since: SIX_MONTHS });
    w.unmount();
  });
});
