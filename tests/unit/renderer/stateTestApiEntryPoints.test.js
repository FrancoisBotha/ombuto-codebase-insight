// @vitest-environment happy-dom
// STAPI-009 (epic 20 FR-143): the ways into the Epic 20 diagrams.
//   Diagrams gallery        State machines, Test map and API surface (Route
//                           surface and Module API) groups, each only when
//                           there is data for it
//   "+ Generate diagram"    state machine (pick a machine), test map (module,
//                           folder or repo), route surface (repo) and module
//                           API (module); unavailable types are disabled with
//                           the reason
//   Code Quality → Tests    "Test map" opens the test map for the current scope
//   Architecture inspector  "Public API" opens that module's API diagram
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner, runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';
import {
  stateTestApiGroups, stateTestApiGenerateOptions, stateTestApiScopeOptions, machineChoices,
  stateTestApiPathSuggestions, stateTestApiGenerateRequest, testMapEntryScope, moduleApiEntryScope,
  API_SURFACE_LABEL, STATE_TEST_API_TYPES,
} from '../../../src/renderer/lib/stateTestApiModel.js';
import { testMapList } from '../../fixtures/diagrams/testMapModels.js';
import { stateMachineList } from '../../fixtures/diagrams/stateMachineModels.js';
import { moduleApiList } from '../../fixtures/diagrams/moduleApiModels.js';
import { routeSurfaceList } from '../../fixtures/diagrams/routeSurfaceModels.js';

const SHA = 'b'.repeat(40);
const elk = new ELK();

/** diagrams:list with every Epic 20 group carrying data. */
function fullList() {
  return {
    commitSha: SHA,
    groups: [],
    callGroups: [],
    routes: [],
    stateGroups: stateMachineList().stateGroups,
    testGroups: testMapList().testGroups,
    apiGroups: moduleApiList().apiGroups,
    surfaceGroups: routeSurfaceList().surfaceGroups,
  };
}

/** diagrams:list where main reports the Epic 20 groups but none has data. */
function emptyList() {
  const l = fullList();
  l.stateGroups[0] = { ...l.stateGroups[0], diagrams: [] };
  l.testGroups = testMapList({ available: false }).testGroups;
  l.apiGroups[0] = { ...l.apiGroups[0], available: false, reason: 'Waiting for Transform structure & history', diagrams: [] };
  l.surfaceGroups[0] = { ...l.surfaceGroups[0], diagrams: [] };
  return l;
}

let pinia;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  setModuleLayoutRunner((g) => runElkLayout(elk, g));
});
afterEach(() => {
  setModuleLayoutRunner(null);
  delete window.insight;
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
}

function diagramsBridge(list = fullList()) {
  const calls = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(structuredClone(list)),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        return Promise.resolve(null);
      },
    },
  };
  return { calls };
}

async function mountDiagrams() {
  const store = useInsightStore();
  const wrapper = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return { wrapper, store };
}

const labels = (w) => w.findAll('[data-test="dg-group-label"]').map((x) => x.text());

// --- gallery groups ------------------------------------------------------------------------

describe('gallery groups (model)', () => {
  it('lists State machines, Test map, then the API surface (Route surface, Module API) when each has data', () => {
    const groups = stateTestApiGroups(fullList(), null);
    expect(groups.map((g) => g.type)).toEqual(['state_machine', 'test_map', 'route_surface', 'module_api']);
    expect(groups.map((g) => g.label)).toEqual(['State machines', 'Test map', 'Route surface', 'Module API']);
    expect(groups.map((g) => g.section ?? null)).toEqual([null, null, API_SURFACE_LABEL, API_SURFACE_LABEL]);
    expect(groups.map((g) => g.heading ?? null)).toEqual([null, null, API_SURFACE_LABEL, null]);
    expect(groups.every((g) => g.cards.length > 0)).toBe(true);
  });

  it('leaves out every group without data (unavailable, or available with no cards)', () => {
    expect(stateTestApiGroups(emptyList(), null)).toEqual([]);
    expect(stateTestApiGroups({ groups: [] }, null)).toEqual([]);
    expect(stateTestApiGroups(null, null)).toEqual([]);
  });

  it('gives the API surface heading to Module API when it is the only API group with data', () => {
    const l = fullList();
    l.surfaceGroups[0] = { ...l.surfaceGroups[0], diagrams: [] };
    const groups = stateTestApiGroups(l, null);
    const api = groups.find((g) => g.type === 'module_api');
    expect(api.heading).toBe(API_SURFACE_LABEL);
    expect(groups.find((g) => g.type === 'route_surface')).toBeUndefined();
  });

  it('marks the selected card', () => {
    const groups = stateTestApiGroups(fullList(), null);
    const key = groups[1].cards[1].key;
    const again = stateTestApiGroups(fullList(), key);
    expect(again[1].cards[1].selected).toBe(true);
    expect(again[0].cards.some((c) => c.selected)).toBe(false);
  });
});

