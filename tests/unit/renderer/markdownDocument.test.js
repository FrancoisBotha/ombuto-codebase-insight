// MDPRV-001 (epic 28 FR-172, NFR-056): document mode for the in-house
// Markdown parser. Repo Markdown is untrusted, so the output must be plain
// data: known block / inline token types only, raw HTML as literal text, and
// no unsafe link target.
import { describe, it, expect } from 'vitest';
import { parseMarkdown, parseDocument, classifyLink } from '../../../src/renderer/lib/askMarkdown.js';

const BLOCK_TYPES = new Set(['heading', 'paragraph', 'list', 'quote', 'code', 'table', 'rule']);
const INLINE_TYPES = new Set(['text', 'code', 'strong', 'em', 'strike', 'link', 'image']);
const UNSAFE_HREF = /^\s*(javascript|data|vbscript)\s*:/i;

/** Visits every block and inline token in a document tree. */
function walk(blocks, onBlock, onInline) {
  const inl = (tokens) => {
    for (const t of tokens ?? []) {
      onInline(t);
      if (t.inline) inl(t.inline);
    }
  };
  for (const b of blocks) {
    onBlock(b);
    inl(b.inline);
    if (b.type === 'list') {
      for (const item of b.items) {
        inl(item.inline);
        walk(item.children, onBlock, onInline);
      }
    }
    if (b.type === 'quote') walk(b.blocks, onBlock, onInline);
    if (b.type === 'table') {
      b.header.forEach(inl);
      b.rows.forEach((row) => row.forEach(inl));
    }
  }
}

const allInline = (blocks) => {
  const out = [];
  walk(blocks, () => {}, (t) => out.push(t));
  return out;
};
const allText = (blocks) => allInline(blocks).filter((t) => t.type === 'text').map((t) => t.text).join('');

describe('document mode is opt-in (Ask output unchanged)', () => {
  const SRC = ['# Title', '', '- [ ] task', '  - nested', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '---', '~~x~~'].join('\n');

  it('parseMarkdown without options returns the Ask shapes', () => {
    const ask = parseMarkdown(SRC);
    expect(ask[0]).toEqual({ type: 'heading', level: 1, inline: [{ type: 'text', text: 'Title' }] });
    expect(ask[0].id).toBeUndefined();
    // Ask list items stay plain inline arrays.
    expect(Array.isArray(ask[1].items[0])).toBe(true);
    expect(ask.some((b) => b.type === 'table' || b.type === 'rule')).toBe(false);
    expect(parseMarkdown(SRC, {})).toEqual(ask);
    expect(parseMarkdown(SRC, { mode: 'ask' })).toEqual(ask);
  });

  it('mode: "document" and parseDocument give the document tree', () => {
    const doc = parseDocument(SRC);
    expect(parseMarkdown(SRC, { mode: 'document' })).toEqual(doc);
    expect(doc.map((b) => b.type)).toEqual(['heading', 'list', 'table', 'rule', 'paragraph']);
  });

  it('tolerates empty and non-string input', () => {
    expect(parseDocument('')).toEqual([]);
    expect(parseDocument(null)).toEqual([]);
  });
});

describe('tables', () => {
  it('parses header, rows and per-column alignment', () => {
    const [t] = parseDocument(['| Name | Left | Mid | Right |', '|------|:-----|:---:|------:|', '| a | **b** | c | d |', 'e | f | g | h'].join('\n'));
    expect(t.type).toBe('table');
    expect(t.align).toEqual(['none', 'left', 'center', 'right']);
    expect(t.header.map((c) => c[0].text)).toEqual(['Name', 'Left', 'Mid', 'Right']);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0][1]).toEqual([{ type: 'strong', text: 'b' }]);
    expect(t.rows[1].map((c) => c[0].text)).toEqual(['e', 'f', 'g', 'h']);
  });

  it('keeps escaped pipes and never drops extra cells', () => {
    const [t] = parseDocument(['| a | b |', '| - | - |', '| x \\| y | z | extra |', '| short |'].join('\n'));
    expect(t.rows[0][0][0].text).toBe('x | y');
    expect(allText([t])).toContain('extra');
    expect(t.rows[1]).toHaveLength(2);
  });
});

