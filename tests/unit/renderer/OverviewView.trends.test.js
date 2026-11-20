// @vitest-environment happy-dom
// Overview trends versus the previous snapshot (epic 14 FR-089, TREND-006):
// "▼/▲ n since <date>" on the health score and each sub-score, green when
// better and red when worse; the trend card's first-snapshot note (no
// back-fill); and the new and resolved risks.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { tipFor, tipIds } from './metricTipAssertions.js';

const SHA = 'c0ffee1'.padEnd(40, '0');
const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: OCT10 - 60, analysedAt: OCT10, healthScore: 69 };

function overview() {
  return {
    commitSha: SHA, available: true, generatedAt: OCT10 + 86400 * 5, healthScore: 66, tone: { tone: 'yellow', label: 'FAIR' },
    weightsVersion: 'provisional-1', provisional: true,
    summary: { files: 2, loc: 100, languages: [], contributors: 1, activeContributors: 1, commits: 3, firstCommitAt: OCT10, ageDays: 40 },
    subscores: [
      { key: 'maintainability', label: 'Maintainability', status: 'analysed', score: 74, tone: 'green' },
      { key: 'knowledge_spread', label: 'Knowledge spread', status: 'analysed', score: 58, tone: 'yellow' },
      { key: 'test_coverage', label: 'Test coverage', status: 'not_analysed', score: null, tone: 'neutral' },
    ],
  };
}

const risk = (rank, level, title, targetRef = `src/f${rank}.js`) => ({
  rank, category: 'complexity', severity: level, level, title, detail: `detail ${rank}`, targetKind: 'file', targetRef,
});

const HEALTH_TREND = {
  commitSha: SHA, hasTrend: true, previous: PREV,
  health: { current: 66, previous: 69, delta: -3, direction: 'down' },
  subscores: [
    { key: 'maintainability', label: 'Maintainability', current: 74, previous: 70, delta: 4, direction: 'up' },
    { key: 'knowledge_spread', label: 'Knowledge spread', current: 58, previous: 61, delta: -3, direction: 'down' },
  ],
};

const RISK_CHANGES = {
  commitSha: SHA, hasTrend: true, previous: PREV,
  newRisks: [risk(1, 'critical', 'Complex code in src/f1.js')],
  resolvedRisks: [risk(5, 'warning', 'Single owner for src/old.js', 'src/old.js'), risk(6, 'info', 'Duplicated block')],
  counts: { new: { critical: 1, warning: 0, info: 0, total: 1 }, resolved: { critical: 0, warning: 1, info: 1, total: 2 } },
};

const NO_TREND_HEALTH = { commitSha: SHA, hasTrend: false, previous: null, health: null, subscores: [] };
const NO_TREND_RISKS = { commitSha: SHA, hasTrend: false, previous: null, newRisks: [], resolvedRisks: [], counts: { new: {}, resolved: {} } };

function bridge({ trend = true } = {}) {
  window.insight = {
    explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })), generate: vi.fn() },
    overview: {
      summary: vi.fn(async () => overview()),
      risks: vi.fn(async () => ({ commitSha: SHA, risks: [risk(1, 'critical', 'Complex code in src/f1.js')] })),
      topHotspots: vi.fn(async () => ({ commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
    },
    trends: {
      health: vi.fn(async () => (trend ? HEALTH_TREND : NO_TREND_HEALTH)),
      risks: vi.fn(async () => (trend ? RISK_CHANGES : NO_TREND_RISKS)),
    },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
  };
  return window.insight;
}

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store: useInsightStore() };
}

const t = (w, name) => w.find(`[data-test="ov-${name}"]`);

describe('OverviewView trends (TREND-006)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows "▼ n since <date>" on the health score, red when worse', async () => {
    const api = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(api.trends.health).toHaveBeenCalled();
    const badge = t(wrapper, 'score-trend');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toBe('▼ 3 since 10 Oct');
    expect(badge.attributes('data-tone')).toBe('worse');
    expect(badge.attributes('style')).toContain('var(--om-danger)');
    wrapper.unmount();
  });

  it('shows a trend on each sub-score, green when better and red when worse', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const rows = wrapper.findAll('[data-test="ov-subscore"]');
    const trendOf = (label) => rows.find((r) => r.text().includes(label)).find('[data-test="ov-subscore-trend"]');
    const up = trendOf('Maintainability');
    expect(up.text()).toBe('▲ 4 since 10 Oct');
    expect(up.attributes('data-tone')).toBe('better');
    expect(up.attributes('style')).toContain('var(--om-success)');
    const down = trendOf('Knowledge spread');
    expect(down.text()).toBe('▼ 3 since 10 Oct');
    expect(down.attributes('data-tone')).toBe('worse');
    // A sub-score with no delta shows no trend.
    expect(trendOf('Test coverage').exists()).toBe(false);
    wrapper.unmount();
  });

  it('lists new and resolved risks versus the previous snapshot', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const card = t(wrapper, 'trend');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain('1 new · 2 resolved since 10 Oct');
    const added = card.findAll('[data-test="ov-new-risk"]');
    expect(added).toHaveLength(1);
    expect(added[0].text()).toContain('Complex code in src/f1.js');
    const resolved = card.findAll('[data-test="ov-resolved-risk"]');
    expect(resolved.map((r) => r.text())).toEqual([
      expect.stringContaining('Single owner for src/old.js'),
      expect.stringContaining('Duplicated block'),
    ]);
    // A new risk opens its target like a Key Risk does.
    await added[0].trigger('click');
    expect(store.scr).toBe('file');
    wrapper.unmount();
  });

  it('with only one snapshot, the trend card says trends start from the first analysed snapshot', async () => {
    bridge({ trend: false });
    const { wrapper } = mountView();
    await flushPromises();
    const card = t(wrapper, 'trend');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain('Trends start from the first analysed snapshot');
    expect(card.text()).toContain('not back-filled');
    expect(card.findAll('[data-test="ov-new-risk"]')).toHaveLength(0);
    expect(t(wrapper, 'score-trend').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="ov-subscore-trend"]')).toHaveLength(0);
    wrapper.unmount();
  });
});

// HELP-004 (FR-148): the "since <date>" deltas explain themselves with the
// glossary's trend_delta entry instead of a native title.
describe('OverviewView trend tooltips (HELP-004)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('wraps the health score and sub-score deltas in trend_delta MetricTips', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const deltas = [t(wrapper, 'score-trend'), ...wrapper.findAll('[data-test="ov-subscore-trend"]')];
    expect(deltas.length).toBeGreaterThan(1);
    for (const d of deltas) {
      expect(d.attributes('title')).toBeUndefined();
      expect(tipFor(wrapper, d)?.props('metric')).toBe('trend_delta');
    }
    expect(tipIds(wrapper)).toContain('trend_delta');
    wrapper.unmount();
  });
});
