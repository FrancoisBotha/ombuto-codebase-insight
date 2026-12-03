// @vitest-environment happy-dom
// OVHS-007 (epic 5 FR-150): Overview when single-owner risks are not counted
// for the snapshot (overview.ownershipRisks.counted false, from
// report_snapshot.ownership_risks). The "Ownership / bus factor" row reads
// "Off for this repo" and opens Repository Settings; Key Risks and its
// counts hold no single-owner risks; the health score tooltip says the
// ownership sub-score is not counted. The health score trend marks a
// snapshot pair whose ownership_risks differ (a marker with a tooltip).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const SHA = 'c0ffee1'.padEnd(40, '0');
const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: OCT10 - 60, analysedAt: OCT10, healthScore: 60 };
const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: SHA, branch: 'main' };

function overview({ counted }) {
  return {
    commitSha: SHA, available: true, generatedAt: OCT10 + 86400, healthScore: 72, tone: { tone: 'yellow', label: 'FAIR' },
    weightsVersion: 'provisional-1', provisional: true,
    summary: { files: 2, loc: 100, languages: [], contributors: 1, activeContributors: 1, commits: 3, firstCommitAt: OCT10, ageDays: 40 },
    subscores: [
      { key: 'complexity', label: 'Complexity', status: 'analysed', score: 74, tone: 'green' },
      counted
        ? { key: 'ownership', label: 'Ownership / bus factor', status: 'analysed', score: 30, tone: 'red' }
        : { key: 'ownership', label: 'Ownership / bus factor', status: 'not_analysed', score: null, tone: 'neutral' },
    ],
    ownershipRisks: {
      counted, setting: 'auto', fromAuto: true, pending: false, authorCount: counted ? 3 : 1,
      reason: counted ? 'Counted automatically: 3 authors in the analysed history.' : 'Off for this repo automatically: only one author in the analysed history, so every file has a single owner.',
    },
  };
}

const RISKS = [
  { rank: 1, category: 'complexity', severity: 'critical', level: 'critical', title: 'Complex code in src/a.js', detail: 'cc 40', targetKind: 'file', targetRef: 'src/a.js' },
  { rank: 2, category: 'ownership', severity: 'high', level: 'warning', title: 'Single owner for src/b.js', detail: 'Ada wrote 95%', targetKind: 'file', targetRef: 'src/b.js' },
];

function trend({ changed }) {
  return {
    commitSha: SHA, hasTrend: true, previous: PREV,
    health: { current: 72, previous: 60, delta: 12, direction: 'up' },
    subscores: [],
    ownershipRisks: changed ? { current: false, previous: true, changed: true } : { current: false, previous: false, changed: false },
  };
}

function bridge({ counted = false, risks = RISKS, changed = false } = {}) {
  window.insight = {
    explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })), generate: vi.fn() },
    overview: {
      summary: vi.fn(async () => overview({ counted })),
      risks: vi.fn(async () => ({ commitSha: SHA, risks })),
      topHotspots: vi.fn(async () => ({ commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
    },
    trends: {
      health: vi.fn(async () => trend({ changed })),
      risks: vi.fn(async () => ({ commitSha: SHA, hasTrend: true, previous: PREV, newRisks: [], resolvedRisks: [], counts: { new: {}, resolved: {} } })),
    },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
  };
  return window.insight;
}

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useRepoStore().repo = ALPHA;
  const store = useInsightStore();
  store.go('overview');
  const wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const t = (w, name) => w.find(`[data-test="ov-${name}"]`);
describe('Overview when single-owner risks are off (OVHS-007)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('Key Risks and its counts contain no single-owner risks', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const panel = t(wrapper, 'risks');
    const titles = panel.findAll('[data-test="ov-risk"]').map((r) => r.text());
    expect(titles).toHaveLength(1);
    expect(titles[0]).toContain('Complex code in src/a.js');
    expect(panel.text()).not.toContain('Single owner');
    expect(panel.text()).toContain('1 critical · 0 warning · 0 info');
    wrapper.unmount();
  });

  it('when counted, Key Risks lists the single-owner risk', async () => {
    bridge({ counted: true });
    const { wrapper } = mountView();
    await flushPromises();
    expect(t(wrapper, 'risks').text()).toContain('Single owner for src/b.js');
    expect(t(wrapper, 'risks').text()).toContain('1 critical · 1 warning · 0 info');
    wrapper.unmount();
  });

  it('shows no Ownership / bus factor row or score trend marker (the Health Score panel is gone)', async () => {
    bridge({ changed: true });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="ov-subscore"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="ov-subscore-off-link"]').exists()).toBe(false);
    expect(t(wrapper, 'score-trend-marker').exists()).toBe(false);
    wrapper.unmount();
  });
});
