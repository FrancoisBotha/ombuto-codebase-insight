// C and C++ comments and strings in the smell lexer, TODOs and the C/C++
// smell rules (CCPP-007, epic 53 FR-261). maskSource must find `//` and
// `/* */` comments (a `//` comment ending in a backslash runs onto the next
// line), and blank string and character literals with the L, u8, u and U
// prefixes, raw strings R"d(...)d" (also LR, u8R, uR, UR) and strings
// continued with a backslash-newline; C++14 digit separators (1'000'000) are
// not character literals. Golden fixtures: tests/fixtures/parse/cquality/
// lexer.cpp, smells.c, smells.cpp and api.hpp.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import { lineLocator, maskSource } from '../../../../src/worker/transform/smellLexer.js';
import { SMELL_RULES, detectSmells } from '../../../../src/worker/transform/smells.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { todosFromComments } from '../../../../src/worker/parse/todos.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/cquality');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\r\n/g, '\n');

const mask = (text, language = 'cpp') => {
  const r = maskSource(text, language);
  expect(r).not.toBeNull();
  expect(r.code.length).toBe(text.length);
  expect(r.code.split('\n').length).toBe(text.split('\n').length);
  return r;
};

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

describe('maskSource · C and C++ comments', () => {
  it.each(['c', 'cpp'])('%s: finds // and /* */ comments and blanks them in the code view', (language) => {
    const text = 'int a = 1; // note\n/* block\n   two */ int b = 2;\n';
    const r = mask(text, language);
    expect(r.comments).toEqual([
      { text: '// note', start: 11 },
      { text: '/* block\n   two */', start: 19 },
    ]);
    expect(r.code).toBe('int a = 1;        \n        \n          int b = 2;\n');
  });

  it('a // comment ending in a backslash continues onto the next line', () => {
    const text = 'int a; // one \\\n goto x;\nint b;\n';
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual(['// one \\\n goto x;']);
    expect(r.code).not.toContain('goto');
    expect(r.code).toContain('int b;');
  });

  it('a // comment ending in a backslash and CRLF continues too', () => {
    const r = mask('int a; // one \\\r\n goto x;\r\nint b;\r\n');
    expect(r.code).not.toContain('goto');
    expect(r.code).toContain('int b;');
  });
});

describe('maskSource · C and C++ strings and characters', () => {
  it.each([
    ['plain', '"strcpy(a)"'],
    ['L', 'L"strcpy(a)"'],
    ['u8', 'u8"strcpy(a)"'],
    ['u', 'u"strcpy(a)"'],
    ['U', 'U"strcpy(a)"'],
  ])('blanks a %s string literal', (_, literal) => {
    const r = mask(`auto s = ${literal}; int x;\n`);
    expect(r.code).not.toContain('strcpy');
    expect(r.code).toContain('int x;');
    expect(r.comments).toEqual([]);
  });

  it('keeps an escaped quote inside a string and never opens a comment there', () => {
    const r = mask('auto s = "a \\" // b"; goto out;\n');
    expect(r.comments).toEqual([]);
    expect(r.code).toContain('goto out;');
    expect(r.code).not.toContain('// b');
  });

  it.each([
    ["'\"'", 'a double quote'],
    ["'\\''", 'an escaped apostrophe'],
    ["L'x'", 'an L prefix'],
    ["u8'x'", 'a u8 prefix'],
    ["u'x'", 'a u prefix'],
    ["U'x'", 'a U prefix'],
    ["'ab'", 'a multi-character literal'],
  ])('blanks a character literal %s (%s)', (literal) => {
    const r = mask(`char c = ${literal}; int x = 1; // tail\n`);
    expect(r.code).toContain('int x = 1;');
    expect(r.comments.map((c) => c.text)).toEqual(['// tail']);
  });

  it("does not treat C++14 digit separators as character literals", () => {
    const text = "int m = 1'000'000; unsigned h = 0xFF'FF; // tail\n";
    const r = mask(text);
    expect(r.code).toContain("1'000'000");
    expect(r.code).toContain("0xFF'FF");
    expect(r.comments.map((c) => c.text)).toEqual(['// tail']);
  });

  it('blanks a string continued with a backslash-newline', () => {
    const r = mask('auto s = "first \\\ngoto second"; int x;\n');
    expect(r.code).not.toContain('goto');
    expect(r.code).toContain('int x;');
  });

  it.each([
    ['R"(…)"', 'R"(strcpy(a) // x)"'],
    ['R"d(…)d"', 'R"sql(strcpy(a) )" still /* x */)sql"'],
    ['LR', 'LR"(gets(w))"'],
    ['u8R', 'u8R"d(sprintf(d))d"'],
    ['uR', 'uR"(gets(w))"'],
    ['UR', 'UR"(gets(w))"'],
  ])('blanks a raw string %s, which may span lines and hold quotes', (_, literal) => {
    const r = mask(`auto s = ${literal.replace(' still', '\n still')}; goto out; // tail\n`);
    expect(r.code).not.toMatch(/strcpy|gets|sprintf/);
    expect(r.code).toContain('goto out;');
    expect(r.comments.map((c) => c.text)).toEqual(['// tail']);
  });

  it('does not read R" as a raw string in C, or after an identifier', () => {
    const c = mask('char *s = R"(x)"; int y; // tail\n', 'c');
    expect(c.comments.map((x) => x.text)).toEqual(['// tail']);
    const cpp = mask('auto s = FOOR"(a)"; int y; // tail\n');
    expect(cpp.code).toContain('int y;');
    expect(cpp.comments.map((x) => x.text)).toEqual(['// tail']);
  });

  it('masks the golden lexer fixture: only real comments, no string or raw-string content as code', () => {
    const text = read('lexer.cpp');
    const r = mask(text);
    const lineOf = lineLocator(text);
    expect(r.comments.map((c) => lineOf(c.start))).toEqual([1, 2, 6, 8, 40, 41]);
    expect(r.code).not.toMatch(/\b(goto|strcpy|strcat|sprintf|gets|SELECT)\b/);
    expect(r.code).toContain("1'000'000");
    expect(r.code).toContain('int after()');
    expect(r.code).toContain('std::puts(msg)');
  });
});

