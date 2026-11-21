// @vitest-environment happy-dom
// MDPRV-003 (epic 28 FR-172, NFR-056): MarkdownDocument.vue renders the
// document-mode blocks of lib/askMarkdown.js through text interpolation only.
// Repo Markdown is untrusted: raw HTML stays literal text, links have no
// navigable href (the host decides navigation from an emitted link token),
// images are placeholders and nothing is fetched.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownDocument from '../../../src/renderer/components/MarkdownDocument.vue';

const COMPONENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../src/renderer/components/MarkdownDocument.vue',
);

// Element styles live in the component's <style> block (vitest does not load
// SFC CSS), so typography and colour checks read the rule for a selector.
const SOURCE = fs.readFileSync(COMPONENT, 'utf8');
const CSS = SOURCE.slice(SOURCE.lastIndexOf('\n<style>'));
const rule = (selector) => {
  // A rule starts on its own line: "<selector> {".
  const at = CSS.indexOf(`\n${selector} {`);
  if (at < 0) return '';
  const open = CSS.indexOf('{', at);
  return CSS.slice(open + 1, CSS.indexOf('}', open));
};

let wrapper = null;
const render = (props, opts = {}) => {
  wrapper = mount(MarkdownDocument, { props, attachTo: document.body, ...opts });
  return wrapper;
};
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
});

const SAMPLE = [
  '# Getting Started',
  '',
  'Intro with *emphasis*, **strong**, ~~gone~~ and `npm ci`.',
  '',
  '## Install Steps',
  '',
  '- one',
  '  - nested',
  '- [x] done task',
  '- [ ] open task',
  '',
  '1. first',
  '2. second',
  '',
  '| Left | Mid | Right |',
  '|:-----|:---:|------:|',
  '| a | b | c |',
  '',
  '> quoted **text**',
  '',
  '---',
  '',
  '```js',
  'const x = 1;',
  '```',
  '',
  'See [setup](docs/setup.md), [up](#getting-started) and [site](https://example.com/x).',
].join('\n');

