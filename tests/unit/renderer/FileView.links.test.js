// @vitest-environment happy-dom
// MDPRV-005 (epic 28 FR-172): Markdown links in the Files formatted pane.
// Relative links open the repo file through go('file', { fsel }), #L ranges
// open Raw with the lines highlighted, missing targets are muted and inert,
// anchors scroll to the heading, and external links ask in an in-app dialog
// before calling the shell:openExternal bridge. Unsafe links never navigate.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import MarkdownDocument from '../../../src/renderer/components/MarkdownDocument.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const file = (path, extra = {}) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: path.endsWith('.md') ? 'markdown' : 'javascript', lines: 30, bytes: 200, isBinary: false, isGenerated: false, ...extra,
});

const DOC = [
  '# Guide',
  '',
  '- [Setup](setup.md)',
  '- [Index](../src/index.js)',
  '- [Lines](../src/index.js#L10-L20)',
  '- [One line](../src/index.js#L10)',
  '- [Readme lines](../README.md#L3)',
  '- [Self](./guide.md)',
  '- [Gone](gone.md)',
  '- [Outside](../../outside.md)',
  '- [Jump](#installation)',
  '- [Site](https://example.com/path?q=1)',
  '- [Mail](mailto:dev@example.com)',
  '- [Bad](javascript:alert(1))',
  '',
  '## Installation',
  '',
  'Run it.',
  '',
].join('\n');

const TREE = {
  commitSha: 'a'.repeat(40),
  fileCount: 4,
  children: [
    file('README.md'),
    { type: 'dir', name: 'docs', path: 'docs', children: [file('docs/guide.md'), file('docs/setup.md')] },
    { type: 'dir', name: 'src', path: 'src', children: [file('src/index.js')] },
  ],
};

const CONTENT = {
  'README.md': { ...file('README.md'), content: '# Readme\n\nline 3\n' },
  'docs/guide.md': { ...file('docs/guide.md'), content: DOC },
  'docs/setup.md': { ...file('docs/setup.md'), content: '# Setup\n' },
  'src/index.js': { ...file('src/index.js'), content: 'export {};\n' },
};

const CodeViewStub = {
  props: ['code', 'language', 'start', 'variant', 'hlA', 'hlB', 'hlKey'],
  template: '<pre class="code-stub" :data-hl-a="hlA" :data-hl-b="hlB">{{ code }}</pre>',
};

let openExternal;
function bridge() {
  openExternal = vi.fn(async (url) => ({ ok: true, url }));
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => CONTENT[p] ?? null,
      search: async () => [],
    },
    shell: { openExternal },
  };
}

async function mountOn(path) {
  bridge();
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.go('welcome');
  store.clearHistory();
  store.go('overview');
  store.go('file', { fsel: path });
  const wrapper = mount(FileView, {
    attachTo: document.body,
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } },
  });
  await flushPromises();
  return { wrapper, store };
}

const link = (w, text) => {
  const a = w.findAll('[data-test="fl-md-doc"] a[data-md="link"]').find((x) => x.text().startsWith(text));
  if (!a) throw new Error('no link ' + text);
  return a;
};
const dialog = (w) => w.find('[data-test="fl-ext-dialog"]');

let confirmSpy;
let openSpy;
let mounted;
const saved = {};
beforeEach(() => {
  // window.confirm must never be the confirmation; window.open must never run.
  for (const k of ['confirm', 'open']) saved[k] = Object.getOwnPropertyDescriptor(window, k);
  confirmSpy = vi.fn(() => true);
  openSpy = vi.fn(() => null);
  Object.defineProperty(window, 'confirm', { value: confirmSpy, configurable: true, writable: true });
  Object.defineProperty(window, 'open', { value: openSpy, configurable: true, writable: true });
});
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
  for (const k of ['confirm', 'open']) {
    if (saved[k]) Object.defineProperty(window, k, saved[k]);
    else delete window[k];
  }
  delete window.insight;
});

async function open(path = 'docs/guide.md') {
  const r = await mountOn(path);
  mounted = r.wrapper;
  return r;
}

