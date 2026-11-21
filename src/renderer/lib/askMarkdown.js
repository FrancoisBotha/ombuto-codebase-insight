// A small Markdown parser for AI answers (epic 10 NFR-016). It produces plain
// data (blocks of inline text tokens) that AskMarkdown.vue renders through
// Vue text interpolation only, so nothing in an answer is ever parsed as HTML:
// raw HTML stays literal text, links are inert text with their target spelled
// out, and code is shown, never run. Repo content can carry prompt injection,
// so this is deliberately not a full CommonMark implementation.
//
// Blocks: { type: 'heading', level, inline } | { type: 'paragraph', inline } |
//         { type: 'list', ordered, items: inline[] } | { type: 'quote', inline } |
//         { type: 'code', lang, text }
// Inline: { type: 'text'|'code'|'strong'|'em', text } | { type: 'link', text, href }

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d{1,9}[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

// Inline patterns, tried left to right; the earliest match wins.
const INLINE = [
  ['code', /`([^`\n]+)`/],
  ['link', /\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/],
  // Asterisks only: underscores are too common in identifiers (__dirname).
  ['strong', /\*\*([^*\n]+)\*\*/],
  ['em', /\*([^*\s][^*\n]*)\*/],
];

/** Splits one line (or a joined paragraph) into inline tokens. */
export function parseInline(src) {
  const out = [];
  let rest = String(src ?? '');
  const pushText = (text) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.type === 'text') last.text += text;
    else out.push({ type: 'text', text });
  };
  while (rest) {
    let best = null;
    for (const [type, re] of INLINE) {
      const m = re.exec(rest);
      if (m && (best === null || m.index < best.m.index)) best = { type, m };
    }
    if (!best) {
      pushText(rest);
      break;
    }
    const { type, m } = best;
    pushText(rest.slice(0, m.index));
    if (type === 'link') out.push({ type: 'link', text: m[1], href: m[2] });
    else out.push({ type, text: m[1] });
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

/**
 * Parses an answer into blocks. Non-strings and empty text give [].
 * `{ mode: 'document' }` switches to the document parser (parseDocument);
 * without it the output is the Ask answer format above.
 */
export function parseMarkdown(src, options) {
  if (options?.mode === 'document') return parseDocument(src);
  if (typeof src !== 'string' || src.trim() === '') return [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  let list = null;
  let quote = [];

  const flushPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', inline: parseInline(para.join(' ')) });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: 'list', ordered: list.ordered, items: list.items.map(parseInline) });
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) blocks.push({ type: 'quote', inline: parseInline(quote.join(' ')) });
    quote = [];
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flushAll();
      const body = [];
      let j = i + 1;
      while (j < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[j])) body.push(lines[j++]);
      blocks.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') });
      i = j; // skip the closing fence (or run to the end when it is missing)
      continue;
    }
    if (line.trim() === '') {
      flushAll();
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      flushAll();
      blocks.push({ type: 'heading', level: h[1].length, inline: parseInline(h[2]) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    if (bullet || ordered) {
      flushPara();
      flushQuote();
      const isOrdered = Boolean(ordered);
      if (list && list.ordered !== isOrdered) flushList();
      if (!list) list = { ordered: isOrdered, items: [] };
      list.items.push((bullet ?? ordered)[1]);
      continue;
    }
    const qm = QUOTE.exec(line);
    if (qm) {
      flushPara();
      flushList();
      quote.push(qm[1]);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // A continuation line of the last list item.
      list.items[list.items.length - 1] += ' ' + line.trim();
      continue;
    }
    flushList();
    flushQuote();
    para.push(line.trim());
  }
  flushAll();
  return blocks;
}

// ---------------------------------------------------------------------------
// Document mode (epic 28 FR-172, NFR-056): repo Markdown shown formatted in
// Files. Repo content is as untrusted as an AI answer, so the rules above
// hold: plain data only, raw HTML as literal text, nothing fetched. Link and
// image targets are classified here so the renderer never has to judge a URL.
//
// Blocks: { type: 'heading', level, id, inline } | { type: 'paragraph', inline } |
//         { type: 'list', ordered, start, items: Item[] } |
//         { type: 'quote', blocks } | { type: 'code', lang, text, frontMatter? } |
//         { type: 'table', align: ('left'|'center'|'right'|'none')[],
//           header: inline[], rows: inline[][] } | { type: 'rule' }
// Item:   { checked: true|false|null, inline, children: Block[] }
// Inline: { type: 'text'|'code'|'strong'|'em'|'strike', text } |
//         { type: 'link', text, inline, href, kind, ...classifyLink(href) } |
//         { type: 'image', alt, src, remote }
// Links with an unsafe target, and images whose source is neither remote nor
// a relative path, stay as their literal source text.

const D_FENCE = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const D_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const D_SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const D_RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const D_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*?))?[ \t]*$/;
const D_TASK = /^\[([ xX])\](?:[ \t]+(.*))?$/;
const D_QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const D_HTML = /^ {0,3}<(?:!--|\/?[A-Za-z][\w-]*(?=[\s/>]|$))/;
const D_DELIM_CELL = /^:?-+:?$/;
const MD_ESCAPE = /\\([!-/:-@[-`{-~])/g;

