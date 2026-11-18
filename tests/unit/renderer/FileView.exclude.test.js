// @vitest-environment happy-dom
// EXCL-006 (epic 15 FR-097): Files explorer folder rows offer "Exclude from
// analysis" (hover icon and context menu; never on file rows). It appends
// '<folder>/' to the open repo's exclusions through setExclusions(), toasts
// "Excluded <folder>/ · re-analyse to apply" with a "Re-analyse now" action
// that runs the ⌘R refresh flow, and adds nothing for a folder an existing
// pattern already covers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };

const file = (path) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: 'javascript', lines: 2, bytes: 20, isBinary: false, isGenerated: false,
});
const dir = (path, children) => ({
  type: 'dir', name: path.slice(path.lastIndexOf('/') + 1), path, children,
  fileCount: children.length, lines: 0, bytes: 0,
});

const TREE = {
  commitSha: 'a'.repeat(40),
  fileCount: 3,
  children: [
    dir('.ombutocode', [file('.ombutocode/a.json')]),
    dir('tools', [dir('tools/legacy', [file('tools/legacy/x.js')])]),
    file('README.md'),
  ],
};

function makeBridge(saved = []) {
  return {
    files: { tree: vi.fn(async () => TREE), content: vi.fn(async () => null), search: vi.fn(async () => []) },
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: saved, applied: saved, excludedFiles: 0, pending: false })),
      setExclusions: vi.fn(async (patterns) => ({ ok: true, patterns, pending: true })),
    },
  };
}

const CodeViewStub = { props: ['code'], template: '<pre>{{ code }}</pre>' };

let pinia;
let wrapper;

async function mountFiles() {
  useRepoStore().repo = ALPHA;
  useInsightStore().setState({ topen: { tools: true } });
  wrapper = mount(FileView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } },
  });
  await flushPromises();
  return wrapper;
}

const rowFor = (w, path) => w.find(`[data-tree-row][data-path="${path}"]`);

describe('Files explorer → Exclude from analysis (EXCL-006)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('puts the hover action on folder rows only, with the tooltip', async () => {
    window.insight = makeBridge();
    const w = await mountFiles();
    const folder = rowFor(w, '.ombutocode');
    expect(folder.exists()).toBe(true);
    const act = folder.find('[data-exclude-folder]');
    expect(act.exists()).toBe(true);
    expect(act.attributes('title')).toBe('Exclude from analysis');
    const fileRow = rowFor(w, 'README.md');
    expect(fileRow.exists()).toBe(true);
    expect(fileRow.find('[data-exclude-folder]').exists()).toBe(false);
  });

  it('offers a context-menu item on folders, not on files', async () => {
    window.insight = makeBridge();
    const w = await mountFiles();
    await rowFor(w, 'README.md').trigger('contextmenu');
    expect(w.find('[data-tree-menu]').exists()).toBe(false);
    await rowFor(w, 'tools/legacy').trigger('contextmenu', { clientX: 10, clientY: 20 });
    const item = w.find('[data-tree-menu] [data-menu-exclude]');
    expect(item.exists()).toBe(true);
    expect(item.text()).toContain('Exclude from analysis');
    await item.trigger('click');
    await flushPromises();
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['tools/legacy/']);
    expect(w.find('[data-tree-menu]').exists()).toBe(false);
  });

  it('appends <folder>/ to the saved list and toasts with a Re-analyse now action', async () => {
    window.insight = makeBridge(['*.min.js']);
    const w = await mountFiles();
    await rowFor(w, '.ombutocode').find('[data-exclude-folder]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['*.min.js', '.ombutocode/']);
    // The click must not also toggle / select the row.
    const store = useInsightStore();
    expect(store.state.toast).toBe('Excluded .ombutocode/ · re-analyse to apply');
    expect(store.state.toastAction?.label).toBe('Re-analyse now');
  });

  it('runs the refresh flow from the toast action', async () => {
    window.insight = makeBridge();
    const w = await mountFiles();
    await rowFor(w, '.ombutocode').find('[data-exclude-folder]').trigger('click');
    await flushPromises();
    const store = useInsightStore();
    await store.state.toastAction.run();
    await flushPromises();
    expect(window.insight.repo.refresh).toHaveBeenCalled();
    expect(store.scr).toBe('indexing');
    expect(store.state.toast).toBeNull();
  });

  it('adds nothing for a folder an existing pattern already covers', async () => {
    window.insight = makeBridge(['tools/']);
    const w = await mountFiles();
    await rowFor(w, 'tools/legacy').find('[data-exclude-folder]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.setExclusions).not.toHaveBeenCalled();
    const store = useInsightStore();
    expect(store.state.toast).toBe('tools/legacy/ is already excluded');
    expect(store.state.toastAction ?? null).toBeNull();
  });

  it('shows the save error instead of the success toast', async () => {
    window.insight = makeBridge();
    window.insight.settings.setExclusions = vi.fn(async () => ({ ok: false, message: 'Disk full' }));
    const w = await mountFiles();
    await rowFor(w, '.ombutocode').find('[data-exclude-folder]').trigger('click');
    await flushPromises();
    expect(useInsightStore().state.toast).toBe('Disk full');
  });
});
