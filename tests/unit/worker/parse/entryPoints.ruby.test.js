// Ruby entry points (RUBY-007, FR-182, NFR-061): golden tests on
// tests/fixtures/parse/ruby/entry/. parseSource returns
//   ruby_main  a top-level `if __FILE__ == $0` / `$PROGRAM_NAME` block (or
//              its modifier form), with a synthetic `__main__` caller;
//   ruby_bin   a file under bin/ or exe/ (the whole file is the handler),
//              and the executables a gemspec names (text rule, rows on the
//              gemspec, resolved by Transform);
//   rake_task  `task` in a Rakefile or *.rake, with namespace prefixes, and
//              the tasks RSpec::Core::RakeTask / Rake::TestTask define;
//   thor       `desc` + public method in a Thor subclass.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import {
  ENTRY_POINT_RULES,
  CLI_COMMAND_RULES,
  extractGemspecEntryPoints,
  RUBY_MAIN_SYMBOL,
} from '../../../../src/worker/parse/entryPoints/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/ruby/entry');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

const parse = (text, paths = ['lib/x.rb']) => {
  const r = parseSource({ language: 'ruby', text, paths, grammars, quality: false });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};
const entries = (r) => r.entryPoints.map(({ kind, rule, label, handlerText, line }) => ({ kind, rule, label, handlerText, line }));

describe('registration', () => {
  it('index.js registers the Ruby main rule and the Rake / Thor CLI rules', () => {
    expect(typeof ENTRY_POINT_RULES.ruby).toBe('function');
    expect(CLI_COMMAND_RULES.ruby).toHaveLength(2);
    expect(RUBY_MAIN_SYMBOL).toBe('__main__');
  });
});

describe('ruby_main · golden fixture main_block.rb', () => {
  it('finds the top-level __FILE__ == $PROGRAM_NAME block only (not the check nested in a method)', () => {
    const r = parse(read('main_block.rb'));
    expect(entries(r)).toEqual([
      { kind: 'main', rule: 'ruby_main', label: 'if __FILE__ == $PROGRAM_NAME', handlerText: '__main__', line: 43 },
    ]);
  });

  it('gives the block a synthetic __main__ caller that owns the calls in it', () => {
    const r = parse(read('main_block.rb'));
    const sym = r.symbols[r.entryPoints[0].handlerSymbolIndex];
    expect(sym).toMatchObject({ kind: 'function', name: '__main__', qualifiedName: '__main__', parentIndex: null, startLine: 43, endLine: 46 });
    const callees = sym.calls.map((c) => c.calleeName ?? c.name);
    expect(callees).toEqual(expect.arrayContaining(['puts', 'banner', 'initialize', 'run']));
    expect(r.symbols.filter((s) => s.name === '__main__')).toHaveLength(1);
  });

  it('accepts $0, either operand order, and the modifier form; rejects != and other conditions', () => {
    const lines = (...l) => `${l.join('\n')}\n`;
    expect(entries(parse(lines('if $0 == __FILE__', '  run', 'end'))).map((e) => [e.rule, e.label, e.line])).toEqual([
      ['ruby_main', 'if $0 == __FILE__', 1],
    ]);
    expect(entries(parse(lines('def run; end', 'run if __FILE__ == $PROGRAM_NAME'))).map((e) => [e.rule, e.label, e.line])).toEqual([
      ['ruby_main', 'if __FILE__ == $PROGRAM_NAME', 2],
    ]);
    expect(entries(parse(lines('if __FILE__ != $0', '  run', 'end')))).toEqual([]);
    expect(entries(parse(lines('if ENV["X"] == $0', '  run', 'end')))).toEqual([]);
  });
});

