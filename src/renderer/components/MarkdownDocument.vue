<script>
// Renders a repository Markdown file formatted (epic 28 FR-172, NFR-056).
//
// Safety: the source is parsed by lib/askMarkdown.js in document mode into
// plain data, and drawn with text vnodes only (h() with string children; no
// HTML string ever reaches the DOM):
// - raw HTML in the source stays literal text;
// - links have no href: clicking one (or Enter) emits `link` with the
//   classified token ({ type: 'link', kind: 'relative' | 'anchor' |
//   'external', href, path, start, end, anchor, text, inline }) plus
//   { missing }, and the host decides what to do;
// - images never become <img>: a dashed placeholder shows the alt text and
//   the source as text, so nothing is fetched.
// Heading ids are prefixed ('md-<slug>') so repo content cannot clobber
// globals by element id; data-anchor carries the bare slug used by
// scrollToAnchor().
//
// Speed (NFR-056: 5,000 lines within 300 ms): the whole document is built by
// one render function as plain child arrays. Template v-for fragments mount
// each child with insertBefore against an anchor, which is quadratic on long
// documents in some DOM implementations; plain arrays are appended in order.
import { computed, h, ref } from 'vue';
import { parseMarkdown, slugify } from '../lib/askMarkdown.js';
import OmTooltip from './ds/OmTooltip.vue';

// Element styles live in the <style> block below (prefixed .om-md), so the
// thousands of elements in a long document carry a class at most instead of
// an inline style string to parse.
const MISSING_TIP = 'Not in this commit';
const cellAlign = (a) => (a === 'center' || a === 'right' ? a : undefined);

