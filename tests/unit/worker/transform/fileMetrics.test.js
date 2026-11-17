// Pure per-file transforms (FNCPX-003, FR-012): loc without blank and comment
// lines, is_test from path conventions, and module_path derivation.
import { describe, it, expect } from 'vitest';
import { countLoc, isTestPath, modulePathOf } from '../../../../src/worker/transform/fileMetrics.js';

describe('countLoc', () => {
  it('counts an empty file as 0 and plain code lines as-is', () => {
    expect(countLoc('', 'javascript')).toBe(0);
    expect(countLoc('a\nb\nc', 'javascript')).toBe(3);
    expect(countLoc('a\nb\nc\n', 'javascript')).toBe(3);
  });

  it('skips blank and whitespace-only lines', () => {
    expect(countLoc('a\n\n   \n\t\nb\n', 'javascript')).toBe(2);
  });

  it('skips // line comments and /* */ block comments in C-like languages', () => {
    const src = [
      '// header comment',
      'const a = 1; // trailing comment still counts as code',
      '/* one-line block */',
      '/*',
      ' * multi-line block',
      ' */',
      'const b = 2; /* trailing block */',
      '/* leading block */ const c = 3;',
      '',
      'function f() {',
      '  return a + b + c;',
      '}',
    ].join('\n');
    expect(countLoc(src, 'javascript')).toBe(6);
    expect(countLoc(src, 'typescript')).toBe(6);
    expect(countLoc(src, 'tsx')).toBe(6);
    expect(countLoc(src, 'java')).toBe(6);
    expect(countLoc(src, 'c_sharp')).toBe(6);
    expect(countLoc(src, 'go')).toBe(6);
    expect(countLoc(src, 'rust')).toBe(6);
  });

  it('skips # comments and standalone docstrings in Python', () => {
    const src = [
      '# module comment',
      '"""',
      'Module docstring spanning',
      'several lines.',
      '"""',
      'import os',
      '',
      'def f(x):',
      '    """One-line docstring."""',
      "    '''",
      '    another',
      "    '''",
      '    return x  # trailing',
    ].join('\n');
    expect(countLoc(src, 'python')).toBe(3);
  });

  it('skips -- and /* */ comments in SQL', () => {
    const src = ['-- schema', 'CREATE TABLE t (', '  id INTEGER -- pk', ');', '/* block */', ''].join('\n');
    expect(countLoc(src, 'sql')).toBe(3);
  });

  it('skips # comments in shell-style languages and <!-- --> in markup', () => {
    expect(countLoc('# c\necho hi\n\n# d\n', 'shell')).toBe(1);
    expect(countLoc('key: v\n# note\n', 'yaml')).toBe(1);
    expect(countLoc('<!-- note -->\n<div>\n<!--\nmulti\n-->\n</div>\n', 'html')).toBe(2);
  });

  it('counts only non-blank lines for an unknown or null language', () => {
    expect(countLoc('// not a comment here\n\nx\n', null)).toBe(2);
    expect(countLoc('# not a comment here\nx\n', 'text')).toBe(2);
  });

  it('accepts CRLF line endings', () => {
    expect(countLoc('a\r\n\r\n// c\r\nb\r\n', 'javascript')).toBe(2);
  });
});

describe('isTestPath', () => {
  it.each([
    'tests/unit/foo.test.js',
    'test/foo.js',
    'src/__tests__/foo.js',
    'spec/foo_spec.rb',
    'src/foo.spec.ts',
    'src/foo.test.tsx',
    'pkg/foo_test.go',
    'app/test_foo.py',
    'app/foo_test.py',
    'app/conftest.py',
    'src/test/java/com/x/FooTest.java',
    'src/main/java/com/x/FooTest.java',
    'src/main/java/com/x/FooTests.java',
    'Foo.Tests/BarTests.cs',
    'Foo.Test/BarTest.cs',
    'e2e/login.cy.ts',
    'cypress/integration/login.js',
  ])('%s is a test file', (p) => {
    expect(isTestPath(p)).toBe(true);
  });

  it.each([
    'src/foo.js',
    'src/testing-library-wrapper.js',
    'src/contest.py',
    'src/latest.ts',
    'src/attest/foo.js',
    'README.md',
    'src/TestimonialCard.tsx',
    'src/protest.go',
  ])('%s is not a test file', (p) => {
    expect(isTestPath(p)).toBe(false);
  });

  it('accepts backslashes and is case-insensitive on names', () => {
    expect(isTestPath('src\\__tests__\\foo.js')).toBe(true);
    expect(isTestPath('Tests/Foo.cs')).toBe(true);
  });
});

describe('modulePathOf', () => {
  it('is the folder of the file, with forward slashes', () => {
    expect(modulePathOf('src/billing/invoice.ts')).toBe('src/billing');
    expect(modulePathOf('src/infra/db/client.ts')).toBe('src/infra/db');
    expect(modulePathOf('src\\infra\\db\\client.ts')).toBe('src/infra/db');
  });

  it("is '.' for a file at the repository root", () => {
    expect(modulePathOf('README.md')).toBe('.');
    expect(modulePathOf('./package.json')).toBe('.');
  });

  it('rejects an empty path', () => {
    expect(() => modulePathOf('')).toThrow(TypeError);
  });
});
