// Vue and Svelte single-file components (DEADC-008, epic 39 §3.8).
//
// raw_blob.language stays `vue` / `svelte`; what is parsed is the component's
// <script> blocks (Vue `<script>` and `<script setup>`, Svelte instance and
// `context="module"` scripts). Everything outside the blocks (template, style,
// the tags themselves) is replaced by spaces, newlines kept, so the blocks
// parse as one program at their original lines and columns. That text is
// parsed with the TypeScript grammar when any block says `lang="ts"` (Vue
// requires both blocks of a file to share one lang), TSX for `lang="tsx"`,
// otherwise JavaScript, and every rows-producing step (symbols, functions,
// imports, calls, fingerprints, TODOs) runs on it unchanged.
//
// Two adjustments follow the parse (applySfcSymbols):
//   - symbols declared inside a `<script setup>` block are not exports
//     (is_exported 0): its top-level bindings are the template's, not the
//     module's;
//   - the component itself is the module's default export: one synthetic
//     `variable` symbol named after the file (`UserCard.vue` → UserCard),
//     exported, spanning the whole file, appended after the parsed symbols.
// A file with no script block is parsed with no rows at all.

/** raw_blob.language values parsed as single-file components. */
export const SFC_LANGUAGES = new Set(['vue', 'svelte']);

const SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const LANG_RE = /\blang\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const SETUP_RE = /(?:^|\s)setup(?=\s|=|$)/i;

/** Same length as `s`, every character but a line break replaced by a space. */
function blank(s) {
  return s.replace(/[^\r\n]/g, ' ');
}

/** The grammar a block's lang attribute asks for. */
function grammarFor(lang) {
  const l = (lang ?? '').trim().toLowerCase();
  if (l === 'ts' || l === 'typescript') return 'typescript';
  if (l === 'tsx') return 'tsx';
  return 'javascript';
}

/**
 * The <script> blocks of a component, in document order. Lines are 1-based
 * lines of the component file; `startLine` / `endLine` cover the block's
 * content (between the opening and closing tags). Script tags inside HTML
 * comments are ignored.
 *
 * @param {string} text
 * @returns {Array<{language: 'javascript'|'typescript'|'tsx', setup: boolean, start: number, end: number,
 *                  startLine: number, endLine: number}>}
 *   `start` / `end`: character offsets of the content in `text`.
 */
export function extractScriptBlocks(text) {
  const masked = text.replace(HTML_COMMENT_RE, blank);
  const blocks = [];
  const lineAt = (offset) => {
    let n = 1;
    for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
  };
  for (const m of masked.matchAll(SCRIPT_RE)) {
    const attrs = m[1];
    if (attrs.endsWith('/')) continue; // <script src="..." /> has no content
    const lang = LANG_RE.exec(attrs);
    const start = m.index + m[0].indexOf('>') + 1;
    const end = start + m[2].length;
    blocks.push({
      language: grammarFor(lang ? lang[1] ?? lang[2] ?? lang[3] : null),
      setup: SETUP_RE.test(attrs),
      start,
      end,
      startLine: lineAt(start),
      endLine: lineAt(end),
    });
  }
  return blocks;
}

/**
 * The text to parse for a component: its script blocks at their original
 * positions, everything else blanked, and the grammar to parse it with.
 * Null when the component has no script block.
 *
 * @param {string} text
 * @returns {{language: string, text: string, blocks: ReturnType<typeof extractScriptBlocks>}|null}
 */
export function sfcScriptSource(text) {
  const blocks = extractScriptBlocks(text);
  if (blocks.length === 0) return null;
  let out = '';
  let pos = 0;
  for (const b of blocks) {
    out += blank(text.slice(pos, b.start)) + text.slice(b.start, b.end);
    pos = b.end;
  }
  out += blank(text.slice(pos));
  const languages = new Set(blocks.map((b) => b.language));
  const language = languages.has('tsx') ? 'tsx' : languages.has('typescript') ? 'typescript' : 'javascript';
  return { language, text: out, blocks };
}

/** Component name from the blob's first path: the file name without its extension. */
export function componentName(paths) {
  const p = paths?.[0] ?? '';
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base) || 'default';
}

/**
 * Applies the SFC rules to parsed symbols in place: `<script setup>` symbols
 * are not exported, and the synthetic default export symbol of the component
 * is appended (see the header).
 *
 * @param {Array<object>} symbols   parseSource symbols of the script source
 * @param {{blocks: ReturnType<typeof extractScriptBlocks>, paths: string[], lineCount: number}} args
 */
export function applySfcSymbols(symbols, { blocks, paths, lineCount }) {
  const setupBlocks = blocks.filter((b) => b.setup);
  for (const s of symbols) {
    if (setupBlocks.some((b) => s.startLine >= b.startLine && s.endLine <= b.endLine)) s.isExported = false;
  }
  const name = componentName(paths);
  symbols.push({
    kind: 'variable',
    name,
    qualifiedName: name,
    parentIndex: null,
    isExported: true,
    hasDoc: false,
    startLine: 1,
    endLine: Math.max(1, lineCount),
    visibility: null,
    typeText: null,
    typeRefs: [],
    calls: [],
    metrics: null,
  });
  return symbols;
}

/** Line count of a text as countLines would give it (a trailing newline ends the last line). */
export function textLineCount(text) {
  if (text.length === 0) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return text.endsWith('\n') ? n - 1 : n;
}
