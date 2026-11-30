// A small lexer for the smell rules (CQUAL-004). Transform reads raw_* only
// and never re-parses, so the rules work on source text. To keep them from
// firing on comments and string literals, `maskSource` returns a "code view"
// of the text in which the inside of every comment and string literal is
// replaced by spaces (newlines are kept, so offsets and line numbers match the
// original), plus the list of comments with their text and start offset.
//
// It is deliberately approximate, and a single-line string that is not closed
// ends at the newline so one odd token cannot mask the rest of the file.
//
// Code inside strings stays code (DEADC-005): in JavaScript/TypeScript
// template literals only the literal parts are blanked, and `${…}` bodies are
// scanned as code (nested braces, strings, comments and templates included).
// Python f-strings (f, rf, fr in any case; single or triple quoted) keep each
// `{…}` expression and `!r` conversion as code and blank the `:spec` (except
// nested `{…}` fields); `{{` and `}}` are literal. JS regex literals are
// blanked when `/` stands where an expression can start (not after a value:
// an identifier, number, `)`, `]`, `}`, a string, `a++`, or JSX `<`/`>`) and
// the literal closes on its line; otherwise `/` is division.
//
// Ruby (RUBY-006) has its own scanner, maskRuby below: `#` line comments and
// `=begin … =end` blocks are comments; quoted strings ('…', "…" and `…`,
// which may span lines, with `#{}` interpolation skipped as part of the
// string), %q %Q %w %W %i %I %r %s %x %() literals (bracket delimiters
// nest), heredoc bodies (<<~ID, <<-ID, <<ID and quoted ids; several on one
// line are read in order), regex literals and `?x` character literals are
// blanked, and everything after an `__END__` line (the DATA section) is
// blanked. `%`, `/` and bare `<<` only open a literal where an expression can
// start (after an operator, a keyword or at the start of a line, or as the
// first argument of a paren-less call: `puts %w[a]`), so `a % b`, `a / b`
// and `x << y` stay code. A regex literal must close on its line.
//
// C and C++ (CCPP-007) have their own scanner, maskCFamily below: `//` line
// comments (a backslash at the end of the line continues the comment onto
// the next one, as the preprocessor splices lines) and `/* … */` blocks are
// comments; "…" strings and '…' character literals are blanked whatever
// their encoding prefix (L, u8, u, U: the prefix stays code), and a
// backslash-newline inside one continues it; C++ raw strings R"d(…)d" (also
// LR, u8R, uR, UR; they may span lines and hold quotes) are blanked up to
// their `)d"`. An apostrophe inside a number (C++14 digit separators,
// 1'000'000, 0xFF'FF) is part of the number, not a character literal.

/** Comment and string syntax per language family. */
const SYNTAX = Object.freeze({
  javascript: { line: '//', block: true, strings: ['"', "'"], templates: true, regex: true },
  typescript: { line: '//', block: true, strings: ['"', "'"], templates: true, regex: true },
  tsx: { line: '//', block: true, strings: ['"', "'"], templates: true, regex: true },
  java: { line: '//', block: true, strings: ['"'], chars: true, textBlocks: true },
  c_sharp: { line: '//', block: true, strings: ['"'], chars: true, textBlocks: true, verbatim: true },
  go: { line: '//', block: true, strings: ['"'], chars: true, raw: ['`'] },
  rust: { line: '//', block: true, strings: ['"'], rustChars: true, rustRaw: true },
  python: { line: '#', block: false, strings: ['"', "'"], triple: true, fstrings: true },
  ruby: { scanner: 'ruby' },
  c: { scanner: 'cfamily', rawStrings: false },
  cpp: { scanner: 'cfamily', rawStrings: true },
});

