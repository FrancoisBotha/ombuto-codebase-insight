// #include extraction for C and C++ (CCPP-004, FR-259): `#include "x"` is
// kind include, `#include <x>` is kind include_system, wherever the directive
// sits (preprocessor conditionals, function bodies, namespaces). Computed
// includes (`#include MACRO`) are not recorded. Schema.ddl lists both kinds.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { IMPORT_EXTRACTORS } from '../../../../src/worker/parse/imports/index.js';
import { extractCFamilyImports } from '../../../../src/worker/parse/imports/cFamily.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const DDL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/Data Model/Schema.ddl');

const SOURCE = [
  '#include "shop/cart.h"', // 1
  '#include <stdio.h>', // 2
  '#ifdef WITH_TAX', // 3
  '#  include "tax.h"', // 4
  '#else', // 5
  '#include <notax/none.h>', // 6
  '#endif', // 7
  '#define CONFIG "config.h"', // 8
  '#include CONFIG', // 9  computed: not recorded
  'void f(void) {', // 10
  '#include "inline.inc"', // 11
  '}', // 12
  '',
].join('\n');

const EXPECTED = [
  { specifier: 'shop/cart.h', kind: 'include', importedNames: null, line: 1 },
  { specifier: 'stdio.h', kind: 'include_system', importedNames: null, line: 2 },
  { specifier: 'tax.h', kind: 'include', importedNames: null, line: 4 },
  { specifier: 'notax/none.h', kind: 'include_system', importedNames: null, line: 6 },
  { specifier: 'inline.inc', kind: 'include', importedNames: null, line: 11 },
];

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

describe('C / C++ #include extraction', () => {
  it('registers the extractor for c and cpp', () => {
    expect(IMPORT_EXTRACTORS.c).toBe(extractCFamilyImports);
    expect(IMPORT_EXTRACTORS.cpp).toBe(extractCFamilyImports);
  });

  it('parseSource returns quoted includes as include and angle includes as include_system for C', () => {
    const result = parseSource({ language: 'c', text: SOURCE, grammars });
    expect(result.status, result.error ?? '').toBe('parsed');
    expect(result.imports).toEqual(EXPECTED);
  });

  it('reads the same rows from a C++ tree, including inside a namespace', () => {
    const text = `${SOURCE}namespace shop {\n#include <vector>\n}\n`;
    const tree = grammars.parse('cpp', text);
    try {
      expect(extractCFamilyImports(tree.rootNode)).toEqual([
        ...EXPECTED,
        { specifier: 'vector', kind: 'include_system', importedNames: null, line: 14 },
      ]);
    } finally {
      tree.delete();
    }
  });
});

describe('extractor version', () => {
  it('is bumped for the C / C++ raw_import rows', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(40);
  });
});

describe('Schema.ddl raw_import.kind', () => {
  it('lists include and include_system', () => {
    const ddl = fs.readFileSync(DDL, 'utf8');
    const table = /CREATE TABLE raw_import \(([\s\S]*?)\n\);/.exec(ddl)?.[1] ?? '';
    const kindLine = table.split('\n').find((l) => /^\s*kind\s/.test(l)) ?? '';
    expect(kindLine).toMatch(/--.*\binclude\b/);
    expect(kindLine).toMatch(/--.*\binclude_system\b/);
  });
});
