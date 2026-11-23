// @vitest-environment happy-dom
// RAILS-009 (epic 31 §6, NFR-062): Indexing shows "Rails app detected at
// <root> · N routes (M skipped as dynamic) · K constants unresolved" for each
// detected app, read from the Rails detection record (metric_rails_app over
// the pipeline:rails-apps bridge), and nothing Rails-related otherwise.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const REPO = { path: 'C:\\dev\\shop', repoId: 'id1', name: 'shop', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: null };

function makeBridge(railsApps) {
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(), openPath: vi.fn(), openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(async () => ({ ok: true, status: 'ready', repo: REPO, run: null })),
      info: vi.fn(async () => ({ ...REPO, analysedAt: null, fileCount: 0, lastRun: null })),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: {
      status: vi.fn(async () => null),
      railsApps: vi.fn(async () => railsApps),
      onEvent: vi.fn(() => () => {}),
    },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
  };
}

let pinia;
async function mountIndexing() {
  const repoStore = useRepoStore();
  repoStore.start();
  await repoStore.setOpened({ ok: true, status: 'ready', repo: REPO, run: null });
  useInsightStore().go('indexing');
  const w = mount(IndexingView, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return w;
}

describe('IndexingView · Rails detection note (RAILS-009)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    useRepoStore().stop();
    delete window.insight;
  });

  it('shows one note line per detected Rails app, from the detection record', async () => {
    window.insight = makeBridge([
      { root: '', detectedVia: ['gemfile_lock'], routeCount: 12, skippedRouteCount: 0, resolvedConstantCount: 30, unresolvedConstantCount: 2 },
      { root: 'apps/admin', detectedVia: ['application_rb'], routeCount: 42, skippedRouteCount: 3, resolvedConstantCount: 90, unresolvedConstantCount: 7 },
    ]);
    const w = await mountIndexing();
    expect(window.insight.run.railsApps).toHaveBeenCalled();
    const lines = w.findAll('[data-rails-app]');
    expect(lines.map((l) => l.text())).toEqual([
      'Rails app detected at the repository root · 12 routes (0 skipped as dynamic) · 2 constants unresolved',
      'Rails app detected at apps/admin · 42 routes (3 skipped as dynamic) · 7 constants unresolved',
    ]);
    expect(lines[1].attributes('data-rails-app')).toBe('apps/admin');
    w.unmount();
  });

  it('shows nothing Rails-related for a non-Rails repo', async () => {
    window.insight = makeBridge([]);
    const w = await mountIndexing();
    expect(w.find('[data-rails-note]').exists()).toBe(false);
    expect(w.text()).not.toMatch(/Rails/);
    w.unmount();
  });

  it('shows nothing Rails-related when the bridge has no Rails query', async () => {
    const bridge = makeBridge([]);
    delete bridge.run.railsApps;
    window.insight = bridge;
    const w = await mountIndexing();
    expect(w.find('[data-rails-note]').exists()).toBe(false);
    expect(w.text()).not.toMatch(/Rails/);
    w.unmount();
  });
});
