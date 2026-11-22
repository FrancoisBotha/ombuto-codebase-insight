// Ruby constant references (RAILS-001, epic 31 §3, FR-184 extraction half):
// src/worker/parse/languages/ruby.js records every constant reference as
// written (bare, scoped, top-level, superclass, mixin) with its lexical
// nesting (Ruby's Module.nesting, innermost first). Extract files stores them
// as raw_import rows with kind = 'constant' and the nesting in imported_names;
// the import resolver gives them no edge, so non-Rails Ruby repos keep their
// require-only import graph (epic §10).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { rubyConstantRefs } from '../../../../src/worker/parse/languages/ruby.js';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { rubyResolver } from '../../../../src/worker/transform/imports/ruby.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DDL = path.resolve(HERE, '../../../../docs/Data Model/Schema.ddl');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

function refsOf(text) {
  const tree = grammars.parse('ruby', text);
  try {
    expect(tree.rootNode.hasError).toBe(false);
    return rubyConstantRefs(tree.rootNode).map((r) => [r.specifier, r.nesting, r.line]);
  } finally {
    tree.delete();
  }
}

describe('rubyConstantRefs', () => {
  it('records bare, scoped and top-level constants at the top level with an empty nesting', () => {
    const src = ['user = User.find(1)', 'Admin::UsersController.new', 'x = ::Foo', 'y = ::Foo::Bar::BAZ'].join('\n');
    expect(refsOf(src)).toEqual([
      ['User', [], 1],
      ['Admin::UsersController', [], 2],
      ['::Foo', [], 3],
      ['::Foo::Bar::BAZ', [], 4],
    ]);
  });

  it('records constants inside nested modules and classes with Module.nesting, innermost first', () => {
    const src = [
      'module Admin', // 1
      '  class UsersController < ApplicationController', // 2
      '    include Pagination', // 3
      '    extend Forwardable', // 4
      '    prepend Audited', // 5
      '    def index', // 6
      '      @users = User.all', // 7
      '      Reports::Exporter.call(@users)', // 8
      '    end', // 9
      '  end', // 10
      'end', // 11
    ].join('\n');
    expect(refsOf(src)).toEqual([
      // The superclass is evaluated outside the class body: nesting [Admin].
      ['ApplicationController', ['Admin'], 2],
      ['Pagination', ['Admin::UsersController', 'Admin'], 3],
      ['Forwardable', ['Admin::UsersController', 'Admin'], 4],
      ['Audited', ['Admin::UsersController', 'Admin'], 5],
      ['User', ['Admin::UsersController', 'Admin'], 7],
      ['Reports::Exporter', ['Admin::UsersController', 'Admin'], 8],
    ]);
  });

  it('a compact class name (class Admin::Users) nests only the class, as Ruby does', () => {
    const src = ['class Admin::UsersController < Admin::BaseController', '  def show = User.find(1)', 'end'].join('\n');
    expect(refsOf(src)).toEqual([
      ['Admin::BaseController', [], 1],
      ['User', ['Admin::UsersController'], 2],
    ]);
  });

  it('a compact name inside a module is qualified by it; a ::Top name is absolute', () => {
    const src = ['module Shop', '  class Billing::Invoice', '    Tax', '  end', '  class ::Global', '    Thing', '  end', 'end'].join('\n');
    expect(refsOf(src)).toEqual([
      ['Tax', ['Shop::Billing::Invoice', 'Shop'], 3],
      ['Thing', ['Global', 'Shop'], 6],
    ]);
  });

  it('does not record definition names, constant assignment targets or constant-named method calls', () => {
    const src = ['module Acme', '  VERSION = "1.0"', '  LIMIT = Config::MAX', '  n = Integer("3")', 'end'].join('\n');
    expect(refsOf(src)).toEqual([['Config::MAX', ['Acme'], 3]]);
  });

  it('records constants in rescue clauses, class << self and blocks', () => {
    const src = [
      'class Job',
      '  class << self',
      '    def run = Worker.perform',
      '  end',
      '  def go',
      '    items.each { |i| Item.touch(i) }',
      '  rescue Errors::Timeout => e',
      '    nil',
      '  end',
      'end',
    ].join('\n');
    expect(refsOf(src)).toEqual([
      ['Worker', ['Job'], 3],
      ['Item', ['Job'], 6],
      ['Errors::Timeout', ['Job'], 7],
    ]);
  });

  it('skips a scope whose base is not a constant (obj.class::X)', () => {
    expect(refsOf('x = obj.class::LIMIT')).toEqual([]);
  });

  it('records a constant and nesting once per file, at its first line', () => {
    const src = ['class A', '  def x = User.first', '  def y = User.last', 'end', 'User.count'].join('\n');
    expect(refsOf(src)).toEqual([
      ['User', ['A'], 2],
      ['User', [], 5],
    ]);
  });
});

describe('parseSource · Ruby constants as raw_import rows', () => {
  it('returns requires and constant references; constants have kind constant and the nesting as importedNames', () => {
    const src = ['require "json"', 'module Admin', '  class Thing < Base', '  end', 'end'].join('\n');
    const result = parseSource({ language: 'ruby', text: src, grammars });
    expect(result.status).toBe('parsed');
    expect(result.imports.map((i) => [i.specifier, i.kind, i.importedNames, i.line])).toEqual([
      ['json', 'require', null, 1],
      ['Base', 'constant', ['Admin'], 3],
    ]);
  });
});

describe('constant references create no import edges (epic 31 §10)', () => {
  it('a non-Rails Ruby repo gets no edge and no unresolved count from constants, even when a file name matches', () => {
    const paths = new Set(['lib/Base.rb', 'lib/User.rb', 'lib/app.rb', 'lib/helper.rb']);
    const { edges, stats } = resolveImportEdges({
      paths,
      readText: () => null,
      resolvers: { ruby: rubyResolver },
      imports: [
        { path: 'lib/app.rb', language: 'ruby', specifier: 'Base', kind: 'constant', importedNames: [] },
        { path: 'lib/app.rb', language: 'ruby', specifier: 'User', kind: 'constant', importedNames: ['App'] },
        { path: 'lib/app.rb', language: 'ruby', specifier: 'helper', kind: 'require', importedNames: null },
      ],
    });
    expect(edges).toEqual([{ fromPath: 'lib/app.rb', toPath: 'lib/helper.rb', importCount: 1 }]);
    expect(stats).toEqual({ resolved: 1, unresolved: 0 });
  });
});

describe('Schema.ddl and the extractor version', () => {
  it('raw_import documents kind constant and imported_names as the nesting for it', () => {
    const ddl = fs.readFileSync(DDL, 'utf8');
    const table = /CREATE TABLE raw_import \(([\s\S]*?)\n\);/.exec(ddl)?.[1] ?? '';
    expect(table).toMatch(/kind\b.*\bconstant\b/);
    expect(table).toMatch(/imported_names\b.*\bnesting\b/i);
  });

  it('EXTRACT_VERSION is bumped past 20 so Ruby is re-extracted', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(21);
  });
});