export default {
  name: 'MarkdownDocument',
  props: {
    /** Markdown source. */
    text: { type: String, default: '' },
    /** Pre-parsed document-mode blocks (parseMarkdown(src, { mode: 'document' })); overrides `text`. */
    blocks: { type: Array, default: null },
    /**
     * Marks relative links as missing ("Not in this commit"): a function
     * (linkToken) => boolean, or a Set / array of link paths (token.path).
     */
    missing: { type: [Function, Object, Array], default: null },
  },
  emits: ['link'],
  setup(props, { emit, expose }) {
    const root = ref(null);
    const doc = computed(() => props.blocks ?? parseMarkdown(props.text, { mode: 'document' }));

    function isMissing(token) {
      if (token.kind !== 'relative') return false;
      const m = props.missing;
      if (!m) return false;
      if (typeof m === 'function') return !!m(token);
      if (m instanceof Set) return m.has(token.path);
      if (Array.isArray(m)) return m.includes(token.path);
      return false;
    }

    // --- Inline tokens -------------------------------------------------------
    function renderImage(t) {
      return h('span', { 'data-md': 'image', class: 'om-md-image' }, [
        h('span', { class: 'mdi mdi-image-outline', 'aria-hidden': 'true' }),
        h('span', { 'data-md': 'image-alt' }, t.alt || 'Image'),
        h('span', { 'data-md': 'image-src', class: 'om-md-image-src' }, String(t.src ?? '')),
      ]);
    }

    function renderLink(t) {
      const kind = t.kind;
      // Defensive: the parser already turns unsafe targets into text.
      if (kind !== 'relative' && kind !== 'anchor' && kind !== 'external') return String(t.text ?? '');
      const missing = isMissing(t);
      const external = kind === 'external';
      const activate = (e) => {
        e.preventDefault();
        emit('link', t, { missing });
      };
      const children = renderInline(t.inline ?? [{ type: 'text', text: t.text }]);
      if (external) {
        if (t.href !== t.text) children.push(h('span', { 'data-md': 'link-target', class: 'om-md-link-target' }, String(t.href ?? '')));
        children.push(h('span', { class: 'mdi mdi-open-in-new', 'aria-hidden': 'true' }));
      }
      const a = h(
        'a',
        {
          'data-md': 'link',
          'data-kind': kind,
          'data-missing': missing ? 'true' : undefined,
          role: 'link',
          tabindex: '0',
          class: missing ? 'om-md-link om-md-link--missing' : external ? 'om-md-link om-md-link--external' : 'om-md-link om-md-link--repo',
          onClick: activate,
          onKeydown: (e) => {
            if (e.key === 'Enter') activate(e);
          },
        },
        children,
      );
      return missing ? h(OmTooltip, { text: MISSING_TIP }, { default: () => [a] }) : a;
    }

    function renderInline(tokens) {
      const out = [];
      for (const t of tokens ?? []) {
        switch (t.type) {
          case 'code':
            out.push(h('code', { 'data-md': 'code', class: 'om-md-code' }, t.text));
            break;
          case 'strong':
            out.push(h('strong', t.text));
            break;
          case 'em':
            out.push(h('em', t.text));
            break;
          case 'strike':
            out.push(h('del', t.text));
            break;
          case 'link':
            out.push(renderLink(t));
            break;
          case 'image':
            out.push(renderImage(t));
            break;
          default:
            out.push(String(t.text ?? ''));
        }
      }
      return out;
    }

    // --- Blocks --------------------------------------------------------------
    function renderList(b) {
      const task = b.items.some((it) => it.checked !== null);
      const attrs = { 'data-md': 'list', class: task ? 'om-md-list om-md-list--task' : 'om-md-list' };
      if (b.ordered && b.start != null && b.start !== 1) attrs.start = b.start;
      return h(
        b.ordered ? 'ol' : 'ul',
        attrs,
        b.items.map((item) => {
          const kids = [];
          if (item.checked !== null) kids.push(h('input', { type: 'checkbox', disabled: true, checked: item.checked, 'data-md': 'task' }));
          kids.push(h('span', renderInline(item.inline)));
          if (item.children?.length) kids.push(h('div', { 'data-md': 'blocks', class: 'om-md-blocks om-md-item-blocks' }, renderBlocks(item.children)));
          return h('li', item.checked !== null ? { class: 'om-md-task' } : null, kids);
        }),
      );
    }

    function renderTable(b) {
      const align = (ci) => cellAlign(b.align?.[ci]);
      return h('div', { class: 'om-md-table-wrap' }, [
        h('table', { 'data-md': 'table', class: 'om-md-table' }, [
          h('thead', [h('tr', b.header.map((c, ci) => h('th', { 'data-align': align(ci) }, renderInline(c))))]),
          h('tbody', b.rows.map((r) => h('tr', r.map((c, ci) => h('td', { 'data-align': align(ci) }, renderInline(c)))))),
        ]),
      ]);
    }

    function renderBlock(b) {
      switch (b.type) {
        case 'heading': {
          const level = Math.min(6, Math.max(1, Number(b.level) || 1));
          return h('h' + level, { id: 'md-' + b.id, 'data-anchor': b.id, 'data-md': 'heading' }, renderInline(b.inline));
        }
        case 'paragraph':
          return h('p', renderInline(b.inline));
        case 'quote':
          return h('blockquote', { 'data-md': 'quote' }, [h('div', { 'data-md': 'blocks', class: 'om-md-blocks' }, renderBlocks(b.blocks))]);
        case 'list':
          return renderList(b);
        case 'code': {
          const kids = [];
          if (b.lang) kids.push(h('span', { 'data-md': 'code-lang', class: 'om-md-code-lang' }, b.lang));
          kids.push(h('pre', { 'data-md': 'code-block', 'data-lang': b.lang || undefined, class: 'om-md-pre' }, b.text));
          return h('div', { 'data-md': 'code-wrap', class: 'om-md-code-wrap' }, kids);
        }
        case 'table':
          return renderTable(b);
        case 'rule':
          return h('hr');
        default:
          return null;
      }
    }

    function renderBlocks(blocks) {
      const out = [];
      for (const b of blocks ?? []) {
        const v = renderBlock(b);
        if (v) out.push(v);
      }
      return out;
    }

    // --- Anchors -------------------------------------------------------------
    /**
     * Scrolls to the heading whose anchor matches (`#install`, `install`, or
     * the heading text). Returns true when a heading was found.
     */
    function scrollToAnchor(anchor) {
      const el = root.value;
      if (!el) return false;
      let a = String(anchor ?? '').trim().replace(/^#/, '');
      try {
        a = decodeURIComponent(a);
      } catch {
        /* keep as is */
      }
      if (!a) return false;
      const headings = [...el.querySelectorAll('[data-anchor]')];
      for (const want of [a, a.toLowerCase(), slugify(a)]) {
        const hit = headings.find((x) => x.getAttribute('data-anchor') === want);
        if (hit) {
          hit.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
          return true;
        }
      }
      return false;
    }

    expose({ scrollToAnchor });

    return () => h('div', { ref: root, 'data-md': 'document', class: 'om-md' }, renderBlocks(doc.value));
  },
};
</script>

<style>
/* MarkdownDocument (MDPRV-003, epic 28 §6). Prefixed .om-md; unscoped so the
   render function's elements need no per-element attributes. */
.om-md {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: var(--font-sans);
  font-size: .82rem;
  line-height: 1.6;
  color: var(--om-text);
  text-wrap: pretty;
  overflow-wrap: anywhere;
}
.om-md-blocks { display: flex; flex-direction: column; gap: 6px; }
.om-md-item-blocks { flex-basis: 100%; margin-top: 2px; }
.om-md p { margin: 0; white-space: pre-wrap; }

/* Headings: h1-h3 on the screen title scale (screen titles are 1.05rem / 600). */
.om-md h1, .om-md h2, .om-md h3, .om-md h4, .om-md h5, .om-md h6 {
  margin: 4px 0 0;
  font-weight: 600;
  line-height: 1.35;
  color: var(--om-text-strong);
}
.om-md h1 { font-size: 1.1rem; margin-top: 6px; padding-bottom: 4px; border-bottom: 1px solid var(--om-border); }
.om-md h2 { font-size: 1.05rem; margin-top: 6px; padding-bottom: 4px; border-bottom: 1px solid var(--om-border); }
.om-md h3 { font-size: .92rem; }
.om-md h4, .om-md h5, .om-md h6 { font-size: .84rem; }

/* Code: the existing inline-code and code-block styles, mono. */
.om-md-code { font-family: var(--font-mono); font-size: .76rem; padding: 0 4px; border-radius: 3px; background: var(--om-inset); }
.om-md-code-wrap { display: flex; flex-direction: column; gap: 2px; }
.om-md-code-lang { align-self: flex-start; font-family: var(--font-mono); font-size: .62rem; text-transform: lowercase; color: var(--om-text-muted); }
.om-md-pre {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--om-inset);
  border: 1px solid var(--om-border);
  font-family: var(--font-mono);
  font-size: .74rem;
  line-height: 1.55;
  overflow: auto;
  white-space: pre;
}

