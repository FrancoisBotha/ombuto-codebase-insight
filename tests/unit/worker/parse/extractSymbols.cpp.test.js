// C++ extraction spec (CCPP-003, epic 53 FR-258, NFR-083): everything the C
// spec extracts, plus class / struct, namespace (nested a::b::c), templates
// (the templated entity is the symbol), constructors, destructors, operator
// overloads and using-aliases; `::` qualified names through namespaces and
// classes, out-of-line definitions attached to their class, overloads sharing
// one qualified name with the parameter list as the signature; inline methods
// and named lambdas as functions, other lambdas nesting in their function;
// catch and range-for in cognitive complexity; is_exported from linkage,
// anonymous namespaces and public / protected / private access.
// Golden fixtures: tests/fixtures/parse/cpp/sample.cpp and shared.h (a .h
// parsed both as C and as C++).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource, parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACTORS, EXTRACTOR_LANGUAGES } from '../../../../src/worker/parse/languages/index.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/cpp');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

const parse = (text, extra = {}) => extractSource({ language: 'cpp', text, grammars, ...extra });
const parsed = (text) => {
  const r = parse(text);
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};
const byQn = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const brief = (s) => ({ kind: s.kind, qualifiedName: s.qualifiedName, isExported: s.isExported, hasDoc: s.hasDoc, startLine: s.startLine });
const kq = (symbols) => symbols.map((s) => `${s.kind}:${s.qualifiedName}`);
const cognitiveOf = (body, params = 'int a, int b, int c') => {
  const fn = byQn(parsed(`int f(${params}) {\n${body}\n}\n`).symbols).f;
  expect(fn?.metrics).toBeTruthy();
  return fn.metrics.cognitive;
};

describe('C++ spec · registration (AC 1)', () => {
  it('registers cpp in EXTRACTORS with a documented decision-point list', () => {
    expect(EXTRACTORS.cpp).toBeDefined();
    expect(EXTRACTOR_LANGUAGES).toContain('cpp');
    const dp = EXTRACTORS.cpp.decisionPoints;
    expect(dp.nodeTypes).toEqual(expect.arrayContaining(['if_statement', 'for_statement', 'for_range_loop', 'while_statement', 'do_statement', 'case_statement', 'catch_clause', 'conditional_expression', 'binary_expression']));
    expect(dp.binaryOperators).toEqual(expect.arrayContaining(['&&', '||']));
  });

  it('parses C++ instead of skipping it', () => {
    expect(parse('int f() { return 0; }\n').status).toBe('parsed');
  });
});

