// Guards the vendored tree-sitter grammars (resources/grammars/): every grammar
// in the manifest must load in the installed web-tree-sitter and parse a sample
// without errors. Fails on ABI drift after upgrading web-tree-sitter or a grammar.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Parser, Language } from 'web-tree-sitter';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../resources/grammars');
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'grammars.json'), 'utf8'));

const SAMPLES = {
  javascript: 'function f(a) { return a + 1 }',
  typescript: 'function f(a: number): number { return a }',
  tsx: 'const x = <div className="a" />;',
  python: 'def f(a):\n    return a\n',
  java: 'class A { int f() { return 1; } }',
  c_sharp: 'class A { int F() { return 1; } }',
  go: 'package m\n\nfunc f() int { return 1 }\n',
  rust: 'fn f() -> i32 { 1 }',
  sql: 'SELECT a, count(*) FROM t JOIN u ON t.id = u.tid WHERE a > 1 GROUP BY a;',
  ruby: 'module M\n  class A < B\n    def f(a, b = 1)\n      a.map { |x| x + b }\n    end\n  end\nend\n',
  yaml: 'services:\n  web:\n    image: nginx\n    ports: ["80:80"]\n---\nkind: Service\n',
  c:
    '#include <stdio.h>\n\nstruct point { int x, y; };\ntypedef int (*cmp_fn)(const void *, const void *);\n\n' +
    'static int f(int a) {\n  if (a > 0 && a < 10) return 1;\n  return 0;\n}\n',
  cpp:
    'namespace net::http {\ntemplate <typename T = int>\nclass Client : public Base {\n public:\n  Client() = default;\n' +
    '  ~Client() {}\n  bool operator==(const Client &o) const { return true; }\n' +
    '  int send(T x) { auto f = [](int y) { return y; }; return f(x); }\n};\n}\n' +
    'void net::http::Client::run() { const char *s = R"(raw)"; }\n',
};

describe('vendored tree-sitter grammars', () => {
  beforeAll(async () => {
    await Parser.init();
  });

  it('covers every language named in the architecture', () => {
    expect(Object.keys(manifest.grammars).sort()).toEqual(Object.keys(SAMPLES).sort());
  });

  // C and C++ (CCPP-001, epic 53): vendored with source, version, sha256 and licence.
  it.each([
    ['c', 'tree-sitter-c'],
    ['cpp', 'tree-sitter-cpp'],
  ])('records source, version, sha256 and licence for %s', (lang, pkg) => {
    const entry = manifest.grammars[lang];
    expect(entry).toBeDefined();
    expect(entry.file).toBe(`${pkg}.wasm`);
    expect(entry.source).toMatch(new RegExp(`${pkg}@\\d+\\.\\d+\\.\\d+`));
    expect(entry.license).toBe('MIT');
    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.existsSync(path.join(DIR, 'licenses', `${pkg}.LICENSE`))).toBe(true);
  });

  it('keeps the C and C++ grammar packages out of package.json and does not use tree-sitter-wasms', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(DIR, '../../package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
    for (const name of ['tree-sitter-c', 'tree-sitter-cpp', 'tree-sitter-wasms']) expect(deps[name]).toBeUndefined();
    const script = fs.readFileSync(path.resolve(DIR, '../../scripts/vendor-grammars.mjs'), 'utf8');
    expect(script).toMatch(/pkg: 'tree-sitter-c'/);
    expect(script).toMatch(/pkg: 'tree-sitter-cpp'/);
    expect(script).not.toMatch(/['"]tree-sitter-wasms/);
  });

  for (const [lang, entry] of Object.entries(manifest.grammars)) {
    it(`loads and parses ${lang}`, async () => {
      const language = await Language.load(fs.readFileSync(path.join(DIR, entry.file)));
      const parser = new Parser();
      parser.setLanguage(language);
      const tree = parser.parse(SAMPLES[lang]);
      expect(tree.rootNode.hasError).toBe(false);
      parser.delete();
    });
  }
});
