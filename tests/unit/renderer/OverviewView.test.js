// @vitest-environment happy-dom
// Overview screen on real data (epic 5 FR-030, FR-031, FR-033): the summary
// strip, health score + sub-scores, Top Hotspots, Key Risks and mini treemap
// from the overview:* IPC queries; the loading state ("n of m signals ready")
// driven by stage events; the empty state; no Prototype banner; the deleted
// overview mock.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import ReportView from '../../../src/renderer/views/ReportView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import * as data from '../../../src/renderer/data/insightData.js';
import { labelIds, tips, tipFor, tipText, expectScreenTips } from './metricTipAssertions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'c0ffee1'.padEnd(40, '0');

function overview({ available = true } = {}) {
  const subscores = [
    { key: 'maintainability', label: 'Maintainability', status: 'analysed', score: 74, weight: 0.5, tone: 'green', detail: null },
    { key: 'knowledge_spread', label: 'Knowledge spread', status: 'analysed', score: 58, weight: 0.5, tone: 'yellow', detail: null },
    { key: 'test_coverage', label: 'Test coverage', status: 'not_analysed', score: null, weight: null, tone: 'neutral', detail: null },
  ];
  if (!available) {
    return {
      commitSha: SHA, available: false, generatedAt: null, healthScore: null, tone: { tone: 'neutral', label: null },
      weightsVersion: null, provisional: null, summary: null,
      subscores: subscores.map((s) => ({ ...s, status: 'not_analysed', score: null, weight: null, tone: 'neutral' })),
    };
  }
  return {
    commitSha: SHA, available: true, generatedAt: 1_760_000_100, healthScore: 66, tone: { tone: 'yellow', label: 'FAIR' },
    weightsVersion: 'provisional-1', provisional: true,
    summary: {
      files: 42, loc: 12345,
      languages: [{ language: 'javascript', loc: 9000, share: 0.73 }, { language: 'python', loc: 3345, share: 0.27 }],
      contributors: 9, activeContributors: 4, commits: 321,
      firstCommitAt: Date.UTC(2023, 2, 5) / 1000, headCommittedAt: 1_760_000_000, ageDays: 950,
    },
    subscores,
  };
}

const HOT = [
  ['src/core/engine.js', 'src/core', 'Changed in 30 commits with total complexity 80'],
  ['src/core/parser.js', 'src/core', 'Changed in 12 commits with total complexity 40'],
  ['lib/helpers.js', 'lib', 'Changed in 2 commits with total complexity 4'],
];

function topHotspots() {
  const rows = HOT.map(([p, dir, reason], i) => ({
    rank: i + 1, path: p, modulePath: dir, language: 'javascript', loc: 300 - i * 50, score: 1 - i * 0.3,
    churnCommits: 30 - i * 10, complexitySum: 80 - i * 20, busFactor: 1, topOwnerName: 'Ada', reason,
  }));
  return {
    commitSha: SHA, total: rows.length, hotspots: rows,
    treemap: rows.map(({ rank, path: p, modulePath, language, loc, score }) => ({ rank, path: p, modulePath, language, loc, score })),
  };
}

function risks() {
  return {
    commitSha: SHA,
    risks: [
      { rank: 1, category: 'complexity', severity: 'critical', level: 'critical', title: 'Complex code in src/core/engine.js', detail: 'Most complex function has cyclomatic complexity 40', targetKind: 'file', targetRef: 'src/core/engine.js' },
      { rank: 2, category: 'ownership', severity: 'high', level: 'warning', title: 'Single owner for src/core/parser.js', detail: 'Ada wrote 95% of the current lines', targetKind: 'file', targetRef: 'src/core/parser.js' },
      { rank: 3, category: 'ownership', severity: 'low', level: 'info', title: 'Single owner for lib/helpers.js', detail: 'Ada wrote 60%', targetKind: 'file', targetRef: 'lib/helpers.js' },
    ],
  };
}

let emit = null;