const CHAR_LITERAL = /'(?:\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[^\n])|[^\\'\n])'/y;
/** Python f-string prefixes (f, rf, fr in any case) and the opening quote. */
const F_STRING = /(?:[fF][rR]?|[rR][fF])("""|'''|"|')/y;
/** Keywords after which a JS `/` starts a regex literal rather than dividing. */
const JS_REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
]);

/**
 * @param {string} text
 * @param {string} language  raw_blob.language id
 * @returns {{code: string, comments: Array<{text: string, start: number}>}|null}  null for languages without syntax
 */
export function maskSource(text, language) {
  const syn = SYNTAX[language];
  if (!syn) return null;
  if (syn.scanner === 'ruby') return maskRuby(text);
  if (syn.scanner === 'cfamily') return maskCFamily(text, syn);
  return maskCStyle(text, syn);
}

// --- C and C++ ---------------------------------------------------------------------

/** A C++ raw string opener: optional encoding prefix, R, the quote, a delimiter (at most 16 chars) and `(`. */
const C_RAW_STRING = /(?:u8|[uUL])?R"([^()\\\s"]{0,16})\(/y;

/**
 * Masks C / C++ comments and literals; see the header comment.
 *
 * @param {string} text
 * @param {{rawStrings: boolean}} syn
 * @returns {{code: string, comments: Array<{text: string, start: number}>}}
 */
function maskCFamily(text, syn) {
  const n = text.length;
  const out = text.split('');
  const comments = [];
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  /** Length of a backslash-newline splice at `j` (`\` then LF or CRLF), or 0. */
  const splice = (j) => (text[j] !== '\\' ? 0 : text[j + 1] === '\n' ? 2 : text[j + 1] === '\r' && text[j + 2] === '\n' ? 3 : 0);
  /** True when the apostrophe at `i` sits inside a number (a digit separator). */
  const inNumber = (i) => {
    let k = i - 1;
    while (k >= 0 && /[\w'.]/.test(text[k])) k--;
    return /[0-9]/.test(text[k + 1] ?? '') && k + 1 < i;
  };

  let i = 0;
  while (i < n) {
    const ch = text[i];

    // `//` comments, continued by a trailing backslash.
    if (ch === '/' && text[i + 1] === '/') {
      let j = i + 2;
      while (j < n && text[j] !== '\n') {
        const s = splice(j);
        if (s) j += s;
        else j++;
      }
      let end = j;
      if (text[end - 1] === '\r') end--;
      comments.push({ text: text.slice(i, end), start: i });
      blank(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      let end = text.indexOf('*/', i + 2);
      end = end === -1 ? n : end + 2;
      comments.push({ text: text.slice(i, end), start: i });
      blank(i, end);
      i = end;
      continue;
    }

    // C++ raw strings (not after an identifier character: `FOOR"x"` is a macro and a string).
    if (syn.rawStrings && /[uULR]/.test(ch) && !/[\w$]/.test(text[i - 1] ?? '')) {
      C_RAW_STRING.lastIndex = i;
      const m = C_RAW_STRING.exec(text);
      if (m) {
        const bodyStart = i + m[0].length;
        const quote = bodyStart - m[1].length - 2; // the opening `"`
        const close = `)${m[1]}"`;
        let end = text.indexOf(close, bodyStart);
        end = end === -1 ? n : end + close.length;
        blank(quote + 1, end === n ? n : end - 1);
        i = end;
        continue;
      }
    }

    // Strings and character literals (an unclosed one ends at the newline).
    if (ch === '"' || (ch === "'" && !inNumber(i))) {
      let j = i + 1;
      while (j < n) {
        const c = text[j];
        if (c === '\\') {
          j += splice(j) || 2;
          continue;
        }
        if (c === ch || c === '\n') break;
        j++;
      }
      j = Math.min(j, n);
      blank(i + 1, j);
      i = text[j] === ch ? j + 1 : j;
      continue;
    }

    i++;
  }
  return { code: out.join(''), comments };
}

/**
 * Masks comments and strings for every language but Ruby; see the header comment.
 *
 * @param {string} text
 * @param {object} syn  a SYNTAX entry
 * @returns {{code: string, comments: Array<{text: string, start: number}>}}
 */
function maskCStyle(text, syn) {
  const out = text.split('');
  const comments = [];
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const n = text.length;

  /**
   * True when a JS `/` at `i` starts a regex literal: the previous significant
   * character (comments and strings already masked) does not end a value.
   */
  const regexMayStart = (i) => {
    let k = i - 1;
    while (k >= 0 && /\s/.test(out[k])) k--;
    if (k < 0) return true;
    const c = out[k];
    if (/[\w$]/.test(c)) {
      let s = k;
      while (s > 0 && /[\w$]/.test(out[s - 1])) s--;
      return out[s - 1] !== '.' && JS_REGEX_KEYWORDS.has(out.slice(s, k + 1).join(''));
    }
    // `)` `]` `}` and quotes end a value; `<` is a JSX closing tag (`</div>`).
    if (/[)\]}"'`<]/.test(c)) return false;
    if (c === '>') return out[k - 1] === '='; // `=>` yes, JSX `<b>/` no
    if ((c === '+' || c === '-') && out[k - 1] === c) return false; // `a++ / b`
    return true;
  };

  /** Index of the `/` closing a regex literal whose body starts at `j`, or -1 (none on the line). */
  const regexEnd = (j) => {
    let inClass = false;
    while (j < n) {
      const c = text[j];
      if (c === '\n' || c === '\r') return -1;
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) return j;
      j++;
    }
    return -1;
  };

  /** Blanks a JS template literal opening at `i`, keeping `${…}` as code; returns the index after it. */
  const template = (i) => {
    let j = i + 1;
    while (j < n) {
      const c = text[j];
      if (c === '`') return j + 1;
      if (c === '\\') {
        blank(j, j + 2);
        j += 2;
        continue;
      }
      if (c === '$' && text[j + 1] === '{') {
        j = scan(j + 2, { closeBrace: true });
        if (j < n) j++;
        continue;
      }
      blank(j, j + 1);
      j++;
    }
    return n;
  };

  /**
   * Scans one f-string replacement field whose expression starts at `i`
   * (just after `{`): the expression and a `!r` conversion stay code, a
   * `:spec` is blanked except for nested `{…}` fields. Returns the index of
   * the closing `}` (or where an unclosed single-line field stopped).
   */
  const fField = (i, singleLine) => {
    let j = scan(i, { closeBrace: true, fexpr: true, singleLine });
    if (text[j] === '!') j += 2;
    if (text[j] !== ':') return j;
    j++;
    while (j < n && text[j] !== '}') {
      if (singleLine && text[j] === '\n') return j;
      if (text[j] === '{') {
        j = fField(j + 1, singleLine);
        if (text[j] === '}') j++;
        continue;
      }
      blank(j, j + 1);
      j++;
    }
    return j;
  };

  /** Blanks a Python f-string at `i` whose prefix and quote are `head` long, keeping `{…}` as code. */
  const fString = (i, head, quote) => {
    const raw = /[rR]/.test(text.slice(i, i + head - quote.length));
    const triple = quote.length === 3;
    let j = i + head;
    while (j < n) {
      if (text.startsWith(quote, j)) return j + quote.length;
      const c = text[j];
      if (c === '\n' && !triple) return j;
      if (c === '\\') {
        // A backslash never hides a field brace; in raw strings it escapes only a quote or backslash.
        const next = text[j + 1];
        const len = next === '{' || (raw && next !== quote[0] && next !== '\\') ? 1 : 2;
        blank(j, j + len);
        j += len;
        continue;
      }
      if ((c === '{' && text[j + 1] === '{') || (c === '}' && text[j + 1] === '}')) {
        blank(j, j + 2);
        j += 2;
        continue;
      }
      if (c === '{') {
        j = fField(j + 1, !triple);
        if (text[j] === '}') j++;
        continue;
      }
      blank(j, j + 1);
      j++;
    }
    return n;
  };

  /**
   * Masks code from `i`. At the top level it runs to the end of the text.
   * With `closeBrace` it is inside `${…}` or an f-string field and stops at
   * the unmatched `}`, returning its index; `fexpr` also stops at a top-level
   * `:` (format spec) or `!` (conversion), and `singleLine` at a newline.
   */
  function scan(i, { closeBrace = false, fexpr = false, singleLine = false } = {}) {
    let depth = 0;
    while (i < n) {
      const ch = text[i];

      if (closeBrace) {
        if (singleLine && ch === '\n') return i;
        if (ch === '{' || (fexpr && (ch === '(' || ch === '['))) depth++;
        else if (ch === '}') {
          if (depth === 0) return i;
          depth--;
        } else if (fexpr && (ch === ')' || ch === ']')) depth = Math.max(0, depth - 1);
        else if (fexpr && depth === 0 && (ch === ':' || (ch === '!' && text[i + 1] !== '='))) return i;
      }

      // Comments.
      if (text.startsWith(syn.line, i)) {
        let end = text.indexOf('\n', i);
        if (end === -1) end = n;
        comments.push({ text: text.slice(i, end), start: i });
        blank(i, end);
        i = end;
        continue;
      }
      if (syn.block && text.startsWith('/*', i)) {
        let end = text.indexOf('*/', i + 2);
        end = end === -1 ? n : end + 2;
        comments.push({ text: text.slice(i, end), start: i });
        blank(i, end);
        i = end;
        continue;
      }

      // JS template literals (`${…}` stays code).
      if (syn.templates && ch === '`') {
        i = template(i);
        continue;
      }

      // JS regex literals, closed on the same line.
      if (syn.regex && ch === '/' && regexMayStart(i)) {
        const end = regexEnd(i + 1);
        if (end !== -1) {
          blank(i + 1, end);
          i = end + 1;
          continue;
        }
      }

      // Python f-strings (`{…}` stays code).
      if (syn.fstrings && /[fFrR]/.test(ch) && !/\w/.test(text[i - 1] ?? '')) {
        F_STRING.lastIndex = i;
        const m = F_STRING.exec(text);
        if (m) {
          i = fString(i, m[0].length, m[1]);
          continue;
        }
      }

      // Python triple-quoted strings.
      if (syn.triple && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
        const q = text.slice(i, i + 3);
        let end = text.indexOf(q, i + 3);
        end = end === -1 ? n : end + 3;
        blank(i + 3, end - 3);
        i = end;
        continue;
      }

      // Java / C# text blocks and C# raw strings ("""…""").
      if (syn.textBlocks && text.startsWith('"""', i)) {
        let end = text.indexOf('"""', i + 3);
        end = end === -1 ? n : end + 3;
        blank(i + 3, end - 3);
        i = end;
        continue;
      }

      // C# verbatim strings @"…" ("" escapes a quote), also $@"…" / @$"…".
      if (syn.verbatim && ch === '@' && text[i + 1] === '"') {
        let j = i + 2;
        while (j < n) {
          if (text[j] === '"') {
            if (text[j + 1] === '"') {
              j += 2;
              continue;
            }
            break;
          }
          j++;
        }
        blank(i + 2, j);
        i = Math.min(n, j + 1);
        continue;
      }

      // Rust raw strings r"…", r#"…"#, br"…".
      if (syn.rustRaw && ch === 'r' && !/[\w]/.test(text[i - 1] ?? '')) {
        const m = /^r(#*)"/.exec(text.slice(i, i + 64));
        if (m) {
          const close = `"${m[1]}`;
          const open = m[0].length;
          let end = text.indexOf(close, i + open);
          end = end === -1 ? n : end + close.length;
          blank(i + open, end - close.length);
          i = end;
          continue;
        }
      }

      // Go raw strings (`…`, may span lines).
      if (syn.raw?.includes(ch)) {
        let end = text.indexOf(ch, i + 1);
        end = end === -1 ? n : end + 1;
        blank(i + 1, end - 1);
        i = end;
        continue;
      }

      // Character literals: Java/C#/Go 'x', Rust 'x' (not lifetimes 'a).
      if ((syn.chars || syn.rustChars) && ch === "'") {
        CHAR_LITERAL.lastIndex = i;
        const m = CHAR_LITERAL.exec(text);
        if (m) {
          blank(i + 1, i + m[0].length - 1);
          i += m[0].length;
          continue;
        }
        i++;
        continue;
      }

      // Ordinary strings (single-line: an unclosed one ends at the newline).
      if (syn.strings.includes(ch)) {
        let j = i + 1;
        while (j < n) {
          const c = text[j];
          if (c === '\\') {
            j += 2;
            continue;
          }
          if (c === ch || c === '\n') break;
          j++;
        }
        j = Math.min(j, n);
        blank(i + 1, j);
        i = text[j] === ch ? j + 1 : j;
        continue;
      }

      i++;
    }
    return n;
  }

  scan(0);
  return { code: out.join(''), comments };
}