const DEST = String.raw`(<[^<>\n]*>|(?:[^()\s\\]|\\.|\((?:[^()\s\\]|\\.)*\))+)`;
const TITLE = String.raw`(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?`;
const LABEL = String.raw`((?:[^\[\]\\\n]|\\.|\[(?:[^\[\]\\\n]|\\.)*\])+)`;

// Global regexes, tried left to right from the current position; the earliest
// match wins. Each pattern's next match is cached until the scan passes it, so
// a long paragraph is scanned in roughly linear time.
const D_INLINE = [
  ['escape', /\\([!-/:-@[-`{-~])/g],
  ['code', /(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g],
  ['autolink', /<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi],
  ['image', new RegExp(String.raw`!\[((?:[^\[\]\\\n]|\\.)*)\]\(\s*${DEST}?${TITLE}\s*\)`, 'g')],
  ['link', new RegExp(String.raw`\[${LABEL}\]\(\s*${DEST}${TITLE}\s*\)`, 'g')],
  ['strike', /~~(?=\S)([^~]*?\S)~~/g],
  ['strong', /\*\*(?=[^\s*])([^*]*?[^\s*])\*\*/g],
  ['strong', /(?<![\p{L}\p{N}_])__(?=[^\s_])([^_]*?[^\s_])__(?![\p{L}\p{N}_])/gu],
  ['em', /\*(?=[^\s*])([^*]*?[^\s*])\*/g],
  ['em', /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]*?[^\s_])_(?![\p{L}\p{N}_])/gu],
];

const unescapeMd = (s) => s.replace(MD_ESCAPE, '$1');

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function unwrapDest(dest) {
  let d = String(dest ?? '').trim();
  if (d.startsWith('<') && d.endsWith('>')) d = d.slice(1, -1).trim();
  return unescapeMd(d);
}

/** Concatenated visible text of inline tokens (image alt text included). */
function plainText(tokens) {
  return tokens.map((t) => (t.type === 'image' ? t.alt : t.inline ? plainText(t.inline) : t.text ?? '')).join('');
}

/**
 * Classifies a link target. Returns { kind: 'anchor', anchor } |
 * { kind: 'external' } (http, https, mailto) |
 * { kind: 'relative', path, start, end, anchor } (a repo path; a #L10 or
 * #L10-L20 suffix gives start / end) | { kind: 'unsafe' } for everything else
 * (javascript:, data:, vbscript:, any other scheme, protocol-relative, empty).
 */
export function classifyLink(href) {
  const raw = String(href ?? '').trim();
  // Browsers ignore control characters and spaces inside a scheme ("java\tscript:").
  const probe = raw.replace(/[\u0000- \u007f-\u009f]/g, '');
  if (!probe) return { kind: 'unsafe' };
  if (probe[0] === '#') return { kind: 'anchor', anchor: safeDecode(probe.slice(1)) };
  if (/^https?:\/\/[^/]/i.test(probe) || /^mailto:\S/i.test(probe)) return { kind: 'external' };
  // Any other scheme (including entity- or percent-encoded colons) or a
  // protocol-relative / UNC target is unsafe.
  if (/^[/\\]{2}/.test(probe) || /:|&#|%3a/i.test(probe.split(/[/?#]/)[0])) return { kind: 'unsafe' };
  const hash = raw.indexOf('#');
  let pathPart = hash < 0 ? raw : raw.slice(0, hash);
  const frag = hash < 0 ? '' : raw.slice(hash + 1);
  const q = pathPart.indexOf('?');
  if (q >= 0) pathPart = pathPart.slice(0, q);
  const path = safeDecode(pathPart);
  if (!path) return { kind: 'unsafe' };
  let start = null;
  let end = null;
  let anchor = null;
  const lm = /^L(\d+)(?:-L?(\d+))?$/i.exec(frag);
  if (lm) {
    start = Number(lm[1]);
    end = lm[2] ? Number(lm[2]) : start;
    if (end < start) [start, end] = [end, start];
  } else if (frag) {
    anchor = safeDecode(frag);
  }
  return { kind: 'relative', path, start, end, anchor };
}

/** 'remote' (http, https, protocol-relative), 'relative' (repo path) or null (unsafe). */
function imageKind(src) {
  if (!src) return null;
  if (/^(https?:)?\/\/[^/]/i.test(src)) return 'remote';
  return classifyLink(src).kind === 'relative' ? 'relative' : null;
}

function trimCode(s) {
  return s.length > 2 && s[0] === ' ' && s[s.length - 1] === ' ' && s.trim() ? s.slice(1, -1) : s;
}

/** Splits a line into document-mode inline tokens. */
export function parseDocumentInline(src) {
  const s = String(src ?? '');
  const out = [];
  const pushText = (text) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.type === 'text') last.text += text;
    else out.push({ type: 'text', text });
  };
  const next = new Array(D_INLINE.length); // undefined: not searched yet; null: no more matches
  let pos = 0;
  while (pos < s.length) {
    let best = -1;
    for (let k = 0; k < D_INLINE.length; k++) {
      let m = next[k];
      if (m === undefined || (m !== null && m.index < pos)) {
        const re = D_INLINE[k][1];
        re.lastIndex = pos;
        m = re.exec(s);
        next[k] = m;
      }
      if (m && (best < 0 || m.index < next[best].index)) best = k;
    }
    if (best < 0) {
      pushText(s.slice(pos));
      break;
    }
    const type = D_INLINE[best][0];
    const m = next[best];
    pushText(s.slice(pos, m.index));
    pos = m.index + m[0].length;
    if (type === 'escape') pushText(m[1]);
    else if (type === 'code') out.push({ type: 'code', text: trimCode(m[2]) });
    else if (type === 'autolink') {
      const href = m[1];
      out.push({ type: 'link', text: href, inline: [{ type: 'text', text: href }], href, ...classifyLink(href) });
    } else if (type === 'image') {
      const src = unwrapDest(m[2]);
      const kind = imageKind(src);
      if (kind) out.push({ type: 'image', alt: unescapeMd(m[1]), src, remote: kind === 'remote' });
      else pushText(m[0]);
    } else if (type === 'link') {
      const href = unwrapDest(m[2]);
      const cls = classifyLink(href);
      if (cls.kind === 'unsafe') pushText(m[0]);
      else {
        const inline = parseDocumentInline(m[1]);
        out.push({ type: 'link', text: plainText(inline), inline, href, ...cls });
      }
    } else out.push({ type, text: m[1] });
  }
  return out;
}

/** GitHub-style heading slug: lower case, punctuation dropped, spaces to '-'. */
export function slugify(text) {
  return String(text ?? '')
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** Returns a slug function that de-duplicates within one document (foo, foo-1, ...). */
function makeSlugger() {
  const seen = new Map();
  return (text) => {
    const base = slugify(text) || 'section';
    let id = base;
    if (seen.has(base)) {
      let n = seen.get(base);
      do id = `${base}-${++n}`;
      while (seen.has(id));
      seen.set(base, n);
    }
    seen.set(id, 0);
    return id;
  };
}

function indentOf(line) {
  let n = 0;
  for (const c of line) {
    if (c === ' ') n++;
    else if (c === '\t') n += 4 - (n % 4);
    else break;
  }
  return n;
}

/** Splits a table row into cell sources; `\|` is a literal pipe. */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

function alignOf(cell) {
  const l = cell.startsWith(':');
  const r = cell.endsWith(':');
  return l && r ? 'center' : l ? 'left' : r ? 'right' : 'none';
}

/** Turns the list builder's working state into plain list blocks. */
function finishList(l) {
  return {
    type: 'list',
    ordered: l.ordered,
    start: l.start,
    items: l.items.map((it) => ({
      checked: it.checked,
      inline: parseDocumentInline(it.lines.join(' ')),
      children: it.children.map((c) => {
        if (c.type === 'list') return finishList(c);
        if (c.lines) return { type: 'paragraph', inline: parseDocumentInline(c.lines.join(' ')) };
        return c;
      }),
    })),
  };
}

function parseDocBlocks(lines, slug, top) {
  const blocks = [];
  let para = [];
  let quote = [];
  // list: { root, stack: [{ list, indent }], blank } while a list is open.
  let list = null;

  const flushPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', inline: parseDocumentInline(para.join(' ')) });
    para = [];
  };
  const flushQuote = () => {
    if (quote.length) blocks.push({ type: 'quote', blocks: parseDocBlocks(quote, slug, false) });
    quote = [];
  };
  const flushList = () => {
    if (list) blocks.push(finishList(list.root));
    list = null;
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };
  const heading = (level, text) => {
    const inline = parseDocumentInline(text);
    blocks.push({ type: 'heading', level, id: slug(plainText(inline)), inline });
  };
  const deepestItem = () => {
    const items = list.stack[list.stack.length - 1].list.items;
    return items[items.length - 1];
  };
  // The item an indented line (code fence, paragraph after a blank) belongs to, or null.
  const listTarget = (indent) => {
    const { stack } = list;
    if (indent < stack[0].indent + 2) return null;
    while (stack.length > 1 && indent < stack[stack.length - 1].indent + 2) stack.pop();
    return deepestItem();
  };
  const addItem = (indent, marker, text) => {
    const ordered = /\d/.test(marker);
    const task = D_TASK.exec(text);
    const item = { checked: task ? task[1] !== ' ' : null, lines: [task ? (task[2] ?? '') : text], children: [] };
    item.cur = item.lines;
    const fresh = () => ({ type: 'list', ordered, start: ordered ? parseInt(marker, 10) : null, items: [] });
    if (!list) {
      const root = fresh();
      list = { root, stack: [{ list: root, indent }], blank: false };
    } else {
      const { stack } = list;
      while (stack.length > 1 && indent < stack[stack.length - 1].indent) stack.pop();
      const topList = stack[stack.length - 1];
      if (indent >= topList.indent + 2) {
        const parent = deepestItem();
        const nested = fresh();
        parent.children.push(nested);
        parent.cur = null;
        stack.push({ list: nested, indent });
      } else if (topList.list.ordered !== ordered) {
        if (stack.length === 1) {
          flushList();
          addItem(indent, marker, text);
          return;
        }
        stack.pop();
        const parent = deepestItem();
        const nested = fresh();
        parent.children.push(nested);
        parent.cur = null;
        stack.push({ list: nested, indent });
      }
    }
    list.blank = false;
    list.stack[list.stack.length - 1].list.items.push(item);
  };

  let i = 0;
  if (top && /^---[ \t]*$/.test(lines[0])) {
    // Front matter: a leading --- block, shown as a code block.
    let j = 1;
    while (j < lines.length && !/^(---|\.\.\.)[ \t]*$/.test(lines[j])) j++;
    if (j < lines.length) {
      blocks.push({ type: 'code', lang: 'yaml', text: lines.slice(1, j).join('\n'), frontMatter: true });
      i = j + 1;
    }
  }

  for (; i < lines.length; i++) {
    const line = lines[i];
    const indent = indentOf(line);

    const fence = D_FENCE.exec(line);
    if (fence) {
      const close = new RegExp(`^[ \\t]*${fence[2][0]}{${fence[2].length},}[ \\t]*$`);
      const strip = new RegExp(`^ {0,${fence[1].length}}`);
      const body = [];
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j])) body.push(lines[j++].replace(strip, ''));
      i = j; // skip the closing fence (or run to the end when it is missing)
      const code = { type: 'code', lang: fence[3] || '', text: body.join('\n') };
      flushPara();
      flushQuote();
      const item = list && listTarget(indent);
      if (item) {
        item.children.push(code);
        item.cur = null;
        list.blank = false;
      } else {
        flushList();
        blocks.push(code);
      }
      continue;
    }

    if (line.trim() === '') {
      flushPara();
      flushQuote();
      if (list) list.blank = true;
      continue;
    }

    if (para.length) {
      const st = D_SETEXT.exec(line);
      if (st) {
        const text = para.join(' ');
        para = [];
        heading(st[1][0] === '=' ? 1 : 2, text);
        continue;
      }
    }

    if (D_RULE.test(line)) {
      flushAll();
      blocks.push({ type: 'rule' });
      continue;
    }

    const h = D_HEADING.exec(line);
    if (h) {
      flushAll();
      heading(h[1].length, h[2] ?? '');
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|')) {
      const header = splitRow(line);
      const delim = splitRow(lines[i + 1]);
      if (header.length === delim.length && delim.every((c) => D_DELIM_CELL.test(c))) {
        flushAll();
        const n = header.length;
        const rows = [];
        let j = i + 2;
        while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) {
          let cells = splitRow(lines[j++]);
          // Extra cells join the last column rather than being dropped.
          if (cells.length > n) cells = cells.slice(0, n - 1).concat(cells.slice(n - 1).join(' | '));
          while (cells.length < n) cells.push('');
          rows.push(cells.map(parseDocumentInline));
        }
        blocks.push({ type: 'table', align: delim.map(alignOf), header: header.map(parseDocumentInline), rows });
        i = j - 1;
        continue;
      }
    }

    if (!list && !para.length && !quote.length && indent >= 4) {
      // Indented code block.
      let j = i;
      let last = i;
      while (j < lines.length && (lines[j].trim() === '' || indentOf(lines[j]) >= 4)) {
        if (lines[j].trim() !== '') last = j;
        j++;
      }
      const text = lines
        .slice(i, last + 1)
        .map((l) => l.replace(/^(?: {4}| {0,3}\t)/, ''))
        .join('\n');
      blocks.push({ type: 'code', lang: '', text });
      i = last;
      continue;
    }

    const item = D_ITEM.exec(line);
    if (item) {
      flushPara();
      flushQuote();
      addItem(indent, item[2], item[3] ?? '');
      continue;
    }

    const qm = D_QUOTE.exec(line);
    if (qm) {
      flushPara();
      flushList();
      quote.push(qm[1]);
      continue;
    }

    if (list) {
      if (!list.blank) {
        // Continuation (indented or lazy) of the most recent item.
        const target = deepestItem();
        if (target.cur) target.cur.push(line.trim());
        else {
          const p = { type: 'paragraph', lines: [line.trim()] };
          target.children.push(p);
          target.cur = p.lines;
        }
        continue;
      }
      const target = listTarget(indent);
      if (target) {
        // An indented paragraph after a blank line stays in its item.
        const p = { type: 'paragraph', lines: [line.trim()] };
        target.children.push(p);
        target.cur = p.lines;
        list.blank = false;
        continue;
      }
      flushList();
    }

    if (quote.length) {
      quote.push(line); // lazy continuation of the quote
      continue;
    }

    if (!para.length && D_HTML.test(line)) {
      // Raw HTML block: kept verbatim as a single literal text token.
      const body = [line];
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== '') body.push(lines[j++]);
      blocks.push({ type: 'paragraph', inline: [{ type: 'text', text: body.join('\n') }] });
      i = j - 1;
      continue;
    }

    para.push(line.trim());
  }
  flushAll();
  return blocks;
}

/**
 * Parses a Markdown document (README, docs) into document-mode blocks.
 * Non-strings and empty text give [].
 */
export function parseDocument(src) {
  if (typeof src !== 'string' || src.trim() === '') return [];
  const lines = src.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  return parseDocBlocks(lines, makeSlugger(), true);
}