describe('C++ spec · symbols (AC 1, 2, 3, 5) — golden sample.cpp', () => {
  it('extracts namespaces, classes, structs, methods, constructors, destructors, operators, aliases, templates and named lambdas', () => {
    const { symbols } = parsed(read('sample.cpp'));
    expect(symbols.map(brief)).toEqual([
      { kind: 'namespace', qualifiedName: 'net::http', isExported: true, hasDoc: false, startLine: 4 },
      { kind: 'class', qualifiedName: 'net::http::Client', isExported: true, hasDoc: true, startLine: 7 },
      { kind: 'field', qualifiedName: 'net::http::Client::fd_', isExported: false, hasDoc: false, startLine: 8 }, // CCPP-006
      { kind: 'method', qualifiedName: 'net::http::Client::Client', isExported: true, hasDoc: false, startLine: 11 },
      { kind: 'method', qualifiedName: 'net::http::Client::~Client', isExported: true, hasDoc: false, startLine: 12 },
      { kind: 'method', qualifiedName: 'net::http::Client::operator==', isExported: true, hasDoc: false, startLine: 16 },
      { kind: 'typedef', qualifiedName: 'net::http::Client::Handle', isExported: true, hasDoc: false, startLine: 17 },
      { kind: 'method', qualifiedName: 'net::http::Client::retries', isExported: false, hasDoc: false, startLine: 20 },
      { kind: 'method', qualifiedName: 'net::http::Client::reset', isExported: false, hasDoc: false, startLine: 23 },
      { kind: 'struct', qualifiedName: 'net::http::Options', isExported: true, hasDoc: false, startLine: 26 },
      { kind: 'method', qualifiedName: 'net::http::Options::timeout', isExported: true, hasDoc: false, startLine: 27 },
      { kind: 'method', qualifiedName: 'net::http::Options::secret', isExported: false, hasDoc: false, startLine: 30 },
      { kind: 'namespace', qualifiedName: 'net', isExported: true, hasDoc: false, startLine: 35 },
      { kind: 'namespace', qualifiedName: 'net::http', isExported: true, hasDoc: false, startLine: 36 },
      { kind: 'method', qualifiedName: 'net::http::Client::send', isExported: true, hasDoc: true, startLine: 38 },
      { kind: 'method', qualifiedName: 'net::http::Client::send', isExported: true, hasDoc: true, startLine: 46 },
      { kind: 'function', qualifiedName: 'helper', isExported: false, hasDoc: false, startLine: 64 },
      { kind: 'variable', qualifiedName: 'kJson', isExported: false, hasDoc: false, startLine: 65 },
      { kind: 'function', qualifiedName: 'scaled', isExported: true, hasDoc: false, startLine: 68 },
      { kind: 'function', qualifiedName: 'scaled::twice', isExported: false, hasDoc: false, startLine: 70 },
      { kind: 'class', qualifiedName: 'Box', isExported: true, hasDoc: false, startLine: 78 },
      { kind: 'method', qualifiedName: 'Box::get', isExported: true, hasDoc: false, startLine: 81 },
      { kind: 'field', qualifiedName: 'Box::value_', isExported: false, hasDoc: false, startLine: 84 }, // CCPP-006
      { kind: 'typedef', qualifiedName: 'Count', isExported: false, hasDoc: false, startLine: 87 },
      { kind: 'function', qualifiedName: 'square', isExported: true, hasDoc: false, startLine: 89 },
      { kind: 'function', qualifiedName: 'operator+', isExported: true, hasDoc: false, startLine: 91 },
      { kind: 'function', qualifiedName: 'internal_only', isExported: false, hasDoc: false, startLine: 95 },
    ]);
  });

  it('names constructors, destructors and operators as written, and the templated entity spans its template line', () => {
    const s = byQn(parsed(read('sample.cpp')).symbols);
    expect(s['net::http::Client::Client'].name).toBe('Client');
    expect(s['net::http::Client::~Client'].name).toBe('~Client');
    expect(s['net::http::Client::operator=='].name).toBe('operator==');
    expect(s.scaled.name).toBe('scaled');
    expect(s.scaled.endLine).toBe(76);
    expect(s.Box.startLine).toBe(78);
  });

  it('nests members under their class and namespace (parentIndex)', () => {
    const { symbols } = parsed(read('sample.cpp'));
    const parentOf = (qn) => {
      const sym = symbols.find((x) => x.qualifiedName === qn);
      return sym.parentIndex === null ? null : symbols[sym.parentIndex].qualifiedName;
    };
    expect(parentOf('net::http::Client')).toBe('net::http');
    expect(parentOf('net::http::Client::reset')).toBe('net::http::Client');
    expect(parentOf('Box::get')).toBe('Box');
    expect(parentOf('scaled::twice')).toBe('scaled');
  });

  it('records class member access as visibility: struct defaults to public, class to private', () => {
    const s = byQn(parsed(read('sample.cpp')).symbols);
    expect(s['net::http::Client::Client'].visibility).toBe('public');
    expect(s['net::http::Client::retries'].visibility).toBe('protected');
    expect(s['net::http::Client::reset'].visibility).toBe('private');
    expect(s['net::http::Options::timeout'].visibility).toBe('public');
    expect(s['net::http::Options::secret'].visibility).toBe('private');
    expect(s.helper.visibility).toBeNull();
  });

  it('keeps the parameter list as the signature of each overload', () => {
    const sends = parsed(read('sample.cpp')).symbols.filter((s) => s.qualifiedName === 'net::http::Client::send');
    expect(sends.map((s) => s.signature)).toEqual(['(const char *buf)', '(const std::string &s)']);
  });

  it('counts parameters (a template parameter is not one)', () => {
    const s = byQn(parsed(read('sample.cpp')).symbols);
    expect(s['net::http::Client::Client'].metrics.paramCount).toBe(1);
    expect(s['net::http::Client::~Client'].metrics.paramCount).toBe(0);
    expect(s.scaled.metrics.paramCount).toBe(1);
    expect(s['scaled::twice'].metrics.paramCount).toBe(1);
    expect(s['operator+'].metrics.paramCount).toBe(2);
  });

  it('records nothing for prototypes, unnamed lambdas, using-directives or using-declarations (fields are members, CCPP-006)', () => {
    const { symbols } = parsed('using namespace std;\nusing std::string;\nint f(int);\nclass C { int x; void g(); };\nvoid h() { run([] { return 1; }); }\n');
    expect(kq(symbols)).toEqual(['class:C', 'field:C::x', 'function:h']);
  });
});

