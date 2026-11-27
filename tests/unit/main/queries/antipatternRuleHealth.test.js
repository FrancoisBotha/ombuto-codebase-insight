// XLAP-024 (epic 41 §3.5 / §3.7, FR-213): Rule health, per rule × language,
// over every analysed snapshot: the maturity, shown, fixed (the fingerprint
// disappeared after a code change), dismissed by reason, and noise-budget trips.
// Seeded with hand-written rows shaped like XLAP-009 Transform output across
// three snapshots, so every count is known.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getAntipatternRuleHealth } from '../../../../src/main/queries/antipatternRuleHealth.js';
import { dismissFinding, restoreFinding } from '../../../../src/main/queries/antipatternDismissals.js';
import { loadAntipatternCatalogue } from '../../../../src/shared/antipatterns/catalogue.js';
import { makeTempDb, seedCommit } from './seedInsightDb.js';

const S1 = '1'.repeat(40);
const S2 = '2'.repeat(40);
const S3 = '3'.repeat(40);

const SELF = 'logic/self-assign-or-compare';
const DUP = 'logic/duplicate-condition';
const FLOAT = 'async/floating-promise';

const A1 = 'a'.repeat(39) + '1';
const A2 = 'a'.repeat(39) + '2';
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

/** S1 → S2: src/a.js changes, src/b.js and app/c.py don't. S2 → S3: app/c.py is deleted. */
function seedSnapshots(db) {
  seedCommit(db, {
    commitSha: S1,
    committedAt: 1_600_000_000,
    analysedAt: 1_600_000_100,
    files: [
      { path: 'src/a.js', sha: A1, content: 'one\n' },
      { path: 'src/b.js', sha: B, content: 'b\n' },
      { path: 'app/c.py', sha: C, content: 'c\n' },
    ],
  });
  seedCommit(db, {
    commitSha: S2,
    committedAt: 1_600_000_200,
    analysedAt: 1_600_000_300,
    files: [
      { path: 'src/a.js', sha: A2, content: 'two\n' },
      { path: 'src/b.js', sha: B, content: 'b\n' },
      { path: 'app/c.py', sha: C, content: 'c\n' },
    ],
  });
  seedCommit(db, {
    commitSha: S3,
    committedAt: 1_600_000_400,
    analysedAt: 1_600_000_500,
    files: [
      { path: 'src/a.js', sha: A2, content: 'two\n' },
      { path: 'src/b.js', sha: B, content: 'b\n' },
    ],
  });
}

function add(db, f) {
  db.prepare(
    `INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
       severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
     VALUES (@commitSha, @path, @line, @line, @rule, @theme, 'correctness', @language, 'warning', @maturity, 'high',
       @evidence, 0, 'none', NULL, @fp, @suppressed, @suppression)`,
  ).run({
    language: f.path.endsWith('.py') ? 'python' : 'javascript',
    theme: f.rule.split('/')[0],
    maturity: 'default',
    evidence: '[{"kind":"Assign","name":"x"}]',
    suppressed: 0,
    suppression: null,
    line: 1,
    ...f,
  });
}

const NB_EVIDENCE = '[{"kind":"Call","name":"save"},{"kind":"noise_budget","findings":3,"budget":1}]';

function seedFindings(db) {
  const inEach = (shas, f) => shas.forEach((commitSha) => add(db, { commitSha, ...f }));
  // logic/self-assign-or-compare × javascript
  inEach([S1], { path: 'src/a.js', rule: SELF, fp: 'fp-fixed' }); // gone after a.js changed → fixed
  inEach([S1], { path: 'src/a.js', rule: SELF, fp: 'fp-dismissed-gone' }); // gone after a change, but dismissed → dismissed, not fixed
  inEach([S1, S2, S3], { path: 'src/a.js', rule: SELF, fp: 'fp-dismissed-stays' }); // dismissed, still there
  inEach([S1], { path: 'src/b.js', rule: SELF, fp: 'fp-gone-no-change' }); // gone, but b.js didn't change → not fixed
  inEach([S1, S2, S3], { path: 'src/b.js', rule: SELF, fp: 'fp-open' }); // still there
  inEach([S1, S3], { path: 'src/a.js', rule: SELF, fp: 'fp-back' }); // gone after a change, then back → not fixed
  inEach([S1, S2, S3], { path: 'src/a.js', rule: SELF, fp: 'fp-inline', suppressed: 1, suppression: 'inline' }); // never shown
  // logic/self-assign-or-compare × python: its file is deleted between S2 and S3 → fixed
  inEach([S1, S2], { path: 'app/c.py', rule: SELF, fp: 'fp-py' });
  // logic/duplicate-condition × javascript at audit: gone after a.js changed
  inEach([S1], { path: 'src/a.js', rule: DUP, fp: 'fp-audit', maturity: 'audit' });
  // async/floating-promise × javascript: over its noise budget in S1 and S3, not S2
  for (const sha of [S1, S3]) {
    add(db, { commitSha: sha, path: 'src/b.js', rule: FLOAT, fp: 'fp-nb', evidence: NB_EVIDENCE });
    add(db, { commitSha: sha, path: 'src/b.js', rule: FLOAT, fp: 'fp-nb-2', line: 2, suppressed: 1, suppression: 'noise_budget' });
    add(db, { commitSha: sha, path: 'src/b.js', rule: FLOAT, fp: 'fp-nb-3', line: 3, suppressed: 1, suppression: 'noise_budget' });
  }
  add(db, { commitSha: S2, path: 'src/b.js', rule: FLOAT, fp: 'fp-nb' });

  dismissFinding(db, { commitSha: S1, fingerprint: 'fp-dismissed-gone', reason: 'not_a_problem', now: 1 });
  dismissFinding(db, { commitSha: S3, fingerprint: 'fp-dismissed-stays', reason: 'intended', now: 2 });
}

