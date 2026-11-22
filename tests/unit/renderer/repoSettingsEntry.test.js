// @vitest-environment happy-dom
// REPSET-003 (epic 33 FR-190): Repository Settings is the 'repo-settings'
// screen. It opens from the sidebar item under the Repository header (and the
// collapsed rail), the repo name in the title bar and the "Repository
// settings" palette entry, and is a normal navigation-history location.
// None of the entry points exists on Welcome (no repo open).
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

function setup() {
  pinia = createPinia();
  setActivePinia(pinia);
  window.insight = makeBridge();
}
function teardown() {
  w?.unmount();
  w = null;
  delete window.insight;
}

describe('Repository Settings screen entry points (REPSET-003)', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('clicking the repo name in the title bar opens the screen for that repo', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    expect(w.find('[data-repo-settings]').exists()).toBe(false);
    await w.find('[data-titlebar-repo]').trigger('click');
    await flushPromises();
    expect(useInsightStore().scr).toBe('repo-settings');
    const screen = w.find('[data-screen-content] [data-repo-settings]');
    expect(screen.exists()).toBe(true);
    expect(screen.find('[data-repo-settings-name]').text()).toBe('harbor-api');
    expect(screen.find('[data-repo-settings-path]').text()).toBe('C:\\dev\\harbor-api');
    expect(screen.findAll('[data-ignored-chip]').map((c) => c.text().trim())).toEqual(['.ombutocode/']);
  });

  it('the "Repository settings" palette entry opens the screen', async () => {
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
    expect(store.scr).toBe('repo-settings');
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
  });

  it('the store has no rset key or closeRepoSettings any more', () => {
    const store = useInsightStore();
    expect('rset' in store.state).toBe(false);
    expect(store.closeRepoSettings).toBeUndefined();
  });

  it('Escape does not leave the screen (it is not a modal)', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    await w.find('[data-titlebar-repo]').trigger('click');
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(useInsightStore().scr).toBe('repo-settings');
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
  });

  it('Back and Forward work across the screen', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    const store = useInsightStore();
    store.openRepoSettings();
    store.go('overview');
    await flushPromises();
    expect(store.backScreen).toBe('repo-settings');
    store.back();
    await flushPromises();
    expect(store.scr).toBe('repo-settings');
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
    expect(store.backScreen).toBe('inventory');
    store.back();
    await flushPromises();
    expect(store.scr).toBe('inventory');
    expect(w.find('[data-repo-settings]').exists()).toBe(false);
    store.forward();
    await flushPromises();
    expect(store.scr).toBe('repo-settings');
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
    store.forward();
    await flushPromises();
    expect(store.scr).toBe('overview');
  });

  it('Alt+Left on the screen navigates back (no panel to close first)', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    const store = useInsightStore();
    store.openRepoSettings();
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
    await flushPromises();
    expect(store.scr).toBe('inventory');
  });

  it('opening it again while on the screen adds no history entry', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    const store = useInsightStore();
    store.openRepoSettings();
    store.openRepoSettings();
    expect(store.backScreen).toBe('inventory');
  });

  it('on Welcome no entry point is available', async () => {
    mountApp();
    await flushPromises();
    const store = useInsightStore();
    expect(store.scr).toBe('welcome');
    expect(w.find('[data-titlebar-repo]').exists()).toBe(false);
    expect(w.find('[data-nav-repo-settings]').exists()).toBe(false);
    store.setState({ q: '' });
    expect(paletteLabels(store)).not.toContain('Repository settings');
    store.setState({ q: 'repository' });
    expect(paletteLabels(store)).not.toContain('Repository settings');
    store.openRepoSettings();
    expect(store.scr).toBe('welcome');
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

describe('Sidebar "Repository Settings" item (REPSET-003)', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('sits directly under the Repository header, before the Core Insights group, as a board item', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    const item = w.find('[data-nav-repo-settings]');
    expect(item.exists()).toBe(true);
    expect(item.classes()).toContain('om-board-item');
    expect(item.classes()).not.toContain('is-active');
    expect(item.text()).toContain('Repository Settings');
    expect(item.find('.om-board-icon .mdi-folder-cog-outline').exists()).toBe(true);
    // Its block comes right after the header and before the nav groups.
    const block = w.find('[data-sidebar-repo-settings]');
    expect(block.exists()).toBe(true);
    const header = w.find('[data-sidebar-repo-header]').element.parentElement;
    expect(header.nextElementSibling).toBe(block.element);
    expect(block.element.nextElementSibling.textContent).toMatch(/^\s*Core Insights/);
    // A 1px rgba(255,255,255,.06) rule under it.
    const rule = block.element.style;
    expect(rule.borderBottomWidth).toBe('1px');
    expect(rule.borderBottomStyle).toBe('solid');
    expect(rule.borderBottomColor.replace(/\s/g, '')).toMatch(/^rgba\(255,255,255,0?\.06\)$/);
  });

  it('clicking it opens the screen and shows the active state', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    await w.find('[data-nav-repo-settings]').trigger('click');
    await flushPromises();
    expect(useInsightStore().scr).toBe('repo-settings');
    expect(w.find('[data-nav-repo-settings]').classes()).toContain('is-active');
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
  });

  it('in the collapsed rail it sits under the repo icon with the tooltip "Repository settings"', async () => {
    mountApp();
    await flushPromises();
    await openRepo();
    useInsightStore().setState({ collapsed: true });
    await flushPromises();
    const rail = w.find('[data-rail-repo-settings]');
    expect(rail.exists()).toBe(true);
    expect(rail.attributes('title')).toBe('Repository settings');
    expect(rail.classes()).toContain('om-collapsed-item');
    expect(rail.find('.mdi-folder-cog-outline').exists()).toBe(true);
    expect(w.find('[data-rail-repo]').element.nextElementSibling).toBe(rail.element);
    await rail.trigger('click');
    await flushPromises();
    expect(useInsightStore().scr).toBe('repo-settings');
    expect(w.find('[data-rail-repo-settings]').classes()).toContain('is-active');
  });

  it('is hidden on Welcome', async () => {
    mountApp();
    await flushPromises();
    expect(w.find('[data-nav-repo-settings]').exists()).toBe(false);
    expect(w.find('[data-rail-repo-settings]').exists()).toBe(false);
    await openRepo();
    expect(w.find('[data-nav-repo-settings]').exists()).toBe(true);
    useInsightStore().go('welcome');
    await flushPromises();
    expect(w.find('[data-nav-repo-settings]').exists()).toBe(false);
  });
});