describe('MarkdownDocument rendering', () => {
  it('renders headings with anchor ids', () => {
    const w = render({ text: SAMPLE });
    const h1 = w.find('h1');
    expect(h1.text()).toBe('Getting Started');
    expect(h1.attributes('data-anchor')).toBe('getting-started');
    expect(h1.attributes('id')).toBe('md-getting-started');
    expect(w.find('h2').attributes('data-anchor')).toBe('install-steps');
  });

  it('renders paragraphs with emphasis, strong, strike and inline code', () => {
    const w = render({ text: SAMPLE });
    const p = w.findAll('p')[0];
    expect(p.find('em').text()).toBe('emphasis');
    expect(p.find('strong').text()).toBe('strong');
    expect(p.find('del').text()).toBe('gone');
    const code = p.find('code[data-md="code"]');
    expect(code.text()).toBe('npm ci');
    expect(code.classes()).toContain('om-md-code');
    expect(rule('.om-md-code')).toContain('var(--font-mono)');
  });

  it('renders nested lists and read-only task checkboxes', () => {
    const w = render({ text: SAMPLE });
    expect(w.find('ul ul li').text()).toBe('nested');
    const boxes = w.findAll('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect(boxes[0].element.checked).toBe(true);
    expect(boxes[1].element.checked).toBe(false);
    for (const b of boxes) expect(b.element.disabled).toBe(true);
    expect(w.find('ol').findAll(':scope > li')).toHaveLength(2);
  });

  it('renders tables with column alignment and the app table style', () => {
    const w = render({ text: SAMPLE });
    const ths = w.findAll('th');
    expect(ths.map((t) => t.text())).toEqual(['Left', 'Mid', 'Right']);
    expect(ths[0].attributes('data-align')).toBeUndefined();
    expect(ths[1].attributes('data-align')).toBe('center');
    expect(ths[2].attributes('data-align')).toBe('right');
    expect(w.findAll('td')[2].attributes('data-align')).toBe('right');
    expect(w.find('table').classes()).toContain('om-md-table');
    expect(rule('.om-md-table th, .om-md-table td')).toMatch(/text-align: left/);
    expect(rule('.om-md-table th, .om-md-table td')).toContain('border: 1px solid var(--om-border)');
    expect(rule('.om-md-table th')).toContain('background: var(--om-card)');
    expect(rule(".om-md-table [data-align='center']")).toContain('text-align: center');
    expect(rule(".om-md-table [data-align='right']")).toContain('text-align: right');
  });

  it('renders quotes, rules and fenced code with a language label', () => {
    const w = render({ text: SAMPLE });
    expect(w.find('blockquote strong').text()).toBe('text');
    expect(w.find('hr').exists()).toBe(true);
    const pre = w.find('pre[data-md="code-block"]');
    expect(pre.text()).toBe('const x = 1;');
    expect(pre.classes()).toContain('om-md-pre');
    expect(rule('.om-md-pre')).toContain('var(--font-mono)');
    expect(w.find('[data-md="code-lang"]').text()).toBe('js');
  });

  it('uses the screen title scale for h1-h3 and .82rem sans paragraphs at line-height 1.6', () => {
    const w = render({ text: '# A\n\n## B\n\n### C\n\npara' });
    for (const tag of ['h1', 'h2', 'h3']) expect(w.find(tag).attributes('data-md')).toBe('heading');
    expect(rule('.om-md h1')).toContain('font-size: 1.1rem');
    expect(rule('.om-md h2')).toContain('font-size: 1.05rem');
    expect(rule('.om-md h3')).toContain('font-size: .92rem');
    expect(w.find('[data-md="document"]').classes()).toContain('om-md');
    const root = rule('.om-md');
    expect(root).toContain('font-size: .82rem');
    expect(root).toContain('line-height: 1.6');
    expect(root).toContain('font-family: var(--font-sans)');
    expect(w.find('p').exists()).toBe(true);
  });
});

describe('MarkdownDocument links', () => {
  it('renders links without an href and emits the classified token on click', async () => {
    const w = render({ text: SAMPLE });
    const links = w.findAll('[data-md="link"]');
    expect(links).toHaveLength(3);
    for (const l of links) expect(l.attributes('href')).toBeUndefined();
    expect(w.findAll('[href]')).toHaveLength(0);

    await links[0].trigger('click');
    await links[1].trigger('click');
    await links[2].trigger('click');
    const ev = w.emitted('link');
    expect(ev).toHaveLength(3);
    expect(ev[0][0]).toMatchObject({ type: 'link', kind: 'relative', path: 'docs/setup.md' });
    expect(ev[1][0]).toMatchObject({ kind: 'anchor', anchor: 'getting-started' });
    expect(ev[2][0]).toMatchObject({ kind: 'external', href: 'https://example.com/x' });
  });

  it('emits on Enter for keyboard users', async () => {
    const w = render({ text: '[setup](docs/setup.md)' });
    await w.find('[data-md="link"]').trigger('keydown', { key: 'Enter' });
    expect(w.emitted('link')[0][0]).toMatchObject({ kind: 'relative' });
  });

  it('marks external links with mdi-open-in-new and in-repo links with var(--om-mint)', () => {
    const w = render({ text: SAMPLE });
    const [rel, anchor, ext] = w.findAll('[data-md="link"]');
    expect(rel.classes()).toContain('om-md-link--repo');
    expect(anchor.classes()).toContain('om-md-link--repo');
    expect(ext.classes()).toContain('om-md-link--external');
    expect(rule('.om-md-link--repo')).toContain('color: var(--om-mint)');
    expect(rel.find('.mdi-open-in-new').exists()).toBe(false);
    expect(ext.find('.mdi-open-in-new').exists()).toBe(true);
    expect(ext.text()).toContain('https://example.com/x');
  });

  it('lets the host mark relative links as missing via a resolver', () => {
    const missing = (t) => t.path === 'docs/gone.md';
    const w = render({ text: '[gone](docs/gone.md) [here](docs/here.md)', missing });
    const [gone, here] = w.findAll('[data-md="link"]');
    expect(gone.attributes('data-missing')).toBe('true');
    expect(gone.classes()).toContain('om-md-link--missing');
    expect(gone.classes()).not.toContain('om-md-link--repo');
    expect(rule('.om-md-link--missing')).toContain('color: var(--om-text-muted)');
    expect(here.attributes('data-missing')).toBeUndefined();
    expect(here.classes()).toContain('om-md-link--repo');
    expect(w.text()).toContain('Not in this commit');
    expect(w.findAll('[role="tooltip"]')).toHaveLength(1);
  });

  it('accepts a set (or array) of missing paths', async () => {
    const w = render({ text: '[gone](docs/gone.md)', missing: new Set(['docs/gone.md']) });
    expect(w.find('[data-md="link"]').attributes('data-missing')).toBe('true');
    await w.setProps({ missing: ['other.md'] });
    expect(w.find('[data-md="link"]').attributes('data-missing')).toBeUndefined();
  });

  it('exposes scrollToAnchor() for anchor links', () => {
    const spy = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = spy;
    const w = render({ text: '# Intro\n\ntext\n\n## Install Steps\n\nmore' });
    expect(w.vm.scrollToAnchor('#install-steps')).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.contexts[0].getAttribute('data-anchor')).toBe('install-steps');
    expect(w.vm.scrollToAnchor('Install Steps')).toBe(true);
    expect(w.vm.scrollToAnchor('nope')).toBe(false);
  });
});

