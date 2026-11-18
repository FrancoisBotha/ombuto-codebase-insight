// A small lexer for the smell rules (CQUAL-004). Transform reads raw_* only
// and never re-parses, so the rules work on source text. To keep them from
// firing on comments and string literals, `maskSource` returns a "code view"
// of the text in which the inside of every comment and string literal is
// replaced by spaces (newlines are kept, so offsets and line numbers match the
// original), plus the list of comments with their text and start offset.
//
// It is deliberately approximate: JavaScript regex literals and template
// literal `${}` expressions are not tokenised (the template is masked as a
// whole), and a single-line string that is not closed ends at the newline so
// one odd token cannot mask the rest of the file.

/** Comment and string syntax per language family. */
const SYNTAX = Object.freeze({
  javascript: { line: '//', block: true, strings: ['"', "'", '`'], multiline: ['`'] },
  typescript: { line: '//', block: true, strings: ['"', "'", '`'], multiline: ['`'] },
  tsx: { line: '//', block: true, strings: ['"', "'", '`'], multiline: ['`'] },
  java: { line: '//', block: true, strings: ['"'], chars: true, textBlocks: true },
  c_sharp: { line: '//', block: true, strings: ['"'], chars: true, textBlocks: true, verbatim: true },
  go: { line: '//', block: true, strings: ['"'], chars: true, raw: ['`'] },
  rust: { line: '//', block: true, strings: ['"'], rustChars: true, rustRaw: true },
  python: { line: '#', block: false, strings: ['"', "'"], triple: true },
});

const CHAR_LITERAL = /'(?:\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[^\n])|[^\\'\n])'/y;

/**
 * @param {string} text
 * @param {string} language  raw_blob.language id
 * @returns {{code: string, comments: Array<{text: string, start: number}>}|null}  null for languages without syntax
 */
export function maskSource(text, language) {
  const syn = SYNTAX[language];
  if (!syn) return null;
  const out = text.split('');
  const comments = [];
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const n = text.length;
  let i = 0;

  while (i < n) {
    const ch = text[i];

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

    // Ordinary strings.
    if (syn.strings.includes(ch)) {
      const multiline = syn.multiline?.includes(ch) ?? false;
      let j = i + 1;
      while (j < n) {
        const c = text[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === ch) break;
        if (c === '\n' && !multiline) break;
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
