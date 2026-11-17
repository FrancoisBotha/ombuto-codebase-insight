// @vitest-environment happy-dom
// Hotspots screen on real data (epic 3 FR-020, FR-021): the treemap (area =
// LOC, colour = metric) with folder frames, legend and ranked list from the
// hotspots:summary IPC query; the metric switcher (Ownership disabled, Epic 4);
// tile selection and the inspector from hotspots:file-timeline with the
// 26-week change timeline; the "heuristic" fix-commit tooltip; "Not analysed
// yet" for ownership cells; no sample data for co-change / Explain; Open File;
// no Prototype banner; and the deleted hotspots mock.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import {
  HOTSPOT_VIEW_METRICS,
  buildHotspotTreemap,
  formatCodeAge,
} from '../../../src/renderer/lib/hotspotTreemap.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'f00dbee'.padEnd(40, '0');
const KEYWORDS = ['fix', 'bug', 'hotfix', 'revert'];
const HEAD_AT = 1_760_000_000;
const WEEK = 7 * 86_400;

// path, loc, churn, complexity, age days, fixes
const FILES = [
  ['src/core/engine.js', 900, 30, 80, 3, 9],
  ['src/core/parser.js', 400, 12, 40, 20, 2],
  ['src/ui/panel.js', 300, 5, 10, 200, 0],
  ['lib/helpers.js', 120, 2, 4, 500, 1],
];

function file([p, loc, churn, cx, age, fixes]) {
  return {
    path: p, modulePath: p.split('/').slice(0, -1).join('/') || '.', language: 'javascript', lines: loc + 10, loc,
    functionCount: 3, complexitySum: cx, complexityMax: cx, churnCommits: churn, churnLines: churn * 10,
    firstCommitAt: HEAD_AT - 900 * 86_400, lastCommitAt: HEAD_AT - age * 86_400, codeAgeDays: age, fixCommits: fixes,
    isTest: false, isGenerated: false,
    metrics: { churn_x_complexity: churn * cx, churn, complexity: cx, code_age: age, bug_fixes: fixes },
  };
}

function summary(metric = 'churn_x_complexity', { history = true } = {}) {
  const files = FILES.map(file).map((f) => (history ? f : {
    ...f, churnCommits: null, codeAgeDays: null, fixCommits: null,
    metrics: { ...f.metrics, churn_x_complexity: null, churn: null, code_age: null, bug_fixes: null },
  }));
  files.sort((a, b) => (b.metrics[metric] ?? -1) - (a.metrics[metric] ?? -1));
  return {
    commitSha: SHA, metric, historyAvailable: history, headCommittedAt: HEAD_AT, fixKeywords: KEYWORDS,
    files: files.map((f, i) => ({ rank: i + 1, ...f })),
  };
}

function timeline(p, { history = true } = {}) {
  const row = FILES.find((r) => r[0] === p);
  if (!row) return null;
  const f = file(row);
  const base = { commitSha: SHA, ...f, historyAvailable: history, headCommittedAt: HEAD_AT };
  if (!history) {
    return { ...base, churnCommits: null, churnLines: null, firstCommitAt: null, lastCommitAt: null, codeAgeDays: null, fixCommits: null, fixRatio: null, timeline: null };
  }
  return {
    ...base,
    fixRatio: f.fixCommits / f.churnCommits,
    timeline: Array.from({ length: 26 }, (_, i) => ({
      weekStart: HEAD_AT - (26 - i) * WEEK, weekEnd: HEAD_AT - (25 - i) * WEEK, commits: i === 25 ? 4 : i % 5,
    })),
  };
}

function bridge(opts = {}) {
  window.insight = {
    hotspots: {
      summary: vi.fn(async (o) => summary(o?.metric, opts)),
      fileTimeline: vi.fn(async (p) => timeline(p, opts)),
    },
  };
  return window.insight;
}

