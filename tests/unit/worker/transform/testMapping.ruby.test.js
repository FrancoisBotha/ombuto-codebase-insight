// Ruby tests and entry points in Transform (RUBY-007, FR-182, NFR-061):
// RSpec and Minitest test mapping (testMapping.js), the Ruby test
// definitions recognised as test entry points (it / specify / example /
// test "..." blocks and def test_*), and gemspec executables resolved to
// ruby_bin entry points (entryPoints.js). Golden fixtures:
// tests/fixtures/parse/ruby/entry/.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testSourceLinks, mapTestsToSources, rubyTestDefinitions } from '../../../../src/worker/transform/testMapping.js';
import { isTestPath } from '../../../../src/worker/transform/fileMetrics.js';
import { computeEntryPoints } from '../../../../src/worker/transform/entryPoints.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/ruby/entry');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const rb = (p) => ({ path: p, language: 'ruby' });
const links = (files, importEdges = []) =>
  testSourceLinks({ files: files.map(rb), importEdges }).map((l) => [l.testPath, l.sourcePath, l.byName, l.byImport]);

describe('RSpec mapping', () => {
  it('maps spec/**/*_spec.rb to lib/**/x.rb and app/**/x.rb by path and name', () => {
    expect(
      links([
        'lib/acme/invoice.rb',
        'lib/acme/line_item.rb',
        'app/models/user.rb',
        'app/services/user.rb',
        'spec/acme/invoice_spec.rb',
        'spec/models/user_spec.rb',
        'spec/spec_helper.rb',
      ]),
    ).toEqual([
      ['spec/acme/invoice_spec.rb', 'lib/acme/invoice.rb', true, false],
      ['spec/models/user_spec.rb', 'app/models/user.rb', true, false],
    ]);
  });
});

describe('Minitest mapping', () => {
  it('test/**/*_test.rb and test_*.rb are tests and map by name', () => {
    expect(isTestPath('test/acme/invoice_test.rb')).toBe(true);
    expect(isTestPath('test_invoice.rb')).toBe(true);
    expect(isTestPath('lib/acme/test_runner_support/x.rb')).toBe(false);
    expect(
      links(['lib/acme/invoice.rb', 'lib/acme/line_item.rb', 'lib/acme/tax.rb', 'test/acme/invoice_test.rb', 'test/test_line_item.rb', 'test_tax.rb']),
    ).toEqual([
      ['test/acme/invoice_test.rb', 'lib/acme/invoice.rb', true, false],
      ['test/test_line_item.rb', 'lib/acme/line_item.rb', true, false],
      ['test_tax.rb', 'lib/acme/tax.rb', true, false],
    ]);
  });

  it('a require_relative from a test file also maps (and sets has_test)', () => {
    const files = ['lib/acme/totals.rb', 'lib/acme/other.rb', 'test/acme/invoice_test.rb', 'spec/acme/billing_spec.rb'];
    const importEdges = [
      { fromPath: 'test/acme/invoice_test.rb', toPath: 'lib/acme/totals.rb' },
      { fromPath: 'spec/acme/billing_spec.rb', toPath: 'lib/acme/totals.rb' },
    ];
    expect(links(files, importEdges)).toEqual([
      ['spec/acme/billing_spec.rb', 'lib/acme/totals.rb', false, true],
      ['test/acme/invoice_test.rb', 'lib/acme/totals.rb', false, true],
    ]);
    const hasTest = mapTestsToSources({ files: files.map(rb), importEdges });
    expect(hasTest.get('lib/acme/totals.rb')).toBe(1);
    expect(hasTest.get('lib/acme/other.rb')).toBe(0);
    expect(hasTest.get('test/acme/invoice_test.rb')).toBeNull();
  });
});

describe('rubyTestDefinitions · golden fixtures', () => {
  it('RSpec: it / specify / example blocks, anonymous it, and not heredoc text', () => {
    expect(rubyTestDefinitions(read('invoice_spec.rb'))).toEqual([
      { line: 10, label: 'it "sums its lines"' },
      { line: 14, label: "specify 'empty invoices are zero'" },
      { line: 18, label: 'it' },
      { line: 20, label: 'example "renders heredocs"' },
    ]);
  });

  it('Minitest: test "..." blocks and def test_* methods', () => {
    expect(rubyTestDefinitions(read('test_invoice.rb'))).toEqual([
      { line: 12, label: 'test_total', method: 'test_total' },
      { line: 16, label: 'test "frozen"' },
    ]);
  });

  it('ignores comments, =begin blocks and non-test calls', () => {
    const text = ['# it "commented"', '=begin', 'it "doc"', '=end', 'iterate "x"', 'it_behaves_like "y"', 'its(:size) { is_expected.to eq 1 }'].join('\n');
    expect(rubyTestDefinitions(text)).toEqual([]);
    expect(rubyTestDefinitions(null)).toEqual([]);
  });
});

