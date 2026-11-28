// Likely dead code (CQUAL-003, FR-044): detectDeadCode over an in-memory
// fixture repo (files, raw_symbol-shaped symbols and resolved imports), one
// group per reason, plus the possible-dynamic-use flag and the entry-point,
// config, test, generated and vendored exclusions.
import { describe, it, expect } from 'vitest';
import { DEAD_CODE_REASONS, classifyEntryPoint, detectDeadCode, packageEntryPoints } from '../../../../src/worker/transform/deadCode.js';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';

let nextId = 1;

/** A raw_symbol-shaped record. Top-level, exported function unless told otherwise. */
function sym(path, name, opts = {}) {
  return {
    id: nextId++,
    path,
    kind: opts.kind ?? 'function',
    name,
    qualifiedName: opts.qualifiedName ?? name,
    parentId: opts.parentId ?? null,
    isExported: opts.isExported === undefined ? 1 : opts.isExported ? 1 : 0,
    startLine: opts.startLine ?? 1,
    visibility: opts.visibility ?? null,
  };
}

/** One resolved import (what resolveImportEdges' `resolutions` carry). */
const res = (fromPath, toPath, importedNames, kind = 'static', specifier = toPath) => ({ fromPath, toPath, kind, importedNames, specifier });

const file = (path, content = '', extra = {}) => ({ path, language: extra.language ?? langOf(path), content, isGenerated: extra.isGenerated ? 1 : 0 });
function langOf(p) {
  const ext = p.slice(p.lastIndexOf('.'));
  return { '.js': 'javascript', '.jsx': 'javascript', '.ts': 'typescript', '.tsx': 'tsx', '.py': 'python', '.go': 'go', '.rs': 'rust', '.java': 'java', '.cs': 'c_sharp', '.rb': 'ruby', '.sql': 'sql', '.md': 'markdown', '.json': 'json' }[ext] ?? null;
}

/** Runs detectDeadCode; `readText` serves package.json contents from `manifests`. */
function detect({ files, symbols = [], resolutions = [], manifests = {} }) {
  const paths = [...files.map((f) => f.path), ...Object.keys(manifests)];
  return detectDeadCode({
    files,
    symbols,
    resolutions,
    paths,
    readText: (p) => manifests[p] ?? files.find((f) => f.path === p)?.content ?? null,
  });
}

const byReason = (findings, reason) => findings.filter((f) => f.reason === reason);
const names = (findings, symbols) => findings.map((f) => symbols.find((s) => s.id === f.symbolId)?.name ?? null);