describe('horizontal rules', () => {
  it.each(['---', '***', '___', '- - -', ' * * *'])('%s is a rule', (line) => {
    expect(parseDocument(`before\n\n${line}\n\nafter`).map((b) => b.type)).toEqual(['paragraph', 'rule', 'paragraph']);
  });
});

describe('lists', () => {
  it('nests unordered and ordered lists inside each other', () => {
    const [list] = parseDocument(['- one', '  1. one-a', '  2. one-b', '     - deep', '- two'].join('\n'));
    expect(list).toMatchObject({ type: 'list', ordered: false });
    expect(list.items).toHaveLength(2);
    const sub = list.items[0].children[0];
    expect(sub).toMatchObject({ type: 'list', ordered: true, start: 1 });
    expect(sub.items.map((i) => i.inline[0].text)).toEqual(['one-a', 'one-b']);
    expect(sub.items[1].children[0]).toMatchObject({ type: 'list', ordered: false });
    expect(sub.items[1].children[0].items[0].inline[0].text).toBe('deep');
    expect(list.items[1].inline[0].text).toBe('two');
  });

  it('nests an unordered list in an ordered one and keeps the start number', () => {
    const [list] = parseDocument(['3. three', '   - sub', '4. four'].join('\n'));
    expect(list).toMatchObject({ ordered: true, start: 3 });
    expect(list.items).toHaveLength(2);
    expect(list.items[0].children[0]).toMatchObject({ type: 'list', ordered: false });
  });

  it('parses task items with a checked flag', () => {
    const [list] = parseDocument(['- [ ] todo', '- [x] done', '- [X] also done', '- plain'].join('\n'));
    expect(list.items.map((i) => i.checked)).toEqual([false, true, true, null]);
    expect(list.items[0].inline).toEqual([{ type: 'text', text: 'todo' }]);
  });

  it('keeps a fenced block inside a list item', () => {
    const [list] = parseDocument(['1. Install:', '   ```bash', '   npm i', '   ```', '2. Run'].join('\n'));
    expect(list.items).toHaveLength(2);
    expect(list.items[0].children[0]).toEqual({ type: 'code', lang: 'bash', text: 'npm i' });
  });
});

describe('inline', () => {
  it('parses ~~strike~~', () => {
    const [p] = parseDocument('a ~~gone~~ b');
    expect(p.inline).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'strike', text: 'gone' },
      { type: 'text', text: ' b' },
    ]);
  });

  it('parses <https://…> and <mailto:…> autolinks as external links', () => {
    const inline = parseDocument('See <https://example.com/x> or <mailto:me@example.com>.')[0].inline;
    const links = inline.filter((t) => t.type === 'link');
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ href: 'https://example.com/x', kind: 'external', text: 'https://example.com/x' });
    expect(links[1]).toMatchObject({ href: 'mailto:me@example.com', kind: 'external' });
  });

  it('does not treat inline HTML as an autolink', () => {
    const inline = parseDocument('a <b>bold</b> <javascript:alert(1)>')[0].inline;
    expect(inline).toEqual([{ type: 'text', text: 'a <b>bold</b> <javascript:alert(1)>' }]);
  });
});

describe('headings', () => {
  it('carry GitHub-style slug ids, de-duplicated in the document', () => {
    const doc = parseDocument(['# Foo', '## Foo', '### Foo', '## Hello, World! `code`', '> # Foo', 'Setext', '======'].join('\n'));
    const ids = [];
    walk(doc, (b) => b.type === 'heading' && ids.push(b.id), () => {});
    expect(ids).toEqual(['foo', 'foo-1', 'foo-2', 'hello-world-code', 'foo-3', 'setext']);
  });
});

