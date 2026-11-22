// Ruby comments and strings in the smell lexer, TODOs and the Ruby smell
// rules on the NFR-061 fixtures (RUBY-006, FR-182). maskSource must find `#`
// line comments and `=begin … =end` blocks, and blank (never treat as code or
// comments) quoted strings with `#{}` interpolation, %q %Q %w %i %() literals,
// heredocs (`<<~ID`, `<<-ID`, two on one line) and everything after `__END__`.
// Golden fixtures: tests/fixtures/parse/sample.rb, ruby/invoice_ext.rb and
// ruby/quality.rb.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import { lineLocator, maskSource } from '../../../../src/worker/transform/smellLexer.js';
import { detectSmells } from '../../../../src/worker/transform/smells.js';
import { detectDeadCode } from '../../../../src/worker/transform/deadCode.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { todosFromComments } from '../../../../src/worker/parse/todos.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
/** Fixture text with LF line endings (a Windows checkout may have CRLF). */
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\r\n/g, '\n');

const mask = (text) => {
  const r = maskSource(text, 'ruby');
  expect(r).not.toBeNull();
  expect(r.code.length).toBe(text.length);
  // Newlines are kept, so offsets and line numbers match the original.
  expect(r.code.split('\n').length).toBe(text.split('\n').length);
  return r;
};
const commentTexts = (text) => mask(text).comments.map((c) => c.text);
/** Comments with their 1-based line, as the TODO extractor takes them. */
const commentLines = (text) => {
  const lineOf = lineLocator(text);
  return mask(text).comments.map((c) => ({ text: c.text, line: lineOf(c.start) }));
};

describe('maskSource · Ruby comments', () => {
  it('finds # line comments with their text and start offset, and blanks them in the code view', () => {
    const text = 'x = 1 # note\ny = 2\n';
    const r = mask(text);
    expect(r.comments).toEqual([{ text: '# note', start: 6 }]);
    expect(r.code).toBe('x = 1       \ny = 2\n');
  });

  it('treats =begin … =end at the start of a line as one block comment', () => {
    const text = 'a = 1\n=begin\neval("x") # inner\n=end\nb = 2 # tail\n';
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual(['=begin\neval("x") # inner\n=end', '# tail']);
    expect(r.code).not.toContain('eval');
    expect(r.code).toContain('b = 2');
  });

  it('blanks everything after __END__ (the DATA section is not code or comments)', () => {
    const text = 'puts DATA.read # real\n__END__\n# not a comment\neval("x")\n';
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual(['# real']);
    expect(r.code).not.toContain('eval');
    expect(r.code).toContain('__END__');
  });

  it('does not end the file at __END__ that is not alone on its line', () => {
    expect(commentTexts('x = __END__ # a\ny = 1 # b\n')).toEqual(['# a', '# b']);
  });
});