describe('detectDeadCode: unreferenced_export', () => {
  it('records exports never named by any resolved import, with the symbol id and flag 0', () => {
    const files = [file('src/a.js', 'export function a() {}\nexport function b() {}\n'), file('src/c.js', "import { a } from './a';\na();\n")];
    const symbols = [sym('src/a.js', 'a'), sym('src/a.js', 'b')];
    const out = byReason(detect({ files, symbols, resolutions: [res('src/c.js', 'src/a.js', ['a'])] }), 'unreferenced_export');
    expect(out).toEqual([{ path: 'src/a.js', symbolId: symbols[1].id, reason: 'unreferenced_export', possibleDynamicUse: 0 }]);
  });

  it('flags possible dynamic use when the file is reached by a dynamic import or require', () => {
    const files = [
      file('src/lazy.js', 'export function load() {}\n'),
      file('src/cjs.js', 'module.exports.one = 1;\nexport function two() {}\n'),
      file('src/c.js', "const l = () => import('./lazy');\nconst m = require('./cjs');\n"),
    ];
    const symbols = [sym('src/lazy.js', 'load'), sym('src/cjs.js', 'two')];
    const out = byReason(
      detect({ files, symbols, resolutions: [res('src/c.js', 'src/lazy.js', null, 'dynamic'), res('src/c.js', 'src/cjs.js', null, 'require')] }),
      'unreferenced_export',
    );
    expect(out.map((f) => [f.path, f.possibleDynamicUse])).toEqual([
      ['src/cjs.js', 1],
      ['src/lazy.js', 1],
    ]);
  });

  it('follows `export *` barrels: names imported through the barrel are referenced, the rest are flagged', () => {
    const files = [
      file('src/x.js', 'export function a() {}\nexport function z() {}\n'),
      file('src/barrel.js', "export * from './x';\n"),
      file('src/c.js', "import { a } from './barrel';\na();\n"),
    ];
    const symbols = [sym('src/x.js', 'a'), sym('src/x.js', 'z')];
    const out = byReason(
      detect({ files, symbols, resolutions: [res('src/barrel.js', 'src/x.js', null, 'static', './x'), res('src/c.js', 'src/barrel.js', ['a'])] }),
      'unreferenced_export',
    );
    expect(names(out, symbols)).toEqual(['z']);
    expect(out[0].possibleDynamicUse).toBe(1);
  });

  it('follows `export type *` barrels too (TypeScript 5.0, DEADC-014): a type imported through the barrel is referenced', () => {
    const files = [
      file('src/types.ts', 'export interface Opts {\n  url: string;\n}\nexport interface Unused {\n  n: number;\n}\n'),
      file('src/index.ts', "export type * from './types';\n"),
      file('src/c.ts', "import { type Opts } from './index';\nconst o: Opts = { url: '' };\n"),
    ];
    const symbols = [sym('src/types.ts', 'Opts', { kind: 'interface' }), sym('src/types.ts', 'Unused', { kind: 'interface', startLine: 4 })];
    const out = byReason(
      detect({ files, symbols, resolutions: [res('src/index.ts', 'src/types.ts', null, 'type_only', './types'), res('src/c.ts', 'src/index.ts', ['Opts'])] }),
      'unreferenced_export',
    );
    expect(names(out, symbols)).toEqual(['Unused']);
  });

  it('checks the importing file’s identifiers for whole-module imports and flags what it cannot see', () => {
    const files = [
      file('src/util.js', 'export function one() {}\nexport function two() {}\nexport function three() {}\n'),
      file('src/c.js', "import * as ns from './util';\nns.one();\n// ns.two() mentioned in a comment only\nconst s = 'three';\n"),
    ];
    const symbols = [sym('src/util.js', 'one'), sym('src/util.js', 'two'), sym('src/util.js', 'three')];
    const out = byReason(detect({ files, symbols, resolutions: [res('src/c.js', 'src/util.js', null)] }), 'unreferenced_export');
    expect(names(out, symbols)).toEqual(['two', 'three']); // symbol id order
    expect(out.every((f) => f.possibleDynamicUse === 1)).toBe(true);
  });

  it('treats a Python `from . import mod` (the module’s own name) as a whole-module import of that file', () => {
    const files = [
      file('pkg/__init__.py', ''),
      file('pkg/one.py', 'def f():\n    return 1\n\ndef g():\n    return 2\n'),
      file('pkg/two.py', 'from . import one\n\ndef run():\n    return one.f()\n'),
    ];
    const symbols = [sym('pkg/one.py', 'f'), sym('pkg/one.py', 'g'), sym('pkg/two.py', 'run')];
    const out = byReason(detect({ files, symbols, resolutions: [res('pkg/two.py', 'pkg/one.py', ['one'], 'static', '.')] }), 'unreferenced_export');
    expect(out.map((f) => [f.path, names([f], symbols)[0], f.possibleDynamicUse])).toEqual([
      ['pkg/one.py', 'g', 1],
      ['pkg/two.py', 'run', 0],
    ]);
  });

  it('matches a default import to the declared default export', () => {
    const files = [file('src/d.js', 'export default function foo() {}\nexport function bar() {}\n'), file('src/c.js', "import foo from './d';\nfoo();\n")];
    const symbols = [sym('src/d.js', 'foo'), sym('src/d.js', 'bar')];
    const out = byReason(detect({ files, symbols, resolutions: [res('src/c.js', 'src/d.js', ['default'])] }), 'unreferenced_export');
    expect(names(out, symbols)).toEqual(['bar']);
  });

  it('lets Go, Java and C# files reference a sibling file’s exports without an import', () => {
    const files = [
      file('pkg/a.go', 'package pkg\n\nfunc Helper() int { return 1 }\n\nfunc Unused() int { return 2 }\n'),
      file('pkg/b.go', 'package pkg\n\nfunc use() int { return Helper() }\n'),
    ];
    const symbols = [sym('pkg/a.go', 'Helper'), sym('pkg/a.go', 'Unused'), sym('pkg/b.go', 'use', { isExported: false })];
    const out = byReason(detect({ files, symbols }), 'unreferenced_export');
    expect(out).toEqual([{ path: 'pkg/a.go', symbolId: symbols[1].id, reason: 'unreferenced_export', possibleDynamicUse: 0 }]);
  });

  it('skips the public API of package.json entry files, methods, nested symbols, namespaces and Python module variables', () => {
    const files = [
      file('src/index.js', 'export function api() {}\n'),
      file('src/k.ts', 'export class K { run() {} }\nexport namespace N { export const n = 1; }\n'),
      file('lib/m.py', 'x = 1\n\ndef f():\n    pass\n'),
      file('db/q.sql', 'CREATE TABLE t (id INTEGER);\n'),
    ];
    const k = sym('src/k.ts', 'K', { kind: 'class' });
    const n = sym('src/k.ts', 'N', { kind: 'module' });
    const symbols = [
      sym('src/index.js', 'api'),
      k,
      sym('src/k.ts', 'run', { kind: 'method', parentId: k.id, qualifiedName: 'K.run' }),
      n,
      sym('src/k.ts', 'n', { kind: 'variable', parentId: n.id, qualifiedName: 'N.n' }),
      sym('lib/m.py', 'x', { kind: 'variable' }),
      sym('lib/m.py', 'f'),
      sym('db/q.sql', 't', { kind: 'table' }),
    ];
    const out = byReason(detect({ files, symbols, manifests: { 'package.json': JSON.stringify({ main: 'src/index.js' }) } }), 'unreferenced_export');
    expect(out.map((f) => [f.path, names([f], symbols)[0]])).toEqual([
      ['lib/m.py', 'f'],
      ['src/k.ts', 'K'],
    ]);
  });
});