describe('gallery groups (Diagrams screen)', () => {
  it('shows State machines, Test map and an API surface section with Route surface and Module API', async () => {
    diagramsBridge();
    const { wrapper: w } = await mountDiagrams();
    const l = labels(w);
    expect(l).toEqual(expect.arrayContaining(['State machines', 'Test map', 'Route surface', 'Module API']));
    expect(l.indexOf('State machines')).toBeLessThan(l.indexOf('Test map'));
    expect(l.indexOf('Test map')).toBeLessThan(l.indexOf('Route surface'));
    expect(l.indexOf('Route surface')).toBeLessThan(l.indexOf('Module API'));
    const heading = w.findAll('[data-test="dg-section-label"]');
    expect(heading.map((h) => h.text())).toEqual(['API surface']);
    w.unmount();
  });

  it('shows none of them when there is no data for them', async () => {
    diagramsBridge(emptyList());
    const { wrapper: w } = await mountDiagrams();
    const l = labels(w);
    for (const label of ['State machines', 'Test map', 'Route surface', 'Module API']) expect(l).not.toContain(label);
    expect(w.find('[data-test="dg-section-label"]').exists()).toBe(false);
    w.unmount();
  });
});

// --- "+ Generate diagram" ------------------------------------------------------------------

describe('"+ Generate diagram" options (model)', () => {
  it('offers state machine, test map, route surface and module API, available when there is data', () => {
    const opts = stateTestApiGenerateOptions(fullList());
    expect(opts.map((o) => o.type)).toEqual(['state_machine', 'test_map', 'route_surface', 'module_api']);
    expect(STATE_TEST_API_TYPES).toEqual(['state_machine', 'test_map', 'route_surface', 'module_api']);
    expect(opts.every((o) => o.available && o.reason === null)).toBe(true);
    expect(opts.map((o) => o.label)).toEqual(['State machine', 'Test map', 'Route surface', 'Module API']);
  });

  it('disables a type with the reason when it has no data or is unavailable', () => {
    const opts = Object.fromEntries(stateTestApiGenerateOptions(emptyList()).map((o) => [o.type, o]));
    expect(opts.state_machine).toMatchObject({ available: false });
    expect(opts.state_machine.reason).toMatch(/XState/);
    expect(opts.test_map).toMatchObject({ available: false, reason: 'Waiting for Transform structure & history' });
    expect(opts.module_api).toMatchObject({ available: false, reason: 'Waiting for Transform structure & history' });
    expect(opts.route_surface.available).toBe(false);
    expect(opts.route_surface.reason).toMatch(/No HTTP routes/);
    const none = stateTestApiGenerateOptions({ groups: [] });
    expect(none.every((o) => !o.available && o.reason === 'No analysed repository is open')).toBe(true);
  });

  it('gives each type its scope picker: machine; module, folder or repo; repo; module', () => {
    expect(stateTestApiScopeOptions('state_machine').map((s) => s.kind)).toEqual(['machine']);
    expect(stateTestApiScopeOptions('test_map').map((s) => s.kind)).toEqual(['module', 'folder', 'repo']);
    expect(stateTestApiScopeOptions('route_surface').map((s) => s.kind)).toEqual(['repo']);
    expect(stateTestApiScopeOptions('module_api').map((s) => s.kind)).toEqual(['module']);
    expect(stateTestApiScopeOptions('test_map').find((s) => s.kind === 'folder')).toMatchObject({ label: 'Folder', needsPath: true });
    expect(stateTestApiScopeOptions('state_machine')[0]).toMatchObject({ label: 'Machine', needsPath: false });
  });

  it('lists the machines and suggests module paths', () => {
    const m = machineChoices(fullList());
    expect(m).toHaveLength(2);
    expect(m[0].scope).toMatchObject({ kind: 'machine' });
    expect(m[0].label).toContain('state machine');
    expect(stateTestApiPathSuggestions(fullList(), 'module_api', 'module')).toEqual(['src/orders']);
    expect(stateTestApiPathSuggestions(fullList(), 'test_map', 'module')).toContain('src/orders');
    expect(stateTestApiPathSuggestions(fullList(), 'route_surface', 'repo')).toEqual([]);
  });

  it('builds the request for each type and says what is missing', () => {
    const machine = machineChoices(fullList())[1];
    expect(stateTestApiGenerateRequest({ type: 'state_machine', scopeKind: 'machine', machine })).toEqual({ ok: true, type: 'state_machine', scope: machine.scope, error: null });
    expect(stateTestApiGenerateRequest({ type: 'state_machine', scopeKind: 'machine', machine: null })).toMatchObject({ ok: false, error: 'Pick a state machine' });
    expect(stateTestApiGenerateRequest({ type: 'test_map', scopeKind: 'folder', path: './src/' })).toMatchObject({ ok: true, scope: { kind: 'folder', path: 'src' } });
    expect(stateTestApiGenerateRequest({ type: 'test_map', scopeKind: 'folder', path: '' })).toMatchObject({ ok: true, scope: { kind: 'folder', path: '' } });
    expect(stateTestApiGenerateRequest({ type: 'test_map', scopeKind: 'repo' })).toMatchObject({ ok: true, scope: { kind: 'repo', path: null } });
    expect(stateTestApiGenerateRequest({ type: 'test_map', scopeKind: 'module', path: ' ' })).toMatchObject({ ok: false, error: 'Enter the module path' });
    expect(stateTestApiGenerateRequest({ type: 'route_surface', scopeKind: 'repo' })).toMatchObject({ ok: true, scope: { kind: 'repo', path: null } });
    expect(stateTestApiGenerateRequest({ type: 'module_api', scopeKind: 'module', path: 'src\\orders' })).toMatchObject({ ok: true, scope: { kind: 'module', path: 'src/orders' } });
    expect(stateTestApiGenerateRequest({ type: 'module_api', scopeKind: 'folder', path: 'src' })).toMatchObject({ ok: false });
  });
});

