// C and C++ dead code (CCPP-007, epic 53 FR-261). The golden fixture repo
// (tests/fixtures/parse/cquality/repo) is parsed with the real C / C++
// extractors, its #include directives resolved with the real resolver, and
// the result run through detectDeadCode, as the Transform stage does:
//   - unused `static` functions and file-scope variables (a prototype is a
//     declaration, not a use; a `static inline` function in a header is used
//     by its includers);
//   - unused functions in an anonymous namespace;
//   - unused private C++ methods, declared in the class body or in the
//     class's header and defined out of line (virtual methods and the private
//     members of a class with friends are skipped);
//   - headers no file includes (unimported_file; a header under include/ is
//     public API and flagged possible dynamic use).
// An exported function with no caller is never reported: it may be a
// library's API. A .c / .cpp file is compiled, not included, so it is never
// an unimported_file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import { detectDeadCode } from '../../../../src/worker/transform/deadCode.js';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { headerLanguageFor, languageForPath } from '../../../../src/shared/files/languageByExtension.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/cquality/repo');

function walk(dir, prefix = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

/** Parses `contents` (path → text) like Extract files, then runs detectDeadCode like Transform. */
function analyse(contents) {
  const paths = Object.keys(contents).sort();
  const headerLanguage = headerLanguageFor(paths);
  const files = paths.map((p) => ({ path: p, language: languageForPath(p, { headerLanguage }), content: contents[p], isGenerated: 0 }));
  const symbols = [];
  const imports = [];
  let nextId = 1;
  for (const f of files) {
    if (f.language !== 'c' && f.language !== 'cpp') continue;
    const r = parseSource({ language: f.language, text: f.content, grammars, paths: [f.path] });
    expect(r.status, `${f.path}: ${r.error}`).toBe('parsed');
    const ids = r.symbols.map(() => nextId++);
    r.symbols.forEach((s, i) => symbols.push({
      id: ids[i], path: f.path, kind: s.kind, name: s.name, qualifiedName: s.qualifiedName,
      parentId: s.parentIndex === null ? null : ids[s.parentIndex], isExported: s.isExported ? 1 : 0,
      startLine: s.startLine, visibility: s.visibility ?? null,
    }));
    for (const imp of r.imports) imports.push({ ...imp, path: f.path, language: f.language });
  }
  const readText = (p) => contents[p] ?? null;
  const { resolutions } = resolveImportEdges({ paths, imports, readText });
  const findings = detectDeadCode({ files, symbols, resolutions, paths, readText });
  const nameOf = (id) => symbols.find((s) => s.id === id)?.qualifiedName ?? null;
  return findings.map((f) => [f.path, f.reason, nameOf(f.symbolId), f.possibleDynamicUse]);
}

const fixtureRepo = () => Object.fromEntries(walk(REPO).map((p) => [p, fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n')]));

describe('detectDeadCode · C and C++ golden repo', () => {
  it('reports exactly the unused static, anonymous-namespace and private code and the unincluded headers', () => {
    expect(analyse(fixtureRepo())).toEqual([
      ['app/src/widget.cpp', 'unused_private', 'unused_anon', 0],
      ['app/src/widget.cpp', 'unused_private', 'Widget::unused', 0],
      ['app/src/widget.cpp', 'unused_private', 'Local::dead_inline', 0],
      ['clib/include/clib/api.h', 'unused_private', 'api_unused_inline', 0],
      ['clib/include/clib/extra.h', 'unimported_file', null, 1],
      ['clib/src/api.c', 'unused_private', 'unused_name', 0],
      ['clib/src/api.c', 'unused_private', 'unused_helper', 0],
      ['clib/src/orphan.h', 'unimported_file', null, 0],
    ]);
  });
});

describe('detectDeadCode · C rules', () => {
  it('reports an unused static function and a static file-scope variable', () => {
    const out = analyse({ 'a.c': 'static int unused(void) { return 1; }\nstatic int dead_var = 2;\nint api(void) { return 0; }\n' });
    expect(out).toEqual([
      ['a.c', 'unused_private', 'unused', 0],
      ['a.c', 'unused_private', 'dead_var', 0],
    ]);
  });

  it('a prototype is not a use, but a call, an address-of or a table entry is', () => {
    const out = analyse({
      'a.c': [
        'static int proto_only(int);',
        'static int called(int);',
        'static int by_pointer(int x) { return x; }',
        'static int in_table(int x) { return x; }',
        'static int (*fp)(int) = &by_pointer;',
        'static int (*const table[])(int) = { in_table };',
        'static int proto_only(int x) { return x; }',
        'static int called(int x) { return x; }',
        'int api(int x) { return called(x) + fp(x) + table[0](x); }',
        '',
      ].join('\n'),
    });
    expect(out).toEqual([['a.c', 'unused_private', 'proto_only', 0]]);
  });

  it('a name mentioned only in a comment or a string is still unused', () => {
    const out = analyse({ 'a.c': 'static int lonely(void) { return 1; }\n/* lonely() */\nconst char *s = "lonely";\n' });
    expect(out).toEqual([['a.c', 'unused_private', 'lonely', 0]]);
  });

  it('never reports an exported function or variable with no caller, nor main', () => {
    expect(analyse({ 'lib.c': 'int api_one(void) { return 1; }\nint api_value = 3;\nint main(void) { return 0; }\n' })).toEqual([]);
  });

  it('a static function in a header used by an includer is not dead; an unused one is', () => {
    const out = analyse({
      'src/util.h': 'static inline int used_inline(int x) { return x; }\nstatic inline int dead_inline(int x) { return x; }\n',
      'src/main.c': '#include "util.h"\nint main(void) { return used_inline(1); }\n',
    });
    expect(out).toEqual([['src/util.h', 'unused_private', 'dead_inline', 0]]);
  });

  it('a .c file is never an unimported file; a header nothing includes is', () => {
    const out = analyse({ 'src/lone.c': 'int lone(void) { return 1; }\n', 'src/lone.h': 'int lone(void);\n' });
    expect(out).toEqual([['src/lone.h', 'unimported_file', null, 0]]);
  });

  it('test files get no findings', () => {
    expect(analyse({ 'tests/test_a.c': 'static int unused(void) { return 1; }\n', 'tests/helpers.h': 'int h(void);\n' })).toEqual([]);
  });
});

describe('detectDeadCode · C++ rules', () => {
  it('reports unused anonymous-namespace functions and variables', () => {
    const out = analyse({ 'a.cpp': 'namespace {\nint used() { return 1; }\nint unused() { return 2; }\nint dead_var = 3;\n}\nint api() { return used(); }\n' });
    expect(out).toEqual([
      ['a.cpp', 'unused_private', 'unused', 0],
      ['a.cpp', 'unused_private', 'dead_var', 0],
    ]);
  });

  it('reports an unused private method defined in the class body, not public, used or virtual ones', () => {
    const out = analyse({
      'a.cpp': [
        'class C {',
        ' public:',
        '  C() {}',
        '  ~C() {}',
        '  int run() { return used(); }',
        ' private:',
        '  int used() { return 1; }',
        '  int unused() { return 2; }',
        '  virtual int hook() { return 3; }',
        '  int over() override { return 4; }',
        '  bool operator==(const C &) const { return true; }',
        '};',
        '',
      ].join('\n'),
    });
    expect(out).toEqual([['a.cpp', 'unused_private', 'C::unused', 0]]);
  });

  it('reads the access of an out-of-line method from the class in its header', () => {
    const out = analyse({
      'w.h': 'struct W {\n  int pub();\n private:\n  int priv_used();\n  int priv_dead();\n};\n',
      'w.cpp': '#include "w.h"\nint W::pub() { return priv_used(); }\nint W::priv_used() { return 1; }\nint W::priv_dead() { return 2; }\n',
    });
    expect(out).toEqual([['w.cpp', 'unused_private', 'W::priv_dead', 0]]);
  });

  it('a private method used from another source file of the class is not dead', () => {
    const out = analyse({
      'w.h': 'class W {\n public:\n  int a();\n  int b();\n private:\n  int shared();\n};\n',
      'w_a.cpp': '#include "w.h"\nint W::a() { return 1; }\nint W::shared() { return 2; }\n',
      'w_b.cpp': '#include "w.h"\nint W::b() { return shared(); }\n',
    });
    expect(out).toEqual([]);
  });

  it('skips the private methods of a class with friends', () => {
    const out = analyse({ 'a.cpp': 'class C {\n  friend class F;\n  int secret() { return 1; }\n public:\n  int x = 0;\n};\n' });
    expect(out).toEqual([]);
  });

  it('never reports an exported function or a public method with no caller', () => {
    const out = analyse({ 'lib.cpp': 'namespace lib {\nint api() { return 1; }\nclass K {\n public:\n  int m() { return 2; }\n};\n}\n' });
    expect(out).toEqual([]);
  });
});
