// Read-only anti-pattern finding queries (XLAP-020, epic 41 §3.7 / §7, FR-210,
// FR-211, FR-213) over metric_antipattern_finding: the panel list ordered by
// consequence, the stat strip and the theme → rule → file groups with the
// noise-budget summary rows. Seeded with hand-written rows shaped like
// XLAP-009 Transform output, so every count is known.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getAntipatternFindings,
  getAntipatternStats,
  getAntipatternGroups,
} from '../../../../src/main/queries/antipatternQueries.js';
import { makeTempDb, seedCommit, seedSymbol, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const SAME = { 'src/a.js': '1'.repeat(40), 'app/c.py': '3'.repeat(40) };

/** Current commit A (analysed after B): src/a.js and app/c.py unchanged, src/b.js changed. */
function seedSnapshots(db) {
  seedCommit(db, {
    commitSha: COMMIT_B,
    committedAt: 1_600_000_000,
    analysedAt: 1_600_000_100,
    files: [
      { path: 'src/a.js', sha: SAME['src/a.js'], content: 'x\n' },
      { path: 'src/b.js', content: 'old\n' },
      { path: 'app/c.py', sha: SAME['app/c.py'], content: 'x\n' },
    ],
  });
  seedCommit(db, {
    commitSha: COMMIT_A,
    files: [
      { path: 'src/a.js', sha: SAME['src/a.js'], content: 'x\n' },
      { path: 'src/b.js', content: 'new\n' },
      { path: 'app/c.py', sha: SAME['app/c.py'], content: 'x\n' },
    ],
  });
}

const ins = (db) =>
  db.prepare(
    `INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
       severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
     VALUES (@commitSha, @path, @line, @line, @rule, @theme, 'correctness', @language, @severity, @maturity, 'high',
       @evidence, @ep, @reach, NULL, @fp, @suppressed, @suppression)`,
  );

function add(db, f) {
  const row = {
    commitSha: COMMIT_A,
    language: f.path.endsWith('.py') ? 'python' : 'javascript',
    evidence: '[{"kind":"Assign","name":"x"}]',
    suppressed: 0,
    suppression: null,
    ...f,
  };
  return Number(ins(db).run(row).lastInsertRowid);
}

const SELF = 'logic/self-assign-or-compare';
const DUP = 'logic/duplicate-condition';
const FLOAT = 'async/floating-promise';

/** Seeds the findings; returns ids by key. */
function seedFindings(db) {
  // Previous snapshot B: the fingerprints that already existed.
  for (const fp of ['fp-a1', 'fp-a2', 'fp-b3', 'fp-c5', 'fp-nb']) {
    add(db, { commitSha: COMMIT_B, path: 'src/a.js', line: 1, rule: SELF, theme: 'logic', severity: 'warning', maturity: 'default', ep: 0, reach: 'none', fp });
  }
  const ids = {};
  ids.a1 = add(db, { path: 'src/a.js', line: 3, rule: SELF, theme: 'logic', severity: 'warning', maturity: 'default', ep: 2, reach: 'call', fp: 'fp-a1' });
  ids.a2 = add(db, { path: 'src/a.js', line: 9, rule: DUP, theme: 'logic', severity: 'error', maturity: 'default', ep: 2, reach: 'call', fp: 'fp-a2' });
  // Same fingerprint as before, but its file changed.
  ids.a3 = add(db, { path: 'src/b.js', line: 4, rule: SELF, theme: 'logic', severity: 'warning', maturity: 'default', ep: 2, reach: 'call', fp: 'fp-b3' });
  // New fingerprint.
  ids.a4 = add(db, {
    path: 'src/b.js',
    line: 20,
    rule: 'collections/mutate-while-iterating',
    theme: 'collections',
    severity: 'warning',
    maturity: 'warning',
    ep: 1,
    reach: 'import',
    fp: 'fp-new',
  });
  ids.a5 = add(db, { path: 'app/c.py', line: 1, rule: 'error-handling/swallowed', theme: 'error-handling', severity: 'error', maturity: 'default', ep: 0, reach: 'none', fp: 'fp-c5' });
  // Noise budget: three findings of one rule over a budget of one → one summary row, two suppressed.
  ids.nb = add(db, {
    path: 'src/a.js',
    line: 15,
    rule: FLOAT,
    theme: 'async',
    severity: 'warning',
    maturity: 'default',
    ep: 0,
    reach: 'none',
    fp: 'fp-nb',
    evidence: '[{"kind":"Call","name":"save"},{"kind":"noise_budget","findings":3,"budget":1}]',
  });
  for (const line of [16, 17]) {
    add(db, { path: 'src/a.js', line, rule: FLOAT, theme: 'async', severity: 'warning', maturity: 'default', ep: 0, reach: 'none', fp: `fp-nb-${line}`, suppressed: 1, suppression: 'noise_budget' });
  }
  // Hidden: audit (developer setting off), dismissed, suppressed inline.
  ids.aud = add(db, { path: 'src/a.js', line: 30, rule: DUP, theme: 'logic', severity: 'warning', maturity: 'audit', ep: 5, reach: 'call', fp: 'fp-aud' });
  ids.dis = add(db, { path: 'src/a.js', line: 40, rule: SELF, theme: 'logic', severity: 'error', maturity: 'default', ep: 9, reach: 'call', fp: 'fp-dis' });
  add(db, { path: 'src/a.js', line: 50, rule: SELF, theme: 'logic', severity: 'error', maturity: 'default', ep: 9, reach: 'call', fp: 'fp-inl', suppressed: 1, suppression: 'inline' });
  dismiss(db, 'fp-dis', SELF);
  return ids;
}

function dismiss(db, fingerprint, ruleId) {
  db.prepare(
    `INSERT INTO user_finding_dismissal (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal)
     VALUES (?, ?, 'not_a_problem', 'src/a.js', 1, ?)`,
  ).run(fingerprint, ruleId, COMMIT_A);
}

describe('antipatternQueries', () => {
  let ctx;
  let db;
  let ids;

  beforeEach(() => {
    ctx = makeTempDb();
    db = ctx.db;
    seedSnapshots(db);
    ids = seedFindings(db);
  });

  afterEach(() => ctx.cleanup());

  describe('getAntipatternFindings', () => {
    it('returns warning and default findings, not audit, dismissed or suppressed ones', () => {
      const res = getAntipatternFindings(db, COMMIT_A);
      expect(res.commitSha).toBe(COMMIT_A);
      expect(res.includeAudit).toBe(false);
      expect(res.findings.map((f) => f.maturity).every((m) => m === 'warning' || m === 'default')).toBe(true);
      expect(res.findings.map((f) => f.id)).not.toContain(ids.aud);
      expect(res.findings.map((f) => f.id)).not.toContain(ids.dis);
      expect(res.findings.every((f) => f.suppressed === false)).toBe(true);
      expect(res.total).toBe(6);
    });

    it('orders by production reach, then severity, then changed since the last snapshot', () => {
      const res = getAntipatternFindings(db, COMMIT_A);
      expect(res.findings.map((f) => f.id)).toEqual([ids.a2, ids.a3, ids.a1, ids.a4, ids.a5, ids.nb]);
      const byId = new Map(res.findings.map((f) => [f.id, f]));
      expect(byId.get(ids.a3).changed).toBe(true); // file changed
      expect(byId.get(ids.a4).changed).toBe(true); // new fingerprint
      expect(byId.get(ids.a1).changed).toBe(false);
      expect(byId.get(ids.a5).changed).toBe(false);
      expect(res.previousCommitSha).toBe(COMMIT_B);
    });

    it('includes audit findings, marked unverified, only when the developer setting is on', () => {
      const res = getAntipatternFindings(db, COMMIT_A, { includeAudit: true });
      expect(res.includeAudit).toBe(true);
      expect(res.findings.map((f) => f.id)).toEqual([ids.aud, ids.a2, ids.a3, ids.a1, ids.a4, ids.a5, ids.nb]);
      expect(res.findings[0].unverified).toBe(true);
      expect(res.findings.slice(1).every((f) => f.unverified === false)).toBe(true);
      // Anything but `true` keeps them hidden.
      expect(getAntipatternFindings(db, COMMIT_A, { includeAudit: 'yes' }).findings.map((f) => f.id)).not.toContain(ids.aud);
    });

    it('applies a dismissal at once, without a re-run', () => {
      dismiss(db, 'fp-a1', SELF);
      expect(getAntipatternFindings(db, COMMIT_A).findings.map((f) => f.id)).not.toContain(ids.a1);
    });

    it('returns the row fields ready to render, with rule message and fix from the catalogue', () => {
      const a1 = getAntipatternFindings(db, COMMIT_A).findings.find((f) => f.id === ids.a1);
      expect(a1).toMatchObject({
        ruleId: SELF,
        theme: 'logic',
        path: 'src/a.js',
        startLine: 3,
        severity: 'warning',
        maturity: 'default',
        reach: 'call',
        entryPointsReached: 2,
        fingerprint: 'fp-a1',
        kind: 'finding',
        noiseBudget: null,
      });
      expect(a1.message).toMatch(/same expression/);
      expect(a1.fix).toMatch(/variable/);
      expect(a1.evidence).toEqual([{ kind: 'Assign', name: 'x' }]);
    });

    it('marks the noise-budget summary row, without the budget marker in its evidence', () => {
      const nb = getAntipatternFindings(db, COMMIT_A).findings.find((f) => f.id === ids.nb);
      expect(nb.kind).toBe('noise_budget');
      expect(nb.noiseBudget).toEqual({ findings: 3, budget: 1, hidden: 2 });
      expect(nb.evidence).toEqual([{ kind: 'Call', name: 'save' }]);
    });

    it('limits the list but not the total', () => {
      const res = getAntipatternFindings(db, COMMIT_A, { limit: 2 });
      expect(res.findings).toHaveLength(2);
      expect(res.total).toBe(6);
    });

    it('marks nothing changed when there is no previous snapshot', () => {
      const res = getAntipatternFindings(db, COMMIT_B);
      expect(res.previousCommitSha).toBeNull();
      expect(res.findings.every((f) => f.changed === false)).toBe(true);
    });

    it('answers an empty list for an unknown commit', () => {
      expect(getAntipatternFindings(db, 'f'.repeat(40))).toMatchObject({ total: 0, findings: [] });
    });
  });

  describe('getAntipatternGroups', () => {
    it('groups by theme → rule → file in consequence order', () => {
      const g = getAntipatternGroups(db, COMMIT_A);
      expect(g.themes.map((t) => [t.theme, t.count])).toEqual([
        ['logic', 3],
        ['collections', 1],
        ['error-handling', 1],
        ['async', 1],
      ]);
      const logic = g.themes[0];
      expect(logic.rules.map((r) => [r.ruleId, r.count])).toEqual([
        [DUP, 1],
        [SELF, 2],
      ]);
      const self = logic.rules[1];
      expect(self.files.map((f) => [f.path, f.count, f.findings.map((x) => x.id)])).toEqual([
        ['src/b.js', 1, [ids.a3]],
        ['src/a.js', 1, [ids.a1]],
      ]);
      expect(self.message).toMatch(/same expression/);
    });

    it('returns the noise-budget summary rows ready to render', () => {
      const g = getAntipatternGroups(db, COMMIT_A);
      expect(g.noiseBudget).toEqual([
        {
          id: ids.nb,
          ruleId: FLOAT,
          theme: 'async',
          path: 'src/a.js',
          startLine: 15,
          findings: 3,
          budget: 1,
          hidden: 2,
          label: '3 findings of async/floating-promise, over its noise budget of 1: shown as one row',
        },
      ]);
      const asyncRule = g.themes.find((t) => t.theme === 'async').rules[0];
      expect(asyncRule.noiseBudget).toEqual({ findings: 3, budget: 1, hidden: 2 });
    });
  });

  describe('getAntipatternStats', () => {
    it('counts the shown findings by theme, severity and maturity, with changed, dismissed and noise-budget counts', () => {
      expect(getAntipatternStats(db, COMMIT_A)).toEqual({
        commitSha: COMMIT_A,
        previousCommitSha: COMMIT_B,
        includeAudit: false,
        total: 6,
        changed: 2,
        reached: 4,
        dismissed: 1,
        noiseBudgetRules: 1,
        checked: { functions: 0, rules: expect.any(Number) },
        byTheme: { async: 1, performance: 0, logic: 3, collections: 1, 'error-handling': 1 },
        bySeverity: { error: 2, warning: 4 },
        byMaturity: { default: 5, warning: 1 },
      });
    });

    it('counts audit findings only with the developer setting on', () => {
      const s = getAntipatternStats(db, COMMIT_A, { includeAudit: true });
      expect(s.total).toBe(7);
      expect(s.byMaturity).toEqual({ default: 5, warning: 1, audit: 1 });
    });

    it('answers zero counts for an unknown commit', () => {
      expect(getAntipatternStats(db, 'f'.repeat(40))).toMatchObject({ total: 0, changed: 0, noiseBudgetRules: 0 });
    });
  });

  describe('counts agree', () => {
    it.each([{}, { includeAudit: true }])('list, stat and theme totals match (%o)', (opts) => {
      const list = getAntipatternFindings(db, COMMIT_A, { ...opts, limit: 1 });
      const stat = getAntipatternStats(db, COMMIT_A, opts);
      const groups = getAntipatternGroups(db, COMMIT_A, opts);
      const themeSum = groups.themes.reduce((n, t) => n + t.count, 0);
      expect(list.total).toBe(stat.total);
      expect(groups.total).toBe(stat.total);
      expect(themeSum).toBe(stat.total);
      expect(Object.values(stat.byTheme).reduce((a, b) => a + b, 0)).toBe(stat.total);
      for (const t of groups.themes) {
        expect(stat.byTheme[t.theme]).toBe(t.count);
        expect(t.rules.reduce((n, r) => n + r.count, 0)).toBe(t.count);
        for (const r of t.rules) expect(r.files.reduce((n, f) => n + f.count, 0)).toBe(r.count);
      }
      expect(groups.noiseBudget).toHaveLength(stat.noiseBudgetRules);
    });

    it('still matches after a dismissal', () => {
      dismiss(db, 'fp-a2', DUP);
      const stat = getAntipatternStats(db, COMMIT_A);
      expect(stat.total).toBe(5);
      expect(getAntipatternFindings(db, COMMIT_A).total).toBe(5);
      expect(getAntipatternGroups(db, COMMIT_A).themes.reduce((n, t) => n + t.count, 0)).toBe(5);
    });
  });

  describe('getAntipatternStats checked (XLAP-021 empty state)', () => {
    // A file in COMMIT_A's tree with `functions` raw_function rows, the second
    // one nested in the first, and a metric_file row whose function_count is
    // the non-nested count only (SCORE-001).
    const file = (db2) => (p, language, functions, isTest = 0) => {
      seedCommit(db2, { commitSha: COMMIT_A, files: [{ path: p, language, content: 'x\n' }], runStatus: null });
      const blobSha = db2.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').pluck().get(COMMIT_A, p);
      let first = null;
      for (let i = 0; i < functions; i++) {
        const id = seedSymbol(db2, { blobSha, kind: 'function', name: `f${i}`, parentId: i === 1 ? first : null, fn: {} });
        if (i === 0) first = id;
      }
      db2
        .prepare(
          `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test)
           VALUES (?, ?, '.', ?, 10, ?, 0, 0, ?)`,
        )
        .run(COMMIT_A, p, language, functions > 1 ? functions - 1 : functions, isTest);
    };

    it('counts the production functions in languages the rules run on, and the rules shown at warning or default', () => {
      const add = file(db);
      add('src/x.js', 'javascript', 7);
      add('src/y.ts', 'typescript', 3);
      add('app/z.py', 'python', 2);
      add('src/x.test.js', 'javascript', 40, 1); // test code is not checked
      add('Main.java', 'java', 50); // no adapter for Java
      const stat = getAntipatternStats(db, COMMIT_A);
      // Every function symbol, nested ones included (not SUM(metric_file.function_count) = 9).
      expect(stat.checked.functions).toBe(12);
      expect(Number.isInteger(stat.checked.rules)).toBe(true);
      expect(stat.checked.rules).toBeGreaterThanOrEqual(0);
      // Audit rule × languages count only with the developer setting.
      expect(getAntipatternStats(db, COMMIT_A, { includeAudit: true }).checked.rules).toBeGreaterThanOrEqual(stat.checked.rules);
    });

    it('answers zero for an unknown commit', () => {
      expect(getAntipatternStats(db, 'f'.repeat(40)).checked.functions).toBe(0);
    });
  });

  it('reads findings through the shared dismissal helper (every main-process reader of the table)', () => {
    const dir = path.join(ROOT, 'src/main');
    const readers = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.js') && fs.readFileSync(full, 'utf8').includes('metric_antipattern_finding')) readers.push(full);
      }
    };
    walk(dir);
    expect(readers.map((r) => path.relative(ROOT, r).split(path.sep).join('/'))).toContain('src/main/queries/antipatternQueries.js');
    for (const r of readers) expect(fs.readFileSync(r, 'utf8'), r).toMatch(/notDismissed\(/);
  });
});