describe('C++ spec · namespaces and qualified names (AC 1, 2)', () => {
  it('a nested namespace definition a::b::c is one namespace whose members are qualified by it', () => {
    const { symbols } = parsed('namespace a::b::c {\nint f() { return 0; }\n}\n');
    expect(kq(symbols)).toEqual(['namespace:a::b::c', 'function:a::b::c::f']);
    expect(symbols[0].name).toBe('c');
  });

  it('qualifies through nested namespace blocks and nested classes', () => {
    const { symbols } = parsed('namespace a { namespace b { class C { class Inner { void m() {} }; }; } }\n');
    expect(kq(symbols)).toEqual(['namespace:a', 'namespace:a::b', 'class:a::b::C', 'class:a::b::C::Inner', 'method:a::b::C::Inner::m']);
  });

  it('attaches an out-of-line definition to its class when the class is declared elsewhere', () => {
    const { symbols } = parsed('#include "client.h"\nvoid Client::send() {}\nClient::Client() {}\nClient::~Client() {}\nint *Client::make() { return nullptr; }\n');
    expect(kq(symbols)).toEqual(['method:Client::send', 'method:Client::Client', 'method:Client::~Client', 'method:Client::make']);
    expect(symbols.map((s) => s.name)).toEqual(['send', 'Client', '~Client', 'make']);
    for (const s of symbols) expect(s.parentIndex).toBeNull();
  });

  it('prefixes an out-of-line definition with the namespaces around it', () => {
    const { symbols } = parsed('namespace net { void http::Client::send(int x) {} }\nvoid net::http::Client::close() {}\n');
    expect(kq(symbols)).toEqual(['namespace:net', 'method:net::http::Client::send', 'method:net::http::Client::close']);
  });

  it('a qualified definition of a namespace member is a function, not a method', () => {
    const { symbols } = parsed('namespace util { int g(); }\nint util::g() { return 1; }\n');
    expect(kq(symbols)).toEqual(['namespace:util', 'function:util::g']);
  });

  it('drops template arguments from the class of an out-of-line template member', () => {
    const { symbols } = parsed('template <class T> struct Box { void put(T v); };\ntemplate <class T> void Box<T>::put(T v) {}\n');
    expect(kq(symbols)).toEqual(['struct:Box', 'method:Box::put']);
  });

  it('takes the access of an out-of-line member from its class in the same file', () => {
    const s = byQn(parsed('class K {\n  void hidden();\n public:\n  void shown();\n};\nvoid K::hidden() {}\nvoid K::shown() {}\n').symbols);
    expect(s['K::hidden']).toMatchObject({ kind: 'method', visibility: 'private', isExported: false });
    expect(s['K::shown']).toMatchObject({ kind: 'method', visibility: 'public', isExported: true });
  });

  it('names conversion and assignment operators', () => {
    const { symbols } = parsed('struct S {\n  explicit operator bool() const { return true; }\n  S &operator=(const S &o) { return *this; }\n};\nS::operator int() const { return 0; }\n');
    expect(kq(symbols)).toEqual(['struct:S', 'method:S::operator bool', 'method:S::operator=', 'method:S::operator int']);
  });

  it('a friend function defined in a class is a function of the enclosing namespace', () => {
    const { symbols } = parsed('namespace n { struct S { friend bool operator==(S a, S b) { return true; } }; }\n');
    expect(kq(symbols)).toEqual(['namespace:n', 'struct:n::S', 'function:n::operator==']);
  });

  it('keeps an extern "C" block and an inline namespace', () => {
    const { symbols } = parsed('extern "C" { int cfun(void) { return 0; } }\ninline namespace v1 { int z; }\n');
    expect(kq(symbols)).toEqual(['function:cfun', 'namespace:v1', 'variable:v1::z']);
  });
});

