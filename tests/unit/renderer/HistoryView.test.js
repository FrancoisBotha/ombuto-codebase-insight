// @vitest-environment happy-dom
// Commit History on real data (OWNHI-006, epic 4 FR-027): stat strip, heatmap,
// insight cards, git graph from the lane layout over a paginated commit list,
// First-Parent toggle, the commit inspector, out-of-scope controls disabled,
// no Prototype banner, the history mock deleted, and "History unavailable".
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HistoryView from '../../../src/renderer/views/HistoryView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { labelIds, tipOf, expectScreenTips } from './screenMetricTips.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HEAD = 'h'.repeat(40);
const HEAD_AT = 1_760_000_000;
const OK = { commitSha: HEAD, available: true, reason: null, message: null, stageStatus: 'done' };
const SHALLOW = { commitSha: HEAD, available: false, reason: 'shallow', message: 'History unavailable: this repository is a shallow clone.', stageStatus: 'skipped' };

// 250 commits on the first-parent chain; every 10th one merges a side commit.
function buildHistory() {
  const all = [];
  const chain = [];
  for (let i = 0; i < 250; i++) {
    const sha = `c${String(i).padStart(4, '0')}`;
    const next = i < 249 ? `c${String(i + 1).padStart(4, '0')}` : null;
    const merge = i % 10 === 0 && next;
    const side = `s${String(i).padStart(4, '0')}`;
    const c = {
      sha, parentShas: next ? (merge ? [next, side] : [next]) : [], subject: i === 3 ? 'Revert "x"' : `Commit ${i}`,
      authorName: `dev${i % 3}`, authoredAt: HEAD_AT - i * 3600, committedAt: HEAD_AT - i * 3600,
      linesAdded: i, linesDeleted: 1, filesChanged: 1, isMerge: !!merge, isRevert: i === 3,
    };
    all.push(c);
    chain.push(c);
    if (merge) all.push({ ...c, sha: side, parentShas: [next], subject: `Side ${i}`, isMerge: false, isRevert: false });
  }
  return { all, chain };
}
const { all: ALL, chain: CHAIN } = buildHistory();

const STATS = {
  commitSha: HEAD, historyAvailable: true, headCommittedAt: HEAD_AT, windowDays: 90,
  commits: 742, commitsPrior: 660, activeAuthors: 7, totalAuthors: 23,
  mergedPrs: { count: 118, merges: 100, prSubjects: 18, estimate: true },
  reverts: 6, avgSize: { commits: 600, added: 84, deleted: 41, lines: 125 }, offHours: { commits: 30, share: 0.04 },
};
const HEATMAP = {
  commitSha: HEAD, historyAvailable: true, headCommittedAt: HEAD_AT, startDate: '2025-04-14', endDate: '2025-10-09', total: 100, max: 5,
  weeks: Array.from({ length: 26 }, (_, w) => ({ weekStart: `w${w}`, days: Array.from({ length: 7 }, (_, d) => ({ date: `2025-05-${String(d + 1).padStart(2, '0')}`, commits: d })) })),
};
const INSIGHTS = {
  commitSha: HEAD, historyAvailable: true, headCommittedAt: HEAD_AT, windowDays: 90,
  reverts: { count: 6, windowDays: 90, topFile: { path: 'src/auth/session.ts', reverts: 4 }, commits: [] },
  reviewConcentration: { merges: 118, windowDays: 90, topShare: 0.71, top: [{ name: 'm.okafor', merges: 84, share: 0.71 }], committers: [] },
};

function detailOf(sha) {
  const c = ALL.find((x) => x.sha === sha);
  if (!c) return null;
  return {
    commitSha: HEAD, sha, parentShas: c.parentShas, subject: c.subject, body: null, message: c.subject,
    authorName: c.authorName, authorEmail: 'x@y', authoredAt: c.authoredAt, committerName: c.authorName, committerEmail: 'x@y', committedAt: c.committedAt,
    linesAdded: 40, linesDeleted: 10, isMerge: c.isMerge, isRevert: c.isRevert,
    notes: [{ kind: 'hotspot_touched', paths: ['src/billing/invoice.ts'] }],
    files: [
      { path: 'src/billing/invoice.ts', oldPath: null, changeType: 'M', linesAdded: 30, linesDeleted: 10, isHotspot: true },
      { path: 'README.md', oldPath: null, changeType: 'M', linesAdded: 10, linesDeleted: 0, isHotspot: false },
    ],
  };
}

