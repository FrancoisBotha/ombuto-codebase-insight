// @vitest-environment happy-dom
// OPINV-009: the sidebar's Repository header opens a repo switcher listing
// repoStore.recents (most recent first), marks the open repo as current,
// opens another recent via repoStore.openPath, offers Open Folder… and
// All repositories…, disables switching while a run is in flight, closes on
// Escape / outside click, and resets renderer state keyed to the old repo.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AppSidebar from '../../../src/renderer/components/shell/AppSidebar.vue';
import App from '../../../src/renderer/App.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const NOW_S = Math.floor(Date.now() / 1000);
const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main', committedAt: 1, lastAnalysedAt: NOW_S - 3600 };
const BETA = { path: 'C:\\dev\\beta', repoId: 'rb', name: 'beta', headSha: 'bbbbbbb2222', branch: 'dev', committedAt: 1, lastAnalysedAt: NOW_S - 2 * 86400 };
// Most recently opened first: alpha (open now), then beta.
const RECENTS = [
  { repoId: 'rb', path: BETA.path, displayName: 'beta', lastOpenedAt: NOW_S - 86400, lastAnalysedAt: NOW_S - 2 * 86400 },
  { repoId: 'ra', path: ALPHA.path, displayName: 'alpha', lastOpenedAt: NOW_S - 60, lastAnalysedAt: NOW_S - 3600 },
];

function makeBridge() {
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(async () => ({ ok: false, reason: 'cancelled', message: '' })),
      openPath: vi.fn(async (p) => (p === BETA.path
        ? { ok: true, status: 'ready', repo: BETA, run: { runId: 2, status: 'done' } }
        : { ok: true, status: 'indexing', repo: ALPHA, run: null })),
      openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(),
      info: vi.fn(async () => null),
    },
    recents: { list: vi.fn(async () => RECENTS), remove: vi.fn() },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
  };
}

let pinia;
let wrapper;
async function mountSidebar({ indexing = false } = {}) {
  const repoStore = useRepoStore();
  await repoStore.setOpened({ ok: true, status: 'ready', repo: ALPHA, run: { runId: 1, status: 'done' } });
  repoStore.recents = RECENTS.slice();
  if (indexing) repoStore.run = { ...repoStore.run, status: 'running' };
  useInsightStore().go('inventory');
  wrapper = mount(AppSidebar, { attachTo: document.body, global: { plugins: [pinia] } });
  await flushPromises();
  return wrapper;
}
async function openSwitcher(w) {
  await w.find('[data-sidebar-repo]').trigger('click');
  await flushPromises();
}
const rows = (w) => w.findAll('[data-switcher-recent]');