describe('C++ spec · templates (AC 1)', () => {
  it('the templated entity is the symbol, once, starting at its template line', () => {
    const { symbols } = parsed('template <class T, class U = int>\nstruct Pair { T a; U b; };\n\ntemplate <typename T>\nT id(T v) { return v; }\n\ntemplate <class T> using Vec = Pair<T, T>;\ntemplate <class T> class Fwd;\n');
    expect(symbols.map((s) => `${s.kind}:${s.qualifiedName}@${s.startLine}`)).toEqual(['struct:Pair@1', 'field:Pair::a@2', 'field:Pair::b@2', 'function:id@4', 'typedef:Vec@7']);
  });

  it('a member template is a method of its class', () => {
    const { symbols } = parsed('struct S { template <class U> U get() { return U(); } };\n');
    expect(kq(symbols)).toEqual(['struct:S', 'method:S::get']);
  });

  it('a doc comment above the template line documents the templated entity', () => {
    const s = byQn(parsed('/** Identity. */\ntemplate <typename T>\nT id(T v) { return v; }\n').symbols);
    expect(s.id.hasDoc).toBe(true);
  });
});

describe('C++ spec · functions and lambdas (AC 3)', () => {
  it('counts inline methods in class bodies as methods with metrics', () => {
    const s = byQn(parsed('class C {\n public:\n  int m(int a) { if (a) { return 1; } return 0; }\n};\n').symbols);
    expect(s['C::m'].kind).toBe('method');
    expect(s['C::m'].metrics.cognitive).toBe(1);
  });

  it('counts a lambda assigned to a named variable as a function', () => {
    const { symbols } = parsed('auto add = [](int a, int b) { return a + b; };\nvoid f() { auto local = [&](int x) { return x; }; }\n');
    expect(kq(symbols)).toEqual(['function:add', 'function:f', 'function:f::local']);
    const s = byQn(symbols);
    expect(s.add.metrics.paramCount).toBe(2);
    expect(s['f::local'].metrics).toBeTruthy();
  });

  it('other lambdas belong to their enclosing function and add nesting', () => {
    expect(cognitiveOf('run([&] { if (a) { b++; } });\nreturn 0;')).toBe(2);
    expect(cognitiveOf('auto g = [&] { if (a) { b++; } };\nreturn 0;')).toBe(2);
  });

  it('skips deleted and defaulted functions with no body', () => {
    const { symbols } = parsed('struct S {\n  S() = default;\n  S(const S &) = delete;\n  ~S() {}\n};\n');
    expect(kq(symbols)).toEqual(['struct:S', 'method:S::~S']);
  });
});

