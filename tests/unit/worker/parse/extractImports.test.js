// Import extraction (MODST-001, FR-034): parseSource returns the imports of
// JS / JSX / TS / TSX and Python blobs, parsed with the vendored tree-sitter
// grammars, as { specifier, kind, importedNames, line } rows for raw_import.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { IMPORT_EXTRACTORS } from '../../../../src/worker/parse/imports/index.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'sql'] });
});

const importsOf = (language, text) => {
  const result = parseSource({ language, text, grammars });
  expect(result.status, result.error ?? '').toBe('parsed');
  return result.imports;
};

describe('import extractors registry', () => {
  it('has an extractor for every language with imports (MODST-002 adds java, c_sharp, go and rust; RUBY-003 ruby)', () => {
    expect(Object.keys(IMPORT_EXTRACTORS).sort()).toEqual(['c_sharp', 'go', 'java', 'javascript', 'python', 'ruby', 'rust', 'tsx', 'typescript']);
  });

  it('returns no imports for a language without an import extractor', () => {
    const result = parseSource({ language: 'sql', text: 'CREATE TABLE t (id INTEGER);\n', grammars });
    expect(result.status).toBe('parsed');
    expect(result.imports).toEqual([]);
  });
});

describe('JS / TS import extraction', () => {
  const TS = [
    "import type { A } from './a';", // 1
    'import d, { b as c, type E } from "./b";', // 2
    "import * as ns from './n';", // 3
    "import './side';", // 4
    "export { x as y } from './x';", // 5
    "export * from './star';", // 6
    "export type { T } from './t';", // 7
    "export * as z from './z';", // 8
    "const m = await import('./dyn');", // 9
    "const r = require('./req');", // 10
    "import q = require('./qq');", // 11
    "import('./computed' + x);", // 12  not a literal: ignored
    'const t = import(`./tpl`);', // 13
    "import React from 'react';", // 14
    "export const local = 1;", // 15  no source: not an import
    "require(name);", // 16  not a literal: ignored
    '',
  ].join('\n');

  it('covers static, export-from, dynamic, require and type-only imports with names and lines', () => {
    expect(importsOf('typescript', TS)).toEqual([
      { specifier: './a', kind: 'type_only', importedNames: ['A'], line: 1 },
      { specifier: './b', kind: 'static', importedNames: ['default', 'b', 'E'], line: 2 },
      { specifier: './n', kind: 'static', importedNames: null, line: 3 },
      { specifier: './side', kind: 'static', importedNames: null, line: 4 },
      { specifier: './x', kind: 'static', importedNames: ['x'], line: 5 },
      { specifier: './star', kind: 'static', importedNames: null, line: 6 },
      { specifier: './t', kind: 'type_only', importedNames: ['T'], line: 7 },
      { specifier: './z', kind: 'static', importedNames: null, line: 8 },
      { specifier: './dyn', kind: 'dynamic', importedNames: null, line: 9 },
      { specifier: './req', kind: 'require', importedNames: null, line: 10 },
      { specifier: './qq', kind: 'require', importedNames: null, line: 11 },
      { specifier: './tpl', kind: 'dynamic', importedNames: null, line: 13 },
      { specifier: 'react', kind: 'static', importedNames: ['default'], line: 14 },
    ]);
  });

  it('extracts imports from JavaScript, JSX and TSX sources', () => {
    const js = "const a = require('./a');\nimport b from './b.js';\nexport { c } from '../c';\nimport('./d');\n";
    expect(importsOf('javascript', js)).toEqual([
      { specifier: './a', kind: 'require', importedNames: null, line: 1 },
      { specifier: './b.js', kind: 'static', importedNames: ['default'], line: 2 },
      { specifier: '../c', kind: 'static', importedNames: ['c'], line: 3 },
      { specifier: './d', kind: 'dynamic', importedNames: null, line: 4 },
    ]);
    const jsx = "import { Button } from './Button';\nexport const App = () => <Button label=\"x\" />;\n";
    expect(importsOf('javascript', jsx)).toEqual([{ specifier: './Button', kind: 'static', importedNames: ['Button'], line: 1 }]);
    const tsx = "import type { Props } from './types';\nimport { Card } from '@/components/Card';\nexport function C(p: Props) { return <Card {...p} />; }\n";
    expect(importsOf('tsx', tsx)).toEqual([
      { specifier: './types', kind: 'type_only', importedNames: ['Props'], line: 1 },
      { specifier: '@/components/Card', kind: 'static', importedNames: ['Card'], line: 2 },
    ]);
  });

  it('finds require() and import() nested inside functions', () => {
    const js = 'function load() {\n  if (x) {\n    return require("./lazy");\n  }\n  return import("./later");\n}\n';
    expect(importsOf('javascript', js)).toEqual([
      { specifier: './lazy', kind: 'require', importedNames: null, line: 3 },
      { specifier: './later', kind: 'dynamic', importedNames: null, line: 5 },
    ]);
  });
});

describe('Python import extraction', () => {
  const PY = [
    'import os', // 1
    'import a.b as c, d', // 2
    'from x.y import z, w as v', // 3
    'from . import s', // 4
    'from ..p.q import (r,)', // 5
    'from m import *', // 6
    'from .sib import thing', // 7
    'def f():', // 8
    '    import lazy.mod', // 9
    '',
  ].join('\n');

  it('covers import x, from x import y and relative from-dot imports', () => {
    expect(importsOf('python', PY)).toEqual([
      { specifier: 'os', kind: 'static', importedNames: null, line: 1 },
      { specifier: 'a.b', kind: 'static', importedNames: null, line: 2 },
      { specifier: 'd', kind: 'static', importedNames: null, line: 2 },
      { specifier: 'x.y', kind: 'static', importedNames: ['z', 'w'], line: 3 },
      { specifier: '.', kind: 'static', importedNames: ['s'], line: 4 },
      { specifier: '..p.q', kind: 'static', importedNames: ['r'], line: 5 },
      { specifier: 'm', kind: 'static', importedNames: null, line: 6 },
      { specifier: '.sib', kind: 'static', importedNames: ['thing'], line: 7 },
      { specifier: 'lazy.mod', kind: 'static', importedNames: null, line: 9 },
    ]);
  });
});