describe('FileView Markdown links: relative paths (MDPRV-005)', () => {
  it('opens a sibling file resolved against the open file folder through go("file", { fsel })', async () => {
    const { wrapper, store } = await open();
    const go = vi.spyOn(store, 'go');
    await link(wrapper, 'Setup').trigger('click');
    await flushPromises();
    expect(go).toHaveBeenCalledWith('file', expect.objectContaining({ fsel: 'docs/setup.md' }));
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('docs/setup.md');
  });

  it('normalises .. and . in the link path', async () => {
    const { wrapper, store } = await open();
    await link(wrapper, 'Index').trigger('click');
    await flushPromises();
    expect(store.state.fsel).toBe('src/index.js');
    store.back();
    await flushPromises();
    expect(store.state.fsel).toBe('docs/guide.md');
    await link(wrapper, 'Self').trigger('click');
    expect(store.state.fsel).toBe('docs/guide.md');
  });

  it('opens a #L10-L20 link at those lines, Raw, with the lines highlighted', async () => {
    const { wrapper, store } = await open();
    await link(wrapper, 'Lines').trigger('click');
    await flushPromises();
    expect(store.state.fsel).toBe('src/index.js');
    expect(store.state.fhl).toMatchObject({ path: 'src/index.js', startLine: 10, endLine: 20 });
    const code = wrapper.find('.code-stub');
    expect(code.exists()).toBe(true);
    expect(code.attributes('data-hl-a')).toBe('10');
    expect(code.attributes('data-hl-b')).toBe('20');
  });

  it('opens a #L10 link at that single line', async () => {
    const { wrapper, store } = await open();
    await link(wrapper, 'One line').trigger('click');
    await flushPromises();
    expect(store.state.fhl).toMatchObject({ path: 'src/index.js', startLine: 10, endLine: 10 });
  });

  it('opens a Markdown target with #L in Raw (fview raw) with the line highlighted', async () => {
    const { wrapper, store } = await open();
    expect(store.state.fview).not.toBe('raw');
    await link(wrapper, 'Readme lines').trigger('click');
    await flushPromises();
    expect(store.state.fsel).toBe('README.md');
    expect(store.state.fview).toBe('raw');
    expect(wrapper.find('[data-test="fl-md-doc"]').exists()).toBe(false);
    expect(wrapper.find('.code-stub').attributes('data-hl-a')).toBe('3');
  });
});

describe('FileView Markdown links: missing targets (MDPRV-005)', () => {
  it('shows a link whose target is not in the repo file list muted with a "Not in this commit" tooltip', async () => {
    const { wrapper } = await open();
    const gone = link(wrapper, 'Gone');
    expect(gone.attributes('data-missing')).toBe('true');
    expect(gone.classes()).toContain('om-md-link--missing');
    expect(link(wrapper, 'Setup').attributes('data-missing')).toBeUndefined();
    const tips = wrapper.findAll('[data-test="fl-md-doc"] [role="tooltip"]').map((t) => t.text());
    // One tooltip per missing link (Gone, Outside), none for links that resolve.
    expect(tips).toEqual(['Not in this commit', 'Not in this commit']);
  });

  it('marks a link that escapes the repo root as missing', async () => {
    const { wrapper } = await open();
    expect(link(wrapper, 'Outside').attributes('data-missing')).toBe('true');
  });

  it('does nothing when a missing link is clicked', async () => {
    const { wrapper, store } = await open();
    const go = vi.spyOn(store, 'go');
    await link(wrapper, 'Gone').trigger('click');
    await link(wrapper, 'Outside').trigger('click');
    await flushPromises();
    expect(go).not.toHaveBeenCalled();
    expect(store.state.fsel).toBe('docs/guide.md');
    expect(dialog(wrapper).exists()).toBe(false);
  });
});