describe('C++ spec · cognitive complexity (AC 4)', () => {
  it('keeps the C rules', () => {
    expect(cognitiveOf('if (a) { return 1; } else if (b) { return 2; } else { return 3; }')).toBe(3);
    expect(cognitiveOf('switch (a) { case 1: return 1; default: return 0; }')).toBe(1);
    expect(cognitiveOf('for (;;) { while (a) { a--; } }')).toBe(3);
    expect(cognitiveOf('return a && b || c;')).toBe(2);
    expect(cognitiveOf('#ifdef X\n  a++;\n#endif\n  return a ? b : c;')).toBe(1);
  });

  it('range-for +1 + nesting', () => {
    expect(cognitiveOf('for (int x : v) { a += x; }\nreturn a;', 'int a, const std::vector<int> &v')).toBe(1);
    expect(cognitiveOf('if (a) { for (int x : v) { a += x; } }\nreturn a;', 'int a, const std::vector<int> &v')).toBe(3);
  });

  it('catch +1 + nesting; try adds nothing', () => {
    expect(cognitiveOf('try { a++; } catch (...) { }\nreturn a;')).toBe(1);
    expect(cognitiveOf('try { a++; } catch (const E &e) { if (b) { a--; } } catch (...) { }\nreturn a;')).toBe(4);
    expect(cognitiveOf('while (a) { try { a--; } catch (...) { } }\nreturn a;')).toBe(3);
  });

  it('golden sample.cpp', () => {
    const { symbols } = parsed(read('sample.cpp'));
    const [byPtr, byString] = symbols.filter((s) => s.qualifiedName === 'net::http::Client::send');
    expect(byPtr.metrics.cognitive).toBe(3); // for +1, if +2
    // range-for +1, if +2, recursive send(...) +1, catch +1, if +2, catch (...) +1
    expect(byString.metrics.cognitive).toBe(8);
    const s = byQn(symbols);
    // for +1, the unnamed lambda nests the ternary: +1 + 2; the named lambda adds nothing
    expect(s.scaled.metrics.cognitive).toBe(4);
    expect(s.scaled.metrics.maxNesting).toBe(2);
    expect(s['scaled::twice'].metrics.cognitive).toBe(0);
    expect(s.square.metrics.cognitive).toBe(1);
    expect(s['net::http::Client::operator=='].metrics.cognitive).toBe(0);
  });
});

describe('C++ spec · is_exported (AC 5)', () => {
  it('anonymous namespace members are not exported, at any depth', () => {
    const s = byQn(parsed('namespace { int f() { return 0; } class H { public: void m() {} }; }\nnamespace outer { namespace { int g = 1; } }\n').symbols);
    expect(s.f.isExported).toBe(false);
    expect(s.H.isExported).toBe(false);
    expect(s['H::m'].isExported).toBe(false);
    expect(s['outer::g'].isExported).toBe(false);
  });

  it('follows C linkage at namespace scope: static and const variables are internal', () => {
    const s = byQn(parsed('int pub() { return 0; }\nstatic int priv() { return 0; }\nint g;\nstatic int h;\nconst int k = 1;\nconstexpr int ce = 2;\nconst char *p = "x";\nextern const int ek = 3;\n').symbols);
    expect(s.pub.isExported).toBe(true);
    expect(s.priv.isExported).toBe(false);
    expect(s.g.isExported).toBe(true);
    expect(s.h.isExported).toBe(false);
    expect(s.k.isExported).toBe(false);
    expect(s.ce.isExported).toBe(false);
    expect(s.p.isExported).toBe(true); // a pointer to const is not itself const
    expect(s.ek.isExported).toBe(true);
  });

  it('class members follow public / protected / private, struct defaulting to public and class to private', () => {
    const s = byQn(parsed('class C {\n  void a() {}\n public:\n  void b() {}\n protected:\n  void c() {}\n};\nstruct S {\n  void d() {}\n private:\n  void e() {}\n};\nunion U { int f() { return 0; } };\n').symbols);
    expect(s['C::a'].isExported).toBe(false);
    expect(s['C::b'].isExported).toBe(true);
    expect(s['C::c'].isExported).toBe(false);
    expect(s['S::d'].isExported).toBe(true);
    expect(s['S::e'].isExported).toBe(false);
    expect(s['U::f'].isExported).toBe(true);
  });

  it('a public member of a private nested class is not exported', () => {
    const s = byQn(parsed('class O {\n  struct In { void m() {} };\n};\n').symbols);
    expect(s['O::In'].isExported).toBe(false);
    expect(s['O::In::m'].isExported).toBe(false);
  });
});

