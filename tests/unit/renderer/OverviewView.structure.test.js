// @vitest-environment happy-dom
// Overview structure signals (MODST-008, epic 6 FR-041 UI): the Cycles stat
// shows the real metric_cycle count from overview:summary, and the structure
// risks (import cycles, hidden coupling) appear in the Key Risks list with
// deep links. "No cycles" renders cleanly as 0.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { summaryCells, riskLink } from '../../../src/renderer/lib/overviewModel.js';

const SHA = 'c0ffee1'.padEnd(40, '0');

function overview({ cycles = 2, structure = 'analysed' } = {}) {
  return {
    commitSha: SHA, available: true, generatedAt: 1_760_000_100, healthScore: 66, tone: { tone: 'yellow', label: 'FAIR' },
    weightsVersion: 'provisional-1', provisional: true,
    summary: {
      files: 42, loc: 12345, languages: [], contributors: 9, activeContributors: 4, commits: 321,
      firstCommitAt: Date.UTC(2023, 2, 5) / 1000, headCommittedAt: 1_760_000_000, ageDays: 950, cycles,
    },
    subscores: [
      { key: 'maintainability', label: 'Maintainability', status: 'analysed', score: 74, weight: 0.5, tone: 'green', detail: null },
      { key: 'structure', label: 'Structure', status: structure, score: structure === 'analysed' ? 80 : null, weight: null, tone: 'green', detail: null },
    ],
  };
}

const RISKS = [
  { rank: 1, category: 'structure', severity: 'high', level: 'warning', title: 'Import cycle between src/a, src/b and src/c', detail: '3 modules depend on each other', targetKind: 'cycle', targetRef: '1' },
  { rank: 2, category: 'structure', severity: 'medium', level: 'warning', title: 'Hidden coupling: src/x.js and src/y.js', detail: 'Changed together in 6 commits', targetKind: 'file', targetRef: 'src/x.js' },
];

function bridge(opts = {}) {
  window.insight = {
    overview: {
      summary: vi.fn(async () => overview(opts)),
      risks: vi.fn(async () => ({ commitSha: SHA, risks: opts.risks ?? RISKS })),
      topHotspots: vi.fn(async () => ({ commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
    },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
  };
}

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store: useInsightStore() };
}

const cyclesCell = (w) => w.findAll('[data-test="ov-cell"]').find((c) => c.text().includes('Cycles'));

afterEach(() => {
  delete window.insight;
});

describe('overviewModel structure', () => {
  it('shows the real cycle count when the summary carries it', () => {
    const by = (cells) => Object.fromEntries(cells.map((c) => [c.k, c]));
    expect(by(summaryCells({ cycles: 3 })).Cycles).toMatchObject({ v: '3' });
    expect(by(summaryCells({ cycles: 3 })).Cycles.na).toBeFalsy();
    expect(by(summaryCells({ cycles: 0 })).Cycles).toMatchObject({ v: '0', sub: 'no import cycles' });
    expect(by(summaryCells({ cycles: 1 })).Cycles.sub).toMatch(/import cycle/);
    expect(by(summaryCells({})).Cycles).toMatchObject({ v: 'Not analysed', na: true });
    expect(by(summaryCells({ cycles: 0 }, { structureAnalysed: false })).Cycles).toMatchObject({ v: 'Not analysed', na: true });
  });

  it('deep-links cycle risks to the Architecture module graph and hidden coupling to Hotspots', () => {
    expect(riskLink({ category: 'structure', targetKind: 'cycle', targetRef: '1' }))
      .toEqual({ id: 'architecture', extra: { arch: 'module', cycles: true } });
    expect(riskLink({ category: 'structure', targetKind: 'file', targetRef: 'src/x.js' }))
      .toEqual({ id: 'hotspots', extra: { sel: 'src/x.js', explain: 'idle' } });
  });
});

describe('OverviewView structure', () => {
  it('shows the real cycle count in the Cycles stat (AC4)', async () => {
    bridge({ cycles: 2 });
    const { wrapper } = mountView();
    await flushPromises();
    expect(cyclesCell(wrapper).text()).toContain('2');
    expect(cyclesCell(wrapper).text()).not.toContain('Not analysed');
    wrapper.unmount();
  });

  it('shows 0 cleanly when there are no cycles, and Not analysed before structure is analysed (AC5)', async () => {
    bridge({ cycles: 0, risks: [] });
    let { wrapper } = mountView();
    await flushPromises();
    expect(cyclesCell(wrapper).text()).toContain('0');
    expect(cyclesCell(wrapper).text()).toContain('no import cycles');
    wrapper.unmount();
    bridge({ cycles: 0, structure: 'not_analysed' });
    ({ wrapper } = mountView());
    await flushPromises();
    expect(cyclesCell(wrapper).text()).toContain('Not analysed');
    wrapper.unmount();
  });

  it('lists structure risks in Key Risks with deep links (AC4)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const rows = wrapper.findAll('[data-test="ov-risk"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('Import cycle between src/a, src/b and src/c');
    expect(rows[1].text()).toContain('Hidden coupling');
    await rows[0].trigger('click');
    expect(store.state.screen).toBe('architecture');
    expect(store.state.arch).toBe('module');
    await rows[1].trigger('click');
    expect(store.state.screen).toBe('hotspots');
    expect(store.state.sel).toBe('src/x.js');
    wrapper.unmount();
  });
});
