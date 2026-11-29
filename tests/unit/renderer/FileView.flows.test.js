// @vitest-environment happy-dom
// FLOW-005 (epic 27 FR-170): the file view's Flows tab. "Reached by N of M
// entry points", the entry points grouped by kind in the epic 27 §6 order,
// each row opening its handler at its line, HTTP routes also linking to their
// request flow diagram, chokepoint marks, the Tests group collapsed by
// default, and the muted "approximate" note with its tooltip.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore, LOCATION_KEYS } from '../../../src/renderer/stores/insightStore.js';
import { tipFor } from './metricTipAssertions.js';

const SHA = 'a'.repeat(40);
const PATH = 'src/services/ledger.js';
const file = (path) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false,
});
const TREE = { commitSha: SHA, fileCount: 1, children: [file(PATH)] };

const entry = (over) => ({
  entryId: over.label, kind: 'http_route', rule: 'express', path: 'src/routes.js', line: 3, symbolId: 1,
  chokepoint: false, level: 'call', strong: true, dominatedFiles: 0, ...over,
});

const REACH = {
  commitSha: SHA, path: PATH, reachProd: 5, reachProdWeak: 6, reachTest: 2, chokepointCount: 1,
  byKind: { http_route: 2, main: 1, cli_command: 1, ipc: 1 }, approximate: true, totalProd: 38, totalTest: 12,
  groups: [
    { kind: 'http_route', entryPoints: [entry({ label: 'GET /accounts', line: 10, chokepoint: true, dominatedFiles: 4 }), entry({ label: 'POST /accounts', line: 22 })] },
    { kind: 'cli_command', entryPoints: [entry({ kind: 'cli_command', rule: 'commander', label: 'import', path: 'src/cli.js', line: 7 })] },
    { kind: 'main', entryPoints: [entry({ kind: 'main', rule: 'package_json', label: 'main', path: 'src/main.js', line: 1 })] },
    { kind: 'ipc', entryPoints: [entry({ kind: 'ipc', rule: 'electron_ipc', label: 'ledger:get', path: 'src/ipc.js', line: 12 })] },
  ],
  tests: [
    entry({ kind: 'test', rule: 'test_function', label: 'ledger adds', path: 'tests/ledger.test.js', line: 5 }),
    entry({ kind: 'test', rule: 'test_function', label: 'ledger rounds', path: 'tests/ledger.test.js', line: 9 }),
  ],
};

function bridge({ reach = REACH } = {}) {
  const flowReach = vi.fn(async () => reach);
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => ({ ...file(p), content: 'a\nb\nc\n' }),
      search: async () => [],
      metrics: async () => null,
      dependencies: async () => null,
    },
    history: { status: async () => null },
    flow: { reach: flowReach },
  };
  return flowReach;
}

async function mountFlows() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.go('file', { fsel: PATH, ftab: 'flows' });
  const wrapper = mount(FileView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } },
  });
  await flushPromises();
  return { wrapper, store };
}

const groups = (w) => w.findAll('[data-test="fl-flow-group"]');

afterEach(() => {
  delete window.insight;
});

