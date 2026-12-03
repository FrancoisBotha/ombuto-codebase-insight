// @vitest-environment happy-dom
// OVHS-008 (epic 5 FR-194): the Overview card order. Under the summary strip
// the Hotspot Map takes a full row (the Health card is no longer shown); Top
// Hotspots and Key Risks sit in the row below; then Since Last Snapshot and a
// full-width Recent Activity.
// The map is laid out for its measured tile area (ResizeObserver, stubbed here).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('../../../src/renderer/lib/hotspotTreemap.js', async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, buildHotspotTreemap: vi.fn(mod.buildHotspotTreemap) };
});

import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { buildHotspotTreemap } from '../../../src/renderer/lib/hotspotTreemap.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'c0ffee1'.padEnd(40, '0');

function overview(available = true) {
  return {
    commitSha: SHA, available, generatedAt: available ? 1_760_000_100 : null, healthScore: available ? 66 : null,
    tone: { tone: 'yellow', label: 'FAIR' }, weightsVersion: 'provisional-1', provisional: true,
    summary: available ? { files: 3, loc: 600, languages: [], contributors: 1, activeContributors: 1, commits: 5, firstCommitAt: 1_700_000_000, headCommittedAt: 1_760_000_000, ageDays: 10 } : null,
    subscores: [{ key: 'complexity', label: 'Complexity', status: 'analysed', score: 70, weight: 1, tone: 'green', detail: null }],
  };
}

const HOT = ['src/core/engine.js', 'src/core/parser.js', 'lib/helpers.js'];
const topHotspots = (empty) => {
  const rows = empty ? [] : HOT.map((p, i) => ({ rank: i + 1, path: p, modulePath: p.split('/').slice(0, -1).join('/'), language: 'javascript', loc: 300 - i * 50, score: 1 - i * 0.3, reason: `reason ${i}` }));
  return { commitSha: SHA, total: rows.length, hotspots: rows, treemap: rows };
};

function bridge({ available = true, empty = false, running = false } = {}) {
  window.insight = {
    explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })), generate: vi.fn() },
    overview: {
      summary: vi.fn(async () => overview(available)),
      risks: vi.fn(async () => ({ commitSha: SHA, risks: empty ? [] : [{ rank: 1, category: 'complexity', severity: 'critical', level: 'critical', title: 'Complex code', detail: 'cc 40', targetKind: 'file', targetRef: HOT[0] }] })),
      topHotspots: vi.fn(async () => topHotspots(empty)),
    },
    run: { status: vi.fn(async () => (running ? { status: 'running', stages: [] } : null)), onEvent: vi.fn(() => () => {}) },
  };
}

// ResizeObserver stub: records each observer so a test can report a size.
let observers = [];
class FakeResizeObserver {
  constructor(cb) {
    this.cb = cb;
    this.targets = [];
    this.disconnected = false;
    observers.push(this);
  }
  observe(el) { this.targets.push(el); }
  unobserve() {}
  disconnect() { this.disconnected = true; }
  fire(width, height) {
    this.cb(this.targets.map((target) => ({ target, contentRect: { width, height } })), this);
  }
}

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store: useInsightStore() };
}

const panel = (w, name) => w.find(`[data-test="ov-${name}"]`);
const before = (a, b) => Boolean(a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING);
const mapObserver = (wrapper) => observers.find((o) => o.targets.includes(panel(wrapper, 'treemap').element));
const lastSize = () => {
  const { W, H } = buildHotspotTreemap.mock.calls.at(-1)[0];
  return [W, H];
};

