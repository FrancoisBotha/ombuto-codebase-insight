// @vitest-environment happy-dom
// Hotspots Ownership (OWNHI-005, epic 4 FR-026): the Ownership metric is
// enabled and ranks/recolours the treemap from hotspots:summary; the
// inspector's Authors, Top owner and Bus factor cells and Top Authors bars come
// from hotspots:file-ownership; without history or blame they show
// "History unavailable" / "—", never zeros.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import { HOTSPOT_VIEW_METRICS, formatMetricValue, resolveHotspotMetric } from '../../../src/renderer/lib/hotspotTreemap.js';

const SHA = 'c0ffee'.padEnd(40, '0');
const HEAD_AT = 1_760_000_000;

// path, loc, complexity, busFactor, topOwnerShare, topOwnerName, authorCount
const FILES = [
  ['src/auth/oauth.js', 500, 30, 1, 0.93, 'Ann Author', 2],
  ['src/core/engine.js', 900, 80, 2, 0.45, 'Bo Builder', 5],
  ['src/ui/panel.js', 300, 10, 3, 0.3, 'Cy Coder', 6],
  ['assets/logo.bin', 50, 0, null, null, null, null],
];

function file([p, loc, cx, bf, share, owner, authors], history) {
  const own = history && bf !== null ? share / bf : null;
  return {
    path: p, modulePath: p.split('/').slice(0, -1).join('/') || '.', language: 'javascript', lines: loc, loc,
    functionCount: 1, complexitySum: cx, complexityMax: cx, churnCommits: history ? 3 : null, churnLines: null,
    firstCommitAt: null, lastCommitAt: null, codeAgeDays: history ? 10 : null, fixCommits: history ? 0 : null,
    authorCount: history ? authors : null, busFactor: history ? bf : null,
    topOwnerName: history ? owner : null, topOwnerShare: history ? share : null,
    isTest: false, isGenerated: false,
    metrics: { churn_x_complexity: history ? 3 * cx : null, churn: history ? 3 : null, complexity: cx, code_age: history ? 10 : null, ownership: own, bug_fixes: history ? 0 : null },
  };
}

function summary(metric = 'churn_x_complexity', { history = true } = {}) {
  const files = FILES.map((r) => file(r, history));
  files.sort((a, b) => (b.metrics[metric] ?? -1) - (a.metrics[metric] ?? -1));
  return { commitSha: SHA, metric, historyAvailable: history, headCommittedAt: HEAD_AT, fixKeywords: ['fix'], files: files.map((f, i) => ({ rank: i + 1, ...f })) };
}

function ownership(p, { history = true } = {}) {
  const row = FILES.find((r) => r[0] === p);
  const base = { commitSha: SHA, path: p, historyAvailable: history, blamed: false, lines: row?.[1] ?? null, authorCount: null, busFactor: null, topOwner: null, authors: [] };
  if (!history || !row || row[3] === null) return base;
  const [, loc, , bf, share, owner, count] = row;
  const rest = 1 - share;
  return {
    ...base, blamed: true, authorCount: count, busFactor: bf,
    topOwner: { name: owner, email: 'top@x.test', share },
    authors: [
      { name: owner, email: 'top@x.test', linesOwned: Math.round(loc * share), share, commitCount: 9 },
      { name: 'Second Person', email: 'two@x.test', linesOwned: Math.round(loc * rest), share: rest, commitCount: 2 },
    ],
  };
}

