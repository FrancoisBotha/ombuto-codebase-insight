// @vitest-environment happy-dom
// PIPE-002 (epic 32 FR-188): the Indexing screen as a permanent "Analysis
// Pipeline" entry — sidebar group and palette command, the rest state with the
// open commit's last run and its durations, the header Re-run, and the
// run-complete redirect to Overview only on a repo's first analysis.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import AppSidebar from '../../../src/renderer/components/shell/AppSidebar.vue';
import { NAV } from '../../../src/renderer/lib/constants.js';
import { palItems } from '../../../src/renderer/lib/palette.js';
import { screenTitle } from '../../../src/renderer/lib/navControls.js';
import { formatDuration, runFromStatus, applyRunEvent, emptyRun } from '../../../src/renderer/lib/indexingModel.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const NOW_S = Math.floor(Date.now() / 1000);
const REPO = { path: 'C:\\dev\\harbor-api', repoId: 'id1', name: 'harbor-api', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: NOW_S - 3 * 3600 };
const base = { runId: 9, repoId: 'id1', commitSha: REPO.headSha };
const ev = (type, fields = {}) => ({ type, ...base, ...fields });
const STAGES = [{ id: 'extract_files', label: 'Extract files' }, { id: 'embed_code', label: 'Embed code' }];

// The open commit's last run: finished 3h ago, took 4m 12s.
const LAST_RUN = {
  runId: 7, commitSha: REPO.headSha, status: 'done',
  startedAt: NOW_S - 3 * 3600 - 252, finishedAt: NOW_S - 3 * 3600, durationMs: 252_000, error: null,
  stages: [
    { stage: 'extract_files', status: 'done', startedAt: NOW_S - 3 * 3600 - 252, finishedAt: NOW_S - 3 * 3600 - 240, durationMs: 12_000, rowsWritten: 612, error: null },
    { stage: 'extract_history', status: 'failed', startedAt: NOW_S - 3 * 3600 - 240, finishedAt: NOW_S - 3 * 3600 - 239, durationMs: 1_000, rowsWritten: null, error: 'git log exited 128' },
    { stage: 'embed_code', status: 'skipped', startedAt: NOW_S - 3 * 3600 - 1, finishedAt: NOW_S - 3 * 3600, durationMs: 1_000, rowsWritten: null, error: 'Semantic search is off' },
  ],
};

let listeners;
function makeBridge({ status = null } = {}) {
  listeners = [];
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(), openPath: vi.fn(), openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null })),
      reanalyse: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null, incremental: true })),
      info: vi.fn(async () => ({ ...REPO, analysedAt: NOW_S - 3 * 3600, fileCount: 612, lastRun: null })),
      score: vi.fn(async () => null),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: {
      status: vi.fn(async () => status),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
  };
}
const push = (e) => listeners.forEach((l) => l(e));

let pinia;
const mountView = (C) => mount(C, { global: { plugins: [pinia], directives: { hover: {} } } });

/** An analysed repo (opened with a snapshot), resting on `screen`. */
async function openAnalysed(screen = 'overview') {
  const repoStore = useRepoStore();
  repoStore.start();
  await repoStore.setOpened({ ok: true, status: 'ready', repo: REPO, run: { runId: 7, status: 'done' } });
  useInsightStore().go(screen);
  return repoStore;
}

function completeRun() {
  push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
  push(ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'extract_files', label: 'Extract files', rowsWritten: 5, durationMs: 3000 }));
  push(ev(WORKER_MSG.STAGE_SKIPPED, { stage: 'embed_code', label: 'Embed code', reason: 'Semantic search is off' }));
  push(ev(WORKER_MSG.RUN_COMPLETED, { stages: [] }));
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  window.insight = makeBridge({ status: LAST_RUN });
});
afterEach(() => {
  useRepoStore().stop();
  delete window.insight;
});