describe('TODOs in C and C++', () => {
  const todosOf = (language, text) => {
    const r = parseSource({ language, text, grammars });
    expect(r.status, r.error ?? '').toBe('parsed');
    return r.todos.map((t) => [t.line, t.tag, t.text]);
  };

  it('C: comments only, never string literals', () => {
    const text = '// TODO: tidy\nconst char *s = "TODO: not a comment";\n/* FIXME handle errors\n   HACK - temporary */\nint f(void) { return 1; } // XXX magic\n';
    expect(todosOf('c', text)).toEqual([
      [1, 'TODO', 'tidy'],
      [3, 'FIXME', 'handle errors'],
      [4, 'HACK', 'temporary'],
      [5, 'XXX', 'magic'],
    ]);
  });

  it('C++: the golden fixture, ignoring prefixed and raw strings', () => {
    expect(todosOf('cpp', read('lexer.cpp'))).toEqual([
      [6, 'TODO', 'split this file \\'],
      [8, 'FIXME', 'block comment'],
      [40, 'HACK', 'keep this'],
    ]);
  });

  it('the smell lexer comment list gives the same TODOs', () => {
    const text = read('lexer.cpp');
    const lineOf = lineLocator(text);
    const comments = mask(text).comments.map((c) => ({ text: c.text, line: lineOf(c.start) }));
    expect(todosFromComments(comments).map((t) => [t.line, t.tag])).toEqual([[6, 'TODO'], [8, 'FIXME'], [40, 'HACK']]);
  });
});

