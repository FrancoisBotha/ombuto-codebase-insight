// SECF-008 (epic 29 FR-177): per-repo security suppression rules, a rule id
// and an optional path glob. The glob uses the exclusions syntax
// (src/shared/files/pathExclusions.js): `folder/`, anchored patterns with
// `/`, `*` within a segment, `**` across segments, and bare names matching at
// any depth.
import { describe, it, expect } from 'vitest';
import {
  MAX_SUPPRESSION_RULES,
  normaliseSuppressionRule,
  normaliseSuppressionRules,
  sameSuppressionRule,
  createSuppressionMatcher,
} from '../../../../src/shared/security/suppressionRules.js';

describe('normaliseSuppressionRule', () => {
  it('accepts a rule id with no path (every file)', () => {
    expect(normaliseSuppressionRule({ ruleId: ' js-child-process-exec ' })).toEqual({
      ok: true,
      value: { ruleId: 'js-child-process-exec', path: null },
    });
    expect(normaliseSuppressionRule({ ruleId: 'py-eval', path: '  ' })).toEqual({ ok: true, value: { ruleId: 'py-eval', path: null } });
  });

  it('normalises the path glob like an exclusion pattern', () => {
    expect(normaliseSuppressionRule({ ruleId: 'js-weak-hash', path: '.\\test\\fixtures\\' })).toEqual({
      ok: true,
      value: { ruleId: 'js-weak-hash', path: 'test/fixtures/' },
    });
  });

  it('rejects a missing or malformed rule id and an invalid glob', () => {
    for (const bad of [null, 'js-eval', {}, { ruleId: '' }, { ruleId: 'has space' }, { ruleId: 7 }, { ruleId: 'x', path: '../up/' }, { ruleId: 'x', path: 5 }]) {
      expect(normaliseSuppressionRule(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('normalises a list, dropping invalid entries and duplicates in order', () => {
    expect(
      normaliseSuppressionRules([
        { ruleId: 'b' },
        { ruleId: 'a', path: './src/x.js' },
        { ruleId: 'b', path: null },
        { ruleId: 'a', path: 'src/x.js' },
        { ruleId: '' },
        'junk',
      ]),
    ).toEqual([
      { ruleId: 'b', path: null },
      { ruleId: 'a', path: 'src/x.js' },
    ]);
    expect(normaliseSuppressionRules('nope')).toEqual([]);
    expect(MAX_SUPPRESSION_RULES).toBeGreaterThanOrEqual(100);
  });

  it('compares rules by rule id and normalised path', () => {
    expect(sameSuppressionRule({ ruleId: 'a', path: './src/' }, { ruleId: 'a', path: 'src/' })).toBe(true);
    expect(sameSuppressionRule({ ruleId: 'a' }, { ruleId: 'a', path: null })).toBe(true);
    expect(sameSuppressionRule({ ruleId: 'a' }, { ruleId: 'a', path: 'src/' })).toBe(false);
    expect(sameSuppressionRule({ ruleId: 'a' }, { ruleId: 'b' })).toBe(false);
  });
});

describe('createSuppressionMatcher (glob matching)', () => {
  it('matches nothing with no rules', () => {
    expect(createSuppressionMatcher([])('js-eval', 'src/a.js')).toBe(false);
  });

  it('a rule with no path suppresses that rule everywhere, and only that rule', () => {
    const m = createSuppressionMatcher([{ ruleId: 'js-eval' }]);
    expect(m('js-eval', 'src/a.js')).toBe(true);
    expect(m('js-eval', 'deep/nested/b.ts')).toBe(true);
    expect(m('js-weak-hash', 'src/a.js')).toBe(false);
  });

  it('a folder glob covers everything under that folder, anchored at the root', () => {
    const m = createSuppressionMatcher([{ ruleId: 'js-eval', path: 'test/' }]);
    expect(m('js-eval', 'test/a.js')).toBe(true);
    expect(m('js-eval', 'test/unit/deep/b.js')).toBe(true);
    expect(m('js-eval', 'src/test/a.js')).toBe(false);
    expect(m('js-eval', 'testing/a.js')).toBe(false);
  });

  it('`*` stays within a segment and `**` crosses segments', () => {
    const one = createSuppressionMatcher([{ ruleId: 'r', path: 'src/*.js' }]);
    expect(one('r', 'src/a.js')).toBe(true);
    expect(one('r', 'src/lib/a.js')).toBe(false);
    const any = createSuppressionMatcher([{ ruleId: 'r', path: 'src/**/*.spec.js' }]);
    expect(any('r', 'src/lib/deep/a.spec.js')).toBe(true);
    expect(any('r', 'src/lib/a.js')).toBe(false);
  });

  it('a bare file-name glob matches at any depth', () => {
    const m = createSuppressionMatcher([{ ruleId: 'r', path: '*.test.js' }]);
    expect(m('r', 'a.test.js')).toBe(true);
    expect(m('r', 'src/x/y.test.js')).toBe(true);
    expect(m('r', 'src/x/y.js')).toBe(false);
  });

  it('an exact path matches only that file', () => {
    const m = createSuppressionMatcher([{ ruleId: 'r', path: 'src/legacy.py' }]);
    expect(m('r', 'src/legacy.py')).toBe(true);
    expect(m('r', 'src/legacy.pyc')).toBe(false);
    expect(m('r', 'other/src/legacy.py')).toBe(false);
  });

  it('several rules for one rule id combine, and invalid rules are ignored', () => {
    const m = createSuppressionMatcher([{ ruleId: 'r', path: 'a/' }, { ruleId: 'r', path: 'b/' }, { ruleId: '' }, null]);
    expect(m('r', 'a/x.js')).toBe(true);
    expect(m('r', 'b/x.js')).toBe(true);
    expect(m('r', 'c/x.js')).toBe(false);
  });
});