function bridge(opts = {}) {
  window.insight = {
    hotspots: {
      summary: vi.fn(async (o) => summary(o?.metric, opts)),
      fileTimeline: vi.fn(async () => null),
      fileOwnership: vi.fn(async (p) => ownership(p, opts)),
    },
    history: { status: async () => (opts.history === false ? { commitSha: SHA, available: false, reason: 'shallow', message: null, stageStatus: 'skipped' } : { commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' }) },
  };
  return window.insight;
}

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const cell = (w, k) => w.find(`[data-test="hs-cell"][data-key="${k}"]`);
const tiles = (w) => w.findAll('[data-test="hs-tile"]');

afterEach(() => {
  delete window.insight;
});

describe('Ownership data seam', () => {
  it('fetchFileOwnership and fetchBlameStrip call the bridge and degrade to null without it', async () => {
    await expect(data.fetchFileOwnership('x')).resolves.toBeNull();
    await expect(data.fetchBlameStrip('x')).resolves.toBeNull();
    const api = bridge();
    window.insight.files = { blame: vi.fn(async (p) => ({ path: p, blamed: false, ranges: [] })) };
    const own = await data.fetchFileOwnership('src/auth/oauth.js');
    expect(api.hotspots.fileOwnership).toHaveBeenCalledWith('src/auth/oauth.js', { limit: 5 });
    expect(own.blamed).toBe(true);
    await data.fetchBlameStrip('src/app.js');
    expect(window.insight.files.blame).toHaveBeenCalledWith('src/app.js');
  });
});

describe('Ownership metric', () => {
  it('is an enabled switcher entry keyed to the ownership query metric', () => {
    const m = HOTSPOT_VIEW_METRICS.find((x) => x.id === 'own');
    expect(m.disabled).toBeFalsy();
    expect(m.key).toBe('ownership');
    expect(resolveHotspotMetric('own')).toBe(m);
    expect(formatMetricValue(m, file(FILES[0], true))).toMatch(/93%/);
    expect(formatMetricValue(m, file(FILES[3], true))).toBe('—');
  });

  it('is enabled in the switcher, re-queries by ownership and ranks and recolours the treemap', async () => {
    const api = bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const btn = wrapper.findAll('[data-test="hs-metric"]').find((b) => b.text() === 'Ownership');
    expect(btn.attributes('disabled')).toBeUndefined();
    const before = Object.fromEntries(tiles(wrapper).map((t) => [t.attributes('data-path'), t.attributes('style')]));
    await btn.trigger('click');
    await flushPromises();
    expect(store.state.metric).toBe('own');
    expect(api.hotspots.summary).toHaveBeenLastCalledWith({ metric: 'ownership' });
    expect(wrapper.text()).toContain('colour = Ownership');
    const ranked = wrapper.findAll('[data-test="hs-rank"]').map((r) => r.attributes('data-path'));
    expect(ranked[0]).toBe('src/auth/oauth.js');
    expect(ranked.at(-1)).toBe('assets/logo.bin');
    const after = Object.fromEntries(tiles(wrapper).map((t) => [t.attributes('data-path'), t.attributes('style')]));
    expect(after['src/auth/oauth.js']).not.toBe(before['src/auth/oauth.js']);
    wrapper.unmount();
  });

  it('a deep link to the Ownership metric queries by ownership', async () => {
    const api = bridge();
    const { wrapper } = mountView({ metric: 'own' });
    await flushPromises();
    expect(api.hotspots.summary).toHaveBeenCalledWith({ metric: 'ownership' });
    wrapper.unmount();
  });

  it('is disabled with History unavailable when there is no history', async () => {
    bridge({ history: false });
    const { wrapper } = mountView({ metric: 'own' });
    await flushPromises();
    const btn = wrapper.findAll('[data-test="hs-metric"]').find((b) => b.text() === 'Ownership');
    expect(btn.attributes('disabled')).toBeDefined();
    expect(btn.attributes('title')).toMatch(/History unavailable/);
    wrapper.unmount();
  });
});

describe('Hotspots inspector authors', () => {
  it('shows Authors, Top owner, Bus factor and Top Authors bars for the selected file', async () => {
    const api = bridge();
    const { wrapper } = mountView({ metric: 'own', sel: 'src/auth/oauth.js' });
    await flushPromises();
    expect(api.hotspots.fileOwnership).toHaveBeenCalledWith('src/auth/oauth.js', { limit: 5 });
    expect(cell(wrapper, 'Authors').text()).toContain('2');
    expect(cell(wrapper, 'Top owner').text()).toContain('93%');
    expect(cell(wrapper, 'Top owner').text()).toContain('Ann Author');
    expect(cell(wrapper, 'Bus factor').text()).toContain('1');
    expect(cell(wrapper, 'Bus factor').text()).toContain('at risk');
    const bars = wrapper.findAll('[data-test="hs-author"]');
    expect(bars).toHaveLength(2);
    expect(bars[0].text()).toContain('Ann Author');
    expect(bars[0].text()).toContain('93%');
    expect(bars[0].find('[data-test="hs-author-bar"]').attributes('style')).toMatch(/width: 93%/);
    expect(wrapper.find('[data-test="hs-authors"]').text()).not.toContain('Not analysed yet');
    wrapper.unmount();
  });

  it('reloads the ownership when another tile is selected', async () => {
    const api = bridge();
    const { wrapper } = mountView({ metric: 'own' });
    await flushPromises();
    await tiles(wrapper).find((t) => t.attributes('data-path') === 'src/ui/panel.js').trigger('click');
    await flushPromises();
    expect(api.hotspots.fileOwnership).toHaveBeenLastCalledWith('src/ui/panel.js', { limit: 5 });
    expect(cell(wrapper, 'Bus factor').text()).toContain('3');
    expect(cell(wrapper, 'Top owner').text()).toContain('Cy Coder');
    wrapper.unmount();
  });

  it('shows — (not zeros) for a file that was not blamed', async () => {
    bridge();
    const { wrapper } = mountView({ metric: 'cx', sel: 'assets/logo.bin' });
    await flushPromises();
    for (const k of ['Authors', 'Top owner', 'Bus factor']) {
      expect(cell(wrapper, k).text()).toContain('—');
      expect(cell(wrapper, k).text()).not.toMatch(/\b0\b/);
    }
    expect(wrapper.findAll('[data-test="hs-author"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="hs-authors"]').text()).toContain('—');
    wrapper.unmount();
  });

  it('shows History unavailable for ownership cells and Top Authors without history', async () => {
    bridge({ history: false });
    const { wrapper } = mountView({ sel: 'src/auth/oauth.js' });
    await flushPromises();
    for (const k of ['Authors', 'Top owner', 'Bus factor']) expect(cell(wrapper, k).text()).toContain('History unavailable');
    expect(wrapper.findAll('[data-test="hs-author"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="hs-authors"]').text()).toContain('History unavailable');
    wrapper.unmount();
  });
});
