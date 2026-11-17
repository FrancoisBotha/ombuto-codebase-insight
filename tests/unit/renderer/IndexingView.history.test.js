// @vitest-environment happy-dom
// Indexing and git history (HSPOT-005, FR-018, FR-023): the extract_history
// stage shows commit progress; when history is shallow or unreadable the
// screen explains why and offers "Continue Without History", which goes on to
// the complexity-only results. "Fetch Full History" stays disabled: the app
// never modifies the repo. A shallow clone completes the run without an
// error screen.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { SHALLOW_REASON } from '../../../src/worker/stages/extractHistory.js';

const REPO = { path: 'C:\\dev\\shallow', repoId: 'id1', name: 'shallow', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: null };
const base = { runId: 7, repoId: 'id1', commitSha: 'a91f3c2deadbeef' };
const ev = (type, fields = {}) => ({ type, ...base, ...fields });
const STAGES = [
  { id: 'extract_files', label: 'Extract files' },
  { id: 'extract_history', label: 'Extract history' },
  { id: 'transform', label: 'Transform' },
  { id: 'deps_secrets', label: 'Dependencies & secrets' },
];
const GIT_ERROR = "History unavailable: git could not read this repository's history (fatal: bad object HEAD). Complexity results are still available.";

let listeners;
function makeBridge() {
  listeners = [];
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(), openPath: vi.fn(), openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null })),
      info: vi.fn(async () => ({ ...REPO, analysedAt: null, fileCount: 0, lastRun: null })),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: {
      status: vi.fn(async () => null),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
  };
}
const push = (e) => listeners.forEach((l) => l(e));

let pinia;
async function mountIndexing() {
  const repoStore = useRepoStore();
  repoStore.start();
  await repoStore.setOpened({ ok: true, status: 'indexing', repo: REPO, run: null });
  useInsightStore().go('indexing');
  const w = mount(IndexingView, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return w;
}

const stageRow = (w, id) => w.findAll('[data-stage]').find((r) => r.attributes('data-stage') === id);
const button = (w, re) => w.findAll('button').find((b) => re.test(b.text()));

/** A shallow clone, end to end: history is skipped with a reason, the rest runs. */
function shallowRun({ reason = SHALLOW_REASON } = {}) {
  push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
  push(ev(WORKER_MSG.STAGE_STARTED, { stage: 'extract_files', label: 'Extract files' }));
  push(ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'extract_files', label: 'Extract files', rowsWritten: 12, durationMs: 5 }));
  push(ev(WORKER_MSG.STAGE_STARTED, { stage: 'extract_history', label: 'Extract history' }));
  push(ev(WORKER_MSG.STAGE_PROGRESS, { stage: 'extract_history', label: 'Extract history', done: 0, total: null, unit: 'commits', message: 'Checking history' }));
  push(ev(WORKER_MSG.STAGE_SKIPPED, { stage: 'extract_history', label: 'Extract history', reason }));
  push(ev(WORKER_MSG.STAGE_STARTED, { stage: 'transform', label: 'Transform' }));
  push(ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'transform', label: 'Transform', rowsWritten: 40, durationMs: 5 }));
  push(ev(WORKER_MSG.STAGE_SKIPPED, { stage: 'deps_secrets', label: 'Dependencies & secrets', reason: 'not implemented' }));
  push(ev(WORKER_MSG.RUN_COMPLETED, { stages: [] }));
}

