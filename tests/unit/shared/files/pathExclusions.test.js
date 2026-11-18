// Path exclusion matcher (epic 15 §3, FR-093): a small gitignore-like subset.
import { describe, it, expect } from 'vitest';
import {
  normalisePattern,
  normalisePatterns,
  createPathMatcher,
  exclusionsKey,
} from '../../../../src/shared/files/pathExclusions.js';

describe('normalisePattern', () => {
  it('trims whitespace and keeps a valid pattern', () => {
    expect(normalisePattern('  .ombutocode/  ')).toEqual({ ok: true, pattern: '.ombutocode/' });
    expect(normalisePattern('*.min.js')).toEqual({ ok: true, pattern: '*.min.js' });
  });

  it('converts backslashes to /', () => {
    expect(normalisePattern('tools\\legacy\\')).toEqual({ ok: true, pattern: 'tools/legacy/' });
  });

  it("strips a leading './' or '/'", () => {
    expect(normalisePattern('./src/gen/')).toEqual({ ok: true, pattern: 'src/gen/' });
    expect(normalisePattern('/build/')).toEqual({ ok: true, pattern: 'build/' });
    expect(normalisePattern('.\\vendor\\')).toEqual({ ok: true, pattern: 'vendor/' });
  });

  it('collapses repeated separators', () => {
    expect(normalisePattern('a//b/')).toEqual({ ok: true, pattern: 'a/b/' });
  });

  it('rejects empty patterns with a readable message', () => {
    for (const input of ['', '   ', './', '/', null, undefined, 42]) {
      const result = normalisePattern(input);
      expect(result.ok).toBe(false);
      expect(typeof result.message).toBe('string');
      expect(result.message.length).toBeGreaterThan(0);
    }
  });

  it('rejects absolute paths (drive letters and UNC)', () => {
    for (const input of ['C:\\repo\\src', 'c:/repo', 'D:', '\\\\server\\share\\x', '//server/share']) {
      const result = normalisePattern(input);
      expect(result.ok, input).toBe(false);
      expect(result.message).toMatch(/absolute/i);
    }
  });

  it("rejects any '..' segment", () => {
    for (const input of ['..', '../x', 'a/../b', 'a/..', 'a\\..\\b']) {
      const result = normalisePattern(input);
      expect(result.ok, input).toBe(false);
      expect(result.message).toMatch(/\.\./);
    }
  });

  it("does not reject names that merely contain '..'", () => {
    expect(normalisePattern('a..b/')).toEqual({ ok: true, pattern: 'a..b/' });
  });
});

describe('normalisePatterns', () => {
  it('normalises, de-duplicates and keeps first-seen order', () => {
    expect(normalisePatterns(['b/', ' a/ ', './b/', 'b\\', '*.js', 'a/'])).toEqual(['b/', 'a/', '*.js']);
  });

  it('drops invalid entries and non-arrays', () => {
    expect(normalisePatterns(['', '../x', 'ok/'])).toEqual(['ok/']);
    expect(normalisePatterns(null)).toEqual([]);
    expect(normalisePatterns('a/')).toEqual([]);
  });
});