describe('code blocks and front matter', () => {
  it('keeps the fence language label', () => {
    expect(parseDocument('```js title="x"\nconst a = 1;\n```')).toEqual([{ type: 'code', lang: 'js', text: 'const a = 1;' }]);
    expect(parseDocument('~~~~\n```\ninner\n```\n~~~~')).toEqual([{ type: 'code', lang: '', text: '```\ninner\n```' }]);
  });

  it('turns a leading --- block into a code block', () => {
    const doc = parseDocument(['---', 'title: Hi', 'tags: [a]', '---', '', '# Body'].join('\n'));
    expect(doc[0]).toMatchObject({ type: 'code', lang: 'yaml', text: 'title: Hi\ntags: [a]', frontMatter: true });
    expect(doc[1]).toMatchObject({ type: 'heading', id: 'body' });
  });
});

describe('images', () => {
  it('parse as image tokens flagged remote or relative', () => {
    const inline = parseDocument('![logo](docs/logo.png) ![badge](https://img.shields.io/x.svg "t") ![p](//cdn.example/p.png) ![h](http://x/y.png)')[0].inline;
    const imgs = inline.filter((t) => t.type === 'image');
    expect(imgs).toEqual([
      { type: 'image', alt: 'logo', src: 'docs/logo.png', remote: false },
      { type: 'image', alt: 'badge', src: 'https://img.shields.io/x.svg', remote: true },
      { type: 'image', alt: 'p', src: '//cdn.example/p.png', remote: true },
      { type: 'image', alt: 'h', src: 'http://x/y.png', remote: true },
    ]);
  });

  it('keeps an image inside a link (badge)', () => {
    const [link] = parseDocument('[![CI](https://ci/badge.svg)](https://ci/run)')[0].inline;
    expect(link).toMatchObject({ type: 'link', kind: 'external', href: 'https://ci/run' });
    expect(link.inline[0]).toMatchObject({ type: 'image', alt: 'CI', remote: true });
  });

  it('turns an image with an unsafe source into text', () => {
    const inline = parseDocument('![x](javascript:alert(1)) ![y](data:image/png;base64,AAA)')[0].inline;
    expect(inline.some((t) => t.type === 'image')).toBe(false);
    expect(allText([{ type: 'paragraph', inline }])).toContain('javascript:alert(1)');
  });
});

describe('link classification', () => {
  it('classifies relative paths with line ranges', () => {
    expect(classifyLink('docs/setup.md')).toEqual({ kind: 'relative', path: 'docs/setup.md', start: null, end: null, anchor: null });
    expect(classifyLink('../src/index.js#L10')).toEqual({ kind: 'relative', path: '../src/index.js', start: 10, end: 10, anchor: null });
    expect(classifyLink('src/a.js#L10-L20')).toEqual({ kind: 'relative', path: 'src/a.js', start: 10, end: 20, anchor: null });
    expect(classifyLink('docs/setup.md#install')).toMatchObject({ kind: 'relative', path: 'docs/setup.md', anchor: 'install' });
  });

  it('classifies anchors, external and unsafe targets', () => {
    expect(classifyLink('#installation')).toEqual({ kind: 'anchor', anchor: 'installation' });
    for (const h of ['http://a.b', 'https://a.b/c', 'mailto:x@y.z']) expect(classifyLink(h).kind).toBe('external');
    for (const h of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:x', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'ftp://x', 'C:\\x', '//evil.example', '']) {
      expect(classifyLink(h).kind).toBe('unsafe');
    }
  });

  it('puts the classification on link tokens and renders unsafe links as plain text', () => {
    const inline = parseDocument('[a](docs/x.md#L3-L4) [b](#top) [c](https://e.x) [d](javascript:alert(1))')[0].inline;
    const links = inline.filter((t) => t.type === 'link');
    expect(links.map((l) => l.kind)).toEqual(['relative', 'anchor', 'external']);
    expect(links[0]).toMatchObject({ text: 'a', href: 'docs/x.md#L3-L4', path: 'docs/x.md', start: 3, end: 4 });
    expect(inline[inline.length - 1]).toEqual({ type: 'text', text: ' [d](javascript:alert(1))' });
  });
});

