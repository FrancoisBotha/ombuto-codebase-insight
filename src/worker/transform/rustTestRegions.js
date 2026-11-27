// Rust inline-test regions (TSAFE-002, epic 40): the line ranges of inline
// modules compiled only for tests, from a file's text.
//
// A region is a `mod name { … }` item carrying a `#[cfg(test)]` or
// `#[cfg(all(…, test, …))]` attribute; `#[cfg(not(test))]` is production
// code. The attribute may sit on the same line as `mod` or on the lines above,
// with other attributes, blank lines, comments and a visibility (`pub`,
// `pub(crate)`) between them. Everything runs on maskSource's code view, so a
// brace (or an attribute) inside a string, char literal or comment is ignored.
//
// A region runs from the module's first attribute to its closing brace (or
// the last line, when the brace is missing). A test module nested inside
// another test module is covered by the outer region and not listed again.
// Out-of-line modules (`#[cfg(test)] mod tests;`) live in another file and
// are not regions of this one.
//
// Used by deadCode.js (DEADC-002); shared with the smell and test-mapping
// passes of epic 40.
import { lineLocator, maskSource } from './smellLexer.js';

/** `mod name {`, optionally preceded by a visibility. */
const MOD_ITEM = /(?:\bpub\s*(?:\(\s*[^)]*\))?\s*)?\bmod\s+(?:r#)?[A-Za-z_]\w*\s*\{/g;
/** `#[cfg(test)]` or `#[cfg(all(…, test, …))]` (the whole attribute text). */
const CFG_TEST = /^#\[\s*cfg\s*\(\s*(?:test\s*\)|all\s*\([\s\S]*\btest\b)/;
const NOT_TEST = /\bnot\s*\(\s*test\b/;

/** True for an attribute's text (`#[…]`) that compiles its item only for tests. */
export function isCfgTestAttribute(attr) {
  return CFG_TEST.test(attr) && !NOT_TEST.test(attr);
}

/**
 * @param {string} content  a Rust file's text
 * @returns {Array<{startLine: number, endLine: number}>}  1-based, inclusive, in file order
 */
export function rustTestRegions(content) {
  if (typeof content !== 'string' || !content.includes('test')) return [];
  const code = maskSource(content, 'rust')?.code ?? content;
  const lineOf = lineLocator(code);
  const regions = [];
  let coveredTo = -1; // offset of the closing brace of the last region found
  for (const m of code.matchAll(MOD_ITEM)) {
    if (m.index <= coveredTo) continue; // inside a test region already found
    const attrs = attributesBefore(code, m.index);
    if (!attrs.some((a) => isCfgTestAttribute(a.text))) continue;
    const open = m.index + m[0].length - 1;
    const close = matchingBrace(code, open);
    const first = attrs[attrs.length - 1].start;
    regions.push({ startLine: lineOf(first), endLine: lineOf(close < 0 ? code.length : close) });
    coveredTo = close < 0 ? code.length : close;
  }
  return regions;
}

/**
 * The outer attributes (`#[…]`) directly before offset `pos`, nearest first,
 * separated from it and each other only by whitespace.
 *
 * @returns {Array<{start: number, text: string}>}
 */
function attributesBefore(code, pos) {
  const out = [];
  let i = pos - 1;
  for (;;) {
    while (i >= 0 && /\s/.test(code[i])) i--;
    if (i < 0 || code[i] !== ']') return out;
    let depth = 0;
    let j = i;
    for (; j >= 0; j--) {
      if (code[j] === ']') depth++;
      else if (code[j] === '[' && --depth === 0) break;
    }
    if (j < 1 || code[j - 1] !== '#') return out;
    out.push({ start: j - 1, text: code.slice(j - 1, i + 1) });
    i = j - 2;
  }
}

/** Offset of the `}` closing the `{` at `open`, or -1 when the file ends first. */
function matchingBrace(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return i;
  }
  return -1;
}