describe('Files → Flows tab (FLOW-005)', () => {
  it('has a Flows tab that loads the file’s flow reach', async () => {
    const flowReach = bridge();
    const { wrapper } = await mountFlows();
    expect(wrapper.findAll('button').some((b) => b.text() === 'Flows')).toBe(true);
    expect(flowReach).toHaveBeenCalledWith(PATH);
    expect(wrapper.find('[data-test="fl-flows"]').exists()).toBe(true);
    expect(LOCATION_KEYS.file).toContain('ftab');
    wrapper.unmount();
  });

  it('says "Reached by N of M entry points" with the flow reach glossary tooltip', async () => {
    bridge();
    const { wrapper } = await mountFlows();
    const head = wrapper.find('[data-test="fl-flows-headline"]');
    expect(head.text()).toContain('Reached by 5 of 38 entry points');
    expect(tipFor(wrapper, head)?.props('metric')).toBe('flow_reach');
    wrapper.unmount();
  });

  // QFP-009 (epic 51 FR-256): production and test entry point totals apart.
  it('states the repository totals with production and test entries separately', async () => {
    bridge();
    const { wrapper } = await mountFlows();
    expect(wrapper.find('[data-test="fl-flows-totals"]').text()).toBe('In this repository: 38 entry points, 12 test entries');
    wrapper.unmount();
  });

  it('groups entry points by kind in the epic 27 §6 order, tests last', async () => {
    bridge();
    const { wrapper } = await mountFlows();
    expect(groups(wrapper).map((g) => g.attributes('data-group'))).toEqual(['HTTP routes', 'CLI commands', 'Mains', 'IPC and events', 'Tests']);
    const http = groups(wrapper)[0];
    expect(http.findAll('[data-test="fl-flow-row"]').map((r) => r.find('[data-test="fl-flow-label"]').text())).toEqual(['GET /accounts', 'POST /accounts']);
    expect(http.find('[data-test="fl-flow-loc"]').text()).toBe('src/routes.js:10');
    wrapper.unmount();
  });

  it('opens the handler at its line when a row is clicked', async () => {
    bridge();
    const { wrapper, store } = await mountFlows();
    const cli = groups(wrapper)[1].find('[data-test="fl-flow-row"]');
    await cli.trigger('click');
    expect(store.state.fsel).toBe('src/cli.js');
    expect(store.state.fhl).toMatchObject({ path: 'src/cli.js', startLine: 7, endLine: 7 });
    wrapper.unmount();
  });

  it('links HTTP routes to their request flow diagram', async () => {
    bridge();
    const { wrapper, store } = await mountFlows();
    const http = groups(wrapper)[0];
    const link = http.find('[data-test="fl-flow-request"]');
    expect(link.exists()).toBe(true);
    expect(groups(wrapper)[1].find('[data-test="fl-flow-request"]').exists()).toBe(false);
    await link.trigger('click');
    expect(store.scr).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'request_flow', scope: { kind: 'route', path: 'src/routes.js', method: 'GET', route: '/accounts' } });
    wrapper.unmount();
  });

  it('marks chokepoints with the chokepoint glossary tooltip', async () => {
    bridge();
    const { wrapper } = await mountFlows();
    const rows = groups(wrapper)[0].findAll('[data-test="fl-flow-row"]');
    const mark = rows[0].find('[data-test="fl-flow-chokepoint"]');
    expect(mark.exists()).toBe(true);
    expect(mark.classes()).toContain('mdi-source-branch-sync');
    expect(tipFor(wrapper, mark)?.props('metric')).toBe('chokepoint');
    expect(rows[1].find('[data-test="fl-flow-chokepoint"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('collapses the Tests group by default and expands it on click', async () => {
    bridge();
    const { wrapper } = await mountFlows();
    const tests = () => groups(wrapper).find((g) => g.attributes('data-group') === 'Tests');
    expect(tests().attributes('data-collapsed')).toBe('true');
    expect(tests().find('[data-test="fl-flow-group-head"]').text()).toContain('2');
    expect(tests().findAll('[data-test="fl-flow-row"]')).toHaveLength(0);
    await tests().find('[data-test="fl-flow-group-head"]').trigger('click');
    expect(tests().attributes('data-collapsed')).toBe('false');
    expect(tests().findAll('[data-test="fl-flow-row"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it('shows the muted approximate note with the approximate reach tooltip only when it applies', async () => {
    bridge();
    const { wrapper } = await mountFlows();
    const note = wrapper.find('[data-test="fl-flows-approximate"]');
    expect(note.exists()).toBe(true);
    expect(note.text().toLowerCase()).toContain('approximate');
    expect(tipFor(wrapper, note)?.props('metric')).toBe('approximate_reach');
    wrapper.unmount();

    bridge({ reach: { ...REACH, approximate: false } });
    const second = await mountFlows();
    expect(second.wrapper.find('[data-test="fl-flows-approximate"]').exists()).toBe(false);
    second.wrapper.unmount();
  });

  it('says so when no entry point reaches the file', async () => {
    bridge({ reach: { ...REACH, reachProd: 0, reachProdWeak: 0, reachTest: 0, chokepointCount: 0, approximate: false, groups: [], tests: [] } });
    const { wrapper } = await mountFlows();
    expect(wrapper.find('[data-test="fl-flows-headline"]').text()).toContain('Reached by 0 of 38 entry points');
    expect(wrapper.find('[data-test="fl-flows-empty"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