const rowOf = (res, ruleId, language) => res.rules.find((r) => r.ruleId === ruleId && r.language === language);

describe('getAntipatternRuleHealth', () => {
  let ctx;
  let db;

  beforeEach(() => {
    ctx = makeTempDb();
    db = ctx.db;
    seedSnapshots(db);
    seedFindings(db);
  });

  afterEach(() => ctx.cleanup());

  it('counts across every analysed snapshot', () => {
    const res = getAntipatternRuleHealth(db);
    expect(res.snapshots).toBe(3);
    expect(res.includeAudit).toBe(false);
  });

  it('counts shown, fixed and dismissed by reason per rule × language', () => {
    const js = rowOf(getAntipatternRuleHealth(db), SELF, 'javascript');
    expect(js).toMatchObject({
      ruleId: SELF,
      language: 'javascript',
      theme: 'logic',
      shown: 6,
      fixed: 1,
      dismissed: { not_a_problem: 1, intended: 1, total: 2 },
      noiseBudgetTrips: 0,
    });
  });

  it('keeps fixed and dismissed apart: a dismissed finding that disappears is dismissed, not fixed', () => {
    const before = rowOf(getAntipatternRuleHealth(db), SELF, 'javascript');
    // Restoring the dismissal turns the vanished-after-a-change finding into a fix.
    restoreFinding(db, 'fp-dismissed-gone');
    const after = rowOf(getAntipatternRuleHealth(db), SELF, 'javascript');
    expect(before.fixed).toBe(1);
    expect(before.dismissed.not_a_problem).toBe(1);
    expect(after.fixed).toBe(2);
    expect(after.dismissed).toEqual({ not_a_problem: 0, intended: 1, total: 1 });
    expect(after.shown).toBe(before.shown);
  });

  it('only counts a disappearance as fixed after a code change, and not when the finding comes back', () => {
    const js = rowOf(getAntipatternRuleHealth(db), SELF, 'javascript');
    // fp-fixed counts; fp-gone-no-change (file unchanged) and fp-back (returned) do not.
    expect(js.fixed).toBe(1);
  });

  it('counts a finding whose file was deleted as fixed, under its own language', () => {
    expect(rowOf(getAntipatternRuleHealth(db), SELF, 'python')).toMatchObject({
      shown: 1,
      fixed: 1,
      dismissed: { not_a_problem: 0, intended: 0, total: 0 },
    });
  });

  it('counts a noise-budget trip per snapshot the rule × language went over budget', () => {
    expect(rowOf(getAntipatternRuleHealth(db), FLOAT, 'javascript')).toMatchObject({
      shown: 1,
      fixed: 0,
      noiseBudgetTrips: 2,
    });
  });

  it('leaves audit findings out of shown and fixed unless the developer setting is on', () => {
    expect(rowOf(getAntipatternRuleHealth(db), DUP, 'javascript')).toMatchObject({ shown: 0, fixed: 0 });
    const on = getAntipatternRuleHealth(db, { includeAudit: true });
    expect(on.includeAudit).toBe(true);
    expect(rowOf(on, DUP, 'javascript')).toMatchObject({ shown: 1, fixed: 1 });
  });

  it('lists every catalogue rule × language with its maturity, zero counts when nothing was found', () => {
    const cat = loadAntipatternCatalogue();
    const res = getAntipatternRuleHealth(db);
    for (const rule of cat.rules) {
      for (const language of cat.languages) {
        const row = rowOf(res, rule.id, language);
        expect(row, `${rule.id} × ${language}`).toBeDefined();
        expect(row.maturity).toBe(cat.maturityOf(rule.id, language));
        expect(row.message).toBe(rule.message);
      }
    }
    expect(rowOf(res, FLOAT, 'ruby')).toMatchObject({
      shown: 0,
      fixed: 0,
      dismissed: { not_a_problem: 0, intended: 0, total: 0 },
      noiseBudgetTrips: 0,
    });
    const keys = res.rules.map((r) => `${r.ruleId} ${r.language}`);
    expect(keys).toEqual([...keys].sort());
  });

  it('answers zero counts with no snapshots', () => {
    const empty = makeTempDb();
    try {
      const res = getAntipatternRuleHealth(empty.db);
      expect(res.snapshots).toBe(0);
      expect(res.rules.length).toBeGreaterThan(0);
      expect(res.rules.every((r) => r.shown === 0 && r.fixed === 0 && r.dismissed.total === 0 && r.noiseBudgetTrips === 0)).toBe(true);
    } finally {
      empty.cleanup();
    }
  });
});