// --- Ruby -----------------------------------------------------------------------

/** Keywords after which an expression (and so a literal) starts. */
const RUBY_EXPR_KEYWORDS = new Set([
  'if', 'unless', 'while', 'until', 'when', 'case', 'and', 'or', 'not', 'return', 'then', 'elsif', 'else', 'in', 'do',
  'begin', 'yield', 'break', 'next', 'puts', 'print', 'p', 'raise',
]);
const RUBY_PAIRS = Object.freeze({ '(': ')', '[': ']', '{': '}', '<': '>' });
/** %-literal types that interpolate `#{}` (no letter, %Q, %W, %I, %r, %x). */
const RUBY_INTERP_PERCENT = new Set(['', 'Q', 'W', 'I', 'r', 'x']);
const RUBY_PERCENT = /%([qQwWiIrsx]?)([^\w\s])/y;
const RUBY_HEREDOC = /<<([~-]?)(["'`]?)([A-Za-z_]\w*)\2/y;

/**
 * True when a literal may start at `i`: at the start of a line, after an
 * operator or opening bracket, after a keyword, or as the first argument of a
 * paren-less call (`puts %w[a]`: a word, whitespace, and no space after).
 */
function rubyExprStart(text, i) {
  let j = i - 1;
  while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j--;
  if (j < 0 || text[j] === '\n' || text[j] === '\r') return true;
  const c = text[j];
  let end = j;
  if ((c === '?' || c === '!') && /\w/.test(text[j - 1] ?? '')) end = j - 1;
  else if (!/\w/.test(c)) return !/[)\]}"'`]/.test(c);
  let k = end;
  while (k >= 0 && /\w/.test(text[k])) k--;
  const word = text.slice(k + 1, end + 1);
  if (/^\d/.test(word)) return false;
  if (/[@$]/.test(text[k] ?? '')) return false; // @var / $var are values
  if (text[k] !== '.' && RUBY_EXPR_KEYWORDS.has(word)) return true;
  const spaced = j < i - 1;
  return spaced && !/\s/.test(text[i + 1] ?? '');
}

