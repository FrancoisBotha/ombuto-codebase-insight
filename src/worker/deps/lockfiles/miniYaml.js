// A small YAML reader for machine-written lockfiles (pnpm-lock.yaml and Yarn
// Berry's yarn.lock). No dependency. It covers block mappings and sequences,
// plain / single-quoted / double-quoted scalars, flow mappings and sequences
// (`{integrity: sha512-…}`, `[x64]`), comments and `|` / `>` block scalars.
// Plain scalars stay strings (`version: 1.0` is "1.0", which is what a
// lockfile means) except true / false / null. Anchors, tags and multi-line
// flow collections are not supported. Throws an Error with a line number on
// input it cannot read.

function fail(lineNo, message) {
  throw new Error(`YAML line ${lineNo}: ${message}`);
}

/** Removes a trailing comment: `#` at the start or after whitespace, outside quotes. */
function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) {
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = null;
      } else if (c === '\\' && quote === '"') i++;
      continue;
    }
    if ((c === '"' || c === "'") && (i === 0 || /[\s:,[{-]/.test(text[i - 1]))) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

function prepareLines(text) {
  const out = [];
  const raw = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  raw.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') return;
    const indentMatch = /^[ \t]*/.exec(line)[0];
    if (indentMatch.includes('\t')) fail(lineNo, 'tabs are not allowed in indentation');
    out.push({ indent: indentMatch.length, text: line.slice(indentMatch.length), lineNo, raw: line });
  });
  return out;
}

const isSeqItem = (text) => text === '-' || text.startsWith('- ');

/** Reads a quoted scalar starting at s[pos]; returns { value, end } (end is past the closing quote). */
function readQuoted(s, pos, lineNo) {
  const q = s[pos];
  let out = '';
  let i = pos + 1;
  for (;;) {
    if (i >= s.length) fail(lineNo, 'unterminated quoted string');
    const c = s[i];
    if (q === "'") {
      if (c === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        return { value: out, end: i + 1 };
      }
      out += c;
      i++;
      continue;
    }
    if (c === '"') return { value: out, end: i + 1 };
    if (c === '\\') {
      const e = s[i + 1];
      const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', '0': '\0', ' ': ' ' };
      if (e in map) {
        out += map[e];
        i += 2;
      } else if (e === 'u' || e === 'x' || e === 'U') {
        const len = e === 'x' ? 2 : e === 'u' ? 4 : 8;
        const hex = s.slice(i + 2, i + 2 + len);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) fail(lineNo, 'bad escape');
        out += String.fromCodePoint(Number.parseInt(hex, 16));
        i += 2 + len;
      } else fail(lineNo, `bad escape \\${e}`);
      continue;
    }
    out += c;
    i++;
  }
}

function plainValue(text) {
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  return text;
}

/** Parses a flow collection or scalar starting at s[pos]; returns { value, end }. */
function readFlow(s, pos, lineNo) {
  const skip = (i) => {
    while (i < s.length && /\s/.test(s[i])) i++;
    return i;
  };
  let i = skip(pos);
  const c = s[i];
  if (c === '{') {
    const obj = {};
    i = skip(i + 1);
    if (s[i] === '}') return { value: obj, end: i + 1 };
    for (;;) {
      i = skip(i);
      let key;
      if (s[i] === '"' || s[i] === "'") {
        const r = readQuoted(s, i, lineNo);
        key = r.value;
        i = skip(r.end);
        if (s[i] !== ':') fail(lineNo, 'expected : in flow mapping');
        i++;
      } else {
        const start = i;
        while (i < s.length && !(s[i] === ':' && /[\s,}]/.test(s[i + 1] ?? ' ')) && s[i] !== ',' && s[i] !== '}') i++;
        key = s.slice(start, i).trim();
        if (s[i] !== ':') fail(lineNo, 'expected : in flow mapping');
        i++;
      }
      i = skip(i);
      let value = null;
      if (s[i] !== ',' && s[i] !== '}') {
        const r = readFlow(s, i, lineNo);
        value = r.value;
        i = r.end;
      }
      obj[key] = value;
      i = skip(i);
      if (s[i] === ',') i++;
      else if (s[i] === '}') return { value: obj, end: i + 1 };
      else fail(lineNo, 'expected , or } in flow mapping');
    }
  }
  if (c === '[') {
    const arr = [];
    i = skip(i + 1);
    if (s[i] === ']') return { value: arr, end: i + 1 };
    for (;;) {
      const r = readFlow(s, i, lineNo);
      arr.push(r.value);
      i = skip(r.end);
      if (s[i] === ',') i++;
      else if (s[i] === ']') return { value: arr, end: i + 1 };
      else fail(lineNo, 'expected , or ] in flow sequence');
    }
  }
  if (c === '"' || c === "'") return readQuoted(s, i, lineNo);
  const start = i;
  while (i < s.length && s[i] !== ',' && s[i] !== ']' && s[i] !== '}') i++;
  return { value: plainValue(s.slice(start, i).trim()), end: i };
}