describe('"+ Generate diagram" (dialog)', () => {
  async function openDialog(list) {
    const bridge = diagramsBridge(list);
    const { wrapper: w, store } = await mountDiagrams();
    await w.get('[data-test="dg-generate"]').trigger('click');
    return { w, store, ...bridge };
  }
  const option = (w, type) => w.findAll('[data-test="dg-gen-stapi-option"]').find((o) => o.attributes('value') === type);

  it('offers the four types, enabled when there is data', async () => {
    const { w } = await openDialog();
    const opts = w.findAll('[data-test="dg-gen-stapi-option"]');
    expect(opts.map((o) => o.attributes('value'))).toEqual(['state_machine', 'test_map', 'route_surface', 'module_api']);
    expect(opts.every((o) => o.attributes('disabled') === undefined)).toBe(true);
    w.unmount();
  });

  it('disables unavailable types and shows the reason', async () => {
    const { w } = await openDialog(emptyList());
    const sm = option(w, 'state_machine');
    expect(sm.attributes('disabled')).toBeDefined();
    expect(sm.text()).toMatch(/State machine — Needs XState/);
    expect(option(w, 'module_api').text()).toContain('Waiting for Transform structure & history');
    expect(option(w, 'route_surface').text()).toMatch(/No HTTP routes/);
    w.unmount();
  });

  it('opens a state machine picked from the machine scope', async () => {
    const { w, store } = await openDialog();
    await w.get('[data-test="dg-gen-type"]').setValue('state_machine');
    expect(w.findAll('[data-test="dg-gen-scope"]').map((s) => s.attributes('data-kind'))).toEqual(['machine']);
    const machines = w.findAll('[data-test="dg-gen-machine"] option').filter((o) => o.attributes('value') !== '');
    expect(machines).toHaveLength(2);
    await w.get('[data-test="dg-gen-machine"]').setValue(machines[1].attributes('value'));
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(false);
    expect(store.state.dgOpen).toMatchObject({ type: 'state_machine', scope: machineChoices(fullList())[1].scope });
    w.unmount();
  });

  it('says to pick a machine when none is picked', async () => {
    const { w } = await openDialog();
    await w.get('[data-test="dg-gen-type"]').setValue('state_machine');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    expect(w.get('[data-test="dg-gen-error"]').text()).toContain('Pick a state machine');
    w.unmount();
  });

  it('opens a test map for a folder', async () => {
    const { w, store, calls } = await openDialog();
    await w.get('[data-test="dg-gen-type"]').setValue('test_map');
    expect(w.findAll('[data-test="dg-gen-scope"]').map((s) => s.attributes('data-kind'))).toEqual(['module', 'folder', 'repo']);
    await w.findAll('[data-test="dg-gen-scope"]').find((s) => s.attributes('data-kind') === 'folder').trigger('click');
    await w.get('[data-test="dg-gen-path"]').setValue('src');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(store.state.dgOpen).toMatchObject({ type: 'test_map', scope: { kind: 'folder', path: 'src' } });
    expect(calls.at(-1)).toMatchObject({ type: 'test_map', scope: { kind: 'folder', path: 'src' } });
    w.unmount();
  });

  it('opens the route surface for the repository and a module API for a module', async () => {
    const { w, store } = await openDialog();
    await w.get('[data-test="dg-gen-type"]').setValue('route_surface');
    expect(w.findAll('[data-test="dg-gen-scope"]').map((s) => s.attributes('data-kind'))).toEqual(['repo']);
    expect(w.find('[data-test="dg-gen-path"]').exists()).toBe(false);
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(store.state.dgOpen).toMatchObject({ type: 'route_surface', scope: { kind: 'repo', path: null } });

    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('module_api');
    expect(w.findAll('[data-test="dg-gen-scope"]').map((s) => s.attributes('data-kind'))).toEqual(['module']);
    expect(w.findAll('#dg-gen-paths option').map((o) => o.attributes('value'))).toContain('src/orders');
    await w.get('[data-test="dg-gen-path"]').setValue('src/orders');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(store.state.dgOpen).toMatchObject({ type: 'module_api', scope: { kind: 'module', path: 'src/orders' } });
    w.unmount();
  });
});

