// @vitest-environment happy-dom
// MDPRV-004 (epic 28 FR-172): the Files Formatted / Raw switch for Markdown.
// The fview store key (formatted | raw), its Files location key for Back /
// Forward, openFileAt forcing Raw on Markdown, and the legend-bar switch shown
// only for viewable Markdown files.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { LOCATION_KEYS } from '../../../src/renderer/stores/navHistory.js';

const file = (path, extra = {}) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: 'javascript', lines: 2, bytes: 20, isBinary: false, isGenerated: false, ...extra,
});

const TREE = {
  commitSha: 'a'.repeat(40),
  fileCount: 5,
  children: [
    file('src/app.js'),
    file('README.md', { language: 'markdown' }),
    file('docs/setup.md', { language: 'markdown' }),
    file('docs/huge.md', { language: 'markdown', bytes: 50_000_000 }),
    file('logo.png', { language: null, lines: 0, bytes: 2048, isBinary: true }),
  ],
};

const CONTENT = {
  'src/app.js': { ...file('src/app.js'), content: 'export const answer = 42;\n' },
  'README.md': { ...file('README.md', { language: 'markdown' }), content: '# Hello readme\n\nSome **text**.\n' },
  'docs/setup.md': { ...file('docs/setup.md', { language: 'markdown' }), content: '# Setup\n' },
  // Too large to show: the content is not stored.
  'docs/huge.md': { ...file('docs/huge.md', { language: 'markdown', bytes: 50_000_000 }), content: null },
  'logo.png': { ...file('logo.png', { language: null, lines: 0, bytes: 2048, isBinary: true }), content: null },
};

const CodeViewStub = {
  props: ['code', 'language', 'start', 'variant', 'hlA', 'hlB', 'hlKey'],
  template: '<pre class="code-stub" :data-hl-a="hlA" :data-hl-b="hlB">{{ code }}</pre>',
};

function bridge() {
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => CONTENT[p] ?? null,
      search: async () => [],
    },
  };
}

function fresh() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.go('welcome');
  store.clearHistory();
  store.go('overview');
  return { pinia, store };
}

async function mountOn(path, setup) {
  bridge();
  const { pinia, store } = fresh();
  if (setup) setup(store);
  if (path) store.go('file', { fsel: path });
  const wrapper = mount(FileView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } },
  });
  await flushPromises();
  return { wrapper, store };
}

const sw = (w) => w.find('[data-test="fl-fview"]');
const btn = (w, id) => w.find(`[data-test="fl-fview-${id}"]`);

describe('insightStore fview (MDPRV-004)', () => {
  afterEach(() => { delete window.insight; });

  it('is a Files location key next to fsel, ftab and fhl', () => {
    expect(LOCATION_KEYS.file).toEqual(expect.arrayContaining(['fsel', 'ftab', 'fhl', 'fview']));
  });

  it('declares fview as tracked state that starts unset (Formatted by default)', () => {
    const { store } = fresh();
    expect('fview' in store.state).toBe(true);
    expect(store.state.fview).toBeUndefined();
  });

  it('openFileAt on a Markdown file at lines forces Raw', () => {
    const { store } = fresh();
    store.setState({ fview: 'formatted' });
    store.openFileAt('docs/setup.md', 4, 6);
    expect(store.state.fview).toBe('raw');
    expect(store.state.fhl).toMatchObject({ path: 'docs/setup.md', startLine: 4, endLine: 6 });
  });

  it('openFileAt on a non-Markdown file leaves the Markdown choice alone', () => {
    const { store } = fresh();
    store.setState({ fview: 'formatted' });
    store.openFileAt('src/app.js', 1, 2);
    expect(store.state.fview).toBe('formatted');
  });

  it('Back / Forward restore Formatted or Raw', () => {
    const { store } = fresh();
    store.go('file', { fsel: 'README.md' });
    store.setState({ fview: 'raw' });
    store.go('hotspots');
    store.setState({ fview: 'formatted' });
    store.go('file', { fsel: 'docs/setup.md' });
    store.go('overview');

    store.back();
    expect(store.state.fsel).toBe('docs/setup.md');
    expect(store.state.fview).toBe('formatted');
    store.back();
    expect(store.scr).toBe('hotspots');
    store.back();
    expect(store.state.fsel).toBe('README.md');
    expect(store.state.fview).toBe('raw');
    store.forward();
    store.forward();
    expect(store.state.fsel).toBe('docs/setup.md');
    expect(store.state.fview).toBe('formatted');
  });
});