describe('IndexingView · git history', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    window.insight = makeBridge();
  });
  afterEach(() => {
    useRepoStore().stop();
    delete window.insight;
  });

  it('shows extract_history commit progress', async () => {
    const w = await mountIndexing();
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    push(ev(WORKER_MSG.STAGE_STARTED, { stage: 'extract_history', label: 'Extract history' }));
    push(ev(WORKER_MSG.STAGE_PROGRESS, { stage: 'extract_history', label: 'Extract history', done: 500, total: 1200, unit: 'commits', message: 'Processed 500 / 1200 commits' }));
    await flushPromises();
    const row = stageRow(w, 'extract_history');
    expect(row.attributes('data-status')).toBe('running');
    expect(row.text()).toContain('500 / 1,200');
    expect(row.text()).toContain('commits');
    expect(row.find('[data-stage-message]').text()).toContain('Processed 500 / 1200 commits');
    expect(w.find('[data-history-issue]').exists()).toBe(false);
    w.unmount();
  });

  it('explains a shallow clone and does not show it as a stage error', async () => {
    const w = await mountIndexing();
    shallowRun();
    await flushPromises();
    const row = stageRow(w, 'extract_history');
    expect(row.attributes('data-status')).toBe('skipped');
    expect(row.find('[data-stage-error]').exists()).toBe(false);
    expect(row.text()).toContain('History unavailable');
    expect(row.text()).not.toContain('not built yet');

    const card = w.find('[data-history-issue]');
    expect(card.exists()).toBe(true);
    expect(card.attributes('data-kind')).toBe('shallow');
    expect(card.text()).toContain('shallow clone');
    expect(card.text()).toContain('Continue Without History');
    w.unmount();
  });

  it('explains unreadable history with git\'s message', async () => {
    const w = await mountIndexing();
    shallowRun({ reason: GIT_ERROR });
    await flushPromises();
    const card = w.find('[data-history-issue]');
    expect(card.attributes('data-kind')).toBe('git_error');
    expect(card.text()).toContain('fatal: bad object HEAD');
    w.unmount();
  });

  it('completes a shallow clone run without an error screen and waits for the user', async () => {
    const w = await mountIndexing();
    shallowRun();
    await flushPromises();
    expect(useRepoStore().run.status).toBe('done');
    expect(w.find('[data-overall]').text()).toBe('100%');
    expect(w.findAll('[data-stage-error]')).toHaveLength(0);
    // The run finished, but the explanation stays up until the user continues.
    expect(useInsightStore().scr).toBe('indexing');
    w.unmount();
  });

  it('"Continue Without History" proceeds to the complexity-only results', async () => {
    const w = await mountIndexing();
    shallowRun();
    await flushPromises();
    const cont = button(w, /Continue Without History/);
    expect(cont.attributes('disabled')).toBeUndefined();
    await cont.trigger('click');
    expect(useInsightStore().scr).toBe('complexity');
    w.unmount();
  });

  it('"Fetch Full History" is disabled and does nothing', async () => {
    const w = await mountIndexing();
    shallowRun();
    await flushPromises();
    const fetchBtn = button(w, /Fetch Full History/);
    expect(fetchBtn.exists()).toBe(true);
    expect(fetchBtn.attributes('disabled')).toBeDefined();
    await fetchBtn.trigger('click');
    expect(useInsightStore().scr).toBe('indexing');
    expect(window.insight.repo.refresh).not.toHaveBeenCalled();
    w.unmount();
  });

  it('seeds the explanation from pipeline:status after a restart', async () => {
    window.insight.run.status = vi.fn(async () => ({
      runId: 7, commitSha: 'a91f3c2deadbeef', status: 'done', startedAt: 1, finishedAt: 2, error: null,
      stages: [
        { stage: 'extract_files', status: 'done', rowsWritten: 12, error: null },
        { stage: 'extract_history', status: 'skipped', rowsWritten: null, error: SHALLOW_REASON },
      ],
    }));
    const w = mount(IndexingView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(w.find('[data-history-issue]').exists()).toBe(true);
    expect(stageRow(w, 'extract_history').find('[data-stage-error]').exists()).toBe(false);
    w.unmount();
  });

  it('a run with readable history still lands on Size & Inventory', async () => {
    const w = await mountIndexing();
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    push(ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'extract_files', label: 'Extract files', rowsWritten: 12, durationMs: 5 }));
    push(ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'extract_history', label: 'Extract history', rowsWritten: 90, durationMs: 5 }));
    push(ev(WORKER_MSG.RUN_COMPLETED, { stages: [] }));
    await flushPromises();
    expect(useInsightStore().scr).toBe('inventory');
    w.unmount();
  });
});