describe('C/C++ smell rules', () => {
  const found = (file, language, p = file) =>
    detectSmells({ path: p, language, content: read(file) }).map((s) => [s.line, s.ruleId]);

  it('registers the C/C++ rule set', () => {
    const ids = SMELL_RULES.filter((r) => r.languages.includes('c') || r.languages.includes('cpp')).map((r) => r.id);
    expect(ids.sort()).toEqual([
      'c/goto',
      'c/nolint',
      'c/pragma-diagnostic-ignored',
      'c/pragma-warning-disable',
      'c/unbounded-string-function',
      'cpp/c-style-cast',
      'cpp/swallowed-catch-all',
      'cpp/using-namespace-in-header',
    ]);
    for (const id of ids) {
      const rule = SMELL_RULES.find((r) => r.id === id);
      expect(rule.severity, id).toBe('warning');
      expect(rule.message.length, id).toBeGreaterThan(10);
    }
    const cppOnly = ['cpp/c-style-cast', 'cpp/swallowed-catch-all', 'cpp/using-namespace-in-header'];
    for (const id of ids) {
      const langs = SMELL_RULES.find((r) => r.id === id).languages;
      expect([...langs].sort(), id).toEqual(cppOnly.includes(id) ? ['cpp'] : ['c', 'cpp']);
    }
  });

  it('suppressions are counted like @ts-ignore: a warning per directive', () => {
    const tsIgnore = SMELL_RULES.find((r) => r.id === 'ts/ts-ignore');
    for (const id of ['c/nolint', 'c/pragma-warning-disable', 'c/pragma-diagnostic-ignored']) {
      expect(SMELL_RULES.find((r) => r.id === id).severity).toBe(tsIgnore.severity);
    }
  });

  it('C: goto, unbounded string functions and suppressions (golden smells.c)', () => {
    expect(found('smells.c', 'c')).toEqual([
      [5, 'c/pragma-warning-disable'],
      [7, 'c/pragma-diagnostic-ignored'],
      [10, 'c/goto'],
      [11, 'c/unbounded-string-function'],
      [12, 'c/unbounded-string-function'],
      [13, 'c/unbounded-string-function'],
      [20, 'c/unbounded-string-function'],
      [21, 'c/unbounded-string-function'],
      [35, 'c/nolint'],
      [40, 'c/nolint'],
    ]);
  });

  it('C++: C-style casts, an empty catch (...), std:: string functions and goto (golden smells.cpp)', () => {
    expect(found('smells.cpp', 'cpp')).toEqual([
      [8, 'c/pragma-diagnostic-ignored'],
      [13, 'cpp/c-style-cast'],
      [14, 'cpp/c-style-cast'],
      [15, 'cpp/c-style-cast'],
      [16, 'cpp/c-style-cast'],
      [17, 'cpp/c-style-cast'],
      [23, 'cpp/c-style-cast'],
      [29, 'cpp/swallowed-catch-all'],
      [44, 'c/unbounded-string-function'],
      [46, 'c/goto'],
    ]);
  });

  it('C++ header: using namespace at file (or namespace) scope, not in a function (golden api.hpp)', () => {
    expect(found('api.hpp', 'cpp')).toEqual([
      [5, 'cpp/using-namespace-in-header'],
      [8, 'cpp/using-namespace-in-header'],
      [17, 'cpp/c-style-cast'],
    ]);
  });

  it('using namespace is only a header smell; a .h parsed as C++ is a header', () => {
    const text = 'using namespace std;\n';
    expect(detectSmells({ path: 'src/a.cpp', language: 'cpp', content: text })).toEqual([]);
    for (const p of ['src/a.h', 'src/a.hh', 'src/a.hxx', 'src/a.h++', 'src/a.inl', 'src/a.ipp', 'src/a.tpp']) {
      expect(detectSmells({ path: p, language: 'cpp', content: text }).map((s) => s.ruleId), p).toEqual(['cpp/using-namespace-in-header']);
    }
  });

  it('C-style casts are a C++ smell only', () => {
    expect(detectSmells({ path: 'a.c', language: 'c', content: 'int f(double d) { return (int)d; }\n' })).toEqual([]);
    expect(detectSmells({ path: 'a.cpp', language: 'cpp', content: 'int f(double d) { return (int)d; }\n' }).map((s) => s.ruleId))
      .toEqual(['cpp/c-style-cast']);
  });

  it('ignores smells mentioned in comments and strings', () => {
    const content = '// goto x; strcpy(a, b); NOLINT is mentioned here? no: NOLINT counts in comments\nconst char *s = "goto; strcpy(a, b); #pragma warning(disable: 1)";\n';
    expect(detectSmells({ path: 'a.c', language: 'c', content }).map((s) => s.ruleId)).toEqual(['c/nolint']);
  });

  it('does not flag member functions or other names that end in a C string function name', () => {
    const content = 'void f(S *s, T t) { s->strcpy(a); t.gets(); my_sprintf(b); ns::strcat(c, d); strcpy_s(e, 1, g); }\n';
    expect(detectSmells({ path: 'a.cpp', language: 'cpp', content })).toEqual([]);
  });
});
