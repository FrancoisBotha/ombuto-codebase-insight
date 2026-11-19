// @vitest-environment happy-dom
// SEMRET-007 (epic 16 §6, NFR-029): Indexing lists "Embed code" as a
// skippable (optional) stage, shows per-chunk progress while it runs, and
// shows the skip reason when it is skipped.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const REPO = { path: 'C:\\dev\\harbor-api', repoId: 'id1', name: 'harbor-api', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: null };
const base = { runId: 7, repoId: 'id1', commitSha: 'a91f3c2deadbeef' };
const ev = (type, fields = {}) => ({ type, ...base, ...fields });
const STAGES = [
  { id: 'extract_files', label: 'Extract files' },
  { id: 'transform', label: 'Transform structure & history' },
  { id: 'load_reporting', label: 'Load reporting' },
  { id: 'ai_enrichment', label: 'AI enrichment' },
  { id: 'embed_code', label: 'Embed code' },
];
const EMBED = { stage: 'embed_code', label: 'Embed code' };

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
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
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
const embedRow = (w) => w.find('[data-stage="embed_code"]');

describe('IndexingView · Embed code stage (SEMRET-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    window.insight = makeBridge();
  });
  afterEach(() => {
    useRepoStore().stop();
    delete window.insight;
  });

  it('lists Embed code as an optional, skippable stage with its own description', async () => {
    const w = await mountIndexing();
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    await flushPromises();
    const row = embedRow(w);
    expect(row.exists()).toBe(true);
    expect(row.attributes('data-status')).toBe('pending');
    expect(row.text()).toContain('Embed code');
    expect(row.find('[data-stage-badge]').text()).toMatch(/Optional/);
    expect(row.find('[data-stage-badge]').text()).not.toMatch(/LLM/);
    expect(row.text()).toMatch(/semantic search/i);
    // The AI enrichment stage keeps its LLM badge.
    expect(w.find('[data-stage="ai_enrichment"] [data-stage-badge]').text()).toContain('LLM');
    w.unmount();
  });

  it('shows per-chunk progress while running', async () => {
    const w = await mountIndexing();
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    push(ev(WORKER_MSG.STAGE_STARTED, EMBED));
    push(ev(WORKER_MSG.STAGE_PROGRESS, { ...EMBED, done: 0, total: 400, unit: 'chunks', message: null }));
    push(ev(WORKER_MSG.STAGE_PROGRESS, { ...EMBED, done: 120, total: 400, unit: 'chunks', message: 'src/payments/retry.js' }));
    await flushPromises();
    const row = embedRow(w);
    expect(row.attributes('data-status')).toBe('running');
    expect(row.text()).toContain('120 / 400');
    expect(row.text()).toContain('chunks');
    expect(row.find('[data-stage-message]').text()).toBe('src/payments/retry.js');
    w.unmount();
  });

  for (const reason of ['Semantic search is off', 'Embedding model not downloaded']) {
    it(`shows the skip reason “${reason}” when skipped`, async () => {
      const w = await mountIndexing();
      push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
      push(ev(WORKER_MSG.STAGE_SKIPPED, { ...EMBED, reason }));
      await flushPromises();
      const row = embedRow(w);
      expect(row.attributes('data-status')).toBe('skipped');
      expect(row.text()).toContain('Skipped');
      expect(row.text()).not.toContain('not built yet');
      expect(row.find('[data-stage-message]').text()).toBe(reason);
      w.unmount();
    });
  }

  it('shows the skip reason from pipeline:status when mounted after the run', async () => {
    window.insight.run.status = vi.fn(async () => ({
      runId: 7, commitSha: 'a91f3c2deadbeef', status: 'done', startedAt: 1, finishedAt: 2, error: null,
      stages: [
        { stage: 'extract_files', status: 'done', startedAt: 1, finishedAt: 2, rowsWritten: 42, error: null },
        { stage: 'embed_code', status: 'skipped', startedAt: 2, finishedAt: 2, rowsWritten: null, error: 'Embedding model not downloaded' },
      ],
    }));
    const w = await mountIndexing();
    expect(embedRow(w).find('[data-stage-message]').text()).toBe('Embedding model not downloaded');
    w.unmount();
  });

  it('shows the chunks embedded when done', async () => {
    const w = await mountIndexing();
    push(ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));
    push(ev(WORKER_MSG.STAGE_PROGRESS, { ...EMBED, done: 400, total: 400, unit: 'chunks' }));
    push(ev(WORKER_MSG.STAGE_COMPLETED, { ...EMBED, rowsWritten: 400, durationMs: 1000 }));
    await flushPromises();
    const row = embedRow(w);
    expect(row.attributes('data-status')).toBe('done');
    expect(row.text()).toContain('400');
    expect(row.text()).toContain('chunks embedded');
    w.unmount();
  });
});