describe('detectDeadCode: same-file use (DEADC-004)', () => {
  it('does not report an export its own file uses; an export named only at its declaration is reported', () => {
    const files = [
      file('src/util.js', 'export function helper(x) {\n  return x + 1;\n}\nexport function run(x) {\n  return helper(x) * 2;\n}\nexport function lonely() {}\n'),
      file('src/c.js', "import { run } from './util';\nrun(1);\n"),
    ];
    const symbols = [sym('src/util.js', 'helper'), sym('src/util.js', 'run'), sym('src/util.js', 'lonely')];
    const out = byReason(detect({ files, symbols, resolutions: [res('src/c.js', 'src/util.js', ['run'])] }), 'unreferenced_export');
    expect(names(out, symbols)).toEqual(['lonely']);
  });

  it('counts the same-file use on code only: comments and strings do not count', () => {
    const files = [file('src/a.js', "export function a() {}\n// a() is called somewhere\nconst s = 'a';\n")];
    const symbols = [sym('src/a.js', 'a')];
    expect(names(byReason(detect({ files, symbols }), 'unreferenced_export'), symbols)).toEqual(['a']);
  });

  it('does not count export lists, export default, module.exports and exports.x assignments as uses', () => {
    const files = [
      file(
        'src/m.js',
        [
          'export function a() {}',
          'export function b() {}',
          'export const c = 1;',
          'export function d() {}',
          'export function e() {}',
          'export function f() {}',
          'export function g() {}',
          'export { a, b as bee };',
          'export default c;',
          'module.exports = { d, eff: f };',
          'exports.e = e;',
          'module.exports.g = g;',
          '',
        ].join('\n'),
      ),
    ];
    const symbols = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => sym('src/m.js', n, { kind: n === 'c' ? 'variable' : 'function' }));
    expect(names(byReason(detect({ files, symbols }), 'unreferenced_export'), symbols)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  it('still counts a real use inside a module.exports object', () => {
    const files = [file('src/m.js', 'export function wrap(x) {\n  return x;\n}\nmodule.exports = { run: () => wrap(1) };\n')];
    const symbols = [sym('src/m.js', 'wrap')];
    expect(byReason(detect({ files, symbols }), 'unreferenced_export')).toEqual([]);
  });

  it('does not count Python __all__ entries as uses, but does count a call', () => {
    const files = [file('lib/p.py', "__all__ = ['f', g.__name__]\n\ndef f():\n    return 1\n\ndef g():\n    return 2\n\ndef h():\n    return k()\n\ndef k():\n    return 3\n")];
    const symbols = ['f', 'g', 'h', 'k'].map((n) => sym('lib/p.py', n));
    expect(names(byReason(detect({ files, symbols }), 'unreferenced_export'), symbols)).toEqual(['f', 'g', 'h']);
  });

  it('does not count another declaration of the same name (a Java constructor) as a use', () => {
    const files = [file('pkg/Foo.java', 'package pkg;\n\npublic class Foo {\n  public Foo() {}\n}\n')];
    const foo = sym('pkg/Foo.java', 'Foo', { kind: 'class' });
    const symbols = [foo, sym('pkg/Foo.java', 'Foo', { kind: 'method', parentId: foo.id, qualifiedName: 'Foo.Foo' })];
    expect(names(byReason(detect({ files, symbols }), 'unreferenced_export'), symbols)).toEqual(['Foo']);
  });
});

describe('detectDeadCode: unimported_file', () => {
  it('records source files with no inbound import edge, with a NULL symbol and flag 0', () => {
    const files = [file('src/a.js', 'export const a = 1;\n'), file('src/orphan.js', 'export const o = 1;\n'), file('src/c.js', "import { a } from './a';\n")];
    const out = byReason(detect({ files, resolutions: [res('src/c.js', 'src/a.js', ['a'])] }), 'unimported_file');
    expect(out).toEqual([
      { path: 'src/c.js', symbolId: null, reason: 'unimported_file', possibleDynamicUse: 0 },
      { path: 'src/orphan.js', symbolId: null, reason: 'unimported_file', possibleDynamicUse: 0 },
    ]);
  });

  it('excludes test files, entry points, framework conventions, config files and declaration files', () => {
    const files = [
      file('tests/a.test.js'),
      file('src/__tests__/b.js'),
      file('src/index.js'),
      file('src/main.ts'),
      file('src/server.js'),
      file('src/cli.js'),
      file('cmd/tool/run.go', 'package tool\n'),
      file('internal/worker.go', 'package main\n\nfunc main() {}\n'),
      file('pages/about.jsx'),
      file('app/dashboard/page.tsx'),
      file('src/routes/+page.js'),
      file('src/middleware.ts'),
      file('manage.py'),
      file('site/wsgi.py'),
      file('shop/migrations/0001_initial.py'),
      file('scripts/build.js'),
      file('vite.config.js'),
      file('.eslintrc.js'),
      file('src/types.d.ts'),
      file('lib/__init__.py'),
      file('lib/__main__.py'),
      file('src/lib.rs'),
      file('src/bin/tool.rs'),
      file('build.rs'),
      file('src/Program.cs'),
      file('src/Startup.cs'),
      file('src/MainWindow.xaml.cs'),
      file('src/main/java/com/x/ShopApplication.java'),
      file('src/main/java/com/x/package-info.java'),
      file('src/stories/Button.stories.tsx'),
      file('src/__mocks__/fs.js'),
      file('README.md', '# hi\n'),
      file('data.json', '{}'),
      file('db/schema.sql', 'CREATE TABLE t (id INTEGER);\n'),
      file('src/plain.js', 'export const p = 1;\n'),
    ];
    const out = byReason(detect({ files }), 'unimported_file');
    expect(out.map((f) => f.path)).toEqual(['src/plain.js']);
  });

  it('excludes files named by package.json main, module, bin and exports (string or object), resolving extensions and index files', () => {
    const manifests = {
      'package.json': JSON.stringify({ main: 'lib/entry', module: './lib/esm.mjs', bin: { tool: './bin-src/tool.js' }, exports: { '.': './lib/public.js', './sub': { import: './lib/sub' } } }),
      'packages/cli/package.json': JSON.stringify({ bin: 'run.js' }),
    };
    const files = [
      file('lib/entry.js'),
      file('lib/esm.mjs'),
      file('bin-src/tool.js'),
      file('lib/public.js'),
      file('lib/sub/index.js'),
      file('packages/cli/run.js'),
      file('lib/other.js', 'export const x = 1;\n'),
    ];
    expect([...packageEntryPoints({ paths: [...files.map((f) => f.path), ...Object.keys(manifests)], readText: (p) => manifests[p] ?? null })].sort()).toEqual([
      'bin-src/tool.js',
      'lib/entry.js',
      'lib/esm.mjs',
      'lib/public.js',
      'lib/sub/index.js',
      'packages/cli/run.js',
    ]);
    const out = byReason(detect({ files, manifests }), 'unimported_file');
    expect(out.map((f) => f.path)).toEqual(['lib/other.js']);
  });

  it('names the convention that makes a path an entry point', () => {
    expect(classifyEntryPoint('src/index.js', {})).toBe('index/main file');
    expect(classifyEntryPoint('pages/a.jsx', {})).toMatch(/route/);
    expect(classifyEntryPoint('x/main.go', { content: 'package main\n' })).toBe('index/main file');
    expect(classifyEntryPoint('x/tool.go', { content: 'package main\n' })).toMatch(/Go/);
    expect(classifyEntryPoint('jest.config.js', {})).toBe('config file');
    expect(classifyEntryPoint('src/a.js', {})).toBeNull();
  });
});

describe('detectDeadCode: unused_private', () => {
  it('records private functions whose name appears nowhere else in their file (comments and strings do not count)', () => {
    const content = ['function helper() {}', 'function used() {}', 'function inText() {}', 'used();', '// helper() is not a use', "const s = 'inText';", ''].join('\n');
    const files = [file('src/index.js', content)];
    const symbols = [
      sym('src/index.js', 'helper', { isExported: false }),
      sym('src/index.js', 'used', { isExported: false, startLine: 2 }),
      sym('src/index.js', 'inText', { isExported: false, startLine: 3 }),
    ];
    const out = byReason(detect({ files, symbols }), 'unused_private');
    expect(out).toEqual([
      { path: 'src/index.js', symbolId: symbols[0].id, reason: 'unused_private', possibleDynamicUse: 0 },
      { path: 'src/index.js', symbolId: symbols[2].id, reason: 'unused_private', possibleDynamicUse: 0 },
    ]);
  });

  it('never reports exported functions, methods, runtime entry names, dunders, Rust test functions or decorated Python functions', () => {
    const files = [
      file('src/index.js', 'export function e() {}\nfunction main() {}\nclass C { helper() {} }\n'),
      file('src/lib.rs', 'fn main() {}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn it_works() {}\n}\n'),
      file('app/__init__.py', '@app.route("/")\ndef _index():\n    pass\n\ndef __dunder__():\n    pass\n\ndef _dead():\n    pass\n'),
    ];
    const c = sym('src/index.js', 'C', { kind: 'class', isExported: false, startLine: 3 });
    const symbols = [
      sym('src/index.js', 'e'),
      sym('src/index.js', 'main', { isExported: false, startLine: 2 }),
      c,
      sym('src/index.js', 'helper', { kind: 'method', isExported: false, parentId: c.id, qualifiedName: 'C.helper', startLine: 3 }),
      sym('src/lib.rs', 'main', { isExported: false }),
      sym('src/lib.rs', 'it_works', { isExported: false, startLine: 5 }),
      sym('app/__init__.py', '_index', { isExported: false, startLine: 2 }),
      sym('app/__init__.py', '__dunder__', { isExported: false, startLine: 5 }),
      sym('app/__init__.py', '_dead', { isExported: false, startLine: 8 }),
    ];
    const out = byReason(detect({ files, symbols }), 'unused_private');
    expect(names(out, symbols)).toEqual(['_dead']);
  });
});

describe('detectDeadCode: test code (DEADC-002)', () => {
  const TEST_PATHS = [
    'tests/helpers.js',
    'src/__tests__/util.js',
    'src/util.test.js',
    'src/util.spec.ts',
    'pkg/util_test.go',
    'tests_py/test_util.py',
    'spec/util.js',
    'tests/fixtures/sample.js',
    'src/__tests__/fixtures/data.js',
  ];

  it('reports no unreferenced_export or unused_private in a path isTestPath accepts', () => {
    const files = TEST_PATHS.map((p) => file(p, 'export function exp() {}\nfunction priv() {}\n'));
    const symbols = TEST_PATHS.flatMap((p) => [sym(p, 'exp'), sym(p, 'priv', { isExported: false, startLine: 2 })]);
    const out = detect({ files, symbols }).filter((f) => f.reason === 'unreferenced_export' || f.reason === 'unused_private');
    expect(out).toEqual([]);
  });

  it('still reports the same code outside a test path', () => {
    const files = [file('src/util.js', 'export function exp() {}\nfunction priv() {}\n')];
    const symbols = [sym('src/util.js', 'exp'), sym('src/util.js', 'priv', { isExported: false, startLine: 2 })];
    const out = detect({ files, symbols }).filter((f) => f.reason !== 'unimported_file');
    expect(names(out, symbols)).toEqual(['exp', 'priv']);
  });

  it('reports no unused_private inside a Rust #[cfg(test)] mod tests block, but does outside it', () => {
    const content = [
      'fn dead() {}', // 1
      '', // 2
      '#[cfg(test)]', // 3
      'mod tests {', // 4
      '    use super::*;', // 5
      '', // 6
      '    fn setup() -> u32 {', // 7
      '        1', // 8
      '    }', // 9
      '', // 10
      '    mod nested {', // 11
      '        fn deep() {}', // 12
      '    }', // 13
      '}', // 14
      '', // 15
      'mod other {', // 16
      '    fn also_dead() {}', // 17
      '}', // 18
      '',
    ].join('\n');
    const files = [file('src/engine.rs', content)];
    const tests = sym('src/engine.rs', 'tests', { kind: 'module', isExported: false, startLine: 4 });
    const nested = sym('src/engine.rs', 'nested', { kind: 'module', isExported: false, startLine: 11, parentId: tests.id });
    const other = sym('src/engine.rs', 'other', { kind: 'module', isExported: false, startLine: 16 });
    const symbols = [
      sym('src/engine.rs', 'dead', { isExported: false, startLine: 1 }),
      tests,
      sym('src/engine.rs', 'setup', { isExported: false, startLine: 7, parentId: tests.id }),
      nested,
      sym('src/engine.rs', 'deep', { isExported: false, startLine: 12, parentId: nested.id }),
      other,
      sym('src/engine.rs', 'also_dead', { isExported: false, startLine: 17, parentId: other.id }),
    ];
    const out = byReason(detect({ files, symbols }), 'unused_private');
    expect(names(out, symbols)).toEqual(['dead', 'also_dead']);
  });

  it('still counts test files as importers of production code', () => {
    const files = [
      file('src/lib.js', 'export function add() {}\nexport function unused() {}\n'),
      file('tests/lib.test.js', "import { add } from '../src/lib.js';\nadd();\n"),
    ];
    const symbols = [sym('src/lib.js', 'add'), sym('src/lib.js', 'unused')];
    const out = detect({ files, symbols, resolutions: [res('tests/lib.test.js', 'src/lib.js', ['add'])] });
    expect(byReason(out, 'unimported_file')).toEqual([]);
    expect(names(byReason(out, 'unreferenced_export'), symbols)).toEqual(['unused']);
  });
});

describe('detectDeadCode: Rust restricted visibility and attribute names (DEADC-006)', () => {
  const manifests = { 'a/Cargo.toml': '[package]\nname = "a"\n', 'b/Cargo.toml': '[package]\nname = "b"\n' };

  it('does not report a pub(crate) / pub(super) function whose name is used in another Rust file of the same crate', () => {
    const files = [
      file('a/src/main.rs', 'mod util;\nfn main() {\n    util::helper();\n    util::nested();\n}\n'),
      file('a/src/util.rs', 'pub(crate) fn helper() {}\npub(super) fn nested() {}\n'),
    ];
    const symbols = [
      sym('a/src/main.rs', 'main', { isExported: false, visibility: 'private', startLine: 2 }),
      sym('a/src/util.rs', 'helper', { isExported: false, visibility: 'package' }),
      sym('a/src/util.rs', 'nested', { isExported: false, visibility: 'package', startLine: 2 }),
    ];
    expect(byReason(detect({ files, symbols, manifests }), 'unused_private')).toEqual([]);
  });

  it('still reports a pub(crate) function used nowhere in its crate (other crates, comments and strings do not count) and a truly unused private fn', () => {
    const files = [
      file('a/src/main.rs', 'mod util;\nfn main() {\n    // only_here() is a comment\n    let s = "only_here";\n    lonely_name();\n}\n'),
      file('a/src/util.rs', 'pub(crate) fn only_here() {}\npub(crate) fn cross_crate() {}\nfn lonely_name() {}\n'),
      file('b/src/lib.rs', 'pub fn api() {\n    cross_crate();\n}\n'),
    ];
    const symbols = [
      sym('a/src/main.rs', 'main', { isExported: false, visibility: 'private', startLine: 2 }),
      sym('a/src/util.rs', 'only_here', { isExported: false, visibility: 'package' }),
      sym('a/src/util.rs', 'cross_crate', { isExported: false, visibility: 'package', startLine: 2 }),
      // Private: a use in another file cannot be a call to it.
      sym('a/src/util.rs', 'lonely_name', { isExported: false, visibility: 'private', startLine: 3 }),
      sym('b/src/lib.rs', 'api', { visibility: 'public' }),
    ];
    const out = byReason(detect({ files, symbols, manifests }), 'unused_private');
    expect(names(out, symbols)).toEqual(['only_here', 'cross_crate', 'lonely_name']);
  });

  it('does not report functions named in string values of #[serde], #[clap] and #[pyo3] attribute keys', () => {
    const content = [
      'use serde::{Deserialize, Serialize};',
      '#[derive(Serialize, Deserialize)]',
      'struct Config {',
      '    #[serde(default = "default_true", skip_serializing_if = "is_false")]',
      '    on: bool,',
      '    #[serde(',
      '        serialize_with = "crate::codec::to_hex",',
      '        deserialize_with = "from_hex"',
      '    )]',
      '    key: Vec<u8>,',
      '    #[serde(with = "Self::as_secs")]',
      '    wait: u64,',
      '    #[clap(value_parser = "parse_port")]',
      '    port: u16,',
      '    #[pyo3(getter = "get_name")]',
      '    name: String,',
      '    #[serde(rename = "renamed_only")]',
      '    other: u8,',
      '}',
      'fn default_true() -> bool { true }',
      'fn is_false(b: &bool) -> bool { !*b }',
      'fn to_hex() {}',
      'fn from_hex() {}',
      'fn as_secs() {}',
      'fn parse_port() {}',
      'fn get_name() {}',
      'fn renamed_only() {}',
      'fn truly_dead() {}',
      '',
    ].join('\n');
    const files = [file('a/src/config.rs', content)];
    const fnNames = ['default_true', 'is_false', 'to_hex', 'from_hex', 'as_secs', 'parse_port', 'get_name', 'renamed_only', 'truly_dead'];
    const symbols = fnNames.map((n, i) => sym('a/src/config.rs', n, { isExported: false, visibility: 'private', startLine: 20 + i }));
    const out = byReason(detect({ files, symbols, manifests }), 'unused_private');
    expect(names(out, symbols)).toEqual(['renamed_only', 'truly_dead']);
  });

  it('counts an attribute name in another file of the crate as a use of a pub(crate) function', () => {
    const files = [
      file('a/src/config.rs', 'struct C {\n    #[serde(default = "crate::defaults::port")]\n    port: u16,\n}\n'),
      file('a/src/defaults.rs', 'pub(crate) fn port() -> u16 {\n    80\n}\n'),
    ];
    const symbols = [sym('a/src/defaults.rs', 'port', { isExported: false, visibility: 'package' })];
    expect(byReason(detect({ files, symbols, manifests }), 'unused_private')).toEqual([]);
  });
});

describe('detectDeadCode: test_only_use (DEADC-003)', () => {
  it('lists test_only_use in DEAD_CODE_REASONS', () => {
    expect(DEAD_CODE_REASONS).toContain('test_only_use');
  });

  it('reports an export whose only named importers are test files as test_only_use, not unreferenced_export', () => {
    const files = [
      file('src/lib.js', 'export function prodUse() {}\nexport function testUse() {}\n'),
      file('src/app.js', "import { prodUse } from './lib.js';\nprodUse();\n"),
      file('tests/lib.test.js', "import { testUse } from '../src/lib.js';\ntestUse();\n"),
    ];
    const symbols = [sym('src/lib.js', 'prodUse'), sym('src/lib.js', 'testUse')];
    const resolutions = [res('src/app.js', 'src/lib.js', ['prodUse']), res('tests/lib.test.js', 'src/lib.js', ['testUse'])];
    const out = detect({ files, symbols, resolutions }).filter((f) => f.path === 'src/lib.js');
    expect(out).toEqual([{ path: 'src/lib.js', symbolId: symbols[1].id, reason: 'test_only_use', possibleDynamicUse: 0 }]);
  });

  it('counts whole-module test importers that use the name, and test importers reached through a * barrel', () => {
    const files = [
      file('src/lib.js', 'export function viaNs() {}\nexport function viaBarrel() {}\nexport function prod() {}\n'),
      file('src/index.js', "export * from './lib.js';\n"),
      file('src/app.js', "import { prod } from './lib.js';\nprod();\n"),
      file('tests/ns.test.js', "import * as lib from '../src/lib.js';\nlib.viaNs();\n"),
      file('tests/barrel.test.js', "import { viaBarrel } from '../src/index.js';\nviaBarrel();\n"),
    ];
    const symbols = [sym('src/lib.js', 'viaNs'), sym('src/lib.js', 'viaBarrel'), sym('src/lib.js', 'prod')];
    const resolutions = [
      res('src/index.js', 'src/lib.js', null, 'static', './lib.js'),
      res('src/app.js', 'src/lib.js', ['prod']),
      res('tests/ns.test.js', 'src/lib.js', null),
      res('tests/barrel.test.js', 'src/index.js', ['viaBarrel']),
    ];
    const out = detect({ files, symbols, resolutions }).filter((f) => f.path === 'src/lib.js');
    expect(out.map((f) => f.reason)).toEqual(['test_only_use', 'test_only_use']);
    expect(names(out, symbols)).toEqual(['viaNs', 'viaBarrel']);
  });

  it('does not report a test-only export that its own file uses', () => {
    const files = [
      file('src/lib.js', 'export function helper() {}\nexport function run() {\n  return helper();\n}\n'),
      file('src/app.js', "import { run } from './lib.js';\nrun();\n"),
      file('tests/lib.test.js', "import { helper } from '../src/lib.js';\nhelper();\n"),
    ];
    const symbols = [sym('src/lib.js', 'helper'), sym('src/lib.js', 'run')];
    const resolutions = [res('src/app.js', 'src/lib.js', ['run']), res('tests/lib.test.js', 'src/lib.js', ['helper'])];
    expect(detect({ files, symbols, resolutions }).filter((f) => f.path === 'src/lib.js')).toEqual([]);
  });

  it('leaves exports any non-test importer reaches alone, even when tests import them too', () => {
    const files = [
      file('src/lib.js', 'export function shared() {}\n'),
      file('src/app.js', "import { shared } from './lib.js';\nshared();\n"),
      file('tests/lib.test.js', "import { shared } from '../src/lib.js';\nshared();\n"),
    ];
    const symbols = [sym('src/lib.js', 'shared')];
    const resolutions = [res('src/app.js', 'src/lib.js', ['shared']), res('tests/lib.test.js', 'src/lib.js', ['shared'])];
    expect(detect({ files, symbols, resolutions }).filter((f) => f.path === 'src/lib.js')).toEqual([]);
  });

  it('reports one file-level test_only_use (symbol id null) for a production file only test files import', () => {
    const files = [
      file('src/helper.js', 'export function a() {}\nexport function b() {}\n'),
      file('tests/a.test.js', "import { a } from '../src/helper.js';\na();\n"),
      file('src/__tests__/b.js', "import { b } from '../helper.js';\nb();\n"),
    ];
    const symbols = [sym('src/helper.js', 'a'), sym('src/helper.js', 'b')];
    const resolutions = [res('tests/a.test.js', 'src/helper.js', ['a']), res('src/__tests__/b.js', 'src/helper.js', ['b'])];
    const out = detect({ files, symbols, resolutions }).filter((f) => f.path === 'src/helper.js');
    expect(out).toEqual([{ path: 'src/helper.js', symbolId: null, reason: 'test_only_use', possibleDynamicUse: 0 }]);
  });

  it('gives no file-level test_only_use when any production file imports the file, nor to an unimported file', () => {
    const files = [
      file('src/helper.js', 'export function a() {}\n'),
      file('src/app.js', "import { a } from './helper.js';\na();\n"),
      file('tests/a.test.js', "import { a } from '../src/helper.js';\na();\n"),
      file('src/orphan.js', 'const x = 1;\n'),
    ];
    const symbols = [sym('src/helper.js', 'a')];
    const resolutions = [res('src/app.js', 'src/helper.js', ['a']), res('tests/a.test.js', 'src/helper.js', ['a'])];
    const out = detect({ files, symbols, resolutions });
    expect(byReason(out, 'test_only_use')).toEqual([]);
    expect(byReason(out, 'unimported_file').map((f) => f.path)).toEqual(['src/app.js', 'src/orphan.js']);
  });
});

describe('detectDeadCode: generated and vendored files', () => {
  it('produces no findings of any reason for generated, vendored or generated-header files', () => {
    const src = 'export function x() {}\nfunction y() {}\n';
    const files = [
      file('dist/g.js', src, { isGenerated: true }),
      file('vendor/v.js', src),
      file('node_modules/m/i.js', src),
      file('src/h.js', `// @generated by tool\n${src}`),
      file('src/real.js', src),
    ];
    const symbols = files.flatMap((f) => [sym(f.path, 'x'), sym(f.path, 'y', { isExported: false, startLine: 2 })]);
    const out = detect({ files, symbols });
    expect(new Set(out.map((f) => f.path))).toEqual(new Set(['src/real.js']));
    expect(out.map((f) => f.reason).sort()).toEqual(['unimported_file', 'unreferenced_export', 'unused_private']);
  });

  it('returns findings sorted by path, reason and symbol id', () => {
    const files = [file('src/b.js', 'export function x() {}\nfunction y() {}\n'), file('src/a.js', 'export function q() {}\n')];
    const symbols = [sym('src/b.js', 'x'), sym('src/b.js', 'y', { isExported: false, startLine: 2 }), sym('src/a.js', 'q')];
    const out = detect({ files, symbols });
    expect(out.map((f) => [f.path, f.reason])).toEqual([
      ['src/a.js', 'unimported_file'],
      ['src/a.js', 'unreferenced_export'],
      ['src/b.js', 'unimported_file'],
      ['src/b.js', 'unreferenced_export'],
      ['src/b.js', 'unused_private'],
    ]);
  });
});

describe('detectDeadCode: Ruby (RUBY-006)', () => {
  /** A Ruby method symbol in class C. */
  const method = (path, name, visibility, startLine, parentId = null) =>
    sym(path, name, { kind: 'method', isExported: visibility === 'public', visibility, startLine, parentId, qualifiedName: `C#${name}` });

  it('reports private methods whose name appears only at their definition; public methods with no caller are not reported', () => {
    const content = [
      'class C', // 1
      '  def run', // 2
      '    tidy', // 3
      '    ready? && save!', // 4
      '  end', // 5
      '  def never_called_public; end', // 6
      '  private', // 7
      '  def tidy; end', // 8
      '  def dead; end', // 9
      '  def ready?; true; end', // 10
      '  def save!; end', // 11
      '  def stale?; end', // 12
      '  def helper; end', // 13
      '  private :helper', // 14
      '  def initialize; end', // 15
      '  def respond_to_missing?(n, p = false) = false', // 16
      '  def in_text; end # in_text is mentioned here', // 17
      'end',
      "LABEL = 'in_text'",
      '',
    ].join('\n');
    const files = [file('lib/app/c.rb', content)];
    const c = sym('lib/app/c.rb', 'C', { kind: 'class' });
    const symbols = [
      c,
      method('lib/app/c.rb', 'run', 'public', 2, c.id),
      method('lib/app/c.rb', 'never_called_public', 'public', 6, c.id),
      method('lib/app/c.rb', 'tidy', 'private', 8, c.id),
      method('lib/app/c.rb', 'dead', 'private', 9, c.id),
      method('lib/app/c.rb', 'ready?', 'private', 10, c.id),
      method('lib/app/c.rb', 'save!', 'private', 11, c.id),
      method('lib/app/c.rb', 'stale?', 'private', 12, c.id),
      method('lib/app/c.rb', 'helper', 'private', 13, c.id),
      method('lib/app/c.rb', 'initialize', 'private', 15, c.id),
      method('lib/app/c.rb', 'respond_to_missing?', 'private', 16, c.id),
      method('lib/app/c.rb', 'in_text', 'private', 17, c.id),
    ];
    const out = byReason(detect({ files, symbols, resolutions: [res('lib/app.rb', 'lib/app/c.rb', null, 'require_relative')] }), 'unused_private');
    expect(names(out, symbols)).toEqual(['dead', 'stale?', 'helper', 'in_text']);
  });

  it('does not report protected methods, top-level functions or constants', () => {
    const files = [file('lib/app/d.rb', 'class D\n  protected\n  def cmp; end\nend\ndef top_level; end\nH = ->(x) { x }\n')];
    const symbols = [
      sym('lib/app/d.rb', 'D', { kind: 'class' }),
      method('lib/app/d.rb', 'cmp', 'protected', 3),
      sym('lib/app/d.rb', 'top_level', { kind: 'function', isExported: false, startLine: 5 }),
      sym('lib/app/d.rb', 'H', { kind: 'function', isExported: false, startLine: 6 }),
    ];
    expect(byReason(detect({ files, symbols }), 'unused_private')).toEqual([]);
  });

  it('reports unimported Ruby files, but not imported ones, tests, executables, gem entry files or Gemfile / Rakefile', () => {
    const files = [
      file('lib/mygem/orphan.rb', 'class Orphan; end\n'),
      file('lib/mygem/used.rb', 'class Used; end\n'),
      file('lib/mygem.rb', "require_relative 'mygem/used'\n"),
      file('spec/used_spec.rb'),
      file('test/test_used.rb'),
      file('bin/console', 'require "mygem"\n', { language: 'ruby' }),
      file('exe/mygem', 'require "mygem"\n', { language: 'ruby' }),
      file('bin/setup.rb'),
      file('Gemfile', "source 'https://rubygems.org'\n", { language: 'ruby' }),
      file('Rakefile', 'task :default\n', { language: 'ruby' }),
      file('lib/tasks/db.rake', 'task :seed\n', { language: 'ruby' }),
      file('mygem.gemspec', 'Gem::Specification.new\n', { language: 'ruby' }),
      file('config.ru', 'run App\n', { language: 'ruby' }),
    ];
    const resolutions = [res('lib/mygem.rb', 'lib/mygem/used.rb', null, 'require_relative', './mygem/used')];
    const out = byReason(detect({ files, resolutions }), 'unimported_file');
    expect(out.map((f) => f.path)).toEqual(['lib/mygem/orphan.rb']);
  });

  it('never reports unreferenced exports for Ruby (dispatch is too dynamic)', () => {
    const files = [file('lib/mygem/a.rb', 'class A\n  def go; end\nend\n')];
    const symbols = [sym('lib/mygem/a.rb', 'A', { kind: 'class' }), method('lib/mygem/a.rb', 'go', 'public', 2)];
    const out = detect({ files, symbols });
    expect(byReason(out, 'unreferenced_export')).toEqual([]);
  });
});

describe('detectDeadCode: workspace packages built to dist/ (DEADC-007)', () => {
  it('maps a package.json entry that is not in the tree to the source entry: source, then dist|build|lib|out → src, then src/index.*', () => {
    const manifests = {
      'a/package.json': JSON.stringify({ main: 'dist/index.cjs', source: './src/main.ts' }),
      'b/package.json': JSON.stringify({ module: './build/esm/core.mjs', types: './build/types/core.d.ts' }),
      'c/package.json': JSON.stringify({ exports: { '.': { require: { types: './lib/index.d.cts', default: './lib/index.cjs' } }, './extra': './out/extra.js' } }),
      'd/package.json': JSON.stringify({ main: 'dist/bundle.min.js' }),
      'e/package.json': JSON.stringify({ main: 'lib/entry.js' }), // committed build: used as is
    };
    const files = [
      file('a/src/main.ts'),
      file('a/src/index.ts'),
      file('b/src/esm/core.ts'),
      file('b/src/types/core.ts'),
      file('c/src/index.ts'),
      file('c/src/extra.tsx'),
      file('d/src/index.js'),
      file('e/lib/entry.js'),
      file('e/src/index.ts'),
    ];
    const paths = [...files.map((f) => f.path), ...Object.keys(manifests)];
    expect([...packageEntryPoints({ paths, readText: (p) => manifests[p] ?? null })].sort()).toEqual([
      'a/src/main.ts',
      'b/src/esm/core.ts',
      'b/src/types/core.ts',
      'c/src/extra.tsx',
      'c/src/index.ts',
      'd/src/index.js',
      'e/lib/entry.js',
    ]);
  });

  it('LibreChat shape: require of a workspace package reaches its src/index.ts export * barrel; used names are not reported, an unused one is', () => {
    // The package folder is not named `api`: an `api` folder is a convention
    // directory, whose exports are not checked (QFP-001, FR-249).
    const contents = {
      'packages/data-provider/package.json': JSON.stringify({ name: '@scope/api', main: 'dist/index.cjs', exports: { '.': { require: { types: './dist/index.d.cts', default: './dist/index.cjs' } } } }),
      'packages/data-provider/src/index.ts': "export * from './client';\nexport * from './format';\n",
      'packages/data-provider/src/client.ts': 'export function createClient(url: string) {\n  return { url };\n}\nexport function unusedHelper() {\n  return 0;\n}\n',
      'packages/lib/package.json': JSON.stringify({ name: '@scope/lib', main: 'dist/lib.cjs' }),
      'packages/lib/src/lib.ts': "export * from './util';\n",
      'packages/lib/src/util.ts': 'export function formatName(n: string) {\n  return n.trim();\n}\n',
      'packages/data-provider/src/format.ts': 'export function formatDate(d: Date) {\n  return d.toISOString();\n}\n',
      'api/server/app.js': "const { createClient, formatDate } = require('@scope/api');\nconst { formatName } = require('@scope/lib');\nconsole.log(createClient(formatName(' u ')), formatDate(new Date()));\n",
    };
    const imports = [
      { path: 'packages/data-provider/src/index.ts', language: 'typescript', specifier: './client', kind: 'static', importedNames: null },
      { path: 'packages/data-provider/src/index.ts', language: 'typescript', specifier: './format', kind: 'static', importedNames: null },
      { path: 'packages/lib/src/lib.ts', language: 'typescript', specifier: './util', kind: 'static', importedNames: null },
      { path: 'api/server/app.js', language: 'javascript', specifier: '@scope/api', kind: 'require', importedNames: null },
      { path: 'api/server/app.js', language: 'javascript', specifier: '@scope/lib', kind: 'require', importedNames: null },
    ];
    const paths = Object.keys(contents);
    const readText = (p) => contents[p] ?? null;
    const { resolutions } = resolveImportEdges({ paths, imports, readText });
    const files = paths.filter((p) => !p.endsWith('.json')).map((p) => file(p, contents[p]));
    const symbols = [
      sym('packages/data-provider/src/client.ts', 'createClient'),
      sym('packages/data-provider/src/client.ts', 'unusedHelper'),
      sym('packages/data-provider/src/format.ts', 'formatDate'),
      sym('packages/lib/src/util.ts', 'formatName'),
    ];
    const out = byReason(detectDeadCode({ files, symbols, resolutions, paths, readText }), 'unreferenced_export');
    expect(out.map((f) => [f.path, names([f], symbols)[0]])).toEqual([['packages/data-provider/src/client.ts', 'unusedHelper']]);
  });
});