// --- entry links -----------------------------------------------------------------------------

describe('entry scopes', () => {
  it('maps the current scope to the test map scope, the repo by default', () => {
    expect(testMapEntryScope()).toEqual({ kind: 'repo', path: null });
    expect(testMapEntryScope(null)).toEqual({ kind: 'repo', path: null });
    expect(testMapEntryScope({ kind: 'module', path: 'src/orders' })).toEqual({ kind: 'module', path: 'src/orders' });
    expect(testMapEntryScope({ kind: 'folder', path: 'src' })).toEqual({ kind: 'folder', path: 'src' });
    expect(moduleApiEntryScope('src/billing')).toEqual({ kind: 'module', path: 'src/billing' });
    expect(moduleApiEntryScope('')).toBeNull();
  });
});

describe('Code Quality missing-tests → Test map', () => {
  it('opens the test map for the current scope (the repository)', async () => {
    const SQ = 'q'.repeat(40);
    window.insight = {
      quality: {
        stats: async () => ({
          commitSha: SQ, available: true,
          duplication: { clusters: 0, instances: 0, duplicatedLines: 0, totalLines: 0, share: 0 },
          deadCode: { count: 0, unreferencedExports: 0, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0 },
          smells: { count: 0, bySeverity: { info: 0, warning: 0, error: 0 } },
          docsTodos: { count: 0, todos: 0, undocumentedExports: 0, filesWithUndocumentedExports: 0 },
          tests: { count: 1, untestedFiles: 1, testedFiles: 1, sourceFiles: 2, testFiles: 1, testToSourceRatio: 0.5 },
          counts: { duplication: 0, deadCode: 0, smells: 0, docsTodos: 0, tests: 1 },
        }),
        duplication: async () => ({ commitSha: SQ, available: true, total: 0, clusters: [] }),
        deadCode: async () => ({ commitSha: SQ, available: true, total: 0, findings: [] }),
        smells: async () => ({ commitSha: SQ, available: true, total: 0, findings: [], rules: [], languages: [] }),
        docsTodos: async () => ({ commitSha: SQ, available: true, todos: [], tags: [], undocumented: [] }),
        untested: async () => ({
          commitSha: SQ, available: true, untestedFiles: 1, sourceFiles: 2, testFiles: 1,
          files: [{ path: 'src/busy.js', modulePath: 'src', churnCommits: 4, churnLines: 40, startLine: 1, endLine: 10, lines: 10 }],
        }),
      },
    };
    const store = useInsightStore();
    const wrapper = mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await settle();
    expect(wrapper.find('[data-test="q-test-map"]').exists()).toBe(false);
    store.setState({ qtab: 'tests' });
    await nextTick();
    const link = wrapper.get('[data-test="q-test-map"]');
    expect(link.text()).toBe('Test map');
    await link.trigger('click');
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'test_map', scope: { kind: 'repo', path: null } });
    wrapper.unmount();
  });
});

describe('Architecture module inspector → Public API', () => {
  const mod = (path) => ({ path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null });

  it('opens that module\'s API diagram', async () => {
    window.insight = {
      architecture: {
        moduleGraph: () => Promise.resolve({
          commitSha: SHA, modules: [mod('src/billing'), mod('src/shared')], edges: [{ from: 'src/billing', to: 'src/shared', importCount: 1, inCycle: false }],
          cycles: [], unresolvedImports: { resolved: 1, unresolved: 0, total: 1, share: 0 },
        }),
        module: () => Promise.resolve(null),
      },
    };
    const store = useInsightStore();
    store.setState({ node: 'src/billing' });
    const wrapper = mount(ArchitectureView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
    await settle();
    const btn = wrapper.get('[data-inspector]').get('[data-test="ar-public-api"]');
    expect(btn.text()).toBe('Public API');
    await btn.trigger('click');
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'module_api', scope: { kind: 'module', path: 'src/billing' } });
    wrapper.unmount();
  });
});
