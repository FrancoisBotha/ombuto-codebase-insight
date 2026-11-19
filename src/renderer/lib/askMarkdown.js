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

/** Parses an answer into blocks. Non-strings and empty text give []. */
export function parseMarkdown(src) {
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