describe('ruby_bin', () => {
  const script = '#!/usr/bin/env ruby\nrequire_relative "../lib/acme"\nAcme::CLI.new.run(ARGV) if __FILE__ == $0\n';

  it('an executable under bin/ or exe/ is one ruby_bin entry point (it replaces the main block rule)', () => {
    for (const [p, label] of [
      ['bin/acme', 'bin acme'],
      ['exe/acme', 'exe acme'],
      ['gems/acme/exe/acme-admin', 'exe acme-admin'],
    ]) {
      const r = parse(script, [p]);
      expect(entries(r)).toEqual([{ kind: 'main', rule: 'ruby_bin', label, handlerText: '__main__', line: 1 }]);
      const sym = r.symbols[r.entryPoints[0].handlerSymbolIndex];
      expect(sym.name).toBe('__main__');
      expect(sym.calls.map((c) => c.calleeName ?? c.name)).toEqual(expect.arrayContaining(['initialize', 'run']));
    }
  });

  it('files deeper under bin/ and ordinary lib files are not ruby_bin', () => {
    expect(entries(parse('puts 1\n', ['bin/helpers/x.rb']))).toEqual([]);
    expect(entries(parse('puts 1\n', ['lib/acme/bin.rb']))).toEqual([]);
  });

  it('gemspec executables: literal arrays, %w and single strings, under bindir (default bin)', () => {
    const gemspec = [
      'Gem::Specification.new do |spec|',
      '  spec.name = "acme"',
      '  spec.bindir = "exe"',
      '  spec.executables = %w[acme acme-admin]',
      '  spec.executables << "acme-worker"',
      'end',
    ].join('\n');
    expect(extractGemspecEntryPoints({ text: gemspec, paths: ['acme.gemspec'] })).toEqual([
      { kind: 'main', rule: 'ruby_bin', label: 'exe acme', handlerSymbolIndex: null, handlerText: 'exe/acme', line: 4 },
      { kind: 'main', rule: 'ruby_bin', label: 'exe acme-admin', handlerSymbolIndex: null, handlerText: 'exe/acme-admin', line: 4 },
      { kind: 'main', rule: 'ruby_bin', label: 'exe acme-worker', handlerSymbolIndex: null, handlerText: 'exe/acme-worker', line: 5 },
    ]);
    expect(extractGemspecEntryPoints({ text: "s.executables = ['tool']", paths: ['x/x.gemspec'] })).toEqual([
      { kind: 'main', rule: 'ruby_bin', label: 'bin tool', handlerSymbolIndex: null, handlerText: 'bin/tool', line: 1 },
    ]);
    // Computed lists are not literal.
    expect(extractGemspecEntryPoints({ text: 's.executables = s.files.grep(%r{^exe/}) { |f| File.basename(f) }', paths: ['a.gemspec'] })).toEqual([]);
    // Only gemspec files.
    expect(extractGemspecEntryPoints({ text: "s.executables = ['tool']", paths: ['lib/a.rb'] })).toEqual([]);
    expect(extractGemspecEntryPoints({ text: null, paths: ['a.gemspec'] })).toEqual([]);
  });
});

describe('rake_task · golden fixture tasks.rake', () => {
  it('finds literal tasks with namespace prefixes, and RakeTask / TestTask definitions', () => {
    const r = parse(read('tasks.rake'), ['lib/tasks/tasks.rake']);
    expect(entries(r)).toEqual([
      { kind: 'cli_command', rule: 'rake_task', label: 'build', handlerText: '<module>', line: 5 },
      { kind: 'cli_command', rule: 'rake_task', label: 'clean', handlerText: '<module>', line: 7 },
      { kind: 'cli_command', rule: 'rake_task', label: 'compile', handlerText: '<module>', line: 11 },
      { kind: 'cli_command', rule: 'rake_task', label: 'db:migrate', handlerText: '<module>', line: 19 },
      { kind: 'cli_command', rule: 'rake_task', label: 'db:seed:demo', handlerText: '<module>', line: 29 },
      { kind: 'cli_command', rule: 'rake_task', label: 'spec', handlerText: '<module>', line: 33 },
      { kind: 'cli_command', rule: 'rake_task', label: 'test', handlerText: '<module>', line: 34 },
    ]);
    expect(r.entryPoints.every((e) => e.handlerSymbolIndex === null)).toBe(true);
  });

  it('runs in a Rakefile too, and nowhere else', () => {
    const text = 'task default: :spec\n';
    expect(entries(parse(text, ['Rakefile'])).map((e) => e.label)).toEqual(['default']);
    expect(entries(parse(text, ['gems/a/Rakefile'])).map((e) => e.label)).toEqual(['default']);
    expect(entries(parse(text, ['lib/a.rb']))).toEqual([]);
  });
});

describe('thor · golden fixture cli_thor.rb', () => {
  it('a desc followed by a public method of a Thor subclass is a command; its method is the handler', () => {
    const r = parse(read('cli_thor.rb'), ['lib/acme/cli.rb']);
    expect(entries(r)).toEqual([
      { kind: 'cli_command', rule: 'thor', label: 'greet', handlerText: 'Acme::CLI#greet', line: 14 },
      { kind: 'cli_command', rule: 'thor', label: 'report', handlerText: 'Acme::CLI#report', line: 21 },
    ]);
    for (const e of r.entryPoints) expect(r.symbols[e.handlerSymbolIndex].qualifiedName).toBe(e.handlerText);
  });
});