function mountView(component = HotspotsView) {
  const pinia = createPinia();
  const wrapper = mount(component, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  return { wrapper, store: useInsightStore(pinia) };
}

const tiles = (w) => w.findAll('[data-test="hs-tile"]');
const cell = (w, k) => w.find(`[data-test="hs-cell"][data-key="${k}"]`);

afterEach(() => {
  delete window.insight;
});

describe('Hotspots data seam', () => {
  it('fetchHotspots / fetchFileTimeline call window.insight.hotspots and degrade without a bridge', async () => {
    await expect(data.fetchHotspots()).resolves.toBeNull();
    await expect(data.fetchFileTimeline('x')).resolves.toBeNull();
    const api = bridge();
    const res = await data.fetchHotspots({ metric: 'churn' });
    expect(api.hotspots.summary).toHaveBeenCalledWith({ metric: 'churn' });
    expect(res.files).toHaveLength(4);
    await data.fetchFileTimeline('src/ui/panel.js');
    expect(api.hotspots.fileTimeline).toHaveBeenCalledWith('src/ui/panel.js');
  });

  it('deletes mock/screens/hotspots.js and drops its exports from insightData.js', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/hotspots.js'))).toBe(false);
    const seam = fs.readFileSync(path.join(ROOT, 'src/renderer/data/insightData.js'), 'utf8');
    expect(seam).not.toMatch(/mock\/screens\/hotspots/);
    for (const name of Object.keys(data)) expect(name.startsWith('HOTSPOTS_'), name).toBe(false);
    const view = fs.readFileSync(path.join(ROOT, 'src/renderer/views/HotspotsView.vue'), 'utf8');
    expect(view).not.toMatch(/\bFILES\b|\bAUTHORS\b|HOTSPOTS_|OmPrototypeBanner/);
  });
});

describe('buildHotspotTreemap', () => {
  it('sizes tiles by LOC, colours by the metric and frames folders', () => {
    const files = summary().files;
    const tm = buildHotspotTreemap({ files, metric: HOTSPOT_VIEW_METRICS[0], sel: 'src/ui/panel.js', theme: 'dark', W: 1000, H: 600, onPick: () => {} });
    expect(tm.cells).toHaveLength(4);
    expect(tm.dirs.map((d) => d.label).sort()).toEqual(['lib', 'src/core', 'src/ui']);
    const area = (c) => parseFloat(c.w) * parseFloat(c.h);
    const byPath = Object.fromEntries(tm.cells.map((c) => [c.key, c]));
    expect(area(byPath['src/core/engine.js'])).toBeGreaterThan(area(byPath['src/core/parser.js']));
    expect(byPath['src/core/engine.js'].bg).not.toBe(byPath['lib/helpers.js'].bg);
    expect(byPath['src/ui/panel.js'].ring).not.toBe('none');
    expect(tm.legend).toHaveLength(5);
  });

  it('formats code age in days, months and years', () => {
    expect(formatCodeAge(null)).toBeNull();
    expect(formatCodeAge(3)).toBe('3 d');
    expect(formatCodeAge(75)).toBe('2 mo');
    expect(formatCodeAge(800)).toBe('2.2 y');
  });
});

