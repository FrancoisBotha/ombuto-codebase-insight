// @vitest-environment happy-dom
// CDIAG-010 (epic 17 scope "Entry points", FR-114, FR-115): the ways into a
// computed diagram from other screens, and back out of one.
//   Files → Dependencies tab → "Open as diagram"            import neighbourhood of the file
//   Hotspots inspector → Changes Together With → "Open as diagram"  co-change of the file
//   Architecture module inspector → "Class diagram"         class diagram of the module
// Each goes to Diagrams with store.openDiagram(type, scope, options). The
// store's openCommit opens a git-graph commit in Commit History, which keeps
// that commit selected even when it is not on the first page of the list.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import FileView from '../../../src/renderer/views/FileView.vue';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import HistoryView from '../../../src/renderer/views/HistoryView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner, runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';
import { cardKey } from '../../../src/renderer/lib/diagramGalleryModel.js';

const SHA = 'a'.repeat(40);
const elk = new ELK();

let pinia;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  delete window.insight;
  setModuleLayoutRunner(null);
  document.body.innerHTML = '';
});

const mountWith = (component, state = {}) => {
  const store = useInsightStore();
  store.setState(state);
  const wrapper = mount(component, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } }, attachTo: document.body });
  return { wrapper, store };
};

async function until(fn, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    await flushPromises();
    if (fn()) return;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('store.openDiagram', () => {
  it('goes to Diagrams with the type, scope and options, selecting that diagram on the canvas', () => {
    const store = useInsightStore();
    store.setState({ dtab: 'source' });
    store.openDiagram('cochange', { kind: 'file', path: 'src/a.js' });
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dtab).toBe('canvas');
    expect(store.state.dgOpen).toMatchObject({ type: 'cochange', scope: { kind: 'file', path: 'src/a.js' }, options: {} });
    expect(store.state.diagram).toBe(cardKey('cochange', { kind: 'file', path: 'src/a.js' }));
    const first = store.state.dgOpen.key;
    store.openDiagram('cochange', { kind: 'file', path: 'src/a.js' }, { hops: 2 });
    expect(store.state.dgOpen.key).not.toBe(first);
    expect(store.state.dgOpen.options).toEqual({ hops: 2 });
  });

  it('openModule, openPackage and openCommit go to Architecture, Dependencies and Commit History', () => {
    const store = useInsightStore();
    store.openModule('src/billing');
    expect(store.state).toMatchObject({ screen: 'architecture', arch: 'module', node: 'src/billing' });
    store.openPackage('vitest');
    expect(store.state).toMatchObject({ screen: 'deps', depTab: 'packages', depQ: 'vitest' });
    store.openCommit('b'.repeat(40));
    expect(store.state).toMatchObject({ screen: 'history', gsel: 'b'.repeat(40), gfocus: 'b'.repeat(40) });
  });
});

describe('Files → Dependencies → Open as diagram', () => {
  const file = (path) => ({ type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path, language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false });
  function bridge() {
    window.insight = {
      files: {
        tree: async () => ({ commitSha: SHA, fileCount: 1, children: [file('src/b/three.js')] }),
        content: async (p) => ({ ...file(p), content: 'a\n' }),
        search: async () => [],
        metrics: async () => null,
        dependencies: async (p) => ({
          commitSha: SHA, path: p, modulePath: 'src/b', inCycle: false, cycleId: null,
          imports: [{ path: 'src/a/one.js', modulePath: 'src/a', importCount: 2, inCycle: false }], importers: [],
        }),
      },
      history: { status: async () => null },
    };
  }

  it('opens the file\'s import neighbourhood (1 hop)', async () => {
    bridge();
    const { wrapper, store } = mountWith(FileView, { fsel: 'src/b/three.js', ftab: 'deps' });
    await flushPromises();
    const btn = wrapper.get('[data-test="fl-deps-diagram"]');
    expect(btn.text()).toBe('Open as diagram');
    await btn.trigger('click');
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'import_neighbourhood', scope: { kind: 'file', path: 'src/b/three.js' }, options: { hops: 1 } });
    wrapper.unmount();
  });
});

