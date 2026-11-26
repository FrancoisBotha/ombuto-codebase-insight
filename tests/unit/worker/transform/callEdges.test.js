// Pure helpers of the call resolution transform (CALLG-003, FR-129):
// external package names, declared-type heads, receiver chains and import
// bindings. The resolution rules themselves are exercised per language on
// fixture repos in tests/unit/worker/callEdges.pipeline.test.js.
import { describe, it, expect } from 'vitest';
import {
  CALL_RESOLUTIONS,
  externalPackageOf,
  importBindings,
  parseReceiver,
  typeHeadOf,
} from '../../../../src/worker/transform/callEdges.js';

describe('CALL_RESOLUTIONS', () => {
  it('lists the resolution kinds strongest first', () => {
    expect(CALL_RESOLUTIONS).toEqual(['exact', 'import', 'typed_receiver', 'name_only']);
  });
});

describe('externalPackageOf', () => {
  it.each([
    ['typescript', 'axios', 'static', 'axios'],
    ['typescript', 'lodash/fp', 'static', 'lodash'],
    ['tsx', '@scope/pkg/sub', 'static', '@scope/pkg'],
    ['javascript', 'node:fs', 'require', 'node:fs'],
    ['typescript', './local', 'static', null],
    ['python', 'os.path', 'static', 'os'],
    ['python', '.sibling', 'static', null],
    ['java', 'java.util.Objects', 'static', 'java.util'],
    ['java', 'java.util.*', 'static', 'java.util'],
    ['c_sharp', 'System.Text', 'using', 'System.Text'],
    ['go', 'github.com/x/y', 'static', 'github.com/x/y'],
    ['rust', 'serde_json::to_string', 'use', 'serde_json'],
    ['rust', 'crate::a::b', 'use', null],
    ['rust', 'foo', 'mod', null],
  ])('%s %s (%s) → %s', (language, specifier, kind, expected) => {
    expect(externalPackageOf(language, specifier, kind)).toBe(expected);
  });
});

describe('typeHeadOf', () => {
  it.each([
    ['Repo', 'Repo'],
    ['*Repo', 'Repo'],
    ['&mut Repo', 'Repo'],
    ['Box<dyn Store>', 'Store'],
    ['Arc<Mutex<Repo>>', 'Mutex'],
    ['Optional[Repo]', 'Repo'],
    ['Repo | None', 'Repo'],
    ['Repo | null | undefined', 'Repo'],
    ['IRepo?', 'IRepo'],
    ['Promise<Item>', 'Item'],
    ['(*Item, error)', 'Item'],
    ['Result<Item, Error>', 'Item'],
    ['models.Repo', 'models.Repo'],
    ['List<User>', 'List'],
    ['[]Item', null],
    ['A | B', null],
    ['', null],
    [null, null],
  ])('%s → %s', (text, expected) => {
    expect(typeHeadOf(text)).toBe(expected);
  });
});

describe('parseReceiver', () => {
  it('splits a receiver into member and call segments', () => {
    expect(parseReceiver('this.repo')).toEqual([
      { name: 'this', call: false },
      { name: 'repo', call: false },
    ]);
    expect(parseReceiver('this.repoOf()')).toEqual([
      { name: 'this', call: false },
      { name: 'repoOf', call: true },
    ]);
    expect(parseReceiver('a?.b!.c(x, y(z))')).toEqual([
      { name: 'a', call: false },
      { name: 'b', call: false },
      { name: 'c', call: true },
    ]);
    expect(parseReceiver('crate::config')).toEqual([
      { name: 'crate', call: false },
      { name: 'config', call: false },
    ]);
    expect(parseReceiver('Vec::<i32>')).toEqual([{ name: 'Vec', call: false }]);
  });

  it('gives up on receivers it cannot follow', () => {
    expect(parseReceiver('items[0]')).toBeNull();
    expect(parseReceiver('"text"')).toBeNull();
    expect(parseReceiver('(a + b)')).toBeNull();
    expect(parseReceiver(null)).toEqual([]);
  });
});

describe('importBindings', () => {
  it('reads JS default, namespace, named and aliased bindings from the statement', () => {
    const text = "import def, { a, b as c } from './m';";
    expect(importBindings({ language: 'typescript', specifier: './m', kind: 'static', importedNames: ['default', 'a', 'b'] }, text)).toEqual([
      { local: 'def', member: 'default' },
      { local: 'a', member: 'a' },
      { local: 'c', member: 'b' },
    ]);
    expect(importBindings({ language: 'javascript', specifier: './m', kind: 'static', importedNames: null }, "import * as ns from './m';")).toEqual([
      { local: 'ns', member: null },
    ]);
    expect(importBindings({ language: 'javascript', specifier: 'fs', kind: 'require', importedNames: null }, "const fs = require('fs');")).toEqual([
      { local: 'fs', member: null },
    ]);
  });

  it('reads Python aliases and whole-module names', () => {
    expect(importBindings({ language: 'python', specifier: 'numpy', kind: 'static', importedNames: null }, 'import numpy as np')).toEqual([
      { local: 'np', member: null },
    ]);
    expect(importBindings({ language: 'python', specifier: 'os.path', kind: 'static', importedNames: null }, 'import os.path')).toEqual([
      { local: 'os.path', member: null },
      { local: 'os', member: null },
    ]);
    expect(importBindings({ language: 'python', specifier: '.m', kind: 'static', importedNames: ['a', 'b'] }, 'from .m import a, b as c')).toEqual([
      { local: 'a', member: 'a' },
      { local: 'c', member: 'b' },
    ]);
  });

  it('binds a Python importlib load to the assigned name only (DEADC-010)', () => {
    const dyn = { language: 'python', specifier: 'pkg.csv_parser', kind: 'dynamic', importedNames: null };
    expect(importBindings(dyn, '_csv_mod = importlib.import_module("pkg.csv_parser")')).toEqual([{ local: '_csv_mod', member: null }]);
    expect(importBindings(dyn, 'mod: ModuleType = import_module("pkg.csv_parser")')).toEqual([{ local: 'mod', member: null }]);
    expect(importBindings(dyn, 'return importlib.import_module("pkg.csv_parser")')).toEqual([]);
    expect(importBindings(dyn, 'if x == importlib.import_module("pkg.csv_parser"):')).toEqual([]);
  });

  it('binds the last segment in Java, Go and Rust', () => {
    expect(importBindings({ language: 'java', specifier: 'a.b.C', kind: 'static', importedNames: null }, 'import a.b.C;')).toEqual([
      { local: 'C', member: 'C' },
    ]);
    expect(importBindings({ language: 'java', specifier: 'a.b.C', kind: 'static', importedNames: ['m'] }, 'import static a.b.C.m;')).toEqual([
      { local: 'm', member: 'm' },
    ]);
    expect(importBindings({ language: 'go', specifier: 'example.com/m/util', kind: 'static', importedNames: null }, '\t"example.com/m/util"')).toEqual([
      { local: 'util', member: null },
    ]);
    expect(importBindings({ language: 'go', specifier: 'example.com/m/foo', kind: 'static', importedNames: null }, '\tf "example.com/m/foo"')).toEqual([
      { local: 'f', member: null },
    ]);
    expect(importBindings({ language: 'rust', specifier: 'crate::a::helper', kind: 'use', importedNames: null }, 'use crate::a::helper;')).toEqual([
      { local: 'helper', member: 'helper' },
    ]);
    expect(importBindings({ language: 'rust', specifier: 'crate::a::C', kind: 'use', importedNames: null }, 'use crate::a::{C as D};')).toEqual([
      { local: 'D', member: 'C' },
    ]);
  });
});