describe('HotspotsView on real data', () => {
  it('renders a treemap of real files with folder frames, a legend and a ranked file list (AC1)', async () => {
    const api = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(api.hotspots.summary).toHaveBeenCalledWith({ metric: 'churn_x_complexity' });
    expect(tiles(wrapper)).toHaveLength(4);
    expect(tiles(wrapper).map((t) => t.attributes('data-path')).sort()).toEqual(FILES.map((f) => f[0]).sort());
    expect(wrapper.findAll('[data-test="hs-dir"]').map((d) => d.text()).sort()).toEqual(['lib', 'src/core', 'src/ui']);
    expect(wrapper.findAll('[data-test="hs-legend"] span[style*="background"]')).toHaveLength(5);
    const ranked = wrapper.findAll('[data-test="hs-rank"]');
    expect(ranked.map((r) => r.attributes('data-path'))).toEqual(summary().files.map((f) => f.path));
    expect(ranked[0].text()).toContain('src/core/engine.js');
    expect(ranked[0].text()).toContain('2,400');
    wrapper.unmount();
  });

  it('offers the five metrics with Ownership disabled and re-queries on switch (AC2)', async () => {
    const api = bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const buttons = wrapper.findAll('[data-test="hs-metric"]');
    expect(buttons.map((b) => b.text())).toEqual(['Churn × Complexity', 'Churn', 'Complexity', 'Code Age', 'Ownership', 'Bug Fixes']);
    const own = buttons.find((b) => b.text() === 'Ownership');
    expect(own.attributes('disabled')).toBeDefined();
    expect(own.attributes('title')).toMatch(/Not analysed yet/);
    await own.trigger('click');
    expect(store.state.metric).toBe('cxc');
    for (const [label, key] of [['Churn', 'churn'], ['Complexity', 'complexity'], ['Code Age', 'code_age'], ['Bug Fixes', 'bug_fixes']]) {
      await wrapper.findAll('[data-test="hs-metric"]').find((b) => b.text() === label).trigger('click');
      await flushPromises();
      expect(api.hotspots.summary).toHaveBeenLastCalledWith({ metric: key });
      expect(wrapper.text()).toContain('colour = ' + label);
    }
    wrapper.unmount();
  });

  it('a deep link to the Ownership metric falls back to Churn × Complexity', async () => {
    const api = bridge();
    const pinia = createPinia();
    useInsightStore(pinia).setState({ metric: 'own' });
    const wrapper = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(api.hotspots.summary).toHaveBeenCalledWith({ metric: 'churn_x_complexity' });
    wrapper.unmount();
  });

  it('selects the top-ranked file, and clicking a tile selects it and fills the inspector (AC3)', async () => {
    const api = bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(api.hotspots.fileTimeline).toHaveBeenCalledWith('src/core/engine.js');
    await tiles(wrapper).find((t) => t.attributes('data-path') === 'src/ui/panel.js').trigger('click');
    await flushPromises();
    expect(store.state.sel).toBe('src/ui/panel.js');
    expect(api.hotspots.fileTimeline).toHaveBeenLastCalledWith('src/ui/panel.js');
    expect(wrapper.find('[data-test="hs-inspector-path"]').text()).toBe('src/ui/panel.js');
    expect(cell(wrapper, 'Churn').text()).toContain('5');
    expect(cell(wrapper, 'Complexity').text()).toContain('10');
    expect(cell(wrapper, 'Lines').text()).toContain('300');
    expect(cell(wrapper, 'Code age').text()).toContain('7 mo');
    expect(cell(wrapper, 'Fix commits').text()).toContain('0');
    expect(cell(wrapper, 'Fix ratio').text()).toContain('0%');
    const bars = wrapper.findAll('[data-test="hs-week"]');
    expect(bars).toHaveLength(26);
    expect(bars[25].attributes('title')).toMatch(/^4 commits/);
    wrapper.unmount();
  });

  it('shows a heuristic tooltip listing the keywords on Fix commits / Fix ratio (AC4)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    for (const k of ['Fix commits', 'Fix ratio']) {
      const tip = cell(wrapper, k).attributes('title');
      expect(tip).toMatch(/heuristic/i);
      for (const word of KEYWORDS) expect(tip).toContain(word);
    }
    wrapper.unmount();
  });

  it('shows Not analysed yet for ownership cells and no sample co-change or Explain data (AC5)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    for (const k of ['Authors', 'Top owner', 'Bus factor']) expect(cell(wrapper, k).text()).toContain('Not analysed yet');
    expect(wrapper.find('[data-test="hs-authors"]').text()).toContain('Not analysed yet');
    const co = wrapper.find('[data-test="hs-cochange"]');
    expect(co.text()).toContain('Changes Together With');
    expect(co.text()).toContain('Not analysed yet');
    expect(co.text()).not.toMatch(/0\.71|No import/);
    const ex = wrapper.find('[data-test="hs-explain"]');
    expect(ex.find('button').attributes('disabled')).toBeDefined();
    await ex.find('button').trigger('click');
    expect(wrapper.text()).not.toMatch(/Why this is risky|invoice\.ts|llama3/);
    wrapper.unmount();
  });

  it('Open File goes to the Files screen with the selected file open (AC6)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await wrapper.findAll('[data-test="hs-rank"]')[1].trigger('click');
    await flushPromises();
    await wrapper.findAll('button').find((b) => b.text().includes('Open File')).trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/core/parser.js');
    wrapper.unmount();
  });

  it('has no Prototype banner while Overview keeps its banner and sample mini treemap (AC7)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('.om-prototype-banner')).toHaveLength(0);
    wrapper.unmount();
    const ov = mountView(OverviewView).wrapper;
    expect(ov.findAll('.om-prototype-banner')).toHaveLength(1);
    expect(ov.text()).toContain('invoice.ts');
    ov.unmount();
  });

  it('shows History unavailable for history cells and the timeline when history is missing', async () => {
    bridge({ history: false });
    const { wrapper } = mountView();
    await flushPromises();
    expect(tiles(wrapper)).toHaveLength(4);
    for (const k of ['Churn', 'Code age', 'Fix commits', 'Fix ratio']) expect(cell(wrapper, k).text()).toContain('History unavailable');
    expect(cell(wrapper, 'Complexity').text()).toMatch(/\d/);
    expect(wrapper.findAll('[data-test="hs-week"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="hs-timeline"]').text()).toContain('History unavailable');
    wrapper.unmount();
  });

  it('shows an empty state with no sample data when there is no repository', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(tiles(wrapper)).toHaveLength(0);
    expect(wrapper.find('[data-test="hs-empty"]').exists()).toBe(true);
    expect(wrapper.text()).not.toMatch(/invoice\.ts|billing/);
    wrapper.unmount();
  });
});
