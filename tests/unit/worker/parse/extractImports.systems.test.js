// Import extraction for Java, C#, Go and Rust (MODST-002, FR-034): parseSource
// returns their imports, parsed with the vendored tree-sitter grammars, as
// { specifier, kind, importedNames, line } rows for raw_import.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['java', 'c_sharp', 'go', 'rust'] });
});

const importsOf = (language, text) => {
  const result = parseSource({ language, text, grammars });
  expect(result.status, result.error ?? '').toBe('parsed');
  return result.imports;
};

describe('Java import extraction', () => {
  it('covers single-type, wildcard, static and static-wildcard imports', () => {
    const java = [
      'package com.acme.app;', // 1
      'import java.util.List;', // 2
      'import com.acme.model.*;', // 3
      'import static com.acme.util.Strings.trim;', // 4
      'import static com.acme.util.Numbers.*;', // 5
      'import com.acme.model.Outer.Inner;', // 6
      'class A {}', // 7
      '',
    ].join('\n');
    expect(importsOf('java', java)).toEqual([
      { specifier: 'java.util.List', kind: 'static', importedNames: null, line: 2 },
      { specifier: 'com.acme.model.*', kind: 'static', importedNames: null, line: 3 },
      { specifier: 'com.acme.util.Strings', kind: 'static', importedNames: ['trim'], line: 4 },
      { specifier: 'com.acme.util.Numbers', kind: 'static', importedNames: null, line: 5 },
      { specifier: 'com.acme.model.Outer.Inner', kind: 'static', importedNames: null, line: 6 },
    ]);
  });
});

describe('C# import extraction', () => {
  it('covers using, global using, using static, aliases and usings inside a namespace block', () => {
    const cs = [
      'global using System;', // 1
      'using Acme.Core;', // 2
      'using static Acme.Util.Helpers;', // 3
      'using Model = Acme.Models.User;', // 4
      'using Ints = System.Collections.Generic.List<int>;', // 5
      'namespace Acme.App', // 6
      '{', // 7
      '    using Acme.Data;', // 8
      '    class A { void F() { using (var x = Open()) { } } }', // 9  using statement: not an import
      '}', // 10
      '',
    ].join('\n');
    expect(importsOf('c_sharp', cs)).toEqual([
      { specifier: 'System', kind: 'using', importedNames: null, line: 1 },
      { specifier: 'Acme.Core', kind: 'using', importedNames: null, line: 2 },
      { specifier: 'Acme.Util.Helpers', kind: 'using', importedNames: null, line: 3 },
      { specifier: 'Acme.Models.User', kind: 'using', importedNames: null, line: 4 },
      { specifier: 'System.Collections.Generic.List', kind: 'using', importedNames: null, line: 5 },
      { specifier: 'Acme.Data', kind: 'using', importedNames: null, line: 8 },
    ]);
  });
});

describe('Go import extraction', () => {
  it('covers single, grouped, aliased, dot, blank and raw-string import specs', () => {
    const go = [
      'package main', // 1
      'import "fmt"', // 2
      'import (', // 3
      '\tf "example.com/m/foo"', // 4
      '\t. "example.com/m/bar"', // 5
      '\t_ "example.com/m/baz"', // 6
      '\t"os"', // 7
      '\t`example.com/m/raw`', // 8
      ')', // 9
      '',
    ].join('\n');
    expect(importsOf('go', go)).toEqual([
      { specifier: 'fmt', kind: 'static', importedNames: null, line: 2 },
      { specifier: 'example.com/m/foo', kind: 'static', importedNames: null, line: 4 },
      { specifier: 'example.com/m/bar', kind: 'static', importedNames: null, line: 5 },
      { specifier: 'example.com/m/baz', kind: 'static', importedNames: null, line: 6 },
      { specifier: 'os', kind: 'static', importedNames: null, line: 7 },
      { specifier: 'example.com/m/raw', kind: 'static', importedNames: null, line: 8 },
    ]);
  });
});

describe('Rust import extraction', () => {
  it('flattens use trees, records mod declarations and extern crate', () => {
    const rs = [
      'mod foo;', // 1
      'pub mod bar;', // 2
      'extern crate serde as s;', // 3
      'use crate::a::{self, b::C as D, e::*, f::{g, h}};', // 4
      'use std::io;', // 5
      'use super::*;', // 6
      'use self::q;', // 7
      'use ::abs::p;', // 8
      'mod inline {', // 9
      '    mod nested;', // 10
      '    use super::r;', // 11
      '    use self::t;', // 12
      '}', // 13
      '#[cfg(test)]', // 14
      'mod tests {', // 15
      '    use super::*;', // 16
      '}', // 17
      '',
    ].join('\n');
    expect(importsOf('rust', rs)).toEqual([
      { specifier: 'foo', kind: 'mod', importedNames: null, line: 1 },
      { specifier: 'bar', kind: 'mod', importedNames: null, line: 2 },
      { specifier: 'serde', kind: 'extern_crate', importedNames: null, line: 3 },
      { specifier: 'crate::a', kind: 'use', importedNames: null, line: 4 },
      { specifier: 'crate::a::b::C', kind: 'use', importedNames: null, line: 4 },
      { specifier: 'crate::a::e::*', kind: 'use', importedNames: null, line: 4 },
      { specifier: 'crate::a::f::g', kind: 'use', importedNames: null, line: 4 },
      { specifier: 'crate::a::f::h', kind: 'use', importedNames: null, line: 4 },
      { specifier: 'std::io', kind: 'use', importedNames: null, line: 5 },
      { specifier: 'super::*', kind: 'use', importedNames: null, line: 6 },
      { specifier: 'self::q', kind: 'use', importedNames: null, line: 7 },
      { specifier: '::abs::p', kind: 'use', importedNames: null, line: 8 },
      // Inside an inline `mod`, paths are rewritten relative to the file's own module.
      { specifier: 'inline::nested', kind: 'mod', importedNames: null, line: 10 },
      { specifier: 'self::r', kind: 'use', importedNames: null, line: 11 },
      { specifier: 'self::inline::t', kind: 'use', importedNames: null, line: 12 },
      { specifier: 'self::*', kind: 'use', importedNames: null, line: 16 },
    ]);
  });
});
