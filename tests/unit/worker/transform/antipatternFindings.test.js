// metric_antipattern_finding (XLAP-009, epic 41 §3.6, FR-207): raw matches of
// a commit become findings with entry-point reach (epic 27), a
// line-independent fingerprint, the production-only filter, inline / repo
// suppression, the per-repo noise budget and overlap removal with security
// findings. Dismissals are not applied here (they are applied when read).
import { describe, it, expect } from 'vitest';
import {
  NON_PRODUCTION_DIRS,
  DEFAULT_NOISE_BUDGET,
  isNonProductionPath,
  antipatternFingerprint,
  computeAntipatternFindings,
} from '../../../../src/worker/transform/antipatternFindings.js';

const RULE = {
  id: 'performance/query-in-loop',
  theme: 'performance',
  category: 'performance',
  severity: 'error',
  concept: 'Call',
  needs: 'resolved',
};
const NAME_RULE = { id: 'logic/self-assign-or-compare', theme: 'logic', category: 'correctness', severity: 'warning', concept: 'Compare', needs: 'name' };
const NAME_CALL_RULE = { id: 'async/floating-promise', theme: 'async', category: 'reliability', severity: 'warning', concept: 'Call', needs: 'name' };
const rules = new Map([RULE, NAME_RULE, NAME_CALL_RULE].map((r) => [r.id, r]));

let nextId = 1;
const match = (over = {}) => ({
  id: nextId++,
  path: 'src/app.js',
  language: 'javascript',
  ruleId: RULE.id,
  startLine: 10,
  endLine: 10,
  symbolId: 7,
  qualifiedName: 'Service.load',
  evidence: '[{"kind":"Call","callee":"User.find"},{"kind":"Loop","loopKind":"for-of"}]',
  basis: 'resolved',
  anchor: 'a1b2c3',
  suppressedInline: 0,
  ...over,
});

const run = (matches, extra = {}) =>
  computeAntipatternFindings({ matches, rules, maturityOf: () => 'default', ...extra });

describe('non-production paths (epic 41 §3.1)', () => {
  it('lists the epic folders', () => {
    expect([...NON_PRODUCTION_DIRS].sort()).toEqual(
      ['benchmarks', 'demos', 'docs', 'e2e', 'examples', 'fixtures', 'migrations', 'mocks', 'samples', 'scripts', 'testdata'].sort(),
    );
  });

  it.each([
    'src/app.test.js',
    'tests/unit/a.js',
    'spec/models/user_spec.rb',
    'node_modules/x/index.js',
    'vendor/lib.rb',
    'dist/app.js',
    'public/app.min.js',
    'src/fixtures/a.js',
    'examples/server.js',
    'samples/a.py',
    'scripts/build.js',
    'db/migrations/0001.py',
    'e2e/login.js',
    'demos/a.js',
    'benchmarks/b.js',
    'src/mocks/api.js',
    'pkg/testdata/x.py',
    'docs/snippets/a.js',
    'Docs/a.js',
  ])('%s is non-production', (p) => {
    expect(isNonProductionPath(p)).toBe(true);
  });

  it.each(['src/app.js', 'app/models/user.rb', 'lib/scripting.js', 'src/docsite.js', 'packages/api/src/index.ts'])(
    '%s is production',
    (p) => {
      expect(isNonProductionPath(p)).toBe(false);
    },
  );

  it('non-production paths and generated (minified) blobs produce no rows', () => {
    const { findings, stats } = run([
      match({ path: 'src/app.test.js' }),
      match({ path: 'vendor/x.js' }),
      match({ path: 'fixtures/a.js' }),
      match({ path: 'docs/a.js' }),
      match({ path: 'scripts/a.js' }),
      match({ path: 'src/bundle.js', isGenerated: 1 }),
      match({ path: 'src/keep.js' }),
    ]);
    expect(findings.map((f) => f.path)).toEqual(['src/keep.js']);
    expect(stats.nonProduction).toBe(6);
  });

  it('an excluded path (run exclusions) produces no rows', () => {
    const { findings } = run([match({ path: 'src/a.js' }), match({ path: 'src/b.js' })], { isExcludedPath: (p) => p === 'src/a.js' });
    expect(findings.map((f) => f.path)).toEqual(['src/b.js']);
  });
});