/** A complete inline value: a flow collection, a quoted or a plain scalar. */
function readInline(text, lineNo) {
  const first = text[0];
  if (first === '{' || first === '[' || first === '"' || first === "'") {
    const r = readFlow(text, 0, lineNo);
    if (text.slice(r.end).trim() !== '') fail(lineNo, `unexpected text after value: ${JSON.stringify(text.slice(r.end))}`);
    return r.value;
  }
  return plainValue(text);
}

/** Splits `key: rest` (key plain or quoted); returns null when the text is not a mapping entry. */
function splitKey(text, lineNo) {
  if (text[0] === '"' || text[0] === "'") {
    let r;
    try {
      r = readQuoted(text, 0, lineNo);
    } catch {
      return null;
    }
    const after = text.slice(r.end);
    const m = /^\s*:(?:\s+|$)/.exec(after);
    if (!m) return null;
    return { key: r.value, rest: after.slice(m[0].length).trim() };
  }
  if (text[0] === '{' || text[0] === '[') return null;
  const m = /^(.*?):(?:\s+|$)/.exec(text);
  if (!m || m[1].trim() === '') return null;
  return { key: m[1].trim(), rest: text.slice(m[0].length).trim() };
}

class YamlParser {
  constructor(text) {
    this.lines = prepareLines(text);
    this.i = 0;
  }

  parse() {
    if (this.lines.length === 0) return null;
    const first = this.lines[0];
    if (first.indent !== 0) fail(first.lineNo, 'document must start at column 0');
    const value = this.node(0);
    if (this.i < this.lines.length) fail(this.lines[this.i].lineNo, 'unexpected indentation');
    return value;
  }

  node(indent) {
    const line = this.lines[this.i];
    if (isSeqItem(line.text)) return this.sequence(indent);
    if (!splitKey(line.text, line.lineNo)) {
      // A lone scalar (or flow collection) as the whole node.
      this.i++;
      return readInline(line.text, line.lineNo);
    }
    return this.mapping(indent);
  }

  mapping(indent) {
    const obj = {};
    while (this.i < this.lines.length && this.lines[this.i].indent === indent) {
      const line = this.lines[this.i];
      if (isSeqItem(line.text)) fail(line.lineNo, 'sequence item where a mapping key was expected');
      const kv = splitKey(line.text, line.lineNo);
      if (!kv) fail(line.lineNo, `expected "key: value", got ${JSON.stringify(line.text)}`);
      this.i++;
      obj[kv.key] = this.valueAfterKey(indent, kv.rest, line.lineNo);
    }
    if (this.i < this.lines.length && this.lines[this.i].indent > indent) {
      fail(this.lines[this.i].lineNo, 'unexpected indentation');
    }
    return obj;
  }

  valueAfterKey(indent, rest, lineNo) {
    if (rest === '') {
      const next = this.lines[this.i];
      if (next && next.indent > indent) return this.node(next.indent);
      if (next && next.indent === indent && isSeqItem(next.text)) return this.sequence(indent);
      return null;
    }
    if (/^[|>][+-]?\d*$/.test(rest)) return this.blockScalar(indent, rest[0] === '>');
    return readInline(rest, lineNo);
  }

  blockScalar(indent, folded) {
    const parts = [];
    let base = null;
    while (this.i < this.lines.length && this.lines[this.i].indent > indent) {
      const line = this.lines[this.i++];
      if (base === null) base = line.indent;
      parts.push(line.raw.slice(Math.min(base, line.indent)));
    }
    return `${parts.join(folded ? ' ' : '\n')}\n`;
  }

  sequence(indent) {
    const arr = [];
    while (this.i < this.lines.length && this.lines[this.i].indent === indent && isSeqItem(this.lines[this.i].text)) {
      const line = this.lines[this.i];
      const rest = line.text.slice(1).trimStart();
      if (rest === '') {
        this.i++;
        const next = this.lines[this.i];
        arr.push(next && next.indent > indent ? this.node(next.indent) : null);
      } else if (splitKey(rest, line.lineNo)) {
        // "- key: value" opens a mapping indented to where the key starts.
        const childIndent = indent + (line.text.length - rest.length);
        this.lines[this.i] = { ...line, indent: childIndent, text: rest };
        arr.push(this.mapping(childIndent));
      } else {
        this.i++;
        arr.push(readInline(rest, line.lineNo));
      }
    }
    return arr;
  }
}

/**
 * Parses YAML text into plain objects.
 *
 * @param {string} text
 * @returns {unknown}
 */
export function parseYaml(text) {
  return new YamlParser(text).parse();
}
