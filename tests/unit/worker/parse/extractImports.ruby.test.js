// Ruby import extraction (RUBY-003, FR-180, NFR-061): parseSource returns
// `require_relative`, `require` and `load` calls with a literal specifier as
// { specifier, kind, importedNames, line } rows for raw_import. The golden
// fixtures mix the requires with the tricky Ruby syntax (heredocs, two on one
// line, %w / %i, class << self, modifier if / unless, &., rescue / ensure /
// retry, define_method).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { IMPORT_EXTRACTORS } from '../../../../src/worker/parse/imports/index.js';
import { extractRubyImports } from '../../../../src/worker/parse/imports/ruby.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '../../../fixtures');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

const importsOf = (text) => {
  const result = parseSource({ language: 'ruby', text, grammars });
  expect(result.status, result.error ?? '').toBe('parsed');
  // The file loads only; constant references (kind constant, RAILS-001) are
  // covered by constantRefs.ruby.test.js.
  return result.imports.filter((i) => i.kind !== 'constant').map((i) => [i.specifier, i.kind, i.importedNames, i.line]);
};

describe('Ruby import extractor registry', () => {
  it('registers extractRubyImports for ruby in IMPORT_EXTRACTORS', () => {
    expect(IMPORT_EXTRACTORS.ruby).toBe(extractRubyImports);
  });
});

describe('Ruby import extraction · golden fixtures (NFR-061)', () => {
  it('requires.rb: literal require_relative / require / load only, with their kind and line', () => {
    expect(importsOf(read('parse/ruby/requires.rb'))).toEqual([
      ['json', 'require', null, 4],
      ['support/helpers', 'require_relative', null, 5],
      ['set', 'require', null, 6],
      ['tasks/setup.rb', 'load', null, 7],
      ['../shared/base', 'require_relative', null, 8], // first argument only
      ['debug', 'require', null, 9], // modifier if
      ['pry', 'require', null, 10], // modifier unless
      ['kernel_style', 'require', null, 11], // Kernel.require
      // 12 interpolated, 13 computed path, 15 receiver call: not literal / not Kernel
      ['percent/q', 'require_relative', null, 14], // %q() is a literal string
      // 16-20: two heredocs on one line; their bodies are text, not calls
      // 21-22: %w / %i words
      ['lazy/loaded', 'require', null, 27], // inside class << self, with &. and rescue / retry
      ['cleanup.rb', 'load', null, 33], // in ensure
      // 37: define_method block with an interpolated require: skipped
    ]);
  });

  it('sample.rb (the RUBY-002 symbols fixture) has no requires', () => {
    expect(importsOf(read('parse/sample.rb'))).toEqual([]);
  });

  it('the plain gem fixture: lib/acme_billing.rb and lib/acme_billing/cli.rb', () => {
    expect(importsOf(read('ruby/plain_gem/lib/acme_billing.rb'))).toEqual([
      ['json', 'require', null, 3],
      ['acme_billing/version', 'require_relative', null, 4],
      ['acme_billing/invoice', 'require', null, 5],
      ['acme_billing/schema', 'require', null, 6],
    ]);
    expect(importsOf(read('ruby/plain_gem/lib/acme_billing/cli.rb'))).toEqual([
      ['optparse', 'require', null, 3],
      ['acme_billing', 'require', null, 4],
      ['acme_billing/defaults.rb', 'load', null, 5],
      ['acme_billing/plugins', 'require', null, 8],
    ]);
  });

  it('does not treat a method named require on a receiver, a symbol or an empty string as an import', () => {
    const rb = ['loader.require "a"', 'require :b', 'require ""', 'require', 'def require(x) = x', ''].join('\n');
    expect(importsOf(rb)).toEqual([]);
  });
});