describe('the finding row', () => {
  it('carries the rule fields, maturity, confidence, evidence and the raw symbol', () => {
    const { findings } = computeAntipatternFindings({
      matches: [match()],
      rules,
      maturityOf: (id, lang) => (id === RULE.id && lang === 'javascript' ? 'warning' : 'audit'),
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      path: 'src/app.js',
      startLine: 10,
      endLine: 10,
      ruleId: RULE.id,
      theme: 'performance',
      category: 'performance',
      language: 'javascript',
      severity: 'error',
      maturity: 'warning',
      confidence: 'high',
      symbolId: 7,
      suppressed: 0,
      suppression: null,
      entryPointsReached: 0,
      reach: 'none',
    });
    expect(JSON.parse(findings[0].evidence)).toEqual(JSON.parse(match().evidence));
  });

  it('a name-only call is medium confidence; a resolved call or a non-call construct is high', () => {
    const { findings } = run([
      match({ ruleId: NAME_CALL_RULE.id, basis: 'name', anchor: 'n1' }),
      match({ ruleId: NAME_RULE.id, basis: 'name', anchor: 'n2' }),
      match({ ruleId: RULE.id, basis: 'resolved', anchor: 'n3' }),
    ]);
    const by = Object.fromEntries(findings.map((f) => [f.ruleId, f.confidence]));
    expect(by).toEqual({ [NAME_CALL_RULE.id]: 'medium', [NAME_RULE.id]: 'high', [RULE.id]: 'high' });
  });

  it('skips matches of a rule the catalogue no longer has', () => {
    const { findings, stats } = run([match({ ruleId: 'logic/gone' })]);
    expect(findings).toEqual([]);
    expect(stats.unknownRule).toBe(1);
  });
});

describe('entry-point reach (epic 27)', () => {
  it('counts the production entry points reaching the enclosing function, by call', () => {
    const { findings } = run([match({ symbolId: 7 })], {
      entries: [
        { entryId: 'e1', kind: 'http', path: 'src/routes.js', symbolId: 1 },
        { entryId: 'e2', kind: 'http', path: 'src/routes.js', symbolId: 2 },
        { entryId: 't1', kind: 'test', path: 'src/app.test.js', symbolId: 3 },
      ],
      entryFiles: [
        { entryId: 'e1', path: 'src/app.js', level: 'call', strong: 1 },
        { entryId: 'e2', path: 'src/app.js', level: 'call', strong: 1 },
        { entryId: 't1', path: 'src/app.js', level: 'call', strong: 1 },
      ],
      callEdges: [
        { fromSymbolId: 1, toSymbolId: 7, resolution: 'import' },
        { fromSymbolId: 2, toSymbolId: 7, resolution: 'import' },
        { fromSymbolId: 3, toSymbolId: 7, resolution: 'import' },
      ],
      symbols: [{ id: 7, parentId: null, kind: 'method' }],
    });
    expect(findings[0]).toMatchObject({ entryPointsReached: 2, reach: 'call' });
  });

  it('a top-level match in a reached file has import reach', () => {
    const { findings } = run([match({ symbolId: null, qualifiedName: null })], {
      entries: [{ entryId: 'e1', kind: 'http', path: 'src/app.js', symbolId: null }],
      entryFiles: [{ entryId: 'e1', path: 'src/app.js', level: 'import', strong: 1 }],
    });
    expect(findings[0]).toMatchObject({ entryPointsReached: 1, reach: 'import' });
  });
});

describe('fingerprint (§3.6, NFR-075)', () => {
  it('hashes rule id, enclosing qualified name, anchor and ordinal only', () => {
    const base = { ruleId: RULE.id, path: 'src/app.js', qualifiedName: 'Service.load', anchor: 'a1', ordinal: 0 };
    const fp = antipatternFingerprint(base);
    expect(fp).toMatch(/^[0-9a-f]{16,}$/);
    expect(antipatternFingerprint({ ...base, startLine: 99, endLine: 120 })).toBe(fp);
    expect(antipatternFingerprint({ ...base, ruleId: NAME_RULE.id })).not.toBe(fp);
    expect(antipatternFingerprint({ ...base, qualifiedName: 'Service.save' })).not.toBe(fp);
    expect(antipatternFingerprint({ ...base, anchor: 'a2' })).not.toBe(fp);
    expect(antipatternFingerprint({ ...base, ordinal: 1 })).not.toBe(fp);
  });

  it('never changes when lines move (inserted lines, moved function)', () => {
    const a = run([match({ startLine: 10, endLine: 10 })]).findings[0].fingerprint;
    const b = run([match({ startLine: 42, endLine: 44 })]).findings[0].fingerprint;
    expect(a).toBe(b);
  });

  it('numbers repeated anchors in one function by position, so none are duplicated', () => {
    const { findings } = run([
      match({ startLine: 30, anchor: 'same' }),
      match({ startLine: 10, anchor: 'same' }),
      match({ startLine: 20, anchor: 'other' }),
    ]);
    const fps = findings.map((f) => f.fingerprint);
    expect(new Set(fps).size).toBe(3);
    // Moving both repeated matches down keeps each one's fingerprint (ordinal by order, not line).
    const moved = run([match({ startLine: 130, anchor: 'same' }), match({ startLine: 110, anchor: 'same' })]).findings;
    const at = (list, line) => list.find((f) => f.startLine === line).fingerprint;
    expect(at(moved, 110)).toBe(at(findings, 10));
    expect(at(moved, 130)).toBe(at(findings, 30));
  });

  it('the same function name in two files gives different fingerprints', () => {
    const { findings } = run([match({ path: 'src/a.js' }), match({ path: 'src/b.js' })]);
    expect(findings[0].fingerprint).not.toBe(findings[1].fingerprint);
  });
});