.om-md blockquote { margin: 0; padding: 2px 0 2px 12px; border-left: 3px solid var(--om-border); color: var(--om-text-value); }
.om-md hr { margin: 4px 0; border: 0; border-top: 1px solid var(--om-border); height: 0; }

/* Lists; task items show a read-only checkbox instead of a bullet. */
.om-md-list { margin: 0; padding-left: 22px; display: flex; flex-direction: column; gap: 2px; }
.om-md-list--task { padding-left: 4px; }
.om-md-task { list-style: none; display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
.om-md-task > input { margin: 0; accent-color: var(--om-mint); }

/* Tables: the app table style, header row on the card colour. */
.om-md-table-wrap { overflow-x: auto; max-width: 100%; }
.om-md-table { border-collapse: collapse; font-size: .76rem; }
.om-md-table th, .om-md-table td { text-align: left; padding: 6px 10px; border: 1px solid var(--om-border); }
.om-md-table th { font-weight: 600; color: var(--om-text-strong); background: var(--om-card); }
.om-md-table td { vertical-align: top; }
.om-md-table [data-align='center'] { text-align: center; }
.om-md-table [data-align='right'] { text-align: right; }

/* Links: in-repo in mint, external dotted with an open-in-new glyph, missing muted. */
.om-md-link { cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.om-md-link--repo { color: var(--om-mint); }
.om-md-link--external { color: var(--om-text-value); text-decoration-style: dotted; }
.om-md-link--missing { color: var(--om-text-muted); text-decoration-style: dotted; cursor: default; }
.om-md-link .mdi-open-in-new { margin-left: 2px; font-size: .72rem; }
.om-md-link-target { margin-left: 3px; font-family: var(--font-mono); font-size: .7rem; color: var(--om-text-muted); }

/* Image placeholder: nothing is loaded. */
.om-md-image {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 4px 8px;
  margin: 2px 0;
  border: 1px dashed var(--om-border);
  border-radius: 6px;
  color: var(--om-text-value);
  vertical-align: middle;
}
.om-md-image .mdi-image-outline { color: var(--om-text-muted); }
.om-md-image-src { font-family: var(--font-mono); font-size: .7rem; color: var(--om-text-muted); overflow-wrap: anywhere; }
</style>