let calls;

function mountView(status = OK, { noHistoryData = false, explanations } = {}) {
  calls = { commits: [], commit: [] };
  const off = noHistoryData || !status.available;
  window.insight = {
    explanations: explanations ?? {
      get: async () => ({ ok: true, explanation: null }),
      generate: async () => ({ ok: false, code: 'provider_failed', message: 'unused' }),
    },
    history: {
      status: async () => status,
      stats: async () => (off ? { ...STATS, historyAvailable: false, commits: null, commitsPrior: null, activeAuthors: null, totalAuthors: null, mergedPrs: null, reverts: null, avgSize: null, offHours: null } : STATS),
      heatmap: async () => (off ? { ...HEATMAP, historyAvailable: false, weeks: [] } : HEATMAP),
      insights: async () => (off ? { ...INSIGHTS, historyAvailable: false, reverts: null, reviewConcentration: null } : INSIGHTS),
      commits: async (o = {}) => {
        calls.commits.push(o);
        const list = o.firstParent ? CHAIN : ALL;
        const offset = o.offset ?? 0;
        const limit = o.limit ?? 100;
        if (off) return { commitSha: HEAD, historyAvailable: false, firstParent: !!o.firstParent, offset, limit, total: 0, hasMore: false, commits: [] };
        const commits = list.slice(offset, offset + limit);
        return { commitSha: HEAD, historyAvailable: true, firstParent: !!o.firstParent, offset, limit, total: list.length, hasMore: offset + commits.length < list.length, commits };
      },
      commit: async (sha) => {
        calls.commit.push(sha);
        return off ? null : detailOf(sha);
      },
    },
  };
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  const wrapper = mount(HistoryView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

describe('HistoryView (real data)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows the real stat strip, the 26-week heatmap and the insight cards', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    const stats = wrapper.findAll('[data-stat]');
    expect(stats.map((s) => s.attributes('data-stat'))).toEqual(['commits', 'authors', 'prs', 'reverts', 'size', 'offHours']);
    const text = wrapper.find('[data-stats]').text();
    for (const s of ['Commits · 90d', '742', 'Active Authors', '7', 'of 23 total', 'Merged PRs', 'est.', '~118', 'Reverts', '6', 'Avg Size', '+84 / −41', 'Off-Hours', '4%']) {
      expect(text).toContain(s);
    }
    expect(wrapper.findAll('[data-heat-week]')).toHaveLength(26);
    expect(wrapper.findAll('[data-heat-day]')).toHaveLength(26 * 7);
    const cards = wrapper.findAll('[data-insight]');
    expect(cards.map((c) => c.attributes('data-insight'))).toEqual(['reverts', 'branch', 'review']);
    expect(cards[0].text()).toContain('6 reverts in 90 days');
    expect(cards[0].text()).toContain('src/auth/session.ts');
    expect(cards[2].text()).toContain('71%');
    expect(cards[2].text()).toContain('m.okafor');
    wrapper.unmount();
  });

  it('draws merge lanes from the lane layout and switches to first-parent history', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('[data-graph-curve]').length).toBeGreaterThan(0);
    const lanesBefore = new Set(wrapper.findAll('[data-graph-node]').map((c) => c.attributes('cx')));
    expect(lanesBefore.size).toBeGreaterThan(1);
    expect(calls.commits[0].firstParent).toBe(false);

    await wrapper.find('[data-toggle="first-parent"]').trigger('click');
    await flushPromises();
    expect(calls.commits.at(-1)).toMatchObject({ firstParent: true, offset: 0 });
    expect(wrapper.findAll('[data-graph-curve]')).toHaveLength(0);
    expect(new Set(wrapper.findAll('[data-graph-node]').map((c) => c.attributes('cx'))).size).toBe(1);
    expect(wrapper.findAll('[data-commit-row]').map((r) => r.attributes('data-sha'))).not.toContain('s0000');

    await wrapper.find('[data-toggle="head"]').trigger('click');
    await flushPromises();
    expect(calls.commits.at(-1)).toMatchObject({ firstParent: false, offset: 0 });
    expect(wrapper.findAll('[data-graph-curve]').length).toBeGreaterThan(0);
    wrapper.unmount();
  });

  it('paginates the commit list instead of loading all history', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(calls.commits).toHaveLength(1);
    expect(calls.commits[0]).toMatchObject({ offset: 0, limit: 100 });
    expect(wrapper.findAll('[data-commit-row]')).toHaveLength(100);
    expect(wrapper.text()).toContain(`${ALL.length}`);

    await wrapper.find('[data-load-more]').trigger('click');
    await flushPromises();
    expect(calls.commits.at(-1)).toMatchObject({ offset: 100, limit: 100 });
    expect(wrapper.findAll('[data-commit-row]')).toHaveLength(200);
    expect(wrapper.findAll('[data-graph-node]')).toHaveLength(200);
    wrapper.unmount();
  });

  it('opens the inspector for the selected commit and opens files in Files', async () => {
    const { wrapper, store } = mountView();
    await flushPromises();
    const row = wrapper.findAll('[data-commit-row]')[3];
    await row.trigger('click');
    await flushPromises();
    expect(calls.commit.at(-1)).toBe(row.attributes('data-sha'));
    const ins = wrapper.find('[data-inspector]');
    const sha = row.attributes('data-sha');
    expect(ins.text()).toContain(sha.slice(0, 7));
    expect(ins.text()).toContain(detailOf(sha).subject);
    expect(ins.text()).toContain(detailOf(sha).authorName);
    expect(ins.text()).toContain('+40');
    expect(ins.text()).toContain('−10');
    expect(ins.findAll('[data-note]')).toHaveLength(1);
    expect(ins.find('[data-note]').text()).toContain('invoice.ts');
    const files = ins.findAll('[data-file]');
    expect(files).toHaveLength(2);
    expect(files[0].find('[data-split-add]').attributes('style')).toContain('75%');
    expect(files[0].find('[data-split-del]').attributes('style')).toContain('25%');
    expect(files[0].find('[data-hotspot-dot]').exists()).toBe(true);
    expect(files[1].find('[data-hotspot-dot]').exists()).toBe(false);
    await files[0].trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/billing/invoice.ts');
    wrapper.unmount();
  });

  it('shows the "hotspot touched without tests" auto-note in the inspector (CQUAL-008)', async () => {
    const { wrapper } = mountView();
    const base = window.insight.history.commit;
    window.insight.history.commit = async (sha) => {
      const d = await base(sha);
      return d && { ...d, notes: [...d.notes, { kind: 'hotspot_untested', paths: ['src/billing/invoice.ts'] }] };
    };
    await flushPromises();
    await wrapper.findAll('[data-commit-row]')[2].trigger('click');
    await flushPromises();
    const notes = wrapper.find('[data-inspector]').findAll('[data-note]');
    expect(notes).toHaveLength(2);
    expect(notes[1].text()).toContain('Hotspot touched without tests');
    expect(notes[1].text()).toContain('invoice.ts');
    wrapper.unmount();
  });

  it('offers "What changed" for the selected commit: idle → loading → result, labelled AI (AIEXP-005)', async () => {
    let resolve;
    const get = vi.fn(async () => ({ ok: true, explanation: null }));
    const generate = vi.fn(() => new Promise((r) => { resolve = r; }));
    const { wrapper } = mountView(OK, { explanations: { get, generate } });
    await flushPromises();
    expect(get).toHaveBeenCalledWith({ kind: 'commit', target: 'c0000' });
    const ai = () => wrapper.find('[data-ai]');
    expect(ai().attributes('data-phase')).toBe('idle');
    expect(ai().text()).toContain('What changed');
    expect(ai().text()).not.toMatch(/Not analysed yet|Not available yet/);
    await ai().find('[data-ai-generate]').trigger('click');
    expect(generate).toHaveBeenCalledWith({ kind: 'commit', target: 'c0000', regenerate: false });
    expect(ai().attributes('data-phase')).toBe('loading');
    resolve({ ok: true, explanation: { kind: 'commit', target: 'c0000', bodyMd: 'Adds retries to invoicing.', provider: 'openrouter', model: 'gpt-x', commitSha: HEAD, createdAt: HEAD_AT, guardLogId: 1, cached: false } });
    await flushPromises();
    expect(ai().attributes('data-phase')).toBe('result');
    expect(ai().text()).toContain('Adds retries to invoicing.');
    const meta = ai().find('[data-ai-meta]').text();
    expect(meta).toContain('openrouter');
    expect(meta).toContain('gpt-x');
    expect(meta).toContain(HEAD.slice(0, 7));
    expect(ai().text()).toContain('AI');
    wrapper.unmount();
  });

  it('loads a cached "What changed" without a request; Regenerate replaces it; errors show inline (AIEXP-005)', async () => {
    const cached = { kind: 'commit', target: 'c0000', bodyMd: 'Old text', provider: 'ollama', model: 'llama', commitSha: HEAD, createdAt: HEAD_AT, guardLogId: null, cached: true };
    const get = vi.fn(async () => ({ ok: true, explanation: cached }));
    const generate = vi.fn(async (req) => (req.regenerate
      ? { ok: true, explanation: { ...cached, bodyMd: 'New text', cached: false } }
      : { ok: false, code: 'provider_failed', message: 'unexpected' }));
    const { wrapper } = mountView(OK, { explanations: { get, generate } });
    await flushPromises();
    const ai = () => wrapper.find('[data-ai]');
    expect(ai().attributes('data-phase')).toBe('result');
    expect(ai().text()).toContain('Old text');
    expect(generate).not.toHaveBeenCalled();
    await ai().find('[data-ai-regenerate]').trigger('click');
    await flushPromises();
    expect(generate).toHaveBeenCalledWith({ kind: 'commit', target: 'c0000', regenerate: true });
    expect(ai().text()).toContain('New text');
    expect(ai().text()).not.toContain('Old text');
    generate.mockImplementation(async () => ({ ok: false, code: 'guard_blocked', message: 'A secret was found in the prompt.' }));
    await ai().find('[data-ai-regenerate]').trigger('click');
    await flushPromises();
    expect(ai().attributes('data-phase')).toBe('error');
    expect(ai().find('[data-ai-error]').text()).toContain('A secret was found in the prompt.');
    wrapper.unmount();
  });

  it('shows dashes or disables refs, branches and the author select (the period select is real, TREND-007)', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('[data-ref]')).toHaveLength(0);
    expect(wrapper.find('[data-toggle="all-branches"]').attributes('disabled')).toBeDefined();
    const selects = wrapper.findAll('select');
    expect(selects).toHaveLength(2);
    for (const s of selects.filter((x) => x.attributes('data-period-select') === undefined)) expect(s.attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-period-select]').attributes('disabled')).toBeUndefined();
    const branch = wrapper.find('[data-insight="branch"]');
    expect(branch.attributes('data-disabled')).toBe('true');
    expect(branch.text()).toContain('—');
    expect(wrapper.find('[data-inspector-branch]').text()).toBe('—');
    wrapper.unmount();
  });

  it('has no Prototype banner, and the history mock is deleted and unimported', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('.om-prototype-banner')).toHaveLength(0);
    wrapper.unmount();
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/history.js'))).toBe(false);
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const f of walk(path.join(ROOT, 'src')).filter((f) => /\.(js|vue|cjs|mjs)$/.test(f))) {
      expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/mock\/screens\/history/);
    }
  });

  it('shows the HistoryUnavailable state when the repo has no history', async () => {
    const { wrapper } = mountView(SHALLOW);
    await flushPromises();
    const panel = wrapper.find('[data-history-unavailable]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('History unavailable');
    expect(panel.text()).toContain('shallow clone');
    expect(wrapper.findAll('[data-commit-row]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('shows HistoryUnavailable when the queries report no history even if status is unknown', async () => {
    const { wrapper } = mountView({ ...OK, available: true }, { noHistoryData: true });
    await flushPromises();
    expect(wrapper.find('[data-history-unavailable]').exists()).toBe(true);
    wrapper.unmount();
  });
});

// HELP-005 (FR-148): every stat cell and the activity heatmap on Commit
// History carry a MetricTip with their glossary id. A new stat cell without
// one shows up as null below and fails.
describe('HistoryView metric tooltips (HELP-005)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('labels every stat cell and the activity heatmap with their glossary metrics', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-stat]'))
      .toEqual(['commits_window', 'active_authors', 'merged_prs', 'reverts', 'avg_commit_size', 'off_hours_share']);
    expect(labelIds(wrapper, '[data-activity]')).toEqual(['commit_activity']);
    expect(tipOf(wrapper, 'reverts').props('value')).toBe('6');
    // The Merged PRs estimate note moved from a native title into the tooltip.
    expect(wrapper.find('[data-stat="prs"] [title="Estimated from merge commits and pull-request subjects"]').exists()).toBe(false);
    expectScreenTips(wrapper, 'history', ['commits_window', 'active_authors', 'merged_prs', 'reverts', 'avg_commit_size', 'off_hours_share', 'commit_activity']);
    wrapper.unmount();
  });
});