describe('MarkdownDocument images', () => {
  it('renders a dashed placeholder with the icon, alt text and muted mono source', () => {
    const w = render({ text: '![Logo](img/logo.png) and ![remote](https://cdn.example/x.png)' });
    expect(w.find('img').exists()).toBe(false);
    const ph = w.findAll('[data-md="image"]');
    expect(ph).toHaveLength(2);
    expect(ph[0].classes()).toContain('om-md-image');
    expect(rule('.om-md-image')).toContain('border: 1px dashed var(--om-border)');
    expect(ph[0].find('.mdi-image-outline').exists()).toBe(true);
    expect(ph[0].find('[data-md="image-alt"]').text()).toBe('Logo');
    const src = ph[0].find('[data-md="image-src"]');
    expect(src.text()).toBe('img/logo.png');
    expect(src.classes()).toContain('om-md-image-src');
    expect(rule('.om-md-image-src')).toContain('font-family: var(--font-mono)');
    expect(rule('.om-md-image-src')).toContain('color: var(--om-text-muted)');
    expect(ph[1].find('[data-md="image-src"]').text()).toBe('https://cdn.example/x.png');
  });
});

describe('MarkdownDocument source safety', () => {
  it('uses no v-html and no innerHTML anywhere in the component', () => {
    const src = fs.readFileSync(COMPONENT, 'utf8');
    expect(src).not.toMatch(/v-html|innerHTML|outerHTML|insertAdjacentHTML/);
  });
});

describe('NFR-056 injection fixture', () => {
  const FIXTURE = [
    '# Readme',
    '',
    '<script>window.__pwned = true</script>',
    '<img src=x onerror="window.__pwned = true">',
    '',
    'Text with <img src=y onerror=alert(1)> inline and <script>alert(3)</script>.',
    '',
    '[click](javascript:alert(1)) [two]( JAVASCRIPT:alert(2) ) [three](vbscript:msgbox) [four](data:text/html;base64,PHNjcmlwdD4=)',
    '<javascript:alert(5)>',
    '',
    '![remote](https://evil.example/track.png) ![rel](img/a.png) ![js](javascript:alert(6))',
    '',
    '- [x] <script>alert(7)</script>',
    '  - [evil](javascript:alert(8))',
    '',
    '| h |',
    '|---|',
    '| <img src=z onerror=alert(9)> [x](javascript:alert(10)) |',
    '',
    '> <iframe src="https://evil.example"></iframe>',
    '',
    '```html',
    '<script>alert(11)</script>',
    '```',
    '',
    '<a href="javascript:alert(12)" onclick="alert(13)">raw anchor</a>',
  ].join('\n');

  it('produces no script, img, iframe or on* attribute and no javascript: href', () => {
    const w = render({ text: FIXTURE });
    const root = w.element;
    expect(root.querySelectorAll('script, img, iframe, object, embed, style, link')).toHaveLength(0);
    for (const el of root.querySelectorAll('*')) {
      for (const attr of el.attributes) {
        expect(attr.name.toLowerCase().startsWith('on'), `${el.tagName} ${attr.name}`).toBe(false);
        expect(attr.value, `${el.tagName} ${attr.name}`).not.toMatch(/^\s*(javascript|vbscript|data):/i);
      }
      expect(el.hasAttribute('href'), el.tagName).toBe(false);
      expect(el.hasAttribute('src'), el.tagName).toBe(false);
    }
    expect(window.__pwned).toBeUndefined();
  });

  it('shows raw HTML as literal text', () => {
    const w = render({ text: FIXTURE });
    const text = w.text();
    expect(text).toContain('<script>window.__pwned = true</script>');
    expect(text).toContain('<img src=x onerror="window.__pwned = true">');
    expect(text).toContain('<img src=y onerror=alert(1)>');
    expect(text).toContain('<iframe src="https://evil.example"></iframe>');
    expect(text).toContain('[click](javascript:alert(1))');
    expect(text).toContain('<a href="javascript:alert(12)" onclick="alert(13)">raw anchor</a>');
    expect(w.find('pre').text()).toBe('<script>alert(11)</script>');
  });

  it('makes no network request (fetch, XHR or image load)', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network')));
    vi.stubGlobal('fetch', fetchSpy);
    const xhrOpen = vi.spyOn(window.XMLHttpRequest.prototype, 'open');
    const srcDesc = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, 'src');
    const imgSrc = vi.fn();
    Object.defineProperty(window.HTMLImageElement.prototype, 'src', {
      configurable: true,
      get() { return ''; },
      set(v) { imgSrc(v); },
    });
    const ImageCtor = vi.spyOn(window, 'Image');
    try {
      const w = render({ text: FIXTURE });
      await w.vm.$nextTick();
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(xhrOpen).not.toHaveBeenCalled();
      expect(imgSrc).not.toHaveBeenCalled();
      expect(ImageCtor).not.toHaveBeenCalled();
      expect(w.findAll('[data-md="image"]').length).toBeGreaterThan(0);
    } finally {
      if (srcDesc) Object.defineProperty(window.HTMLImageElement.prototype, 'src', srcDesc);
      else delete window.HTMLImageElement.prototype.src;
      vi.unstubAllGlobals();
    }
  });
});