describe('NAV: the Analysis Pipeline entry', () => {
  it('is the last item, screen id indexing, in the Repository block (g r), with no number shortcut', () => {
    const last = NAV[NAV.length - 1];
    expect(last).toMatchObject({ id: 'indexing', label: 'Analysis Pipeline', g: 'r', key: '', hint: '' });
    expect(['pipe', 'cogs']).toContain(last.icon);
    expect(NAV[NAV.length - 2].id).toBe('report');
    expect(NAV.slice(0, 9).map((n) => n.key)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(NAV.slice(0, 9).map((n) => n.id)).toEqual(['overview', 'inventory', 'hotspots', 'codemap', 'architecture', 'complexity', 'quality', 'deps', 'history']);
  });

  it('navigation history titles the indexing screen "Analysis Pipeline"', () => {
    expect(screenTitle('indexing')).toBe('Analysis Pipeline');
    const store = useInsightStore();
    store.go('overview');
    store.go('indexing');
    store.go('hotspots');
    store.back();
    expect(store.scr).toBe('indexing');
  });
});

describe('palette', () => {
  it('has an Analysis Pipeline command that opens the screen', () => {
    const calls = [];
    const store = { state: { q: 'pipeline', palFiles: [] }, props: {}, scr: 'overview', go: (id) => calls.push(id), setState() {} };
    const item = palItems(store).find((i) => !i.header && i.label.includes('Analysis Pipeline'));
    expect(item).toBeTruthy();
    item.run();
    expect(calls).toEqual(['indexing']);
  });
});

const groupLabels = (w) => w.findAll('div').filter((n) => n.element.style.textTransform === 'uppercase').map((n) => n.text());

describe('AppSidebar: Analysis Pipeline in the Repository block (PIPE-009)', () => {
  it('sits directly below Repository Settings when expanded, with no Pipeline group, and opens the screen', async () => {
    await openAnalysed();
    const w = mountView(AppSidebar);
    await flushPromises();
    expect(groupLabels(w)).not.toContain('Pipeline');
    const block = w.find('[data-sidebar-repo-settings]');
    expect(block.exists()).toBe(true);
    const kids = block.element.children;
    expect(kids.length).toBe(2);
    expect(kids[0].hasAttribute('data-nav-repo-settings')).toBe(true);
    expect(kids[1].getAttribute('data-nav')).toBe('indexing');
    expect(w.findAll('[data-nav="indexing"]').length).toBe(1);
    const item = block.find('[data-nav="indexing"]');
    expect(item.classes()).toContain('om-board-item');
    expect(item.classes()).not.toContain('is-active');
    expect(item.text()).toContain('Analysis Pipeline');
    expect(item.find('.mdi-pipe, .mdi-cogs').exists()).toBe(true);
    expect(item.find('[data-nav-busy]').exists()).toBe(false);
    await item.trigger('click');
    expect(useInsightStore().scr).toBe('indexing');
    await flushPromises();
    expect(w.find('[data-nav="indexing"]').classes()).toContain('is-active');
    w.unmount();
  });

  it('sits directly below the Repository Settings rail icon when collapsed, with its tooltip and active state', async () => {
    await openAnalysed('indexing');
    useInsightStore().setState({ collapsed: true });
    const w = mountView(AppSidebar);
    await flushPromises();
    const rs = w.find('[data-rail-repo-settings]');
    expect(rs.exists()).toBe(true);
    expect(rs.element.nextElementSibling?.getAttribute('data-nav')).toBe('indexing');
    const item = w.find('[data-nav="indexing"]');
    expect(w.findAll('[data-nav="indexing"]').length).toBe(1);
    expect(item.attributes('title')).toBe('Analysis Pipeline');
    expect(item.classes()).toEqual(expect.arrayContaining(['om-collapsed-item', 'is-active']));
    expect(item.find('.mdi-pipe, .mdi-cogs').exists()).toBe(true);
    w.unmount();
  });

  it('shows neither Repository Settings nor Analysis Pipeline on Welcome', async () => {
    await openAnalysed('welcome');
    for (const collapsed of [false, true]) {
      useInsightStore().setState({ collapsed });
      const w = mountView(AppSidebar);
      await flushPromises();
      expect(w.find('[data-nav="indexing"]').exists()).toBe(false);
      expect(w.find('[data-nav-repo-settings]').exists()).toBe(false);
      expect(w.find('[data-rail-repo-settings]').exists()).toBe(false);
      w.unmount();
    }
  });

  it('shows a teal .6rem spinner badge while a run is in flight, in both modes', async () => {
    await openAnalysed();
    const w = mountView(AppSidebar);
    await flushPromises();
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    await flushPromises();
    const badge = w.find('[data-nav="indexing"] [data-nav-busy]');
    expect(badge.exists()).toBe(true);
    expect(badge.classes()).toEqual(expect.arrayContaining(['mdi-loading', 'mdi-spin']));
    expect(badge.attributes('style')).toMatch(/font-size: 0?.6rem/);
    expect(badge.attributes('style')).toContain('var(--om-teal)');
    useInsightStore().setState({ collapsed: true });
    await flushPromises();
    expect(w.find('[data-nav="indexing"] [data-nav-busy]').exists()).toBe(true);
    push(ev(WORKER_MSG.RUN_COMPLETED, { stages: [] }));
    await flushPromises();
    expect(w.find('[data-nav="indexing"] [data-nav-busy]').exists()).toBe(false);
    w.unmount();
  });
});

describe('IndexingView: the screen at rest', () => {
  it('titles the screen "Analysis Pipeline" with path, branch @ SHA and the last run', async () => {
    await openAnalysed('indexing');
    const w = mountView(IndexingView);
    await flushPromises();
    expect(w.text()).toContain('Analysis Pipeline');
    expect(w.text()).not.toContain('Analysing');
    const sub = w.find('[data-pipeline-sub]').text();
    expect(sub).toContain('C:\\dev\\harbor-api');
    expect(sub).toContain('main @ a91f3c2');
    expect(sub).toContain('last run finished 3h ago · took 4m 12s');
    w.unmount();
  });

  it('shows the open commit\'s last run without starting a run: status, rows, reason and duration', async () => {
    await openAnalysed('indexing');
    const w = mountView(IndexingView);
    await flushPromises();
    expect(window.insight.run.status).toHaveBeenCalled();
    expect(window.insight.repo.reanalyse).not.toHaveBeenCalled();
    expect(window.insight.repo.refresh).not.toHaveBeenCalled();
    const row = (id) => w.find(`[data-stage="${id}"]`);
    expect(row('extract_files').attributes('data-status')).toBe('done');
    expect(row('extract_files').text()).toContain('612');
    expect(row('extract_files').find('[data-stage-duration]').text()).toBe('12s');
    expect(row('extract_history').attributes('data-status')).toBe('failed');
    expect(row('extract_history').text()).toContain('git log exited 128');
    expect(row('embed_code').attributes('data-status')).toBe('skipped');
    expect(row('embed_code').text()).toContain('Semantic search is off');
    expect(row('embed_code').find('[data-stage-duration]').text()).toBe('1s');
    w.unmount();
  });

  it('the event log reads "No run in progress" and "Start exploring now" is hidden at rest', async () => {
    await openAnalysed('indexing');
    const w = mountView(IndexingView);
    await flushPromises();
    expect(w.find('[data-log]').text()).toContain('No run in progress');
    expect(w.text()).not.toContain('Start exploring now');
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    await flushPromises();
    expect(w.text()).toContain('Start exploring now');
    expect(w.find('[data-log]').text()).not.toContain('No run in progress');
    expect(w.find('[data-pipeline-sub]').text()).toMatch(/running · started (just now|\d+m ago)/);
    w.unmount();
  });

  it('the sub line reads "running · started 2m ago" while a run is in flight', async () => {
    window.insight = makeBridge({ status: { runId: 9, commitSha: REPO.headSha, status: 'running', startedAt: NOW_S - 125, finishedAt: null, error: null, stages: [] } });
    const repoStore = useRepoStore();
    repoStore.start();
    await repoStore.setOpened({ ok: true, status: 'indexing', repo: REPO, run: null });
    const w = mountView(IndexingView);
    await flushPromises();
    expect(w.find('[data-pipeline-sub]').text()).toContain('running · started 2m ago');
    w.unmount();
  });

  it('the header Re-run button calls repoStore.reanalyse', async () => {
    const repoStore = await openAnalysed('indexing');
    const spy = vi.spyOn(repoStore, 'reanalyse');
    const w = mountView(IndexingView);
    await flushPromises();
    const btn = w.find('[data-rerun]');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toContain('Re-run');
    await btn.trigger('click');
    await flushPromises();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(window.insight.repo.reanalyse).toHaveBeenCalledTimes(1);
    w.unmount();
  });
});

describe('repoStore.handleEvent: Overview only after a first analysis', () => {
  it('a first analysis (opened without a snapshot) lands on Overview', async () => {
    const repoStore = useRepoStore();
    repoStore.start();
    await repoStore.setOpened({ ok: true, status: 'indexing', repo: REPO, run: null });
    expect(useInsightStore().scr).toBe('indexing');
    completeRun();
    await flushPromises();
    expect(useInsightStore().scr).toBe('overview');
  });

  it('a re-run leaves the user on the pipeline screen', async () => {
    const repoStore = await openAnalysed('overview');
    await repoStore.reanalyse();
    expect(useInsightStore().scr).toBe('indexing');
    completeRun();
    await flushPromises();
    expect(useInsightStore().scr).toBe('indexing');
  });

  it('a re-run leaves the user on whatever screen they moved to', async () => {
    const repoStore = await openAnalysed('overview');
    await repoStore.reanalyse();
    useInsightStore().go('hotspots');
    completeRun();
    await flushPromises();
    expect(useInsightStore().scr).toBe('hotspots');
  });

  it('after the first analysis completes, a later re-run no longer redirects', async () => {
    const repoStore = useRepoStore();
    repoStore.start();
    await repoStore.setOpened({ ok: true, status: 'indexing', repo: REPO, run: null });
    completeRun();
    await flushPromises();
    expect(useInsightStore().scr).toBe('overview');
    await repoStore.reanalyse();
    completeRun();
    await flushPromises();
    expect(useInsightStore().scr).toBe('indexing');
  });
});

describe('indexingModel durations', () => {
  it('formatDuration reads seconds, minutes and hours', () => {
    expect(formatDuration(252_000)).toBe('4m 12s');
    expect(formatDuration(12_000)).toBe('12s');
    expect(formatDuration(400)).toBe('0s');
    expect(formatDuration(3_900_000)).toBe('1h 5m');
    expect(formatDuration(null)).toBe('');
  });

  it('runFromStatus keeps per-stage durations; STAGE_COMPLETED records durationMs', () => {
    const run = runFromStatus(LAST_RUN);
    expect(run.durationMs).toBe(252_000);
    expect(run.stages[0].durationMs).toBe(12_000);
    let live = applyRunEvent(emptyRun(), ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    live = applyRunEvent(live, ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'extract_files', rowsWritten: 5, durationMs: 3000 }));
    expect(live.stages[0].durationMs).toBe(3000);
  });
});