describe('createPathMatcher', () => {
  it('matches nothing with no patterns', () => {
    const m = createPathMatcher([]);
    expect(m('src/a.js')).toBe(false);
  });

  it("'folder/' excludes the folder and everything below it, anchored at the root", () => {
    const m = createPathMatcher(['.ombutocode/']);
    expect(m('.ombutocode/data/x.json')).toBe(true);
    expect(m('.ombutocode/a.md')).toBe(true);
    expect(m('.ombutocode')).toBe(true);
    expect(m('sub/.ombutocode/a.md')).toBe(false);
    expect(m('.ombutocodex/a.md')).toBe(false);
    expect(m('.ombutocode.md')).toBe(false);
  });

  it('handles nested folders', () => {
    const m = createPathMatcher(['tools/legacy/']);
    expect(m('tools/legacy/a.js')).toBe(true);
    expect(m('tools/legacy/deep/b.js')).toBe(true);
    expect(m('tools/other/a.js')).toBe(false);
    expect(m('tools/a.js')).toBe(false);
    expect(m('x/tools/legacy/a.js')).toBe(false);
  });

  it('supports globs in folder patterns', () => {
    const m = createPathMatcher(['packages/*/dist/']);
    expect(m('packages/core/dist/index.js')).toBe(true);
    expect(m('packages/core/src/index.js')).toBe(false);
  });

  it("anchors a pattern containing '/' at the root, '*' within one segment", () => {
    const m = createPathMatcher(['src/*.gen.js']);
    expect(m('src/a.gen.js')).toBe(true);
    expect(m('src/sub/a.gen.js')).toBe(false);
    expect(m('lib/src/a.gen.js')).toBe(false);
    expect(m('src/a.js')).toBe(false);
  });

  it("'?' matches exactly one character, not '/'", () => {
    const m = createPathMatcher(['docs/v?/x.md']);
    expect(m('docs/v1/x.md')).toBe(true);
    expect(m('docs/v12/x.md')).toBe(false);
    expect(m('docs/v/x.md')).toBe(false);
    const n = createPathMatcher(['a?b']);
    expect(n('a/b')).toBe(false);
  });

  it("'**' matches any number of segments", () => {
    const m = createPathMatcher(['src/**/fixtures/*.json']);
    expect(m('src/fixtures/a.json')).toBe(true);
    expect(m('src/a/fixtures/a.json')).toBe(true);
    expect(m('src/a/b/c/fixtures/a.json')).toBe(true);
    expect(m('lib/fixtures/a.json')).toBe(false);

    const tail = createPathMatcher(['gen/**']);
    expect(tail('gen/a.js')).toBe(true);
    expect(tail('gen/a/b.js')).toBe(true);

    const lead = createPathMatcher(['**/snapshots/*.snap']);
    expect(lead('snapshots/a.snap')).toBe(true);
    expect(lead('x/y/snapshots/a.snap')).toBe(true);
  });

  it("a pattern without '/' matches the file name at any depth", () => {
    const m = createPathMatcher(['*.min.js']);
    expect(m('app.min.js')).toBe(true);
    expect(m('public/js/vendor/app.min.js')).toBe(true);
    expect(m('public/js/app.js')).toBe(false);
    expect(m('x.min.js/real.ts')).toBe(false);

    const exact = createPathMatcher(['package-lock.json']);
    expect(exact('package-lock.json')).toBe(true);
    expect(exact('packages/a/package-lock.json')).toBe(true);
  });

  it('is case-sensitive', () => {
    const m = createPathMatcher(['Build/', '*.MIN.js']);
    expect(m('Build/a.js')).toBe(true);
    expect(m('build/a.js')).toBe(false);
    expect(m('a.MIN.js')).toBe(true);
    expect(m('a.min.js')).toBe(false);
  });

  it('accepts Windows separators in patterns and paths', () => {
    const m = createPathMatcher(['tools\\legacy\\']);
    expect(m('tools/legacy/a.js')).toBe(true);
    expect(m('tools\\legacy\\a.js')).toBe(true);
    expect(m('./tools/legacy/a.js')).toBe(true);
  });

  it('treats regex metacharacters in patterns literally', () => {
    const m = createPathMatcher(['a+b(1).[x]$/']);
    expect(m('a+b(1).[x]$/f.js')).toBe(true);
    expect(m('aab(1).[x]$/f.js')).toBe(false);
  });

  it('ignores invalid patterns rather than throwing', () => {
    const m = createPathMatcher(['../x', '', 'ok/']);
    expect(m('ok/a.js')).toBe(true);
    expect(m('x/a.js')).toBe(false);
  });

  it('matches when any pattern matches', () => {
    const m = createPathMatcher(['.ombutocode/', '*.min.js']);
    expect(m('.ombutocode/a')).toBe(true);
    expect(m('web/a.min.js')).toBe(true);
    expect(m('web/a.js')).toBe(false);
  });
});

describe('exclusionsKey', () => {
  it('is independent of order and duplicates', () => {
    expect(exclusionsKey(['b/', 'a/', '*.js'])).toBe(exclusionsKey(['*.js', 'a/', 'b/', './a/']));
  });

  it('equates equivalent spellings', () => {
    expect(exclusionsKey(['tools\\legacy\\'])).toBe(exclusionsKey(['./tools/legacy/']));
  });

  it('differs for different lists', () => {
    expect(exclusionsKey(['a/'])).not.toBe(exclusionsKey(['b/']));
    expect(exclusionsKey(['a/'])).not.toBe(exclusionsKey([]));
    expect(exclusionsKey(['a/', 'b/'])).not.toBe(exclusionsKey(['a/b/']));
  });

  it('returns a string, the same for empty and missing lists', () => {
    expect(typeof exclusionsKey([])).toBe('string');
    expect(exclusionsKey([])).toBe(exclusionsKey(undefined));
  });
});
