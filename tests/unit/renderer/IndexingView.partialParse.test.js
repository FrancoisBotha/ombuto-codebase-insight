// @vitest-environment happy-dom
// CCPP-002 (epic 53 D2, §6): the Pipeline screen shows "n C/C++ files parsed
// partially (macros)" for the open commit, from the pipeline:parse-summary
// bridge (src/main/queries/parseQueries.js), and nothing when there are none.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { partialParseNote } from '../../../src/renderer/lib/partialParseNoteModel.js';

const REPO = { path: 'C:\\dev\\lib', repoId: 'id1', name: 'lib', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: null };

function makeBridge(parseSummary) {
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
      railsApps: vi.fn(async () => []),
      parseSummary: vi.fn(async () => parseSummary),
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

describe('partialParseNote', () => {
  it('words the count, singular and plural, and is null for none', () => {
    expect(partialParseNote({ partialCFamilyFiles: 3 })).toBe('3 C/C++ files parsed partially (macros)');
    expect(partialParseNote({ partialCFamilyFiles: 1 })).toBe('1 C/C++ file parsed partially (macros)');
    expect(partialParseNote({ partialCFamilyFiles: 1200 })).toBe(`${(1200).toLocaleString()} C/C++ files parsed partially (macros)`);
    expect(partialParseNote({ partialCFamilyFiles: 0 })).toBeNull();
    expect(partialParseNote(null)).toBeNull();
    expect(partialParseNote({ partialCFamilyFiles: 'x' })).toBeNull();
  });
});

describe('IndexingView · partially parsed C/C++ files (D2)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    useRepoStore().stop();
    delete window.insight;
  });

  it('shows the count of partially parsed C/C++ files', async () => {
    window.insight = makeBridge({ partialCFamilyFiles: 4 });
    const w = await mountIndexing();
    expect(window.insight.run.parseSummary).toHaveBeenCalled();
    expect(w.find('[data-partial-parse-note]').text()).toBe('4 C/C++ files parsed partially (macros)');
    w.unmount();
  });

  it('shows nothing when no file was parsed partially', async () => {
    window.insight = makeBridge({ partialCFamilyFiles: 0 });
    const w = await mountIndexing();
    expect(w.find('[data-partial-parse-note]').exists()).toBe(false);
    w.unmount();
  });

  it('shows nothing when the bridge has no parse summary', async () => {
    const bridge = makeBridge(null);
    delete bridge.run.parseSummary;
    window.insight = bridge;
    const w = await mountIndexing();
    expect(w.find('[data-partial-parse-note]').exists()).toBe(false);
    w.unmount();
  });
});