describe('FileView Markdown links: anchors (MDPRV-005)', () => {
  it('scrolls the formatted pane to the matching heading', async () => {
    const scrolled = [];
    const proto = window.HTMLElement.prototype;
    const had = Object.prototype.hasOwnProperty.call(proto, 'scrollIntoView');
    const prev = proto.scrollIntoView;
    proto.scrollIntoView = function scrollIntoView() { scrolled.push(this); };
    try {
      const { wrapper, store } = await open();
      const go = vi.spyOn(store, 'go');
      await link(wrapper, 'Jump').trigger('click');
      expect(scrolled.length).toBe(1);
      expect(scrolled[0].tagName).toBe('H2');
      expect(scrolled[0].textContent).toBe('Installation');
      expect(go).not.toHaveBeenCalled();
    } finally {
      if (had) proto.scrollIntoView = prev;
      else delete proto.scrollIntoView;
    }
  });
});

describe('FileView Markdown links: external (MDPRV-005)', () => {
  it('asks in an in-app dialog that names the full URL, and opens it through the bridge on confirm', async () => {
    const { wrapper, store } = await open();
    await link(wrapper, 'Site').trigger('click');
    await flushPromises();
    expect(dialog(wrapper).exists()).toBe(true);
    expect(dialog(wrapper).attributes('role')).toBe('dialog');
    expect(dialog(wrapper).text()).toContain('https://example.com/path?q=1');
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();

    await wrapper.find('[data-test="fl-ext-open"]').trigger('click');
    await flushPromises();
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith('https://example.com/path?q=1');
    expect(dialog(wrapper).exists()).toBe(false);
    expect(store.state.fsel).toBe('docs/guide.md');
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('does nothing on cancel', async () => {
    const { wrapper, store } = await open();
    const go = vi.spyOn(store, 'go');
    await link(wrapper, 'Mail').trigger('click');
    await flushPromises();
    expect(dialog(wrapper).text()).toContain('mailto:dev@example.com');
    await wrapper.find('[data-test="fl-ext-cancel"]').trigger('click');
    await flushPromises();
    expect(dialog(wrapper).exists()).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('cancels with Escape', async () => {
    const { wrapper } = await open();
    await link(wrapper, 'Site').trigger('click');
    await flushPromises();
    await dialog(wrapper).trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(dialog(wrapper).exists()).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('shows the bridge error as a toast when the URL is rejected', async () => {
    const { wrapper, store } = await open();
    openExternal.mockResolvedValueOnce({ ok: false, code: 'scheme_not_allowed', message: 'Only http, https and mailto links open.' });
    const toast = vi.spyOn(store, 'toast');
    await link(wrapper, 'Site').trigger('click');
    await wrapper.find('[data-test="fl-ext-open"]').trigger('click');
    await flushPromises();
    expect(toast).toHaveBeenCalledWith('Only http, https and mailto links open.');
  });
});

describe('FileView Markdown links: unsafe (MDPRV-005)', () => {
  it('renders a javascript: link as text, not a link', async () => {
    const { wrapper } = await open();
    expect(wrapper.find('[data-test="fl-md-doc"]').text()).toContain('[Bad](javascript:alert(1))');
    expect(wrapper.findAll('[data-test="fl-md-doc"] a[data-md="link"]').some((a) => a.text().startsWith('Bad'))).toBe(false);
  });

  it('never navigates for an unsafe link event, even a forged one', async () => {
    const { wrapper, store } = await open();
    const go = vi.spyOn(store, 'go');
    const doc = wrapper.findComponent(MarkdownDocument);
    const forged = [
      { type: 'link', kind: 'unsafe', href: 'javascript:alert(1)' },
      { type: 'link', kind: 'external', href: 'javascript:alert(1)' },
      { type: 'link', kind: 'external', href: 'file:///etc/passwd' },
      { type: 'link', kind: 'relative', href: 'data:text/html,x', path: 'data:text/html,x' },
      { type: 'link', kind: 'relative', href: '//evil.example/x', path: '//evil.example/x' },
    ];
    for (const t of forged) doc.vm.$emit('link', t, { missing: false });
    await flushPromises();
    expect(go).not.toHaveBeenCalled();
    expect(dialog(wrapper).exists()).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
    expect(store.state.fsel).toBe('docs/guide.md');
  });
});