function bridge({ available = true, empty = false, explanations } = {}) {
  const state = { available };
  window.insight = {
    explanations: explanations ?? {
      get: vi.fn(async () => ({ ok: true, explanation: null })),
      generate: vi.fn(async () => ({ ok: false, code: 'provider_failed', message: 'unused' })),
    },
    overview: {
      summary: vi.fn(async () => overview({ available: state.available })),
      risks: vi.fn(async () => (state.available ? risks() : { commitSha: SHA, risks: [] })),
      topHotspots: vi.fn(async () => (state.available && !empty ? topHotspots() : { commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
    },
    run: {
      status: vi.fn(async () => null),
      onEvent: vi.fn((cb) => {
        emit = cb;
        return () => {};
      }),
    },
  };
  return state;
}

function mountView(component = OverviewView) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(component, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  return { wrapper, store: useInsightStore(), repo: useRepoStore() };
}

const panel = (w, name) => w.find(`[data-test="ov-${name}"]`);

describe('OverviewView', () => {
  afterEach(() => {
    delete window.insight;
    emit = null;
  });

  it('renders the summary strip from real data with Coverage and Cycles not analysed (AC1)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const strip = panel(wrapper, 'summary');
    expect(strip.exists()).toBe(true);
    expect(strip.findAll('[data-test="ov-lang"]')).toHaveLength(2);
    expect(strip.text()).toContain('JavaScript');
    expect(strip.text()).toContain((12345).toLocaleString());
    expect(strip.text()).toContain('42 files');
    expect(strip.text()).toContain('9');
    expect(strip.text()).toContain('4 active');
    expect(strip.text()).toContain('2y 7m');
    expect(strip.text()).toContain('321');
    const cell = (k) => strip.findAll('[data-test="ov-cell"]').find((c) => c.text().includes(k));
    expect(cell('Test to source file ratio').text()).toContain('Not analysed');
    expect(cell('Cycles').text()).toContain('Not analysed');
    wrapper.unmount();
  });

  it('shows the health score, FAIR badge, sub-score bars and a provisional tooltip (AC2)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const h = panel(wrapper, 'health');
    expect(h.find('[data-test="ov-score"]').text()).toBe('66');
    expect(h.find('.om-badge').text()).toBe('FAIR');
    expect(h.find('.om-badge').classes()).toContain('om-tone-yellow');
    // HELP-004: the provisional / weights_version line moved from the native
    // title into the score's MetricTip.
    const tip = tipText(wrapper, h.find('[data-test="ov-score"]'));
    expect(tip).toMatch(/provisional/i);
    expect(tip).toContain('provisional-1');
    const rows = h.findAll('[data-test="ov-subscore"]');
    expect(rows).toHaveLength(3);
    expect(rows[0].text()).toContain('Maintainability');
    expect(rows[0].text()).toContain('74');
    expect(rows[2].text()).toContain('Test coverage');
    expect(rows[2].text()).toContain('Not analysed');
    wrapper.unmount();
  });

  it('lists Top Hotspots with path and reason; a row opens Hotspots with that file selected (AC3)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const rows = wrapper.findAll('[data-test="ov-hotspot"]');
    expect(rows).toHaveLength(3);
    expect(rows[1].text()).toContain('parser.js');
    expect(rows[1].text()).toContain('src/core');
    expect(rows[1].text()).toContain('Changed in 12 commits with total complexity 40');
    await rows[1].trigger('click');
    expect(store.state.screen).toBe('hotspots');
    expect(store.state.sel).toBe('src/core/parser.js');
    wrapper.unmount();
  });

  it('shows Key Risks with the shared severity system and deep links (AC4)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const rows = wrapper.findAll('[data-test="ov-risk"]');
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.find('.om-badge').text())).toEqual(['CRITICAL', 'WARNING', 'INFO']);
    expect(rows[0].find('.om-badge').classes()).toContain('om-tone-red');
    expect(panel(wrapper, 'risks').text()).toContain('1 critical · 1 warning · 1 info');
    await rows[0].trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/core/engine.js');
    await rows[1].trigger('click');
    expect(store.state.screen).toBe('hotspots');
    expect(store.state.sel).toBe('src/core/parser.js');
    expect(store.state.metric).toBe('own');
    wrapper.unmount();
  });

  it('shows the real Coverage measure and lists quality risks in Key Risks (CQUAL-008)', async () => {
    bridge();
    const o = overview();
    o.summary.coverage = { testFiles: 41, sourceFiles: 100, untestedFiles: 37, testToSourceRatio: 0.41 };
    window.insight.overview.summary = vi.fn(async () => o);
    window.insight.overview.risks = vi.fn(async () => ({
      commitSha: SHA,
      risks: [
        { rank: 1, category: 'quality', severity: 'high', level: 'warning', title: 'Untested hotspot: src/core/engine.js', detail: 'Ranked #1 of 3 hotspots', targetKind: 'file', targetRef: 'src/core/engine.js' },
        { rank: 2, category: 'quality', severity: 'medium', level: 'warning', title: '40 duplicated lines in src/core/parser.js', detail: 'The same 40 lines', targetKind: 'file', targetRef: 'src/core/parser.js' },
      ],
    }));
    const { wrapper, store } = mountView();
    await flushPromises();
    const cell = panel(wrapper, 'summary').findAll('[data-test="ov-cell"]').find((c) => c.text().includes('Test to source file ratio'));
    expect(cell.text()).toContain('0.41');
    expect(cell.text()).toContain('37 without a mapped test');
    expect(cell.text()).not.toContain('Not analysed');
    const rows = wrapper.findAll('[data-test="ov-risk"]');
    expect(rows.map((r) => r.text())).toEqual([expect.stringContaining('Untested hotspot: src/core/engine.js'), expect.stringContaining('40 duplicated lines')]);
    await rows[0].trigger('click');
    expect(store.state.screen).toBe('quality');
    expect(store.state.qtab).toBe('tests');
    wrapper.unmount();
  });

  it('shows the dependency sub-score and dependency risks, both opening Dependencies (DEPHL-007)', async () => {
    bridge();
    const o = overview();
    o.subscores.push({ key: 'dependencies', label: 'Dependencies', status: 'analysed', score: 62.5, weight: 0.25, tone: 'yellow', detail: null });
    window.insight.overview.summary = vi.fn(async () => o);
    window.insight.overview.risks = vi.fn(async () => ({
      commitSha: SHA,
      risks: [
        { rank: 1, category: 'dependency', severity: 'critical', level: 'critical', title: 'Vulnerable dependency: lodash@4.17.20', detail: '2 known advisories', targetKind: 'package', targetRef: 'lodash@4.17.20' },
        { rank: 2, category: 'dependency', severity: 'medium', level: 'warning', title: 'Deprecated dependency: request@2.88.2', detail: 'deprecated', targetKind: 'package', targetRef: 'request@2.88.2' },
      ],
    }));
    const { wrapper, store } = mountView();
    await flushPromises();
    const dep = panel(wrapper, 'health').findAll('[data-test="ov-subscore"]').find((r) => r.text().includes('Dependencies'));
    expect(dep.text()).toContain('63');
    expect(dep.attributes('data-link')).toBe('deps');
    await dep.trigger('click');
    expect(store.state.screen).toBe('deps');
    const rows = wrapper.findAll('[data-test="ov-risk"]');
    expect(rows[0].text()).toContain('Vulnerable dependency: lodash@4.17.20');
    await rows[1].trigger('click');
    expect(store.state.screen).toBe('deps');
    expect(store.state.depQ).toBe('request');
    expect(store.state.depFilter).toBe('deprecated');
    wrapper.unmount();
  });

  it("shows the secret sub-score and secret risks, both opening the Dependencies screen's Secrets tab (SECRT-004)", async () => {
    bridge();
    const o = overview();
    o.subscores.push({ key: 'secrets', label: 'Secrets', status: 'analysed', score: 42.5, weight: 0.2, tone: 'red', detail: null });
    window.insight.overview.summary = vi.fn(async () => o);
    window.insight.overview.risks = vi.fn(async () => ({
      commitSha: SHA,
      risks: [
        { rank: 1, category: 'secret', severity: 'critical', level: 'critical', title: 'Committed AWS access key ID: src/app.js:1', detail: 'Masked preview AKIA************WXYZ', targetKind: 'secret', targetRef: '7' },
        { rank: 2, category: 'secret', severity: 'high', level: 'warning', title: 'Possible secret (high entropy): config/settings.js:3', detail: 'Masked preview Zx9Q********f4', targetKind: 'secret', targetRef: '8' },
      ],
    }));
    const { wrapper, store } = mountView();
    await flushPromises();
    const sec = panel(wrapper, 'health').findAll('[data-test="ov-subscore"]').find((r) => r.text().includes('Secrets'));
    expect(sec.text()).toContain('43');
    expect(sec.attributes('data-link')).toBe('deps');
    await sec.trigger('click');
    expect(store.state.screen).toBe('deps');
    expect(store.state.depTab).toBe('secrets');
    const rows = wrapper.findAll('[data-test="ov-risk"]');
    expect(rows[0].text()).toContain('Committed AWS access key ID');
    expect(rows[0].text()).toContain('AKIA************WXYZ');
    store.setState({ screen: 'overview', depTab: undefined });
    await rows[1].trigger('click');
    expect(store.state.screen).toBe('deps');
    expect(store.state.depTab).toBe('secrets');
    expect(store.state.secretSel).toBe('8');
    wrapper.unmount();
  });

  it('shows the secret sub-score as Not analysed when the secret scan was off (SECRT-004)', async () => {
    bridge();
    const o = overview();
    o.subscores.push({ key: 'secrets', label: 'Secrets', status: 'not_analysed', score: null, weight: null, tone: 'neutral', detail: null });
    window.insight.overview.summary = vi.fn(async () => o);
    const { wrapper } = mountView();
    await flushPromises();
    const sec = panel(wrapper, 'health').findAll('[data-test="ov-subscore"]').find((r) => r.text().includes('Secrets'));
    expect(sec.text()).toContain('Not analysed');
    // The value cell, not the row: the row also holds the glossary tooltip (HELP-004).
    expect(sec.find('[data-test="ov-subscore-value"]').text()).toBe('Not analysed');
    wrapper.unmount();
  });

  it('renders the mini treemap from hotspot data; clicking it opens Hotspots (AC5)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const map = panel(wrapper, 'treemap');
    const tiles = map.findAll('[data-test="ov-tile"]');
    expect(tiles).toHaveLength(3);
    expect(tiles.map((t) => t.attributes('title')).join(' ')).toContain('src/core/engine.js');
    await map.trigger('click');
    expect(store.state.screen).toBe('hotspots');
    wrapper.unmount();
  });

  it('shows "n of m signals ready" while stages run and fills in as they finish (AC6)', async () => {
    const state = bridge({ available: false });
    const { wrapper, repo } = mountView();
    repo.start();
    await flushPromises();
    emit({ type: WORKER_MSG.RUN_STARTED, stages: [{ id: 'extract_files' }, { id: 'transform' }, { id: 'load_reporting' }] });
    await flushPromises();
    expect(panel(wrapper, 'loading').exists()).toBe(true);
    expect(panel(wrapper, 'loading').text()).toContain('0 of 3 signals ready');
    expect(panel(wrapper, 'summary').exists()).toBe(false);
    emit({ type: WORKER_MSG.STAGE_COMPLETED, stage: 'extract_files', rowsWritten: 1 });
    await flushPromises();
    expect(panel(wrapper, 'loading').text()).toContain('1 of 3 signals ready');
    emit({ type: WORKER_MSG.STAGE_COMPLETED, stage: 'transform', rowsWritten: 1 });
    await flushPromises();
    expect(wrapper.text()).toContain('2 of 3 signals ready');
    state.available = true;
    emit({ type: WORKER_MSG.STAGE_COMPLETED, stage: 'load_reporting', rowsWritten: 1 });
    await flushPromises();
    expect(panel(wrapper, 'summary').exists()).toBe(true);
    expect(panel(wrapper, 'health').find('[data-test="ov-score"]').text()).toBe('66');
    emit({ type: WORKER_MSG.RUN_COMPLETED, stages: [] });
    await flushPromises();
    expect(wrapper.text()).not.toContain('signals ready');
    repo.stop();
    wrapper.unmount();
  });

  it('Recent Activity · Last 14 Days: Generate → loading → AI summary with file chips that open Files (AIEXP-005)', async () => {
    let resolve;
    const get = vi.fn(async () => ({ ok: true, explanation: null }));
    const generate = vi.fn(() => new Promise((r) => { resolve = r; }));
    bridge({ explanations: { get, generate } });
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(get).toHaveBeenCalledWith({ kind: 'activity', target: '14d' });
    const activity = () => panel(wrapper, 'activity');
    expect(activity().text()).toContain('Recent Activity · Last 14 Days');
    expect(activity().find('[data-ai]').attributes('data-phase')).toBe('idle');
    expect(activity().text()).not.toMatch(/Not analysed yet|No AI summary yet/);
    await activity().find('[data-ai-generate]').trigger('click');
    expect(generate).toHaveBeenCalledWith({ kind: 'activity', target: '14d', regenerate: false });
    expect(activity().find('[data-ai]').attributes('data-phase')).toBe('loading');
    resolve({ ok: true, explanation: { kind: 'activity', target: '14d', bodyMd: 'Most work landed in the engine.', provider: 'openrouter', model: 'gpt-x', commitSha: SHA, createdAt: 1_760_000_000, guardLogId: 3, cached: false, files: ['src/core/engine.js'] } });
    await flushPromises();
    expect(activity().find('[data-ai]').attributes('data-phase')).toBe('result');
    expect(activity().text()).toContain('Most work landed in the engine.');
    const meta = activity().find('[data-ai-meta]').text();
    expect(meta).toContain('openrouter');
    expect(meta).toContain('gpt-x');
    expect(meta).toContain(SHA.slice(0, 7));
    const chips = activity().findAll('[data-ai-file]');
    expect(chips).toHaveLength(1);
    await chips[0].trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/core/engine.js');
    wrapper.unmount();
  });

  it('Recent Activity loads the cached summary without a request, Regenerate replaces it, a cancel shows inline (AIEXP-005)', async () => {
    const cached = { kind: 'activity', target: '14d', bodyMd: 'Cached summary', provider: 'ollama', model: 'llama', commitSha: SHA, createdAt: 1_760_000_000, guardLogId: null, cached: true, files: [] };
    const get = vi.fn(async () => ({ ok: true, explanation: cached }));
    const generate = vi.fn(async () => ({ ok: true, explanation: { ...cached, bodyMd: 'Fresh summary', cached: false } }));
    bridge({ explanations: { get, generate } });
    const { wrapper } = mountView();
    await flushPromises();
    const activity = () => panel(wrapper, 'activity');
    expect(activity().text()).toContain('Cached summary');
    expect(generate).not.toHaveBeenCalled();
    await activity().find('[data-ai-regenerate]').trigger('click');
    await flushPromises();
    expect(generate).toHaveBeenCalledWith({ kind: 'activity', target: '14d', regenerate: true });
    expect(activity().text()).toContain('Fresh summary');
    generate.mockImplementation(async () => ({ ok: false, code: 'cancelled', message: 'Cancelled. Nothing was sent.' }));
    await activity().find('[data-ai-regenerate]').trigger('click');
    await flushPromises();
    expect(activity().find('[data-ai-error]').text()).toContain('Cancelled. Nothing was sent.');
    wrapper.unmount();
  });

  it('has no Prototype banner, keeps the legend and Share, and shows an AI Recent Activity block (AC7)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(wrapper.findAll('.om-prototype-banner')).toHaveLength(0);
    expect(wrapper.text()).toContain('Computed');
    expect(wrapper.text()).toContain('AI-interpreted');
    const activity = panel(wrapper, 'activity');
    expect(activity.exists()).toBe(true);
    expect(activity.find('[data-ai-generate]').exists()).toBe(true);
    expect(activity.text()).not.toMatch(/commits from|llama/);
    const share = wrapper.findAll('button').find((b) => b.text().includes('Share'));
    expect(share).toBeTruthy();
    await share.trigger('click');
    expect(store.state.screen).toBe('report');
    wrapper.unmount();
    // Share Report is on real data since SHARE-007 (epic 22): no prototype banner.
    const report = mountView(ReportView).wrapper;
    expect(report.findAll('.om-prototype-banner')).toHaveLength(0);
    report.unmount();
  });

  it('deletes the overview mock and shows no sample data (AC8)', async () => {
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/overview.js'))).toBe(false);
    expect(data.OVERVIEW_LANGS).toBeUndefined();
    expect(data.OVERVIEW_RISKS).toBeUndefined();
    const seam = fs.readFileSync(path.join(ROOT, 'src/renderer/data/insightData.js'), 'utf8');
    expect(seam).not.toMatch(/mock\/screens\/overview/);
    const view = fs.readFileSync(path.join(ROOT, 'src/renderer/views/OverviewView.vue'), 'utf8');
    expect(view).not.toMatch(/OVERVIEW_|FILES\b|OmPrototypeBanner/);
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.text()).not.toMatch(/invoice\.ts|billing|node-forge|proration|a91f3c2|llama3/);
    wrapper.unmount();
  });

  it('shows an empty state without sample data when nothing has been reported (empty)', async () => {
    bridge({ available: false });
    const { wrapper } = mountView();
    await flushPromises();
    expect(panel(wrapper, 'empty').exists()).toBe(true);
    expect(panel(wrapper, 'summary').exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/feature\/proration|invoice\.ts|billing/);
    wrapper.unmount();
  });

  it('shows the empty state without a bridge (no repository open)', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(panel(wrapper, 'empty').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="ov-hotspot"]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('shows per-panel empty messages when a report has no hotspots or risks', async () => {
    bridge({ empty: true });
    window.insight.overview.risks = vi.fn(async () => ({ commitSha: SHA, risks: [] }));
    const { wrapper } = mountView();
    await flushPromises();
    expect(panel(wrapper, 'summary').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="ov-hotspot"]')).toHaveLength(0);
    expect(panel(wrapper, 'hotspots').text()).toMatch(/No hotspots/);
    expect(panel(wrapper, 'risks').text()).toMatch(/No risks/);
    expect(panel(wrapper, 'treemap').findAll('[data-test="ov-tile"]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('exposes the overview fetchers through the data seam', async () => {
    bridge();
    await expect(data.fetchOverview()).resolves.toMatchObject({ healthScore: 66 });
    await expect(data.fetchRisks()).resolves.toMatchObject({ risks: expect.any(Array) });
    await expect(data.fetchTopHotspots({ limit: 5 })).resolves.toMatchObject({ total: 3 });
    expect(window.insight.overview.topHotspots).toHaveBeenCalledWith({ limit: 5 });
    delete window.insight;
    await expect(data.fetchOverview()).resolves.toBeNull();
    await expect(data.fetchRisks()).resolves.toBeNull();
    await expect(data.fetchTopHotspots()).resolves.toBeNull();
  });
});

// HELP-004 (FR-148): every metric label, sub-score and score on Overview
// carries a MetricTip with its glossary id and, where shown, the value. A new
// summary cell or sub-score without one shows up as null below and fails.
describe('OverviewView metric tooltips (HELP-004)', () => {
  const REAL_SUBSCORES = [
    ['complexity', 'Complexity', 81, 'green'], ['churn_concentration', 'Churn concentration', 62, 'yellow'],
    ['ownership', 'Ownership / bus factor', 40, 'red'], ['structure', 'Structure', 100, 'green'],
    ['quality', 'Quality', 70, 'green'], ['dependencies', 'Dependencies', 90, 'green'], ['secrets', 'Secrets', null, 'neutral'],
  ].map(([key, label, score, tone]) => ({ key, label, status: score === null ? 'not_analysed' : 'analysed', score, weight: 1, tone, detail: null }));

  function realBridge() {
    bridge();
    const base = window.insight.overview.summary;
    window.insight.overview.summary = vi.fn(async () => {
      const o = await base();
      o.summary.cycles = 2;
      o.summary.coverage = { testFiles: 41, sourceFiles: 100, untestedFiles: 37, testToSourceRatio: 0.41 };
      o.subscores = REAL_SUBSCORES.map((s) => ({ ...s }));
      return o;
    });
  }

  afterEach(() => {
    delete window.insight;
  });

  it('labels every summary cell with its glossary metric', async () => {
    realBridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="ov-cell"]'))
      .toEqual(['lines_of_code', 'contributors', 'machine_authored', 'repo_age', 'commit_count', 'test_to_source_ratio', 'import_cycles']);
    // The sub-lines that are metrics of their own: the file count and the untested files.
    expect(labelIds(wrapper, '[data-test="ov-cell-sub"]')).toEqual(['file_count', null, null, null, null, 'untested_files', null]);
    const lines = tips(wrapper).find((c) => c.props('metric') === 'lines_of_code');
    expect(lines.props('value')).toBe(12345);
    wrapper.unmount();
  });

  it('labels every sub-score with subscore_<key> and its current score', async () => {
    realBridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="ov-subscore"]')).toEqual(REAL_SUBSCORES.map((s) => `subscore_${s.key}`));
    const own = tips(wrapper).find((c) => c.props('metric') === 'subscore_ownership');
    expect(own.props('value')).toBe(40);
    // The band of the current value (Poor below 55).
    expect(own.find('.om-metric-tip__band').text()).toContain('Poor');
    // No native title on the sub-score labels any more.
    for (const row of wrapper.findAll('[data-test="ov-subscore"]')) expect(row.attributes('title')).toBeUndefined();
    wrapper.unmount();
  });

  it('puts the health score in a MetricTip that keeps the provisional / weights_version line', async () => {
    realBridge();
    const { wrapper } = mountView();
    await flushPromises();
    const score = wrapper.find('[data-test="ov-score"]');
    expect(score.attributes('title')).toBeUndefined();
    const t = tipFor(wrapper, score);
    expect(t.props('metric')).toBe('health_score');
    expect(t.props('value')).toBe(66);
    const note = t.find('.om-metric-tip__note');
    expect(note.exists()).toBe(true);
    expect(note.text()).toMatch(/provisional/i);
    expect(note.text()).toContain('weights_version provisional-1');
    expect(t.find('.om-metric-tip__band').text()).toContain('FAIR');
    // The Provisional label explains itself the same way.
    const prov = wrapper.find('[data-test="ov-provisional"]');
    expect(prov.attributes('title')).toBeUndefined();
    expect(tipText(wrapper, prov)).toContain('weights_version provisional-1');
    wrapper.unmount();
  });

  it('shows exactly the Overview glossary metrics, each listed for the overview screen', async () => {
    realBridge();
    const { wrapper } = mountView();
    await flushPromises();
    expectScreenTips(wrapper, 'overview', [
      'health_score', ...REAL_SUBSCORES.map((s) => `subscore_${s.key}`),
      'lines_of_code', 'file_count', 'contributors', 'machine_authored', 'repo_age', 'commit_count', 'test_to_source_ratio', 'untested_files', 'import_cycles',
      'churn_x_complexity', 'key_risk_severity',
    ]);
    wrapper.unmount();
  });
});
