// A small TOML reader for lockfiles and manifests (poetry.lock, pyproject.toml,
// Cargo.lock, Cargo.toml). No dependency. It covers the TOML these files use:
// tables, arrays of tables, dotted and quoted keys, basic / literal /
// multi-line strings, numbers, booleans, arrays and inline tables. Dates and
// other bare values come back as strings. Throws an Error with a line number
// on input it cannot read.

const BARE_KEY = /[A-Za-z0-9_-]/;

class TomlParser {
  constructor(text) {
    this.s = String(text ?? '').replace(/^﻿/, '');
    this.i = 0;
    this.root = {};
    this.current = this.root;
  }

  fail(message) {
    const line = this.s.slice(0, this.i).split('\n').length;
    throw new Error(`TOML line ${line}: ${message}`);
  }

  peek(offset = 0) {
    return this.s[this.i + offset];
  }

  startsWith(token) {
    return this.s.startsWith(token, this.i);
  }

  skipSpaces() {
    while (this.peek() === ' ' || this.peek() === '\t') this.i++;
  }

  skipComment() {
    if (this.peek() === '#') {
      while (this.i < this.s.length && this.peek() !== '\n') this.i++;
    }
  }

  /** Spaces, comments and newlines (inside arrays, between statements). */
  skipBlank() {
    for (;;) {
      this.skipSpaces();
      this.skipComment();
      if (this.peek() === '\n' || this.peek() === '\r') this.i++;
      else return;
    }
  }

  endOfLine() {
    this.skipSpaces();
    this.skipComment();
    if (this.i >= this.s.length) return;
    if (this.peek() === '\r') this.i++;
    if (this.peek() !== '\n') this.fail(`unexpected ${JSON.stringify(this.peek())} after value`);
    this.i++;
  }

  parse() {
    for (;;) {
      this.skipBlank();
      if (this.i >= this.s.length) return this.root;
      if (this.startsWith('[[')) this.arrayTableHeader();
      else if (this.peek() === '[') this.tableHeader();
      else this.keyValue(this.current);
    }
  }

  keyPath() {
    const parts = [];
    for (;;) {
      this.skipSpaces();
      const c = this.peek();
      if (c === '"') parts.push(this.basicString());
      else if (c === "'") parts.push(this.literalString());
      else {
        const start = this.i;
        while (this.i < this.s.length && BARE_KEY.test(this.peek())) this.i++;
        if (start === this.i) this.fail('expected a key');
        parts.push(this.s.slice(start, this.i));
      }
      this.skipSpaces();
      if (this.peek() !== '.') return parts;
      this.i++;
    }
  }

  /** Walks/creates tables for a header; arrays of tables resolve to their last element. */
  descend(parts) {
    let node = this.root;
    for (const part of parts) {
      let next = node[part];
      if (next === undefined) {
        next = {};
        node[part] = next;
      }
      if (Array.isArray(next)) next = next[next.length - 1];
      if (!next || typeof next !== 'object') this.fail(`key ${part} is not a table`);
      node = next;
    }
    return node;
  }

  tableHeader() {
    this.i++;
    const parts = this.keyPath();
    if (this.peek() !== ']') this.fail('expected ] to close the table header');
    this.i++;
    this.current = this.descend(parts);
    this.endOfLine();
  }

  arrayTableHeader() {
    this.i += 2;
    const parts = this.keyPath();
    if (!this.startsWith(']]')) this.fail('expected ]] to close the array-of-tables header');
    this.i += 2;
    const parent = this.descend(parts.slice(0, -1));
    const last = parts[parts.length - 1];
    if (parent[last] === undefined) parent[last] = [];
    if (!Array.isArray(parent[last])) this.fail(`key ${last} is not an array of tables`);
    const table = {};
    parent[last].push(table);
    this.current = table;
    this.endOfLine();
  }

  assign(target, parts, value) {
    let node = target;
    for (const part of parts.slice(0, -1)) {
      if (node[part] === undefined) node[part] = {};
      node = node[part];
      if (!node || typeof node !== 'object' || Array.isArray(node)) this.fail(`key ${part} is not a table`);
    }
    node[parts[parts.length - 1]] = value;
  }

  keyValue(target, { inline = false } = {}) {
    const parts = this.keyPath();
    if (this.peek() !== '=') this.fail('expected = after key');
    this.i++;
    this.skipSpaces();
    this.assign(target, parts, this.value());
    if (!inline) this.endOfLine();
  }