describe('suppression', () => {
  it('inline wins over repo; both are kept as suppressed rows', () => {
    const { findings } = run(
      [match({ anchor: 'i', path: 'src/legacy/y.js', suppressedInline: 1 }), match({ anchor: 'r', path: 'src/legacy/x.js' }), match({ anchor: 'k' })],
      { suppressions: [{ ruleId: RULE.id, path: 'src/legacy/' }] },
    );
    const by = Object.fromEntries(findings.map((f) => [f.path + '#' + f.suppression, f.suppressed]));
    expect(by).toEqual({ 'src/legacy/y.js#inline': 1, 'src/legacy/x.js#repo': 1, 'src/app.js#null': 0 });
  });

  it('a repo rule without a path suppresses the rule everywhere', () => {
    const { findings } = run([match({ path: 'src/a.js' }), match({ path: 'lib/b.js' })], { suppressions: [{ ruleId: RULE.id }] });
    expect(findings.every((f) => f.suppressed === 1 && f.suppression === 'repo')).toBe(true);
  });
});

describe('noise budget (§3.1)', () => {
  const flood = (n) => Array.from({ length: n }, (_, i) => match({ path: `src/f${String(i).padStart(3, '0')}.js`, startLine: i + 1 }));

  it('has a default budget', () => {
    expect(Number.isInteger(DEFAULT_NOISE_BUDGET)).toBe(true);
    expect(DEFAULT_NOISE_BUDGET).toBeGreaterThan(0);
  });

  it('at the budget nothing is collapsed', () => {
    const { findings } = run(flood(5), { noiseBudget: 5 });
    expect(findings.every((f) => f.suppressed === 0 && f.suppression === null)).toBe(true);
  });

  it('over the budget every finding is suppressed noise_budget except one summary row', () => {
    const { findings, stats } = run([...flood(6), match({ ruleId: NAME_RULE.id, anchor: 'other-rule' })], { noiseBudget: 5 });
    const ofRule = findings.filter((f) => f.ruleId === RULE.id);
    expect(ofRule).toHaveLength(6);
    const summary = ofRule.filter((f) => f.suppressed === 0);
    expect(summary).toHaveLength(1);
    expect(summary[0].suppression).toBeNull();
    expect(summary[0].path).toBe('src/f000.js');
    const ev = JSON.parse(summary[0].evidence);
    expect(ev.at(-1)).toEqual({ kind: 'noise_budget', findings: 6, budget: 5 });
    const rest = ofRule.filter((f) => f.suppressed === 1);
    expect(rest).toHaveLength(5);
    expect(rest.every((f) => f.suppression === 'noise_budget')).toBe(true);
    // Another rule under its budget is untouched.
    expect(findings.find((f) => f.ruleId === NAME_RULE.id)).toMatchObject({ suppressed: 0, suppression: null });
    expect(stats.noiseBudgetRules).toEqual([RULE.id]);
  });

  it('a per-rule budget function overrides the default', () => {
    const { findings } = run(flood(3), { noiseBudget: (ruleId) => (ruleId === RULE.id ? 2 : 100) });
    expect(findings.filter((f) => f.suppression === 'noise_budget')).toHaveLength(2);
  });

  it('inline and repo suppressed findings do not count toward the budget and keep their reason', () => {
    const list = [...flood(3), match({ path: 'src/z.js', suppressedInline: 1 })];
    const { findings } = run(list, { noiseBudget: 3 });
    expect(findings.filter((f) => f.suppression === 'noise_budget')).toHaveLength(0);
    expect(findings.find((f) => f.path === 'src/z.js').suppression).toBe('inline');
  });
});

describe('overlap with security findings (§3.6)', () => {
  it('a construct also reported by a security rule keeps only the security finding', () => {
    const { findings, stats } = run([match({ startLine: 10, endLine: 10, anchor: 'x' }), match({ startLine: 20, endLine: 20, anchor: 'y' })], {
      securityFindings: [
        { path: 'src/app.js', startLine: 10, endLine: 10, ruleId: 'js-child-process-exec' },
        { path: 'src/other.js', startLine: 20, endLine: 20, ruleId: 'js-child-process-exec' },
      ],
    });
    expect(findings.map((f) => f.startLine)).toEqual([20]);
    expect(stats.overlapSecurity).toBe(1);
  });
});

describe('dismissals are not applied here (§3.6, §7)', () => {
  it('ignores any dismissal input: every finding is written', () => {
    const first = run([match()]).findings[0];
    const { findings } = run([match()], { dismissals: [{ fingerprint: first.fingerprint, reason: 'intended' }] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ fingerprint: first.fingerprint, suppressed: 0, suppression: null });
  });
});
