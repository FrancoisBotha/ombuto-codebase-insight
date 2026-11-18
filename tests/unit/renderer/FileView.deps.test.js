// @vitest-environment happy-dom
// Files Dependencies tab and header CYCLE badge (MODST-008, epic 6 FR-038):
// imports and importers from files:dependencies, each linking to that file,
// with a CYCLE badge on entries whose module is in a cycle; the header shows
// CYCLE when the open file's module is in a cycle; clean empty states.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';

const SHA = 'a'.repeat(40);
const file = (path) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false,
});
const TREE = { commitSha: SHA, fileCount: 3, children: [file('src/b/three.js'), file('src/a/one.js'), file('src/c/four.js')] };

const DEPS = {
  'src/b/three.js': {
    commitSha: SHA, path: 'src/b/three.js', modulePath: 'src/b', inCycle: true, cycleId: 1,
    imports: [{ path: 'src/a/one.js', modulePath: 'src/a', importCount: 2, inCycle: true }],
    importers: [{ path: 'src/c/four.js', modulePath: 'src/c', importCount: 1, inCycle: false }],
  },
  'src/c/four.js': {
    commitSha: SHA, path: 'src/c/four.js', modulePath: 'src/c', inCycle: false, cycleId: null,
    imports: [{ path: 'src/b/three.js', modulePath: 'src/b', importCount: 1, inCycle: true }],
    importers: [],
  },
  'src/a/one.js': {
    commitSha: SHA, path: 'src/a/one.js', modulePath: 'src/a', inCycle: false, cycleId: null, imports: [], importers: [],
  },
};

function bridge({ deps = DEPS } = {}) {
  const calls = [];
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => ({ ...file(p), content: 'a\nb\nc\n' }),
      search: async () => [],
      metrics: async () => null,
      dependencies: async (p) => {
        calls.push(p);
        return deps?.[p] ?? { commitSha: SHA, path: p, modulePath: null, inCycle: false, cycleId: null, imports: [], importers: [] };
      },
    },
    history: { status: async () => null },
  };
  return calls;
}

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(FileView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } },
  });
  return { wrapper, store };
}

const depsTab = (w) => w.findAll('button').find((b) => b.text() === 'Dependencies');

describe('FileView Dependencies tab', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('fetchFileDependencies calls the bridge and degrades to null without it', async () => {
    await expect(data.fetchFileDependencies('x.js')).resolves.toBeNull();
    bridge();
    await expect(data.fetchFileDependencies('src/a/one.js')).resolves.toMatchObject({ modulePath: 'src/a' });
    window.insight.files.dependencies = async () => { throw new Error('boom'); };
    await expect(data.fetchFileDependencies('x')).resolves.toBeNull();
  });

  it('lists imports and importers with CYCLE badges on entries whose module is in a cycle (AC1)', async () => {
    const calls = bridge();
    const { wrapper } = mountView({ fsel: 'src/b/three.js' });
    await flushPromises();
    await depsTab(wrapper).trigger('click');
    await flushPromises();
    expect(calls).toContain('src/b/three.js');

    const imports = wrapper.findAll('[data-test="fl-dep-import"]');
    const importers = wrapper.findAll('[data-test="fl-dep-importer"]');
    expect(imports).toHaveLength(1);
    expect(importers).toHaveLength(1);
    expect(imports[0].text()).toContain('src/a/one.js');
    expect(imports[0].text()).toContain('CYCLE');
    expect(importers[0].text()).toContain('src/c/four.js');
    expect(importers[0].text()).not.toContain('CYCLE');
    expect(wrapper.find('[data-test="fl-deps"]').text()).toMatch(/Imports · 1/);
    expect(wrapper.find('[data-test="fl-deps"]').text()).toMatch(/Imported By · 1/);
    wrapper.unmount();
  });

  it('each entry links to that file, staying on the Dependencies tab (AC1)', async () => {
    const calls = bridge();
    const { wrapper, store } = mountView({ fsel: 'src/b/three.js', ftab: 'deps' });
    await flushPromises();
    await wrapper.findAll('[data-test="fl-dep-importer"]')[0].trigger('click');
    await flushPromises();
    expect(store.state.fsel).toBe('src/c/four.js');
    expect(store.state.ftab).toBe('deps');
    expect(calls).toContain('src/c/four.js');
    expect(wrapper.findAll('[data-test="fl-dep-import"]')[0].text()).toContain('src/b/three.js');
    wrapper.unmount();
  });

  it('shows a CYCLE badge in the header when the file module is in a cycle (AC2)', async () => {
    bridge();
    const { wrapper, store } = mountView({ fsel: 'src/b/three.js' });
    await flushPromises();
    expect(wrapper.find('[data-test="fl-cycle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="fl-cycle"]').text()).toContain('CYCLE');
    store.setState({ fsel: 'src/c/four.js' });
    await flushPromises();
    expect(wrapper.find('[data-test="fl-cycle"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('renders clean empty states for a file with no imports or importers (AC5)', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/a/one.js', ftab: 'deps' });
    await flushPromises();
    const panel = wrapper.find('[data-test="fl-deps"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('No imports');
    expect(panel.text()).toContain('No importers');
    expect(wrapper.findAll('[data-test="fl-dep-import"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="fl-cycle"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('says "Not analysed yet" before Transform wrote a module graph or without a bridge (AC5)', async () => {
    bridge({ deps: {} });
    const { wrapper } = mountView({ fsel: 'src/a/one.js', ftab: 'deps' });
    await flushPromises();
    expect(wrapper.find('[data-test="fl-deps"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Not analysed yet');
    expect(wrapper.find('[data-test="fl-cycle"]').exists()).toBe(false);
    wrapper.unmount();
    delete window.insight.files.dependencies;
    const again = mountView({ fsel: 'src/a/one.js', ftab: 'deps' }).wrapper;
    await flushPromises();
    expect(again.text()).toContain('Not analysed yet');
    again.unmount();
  });
});
