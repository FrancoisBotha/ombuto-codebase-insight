// @vitest-environment happy-dom
// EXCL-009 (epic 15 §14): Repository Settings opens from the repo name in the
// title bar and from the "Repository settings" palette entry. Neither entry
// point exists on Welcome (no repo open).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import App from '../../../src/renderer/App.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { palItems } from '../../../src/renderer/lib/palette.js';

const REPO = { path: 'C:\\dev\\harbor-api', repoId: 'id1', name: 'harbor-api', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: null };

function makeBridge() {
  return {
    getAppInfo: async () => ({ name: 'insight', version: '9.9.9' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(), openPath: vi.fn(), openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null })),
      info: vi.fn(async () => ({ ...REPO, analysedAt: null, fileCount: 1, lastRun: null })),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: ['.ombutocode/'], applied: ['.ombutocode/'], excludedFiles: 4, pending: false })),
      setExclusions: vi.fn(),
    },
  };
}

let pinia;
let w;
function mountApp() {
  w = mount(App, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } } });
  return w;
}
async function openRepo() {
  await useRepoStore().setOpened({ ok: true, status: 'ready', repo: REPO, run: { runId: 1, status: 'done' } });
  useInsightStore().go('inventory');
  await flushPromises();
}
const paletteLabels = (store) => palItems(store).filter((i) => !i.header).map((i) => i.label);

describe('Repository Settings entry points (EXCL-009)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    window.insight = makeBridge();
  });
  afterEach(() => {
    w?.unmount();
    w = null;
    delete window.insight;
  });

  it('clicking the repo name in the title bar opens the panel for that repo', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    expect(w.find('[data-repo-settings]').exists()).toBe(false);
    await w.find('[data-titlebar-repo]').trigger('click');
    await flushPromises();
    const panel = w.find('[data-repo-settings]');
    expect(panel.exists()).toBe(true);
    expect(panel.find('[data-repo-settings-name]').text()).toBe('harbor-api');
    expect(panel.find('[data-repo-settings-path]').text()).toBe('C:\\dev\\harbor-api');
    expect(panel.findAll('[data-ignored-chip]').map((c) => c.text().trim())).toEqual(['.ombutocode/']);
  });

  it('the "Repository settings" palette entry opens the panel', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    const store = useInsightStore();
    store.setState({ pal: true, q: 'repository settings', pi: 0 });
    const item = palItems(store).find((i) => i.label === 'Repository settings');
    expect(item).toBeTruthy();
    item.run();
    await flushPromises();
    expect(store.state.pal).toBe(false);
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
  });

  it('Escape closes the panel', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    await w.find('[data-titlebar-repo]').trigger('click');
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(w.find('[data-repo-settings]').exists()).toBe(false);
  });

  it('on Welcome neither entry point is available', async () => {
    mountApp();
    await flushPromises();
    const store = useInsightStore();
    expect(store.scr).toBe('welcome');
    expect(w.find('[data-titlebar-repo]').exists()).toBe(false);
    store.setState({ q: '' });
    expect(paletteLabels(store)).not.toContain('Repository settings');
    store.setState({ q: 'repository' });
    expect(paletteLabels(store)).not.toContain('Repository settings');
  });

  it('the panel is not shown on Welcome even if asked for', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    await w.find('[data-titlebar-repo]').trigger('click');
    await flushPromises();
    useInsightStore().go('welcome');
    await flushPromises();
    expect(w.find('[data-repo-settings]').exists()).toBe(false);
    expect(useInsightStore().state.rset).toBeFalsy();
  });

  it('with a repo open the palette lists "Repository settings"', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    const store = useInsightStore();
    store.setState({ q: '' });
    expect(paletteLabels(store)).toContain('Repository settings');
  });
});
