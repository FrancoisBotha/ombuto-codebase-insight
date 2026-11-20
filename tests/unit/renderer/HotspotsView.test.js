// @vitest-environment happy-dom
// Hotspots screen on real data (epic 3 FR-020, FR-021): the treemap (area =
// LOC, colour = metric) with folder frames, legend and ranked list from the
// hotspots:summary IPC query; the metric switcher (Ownership is enabled by
// OWNHI-005, see HotspotsView.ownership.test.js); tile selection and the
// inspector from hotspots:file-timeline with the 26-week change timeline; the
// "heuristic" fix-commit tooltip; no sample data for co-change / Explain; Open File;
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
import { labelIds, tipFor, expectScreenTips } from './metricTipAssertions.js';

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

  it('offers the six metrics and re-queries on switch (AC2)', async () => {
    const api = bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const buttons = wrapper.findAll('[data-test="hs-metric"]');
    expect(buttons.map((b) => b.text())).toEqual(['Churn × Complexity', 'Churn', 'Complexity', 'Code Age', 'Ownership', 'Bug Fixes']);
    for (const b of buttons) expect(b.attributes('disabled')).toBeUndefined();
    for (const [label, key] of [['Churn', 'churn'], ['Complexity', 'complexity'], ['Code Age', 'code_age'], ['Ownership', 'ownership'], ['Bug Fixes', 'bug_fixes']]) {
      await wrapper.findAll('[data-test="hs-metric"]').find((b) => b.text() === label).trigger('click');
      await flushPromises();
      expect(api.hotspots.summary).toHaveBeenLastCalledWith({ metric: key });
      expect(wrapper.text()).toContain('colour = ' + label);
    }
    wrapper.unmount();
  });

  it('a deep link to an unknown metric falls back to Churn × Complexity', async () => {
    const api = bridge();
    const pinia = createPinia();
    useInsightStore(pinia).setState({ metric: 'nope' });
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
      // HELP-004: the keyword list moved from the native title into the cell's MetricTip.
      const tip = tipFor(wrapper, cell(wrapper, k)).find('.om-metric-tip__note').text();
      expect(tip).toMatch(/heuristic/i);
      for (const word of KEYWORDS) expect(tip).toContain(word);
    }
    wrapper.unmount();
  });

  it('shows — for ownership cells without an ownership bridge, and no sample co-change or Explain data (AC5)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    for (const k of ['Authors', 'Top owner', 'Bus factor']) expect(cell(wrapper, k).text()).toContain('—');
    const co = wrapper.find('[data-test="hs-cochange"]');
    expect(co.text()).toContain('Changes Together With');
    expect(co.text()).toContain('Not analysed yet');
    expect(co.text()).not.toMatch(/0\.71|No import/);
    const ex = wrapper.find('[data-test="hs-explain"]');
    // AIEXP-004: the button is live; without an AI bridge a click shows an
    // inline message, never sample explanation text.
    await ex.find('[data-test="hs-explain-btn"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).not.toMatch(/Why this is risky|invoice\.ts|llama3/);
    expect(wrapper.find('[data-test="hs-explain-error"]').exists()).toBe(true);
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

  it('has no Prototype banner, and neither has Overview (epic 5 OVHS-004) (AC7)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('.om-prototype-banner')).toHaveLength(0);
    wrapper.unmount();
    const ov = mountView(OverviewView).wrapper;
    expect(ov.findAll('.om-prototype-banner')).toHaveLength(0);
    expect(ov.text()).not.toContain('invoice.ts');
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

// HELP-004 (FR-148): the metric switcher, the inspector cells and the panel
// headers on Hotspots carry MetricTips with their glossary ids (the hotspot
// metric keys are glossary ids). A new cell or metric without one shows up as
// null below and fails.
describe('HotspotsView metric tooltips (HELP-004)', () => {
  it('labels every metric tab with its glossary id', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="hs-metric"]')).toEqual(HOTSPOT_VIEW_METRICS.map((m) => m.key));
    for (const b of wrapper.findAll('[data-test="hs-metric"]')) {
      if (b.attributes('disabled') === undefined) expect(b.attributes('title')).toBeUndefined();
    }
    wrapper.unmount();
  });

  it('labels every inspector cell with its glossary id and current value', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="hs-cell"]')).toEqual([
      'churn', 'complexity', 'lines_of_code', 'code_age', 'author_count', 'top_owner_share', 'bug_fixes', 'bus_factor', 'fix_ratio',
    ]);
    const churn = tipFor(wrapper, cell(wrapper, 'Churn'));
    expect(churn.props('value')).toBe('30');
    // Fix commits / Fix ratio keep the keyword list, now in the tooltip.
    for (const k of ['Fix commits', 'Fix ratio']) {
      expect(cell(wrapper, k).attributes('title')).toBeUndefined();
      const note = tipFor(wrapper, cell(wrapper, k)).find('.om-metric-tip__note').text();
      expect(note).toMatch(/heuristic/i);
      for (const word of KEYWORDS) expect(note).toContain(word);
    }
    wrapper.unmount();
  });

  it('labels the subtitle, ranked list and inspector panel headers', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="hs-subtitle"] [data-test="hs-tip"]')).toEqual(['lines_of_code', 'churn_x_complexity']);
    expect(labelIds(wrapper, '[data-test="hs-panel-title"]'))
      .toEqual(['churn_x_complexity', 'change_timeline', 'author_count', 'cochange_confidence']);
    store.setState({ metric: 'churn' });
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="hs-panel-title"]')[0]).toBe('churn');
    wrapper.unmount();
  });

  it('shows exactly the Hotspots glossary metrics, each listed for the hotspots screen', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expectScreenTips(wrapper, 'hotspots', [
      'churn_x_complexity', 'churn', 'complexity', 'code_age', 'ownership', 'bug_fixes',
      'lines_of_code', 'author_count', 'top_owner_share', 'bus_factor', 'fix_ratio', 'change_timeline', 'cochange_confidence',
    ]);
    wrapper.unmount();
  });
});