describe('raw HTML and unsupported syntax', () => {
  it('keeps block and inline HTML as literal text', () => {
    const doc = parseDocument(['<div align="center">', '  <img src=x onerror="alert(1)">', '</div>', '', 'Inline <b onclick="x()">b</b> text.'].join('\n'));
    expect(doc.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    expect(doc[0].inline).toEqual([{ type: 'text', text: '<div align="center">\n  <img src=x onerror="alert(1)">\n</div>' }]);
    expect(allText(doc)).toContain('<b onclick="x()">b</b>');
  });

  it('degrades unsupported syntax to visible text', () => {
    const src = 'Footnote[^1] and [ref][r] and $$math$$.\n\n[^1]: note\n[r]: https://x';
    expect(allText(parseDocument(src))).toContain('[^1]');
    expect(allText(parseDocument(src))).toContain('[r]: https://x');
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
  ].join('\n');

  it('produces only known token types, literal HTML and no unsafe href', () => {
    const doc = parseDocument(FIXTURE);
    const inline = [];
    walk(
      doc,
      (b) => expect(BLOCK_TYPES.has(b.type), `block ${b.type}`).toBe(true),
      (t) => {
        expect(INLINE_TYPES.has(t.type), `inline ${t.type}`).toBe(true);
        inline.push(t);
      },
    );
    for (const t of inline) {
      if (t.type === 'link') {
        expect(t.kind).not.toBe('unsafe');
        expect(t.href).not.toMatch(UNSAFE_HREF);
        expect(classifyLink(t.href).kind).not.toBe('unsafe');
      }
      if (t.type === 'image') expect(t.src).not.toMatch(UNSAFE_HREF);
    }
    // No property anywhere carries HTML for pass-through.
    expect(JSON.stringify(doc)).not.toMatch(/"(html|innerHTML|__html)"\s*:/);
    const text = allText(doc);
    expect(text).toContain('<script>window.__pwned = true</script>');
    expect(text).toContain('<img src=x onerror="window.__pwned = true">');
    expect(text).toContain('<img src=y onerror=alert(1)>');
    expect(text).toContain('javascript:alert(1)');
    expect(text).toContain('<iframe src="https://evil.example"></iframe>');
    const imgs = inline.filter((t) => t.type === 'image');
    expect(imgs.map((i) => [i.alt, i.remote])).toEqual([['remote', true], ['rel', false]]);
    expect(doc.find((b) => b.type === 'code').text).toBe('<script>alert(11)</script>');
  });
});

describe('NFR-056 performance', () => {
  it('parses a generated 5,000-line document well within 300 ms', () => {
    const chunk = [
      '## Section heading with `code` and **bold**',
      '',
      'A paragraph line with a [link](docs/a.md#L1-L5), ~~strike~~, *em* and <https://example.com>.',
      'A second line of the same paragraph with ![img](a.png) and <b>html</b>.',
      '',
      '- item one',
      '  - [ ] nested task',
      '1. ordered',
      '',
      '| a | b |',
      '|:--|--:|',
      '| 1 | 2 |',
      '',
      '```js',
      'const x = 1;',
      '```',
      '---',
    ];
    const lines = [];
    while (lines.length < 5000) lines.push(...chunk);
    const src = lines.slice(0, 5000).join('\n');
    // One long paragraph too, to rule out quadratic inline scanning.
    const longPara = Array.from({ length: 5000 }, (_, i) => `line ${i} with *em* and \`c\` and [l](x.md)`).join('\n');
    parseDocument(src); // warm up the JIT
    const t0 = performance.now();
    const doc = parseDocument(src);
    const t1 = performance.now();
    parseDocument(longPara);
    const t2 = performance.now();
    expect(doc.length).toBeGreaterThan(1000);
    expect(t1 - t0).toBeLessThan(150);
    expect(t2 - t1).toBeLessThan(150);
  });
});