describe('sidebar repo switcher', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    window.insight = makeBridge();
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('is closed until the Repository header is clicked', async () => {
    const w = await mountSidebar();
    expect(w.find('[data-repo-switcher]').exists()).toBe(false);
    await openSwitcher(w);
    expect(w.find('[data-repo-switcher]').exists()).toBe(true);
  });

  it('lists both recents, most recent first, with name, path and last-analysed time', async () => {
    const w = await mountSidebar();
    await openSwitcher(w);
    const r = rows(w);
    expect(r).toHaveLength(2);
    expect(r[0].text()).toContain('alpha');
    expect(r[0].text()).toContain('C:\\dev\\alpha');
    expect(r[0].text()).toContain('Analysed 1h ago');
    expect(r[1].text()).toContain('beta');
    expect(r[1].text()).toContain('C:\\dev\\beta');
    expect(r[1].text()).toContain('Analysed 2d ago');
  });

  it('marks the open repo as current and does not open it on click', async () => {
    const w = await mountSidebar();
    await openSwitcher(w);
    const current = rows(w).find((r) => r.attributes('data-current') !== undefined);
    expect(current).toBeDefined();
    expect(current.text()).toContain('alpha');
    expect(current.text()).toContain('Current');
    expect(current.attributes('aria-disabled')).toBe('true');
    await current.trigger('click');
    await flushPromises();
    expect(window.insight.repo.openPath).not.toHaveBeenCalled();
  });

  it('choosing another recent calls repoStore.openPath(path) and lands on Overview', async () => {
    const w = await mountSidebar();
    const repoStore = useRepoStore();
    const spy = vi.spyOn(repoStore, 'openPath');
    await openSwitcher(w);
    const beta = rows(w).find((r) => r.text().includes('beta'));
    await beta.trigger('click');
    await flushPromises();
    expect(spy).toHaveBeenCalledWith(BETA.path);
    expect(window.insight.repo.openPath).toHaveBeenCalledWith(BETA.path);
    expect(repoStore.repo.repoId).toBe('rb');
    expect(useInsightStore().scr).toBe('overview');
    expect(w.find('[data-repo-switcher]').exists()).toBe(false);
    expect(w.find('[data-sidebar-repo]').text()).toBe('beta');
  });

  it('disables switching while a run is in progress, with a hint', async () => {
    const w = await mountSidebar({ indexing: true });
    await openSwitcher(w);
    expect(w.find('[data-repo-switcher]').text()).toContain('Wait for the analysis to finish');
    const beta = rows(w).find((r) => r.text().includes('beta'));
    expect(beta.attributes('aria-disabled')).toBe('true');
    await beta.trigger('click');
    await flushPromises();
    expect(window.insight.repo.openPath).not.toHaveBeenCalled();
  });

  it('has Open Folder… (⌘O) and All repositories…', async () => {
    const w = await mountSidebar();
    await openSwitcher(w);
    const openFolder = w.find('[data-switcher-open-folder]');
    expect(openFolder.text()).toContain('Open Folder…');
    expect(openFolder.text()).toContain('⌘O');
    await openFolder.trigger('click');
    await flushPromises();
    expect(window.insight.repo.openDialog).toHaveBeenCalledTimes(1);

    await openSwitcher(w);
    await w.find('[data-switcher-all]').trigger('click');
    await flushPromises();
    expect(useInsightStore().scr).toBe('welcome');
  });

  it('closes on Escape and on an outside click', async () => {
    const w = await mountSidebar();
    await openSwitcher(w);
    expect(w.find('[data-repo-switcher]').exists()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushPromises();
    expect(w.find('[data-repo-switcher]').exists()).toBe(false);

    await openSwitcher(w);
    expect(w.find('[data-repo-switcher]').exists()).toBe(true);
    // Clicks inside the menu do not close it.
    w.find('[data-repo-switcher]').element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
    expect(w.find('[data-repo-switcher]').exists()).toBe(true);
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
    expect(w.find('[data-repo-switcher]').exists()).toBe(false);
  });

  it('opens from the collapsed rail repo icon', async () => {
    const w = await mountSidebar();
    useInsightStore().setState({ collapsed: true });
    await flushPromises();
    await w.find('[data-rail-repo]').trigger('click');
    await flushPromises();
    expect(w.find('[data-repo-switcher]').exists()).toBe(true);
    expect(rows(w)).toHaveLength(2);
  });
});

describe('switching repo resets renderer state keyed to the old repo', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    window.insight = makeBridge();
  });
  afterEach(() => {
    delete window.insight;
  });

  it('clears file selection, explorer state and palette files, and remounts the screen', async () => {
    const w = mount(App, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } } });
    await flushPromises();
    const repoStore = useRepoStore();
    const insight = useInsightStore();
    await repoStore.setOpened({ ok: true, status: 'ready', repo: ALPHA, run: { runId: 1, status: 'done' } });
    insight.go('inventory');
    insight.setState({ fsel: 'src/alpha.js', topen: { src: true }, tq: 'alp', palFiles: [{ path: 'src/alpha.js' }], cxSel: 'alphaFn', unitLang: 'ts' });
    await flushPromises();
    const callsBefore = window.insight.inventory.summary.mock.calls.length;

    await repoStore.openPath(BETA.path);
    await flushPromises();

    expect(insight.state.fsel).toBeUndefined();
    expect(insight.state.topen).toBeUndefined();
    expect(insight.state.tq).toBeUndefined();
    expect(insight.state.palFiles).toBeUndefined();
    expect(insight.state.cxSel).toBeUndefined();
    expect(insight.state.unitLang).toBeUndefined();
    // The switch lands on Overview (epic 5 FR-032); Size & Inventory then
    // reloads for the new repo.
    expect(insight.scr).toBe('overview');
    insight.go('inventory');
    await flushPromises();
    expect(window.insight.inventory.summary.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(w.find('[data-sidebar-repo]').text()).toBe('beta');
    expect(w.text()).not.toContain('alpha');
    w.unmount();
  });
});
