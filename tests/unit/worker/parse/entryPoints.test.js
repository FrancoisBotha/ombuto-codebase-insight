// Program-main entry points (FLOW-001, epic 27 FR-167). parseSource returns
// `entryPoints` { kind, rule, label, handlerSymbolIndex, handlerText, line }
// for Go, Rust, Java, C# and Python, and extractPackageJsonEntryPoints reads
// package.json main / bin / exports and the Electron main entry. Top-level
// code: the Python `__main__` block and `__main__.py` get a synthetic
// `__main__` caller symbol that owns their calls; C# top-level statements
// and package.json entry files are marked for import-level fallback (no
// handler symbol, handler_text `<module>` or the entry file).
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import {
  ENTRY_POINT_RULES,
  MODULE_HANDLER,
  extractPackageJsonEntryPoints,
} from '../../../../src/worker/parse/entryPoints/index.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['go', 'rust', 'java', 'c_sharp', 'python', 'javascript'] });
});

const parse = (language, text, paths = []) => {
  const r = parseSource({ language, text, paths, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r;
};

/** Entry points as [rule, label, handler qualified name | null, handlerText, line]. */
const rows = ({ entryPoints, symbols }) =>
  entryPoints.map((e) => {
    expect(e.kind).toBe('main');
    return [e.rule, e.label, e.handlerSymbolIndex === null ? null : symbols[e.handlerSymbolIndex].qualifiedName, e.handlerText, e.line];
  });

describe('entry point rules registry', () => {
  it('has rules for every language with a parser', () => {
    for (const lang of ['go', 'rust', 'java', 'c_sharp', 'python']) expect(typeof ENTRY_POINT_RULES[lang], lang).toBe('function');
  });
  it('yields no entry points for a language without rules', () => {
    expect(parse('javascript', 'function main() {}\nmain();\n', ['src/index.js']).entryPoints).toEqual([]);
  });
});

describe('Go: func main in package main', () => {
  it('detects func main in package main', () => {
    const r = parse('go', 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}\n', ['cmd/app/main.go']);
    expect(rows(r)).toEqual([['go_main', 'func main', 'main', 'main', 5]]);
  });
  it('ignores func main in a non-main package', () => {
    expect(parse('go', 'package util\n\nfunc main() {}\n', ['util/main.go']).entryPoints).toEqual([]);
  });
  it('ignores package main without func main, and a method named main', () => {
    expect(parse('go', 'package main\n\nfunc run() {}\n', ['a.go']).entryPoints).toEqual([]);
    expect(parse('go', 'package main\n\ntype T struct{}\n\nfunc (t T) main() {}\n', ['a.go']).entryPoints).toEqual([]);
  });
});

describe('Rust: fn main in src/main.rs and src/bin/*.rs', () => {
  const MAIN = '// app\nfn main() {\n    run();\n}\n\nfn run() {}\n';
  it('detects fn main in src/main.rs (also in a workspace crate)', () => {
    expect(rows(parse('rust', MAIN, ['src/main.rs']))).toEqual([['rust_main', 'fn main', 'main', 'main', 2]]);
    expect(rows(parse('rust', MAIN, ['crates/cli/src/main.rs']))).toEqual([['rust_main', 'fn main', 'main', 'main', 2]]);
  });
  it('detects fn main in src/bin/*.rs and src/bin/<name>/main.rs', () => {
    expect(rows(parse('rust', MAIN, ['src/bin/tool.rs']))).toHaveLength(1);
    expect(rows(parse('rust', MAIN, ['src/bin/tool/main.rs']))).toHaveLength(1);
  });
  it('ignores fn main elsewhere, and a main nested in a module', () => {
    expect(parse('rust', MAIN, ['src/lib.rs']).entryPoints).toEqual([]);
    expect(parse('rust', MAIN, ['src/util/main_helpers.rs']).entryPoints).toEqual([]);
    expect(parse('rust', 'mod inner {\n    fn main() {}\n}\n', ['src/main.rs']).entryPoints).toEqual([]);
    expect(parse('rust', 'fn run() {}\n', ['src/main.rs']).entryPoints).toEqual([]);
  });
});

describe('Java: public static void main(String[])', () => {
  it('detects main(String[] args) and main(String... args)', () => {
    const text = [
      'package app;',
      '',
      'public class App {',
      '    public static void main(String[] args) {',
      '        new App().run();',
      '    }',
      '    void run() {}',
      '}',
      'class Tool {',
      '    public static void main(final String... argv) {}',
      '}',
      '',
    ].join('\n');
    expect(rows(parse('java', text, ['src/main/java/app/App.java']))).toEqual([
      ['java_main', 'App.main', 'App.main', 'App.main', 4],
      ['java_main', 'Tool.main', 'Tool.main', 'Tool.main', 10],
    ]);
  });
  it('ignores non-static, non-public, non-void or wrongly typed mains', () => {
    const text = [
      'class A {',
      '    public void main(String[] args) {}',
      '    static void main(String[] args, int x) {}',
      '    private static void main(String[] args) {}',
      '    public static int main(String[] args) { return 0; }',
      '    public static void main(int[] args) {}',
      '}',
      '',
    ].join('\n');
    expect(parse('java', text, ['A.java']).entryPoints).toEqual([]);
  });
});

describe('C#: static Main and top-level statements', () => {
  it('detects static Main (void, int or Task, with or without args)', () => {
    const text = [
      'namespace App',
      '{',
      '    public class Program',
      '    {',
      '        public static async Task<int> Main(string[] args)',
      '        {',
      '            return await Run();',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
    expect(rows(parse('c_sharp', text, ['src/App/Program.cs']))).toEqual([
      ['csharp_main', 'App.Program.Main', 'App.Program.Main', 'App.Program.Main', 5],
    ]);
  });
  it('ignores an instance Main and a static method with another name', () => {
    const text = 'class P\n{\n    void Main() {}\n    static void Start() {}\n}\n';
    expect(parse('c_sharp', text, ['P.cs']).entryPoints).toEqual([]);
  });
  it('detects top-level statements in Program.cs and marks them for import-level fallback', () => {
    const text = 'using System;\n\nvar app = Build();\napp.Run();\n\nstatic object Build() => new object();\n';
    const r = parse('c_sharp', text, ['src/Web/Program.cs']);
    expect(rows(r)).toEqual([['csharp_top_level', 'top-level statements', null, MODULE_HANDLER, 3]]);
  });
  it('ignores a file with only declarations', () => {
    expect(parse('c_sharp', 'using System;\nnamespace A { class B {} }\n', ['Program.cs']).entryPoints).toEqual([]);
  });
});

describe('Python: __main__ block and __main__.py', () => {
  it('detects the if __name__ == "__main__" block as a synthetic __main__ caller owning its calls', () => {
    const text = [
      'import sys',
      '',
      'def main(argv):',
      '    return helper(argv)',
      '',
      'def helper(x):',
      '    return x',
      '',
      'setup()',
      '',
      "if __name__ == '__main__':",
      '    cfg = load_config()',
      '    sys.exit(main(sys.argv))',
      '',
    ].join('\n');
    const r = parse('python', text, ['tool/cli.py']);
    expect(rows(r)).toEqual([['python_main_block', 'if __name__ == "__main__"', '__main__', '__main__', 11]]);
    const handler = r.symbols[r.entryPoints[0].handlerSymbolIndex];
    expect(handler).toMatchObject({ kind: 'function', name: '__main__', parentIndex: null, isExported: false, startLine: 11, endLine: 13, metrics: null });
    expect(handler.calls.map((c) => [c.calleeName, c.receiver, c.kind, c.line])).toEqual([
      ['load_config', null, 'call', 12],
      ['exit', 'sys', 'method', 13],
      ['main', null, 'call', 13],
    ]);
    // Module-level calls outside the block still have no caller; other symbols are unchanged.
    expect(r.symbols.flatMap((s) => s.calls.map((c) => c.calleeName))).not.toContain('setup');
    expect(r.symbols.filter((s) => s.name !== '__main__').map((s) => s.name)).toEqual(['main', 'helper']);
  });
  it('accepts the reversed comparison and leaves a nested function its own calls', () => {
    const text = 'if "__main__" == __name__:\n    def go():\n        inner()\n    go()\n';
    const r = parse('python', text, ['m.py']);
    expect(r.entryPoints).toHaveLength(1);
    const handler = r.symbols[r.entryPoints[0].handlerSymbolIndex];
    expect(handler.calls.map((c) => c.calleeName)).toEqual(['go']);
    expect(r.symbols.find((s) => s.name === 'go').calls.map((c) => c.calleeName)).toEqual(['inner']);
  });
  it('ignores other module-level ifs and a __main__ check inside a function', () => {
    const text = 'if DEBUG:\n    run()\nif __name__ != "__main__":\n    run()\ndef f():\n    if __name__ == "__main__":\n        run()\n';
    expect(parse('python', text, ['m.py']).entryPoints).toEqual([]);
  });
  it('treats __main__.py as a main whose module-level code is the synthetic __main__ caller', () => {
    const text = 'from .cli import main\n\nmain()\n\ndef unused():\n    other()\n';
    const r = parse('python', text, ['mypkg/__main__.py']);
    expect(rows(r)).toEqual([['python_main_module', '__main__.py', '__main__', '__main__', 1]]);
    const handler = r.symbols[r.entryPoints[0].handlerSymbolIndex];
    expect(handler.calls.map((c) => c.calleeName)).toEqual(['main']);
    expect(handler.endLine).toBeGreaterThanOrEqual(6);
  });
  it('records one entry for a __main__.py that also has a __main__ block', () => {
    const text = 'import x\nif __name__ == "__main__":\n    x.run()\n';
    const r = parse('python', text, ['pkg/__main__.py']);
    expect(r.entryPoints.map((e) => e.rule)).toEqual(['python_main_module']);
    expect(r.symbols[r.entryPoints[0].handlerSymbolIndex].calls.map((c) => c.calleeName)).toEqual(['run']);
  });
  it('adds no synthetic symbol to a file without a main', () => {
    const r = parse('python', 'def f():\n    g()\n', ['m.py']);
    expect(r.entryPoints).toEqual([]);
    expect(r.symbols.map((s) => s.name)).toEqual(['f']);
  });
});

describe('TS/JS: package.json main, bin, exports and Electron main', () => {
  const pkg = (obj) => JSON.stringify(obj, null, 2);
  const tuples = (entries) => entries.map((e) => [e.kind, e.rule, e.label, e.handlerSymbolIndex, e.handlerText]);

  it('reads main, bin (string and object) and exports, marked for import-level fallback', () => {
    const text = pkg({
      name: '@acme/tool',
      main: './dist/index.js',
      bin: { tool: './bin/tool.js', 'tool-admin': 'bin/admin.mjs' },
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.mjs', require: './dist/index.js' },
        './utils': './dist/utils.js',
        './features/*': './dist/features/*.js',
        './package.json': './package.json',
      },
    });
    const entries = extractPackageJsonEntryPoints({ text, paths: ['packages/tool/package.json'] });
    expect(tuples(entries)).toEqual([
      ['main', 'package_main', 'main', null, 'dist/index.js'],
      ['main', 'package_bin', 'bin tool', null, 'bin/tool.js'],
      ['main', 'package_bin', 'bin tool-admin', null, 'bin/admin.mjs'],
      ['main', 'package_exports', 'exports .', null, 'dist/index.mjs'],
      ['main', 'package_exports', 'exports ./utils', null, 'dist/utils.js'],
    ]);
    const lines = text.split('\n');
    for (const e of entries) expect(lines[e.line - 1], e.label).toContain(e.handlerText.split('/').pop());
  });

  it('names a string bin after the package', () => {
    const entries = extractPackageJsonEntryPoints({ text: pkg({ name: '@acme/cli', bin: 'cli.js' }), paths: ['package.json'] });
    expect(tuples(entries)).toEqual([['main', 'package_bin', 'bin cli', null, 'cli.js']]);
  });

  it('accepts a string exports', () => {
    const entries = extractPackageJsonEntryPoints({ text: pkg({ exports: './index.js' }), paths: ['package.json'] });
    expect(tuples(entries)).toEqual([['main', 'package_exports', 'exports .', null, 'index.js']]);
  });

  it('marks main as the Electron main entry when electron is a dependency', () => {
    const text = pkg({ name: 'app', main: 'src/main/main.js', devDependencies: { electron: '^30.0.0' } });
    expect(tuples(extractPackageJsonEntryPoints({ text, paths: ['package.json'] }))).toEqual([
      ['main', 'electron_main', 'Electron main', null, 'src/main/main.js'],
    ]);
    const noMain = pkg({ name: 'app', dependencies: { electron: '30' } });
    expect(tuples(extractPackageJsonEntryPoints({ text: noMain, paths: ['package.json'] }))).toEqual([
      ['main', 'electron_main', 'Electron main', null, 'index.js'],
    ]);
  });

  it('ignores non-package.json files, node_modules, invalid JSON and packages without entries', () => {
    const text = pkg({ main: 'index.js' });
    expect(extractPackageJsonEntryPoints({ text, paths: ['tsconfig.json'] })).toEqual([]);
    expect(extractPackageJsonEntryPoints({ text, paths: ['node_modules/x/package.json'] })).toEqual([]);
    expect(extractPackageJsonEntryPoints({ text: '{ not json', paths: ['package.json'] })).toEqual([]);
    expect(extractPackageJsonEntryPoints({ text: pkg({ name: 'x', types: 'index.d.ts' }), paths: ['package.json'] })).toEqual([]);
  });
});