describe('maskSource · Ruby strings', () => {
  it('blanks single- and double-quoted strings, escapes included', () => {
    const r = mask("a = 'it\\'s # no' # yes\nb = \"say \\\"# no\\\"\" # yes\n");
    expect(r.comments.map((c) => c.text)).toEqual(['# yes', '# yes']);
    expect(r.code).not.toMatch(/no/);
  });

  it('handles #{} interpolation, including nested quotes and braces', () => {
    const text = 's = "a #{h["k"] + "#{x}"} # not a comment" # real\nt = "#{ {a: 1}[:a] } #no" # real2\n';
    expect(commentTexts(text)).toEqual(['# real', '# real2']);
  });

  it('lets quoted strings span lines', () => {
    const text = 's = "line one\n# not a comment\nline three" # real\n';
    expect(commentTexts(text)).toEqual(['# real']);
  });

  it('blanks %q %Q %w %W %i %I %() %r literals with bracket nesting and any punctuation delimiter', () => {
    const lines = [
      'a = %q(it (nested) # no) # c1',
      'b = %Q{x #{y} {z} # no} # c2',
      'c = %w[#alpha beta] # c3',
      'd = %i<one #two> # c4',
      'e = %(rescue Exception # no) # c5',
      'f = %Q|pipe # no| # c6',
      'g = %r{^#\\d+$} # c7',
      'h = %W[#{x} #y] # c8',
      'puts %w[#a] # c9',
    ];
    const text = `${lines.join('\n')}\n`;
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual(['# c1', '# c2', '# c3', '# c4', '# c5', '# c6', '# c7', '# c8', '# c9']);
    expect(r.code).not.toMatch(/alpha|nested|Exception|pipe|one/);
  });

  it('reads % after a value as the modulo operator', () => {
    expect(commentTexts('x = a % (b) # c1\ny = 10 %3 # c2\nz = n % w # c3\n')).toEqual(['# c1', '# c2', '# c3']);
  });

  it('blanks heredoc bodies for <<~ID, <<-ID, <<ID and quoted ids, and finds comments on the opening line', () => {
    const text = [
      'a = <<~SQL # c1',
      '  SELECT 1 # no',
      'SQL',
      'b = <<-TXT.strip # c2',
      '  text # no',
      '  TXT',
      "c = <<~'RAW'",
      '  #{not_interpolated} # no',
      'RAW',
      'd = <<EOS',
      'plain # no',
      'EOS',
      'e = 1 # c3',
      '',
    ].join('\n');
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual(['# c1', '# c2', '# c3']);
    expect(r.code).not.toMatch(/SELECT|text|not_interpolated|plain/);
    expect(r.code).toContain('e = 1');
  });

  it('handles two heredocs on one line, in order', () => {
    const text = 'x = <<~A + <<-B # both\n  one # no\nA\n  two # no\n  B\ny = 2 # after\n';
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual(['# both', '# after']);
    expect(r.code).not.toMatch(/one|two/);
  });

  it('does not read << as a heredoc in `class << self`, appends or shifts', () => {
    expect(commentTexts('class << self # c1\nend\narr << "x # no" # c2\nn = 1 << 2 # c3\n')).toEqual(['# c1', '# c2', '# c3']);
  });

  it('handles regex literals, ?x character literals and $\' / $" globals', () => {
    const text = 'ok = s =~ /#\\d+ "x/ # c1\nc = ?# # c2\nq = ?\' # c3\nr = $\' # c4\nt = $" # c5\nif /a#b/.match?(s) then 1 end # c6\nv = a / b # c7\n';
    expect(commentTexts(text)).toEqual(['# c1', '# c2', '# c3', '# c4', '# c5', '# c6', '# c7']);
  });

  it('handles CRLF line endings in heredoc terminators, =begin blocks and __END__', () => {
    const text = 'a = <<~X\r\n  # no\r\nX\r\n=begin\r\nblock\r\n=end\r\nb = 1 # c\r\n__END__\r\n# data\r\n';
    const r = mask(text);
    expect(r.comments.map((c) => c.text.trimEnd())).toEqual(['=begin\r\nblock\r\n=end', '# c']);
    expect(r.code).not.toContain('data');
  });

  it('keeps symbols, hash keys and method names as code', () => {
    const r = mask('h = { rescue: :eval, "k": 1 } # c\n');
    expect(r.code).toContain('rescue: :eval');
    expect(r.comments.map((c) => c.text)).toEqual(['# c']);
  });
});