/**
 * Masks Ruby comments and strings; see the header comment.
 *
 * @param {string} text
 * @returns {{code: string, comments: Array<{text: string, start: number}>}}
 */
function maskRuby(text) {
  const n = text.length;
  const out = text.split('');
  const comments = [];
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };

  /** Index just past the `}` closing a `#{` whose body starts at `j`. */
  const skipInterpolation = (j) => {
    let depth = 1;
    while (j < n) {
      const c = text[j];
      if (c === '{') depth++;
      else if (c === '}') {
        if (--depth === 0) return j + 1;
      } else if (c === '"' || c === '`' || c === "'") {
        const close = scanDelimited(j + 1, c, c, c !== "'");
        j = close < n ? close + 1 : n;
        continue;
      } else if (c === '\\') {
        j += 2;
        continue;
      }
      j++;
    }
    return n;
  };

  /**
   * Index of the delimiter closing a literal whose body starts at `j`
   * (`limit` when unterminated before it). Bracket pairs nest; `\` escapes;
   * `#{}` is skipped whole.
   */
  function scanDelimited(j, open, close, interp, limit = n) {
    let depth = 0;
    while (j < limit) {
      const c = text[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (interp && c === '#' && text[j + 1] === '{') {
        j = skipInterpolation(j + 2);
        continue;
      }
      if (c === close && depth === 0) return j;
      if (open !== close) {
        if (c === open) depth++;
        else if (c === close) depth--;
      }
      j++;
    }
    return limit;
  }

  /** Blanks the bodies of the pending heredocs, starting at line `j`; returns where code resumes. */
  const pending = [];
  const readHeredocs = (j) => {
    for (const h of pending) {
      const bodyStart = j;
      let done = false;
      while (j < n && !done) {
        let lineEnd = text.indexOf('\n', j);
        if (lineEnd === -1) lineEnd = n;
        const line = text.slice(j, lineEnd).replace(/\r$/, '');
        if ((h.indent ? line.trim() : line) === h.id) {
          blank(bodyStart, j);
          done = true;
        }
        j = lineEnd < n ? lineEnd + 1 : n;
      }
      if (!done) blank(bodyStart, n);
    }
    pending.length = 0;
    return j;
  };

  let i = 0;
  while (i < n) {
    const ch = text[i];

    if (ch === '\n') {
      i++;
      if (pending.length > 0) i = readHeredocs(i);
      continue;
    }

    if (i === 0 || text[i - 1] === '\n') {
      // =begin … =end block comments (both at the start of a line).
      if (text.startsWith('=begin', i) && /^(?:\s|$)/.test(text.slice(i + 6, i + 7))) {
        const m = /^=end(?=\s|$)/m.exec(text.slice(i + 6));
        let end = n;
        if (m) {
          end = text.indexOf('\n', i + 6 + m.index);
          if (end === -1) end = n;
          if (text[end - 1] === '\r') end--;
        }
        comments.push({ text: text.slice(i, end), start: i });
        blank(i, end);
        i = end;
        continue;
      }
      // __END__ alone on a line: the rest of the file is data.
      if (/^__END__\r?(?:\n|$)/.test(text.slice(i, i + 9))) {
        blank(i + 7, n);
        break;
      }
    }

    // Line comments.
    if (ch === '#') {
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      comments.push({ text: text.slice(i, end), start: i });
      blank(i, end);
      i = end;
      continue;
    }

    // Globals named by punctuation ($', $", $` …) are not string openers.
    if (ch === '$' && /[^\w\s]/.test(text[i + 1] ?? '')) {
      i += 2;
      continue;
    }

    // Quoted strings (may span lines); "…" and `…` interpolate.
    if (ch === '"' || ch === "'" || ch === '`') {
      const close = scanDelimited(i + 1, ch, ch, ch !== "'");
      blank(i + 1, close);
      i = close < n ? close + 1 : n;
      continue;
    }

    // ?x character literals (?# ?' ?" ?\n), not the ternary operator.
    if (ch === '?' && rubyExprStart(text, i)) {
      const c2 = text[i + 1] ?? '';
      const len = c2 === '\\' ? 3 : 2;
      if (c2 !== '' && !/\s/.test(c2) && !/\w/.test(text[i + len] ?? '')) {
        blank(i + 1, i + len);
        i += len;
        continue;
      }
    }

    // Heredocs: <<~ID / <<-ID anywhere, bare <<ID where an expression starts.
    if (ch === '<' && text[i + 1] === '<') {
      RUBY_HEREDOC.lastIndex = i;
      const m = RUBY_HEREDOC.exec(text);
      if (m && (m[1] !== '' || ((m[2] !== '' || /^[A-Z]/.test(m[3])) && rubyExprStart(text, i)))) {
        pending.push({ id: m[3], indent: m[1] !== '' });
        i += m[0].length;
        continue;
      }
      i += 2;
      continue;
    }

    // %-literals.
    if (ch === '%' && rubyExprStart(text, i)) {
      RUBY_PERCENT.lastIndex = i;
      const m = RUBY_PERCENT.exec(text);
      if (m && !(m[1] === '' && m[2] === '=')) {
        const open = m[2];
        const close = RUBY_PAIRS[open] ?? open;
        const from = i + m[0].length;
        const end = scanDelimited(from, open, close, RUBY_INTERP_PERCENT.has(m[1]));
        blank(from, end);
        i = end < n ? end + 1 : n;
        continue;
      }
    }

    // Regex literals, closed on the same line.
    if (ch === '/' && rubyExprStart(text, i)) {
      let nl = text.indexOf('\n', i);
      if (nl === -1) nl = n;
      const end = scanDelimited(i + 1, '/', '/', true, nl);
      if (end < nl) {
        blank(i + 1, end);
        i = end + 1;
        continue;
      }
    }

    i++;
  }

  return { code: out.join(''), comments };
}

/**
 * Returns a function mapping a character offset to its 1-based line number.
 *
 * @param {string} text
 * @returns {(offset: number) => number}
 */
export function lineLocator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}