  value() {
    const c = this.peek();
    if (this.startsWith('"""')) return this.multiLineBasic();
    if (this.startsWith("'''")) return this.multiLineLiteral();
    if (c === '"') return this.basicString();
    if (c === "'") return this.literalString();
    if (c === '[') return this.array();
    if (c === '{') return this.inlineTable();
    const start = this.i;
    while (this.i < this.s.length && !/[,\]}\s#]/.test(this.peek())) this.i++;
    // Dates with a space between date and time ("1979-05-27 07:32:00").
    if (/^\d{4}-\d{2}-\d{2}$/.test(this.s.slice(start, this.i)) && /^ \d{2}:/.test(this.s.slice(this.i, this.i + 4))) {
      this.i++;
      while (this.i < this.s.length && !/[,\]}\s#]/.test(this.peek())) this.i++;
    }
    const raw = this.s.slice(start, this.i);
    if (raw === '') this.fail('expected a value');
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const num = raw.replace(/_/g, '');
    if (/^[+-]?(\d+(\.\d+)?([eE][+-]?\d+)?|inf|nan)$/.test(num)) return Number(num);
    if (/^0[xob]/.test(num)) return Number(num);
    if (/^[0-9][0-9:.TZ+\- ]*$/i.test(raw)) return raw; // dates and times
    return this.fail(`unexpected value ${JSON.stringify(raw)}`);
  }

  escape() {
    const c = this.s[this.i++];
    const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\x1b' };
    if (c in simple) return simple[c];
    if (c === 'u' || c === 'U') {
      const len = c === 'u' ? 4 : 8;
      const hex = this.s.slice(this.i, this.i + len);
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) this.fail('bad unicode escape');
      this.i += len;
      return String.fromCodePoint(Number.parseInt(hex, 16));
    }
    return this.fail(`bad escape \\${c}`);
  }

  basicString() {
    this.i++;
    let out = '';
    for (;;) {
      if (this.i >= this.s.length) this.fail('unterminated string');
      const c = this.s[this.i++];
      if (c === '"') return out;
      if (c === '\n') this.fail('unterminated string');
      out += c === '\\' ? this.escape() : c;
    }
  }

  literalString() {
    this.i++;
    const end = this.s.indexOf("'", this.i);
    const nl = this.s.indexOf('\n', this.i);
    if (end === -1 || (nl !== -1 && nl < end)) this.fail('unterminated string');
    const out = this.s.slice(this.i, end);
    this.i = end + 1;
    return out;
  }

  multiLineBasic() {
    this.i += 3;
    if (this.startsWith('\r\n')) this.i += 2;
    else if (this.peek() === '\n') this.i++;
    let out = '';
    for (;;) {
      if (this.i >= this.s.length) this.fail('unterminated multi-line string');
      if (this.startsWith('"""')) {
        this.i += 3;
        // Up to two quotes may sit right before the closing delimiter.
        for (let n = 0; n < 2 && this.peek() === '"'; n++) {
          out += '"';
          this.i++;
        }
        return out;
      }
      const c = this.s[this.i++];
      if (c === '\\') {
        if (/^[ \t]*\r?\n/.test(this.s.slice(this.i, this.i + 64))) {
          while (/[\s]/.test(this.peek() ?? '')) this.i++;
        } else out += this.escape();
      } else out += c;
    }
  }

  multiLineLiteral() {
    this.i += 3;
    if (this.startsWith('\r\n')) this.i += 2;
    else if (this.peek() === '\n') this.i++;
    const end = this.s.indexOf("'''", this.i);
    if (end === -1) this.fail('unterminated multi-line string');
    const out = this.s.slice(this.i, end);
    this.i = end + 3;
    return out;
  }

  array() {
    this.i++;
    const out = [];
    for (;;) {
      this.skipBlank();
      if (this.peek() === ']') {
        this.i++;
        return out;
      }
      if (this.i >= this.s.length) this.fail('unterminated array');
      out.push(this.value());
      this.skipBlank();
      if (this.peek() === ',') this.i++;
      else if (this.peek() !== ']') this.fail('expected , or ] in array');
    }
  }

  inlineTable() {
    this.i++;
    const out = {};
    for (;;) {
      this.skipBlank();
      if (this.peek() === '}') {
        this.i++;
        return out;
      }
      if (this.i >= this.s.length) this.fail('unterminated inline table');
      this.keyValue(out, { inline: true });
      this.skipBlank();
      if (this.peek() === ',') this.i++;
      else if (this.peek() !== '}') this.fail('expected , or } in inline table');
    }
  }
}

/**
 * Parses TOML text into plain objects.
 *
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function parseToml(text) {
  return new TomlParser(text).parse();
}