describe('Hotspots → Changes Together With → Open as diagram', () => {
  const PATH = 'src/core/engine.js';
  function bridge(partners) {
    window.insight = {
      hotspots: {
        summary: vi.fn(async () => ({
          commitSha: SHA, metric: 'churn_x_complexity', historyAvailable: true, headCommittedAt: 1_760_000_000, fixKeywords: ['fix'],
          files: [{
            rank: 1, path: PATH, modulePath: 'src/core', language: 'javascript', lines: 100, loc: 100, functionCount: 1, complexitySum: 10, complexityMax: 10,
            churnCommits: 3, churnLines: null, firstCommitAt: null, lastCommitAt: null, codeAgeDays: 1, fixCommits: 0, authorCount: null, busFactor: null,
            topOwnerName: null, topOwnerShare: null, isTest: false, isGenerated: false, metrics: { churn_x_complexity: 30, complexity: 10 },
          }],
        })),
        fileTimeline: vi.fn(async () => null),
        fileOwnership: vi.fn(async () => null),
        cochange: vi.fn(async (p) => ({ commitSha: SHA, path: p, partners })),
      },
      history: { status: async () => ({ commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' }) },
    };
  }

  it('opens the selected file\'s co-change graph', async () => {
    bridge([{ path: 'src/core/parser.js', coCommits: 8, support: 0.08, confidence: 0.71, hasImportEdge: false }]);
    const { wrapper, store } = mountWith(HotspotsView, { sel: PATH });
    await flushPromises();
    const btn = wrapper.get('[data-test="hs-cochange"]').get('[data-test="hs-cochange-diagram"]');
    expect(btn.text()).toBe('Open as diagram');
    await btn.trigger('click');
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'cochange', scope: { kind: 'file', path: PATH } });
    wrapper.unmount();
  });

  it('is not offered when the file has no co-change partners', async () => {
    bridge([]);
    const { wrapper } = mountWith(HotspotsView, { sel: PATH });
    await flushPromises();
    expect(wrapper.find('[data-test="hs-cochange-diagram"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('Architecture module inspector → Class diagram', () => {
  const mod = (path, over = {}) => ({ path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null, ...over });

  it('opens the module\'s class diagram', async () => {
    setModuleLayoutRunner((g) => runElkLayout(elk, g));
    window.insight = {
      architecture: {
        moduleGraph: () => Promise.resolve({
          commitSha: SHA, modules: [mod('src/billing'), mod('src/shared')], edges: [{ from: 'src/billing', to: 'src/shared', importCount: 1, inCycle: false }],
          cycles: [], unresolvedImports: { resolved: 1, unresolved: 0, total: 1, share: 0 },
        }),
        module: () => Promise.resolve(null),
      },
    };
    const { wrapper, store } = mountWith(ArchitectureView, { node: 'src/billing' });
    await until(() => wrapper.find('[data-test="ar-class-diagram"]').exists());
    const btn = wrapper.get('[data-inspector]').get('[data-test="ar-class-diagram"]');
    expect(btn.text()).toBe('Class diagram');
    await btn.trigger('click');
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'class', scope: { kind: 'module', path: 'src/billing' } });
    wrapper.unmount();
  });
});

describe('git graph commit → Commit History', () => {
  it('keeps a commit opened from the git graph selected when it is not on the first page', async () => {
    const commits = Array.from({ length: 150 }, (_, i) => ({
      sha: `c${String(i).padStart(39, '0')}`, parentShas: i < 149 ? [`c${String(i + 1).padStart(39, '0')}`] : [], subject: `Commit ${i}`,
      authorName: 'dev', authoredAt: 1_760_000_000 - i, committedAt: 1_760_000_000 - i, linesAdded: 1, linesDeleted: 1, filesChanged: 1, isMerge: false, isRevert: false,
    }));
    const detailCalls = [];
    window.insight = {
      explanations: { get: async () => ({ ok: true, explanation: null }), generate: async () => ({ ok: false, code: 'x', message: 'x' }) },
      history: {
        status: async () => ({ commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' }),
        stats: async () => null,
        heatmap: async () => null,
        insights: async () => null,
        commits: async (o = {}) => {
          const offset = o.offset ?? 0;
          const limit = o.limit ?? 100;
          const page = commits.slice(offset, offset + limit);
          return { commitSha: SHA, historyAvailable: true, firstParent: false, offset, limit, total: commits.length, hasMore: offset + page.length < commits.length, commits: page };
        },
        commit: async (sha) => {
          detailCalls.push(sha);
          const c = commits.find((x) => x.sha === sha);
          return c ? { commitSha: SHA, sha, parentShas: c.parentShas, subject: c.subject, body: null, message: c.subject, authorName: 'dev', authorEmail: 'x@y', authoredAt: c.authoredAt, committerName: 'dev', committerEmail: 'x@y', committedAt: c.committedAt, linesAdded: 1, linesDeleted: 1, isMerge: false, isRevert: false, notes: [], files: [] } : null;
        },
      },
    };
    const store = useInsightStore();
    const old = commits[120].sha;
    store.openCommit(old);
    const { wrapper } = mountWith(HistoryView);
    await flushPromises();
    await flushPromises();
    expect(store.state.gsel).toBe(old);
    expect(detailCalls).toContain(old);
    wrapper.unmount();
  });
});
