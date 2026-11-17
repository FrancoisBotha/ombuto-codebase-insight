// @vitest-environment happy-dom
// Hotspots without git history (HSPOT-005, FR-023): the screen and the
// inspector's change timeline say "History unavailable" with the reason, and
// the ranking falls back to complexity only (history metrics can't be picked).
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { SHALLOW_REASON } from '../../../src/worker/stages/extractHistory.js';

const SHA = 'a'.repeat(40);
const OK = { commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' };
const SHALLOW = { commitSha: SHA, available: false, reason: 'shallow', message: SHALLOW_REASON, stageStatus: 'skipped' };
const HEAD_AT = 1_760_000_000;
const WEEK = 7 * 86_400;

// path, loc, churn, complexity
const ROWS = [
  ['src/a/alpha.js', 300, 30, 5],
  ['src/b/beta.js', 200, 2, 50],
  ['lib/gamma.js', 100, 10, 20],
];

function hotspotFile([p, loc, churn, cx], history) {
  return {
    path: p, modulePath: p.split('/').slice(0, -1).join('/'), language: 'javascript', lines: loc, loc,
    functionCount: 2, complexitySum: cx, complexityMax: cx,
    churnCommits: history ? churn : null, churnLines: history ? churn * 10 : null,
    firstCommitAt: null, lastCommitAt: null, codeAgeDays: history ? 10 : null, fixCommits: history ? 1 : null,
    isTest: false, isGenerated: false,
    metrics: {
      churn_x_complexity: history ? churn * cx : null, churn: history ? churn : null, complexity: cx,
      code_age: history ? 10 : null, bug_fixes: history ? 1 : null,
    },
  };
}

// Mirrors hotspots:summary: without history every history metric is null.
function summary(metric, history) {
  const files = ROWS.map((r) => hotspotFile(r, history));
  files.sort((a, b) => (b.metrics[metric] ?? -1) - (a.metrics[metric] ?? -1) || a.path.localeCompare(b.path));
  return {
    commitSha: SHA, metric, historyAvailable: history, headCommittedAt: HEAD_AT, fixKeywords: ['fix'],
    files: files.map((f, i) => ({ rank: i + 1, ...f })),
  };
}

function timeline(p, history) {
  const row = ROWS.find((r) => r[0] === p);
  if (!row) return null;
  const f = hotspotFile(row, history);
  return {
    commitSha: SHA, ...f, historyAvailable: history, headCommittedAt: HEAD_AT,
    fixRatio: history ? 0.1 : null,
    timeline: history
      ? Array.from({ length: 26 }, (_, i) => ({ weekStart: HEAD_AT - (26 - i) * WEEK, weekEnd: HEAD_AT - (25 - i) * WEEK, commits: i % 3 }))
      : null,
  };
}

let summaryCalls = [];

function mountView(status, state = {}, { statusBridge = true } = {}) {
  summaryCalls = [];
  if (status !== undefined) {
    const history = status.available;
    window.insight = {
      ...(statusBridge ? { history: { status: async () => status } } : {}),
      hotspots: {
        summary: async (o) => {
          summaryCalls.push(o?.metric);
          return summary(o?.metric, history);
        },
        fileTimeline: async (p) => timeline(p, history),
      },
    };
  }
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const metricButton = (w, label) => w.findAll('[data-metric]').find((b) => b.text() === label);

describe('HotspotsView · history unavailable', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows "History unavailable" with the reason on the screen and in the inspector timeline', async () => {
    const { wrapper } = mountView(SHALLOW);
    await flushPromises();
    const notice = wrapper.find('[data-hotspots-history]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain('History unavailable');
    expect(notice.text()).toContain('shallow clone');
    expect(notice.text()).toMatch(/complexity only/i);

    const timeline = wrapper.find('[data-timeline]');
    expect(timeline.find('[data-history-unavailable]').exists()).toBe(true);
    expect(timeline.text()).toContain('History unavailable');
    expect(timeline.findAll('[data-week]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('falls back to complexity-only ranking and disables history metrics', async () => {
    const { wrapper, store } = mountView(SHALLOW, { metric: 'churn' });
    await flushPromises();
    expect(wrapper.text()).toContain('colour = Complexity');
    expect(metricButton(wrapper, 'Complexity').attributes('disabled')).toBeUndefined();
    for (const label of ['Churn × Complexity', 'Churn', 'Code Age', 'Bug Fixes']) {
      expect(metricButton(wrapper, label).attributes('disabled')).toBeDefined();
    }
    // Ranked by complexity (descending), not alphabetically by path.
    expect(summaryCalls.every((m) => m === 'complexity')).toBe(true);
    const ranked = wrapper.findAll('[data-test="hs-rank"]').map((r) => r.attributes('data-path'));
    expect(ranked).toEqual(['src/b/beta.js', 'lib/gamma.js', 'src/a/alpha.js']);
    await metricButton(wrapper, 'Churn × Complexity').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('colour = Complexity');
    expect(store.state.metric).toBe('churn');
    wrapper.unmount();
  });

  it('is unchanged when history is available', async () => {
    const { wrapper } = mountView(OK);
    await flushPromises();
    expect(wrapper.find('[data-hotspots-history]').exists()).toBe(false);
    expect(wrapper.find('[data-timeline] [data-history-unavailable]').exists()).toBe(false);
    expect(wrapper.findAll('[data-week]')).toHaveLength(26);
    expect(wrapper.text()).toContain('colour = Churn × Complexity');
    wrapper.unmount();
  });

  it('falls back to complexity when the summary reports no history even without a status bridge', async () => {
    const { wrapper } = mountView(SHALLOW, {}, { statusBridge: false });
    await flushPromises();
    expect(wrapper.text()).toContain('colour = Complexity');
    expect(wrapper.find('[data-hotspots-history]').exists()).toBe(true);
    expect(summaryCalls.at(-1)).toBe('complexity');
    expect(metricButton(wrapper, 'Churn').attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('does not claim history is unavailable when the status is unknown (no bridge)', async () => {
    const { wrapper } = mountView(undefined);
    await flushPromises();
    expect(wrapper.find('[data-hotspots-history]').exists()).toBe(false);
    wrapper.unmount();
  });
});