describe('NFR-061 golden · comments', () => {
  it('sample.rb: every # comment is found and no string, heredoc or %w/%i literal leaks into the code view', () => {
    const text = read('sample.rb');
    const r = mask(text);
    expect(r.comments.map((c) => c.text)).toEqual([
      '# frozen_string_literal: true',
      '# Billing namespace.',
      '# An invoice.',
      '# @see Billing',
      '# Builds an invoice.',
      '# @param attrs [Hash]',
      '# @return [Invoice]',
    ]);
    expect(r.code).not.toContain('#');
    expect(r.code).not.toMatch(/draft|Total:|bad line/);
    expect(r.code).toContain('class << self');
    expect(r.code).toContain('data[:lines]&.each');
  });

  it('ruby/invoice_ext.rb: the comments are found and the code view keeps the code', () => {
    const text = read('ruby/invoice_ext.rb');
    const r = mask(text);
    for (const c of r.comments) expect(c.text.startsWith('#') || c.text.startsWith('=begin')).toBe(true);
    expect(r.code.replace(/\s+/g, '')).not.toBe('');
  });

  it('ruby/quality.rb: comments, =begin blocks, heredocs, interpolation, % literals and __END__', () => {
    const text = read('ruby/quality.rb');
    expect(commentLines(text)).toEqual([
      { line: 1, text: '# frozen_string_literal: true' },
      { line: 2, text: '# TODO: split this file' },
      { line: 4, text: '=begin\nFIXME: the block comment is not code\neval("inside a block comment")\n=end' },
      { line: 19, text: '# HACK: two heredocs on one line' },
      { line: 32, text: '# rubocop:disable Security/Eval' },
      { line: 54, text: '# XXX: nobody calls this' },
    ]);
    const { code } = mask(text);
    expect(code).not.toMatch(/not a comment|#beta|#raw|first|second|data section/);
  });
});

describe('NFR-061 golden · TODOs', () => {
  let grammars;
  beforeAll(async () => {
    grammars = await loadGrammars({ languages: ['ruby'] });
  });

  const EXPECTED = [
    { line: 2, tag: 'TODO', text: 'split this file' },
    { line: 5, tag: 'FIXME', text: 'the block comment is not code' },
    { line: 19, tag: 'HACK', text: 'two heredocs on one line' },
    { line: 54, tag: 'XXX', text: 'nobody calls this' },
  ];

  it('extracts TODOs from Ruby comments only (not strings, heredocs or the __END__ data section)', () => {
    const r = parseSource({ language: 'ruby', text: read('ruby/quality.rb'), grammars });
    expect(r.status, r.error ?? '').toBe('parsed');
    expect(r.todos).toEqual(EXPECTED);
  });

  it('finds the same TODOs from the smell lexer comments', () => {
    expect(todosFromComments(commentLines(read('ruby/quality.rb')))).toEqual(EXPECTED);
  });

  it('sample.rb has no TODOs', () => {
    const r = parseSource({ language: 'ruby', text: read('sample.rb'), grammars });
    expect(r.todos).toEqual([]);
  });
});

describe('NFR-061 golden · smells', () => {
  const smellsOf = (name) => detectSmells({ path: `lib/${name}`, language: 'ruby', content: read(name) }).map((s) => [s.line, s.ruleId]);

  it('ruby/quality.rb flags every Ruby smell rule, and nothing in comments, strings, heredocs or __END__', () => {
    expect(smellsOf('ruby/quality.rb')).toEqual([
      [32, 'ruby/rubocop-disable'],
      [32, 'ruby/string-eval'],
      [33, 'ruby/global-variable'],
      [34, 'ruby/rescue-exception'],
      [42, 'ruby/swallowed-rescue'],
      [46, 'ruby/method-missing'],
    ]);
  });

  it('sample.rb and ruby/invoice_ext.rb have no smells', () => {
    expect(smellsOf('sample.rb')).toEqual([]);
    expect(smellsOf('ruby/invoice_ext.rb')).toEqual([]);
  });

  it('stores Ruby smells under ruby/* rule ids with the ruby language (metric_smell.rule_id, no schema change)', () => {
    const found = detectSmells({ path: 'lib/q.rb', language: 'ruby', content: read('ruby/quality.rb') });
    for (const s of found) {
      expect(s.language).toBe('ruby');
      expect(s.ruleId).toMatch(/^ruby\/[a-z-]+$/);
    }
  });
});

describe('NFR-061 golden · dead code', () => {
  let grammars;
  beforeAll(async () => {
    grammars = await loadGrammars({ languages: ['ruby'] });
  });

  it('ruby/quality.rb: the unused private method and the unimported file, never public methods', () => {
    const text = read('ruby/quality.rb');
    const r = parseSource({ language: 'ruby', text, grammars });
    expect(r.status).toBe('parsed');
    const p = 'lib/quality/runner.rb';
    const symbols = r.symbols.map((s, i) => ({
      id: i + 1,
      path: p,
      kind: s.kind,
      name: s.name,
      qualifiedName: s.qualifiedName,
      parentId: s.parentIndex === null || s.parentIndex === undefined ? null : s.parentIndex + 1,
      isExported: s.isExported ? 1 : 0,
      startLine: s.startLine,
      visibility: s.visibility,
    }));
    const out = detectDeadCode({ files: [{ path: p, language: 'ruby', content: text }], symbols, resolutions: [], paths: [p] });
    const named = out.map((f) => [f.reason, f.symbolId === null ? null : symbols[f.symbolId - 1].name]);
    expect(named).toEqual([
      ['unimported_file', null],
      ['unused_private', 'unused_helper'],
    ]);
  });
});