describe('computeEntryPoints · Ruby tests and gemspec executables', () => {
  const file = (p, blobSha, extra = {}) => ({ path: p, blobSha, language: 'ruby', isTest: false, isGenerated: false, ...extra });
  const method = (id, blobSha, name, qualifiedName, startLine) => ({ id, blobSha, kind: 'method', name, qualifiedName, isExported: 1, startLine });

  it('Ruby test files: each test definition is a test_function entry point; helpers and setup are not', () => {
    const texts = { bSpec: read('invoice_spec.rb'), bTest: read('test_invoice.rb') };
    const out = computeEntryPoints({
      files: [file('spec/invoice_spec.rb', 'bSpec', { isTest: true }), file('test/test_invoice.rb', 'bTest', { isTest: true })],
      symbols: [
        method(1, 'bTest', 'setup', 'InvoiceTest#setup', 8),
        method(2, 'bTest', 'test_total', 'InvoiceTest#test_total', 12),
        method(3, 'bTest', 'build_rows', 'InvoiceTest#build_rows', 22),
      ],
      readText: (blobSha) => texts[blobSha] ?? null,
    });
    expect(out.entries.map((e) => [e.kind, e.rule, e.label, e.path, e.line, e.symbolId])).toEqual([
      ['test', 'test_function', 'it "sums its lines"', 'spec/invoice_spec.rb', 10, null],
      ['test', 'test_function', "specify 'empty invoices are zero'", 'spec/invoice_spec.rb', 14, null],
      ['test', 'test_function', 'it', 'spec/invoice_spec.rb', 18, null],
      ['test', 'test_function', 'example "renders heredocs"', 'spec/invoice_spec.rb', 20, null],
      ['test', 'test_function', 'InvoiceTest#test_total', 'test/test_invoice.rb', 12, 2],
      ['test', 'test_function', 'test "frozen"', 'test/test_invoice.rb', 16, null],
    ]);
  });

  it('a Ruby test file with no test definitions is one test_file entry point', () => {
    const out = computeEntryPoints({ files: [file('spec/spec_helper.rb', 'bH', { isTest: true })], readText: () => 'require "rspec"\n' });
    expect(out.entries.map((e) => [e.rule, e.path])).toEqual([['test_file', 'spec/spec_helper.rb']]);
  });

  it('gemspec executables resolve against the gemspec folder; a file with its own ruby_bin row is not counted twice', () => {
    const out = computeEntryPoints({
      files: [file('acme.gemspec', 'bG', { language: null }), file('exe/acme', 'bExe'), file('tools/acme-admin', 'bAdmin', { language: null })],
      symbols: [{ id: 9, blobSha: 'bExe', kind: 'function', name: '__main__', qualifiedName: '__main__', isExported: 0, startLine: 1 }],
      mains: [
        { blobSha: 'bG', kind: 'main', rule: 'ruby_bin', label: 'exe acme', handlerSymbolId: null, handlerText: 'exe/acme', line: 3 },
        { blobSha: 'bG', kind: 'main', rule: 'ruby_bin', label: 'tools acme-admin', handlerSymbolId: null, handlerText: 'tools/acme-admin', line: 4 },
        { blobSha: 'bG', kind: 'main', rule: 'ruby_bin', label: 'exe missing', handlerSymbolId: null, handlerText: 'exe/missing', line: 4 },
        { blobSha: 'bExe', kind: 'main', rule: 'ruby_bin', label: 'exe acme', handlerSymbolId: 9, handlerText: '__main__', line: 1 },
      ],
    });
    expect(out.entries.map((e) => [e.entryId, e.rule, e.label, e.path, e.symbolId])).toEqual([
      ['main:exe/acme#__main__', 'ruby_bin', 'exe acme', 'exe/acme', 9],
      ['main:tools/acme-admin#<module>', 'ruby_bin', 'tools acme-admin', 'tools/acme-admin', null],
    ]);
    expect(out.stats.unresolvedPackageEntries).toBe(1);
  });
});
