// @vitest-environment happy-dom
// ASK-009 (epic 10 NFR-016): AI answers render as sanitised Markdown with no
// raw HTML. Links and code are inert text, never executed or followed.
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { parseMarkdown } from '../../../src/renderer/lib/askMarkdown.js';
import AskMarkdown from '../../../src/renderer/components/AskMarkdown.vue';

const PAYLOAD = [
  '# Heading',
  '',
  'Auth lives in **session.js** and `requireAuth()` — see [the docs](javascript:alert(1)).',
  '',
  '<script>window.__pwned = true</script>',
  '<img src=x onerror="window.__pwned = true">',
  '<a href="https://evil.example">click</a>',
  '',
  '- first *item*',
  '- second <b>bold</b>',
  '',
  '1. one',
  '2. two',
  '',
  '```html',
  '<script>alert(2)</script>',
  '```',
].join('\n');

describe('parseMarkdown', () => {
  it('parses headings, paragraphs, lists and fenced code into plain-text blocks', () => {
    const blocks = parseMarkdown(PAYLOAD);
    const types = blocks.map((b) => b.type);
    expect(types).toEqual(['heading', 'paragraph', 'paragraph', 'list', 'list', 'code']);
    expect(blocks[0]).toMatchObject({ level: 1 });
    expect(blocks[3]).toMatchObject({ ordered: false });
    expect(blocks[4]).toMatchObject({ ordered: true });
    expect(blocks[5]).toMatchObject({ lang: 'html', text: '<script>alert(2)</script>' });
    const inline = blocks[1].inline;
    expect(inline.find((t) => t.type === 'strong')?.text).toBe('session.js');
    expect(inline.find((t) => t.type === 'code')?.text).toBe('requireAuth()');
    expect(inline.find((t) => t.type === 'link')).toMatchObject({ text: 'the docs', href: 'javascript:alert(1)' });
  });

  it('keeps raw HTML as literal text', () => {
    const blocks = parseMarkdown('<script>x()</script>');
    expect(blocks).toEqual([{ type: 'paragraph', inline: [{ type: 'text', text: '<script>x()</script>' }] }]);
  });

  it('tolerates empty and non-string input', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown(null)).toEqual([]);
  });
});

describe('AskMarkdown (NFR-016)', () => {
  it('renders an HTML / script payload as inert text: no script, img, anchor or event handler', () => {
    delete window.__pwned;
    const w = mount(AskMarkdown, { props: { text: PAYLOAD } });
    const el = w.element;
    expect(el.querySelectorAll('script, img, a, iframe, b, style')).toHaveLength(0);
    const attrs = [...el.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.name));
    expect(attrs.filter((a) => /^on|^href$|^src$/i.test(a))).toEqual([]);
    expect(w.html()).toContain('&lt;script&gt;');
    expect(w.text()).toContain('<script>window.__pwned = true</script>');
    expect(w.text()).toContain('<img src=x onerror="window.__pwned = true">');
    expect(window.__pwned).toBeUndefined();
    w.unmount();
  });

  it('renders Markdown structure with safe elements only', () => {
    const w = mount(AskMarkdown, { props: { text: PAYLOAD } });
    expect(w.find('h1, h2, h3, h4, [data-md="heading"]').exists()).toBe(true);
    expect(w.findAll('ul > li')).toHaveLength(2);
    expect(w.findAll('ol > li')).toHaveLength(2);
    expect(w.find('strong').text()).toBe('session.js');
    expect(w.find('em').text()).toBe('item');
    expect(w.find('pre').text()).toBe('<script>alert(2)</script>');
    w.unmount();
  });

  it('shows links as inert text with the target spelled out, not as clickable anchors', () => {
    const w = mount(AskMarkdown, { props: { text: 'See [docs](https://example.com/x).' } });
    const link = w.find('[data-md="link"]');
    expect(link.exists()).toBe(true);
    expect(link.element.tagName).not.toBe('A');
    expect(link.text()).toContain('docs');
    expect(w.text()).toContain('https://example.com/x');
    w.unmount();
  });

  it('does not use v-html anywhere in the component', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    // happy-dom replaces the global URL, so resolve the path with node:path.
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/renderer/components/AskMarkdown.vue');
    const src = fs.readFileSync(file, 'utf8');
    expect(src).not.toMatch(/v-html|innerHTML/);
  });
});