describe('C++ spec · documentation', () => {
  it('a doc on the in-class declaration counts for the out-of-line definition in the same file', () => {
    const s = byQn(parsed('class K {\n public:\n  /** Doc. */\n  void a();\n  void b();\n};\nvoid K::a() {}\nvoid K::b() {}\n').symbols);
    expect(s['K::a'].hasDoc).toBe(true);
    expect(s['K::b'].hasDoc).toBe(false);
  });

  it('a doc on the paired header declaration counts for the definition in the source file', () => {
    const header = '#pragma once\nnamespace net {\nclass Client {\n public:\n  /// Sends.\n  void send(int x);\n  void close();\n};\n/** Free. */\nint helper(int a);\n}\n';
    const source = '#include "client.h"\nnamespace net {\nvoid Client::send(int x) {}\nvoid Client::close() {}\nint helper(int a) { return a; }\n}\n';
    for (const headerPath of ['src/client.h', 'include/client.h']) {
      const r = parseSource({ language: 'cpp', text: source, grammars, paths: ['src/client.cpp'], readFile: (p) => (p === headerPath ? header : null) });
      expect(r.status).toBe('parsed');
      const s = byQn(r.symbols);
      expect(s['net::Client::send'].hasDoc, headerPath).toBe(true);
      expect(s['net::Client::close'].hasDoc, headerPath).toBe(false);
      expect(s['net::helper'].hasDoc, headerPath).toBe(true);
    }
  });

  it('pairs x.cpp with x.h, x.hpp, x.hh and x.hxx', () => {
    expect(EXTRACTORS.cpp.pairedHeaders('src/client.cpp')).toEqual(expect.arrayContaining(['src/client.h', 'src/client.hpp', 'include/client.h', 'include/client.hpp', 'src/client.hh', 'src/client.hxx']));
    expect(EXTRACTORS.cpp.pairedHeaders('src/client.hpp')).toEqual([]);
  });
});

describe('C++ spec · NFR-083 fixtures (AC 6)', () => {
  it('parses raw strings with braces and quotes in them cleanly', () => {
    const r = parse(read('sample.cpp'));
    expect(r.error).toBeNull();
    const r2 = parsed('const char *q = R"x(})"{ )x";\nint after() { return 1; }\n');
    expect(r2.error).toBeNull();
    expect(kq(r2.symbols)).toEqual(['variable:q', 'function:after']);
  });

  it('parses one .h both as C and as C++ with the same definitions', () => {
    const text = read('shared.h');
    const asC = extractSource({ language: 'c', text, grammars });
    const asCpp = extractSource({ language: 'cpp', text, grammars });
    expect(asC.status).toBe('parsed');
    expect(asCpp.status).toBe('parsed');
    expect(asC.error).toBeNull();
    expect(asCpp.error).toBeNull();
    const expected = [
      { kind: 'macro', qualifiedName: 'SQUARE', isExported: false, hasDoc: false, startLine: 5 },
      { kind: 'struct', qualifiedName: 'vec2', isExported: false, hasDoc: true, startLine: 8 },
      { kind: 'field', qualifiedName: 'x', isExported: false, hasDoc: false, startLine: 9 }, // CCPP-006
      { kind: 'field', qualifiedName: 'y', isExported: false, hasDoc: false, startLine: 10 },
      { kind: 'typedef', qualifiedName: 'vec2_t', isExported: false, hasDoc: false, startLine: 13 },
      { kind: 'function', qualifiedName: 'vec2_dot', isExported: false, hasDoc: false, startLine: 18 },
      { kind: 'variable', qualifiedName: 'vec2_default_scale', isExported: true, hasDoc: false, startLine: 23 },
    ];
    expect(asC.symbols.map(brief)).toEqual(expected);
    // C++ gives a struct external linkage (C tags have none), and so its public
    // fields are exported, qualified under it; everything else is the same.
    expect(asCpp.symbols.map(brief)).toEqual(
      expected.map((e) => (e.kind === 'struct' ? { ...e, isExported: true } : e.kind === 'field' ? { ...e, qualifiedName: `vec2::${e.qualifiedName}`, isExported: true } : e)),
    );
    const metricsOf = (r) => r.symbols.filter((s) => s.metrics).map((s) => [s.name, s.metrics.paramCount, s.metrics.cognitive]);
    expect(metricsOf(asCpp)).toEqual(metricsOf(asC));
  });

  it('keeps clean definitions of a file with macro-induced ERROR nodes (D2)', () => {
    const r = parse('class C {\n Q_OBJECT\n public:\n  void ok() {}\n};\n#ifdef A\nvoid f() {\n#else\nvoid f(int) {\n#endif\n}\nint last() { return 1; }\n');
    expect(r.status).toBe('parsed');
    expect(kq(r.symbols)).toEqual(expect.arrayContaining(['function:last']));
  });
});
