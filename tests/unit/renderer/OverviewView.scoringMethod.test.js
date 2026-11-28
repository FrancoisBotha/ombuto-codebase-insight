// @vitest-environment happy-dom
// XLAP-027 (epic 41 §3.6, FR-212): Overview marks a health trend across a
// weights_version change "Scoring method changed", and the quality sub-score
// row lists its parts with Anti-patterns in place of smells.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'c0ffee1'.padEnd(40, '0');
const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: OCT10 - 60, analysedAt: OCT10, healthScore: 69 };

const overview = () => ({
  commitSha: SHA, available: true, generatedAt: OCT10 + 86400 * 5, healthScore: 66, tone: { tone: 'yellow', label: 'FAIR' },
  weightsVersion: 'provisional-8', provisional: true,
  summary: { files: 2, loc: 100, languages: [], contributors: 1, activeContributors: 1, commits: 3, firstCommitAt: OCT10, ageDays: 40 },
  subscores: [
    {
      key: 'quality', label: 'Quality', status: 'analysed', score: 70, tone: 'yellow',
      detail: { parts: { duplication: 90, dead_code: 80, antipatterns: 75, docs_todo: 100, tests: 50 }, part_weights: {} },
    },
  ],
});

const healthTrend = (boundaries) => ({
  commitSha: SHA, hasTrend: true, previous: PREV,
  comparability: { comparable: boundaries.length === 0, boundaries },
  health: { current: 66, previous: 69, delta: boundaries.length ? null : -3, direction: null, comparable: boundaries.length === 0 },
  subscores: [],
});

const WEIGHTS = [{ kind: 'weights', previous: 'provisional-7', current: 'provisional-8', reason: 'The health score formula changed.' }];

function bridge(boundaries) {
  window.insight = {
    explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })), generate: vi.fn() },
    overview: {
      summary: vi.fn(async () => overview()),
      risks: vi.fn(async () => ({ commitSha: SHA, risks: [] })),
      topHotspots: vi.fn(async () => ({ commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
    },
    trends: {
      health: vi.fn(async () => healthTrend(boundaries)),
      risks: vi.fn(async () => ({ commitSha: SHA, hasTrend: true, previous: PREV, newRisks: [], resolvedRisks: [], counts: { new: {}, resolved: {} } })),
    },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
  };
}

async function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  useInsightStore();
  await flushPromises();
  return wrapper;
}

describe('OverviewView scoring method marker and quality parts (XLAP-027)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('marks the trend "Scoring method changed" when weights_version changed', async () => {
    bridge(WEIGHTS);
    const w = await mountView();
    const marks = w.findAll('[data-test="ov-scoring-method-changed"]');
    expect(marks.length).toBeGreaterThan(0);
    expect(marks[0].text()).toBe('Scoring method changed');
    expect(marks[0].attributes('title')).toContain('provisional-7 → provisional-8');
  });

  it('has no marker without a weights change', async () => {
    bridge([]);
    const w = await mountView();
    expect(w.find('[data-test="ov-scoring-method-changed"]').exists()).toBe(false);
  });

  it('the quality row lists its parts with Anti-patterns, not smells', async () => {
    bridge([]);
    const w = await mountView();
    const parts = w.find('[data-test="ov-subscore-parts"]');
    expect(parts.exists()).toBe(true);
    expect(parts.text()).toContain('Anti-patterns 75');
    expect(parts.text()).not.toMatch(/smell/i);
  });
});