describe('OverviewView layout (OVHS-008)', () => {
  beforeEach(() => {
    observers = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    buildHotspotTreemap.mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.insight;
  });

  it('puts the Hotspot Map on a full row under the summary strip, ahead of Top Hotspots and Key Risks, with no Health card (AC1, AC3, AC4)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(panel(wrapper, 'health').exists()).toBe(false);
    const [summary, map, hot, risks, trend, activity] = ['summary', 'map', 'hotspots', 'risks', 'trend', 'activity'].map((n) => panel(wrapper, n));
    for (const p of [summary, map, hot, risks, trend, activity]) expect(p.exists()).toBe(true);
    // The map card holds the tile area and is alone in its row.
    expect(map.find('[data-test="ov-treemap"]').exists()).toBe(true);
    expect(map.element.parentElement.children).toHaveLength(1);
    // Top Hotspots and Key Risks share the next row.
    expect(hot.element.parentElement).toBe(risks.element.parentElement);
    expect(hot.element.parentElement).not.toBe(map.element.parentElement);
    // Order top to bottom.
    const order = [summary, map, hot, risks, trend, activity];
    for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i])).toBe(true);
    expect(before(panel(wrapper, 'treemap'), hot)).toBe(true);
    // Rows: the summary, the map row, the two-column row, the trend card and Recent Activity at full width.
    const content = summary.element.parentElement;
    const rowOf = (p) => [...content.children].find((c) => c === p.element || c.contains(p.element));
    expect(rowOf(map)).toBe(map.element.parentElement);
    expect(rowOf(map).style.gridTemplateColumns).toBe('');
    expect(rowOf(hot).style.gridTemplateColumns).toBe('minmax(0,1.25fr) minmax(0,1fr)');
    expect(rowOf(trend)).toBe(trend.element);
    expect(rowOf(activity)).toBe(activity.element);
    expect(rowOf(trend).nextElementSibling).toBe(rowOf(activity));
    wrapper.unmount();
  });

  it('keeps the map title, legend and click behaviour and adds Open Hotspots → (AC2)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const map = panel(wrapper, 'map');
    expect(map.text()).toContain('Hotspot Map · Churn × Complexity');
    expect(map.text()).toContain('low');
    expect(map.text()).toContain('high');
    // The tile area fills the card: min 300px.
    expect(panel(wrapper, 'treemap').element.style.minHeight).toBe('300px');
    const link = panel(wrapper, 'map-open');
    expect(link.text()).toBe('Open Hotspots →');
    await link.trigger('click');
    expect(store.state.screen).toBe('hotspots');
    store.setState({ screen: 'overview' });
    const tiles = panel(wrapper, 'treemap').findAll('[data-test="ov-tile"]');
    expect(tiles).toHaveLength(3);
    await tiles[1].trigger('click');
    expect(store.state.sel).toBe('src/core/parser.js');
    expect(store.state.screen).toBe('hotspots');
    wrapper.unmount();
  });

  it("renames Top Hotspots' link to Open Hotspots → and keeps the empty states (AC2, AC3)", async () => {
    bridge({ empty: true });
    const { wrapper, store } = mountView();
    await flushPromises();
    const hot = panel(wrapper, 'hotspots');
    expect(wrapper.text()).not.toContain('Open treemap');
    const link = hot.findAll('a').find((a) => a.text() === 'Open Hotspots →');
    expect(link).toBeTruthy();
    expect(hot.text()).toContain('No hotspots ranked for this commit.');
    expect(panel(wrapper, 'risks').text()).toContain('No risks found for this commit.');
    expect(panel(wrapper, 'map').text()).toContain('No hotspots to map.');
    await link.trigger('click');
    expect(store.state.screen).toBe('hotspots');
    wrapper.unmount();
  });

  it('lays the treemap out for the measured tile area and re-lays it out only on a real size change (AC5)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const ro = mapObserver(wrapper);
    expect(ro).toBeTruthy();
    ro.fire(640, 360);
    await flushPromises();
    expect(lastSize()).toEqual([640, 360]);
    const calls = buildHotspotTreemap.mock.calls.length;
    // A jitter of a pixel or two does not re-lay out the tiles (no resize loop).
    ro.fire(641, 362);
    await flushPromises();
    expect(buildHotspotTreemap.mock.calls.length).toBe(calls);
    // A window resize does.
    ro.fire(900, 420);
    await flushPromises();
    expect(lastSize()).toEqual([900, 420]);
    // Tiles are absolutely placed inside a tile area that takes its height from the row.
    const area = panel(wrapper, 'treemap').element;
    expect(area.style.position).toBe('relative');
    expect(area.style.flex).toMatch(/^1/);
    expect(panel(wrapper, 'tile').element.style.position).toBe('absolute');
    wrapper.unmount();
    expect(ro.disconnected).toBe(true);
  });

  it('ignores a zero-size measurement (hidden tab) and keeps the last layout', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const ro = mapObserver(wrapper);
    ro.fire(700, 320);
    await flushPromises();
    ro.fire(0, 0);
    await flushPromises();
    expect(lastSize()).toEqual([700, 320]);
    wrapper.unmount();
  });

  it('shapes the ov-loading skeleton like the new layout (AC6)', async () => {
    bridge({ available: false, running: true });
    const { wrapper } = mountView();
    const loading = panel(wrapper, 'loading');
    expect(loading.exists()).toBe(true);
    // One full-width map block, then the two-column row; no 300px health block.
    const rows = loading.findAll(':scope > div[style*="grid"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].element.style.gridTemplateColumns).toBe('minmax(0,1.25fr) minmax(0,1fr)');
    expect(rows[0].element.children).toHaveLength(2);
    expect(loading.html()).not.toContain('300px minmax');
    expect(rows[0].element.previousElementSibling.children).toHaveLength(1);
    wrapper.unmount();
  });
});