describe('FileView Formatted / Raw switch (MDPRV-004)', () => {
  afterEach(() => { delete window.insight; });

  it('opens a Markdown file Formatted by default: MarkdownDocument, no code view, legends and hint hidden', async () => {
    const { wrapper } = await mountOn('README.md');
    expect(sw(wrapper).exists()).toBe(true);
    const doc = wrapper.find('[data-test="fl-md-doc"]');
    expect(doc.exists()).toBe(true);
    expect(doc.text()).toContain('Hello readme');
    expect(doc.find('h1').exists()).toBe(true);
    expect(wrapper.find('.code-stub').exists()).toBe(false);
    expect(wrapper.find('[data-test="blame-legend"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="heat-legend"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="secret-legend"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('⌘G go to line');
    expect(btn(wrapper, 'formatted').attributes('aria-pressed')).toBe('true');
    expect(btn(wrapper, 'raw').attributes('aria-pressed')).toBe('false');
  });

  it('has the Epic §6 icons and tooltips, left of the go-to-line hint in Raw', async () => {
    const { wrapper } = await mountOn('README.md');
    expect(btn(wrapper, 'formatted').find('.mdi-text-box-outline').exists()).toBe(true);
    expect(btn(wrapper, 'raw').find('.mdi-code-tags').exists()).toBe(true);
    expect(btn(wrapper, 'formatted').attributes('title')).toBe('Show formatted (rendered) Markdown');
    expect(btn(wrapper, 'raw').attributes('title')).toBe('Show the raw source with line numbers');
    await btn(wrapper, 'raw').trigger('click');
    const bar = wrapper.find('[data-test="fl-legend-bar"]');
    const html = bar.html();
    expect(html.indexOf('data-test="fl-fview"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-test="fl-fview"')).toBeLessThan(html.indexOf('⌘G go to line'));
  });

  it('toggles to Raw (code view, legends, hint) and back to Formatted', async () => {
    const { wrapper, store } = await mountOn('README.md');
    await btn(wrapper, 'raw').trigger('click');
    expect(store.state.fview).toBe('raw');
    expect(wrapper.find('.code-stub').text()).toContain('# Hello readme');
    expect(wrapper.find('[data-test="fl-md-doc"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="blame-legend"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="heat-legend"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('⌘G go to line');
    expect(btn(wrapper, 'raw').attributes('aria-pressed')).toBe('true');

    await btn(wrapper, 'formatted').trigger('click');
    expect(store.state.fview).toBe('formatted');
    expect(wrapper.find('[data-test="fl-md-doc"]').exists()).toBe(true);
    expect(wrapper.find('.code-stub').exists()).toBe(false);
  });

  it('carries the last choice to the next Markdown file opened', async () => {
    const { wrapper, store } = await mountOn('README.md');
    await btn(wrapper, 'raw').trigger('click');
    store.setState({ fsel: 'src/app.js' });
    await flushPromises();
    store.setState({ fsel: 'docs/setup.md' });
    await flushPromises();
    expect(wrapper.find('.code-stub').text()).toContain('# Setup');
    expect(btn(wrapper, 'raw').attributes('aria-pressed')).toBe('true');
  });

  it('openFileAt on Markdown shows Raw with the lines highlighted', async () => {
    const { wrapper, store } = await mountOn('README.md');
    expect(wrapper.find('[data-test="fl-md-doc"]').exists()).toBe(true);
    store.openFileAt('README.md', 3, 3);
    await flushPromises();
    const code = wrapper.find('.code-stub');
    expect(code.exists()).toBe(true);
    expect(code.attributes('data-hl-a')).toBe('3');
    expect(code.attributes('data-hl-b')).toBe('3');
  });

  it('hides the switch for a non-Markdown file and keeps the code view and legends', async () => {
    const { wrapper } = await mountOn('src/app.js', (s) => s.setState({ fview: 'formatted' }));
    expect(sw(wrapper).exists()).toBe(false);
    expect(wrapper.find('.code-stub').exists()).toBe(true);
    expect(wrapper.find('[data-test="blame-legend"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('⌘G go to line');
  });

  it('hides the switch for binary and too-large files', async () => {
    const a = await mountOn('logo.png');
    expect(sw(a.wrapper).exists()).toBe(false);
    expect(a.wrapper.find('[data-test="fl-md-doc"]').exists()).toBe(false);
    const b = await mountOn('docs/huge.md');
    expect(sw(b.wrapper).exists()).toBe(false);
    expect(b.wrapper.find('[data-test="fl-md-doc"]').exists()).toBe(false);
  });

  it('keeps the Call graph button disabled in both modes and the right-hand tabs unchanged', async () => {
    const { wrapper } = await mountOn('README.md');
    const tabsText = () => wrapper.findAll('button').map((b) => b.text());
    for (const mode of ['formatted', 'raw']) {
      await btn(wrapper, mode).trigger('click');
      expect(wrapper.find('[data-test="fl-call-graph"]').attributes('disabled')).toBeDefined();
      expect(tabsText()).toEqual(expect.arrayContaining(['Metrics', 'History', 'Dependencies', 'Summary']));
    }
  });
});
